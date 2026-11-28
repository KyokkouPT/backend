import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  checkinMakeupBody,
  checkinPolicyResponse,
  checkinResponse,
  checkinStatus,
  updateCheckinPolicyBody,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import {
  CheckinPolicyConflictError,
  checkinStatusFor,
  loadCheckinPolicy,
  performCheckin,
  performMakeup,
  saveCheckinPolicy,
} from "../lib/checkin.js";

/**
 * 每日签到。
 *
 * - `GET /me/checkin`：今日状态（未登录也可读，但返回 enabled=false 用于隐藏入口）；
 * - `POST /me/checkin`：签到；
 * - `POST /me/checkin/makeup`：补签；
 * - `GET/PUT /staff/checkin-policy`：策略（`staff.settings`）。
 */
export function checkinRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function requireSettings(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    app.get(`${API_PREFIX}/me/checkin`, async (request) => {
      const { policy } = await loadCheckinPolicy(db);
      if (!request.auth) {
        // 未登录只暴露开关状态，避免泄露他人数据。
        return checkinStatus.parse({
          enabled: policy.enabled,
          checked_in_today: false,
          streak: 0,
          today_reward: 0,
          next_reward: 0,
          recent_days: [],
          makeup: { available: false, price: 0 },
        });
      }
      return checkinStatus.parse(await checkinStatusFor(db, Number(request.auth.user.id)));
    });

    app.post(`${API_PREFIX}/me/checkin`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);

      const result = await performCheckin(db, Number(auth.user.id));
      return checkinResponse.parse({ ok: true, ...result });
    });

    app.post(`${API_PREFIX}/me/checkin/makeup`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(checkinMakeupBody, request.body ?? {});

      const result = await performMakeup(db, Number(auth.user.id), body.date);
      return checkinResponse.parse({ ok: true, ...result });
    });

    app.get(`${API_PREFIX}/staff/checkin-policy`, async (request) => {
      requireSettings(request);
      const { policy, revision } = await loadCheckinPolicy(db);
      return checkinPolicyResponse.parse({ policy, revision });
    });

    app.put(`${API_PREFIX}/staff/checkin-policy`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updateCheckinPolicyBody, request.body ?? {});
      const { revision, ...patch } = body;

      try {
        const saved = await saveCheckinPolicy(db, patch, revision);
        await db
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "checkin_policy.update",
            target_type: "checkin_policy",
            target_id: "1",
            detail_json: JSON.stringify({ changed: Object.keys(patch), revision: saved.revision }),
            ip: request.ip,
            created_at: Date.now(),
          })
          .execute();
        return checkinPolicyResponse.parse({ policy: saved.policy, revision: saved.revision });
      } catch (error) {
        if (error instanceof CheckinPolicyConflictError) {
          throw new HttpProblem(409, "revision_conflict", "策略已被其他管理员修改，请刷新后重试");
        }
        throw error;
      }
    });
  };
}
