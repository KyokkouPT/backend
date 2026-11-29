import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  createMedalBody,
  grantMedalBody,
  medalPolicyResponse,
  medalsResponse,
  revokeMedalBody,
  updateMedalBody,
  updateMedalPolicyBody,
  userMedalsResponse,
  wearMedalBody,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import {
  MedalPolicyConflictError,
  createMedal,
  grantMedal,
  listMedals,
  listUserMedals,
  loadMedalPolicy,
  revokeMedal,
  saveMedalPolicy,
  setMedalWorn,
  updateMedal,
} from "../lib/medals.js";

/**
 * 勋章。
 *
 * - 用户侧：查看自己持有的、佩戴/取消佩戴；
 * - 站务侧：定义管理（`staff.settings`）、发放/撤销（`staff.users`）、策略。
 *
 * 浏览他人主页时也展示佩戴中的勋章（`GET /users/:name/medals`）。
 */
export function medalRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function requireSettings(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    function requireStaffUsers(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffUsers)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    /* ---------------- 用户侧 ---------------- */

    app.get(`${API_PREFIX}/me/medals`, async (request) => {
      const auth = requireAuth(request);
      const id = Number(auth.user.id);

      const [{ policy }, items] = await Promise.all([loadMedalPolicy(db), listUserMedals(db, id)]);
      return userMedalsResponse.parse({
        items,
        max_wear: policy.enabled ? policy.max_wear : 0,
        worn_count: items.filter((item) => item.worn && item.medal.enabled).length,
      });
    });

    app.put(`${API_PREFIX}/me/medals/wear`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(wearMedalBody, request.body ?? {});

      const result = await setMedalWorn(db, {
        userId: Number(auth.user.id),
        medalSlug: body.medal_slug,
        worn: body.worn,
      });

      return {
        ok: true,
        worn: result.worn,
        worn_count: result.wornCount,
        max_wear: result.maxWear,
      };
    });

    /** 公开：某用户佩戴中的勋章（用于主页展示）。 */
    app.get(`${API_PREFIX}/users/:name/medals`, async (request) => {
      const name = (request.params as { name: string }).name.toLowerCase();
      const user = await db
        .selectFrom("users")
        .select("id")
        .where("username", "=", name)
        .executeTakeFirst();
      if (!user) throw notFound("user_not_found", "用户不存在");

      const { policy } = await loadMedalPolicy(db);
      if (!policy.enabled) return userMedalsResponse.parse({ items: [], max_wear: 0, worn_count: 0 });

      const items = await listUserMedals(db, Number(user.id));
      // 公开只暴露佩戴中且未过期的，避免泄露用户全部收藏。
      const visible = items.filter((item) => item.worn && item.medal.enabled);

      return userMedalsResponse.parse({
        items: visible,
        max_wear: policy.max_wear,
        worn_count: visible.length,
      });
    });

    /* ---------------- 站务：定义管理 ---------------- */

    app.get(`${API_PREFIX}/staff/medals`, async (request) => {
      requireSettings(request);
      return medalsResponse.parse({ items: await listMedals(db) });
    });

    app.post(`${API_PREFIX}/staff/medals`, async (request, reply) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(createMedalBody, request.body ?? {});

      const medal = await createMedal(db, {
        slug: body.slug,
        name: body.name,
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.color !== undefined ? { color: body.color } : {}),
        bonus_multiplier: body.bonus_multiplier,
        duration_days: body.duration_days,
        ...(body.display_order !== undefined ? { display_order: body.display_order } : {}),
      });

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "medal.create",
          target_type: "medal",
          target_id: medal.slug,
          detail_json: JSON.stringify({
            bonus_multiplier: medal.bonus_multiplier,
            duration_days: medal.duration_days,
          }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return reply.status(201).send({ ok: true, medal });
    });

    app.put(`${API_PREFIX}/staff/medals/:slug`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const slug = (request.params as { slug: string }).slug;
      const body = parseOrThrow(updateMedalBody, request.body ?? {});

      const medal = await updateMedal(db, slug, body);

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "medal.update",
          target_type: "medal",
          target_id: slug,
          detail_json: JSON.stringify({ changed: Object.keys(body) }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true, medal };
    });

    /* ---------------- 站务：发放 / 撤销 ---------------- */

    app.post(`${API_PREFIX}/staff/medals/grant`, async (request) => {
      const auth = requireStaffUsers(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(grantMedalBody, request.body ?? {});

      const username = body.username.trim().toLowerCase();
      const user = await db
        .selectFrom("users")
        .select("id")
        .where("username", "=", username)
        .executeTakeFirst();
      if (!user) throw notFound("user_not_found", "用户不存在");

      const result = await grantMedal(db, {
        userId: Number(user.id),
        medalSlug: body.medal_slug,
        ...(body.duration_days !== undefined ? { durationDays: body.duration_days } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
      });

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: result.renewed ? "medal.renew" : "medal.grant",
          target_type: "user",
          target_id: String(user.id),
          detail_json: JSON.stringify({
            medal: body.medal_slug,
            duration_days: body.duration_days ?? null,
            note: body.note ?? null,
          }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true, renewed: result.renewed };
    });

    app.post(`${API_PREFIX}/staff/medals/revoke`, async (request) => {
      const auth = requireStaffUsers(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(revokeMedalBody, request.body ?? {});

      const username = body.username.trim().toLowerCase();
      const user = await db
        .selectFrom("users")
        .select("id")
        .where("username", "=", username)
        .executeTakeFirst();
      if (!user) throw notFound("user_not_found", "用户不存在");

      await revokeMedal(db, { userId: Number(user.id), medalSlug: body.medal_slug });

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "medal.revoke",
          target_type: "user",
          target_id: String(user.id),
          detail_json: JSON.stringify({ medal: body.medal_slug }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true };
    });

    /* ---------------- 站务：策略 ---------------- */

    app.get(`${API_PREFIX}/staff/medal-policy`, async (request) => {
      requireSettings(request);
      const { policy, revision } = await loadMedalPolicy(db);
      return medalPolicyResponse.parse({ policy, revision });
    });

    app.put(`${API_PREFIX}/staff/medal-policy`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updateMedalPolicyBody, request.body ?? {});
      const { revision, ...patch } = body;

      try {
        const saved = await saveMedalPolicy(db, patch, revision);
        await db
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "medal_policy.update",
            target_type: "medal_policy",
            target_id: "1",
            detail_json: JSON.stringify({ changed: Object.keys(patch), revision: saved.revision }),
            ip: request.ip,
            created_at: Date.now(),
          })
          .execute();
        return medalPolicyResponse.parse({ policy: saved.policy, revision: saved.revision });
      } catch (error) {
        if (error instanceof MedalPolicyConflictError) {
          throw new HttpProblem(409, "revision_conflict", "策略已被其他管理员修改，请刷新后重试");
        }
        throw error;
      }
    });
  };
}
