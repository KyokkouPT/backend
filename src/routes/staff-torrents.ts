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
  deleteStaffTorrentBody,
  restoreStaffTorrentBody,
  setTorrentHotBody,
  bulkMoveBody,
  bulkMoveResponse,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, badRequest, conflict, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import { normalizeFieldValue } from "../lib/torrent-fields.js";
import { createNotification } from "../lib/notifications.js";
import { setTorrentHot } from "../lib/hot.js";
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
  pin_level: number;
  pin_note: string | null;
  anonymous: number;
  hot: number;
  dead_at: number | null;
  delete_reason: string | null;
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
  "t.pin_level as pin_level",
  "t.pin_note as pin_note",
  "t.anonymous as anonymous",
  "t.hot as hot",
  "t.dead_at as dead_at",
  "t.delete_reason as delete_reason",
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

function requireSettings(request: FastifyRequest) {
  const auth = requireAuth(request);
  if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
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
    // 匿名发布对外不暴露上传者；站务列表仍然显示真实发布者，
    // 否则运营无法定位是谁上传的。所以这里按匿名与否区分。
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
    pin_level: Number(row.pin_level ?? 0),
    pin_note: row.pin_note ?? null,
    anonymous: Number(row.anonymous ?? 0) === 1,
    hot: Number(row.hot ?? 0) === 1,
    dead: row.dead_at !== null,
    deleted_at: row.deleted_at === null ? null : Number(row.deleted_at),
    delete_reason: row.delete_reason ?? null,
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
  /** pending / approved / rejected / deleted */
  status?: string;
  promo?: string;
  uploader?: string;
  includeDeleted?: boolean;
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
    ...(status && ["pending", "approved", "rejected", "deleted"].includes(status) ? { status } : {}),
    ...(firstString(query.include_deleted) === "1" ? { includeDeleted: true } : {}),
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

      // 默认只看未删除的；status=deleted 或 include_deleted=1 时才包含已删除。
      const includeDeleted = filters.status === "deleted" || filters.includeDeleted === true;

      let builder = db
        .selectFrom("torrents as t")
        .innerJoin("sections as s", "s.id", "t.section_id")
        .innerJoin("categories as c", "c.id", "t.category_id")
        .leftJoin("users as u", "u.id", "t.uploader_id")
        .select(LIST_COLUMNS);

      if (!includeDeleted) builder = builder.where("t.deleted_at", "is", null);
      if (filters.status === "deleted") builder = builder.where("t.deleted_at", "is not", null);

      if (filters.section) builder = builder.where("s.slug", "=", filters.section);
      if (filters.status && filters.status !== "deleted") {
        builder = builder.where("t.status", "=", filters.status);
      }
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
        .select((eb) => eb.fn.countAll<number>().as("count"));

      if (!includeDeleted) countBuilder = countBuilder.where("t.deleted_at", "is", null);
      if (filters.status === "deleted") {
        countBuilder = countBuilder.where("t.deleted_at", "is not", null);
      }
      if (filters.section) countBuilder = countBuilder.where("s.slug", "=", filters.section);
      if (filters.status && filters.status !== "deleted") {
        countBuilder = countBuilder.where("t.status", "=", filters.status);
      }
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
        // 站务详情不过滤 deleted_at：删除后仍要能打开页面才能恢复。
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
        .executeTakeFirst()) as unknown as StaffTorrentRow | undefined;
      if (!current) throw notFound("torrent_not_found", "种子不存在");
      // 已删除的种子只能恢复，不能编辑，否则改动会在恢复后突然出现。
      if (current.deleted_at !== null) {
        throw conflict("torrent_deleted", "该种子已删除，请先恢复再编辑");
      }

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

      // 权限先于「是否有变更」判断：否则把值设成与当前相同就能绕过权限检查。
      if (body.pin_level !== undefined && !auth.permissions.includes(PERMISSIONS.torrentPin)) {
        throw new HttpProblem(403, "forbidden", "没有置顶权限");
      }
      if (body.pin_level !== undefined && body.pin_level !== Number(current.pin_level)) {
        patch.pin_level = body.pin_level;
        changed.push("pin_level");
      }

      if (body.pin_note !== undefined) {
        const next = body.pin_note === null || body.pin_note.trim() === "" ? null : body.pin_note.trim();
        if (next !== current.pin_note) {
          patch.pin_note = next;
          changed.push("pin_note");
        }
      }

      if (body.anonymous !== undefined && !auth.permissions.includes(PERMISSIONS.torrentAnonymous)) {
        throw new HttpProblem(403, "forbidden", "没有匿名发布权限");
      }
      if (body.anonymous !== undefined) {
        const next = body.anonymous ? 1 : 0;
        if (next !== Number(current.anonymous)) {
          patch.anonymous = next;
          changed.push("anonymous");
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

    /** 软删除：隐藏种子并通知发布者；数据保留，可恢复。 */
    app.delete(`${API_PREFIX}/staff/torrents/:id`, async (request) => {
      const auth = requirePermission(request, PERMISSIONS.torrentDelete);
      assertCsrf(request, auth.session);

      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");

      const body = parseOrThrow(deleteStaffTorrentBody, request.body ?? {});

      const torrent = await db
        .selectFrom("torrents")
        .select(["id", "name", "uploader_id", "deleted_at"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!torrent) throw notFound("torrent_not_found", "种子不存在");
      if (torrent.deleted_at !== null) {
        throw conflict("already_deleted", "该种子已被删除");
      }

      const now = Date.now();
      await db.transaction().execute(async (trx) => {
        await trx
          .updateTable("torrents")
          .set({ deleted_at: now, delete_reason: body.reason.trim() })
          .where("id", "=", id)
          .execute();

        await trx
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "torrent.delete",
            target_type: "torrent",
            target_id: String(id),
            detail_json: JSON.stringify({ reason: body.reason.trim() }),
            ip: request.ip,
            created_at: now,
          })
          .execute();
      });

      // 删除必须通知发布者，否则作者只会看到种子莫名消失。
      await createNotification(db, {
        userId: Number(torrent.uploader_id),
        kind: "torrent",
        title: "种子已被删除",
        body: `「${torrent.name}」已被站务删除。原因：${body.reason.trim()}`,
        linkUrl: null,
      });

      return { ok: true, deleted_at: now };
    });

    /** 恢复被软删除的种子。 */
    app.post(`${API_PREFIX}/staff/torrents/:id/restore`, async (request) => {
      const auth = requirePermission(request, PERMISSIONS.torrentDelete);
      assertCsrf(request, auth.session);

      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");

      const body = parseOrThrow(restoreStaffTorrentBody, request.body ?? {});

      const torrent = await db
        .selectFrom("torrents")
        .select(["id", "name", "uploader_id", "deleted_at"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!torrent) throw notFound("torrent_not_found", "种子不存在");
      if (torrent.deleted_at === null) throw conflict("not_deleted", "该种子未被删除");

      const now = Date.now();
      await db.transaction().execute(async (trx) => {
        await trx
          .updateTable("torrents")
          .set({ deleted_at: null, delete_reason: null })
          .where("id", "=", id)
          .execute();

        await trx
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "torrent.restore",
            target_type: "torrent",
            target_id: String(id),
            detail_json: JSON.stringify({
              reason: body.reason?.trim() || null,
              previous_reason: torrent.deleted_at === null ? null : undefined,
            }),
            ip: request.ip,
            created_at: now,
          })
          .execute();
      });

      return { ok: true };
    });

    /**
     * 促销取值列表：前端下拉用，避免在两端各写一份枚举。
     * 返回值与 `promo` 契约一致。
     */
    app.get(`${API_PREFIX}/staff/torrents/promo-options`, async (request) => {
      requirePermission(request, PERMISSIONS.staffReview);
      return { options: promo.options };
    });

    /** 人工设置热门标记；自动重算不会覆盖 manual 来源。 */
    app.put(`${API_PREFIX}/staff/torrents/:id/hot`, async (request) => {
      const auth = requirePermission(request, PERMISSIONS.torrentPin);
      assertCsrf(request, auth.session);

      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");

      const body = parseOrThrow(setTorrentHotBody, request.body ?? {});

      const torrent = await db
        .selectFrom("torrents")
        .select(["id", "deleted_at"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!torrent) throw notFound("torrent_not_found", "种子不存在");
      if (torrent.deleted_at !== null) {
        throw conflict("torrent_deleted", "该种子已删除，请先恢复");
      }

      await setTorrentHot(db, id, body.hot);
      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "torrent.hot",
          target_type: "torrent",
          target_id: String(id),
          detail_json: JSON.stringify({ hot: body.hot }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true, hot: body.hot };
    });

    /**
     * 批量移动分区。
     *
     * 逐个处理而不是一条 UPDATE：换分区后字段定义会变，
     * 需要按新分区的必填字段校验；一条 SQL 无法表达这个语义。
     * 单条失败不影响其余，结果里返回跳过原因。
     */
    app.post(`${API_PREFIX}/staff/torrents/bulk-move`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(bulkMoveBody, request.body ?? {});

      const section = await db
        .selectFrom("sections")
        .select(["id", "slug", "config_json"])
        .where("slug", "=", body.section)
        .executeTakeFirst();
      if (!section) throw badRequest("invalid_section", "分区不存在");

      const category = await db
        .selectFrom("categories")
        .select(["id", "slug"])
        .where("section_id", "=", section.id)
        .where("slug", "=", body.category)
        .executeTakeFirst();
      if (!category) throw badRequest("invalid_category", "该分类不属于目标分区");

      const targetFields = parseSectionFields(section.config_json).filter((field) => field.required);

      const rows = await db
        .selectFrom("torrents")
        .select(["id", "name", "deleted_at", "meta_json"])
        .where(
          "id",
          "in",
          body.ids,
        )
        .execute();

      const found = new Map(rows.map((row) => [Number(row.id), row]));
      const skipped: { id: number; reason: string }[] = [];
      let moved = 0;
      const now = Date.now();

      for (const id of body.ids) {
        const row = found.get(id);
        if (!row) {
          skipped.push({ id, reason: "种子不存在" });
          continue;
        }
        if (row.deleted_at !== null) {
          skipped.push({ id, reason: "种子已删除" });
          continue;
        }

        // 目标分区的必填字段必须已有值，否则移动后数据不完整。
        const meta = parseMeta(row.meta_json);
        const missing = targetFields.filter((field) => {
          const value = meta[field.key];
          return value === undefined || value === "";
        });
        if (missing.length > 0) {
          skipped.push({
            id,
            reason: `缺少目标分区必填字段：${missing.map((field) => field.label).join("、")}`,
          });
          continue;
        }

        await db
          .updateTable("torrents")
          .set({ section_id: Number(section.id), category_id: Number(category.id) })
          .where("id", "=", id)
          .execute();
        moved += 1;
      }

      if (moved > 0) {
        await db
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "torrent.bulk_move",
            target_type: "section",
            target_id: `${body.section}/${body.category}`,
            detail_json: JSON.stringify({ moved, skipped: skipped.length, ids: body.ids }),
            ip: request.ip,
            created_at: now,
          })
          .execute();
      }

      return bulkMoveResponse.parse({ moved, skipped });
    });
  };
}
