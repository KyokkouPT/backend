import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import type { SectionField } from "@kyokkou/contracts";
import {
  API_PREFIX,
  PERMISSIONS,
  promo,
  sectionField as sectionFieldSchema,
  staffTorrentDetail,
  staffTorrentListResponse,
  updateStaffTorrentResponse,
  updateStaffTorrentBody,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, badRequest, conflict, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import { normalizeFieldValue } from "../lib/torrent-fields.js";
import { hueFor, parseMeta } from "../lib/serialize.js";

/**
 * 站务 · 种子管理。
 *
 * 只做「改已有种子」，不做删除/恢复（那些属于后续阶段）。
 *
 * 权限分两级：
 * - 内容类改动（name/description/tags/meta/promo/zero_bonus）→ `staff.review`
 * - 结构类改动（section/category）→ 额外要求 `staff.settings`
 *
 * 结构类之所以更严，是因为换分区会同时改变浏览页归类、字段定义和分区级策略
 * （H&R、审核模式），影响面比改一个促销值大得多。
 */

type StaffTorrentRow = {
  id: number;
  name: string;
  info_hash: string;
  section_id: number;
  category_id: number;
  uploader_id: number | null;
  size: number;
  files_count: number;
  status: string;
  promo: string;
  zero_bonus: number;
  seeders: number;
  leechers: number;
  completed: number;
  created_at: number;
  description: string | null;
  meta_json: string | null;
  deleted_at: number | null;
  section_slug: string;
  section_name: string;
  category_slug: string;
  category_name: string;
  uploader_name: string | null;
  promo_ends_at: number | null;
  section_config: string;
};

const LIST_COLUMNS = [
  "t.id as id",
  "t.name as name",
  "t.info_hash as info_hash",
  "t.section_id as section_id",
  "t.category_id as category_id",
  "t.uploader_id as uploader_id",
  "t.size as size",
  "t.files_count as files_count",
  "t.status as status",
  "t.promo as promo",
  "t.zero_bonus as zero_bonus",
  "t.seeders as seeders",
  "t.leechers as leechers",
  "t.completed as completed",
  "t.created_at as created_at",
  "t.description as description",
  "t.meta_json as meta_json",
  "t.promo_ends_at as promo_ends_at",
  "t.deleted_at as deleted_at",
  "s.slug as section_slug",
  "s.name as section_name",
  "s.config_json as section_config",
  "c.slug as category_slug",
  "c.name as category_name",
  "u.username as uploader_name",
] as const;

function requirePermission(request: FastifyRequest, permission: string) {
  const auth = requireAuth(request);
  if (!auth.permissions.includes(permission)) {
    throw new HttpProblem(403, "forbidden", "没有权限");
  }
  return auth;
}

/** 读分区字段定义；配置损坏时返回空数组，不阻塞列表。 */
function parseSectionFields(configJson: string): SectionField[] {
  let config: unknown;
  try {
    config = JSON.parse(configJson);
  } catch {
    return [];
  }
  if (typeof config !== "object" || config === null) return [];
  const result = sectionFieldSchema.array().safeParse((config as { fields?: unknown }).fields ?? []);
  return result.success ? result.data : [];
}

function toItem(row: StaffTorrentRow) {
  return {
    id: Number(row.id),
    name: row.name,
    info_hash: row.info_hash,
    section: { slug: row.section_slug, name: row.section_name },
    category: { slug: row.category_slug, name: row.category_name },
    uploader:
      row.uploader_name === null || row.uploader_id === null
        ? null
        : { id: Number(row.uploader_id), name: row.uploader_name, hue: hueFor(row.uploader_name) },
    size: Number(row.size),
    files_count: Number(row.files_count),
    status: row.status as "pending" | "approved" | "rejected",
    promo: row.promo,
    zero_bonus: Number(row.zero_bonus) === 1,
    seeders: Number(row.seeders),
    leechers: Number(row.leechers),
    completed: Number(row.completed),
    created_at: Number(row.created_at),
    promo_ends_at: row.promo_ends_at === null ? null : Number(row.promo_ends_at),
  };
}

function firstString(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (Array.isArray(value)) {
    const found = value.find((item) => typeof item === "string" && item.length > 0);
    if (typeof found === "string") return found;
  }
  return undefined;
}

function firstNumber(value: unknown): number | undefined {
  const text = firstString(value);
  if (text === undefined) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

type ListQuery = {
  limit: number;
  cursor?: number;
  q?: string;
  section?: string;
  status?: string;
  promo?: string;
  uploader?: string;
};

function parseListQuery(query: Record<string, unknown>): ListQuery {
  const limit = Math.min(100, Math.max(1, Math.trunc(firstNumber(query.limit) ?? 30)));
  const status = firstString(query.status);
  const promoValue = firstString(query.promo);
  const cursor = firstNumber(query.cursor);

  return {
    limit,
    ...(cursor !== undefined ? { cursor: Math.trunc(cursor) } : {}),
    ...(firstString(query.q) ? { q: firstString(query.q) } : {}),
    ...(firstString(query.section) ? { section: firstString(query.section) } : {}),
    ...(status && ["pending", "approved", "rejected"].includes(status) ? { status } : {}),
    ...(promoValue && (promo.options as readonly string[]).includes(promoValue)
      ? { promo: promoValue }
      : {}),
    ...(firstString(query.uploader) ? { uploader: firstString(query.uploader) } : {}),
  };
}

/** 保证标签存在并返回 id；与上传路径保持同样的规范化规则。 */
async function ensureTagIds(db: Db, names: string[]): Promise<number[]> {
  const ids: number[] = [];
  const seen = new Set<string>();

  for (const raw of names) {
    const name = raw.trim().slice(0, 64);
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);

    const slug = name.toLowerCase().replace(/\s+/g, "-").slice(0, 64);
    let row = await db.selectFrom("tags").select("id").where("slug", "=", slug).executeTakeFirst();
    if (!row) {
      await db.insertInto("tags").values({ slug, name }).execute();
      row = await db.selectFrom("tags").select("id").where("slug", "=", slug).executeTakeFirst();
    }
    if (row) ids.push(Number(row.id));
    if (ids.length >= 8) break;
  }

  return ids;
}

export function staffTorrentRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    app.get(`${API_PREFIX}/staff/torrents`, async (request) => {
      requirePermission(request, PERMISSIONS.staffReview);
      const filters = parseListQuery(request.query as Record<string, unknown>);

      let builder = db
        .selectFrom("torrents as t")
        .innerJoin("sections as s", "s.id", "t.section_id")
        .innerJoin("categories as c", "c.id", "t.category_id")
        .leftJoin("users as u", "u.id", "t.uploader_id")
        .select(LIST_COLUMNS)
        .where("t.deleted_at", "is", null);

      if (filters.section) builder = builder.where("s.slug", "=", filters.section);
      if (filters.status) builder = builder.where("t.status", "=", filters.status);
      if (filters.promo) builder = builder.where("t.promo", "=", filters.promo);
      if (filters.uploader) builder = builder.where("u.username", "=", filters.uploader);
      if (filters.q) {
        const needle = `%${filters.q.toLowerCase()}%`;
        builder = builder.where((eb) => eb("t.name", "like", needle as never));
      }
      if (filters.cursor !== undefined) builder = builder.where("t.id", "<", filters.cursor);

      const rows = (await builder
        .orderBy("t.id", "desc")
        .limit(filters.limit + 1)
        .execute()) as unknown as StaffTorrentRow[];

      const page = rows.slice(0, filters.limit);

      // total 只用于页头展示「共 N 条」，不参与分页判断。
      let countBuilder = db
        .selectFrom("torrents as t")
        .innerJoin("sections as s", "s.id", "t.section_id")
        .leftJoin("users as u", "u.id", "t.uploader_id")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .where("t.deleted_at", "is", null);
      if (filters.section) countBuilder = countBuilder.where("s.slug", "=", filters.section);
      if (filters.status) countBuilder = countBuilder.where("t.status", "=", filters.status);
      if (filters.promo) countBuilder = countBuilder.where("t.promo", "=", filters.promo);
      if (filters.uploader) countBuilder = countBuilder.where("u.username", "=", filters.uploader);
      if (filters.q) {
        const needle = `%${filters.q.toLowerCase()}%`;
        countBuilder = countBuilder.where((eb) => eb("t.name", "like", needle as never));
      }
      const totalRow = await countBuilder.executeTakeFirst();

      return staffTorrentListResponse.parse({
        items: page.map(toItem),
        next_cursor: rows.length > filters.limit ? Number(page.at(-1)?.id) : null,
        total: Number(totalRow?.count ?? 0),
      });
    });

    app.get(`${API_PREFIX}/staff/torrents/:id`, async (request) => {
      requirePermission(request, PERMISSIONS.staffReview);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");

      const row = (await db
        .selectFrom("torrents as t")
        .innerJoin("sections as s", "s.id", "t.section_id")
        .innerJoin("categories as c", "c.id", "t.category_id")
        .leftJoin("users as u", "u.id", "t.uploader_id")
        .select(LIST_COLUMNS)
        .where("t.id", "=", id)
        .where("t.deleted_at", "is", null)
        .executeTakeFirst()) as unknown as StaffTorrentRow | undefined;

      if (!row) throw notFound("torrent_not_found", "种子不存在");

      const tagRows = await db
        .selectFrom("torrent_tags as tt")
        .innerJoin("tags as tg", "tg.id", "tt.tag_id")
        .select("tg.name as name")
        .where("tt.torrent_id", "=", id)
        .orderBy("tg.name", "asc")
        .execute();

      return staffTorrentDetail.parse({
        ...toItem(row),
        description: row.description,
        tags: tagRows.map((tag) => tag.name),
        meta: parseMeta(row.meta_json),
        section_fields: parseSectionFields(row.section_config),
      });
    });

    app.patch(`${API_PREFIX}/staff/torrents/:id`, async (request) => {
      const auth = requirePermission(request, PERMISSIONS.staffReview);
      assertCsrf(request, auth.session);

      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");

      const body = parseOrThrow(updateStaffTorrentBody, request.body ?? {});

      const current = (await db
        .selectFrom("torrents as t")
        .innerJoin("sections as s", "s.id", "t.section_id")
        .innerJoin("categories as c", "c.id", "t.category_id")
        .leftJoin("users as u", "u.id", "t.uploader_id")
        .select(LIST_COLUMNS)
        .where("t.id", "=", id)
        .where("t.deleted_at", "is", null)
        .executeTakeFirst()) as unknown as StaffTorrentRow | undefined;
      if (!current) throw notFound("torrent_not_found", "种子不存在");

      const wantsStructureChange = body.section !== undefined || body.category !== undefined;
      if (wantsStructureChange && !auth.permissions.includes(PERMISSIONS.staffSettings)) {
        throw new HttpProblem(403, "forbidden", "修改分区或分类需要站点设置权限");
      }

      const patch: Record<string, unknown> = {};
      const changed: string[] = [];

      if (body.name !== undefined && body.name.trim() !== current.name) {
        patch.name = body.name.trim();
        changed.push("name");
      }

      if (body.description !== undefined) {
        const next = body.description === null || body.description.trim() === ""
          ? null
          : body.description.trim();
        if (next !== current.description) {
          patch.description = next;
          changed.push("description");
        }
      }

      if (body.promo !== undefined && body.promo !== current.promo) {
        patch.promo = body.promo;
        // 手动改促销时来源归为 torrent，避免把自动规则的结果误标成手动。
        patch.promo_source = "torrent";
        changed.push("promo");
      }

      if (body.promo_ends_at !== undefined) {
        const next = body.promo_ends_at;
        if (next !== null && next <= Date.now()) {
          throw badRequest("invalid_promo_end", "促销结束时间必须晚于当前时间");
        }
        if (next !== current.promo_ends_at) {
          patch.promo_ends_at = next;
          changed.push("promo_ends_at");
        }
      }

      if (body.zero_bonus !== undefined) {
        const next = body.zero_bonus ? 1 : 0;
        if (next !== Number(current.zero_bonus)) {
          patch.zero_bonus = next;
          changed.push("zero_bonus");
        }
      }

      // 分区/分类：两者可单独传，也可以只传一个；最终要落在同一分区下。
      let targetSectionSlug = current.section_slug;
      let targetCategorySlug = current.category_slug;
      if (body.section !== undefined) targetSectionSlug = body.section;
      if (body.category !== undefined) targetCategorySlug = body.category;

      if (wantsStructureChange) {
        const section = await db
          .selectFrom("sections")
          .select(["id", "slug"])
          .where("slug", "=", targetSectionSlug)
          .executeTakeFirst();
        if (!section) throw badRequest("invalid_section", "分区不存在");

        const category = await db
          .selectFrom("categories")
          .select(["id", "slug"])
          .where("section_id", "=", section.id)
          .where("slug", "=", targetCategorySlug)
          .executeTakeFirst();
        if (!category) {
          throw badRequest("invalid_category", "该分类不属于目标分区");
        }

        if (Number(section.id) !== Number(current.section_id)) {
          patch.section_id = Number(section.id);
          changed.push("section");
        }
        if (Number(category.id) !== Number(current.category_id)) {
          patch.category_id = Number(category.id);
          changed.push("category");
        }
      }

      // 字段值：必须落在（目标分区的）字段定义内，并按类型规范化。
      let normalizedMeta: Map<string, { text: string; number: number | null }> | null = null;
      if (body.meta !== undefined) {
        const sectionForFields = patch.section_id === undefined
          ? current.section_config
          : (
              await db
                .selectFrom("sections")
                .select("config_json")
                .where("id", "=", Number(patch.section_id))
                .executeTakeFirstOrThrow()
            ).config_json;

        const fieldDefs = parseSectionFields(sectionForFields);
        normalizedMeta = new Map();

        for (const def of fieldDefs) {
          const raw = body.meta[def.key];
          if (raw === undefined || raw === "") continue;
          const normalized = normalizeFieldValue(def, raw);
          if (normalized === null) {
            throw new HttpProblem(400, "field_invalid", `「${def.label}」的取值不合法`, [
              { path: `meta.${def.key}`, message: "字段值不合法" },
            ]);
          }
          normalizedMeta.set(def.key, normalized);
        }

        // 必填字段不能在编辑时被清空。
        for (const def of fieldDefs.filter((item) => item.required)) {
          if (!normalizedMeta.has(def.key)) {
            throw new HttpProblem(400, "field_required", `请填写「${def.label}」`, [
              { path: `meta.${def.key}`, message: "必填字段" },
            ]);
          }
        }

        const before = parseMeta(current.meta_json);
        const afterObject = Object.fromEntries(
          [...normalizedMeta.entries()].map(([key, value]) =>
            value.number === null ? [key, value.text] : [key, value.number],
          ),
        );
        if (JSON.stringify(before) !== JSON.stringify(afterObject)) {
          patch.meta_json = JSON.stringify(afterObject);
          changed.push("meta");
        }
      }

      if (Object.keys(patch).length === 0 && body.tags === undefined) {
        return updateStaffTorrentResponse.parse({ ok: true, changed: [], affects_traffic: false });
      }

      const now = Date.now();
      await db.transaction().execute(async (trx) => {
        if (Object.keys(patch).length > 0) {
          await trx.updateTable("torrents").set(patch).where("id", "=", id).execute();
        }

        // 字段值表与 meta_json 保持同步：先删后插，保证被移除的字段不会残留。
        if (normalizedMeta !== null) {
          await trx.deleteFrom("torrent_field_values").where("torrent_id", "=", id).execute();
          if (normalizedMeta.size > 0) {
            await trx
              .insertInto("torrent_field_values")
              .values(
                [...normalizedMeta.entries()].map(([key, value]) => ({
                  torrent_id: id,
                  field_key: key,
                  value_text: value.text.slice(0, 255),
                  value_number: value.number,
                })),
              )
              .execute();
          }
        }

        if (body.tags !== undefined) {
          const deduped = [...new Set(body.tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0))];
          const wanted = deduped.slice(0, 8);
          const tagIds = await ensureTagIds(trx as unknown as Db, wanted);

          const existing = await trx
            .selectFrom("torrent_tags")
            .select("tag_id")
            .where("torrent_id", "=", id)
            .execute();
          const existingIds = existing.map((row) => Number(row.tag_id)).sort((a, b) => a - b);
          const wantedSorted = [...tagIds].sort((a, b) => a - b);

          if (JSON.stringify(existingIds) !== JSON.stringify(wantedSorted)) {
            await trx.deleteFrom("torrent_tags").where("torrent_id", "=", id).execute();
            if (tagIds.length > 0) {
              await trx
                .insertInto("torrent_tags")
                .values(tagIds.map((tagId) => ({ torrent_id: id, tag_id: tagId })))
                .execute();
            }
            changed.push("tags");
          }
        }

        if (changed.length > 0) {
          await trx
            .insertInto("audit_logs")
            .values({
              actor_id: Number(auth.user.id),
              action: "torrent.update",
              target_type: "torrent",
              target_id: String(id),
              detail_json: JSON.stringify({ changed }),
              ip: request.ip,
              created_at: now,
            })
            .execute();
        }
      });

      return updateStaffTorrentResponse.parse({
        ok: true,
        changed,
        affects_traffic: changed.includes("promo"),
      });
    });

    /**
     * 促销取值列表：前端下拉用，避免在两端各写一份枚举。
     * 返回值与 `promo` 契约一致。
     */
    app.get(`${API_PREFIX}/staff/torrents/promo-options`, async (request) => {
      requirePermission(request, PERMISSIONS.staffReview);
      return { options: promo.options };
    });
  };
}
