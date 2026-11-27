import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  promoPolicyResponse,
  updatePromoPolicyBody,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import { loadPromoPolicy, PromoPolicyConflictError, savePromoPolicy } from "../lib/promo-policy.js";

/**
 * 站务 · 促销策略。
 *
 * 策略会直接改变 Tracker 流量结算，所以：
 * - 只有 `staff.settings` 能读写；
 * - 带 `revision` 乐观锁，避免并发覆盖；
 * - 默认全关，启用属于运营决策，不在升级时自动打开。
 */
export function promoRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function requireSettings(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    app.get(`${API_PREFIX}/staff/promo-policy`, async (request) => {
      requireSettings(request);
      const { policy, revision } = await loadPromoPolicy(db);
      return promoPolicyResponse.parse({ policy, revision });
    });

    app.put(`${API_PREFIX}/staff/promo-policy`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updatePromoPolicyBody, request.body ?? {});

      const { revision, ...patch } = body;

      // 全站促销结束时间必须是未来，否则保存后立刻失效，容易被误认为没生效。
      if (patch.site_promo_ends_at !== undefined && patch.site_promo_ends_at !== null) {
        if (patch.site_promo_ends_at <= Date.now()) {
          throw new HttpProblem(400, "invalid_promo_end", "全站促销结束时间必须晚于当前时间", [
            { path: "site_promo_ends_at", message: "必须晚于当前时间" },
          ]);
        }
      }

      // 启用全站促销但没给结束时间时，允许（手动关闭前一直有效），但要明确告知。
      try {
        const saved = await savePromoPolicy(db, patch, revision);

        await db
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "promo_policy.update",
            target_type: "promo_policy",
            target_id: "1",
            detail_json: JSON.stringify({ changed: Object.keys(patch), revision: saved.revision }),
            ip: request.ip,
            created_at: Date.now(),
          })
          .execute();

        return promoPolicyResponse.parse({ policy: saved.policy, revision: saved.revision });
      } catch (error) {
        if (error instanceof PromoPolicyConflictError) {
          throw new HttpProblem(409, "revision_conflict", "策略已被其他管理员修改，请刷新后重试");
        }
        throw error;
      }
    });
  };
}
