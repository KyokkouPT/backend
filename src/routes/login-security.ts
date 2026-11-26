import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { API_PREFIX, PERMISSIONS, loginSecuritySettings, loginSecurityResponse, loginEventsResponse, sharedIpsResponse } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem } from "../lib/problem.js";
import { loadSettings } from "../lib/settings.js";
import { parseOrThrow } from "../lib/validate.js";
import { normalizeLoginIp } from "../lib/login-security.js";
import { isIP } from "node:net";

const filters = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.coerce.number().int().positive().optional(), user_id: z.coerce.number().int().positive().optional(),
  ip: z.string().max(64).optional(), outcome: z.string().max(40).optional() });
function viewer(request: FastifyRequest) {
  const auth = requireAuth(request);
  if (!auth.permissions.includes(PERMISSIONS.staffIpView)) throw new HttpProblem(403, "forbidden", "没有 IP 查看权限");
  return auth;
}
export function loginSecurityRoutes({ db }: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    app.addHook("onSend", async (_request, reply, payload) => { reply.header("cache-control", "private, no-store"); return payload; });
    app.get(`${API_PREFIX}/staff/login-security`, async (request) => {
      viewer(request);
      return loginSecurityResponse.parse({ settings: (await loadSettings(db)).login_security });
    });
    app.put(`${API_PREFIX}/staff/login-security`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      const settings = parseOrThrow(loginSecuritySettings, request.body ?? {});
      await db.transaction().execute(async (trx) => {
        await trx.updateTable("site_settings").set({ value_json: JSON.stringify(settings), updated_at: Date.now() }).where("key", "=", "login_security").execute();
        await trx.insertInto("audit_logs").values({ actor_id: Number(auth.user.id), action: "login_security.update", target_type: "settings",
          target_id: "login_security", detail_json: JSON.stringify(settings), ip: request.ip, created_at: Date.now() }).execute();
      });
      return loginSecurityResponse.parse({ settings });
    });
    app.get(`${API_PREFIX}/staff/login-events`, async (request) => {
      viewer(request);
      const query = parseOrThrow(filters, request.query);
      let rows = db.selectFrom("login_events as e").leftJoin("users as u", "u.id", "e.user_id")
        .select(["e.id", "e.user_id", "u.username", "e.ip", "e.user_agent", "e.outcome", "e.created_at"]);
      if (query.before !== undefined) rows = rows.where("e.id", "<", query.before);
      if (query.user_id !== undefined) rows = rows.where("e.user_id", "=", query.user_id);
      if (query.ip) {
        if (isIP(query.ip) === 0) throw new HttpProblem(400, "invalid_ip", "IP 地址无效");
        rows = rows.where("e.ip", "=", normalizeLoginIp(query.ip));
      }
      if (query.outcome) rows = rows.where("e.outcome", "=", query.outcome);
      const result = await rows.orderBy("e.id", "desc").limit(query.limit + 1).execute();
      const page = result.slice(0, query.limit);
      return loginEventsResponse.parse({ items: page.map((row) => ({ ...row, id: Number(row.id), user_id: row.user_id === null ? null : Number(row.user_id), created_at: Number(row.created_at) })),
        next_cursor: result.length > query.limit ? String(page.at(-1)?.id) : null });
    });
    app.get(`${API_PREFIX}/staff/shared-ips`, async (request) => {
      viewer(request);
      const settings = (await loadSettings(db)).login_security;
      const rows = await db.selectFrom("login_events").select(["ip", (eb) => eb.fn.count("user_id").distinct().as("users"),
        (eb) => eb.fn.max("created_at").as("last_login_at")]).where("outcome", "=", "success")
        .where("created_at", ">=", Date.now() - settings.retention_days * 86_400_000).groupBy("ip")
        .having((eb) => eb.fn.count("user_id").distinct(), ">", 1).orderBy("users", "desc").orderBy("ip").limit(100).execute();
      return sharedIpsResponse.parse({ items: rows.map((row) => ({ ip: row.ip, users: Number(row.users), last_login_at: Number(row.last_login_at) })) });
    });
  };
}
