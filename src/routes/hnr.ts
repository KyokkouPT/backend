import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  hnrObligationsResponse,
  hnrPardonBulkBody,
  hnrPardonBulkResponse,
  hnrPardonBody,
  hnrPoliciesResponse,
  hnrRevokeBulkBody,
  hnrRevokeBulkResponse,
  myHnrResponse,
  updateHnrPolicyBody,
  autoRulesResponse,
  createAutoRuleBody,
  updateAutoRuleBody,
  autoRuleRunResponse,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import { loadSettings } from "../lib/settings.js";
import { listAutoRules, runAutoRules } from "../lib/auto-rules.js";
import {
  listHnrObligations,
  listHnrPolicies,
  listMyHnr,
  pardonHnrObligations,
  revokeHnrPardon,
  saveHnrPolicy,
  settleHnr,
} from "../lib/hnr.js";

/**
 * H&R 运营。
 *
 * - 策略读写与义务列表/豁免属于站务能力（`staff.users`）；
 * - 策略属于站点配置，额外要求 `staff.settings` 才能保存。
 *
 * 豁免必须带理由并写审计；`reached` 与已 `pardoned` 的记录不会被重复处理。
 */
export function hnrRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function requireUsers(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffUsers)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    function requireSettings(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    /* ---------------- 用户侧 ---------------- */

    app.get(`${API_PREFIX}/me/hnr`, async (request) => {
      const auth = requireAuth(request);
      const result = await listMyHnr(db, Number(auth.user.id));
      return myHnrResponse.parse({ items: result.items, active_count: result.activeCount });
    });

    /* ---------------- 站务：策略 ---------------- */

    app.get(`${API_PREFIX}/staff/hnr/policies`, async (request) => {
      requireUsers(request);
      const [items, settings] = await Promise.all([listHnrPolicies(db), loadSettings(db)]);
      return hnrPoliciesResponse.parse({
        global_enabled: settings.hnr.enabled,
        allow_new_policies: settings.hnr.allow_new_policies,
        items: items.map((item) => ({
          id: item.id,
          section_id: item.section_id,
          section_slug: item.section_slug,
          section_name: item.section_name,
          enabled: item.enabled === 1,
          include_rate: item.include_rate,
          min_download: item.min_download,
          seed_seconds: item.seed_seconds,
          deadline_days: item.deadline_days,
          exempt_users: item.exempt_users,
          exempt_classes: item.exempt_classes,
          requirement: item.requirement,
          min_ratio: item.min_ratio,
          exempt_min_class_rank: item.exempt_min_class_rank,
        })),
      });
    });

    app.put(`${API_PREFIX}/staff/hnr/policies`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updateHnrPolicyBody, request.body ?? {});

      const saved = await saveHnrPolicy(db, {
        sectionSlug: body.section_slug,
        enabled: body.enabled,
        includeRate: body.include_rate,
        minDownload: body.min_download,
        seedSeconds: body.seed_seconds,
        deadlineDays: body.deadline_days,
        exemptUserIds: body.exempt_user_ids,
        exemptClassSlugs: body.exempt_class_slugs,
        requirement: body.requirement,
        minRatio: body.min_ratio,
        exemptMinClassRank: body.exempt_min_class_rank,
      });

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "hnr_policy.save",
          target_type: "hnr_policy",
          target_id: body.section_slug ?? "global",
          detail_json: JSON.stringify({
            enabled: body.enabled,
            include_rate: body.include_rate,
            min_download: body.min_download,
            seed_seconds: body.seed_seconds,
            deadline_days: body.deadline_days,
            exempt_users: body.exempt_user_ids,
            exempt_classes: body.exempt_class_slugs,
            requirement: body.requirement,
            min_ratio: body.min_ratio,
            exempt_min_class_rank: body.exempt_min_class_rank,
          }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true, section_id: saved.sectionId };
    });

    /* ---------------- 站务：义务列表与豁免 ---------------- */

    app.get(`${API_PREFIX}/staff/hnr/obligations`, async (request) => {
      requireUsers(request);
      const query = request.query as Record<string, unknown>;
      const text = (key: string): string | undefined =>
        typeof query[key] === "string" && (query[key] as string).length > 0
          ? (query[key] as string)
          : undefined;
      const num = (key: string): number | undefined => {
        const raw = Number(query[key]);
        return Number.isFinite(raw) ? raw : undefined;
      };

      const result = await listHnrObligations(db, {
        ...(text("status") ? { status: text("status")! } : {}),
        ...(text("username") ? { username: text("username")! } : {}),
        ...(text("section") ? { sectionSlug: text("section")! } : {}),
        ...(num("limit") !== undefined ? { limit: num("limit")! } : {}),
        ...(num("before") !== undefined ? { before: num("before")! } : {}),
      });

      return hnrObligationsResponse.parse({
        items: result.items.map((item) => ({
          ...item,
          status: item.status as "inspecting" | "reached" | "unreached" | "pardoned",
        })),
        next_cursor: result.nextCursor,
        counts: result.counts,
      });
    });

    app.post(`${API_PREFIX}/staff/hnr/obligations/:id/pardon`, async (request) => {
      const auth = requireUsers(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("hnr_not_found", "H&R 记录不存在");

      const body = parseOrThrow(hnrPardonBody, request.body ?? {});

      const result = await pardonHnrObligations(db, {
        ids: [id],
        actorId: Number(auth.user.id),
        reason: body.reason,
      });

      if (result.pardoned === 0) {
        const skipped = result.skipped[0];
        throw new HttpProblem(409, "hnr_not_pardoned", skipped?.reason ?? "未能豁免该记录");
      }

      return { ok: true, pardoned: 1, skipped: result.skipped };
    });

    app.post(`${API_PREFIX}/staff/hnr/obligations/pardon-bulk`, async (request) => {
      const auth = requireUsers(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(hnrPardonBulkBody, request.body ?? {});

      const result = await pardonHnrObligations(db, {
        ids: body.ids,
        actorId: Number(auth.user.id),
        reason: body.reason,
      });

      return hnrPardonBulkResponse.parse({
        pardoned: result.pardoned,
        skipped: result.skipped,
      });
    });

    app.post(`${API_PREFIX}/staff/hnr/obligations/:id/revoke`, async (request) => {
      const auth = requireUsers(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("hnr_not_found", "H&R 记录不存在");

      const body = parseOrThrow(hnrPardonBody, request.body ?? {});

      const result = await revokeHnrPardon(db, {
        ids: [id],
        actorId: Number(auth.user.id),
        reason: body.reason,
      });

      if (result.revoked === 0) {
        const skipped = result.skipped[0];
        throw new HttpProblem(409, "hnr_not_revoked", skipped?.reason ?? "未能撤销该豁免");
      }

      return { ok: true, revoked: 1, skipped: result.skipped };
    });

    app.post(`${API_PREFIX}/staff/hnr/obligations/revoke-bulk`, async (request) => {
      const auth = requireUsers(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(hnrRevokeBulkBody, request.body ?? {});

      const result = await revokeHnrPardon(db, {
        ids: body.ids,
        actorId: Number(auth.user.id),
        reason: body.reason,
      });

      return hnrRevokeBulkResponse.parse({ revoked: result.revoked, skipped: result.skipped });
    });

    /* ---------------- 自动化规则 ---------------- */

    app.get(`${API_PREFIX}/staff/auto-rules`, async (request) => {
      requireUsers(request);
      return autoRulesResponse.parse({ items: await listAutoRules(db) });
    });

    app.post(`${API_PREFIX}/staff/auto-rules`, async (request, reply) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(createAutoRuleBody, request.body ?? {});

      const now = Date.now();
      const inserted = await db
        .insertInto("auto_rules")
        .values({
          name: body.name.trim(),
          kind: body.kind,
          params_json: JSON.stringify(body.params),
          enabled: body.enabled ? 1 : 0,
          created_at: now,
          updated_at: now,
        })
        .returning("id")
        .executeTakeFirstOrThrow();

      return reply.status(201).send({ ok: true, id: Number(inserted.id) });
    });

    app.put(`${API_PREFIX}/staff/auto-rules/:id`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("rule_not_found", "规则不存在");

      const body = parseOrThrow(updateAutoRuleBody, request.body ?? {});
      const values: Record<string, unknown> = { updated_at: Date.now() };
      if (body.name !== undefined) values.name = body.name.trim();
      if (body.params !== undefined) values.params_json = JSON.stringify(body.params);
      if (body.enabled !== undefined) values.enabled = body.enabled ? 1 : 0;

      const updated = await db.updateTable("auto_rules").set(values).where("id", "=", id).executeTakeFirst();
      if (Number(updated.numUpdatedRows ?? 0) === 0) throw notFound("rule_not_found", "规则不存在");

      return { ok: true };
    });

    app.delete(`${API_PREFIX}/staff/auto-rules/:id`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("rule_not_found", "规则不存在");
      await db.deleteFrom("auto_rules").where("id", "=", id).execute();
      return { ok: true };
    });

    /** 手动跑一次所有启用的规则（改完参数想立刻看效果）。 */
    app.post(`${API_PREFIX}/staff/auto-rules/run`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);

      const results = await runAutoRules(db);
      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "auto_rules.run",
          target_type: "auto_rules",
          target_id: "batch",
          detail_json: JSON.stringify(results),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      // 契约里的字段是 snake_case；这里做一次映射，别把 dryRun 直接丢给 zod。
      return autoRuleRunResponse.parse({
        ok: true,
        results: results.map((item) => ({
          rule: item.rule,
          acted: item.acted,
          skipped: item.skipped,
          dry_run: item.dryRun,
        })),
      });
    });

    /** 手动跑一次结算，方便运营改完策略后立刻看到结果。 */
    app.post(`${API_PREFIX}/staff/hnr/settle`, async (request) => {
      const auth = requireUsers(request);
      assertCsrf(request, auth.session);

      const changed = await settleHnr(db);

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "hnr.settle",
          target_type: "hnr_obligation",
          target_id: "batch",
          detail_json: JSON.stringify({ changed }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true, changed };
    });
  };
}
