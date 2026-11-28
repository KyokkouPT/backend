import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  hotPolicyResponse,
  updateHotPolicyBody,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import {
  HotPolicyConflictError,
  loadHotPolicy,
  recomputeHot,
  saveHotPolicy,
} from "../lib/hot.js";

/**
 * 站务 · 自动热门策略。
 *
 * 与促销策略同样的模式：`staff.settings` 权限 + `revision` 乐观锁 + 默认关闭。
 * 额外提供「立即重算」，方便改完参数马上看到结果而不用等定时任务。
 */
export function hotRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function requireSettings(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    app.get(`${API_PREFIX}/staff/hot-policy`, async (request) => {
      requireSettings(request);
      const { policy, revision } = await loadHotPolicy(db);
      return hotPolicyResponse.parse({ policy, revision });
    });

    app.put(`${API_PREFIX}/staff/hot-policy`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updateHotPolicyBody, request.body ?? {});

      const { revision, ...patch } = body;

      try {
        const saved = await saveHotPolicy(db, patch, revision);

        await db
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "hot_policy.update",
            target_type: "hot_policy",
            target_id: "1",
            detail_json: JSON.stringify({ changed: Object.keys(patch), revision: saved.revision }),
            ip: request.ip,
            created_at: Date.now(),
          })
          .execute();

        return hotPolicyResponse.parse({ policy: saved.policy, revision: saved.revision });
      } catch (error) {
        if (error instanceof HotPolicyConflictError) {
          throw new HttpProblem(409, "revision_conflict", "策略已被其他管理员修改，请刷新后重试");
        }
        throw error;
      }
    });

    /** 立即重算一次热门标记。 */
    app.post(`${API_PREFIX}/staff/hot-policy/recompute`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);

      const result = await recomputeHot(db);

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "hot_policy.recompute",
          target_type: "hot_policy",
          target_id: "1",
          detail_json: JSON.stringify(result),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return result;
    });
  };
}
