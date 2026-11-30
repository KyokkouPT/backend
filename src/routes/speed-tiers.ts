import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  createSpeedTierBody,
  mySpeedResponse,
  speedTiersResponse,
  updateMySpeedBody,
  updateSpeedTierBody,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import {
  createSpeedTier,
  deleteSpeedTier,
  getUserSpeed,
  listSpeedTiers,
  setUserSpeed,
  updateSpeedTier,
} from "../lib/speed-tiers.js";

/**
 * 速度档接口。
 *
 * - 用户端：读取选项、保存自己的申报（登录 + CSRF）；
 * - 站务端：维护档位字典（`staff.settings`）。
 *
 * 再次强调：这**不影响**实际带宽，Tracker 无法限速。
 */
export function speedTierRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function requireSettings(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes("staff.settings")) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    app.get(`${API_PREFIX}/me/speed`, async (request) => {
      const auth = requireAuth(request);
      const [current, tiers] = await Promise.all([
        getUserSpeed(db, Number(auth.user.id)),
        listSpeedTiers(db),
      ]);

      return mySpeedResponse.parse({
        upload: current.upload,
        download: current.download,
        options: {
          upload: tiers.filter((tier) => tier.kind === "upload"),
          download: tiers.filter((tier) => tier.kind === "download"),
        },
      });
    });

    app.put(`${API_PREFIX}/me/speed`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updateMySpeedBody, request.body ?? {});

      await setUserSpeed(db, {
        userId: Number(auth.user.id),
        uploadSpeedId: body.upload_speed_id,
        downloadSpeedId: body.download_speed_id,
      });

      return { ok: true };
    });

    /* ---------------- 站务 ---------------- */

    app.get(`${API_PREFIX}/staff/speed-tiers`, async (request) => {
      requireSettings(request);
      return speedTiersResponse.parse({ items: await listSpeedTiers(db, { includeDisabled: true }) });
    });

    app.post(`${API_PREFIX}/staff/speed-tiers`, async (request, reply) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(createSpeedTierBody, request.body ?? {});

      const id = await createSpeedTier(db, {
        kind: body.kind,
        name: body.name,
        sortOrder: body.sort_order,
        enabled: body.enabled,
      });

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "speed_tier.create",
          target_type: "speed_tier",
          target_id: String(id),
          detail_json: JSON.stringify({ kind: body.kind, name: body.name }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return reply.status(201).send({ ok: true, id });
    });

    app.put(`${API_PREFIX}/staff/speed-tiers/:id`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("tier_not_found", "档位不存在");

      const body = parseOrThrow(updateSpeedTierBody, request.body ?? {});
      await updateSpeedTier(db, {
        id,
        patch: {
          ...(body.kind === undefined ? {} : { kind: body.kind }),
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.sort_order === undefined ? {} : { sortOrder: body.sort_order }),
          ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
        },
      });

      return { ok: true };
    });

    app.delete(`${API_PREFIX}/staff/speed-tiers/:id`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("tier_not_found", "档位不存在");

      await deleteSpeedTier(db, id);
      return { ok: true };
    });
  };
}
