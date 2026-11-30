import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  claimState,
  claimsResponse,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { loadSettings } from "../lib/settings.js";
import { HttpProblem, notFound } from "../lib/problem.js";
import {
  activeClaimOf,
  createClaim,
  giveUpClaim,
  listMyClaims,
  settleClaims,
  type ClaimsPolicy,
} from "../lib/claims.js";

/**
 * 种子认领接口。
 *
 * 认领本身只需登录；开关在站点设置里（默认关闭）。
 * 结算既能由定时任务跑，也允许站务手动触发一次（改完配置想马上看结果）。
 */
export function claimRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    async function policyOf(): Promise<ClaimsPolicy> {
      const settings = await loadSettings(db);
      return settings.claims;
    }

    app.get(`${API_PREFIX}/me/claims`, async (request) => {
      const auth = requireAuth(request);
      const policy = await policyOf();
      const items = await listMyClaims(db, Number(auth.user.id), policy);

      return claimsResponse.parse({
        items,
        policy: {
          enabled: policy.enabled,
          ttl_days: policy.ttl_days,
          standard_seed_hours: policy.standard_seed_hours,
          standard_uploaded_times: policy.standard_uploaded_times,
          max_per_user: policy.max_per_user,
          give_up_deduct: policy.give_up_deduct,
          unreached_deduct: policy.unreached_deduct,
        },
      });
    });

    /** 种子详情页用：我是否已认领、能不能认领。 */
    app.get(`${API_PREFIX}/torrents/:id/claim`, async (request) => {
      const auth = request.auth ?? null;
      const torrentId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(torrentId) || torrentId <= 0) {
        throw notFound("torrent_not_found", "种子不存在");
      }
      const policy = await policyOf();
      if (!auth) {
        return claimState.parse({ enabled: policy.enabled, claim: null, reason: "登录后可认领" });
      }

      const [claim, torrent] = await Promise.all([
        activeClaimOf(db, { userId: Number(auth.user.id), torrentId }),
        db.selectFrom("torrents").select("seeders").where("id", "=", torrentId).executeTakeFirst(),
      ]);

      return claimState.parse({
        enabled: policy.enabled,
        claim,
        reason: !policy.enabled
          ? "站点未开启认领"
          : claim
            ? null
            : Number(torrent?.seeders ?? 0) > 0
              ? "该种子已有人做种"
              : null,
      });
    });

    app.post(`${API_PREFIX}/torrents/:id/claim`, async (request, reply) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const torrentId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(torrentId) || torrentId <= 0) {
        throw notFound("torrent_not_found", "种子不存在");
      }

      const policy = await policyOf();
      const id = await createClaim(db, {
        userId: Number(auth.user.id),
        torrentId,
        policy,
      });

      return reply.status(201).send({ ok: true, id });
    });

    app.delete(`${API_PREFIX}/me/claims/:id`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("claim_not_found", "认领不存在");

      const policy = await policyOf();
      const result = await giveUpClaim(db, {
        claimId: id,
        userId: Number(auth.user.id),
        policy,
      });

      return { ok: true, deducted: result.deducted };
    });

    /* ---------------- 站务 ---------------- */

    /** 手动结算一次（改完策略想马上看效果）。 */
    app.post(`${API_PREFIX}/staff/claims/settle`, async (request) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      assertCsrf(request, auth.session);

      const policy = await policyOf();
      const result = await settleClaims(db, { policy });

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "claim.settle",
          target_type: "claim",
          target_id: "batch",
          detail_json: JSON.stringify(result),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true, ...result };
    });
  };
}
