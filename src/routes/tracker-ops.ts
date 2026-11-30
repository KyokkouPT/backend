import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  announceLogsResponse,
  clientRulesResponse,
  clientStatsResponse,
  createClientRuleBody,
  createTrackerUrlBody,
  trackerPolicyResponse,
  trackerUrlsResponse,
  updateClientRuleBody,
  updateTrackerPolicyBody,
  updateTrackerUrlBody,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import {
  clearClientRuleCache,
  isValidPattern,
} from "../lib/client-rules.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { badRequest, conflict, HttpProblem, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import { KNOWN_CLIENT_FAMILIES } from "../tracker/client-id.js";
import {
  TrackerPolicyConflictError,
  loadTrackerPolicy,
  pruneAnnounceLogs,
  runDeadTorrentCleanup,
  saveTrackerPolicy,
} from "../tracker/policy.js";

/**
 * 站务 · Tracker 运营。
 *
 * 包含：Tracker 参数策略（announce 日志、死种清理）、多 Tracker 地址、
 * 客户端分布统计与 announce 日志查看。
 *
 * 这一组接口都不改流量结算逻辑，只做观测与运营配置。
 */
export function trackerOpsRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function requireSettings(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    function requireStaff(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffReview)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    /* ---------------- 策略 ---------------- */

    /* ---------------- 客户端黑白名单 ---------------- */

    app.get(`${API_PREFIX}/staff/client-rules`, async (request) => {
      requireSettings(request);
      const [{ policy }, rows] = await Promise.all([
        loadTrackerPolicy(db),
        db
          .selectFrom("client_rules")
          .selectAll()
          .orderBy("priority", "asc")
          .orderBy("id", "asc")
          .execute(),
      ]);

      return clientRulesResponse.parse({
        mode: policy.client_mode,
        items: rows.map((row) => ({
          id: Number(row.id),
          name: row.name,
          pattern: row.pattern,
          action: row.action === "allow" ? "allow" : "deny",
          priority: Number(row.priority),
          enabled: Number(row.enabled) === 1,
          comment: row.comment ?? null,
        })),
      });
    });

    app.post(`${API_PREFIX}/staff/client-rules`, async (request, reply) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(createClientRuleBody, request.body ?? {});

      if (!isValidPattern(body.pattern)) {
        throw badRequest("invalid_pattern", "正则无法编译，请检查写法（例如 qbittorrent|deluge）");
      }

      const now = Date.now();
      const inserted = await db
        .insertInto("client_rules")
        .values({
          name: body.name.trim(),
          pattern: body.pattern.trim(),
          action: body.action,
          priority: body.priority,
          enabled: body.enabled ? 1 : 0,
          comment: body.comment,
          created_at: now,
          updated_at: now,
        })
        .returning("id")
        .executeTakeFirstOrThrow();

      clearClientRuleCache();
      return reply.status(201).send({ ok: true, id: Number(inserted.id) });
    });

    app.put(`${API_PREFIX}/staff/client-rules/:id`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("rule_not_found", "规则不存在");

      const body = parseOrThrow(updateClientRuleBody, request.body ?? {});
      if (body.pattern !== undefined && !isValidPattern(body.pattern)) {
        throw badRequest("invalid_pattern", "正则无法编译，请检查写法");
      }

      const values: Record<string, unknown> = { updated_at: Date.now() };
      if (body.name !== undefined) values.name = body.name.trim();
      if (body.pattern !== undefined) values.pattern = body.pattern.trim();
      if (body.action !== undefined) values.action = body.action;
      if (body.priority !== undefined) values.priority = body.priority;
      if (body.enabled !== undefined) values.enabled = body.enabled ? 1 : 0;
      if (body.comment !== undefined) values.comment = body.comment;

      const updated = await db
        .updateTable("client_rules")
        .set(values)
        .where("id", "=", id)
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows ?? 0) === 0) throw notFound("rule_not_found", "规则不存在");

      clearClientRuleCache();
      return { ok: true };
    });

    app.delete(`${API_PREFIX}/staff/client-rules/:id`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("rule_not_found", "规则不存在");

      await db.deleteFrom("client_rules").where("id", "=", id).execute();
      clearClientRuleCache();
      return { ok: true };
    });

    app.get(`${API_PREFIX}/staff/tracker-policy`, async (request) => {
      requireSettings(request);
      const { policy, revision } = await loadTrackerPolicy(db);
      return trackerPolicyResponse.parse({ policy, revision });
    });

    app.put(`${API_PREFIX}/staff/tracker-policy`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updateTrackerPolicyBody, request.body ?? {});
      const { revision, ...patch } = body;

      try {
        const saved = await saveTrackerPolicy(db, patch, revision);
        await db
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "tracker_policy.update",
            target_type: "tracker_settings",
            target_id: "1",
            detail_json: JSON.stringify({ changed: Object.keys(patch), revision: saved.revision }),
            ip: request.ip,
            created_at: Date.now(),
          })
          .execute();
        return trackerPolicyResponse.parse({ policy: saved.policy, revision: saved.revision });
      } catch (error) {
        if (error instanceof TrackerPolicyConflictError) {
          throw new HttpProblem(409, "revision_conflict", "策略已被其他管理员修改，请刷新后重试");
        }
        throw error;
      }
    });

    /** 立即跑一次死种清理，方便改完参数马上看结果。 */
    app.post(`${API_PREFIX}/staff/tracker-policy/dead-cleanup`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);

      const result = await runDeadTorrentCleanup(db);
      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "tracker_policy.dead_cleanup",
          target_type: "tracker_settings",
          target_id: "1",
          detail_json: JSON.stringify(result),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return result;
    });

    /** 立即清理过期 announce 日志。 */
    app.post(`${API_PREFIX}/staff/tracker-policy/prune-logs`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const deleted = await pruneAnnounceLogs(db);
      return { deleted };
    });

    /* ---------------- 多 Tracker 地址 ---------------- */

    app.get(`${API_PREFIX}/staff/tracker-urls`, async (request) => {
      requireSettings(request);
      const rows = await db
        .selectFrom("tracker_urls")
        .selectAll()
        .orderBy("display_order", "asc")
        .orderBy("id", "asc")
        .execute();

      return trackerUrlsResponse.parse({
        items: rows.map((row) => ({
          id: Number(row.id),
          url: row.url,
          label: row.label ?? null,
          protocol: (row.protocol as "http" | "https" | "udp") ?? "https",
          display_order: Number(row.display_order),
          enabled: Number(row.enabled) === 1,
        })),
      });
    });

    /** 站内可见的 Tracker 列表（公开读，供客户端配置页展示）。 */
    app.get(`${API_PREFIX}/tracker-urls`, async () => {
      const rows = await db
        .selectFrom("tracker_urls")
        .selectAll()
        .where("enabled", "=", 1)
        .orderBy("display_order", "asc")
        .execute();

      return {
        items: rows.map((row) => ({
          id: Number(row.id),
          url: row.url,
          label: row.label ?? null,
          protocol: row.protocol,
          display_order: Number(row.display_order),
          enabled: true,
        })),
      };
    });

    app.post(`${API_PREFIX}/staff/tracker-urls`, async (request, reply) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(createTrackerUrlBody, request.body ?? {});

      const protocol = detectProtocol(body.url);
      if (protocol === null) {
        throw badRequest("invalid_tracker_url", "Tracker 地址必须是 http://、https:// 或 udp:// 开头");
      }

      const existing = await db
        .selectFrom("tracker_urls")
        .select("id")
        .where("url", "=", body.url.trim())
        .executeTakeFirst();
      if (existing) throw conflict("tracker_url_exists", "该地址已存在");

      await db
        .insertInto("tracker_urls")
        .values({
          url: body.url.trim(),
          label: body.label?.trim() || null,
          protocol,
          display_order: body.display_order ?? 0,
          enabled: 1,
          created_at: Date.now(),
        })
        .execute();

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "tracker_url.create",
          target_type: "tracker_url",
          target_id: body.url.trim(),
          detail_json: null,
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return reply.status(201).send({ ok: true });
    });

    app.put(`${API_PREFIX}/staff/tracker-urls/:id`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("tracker_url_not_found", "地址不存在");

      const body = parseOrThrow(updateTrackerUrlBody, request.body ?? {});

      const row = await db
        .selectFrom("tracker_urls")
        .select("id")
        .where("id", "=", id)
        .executeTakeFirst();
      if (!row) throw notFound("tracker_url_not_found", "地址不存在");

      const patch: Record<string, unknown> = {};
      if (body.label !== undefined) patch.label = body.label?.trim() || null;
      if (body.display_order !== undefined) patch.display_order = body.display_order;
      if (body.enabled !== undefined) patch.enabled = body.enabled ? 1 : 0;

      if (Object.keys(patch).length > 0) {
        await db.updateTable("tracker_urls").set(patch).where("id", "=", id).execute();
        await db
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "tracker_url.update",
            target_type: "tracker_url",
            target_id: String(id),
            detail_json: JSON.stringify({ changed: Object.keys(patch) }),
            ip: request.ip,
            created_at: Date.now(),
          })
          .execute();
      }

      return { ok: true };
    });

    app.delete(`${API_PREFIX}/staff/tracker-urls/:id`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("tracker_url_not_found", "地址不存在");

      const result = await db.deleteFrom("tracker_urls").where("id", "=", id).executeTakeFirst();
      if (Number(result?.numDeletedRows ?? 0) === 0) {
        throw notFound("tracker_url_not_found", "地址不存在");
      }

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "tracker_url.delete",
          target_type: "tracker_url",
          target_id: String(id),
          detail_json: null,
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true };
    });

    /* ---------------- 客户端统计 ---------------- */

    app.get(`${API_PREFIX}/staff/client-stats`, async (request) => {
      requireStaff(request);

      const rows = await db
        .selectFrom("peers")
        .select(["client_family as family"])
        .select((eb) => [
          eb.fn.countAll<number>().as("peers"),
          eb.fn.sum<number>("seeder").as("seeders"),
        ])
        .groupBy("client_family")
        .execute();

      const totals = await db
        .selectFrom("peers")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .executeTakeFirst();

      const labelOf = new Map(KNOWN_CLIENT_FAMILIES.map((item) => [item.family, item.label]));

      const items = rows
        .map((row) => {
          const family = row.family ?? "unknown";
          const peers = Number(row.peers ?? 0);
          const seeders = Number(row.seeders ?? 0);
          return {
            family,
            label: labelOf.get(family) ?? (family === "unknown" ? "Unknown" : family),
            peers,
            seeders,
            leechers: peers - seeders,
          };
        })
        .sort((a, b) => b.peers - a.peers);

      return clientStatsResponse.parse({ items, total: Number(totals?.count ?? 0) });
    });

    /* ---------------- announce 日志 ---------------- */

    app.get(`${API_PREFIX}/staff/announce-logs`, async (request) => {
      requireStaff(request);
      const query = request.query as Record<string, unknown>;
      const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
      const before = Number(query.before);

      let builder = db
        .selectFrom("announce_logs as a")
        .leftJoin("users as u", "u.id", "a.user_id")
        .leftJoin("torrents as t", "t.id", "a.torrent_id")
        .select([
          "a.id as id",
          "u.username as username",
          "t.name as torrent_name",
          "a.event as event",
          "a.ip as ip",
          "a.uploaded as uploaded",
          "a.downloaded as downloaded",
          "a.left_bytes as left_bytes",
          "a.client_name as client_name",
          "a.created_at as created_at",
        ])
        .orderBy("a.id", "desc");

      if (Number.isFinite(before) && before > 0) builder = builder.where("a.id", "<", before);

      const rows = await builder.limit(limit + 1).execute();
      const page = rows.slice(0, limit);

      return announceLogsResponse.parse({
        items: page.map((row) => ({
          id: Number(row.id),
          username: row.username ?? null,
          torrent_name: row.torrent_name ?? null,
          event: row.event ?? null,
          ip: row.ip ?? null,
          uploaded: Number(row.uploaded ?? 0),
          downloaded: Number(row.downloaded ?? 0),
          left: Number(row.left_bytes ?? 0),
          client_name: row.client_name ?? null,
          created_at: Number(row.created_at),
        })),
        next_cursor: rows.length > limit ? Number(page.at(-1)?.id) : null,
      });
    });
  };
}

function detectProtocol(url: string): "http" | "https" | "udp" | null {
  const trimmed = url.trim().toLowerCase();
  if (trimmed.startsWith("https://")) return "https";
  if (trimmed.startsWith("http://")) return "http";
  if (trimmed.startsWith("udp://")) return "udp";
  return null;
}
