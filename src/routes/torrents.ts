import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  sectionField,
  torrentDetail,
  torrentListResponse,
  uploadResponse,
  zeroBonusBody,
  zeroBonusResponse,
  type TorrentDetail,
} from "@kyokkou/contracts";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/db.js";
import { requireAuth } from "../auth/csrf.js";
import { assertCsrf } from "../auth/csrf.js";
import { computePermissions, loadClassById, loadClassBySlug, loadOverrides } from "../lib/classes.js";
import { parseTorrent, rewriteAnnounce } from "../lib/bencode.js";
import { parseDownHashUid, verifyDownHash } from "../lib/downhash.js";
import { assertDownloadRulesAccepted } from "../lib/download-rules.js";
import { HttpProblem, badRequest, conflict, notFound, unauthorized } from "../lib/problem.js";
import { loadSettings } from "../lib/settings.js";
import { parseOrThrow } from "../lib/validate.js";
import { listTorrents, loadTorrentDetail, promoResolverFrom } from "../lib/torrent-query.js";
import { loadFieldDefinitions, parseListQuery } from "../lib/torrent-filters.js";
import { loadPromoPolicy } from "../lib/promo-policy.js";
import { rollRandomPromo } from "../lib/promo.js";
import { isFilledFieldValue, normalizeFieldValue } from "../lib/torrent-fields.js";
import { numberCount } from "../lib/serialize.js";

const MAX_TORRENT_BYTES = 5 * 1024 * 1024;
const PROMO_VALUES = new Set(["free", "2x", "50", "30", "none"]);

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

export function torrentRoutes(deps: { db: Db; config: AppConfig }): FastifyPluginAsync {
  return async (app) => {
    const { db, config } = deps;

    app.get(`${API_PREFIX}/torrents`, async (request) => {
      const query = request.query as Record<string, unknown>;
      const section = typeof query.section === "string" && query.section.length > 0 ? query.section : undefined;
      const fieldDefs = await loadFieldDefinitions(db, section);
      const filters = parseListQuery(query, fieldDefs, { defaultLimit: 20, maxLimit: 50 });
      const viewerId = request.auth ? Number(request.auth.user.id) : null;
      // 促销策略一次加载，列表内所有行复用同一个解析器。
      const { policy } = await loadPromoPolicy(db);
      const result = await listTorrents(db, filters, viewerId, promoResolverFrom(policy));
      return torrentListResponse.parse({ items: result.items, next_cursor: result.nextCursor });
    });

    app.get(`${API_PREFIX}/torrents/:id`, async (request) => {
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");

      const viewerId = request.auth ? Number(request.auth.user.id) : null;
      const { policy } = await loadPromoPolicy(db);
      const detail = await loadTorrentDetail(db, id, viewerId, promoResolverFrom(policy));
      if (!detail) throw notFound("torrent_not_found", "种子不存在");

      return torrentDetail.parse(detail);
    });

    app.post(`${API_PREFIX}/torrents`, async (request, reply) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes("torrent.upload")) {
        throw new HttpProblem(403, "forbidden", "当前等级不能发布种子");
      }
      assertCsrf(request, auth.session);

      let fileBuffer: Buffer | null = null;
      const fields: Record<string, string> = {};

      const parts = request.parts();
      for await (const part of parts) {
        if (part.type === "file") {
          if (part.fieldname !== "file" || fileBuffer) {
            await part.toBuffer();
            continue;
          }
          const chunks: Buffer[] = [];
          for await (const chunk of part.file) chunks.push(Buffer.from(chunk));
          if (part.file.truncated) {
            throw new HttpProblem(413, "upload_too_large", "种子文件不能超过 5MB");
          }
          fileBuffer = Buffer.concat(chunks);
        } else {
          fields[part.fieldname] = String(part.value ?? "");
        }
      }

      if (!fileBuffer || fileBuffer.length === 0) {
        throw badRequest("file_required", "请选择 .torrent 文件");
      }
      if (fileBuffer.length > MAX_TORRENT_BYTES) {
        throw new HttpProblem(413, "upload_too_large", "种子文件不能超过 5MB");
      }

      let parsed;
      try {
        parsed = parseTorrent(fileBuffer);
      } catch {
        throw badRequest("invalid_torrent", "无法解析 .torrent 文件");
      }

      const duplicate = await db
        .selectFrom("torrents")
        .select("id")
        .where("info_hash", "=", parsed.infoHash)
        .executeTakeFirst();
      if (duplicate) throw conflict("duplicate_info_hash", "该种子已经存在");

      const sectionSlug = fields.section;
      const categorySlug = fields.category;
      if (!sectionSlug || !categorySlug) {
        throw badRequest("section_required", "请选择分区与分类");
      }

      const section = await db
        .selectFrom("sections")
        .selectAll()
        .where("slug", "=", sectionSlug)
        .executeTakeFirst();
      const category = section
        ? await db
            .selectFrom("categories")
            .select("id")
            .where("section_id", "=", section.id)
            .where("slug", "=", categorySlug)
            .executeTakeFirst()
        : undefined;
      if (!section || !category) throw badRequest("invalid_category", "分区或分类不存在");

      let sectionConfig: { fields?: unknown } = {};
      try {
        const parsedConfig: unknown = JSON.parse(section.config_json);
        if (typeof parsedConfig === "object" && parsedConfig !== null) {
          sectionConfig = parsedConfig as { fields?: unknown };
        }
      } catch {
        /* 空配置 */
      }
      const fieldDefsResult = sectionField.array().safeParse(sectionConfig.fields ?? []);
      const fieldDefs = fieldDefsResult.success ? fieldDefsResult.data : [];

      let meta: Record<string, string | number | boolean> = {};
      if (fields.meta) {
        try {
          const parsedMeta: unknown = JSON.parse(fields.meta);
          if (typeof parsedMeta !== "object" || parsedMeta === null || Array.isArray(parsedMeta)) {
            throw new Error("meta must be an object");
          }
          for (const [key, value] of Object.entries(parsedMeta)) {
            if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
              meta[key] = value;
            }
          }
        } catch {
          throw badRequest("invalid_meta", "字段信息不是合法的 JSON 对象");
        }
      }

      for (const def of fieldDefs.filter((item) => item.required)) {
        if (!isFilledFieldValue(def, meta[def.key])) {
          throw new HttpProblem(400, "field_required", `请填写「${def.label}」`, [
            { path: `meta.${def.key}`, message: "必填字段" },
          ]);
        }
      }

      // 按字段类型规范化：布尔存 1/0，数字同时写 value_number；无法识别则报错。
      const normalizedFields = new Map<string, { text: string; number: number | null }>();
      for (const def of fieldDefs) {
        const raw = meta[def.key];
        if (raw === undefined || raw === "") continue;
        const normalized = normalizeFieldValue(def, raw);
        if (normalized === null) {
          throw new HttpProblem(400, "field_invalid", `「${def.label}」的取值不合法`, [
            { path: `meta.${def.key}`, message: "字段值不合法" },
          ]);
        }
        normalizedFields.set(def.key, normalized);
      }

      let promo = fields.promo && PROMO_VALUES.has(fields.promo) ? fields.promo : "none";
      const zeroBonus = fields.zero_bonus === "true" || fields.zero_bonus === "1";
      // 发布者自选这颗种子是否受 H&R 考核：inherit / on / off。
      const hrMode =
        fields.hr === "on" || fields.hr === "off" ? fields.hr : "inherit";
      const name = (fields.name?.trim() || parsed.name).slice(0, 255);
      const description = fields.description?.trim() ? fields.description.trim() : null;

      // 随机促销与自动促销只在上传时决定一次，写进库后保持稳定。
      const { policy: promoPolicy } = await loadPromoPolicy(db);
      if (promo === "none") {
        const rolled = rollRandomPromo(promoPolicy);
        if (rolled !== null) promo = rolled;
      }
      const promoSource = "torrent";

      const settings = await loadSettings(db);
      const published = await db
        .selectFrom("torrents")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .where("uploader_id", "=", Number(auth.user.id))
        .where("status", "=", "approved")
        .where("deleted_at", "is", null)
        .executeTakeFirst();

      const trustedByRole = auth.permissions.includes("torrent.auto_approve");
      const trustedByCount =
        settings.review.auto_approve_trusted &&
        numberCount(published) >= settings.review.trusted_min_approved;
      const status = trustedByRole || trustedByCount ? "approved" : "pending";
      const now = Date.now();

      await db
        .insertInto("torrents")
        .values({
          info_hash: parsed.infoHash,
          name,
          section_id: Number(section.id),
          category_id: Number(category.id),
          uploader_id: Number(auth.user.id),
          size: parsed.totalSize,
          files_count: parsed.files.length,
          status,
          promo,
          promo_source: promoSource,
          zero_bonus: zeroBonus ? 1 : 0,
          hr: hrMode,
          seeders: 0,
          leechers: 0,
          completed: 0,
          description,
          meta_json: JSON.stringify(meta),
          torrent_blob: fileBuffer,
          created_at: now,
          approved_at: status === "approved" ? now : null,
          deleted_at: null,
        })
        .execute();

      const inserted = await db
        .selectFrom("torrents")
        .select("id")
        .where("info_hash", "=", parsed.infoHash)
        .executeTakeFirstOrThrow();
      const torrentId = Number(inserted.id);

      if (parsed.files.length > 0) {
        await db
          .insertInto("torrent_files")
          .values(parsed.files.map((file) => ({ torrent_id: torrentId, path: file.path, size: file.size })))
          .execute();
      }

      const fieldValues = [...normalizedFields.entries()].map(([key, value]) => ({
        torrent_id: torrentId,
        field_key: key,
        value_text: value.text.slice(0, 255),
        value_number: value.number,
      }));
      if (fieldValues.length > 0) {
        await db.insertInto("torrent_field_values").values(fieldValues).execute();
      }

      const tagNames = (fields.tags ?? "")
        .split(",")
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0);
      const tagIds = await ensureTagIds(db, tagNames);
      if (tagIds.length > 0) {
        await db
          .insertInto("torrent_tags")
          .values(tagIds.map((tagId) => ({ torrent_id: torrentId, tag_id: tagId })))
          .execute();
      }

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "torrent.upload",
          target_type: "torrent",
          target_id: String(torrentId),
          detail_json: JSON.stringify({ info_hash: parsed.infoHash, status, zero_bonus: zeroBonus }),
          ip: request.ip,
          created_at: now,
        })
        .execute();

      return reply.status(201).send(
        uploadResponse.parse({
          id: torrentId,
          status,
          message: status === "approved" ? "已通过审核并公开" : "已提交，等待审核",
        }),
      );
    });

    app.put(`${API_PREFIX}/torrents/:id/zero-bonus`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");
      const body = parseOrThrow(zeroBonusBody, request.body ?? {});

      const torrent = await db
        .selectFrom("torrents")
        .select(["id", "uploader_id", "deleted_at"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!torrent || torrent.deleted_at !== null) throw notFound("torrent_not_found", "种子不存在");

      const owner = Number(torrent.uploader_id) === Number(auth.user.id);
      const canEdit = owner || auth.permissions.includes("torrent.edit");
      if (!canEdit) throw new HttpProblem(403, "forbidden", "没有权限修改该种子");

      await db
        .updateTable("torrents")
        .set({ zero_bonus: body.zero_bonus ? 1 : 0 })
        .where("id", "=", id)
        .execute();
      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "torrent.zero_bonus",
          target_type: "torrent",
          target_id: String(id),
          detail_json: JSON.stringify({ zero_bonus: body.zero_bonus }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return zeroBonusResponse.parse({ ok: true, zero_bonus: body.zero_bonus });
    });

    app.get("/t/:id/download", async (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const id = Number((request.params as { id: string }).id);

      // Cookie 或短期 downhash 二选一：RSS 客户端没有 session。
      let user = request.auth?.user ?? null;
      if (!user) {
        const query = request.query as { downhash?: string };
        if (typeof query.downhash === "string") {
          const uid = parseDownHashUid(query.downhash);
          if (uid !== null) {
            const candidate = await db
              .selectFrom("users")
              .selectAll()
              .where("id", "=", uid)
              .where("status", "=", "active")
              .executeTakeFirst();
            if (
              candidate &&
              verifyDownHash(config.sessionSecret, candidate.passkey, query.downhash, { uid, tid: id })
            ) {
              user = candidate;
            }
          }
        }
      }
      if (!user) throw unauthorized();

      let permissions = request.auth?.permissions ?? [];
      if (!request.auth) {
        const classRow =
          user.class_id === null
            ? await loadClassBySlug(db, "user")
            : await loadClassById(db, Number(user.class_id));
        permissions = computePermissions(classRow, await loadOverrides(db, Number(user.id)));
      }
      if (!permissions.includes("torrent.download")) {
        throw new HttpProblem(403, "forbidden", "当前等级不能下载种子");
      }

      await assertDownloadRulesAccepted(db, Number(user.id));

      const row = await db
        .selectFrom("torrents")
        .select(["id", "name", "torrent_blob", "status", "deleted_at"])
        .where("id", "=", id)
        .executeTakeFirst();

      if (!row || row.status !== "approved" || row.deleted_at !== null) {
        throw notFound("torrent_not_found", "种子不存在");
      }
      if (!row.torrent_blob) {
        throw notFound("torrent_file_missing", "该种子没有可下载的 .torrent 文件");
      }

      let rewritten: Buffer;
      try {
        rewritten = rewriteAnnounce(
          Buffer.from(row.torrent_blob),
          `${config.trackerBaseUrl}/announce/${user.passkey}`,
        );
      } catch {
        throw new HttpProblem(500, "torrent_rewrite_failed", "种子文件解析失败");
      }

      const asciiName =
        row.name.replace(/[^\x20-\x7E]/g, "_").replace(/["\\/]/g, "_").slice(0, 120) || "torrent";

      reply.header("content-type", "application/x-bittorrent");
      reply.header(
        "content-disposition",
        `attachment; filename="${asciiName}.torrent"; filename*=UTF-8''${encodeURIComponent(`${row.name}.torrent`)}`,
      );
      reply.header("cache-control", "no-store");

      return reply.send(rewritten);
    });
  };
}

export type { TorrentDetail };
