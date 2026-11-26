import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { API_PREFIX, PERMISSIONS, issueWarningBody, userWarningsResponse, issueWarningResponse, settleWarningsResponse } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import { expireUserWarnings, issueUserWarning } from "../lib/user-warnings.js";

function viewer(request: FastifyRequest, write = false) {
  const auth = requireAuth(request);
  if (!auth.permissions.includes(PERMISSIONS.staffUsers) || (write && !auth.permissions.includes(PERMISSIONS.staffUserWarn))) {
    throw new HttpProblem(403, "forbidden", "没有用户管理或警告权限");
  }
  if (write) assertCsrf(request, auth.session);
  return auth;
}
const userParam = z.object({ id: z.coerce.number().int().positive().safe() });
const pagination = z.object({ before: z.coerce.number().int().positive().safe().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
export function userWarningRoutes({ db }: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    app.addHook("onSend", async (_request, reply, payload) => { reply.header("cache-control", "private, no-store"); return payload; });
    app.get(`${API_PREFIX}/staff/users/:id/warnings`, async (request) => {
      viewer(request);
      const { id } = parseOrThrow(userParam, request.params);
      const query = parseOrThrow(pagination, request.query);
      const user = await db.selectFrom("users").select("warnings").where("id", "=", id).executeTakeFirst();
      if (!user) throw new HttpProblem(404, "user_not_found", "用户不存在");
      let builder = db.selectFrom("user_warnings").selectAll().where("user_id", "=", id);
      if (query.before !== undefined) builder = builder.where("id", "<", query.before);
      const rows = await builder.orderBy("id", "desc").limit(query.limit + 1).execute();
      const items = rows.slice(0, query.limit).map((row) => ({ id: Number(row.id), actor_id: row.actor_id === null ? null : Number(row.actor_id), reason: row.reason,
        expires_at: row.expires_at === null ? null : Number(row.expires_at), expired_at: row.expired_at === null ? null : Number(row.expired_at),
        revoked_at: row.revoked_at === null ? null : Number(row.revoked_at), created_at: Number(row.created_at) }));
      return userWarningsResponse.parse({ total_warnings: Number(user.warnings), items, next_cursor: rows.length > query.limit ? items.at(-1)?.id : null });
    });
    app.post(`${API_PREFIX}/staff/users/:id/warnings`, async (request) => {
      const auth = viewer(request, true);
      const { id } = parseOrThrow(userParam, request.params);
      const body = parseOrThrow(issueWarningBody, request.body ?? {});
      const result = await issueUserWarning(db, { userId: id, actorId: Number(auth.user.id), reason: body.reason, durationDays: body.duration_days, ip: request.ip });
      return issueWarningResponse.parse({ ok: true, ...result });
    });
    app.post(`${API_PREFIX}/staff/users/:id/warnings/settle`, async (request) => {
      viewer(request, true);
      const { id } = parseOrThrow(userParam, request.params);
      if (!await db.selectFrom("users").select("id").where("id", "=", id).executeTakeFirst()) throw new HttpProblem(404, "user_not_found", "用户不存在");
      return settleWarningsResponse.parse({ ok: true, expired: await expireUserWarnings(db, { userId: id }) });
    });
  };
}
