import type { FastifyPluginAsync } from "fastify";
import { API_PREFIX, PERMISSIONS, accountLifecycleSettings, accountParkingBody, accountParkingResponse, accountLifecyclePreviewBody, accountLifecyclePreviewResponse } from "@kyokkou/contracts";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { accountParkingState, setAccountParking, previewAccountLifecycle } from "../lib/account-lifecycle.js";
import { HttpProblem } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import { loadSettings } from "../lib/settings.js";
import { inactivityPolicy, inactivityPreviewResponse } from "@kyokkou/contracts";
import { z } from "zod";
import { getInactivityPolicy, saveInactivityPolicy, previewInactivity } from "../lib/account-inactivity.js";
import { lifecycleMailSettingsBody } from "@kyokkou/contracts";
import { lifecycleMailStatus, saveLifecycleMailSettings } from "../lib/lifecycle-mail.js";
import { saveAccountErasureBody, previewAccountErasureBody, accountErasurePreviewResponse } from "@kyokkou/contracts";
import { getAccountErasureSettings, saveAccountErasureSettings, previewAccountErasure } from "../lib/account-erasure.js";

export function accountLifecycleRoutes({ db, config }: { db: Db; config: AppConfig }): FastifyPluginAsync {
  return async (app) => {
    app.addHook("onSend", async (_request, reply, payload) => { reply.header("cache-control", "private, no-store"); return payload; });
    app.get(`${API_PREFIX}/staff/account-erasure`, async (request) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      return getAccountErasureSettings(db);
    });
    app.put(`${API_PREFIX}/staff/account-erasure`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      return saveAccountErasureSettings(db, parseOrThrow(saveAccountErasureBody, request.body ?? {}), Number(auth.user.id), request.ip);
    });
    app.get(`${API_PREFIX}/staff/account-erasure/preview`, async (request) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      const query = parseOrThrow(z.object({ after_id: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(100).default(50) }), request.query);
      return accountErasurePreviewResponse.parse(await previewAccountErasure(db, { afterId: query.after_id, limit: query.limit }));
    });
    app.post(`${API_PREFIX}/staff/account-erasure/preview`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      const body = parseOrThrow(previewAccountErasureBody, request.body ?? {});
      return accountErasurePreviewResponse.parse(await previewAccountErasure(db, { policy: body.policy, afterId: body.after_id, limit: body.limit, actorId: Number(auth.user.id) }));
    });
    app.get(`${API_PREFIX}/me/lifecycle`, async (request) => {
      const auth = requireAuth(request);
      return accountParkingResponse.parse(await accountParkingState(db, Number(auth.user.id)));
    });
    app.put(`${API_PREFIX}/me/lifecycle/parking`, async (request) => {
      const auth = requireAuth(request); assertCsrf(request, auth.session);
      const body = parseOrThrow(accountParkingBody, request.body ?? {});
      return accountParkingResponse.parse(await setAccountParking(db, config, Number(auth.user.id), body.parked, request.ip));
    });
    app.get(`${API_PREFIX}/staff/account-lifecycle`, async (request) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      return { settings: (await loadSettings(db)).account_lifecycle };
    });
    app.get(`${API_PREFIX}/staff/account-inactivity`, async (request) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      return getInactivityPolicy(db);
    });
    app.get(`${API_PREFIX}/staff/account-lifecycle/email`, async (request) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      return lifecycleMailStatus(db);
    });
    app.put(`${API_PREFIX}/staff/account-lifecycle/email`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      return saveLifecycleMailSettings(db, parseOrThrow(lifecycleMailSettingsBody, request.body ?? {}), Number(auth.user.id), request.ip);
    });
    app.put(`${API_PREFIX}/staff/account-inactivity`, async (request) => {
      const auth = requireAuth(request); assertCsrf(request, auth.session);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      return saveInactivityPolicy(db, parseOrThrow(inactivityPolicy, request.body ?? {}), Number(auth.user.id), request.ip);
    });
    app.get(`${API_PREFIX}/staff/account-inactivity/preview`, async (request) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      const query = parseOrThrow(z.object({ after_id: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(100).default(50) }), request.query);
      return inactivityPreviewResponse.parse(await previewInactivity(db, { afterId: query.after_id, limit: query.limit }));
    });
    app.post(`${API_PREFIX}/staff/account-lifecycle/preview`, async (request) => {
      const auth = requireAuth(request); assertCsrf(request, auth.session);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      const body = parseOrThrow(accountLifecyclePreviewBody, request.body ?? {});
      return accountLifecyclePreviewResponse.parse(await previewAccountLifecycle(db, body.policy, { afterId: body.after_id, limit: body.limit }));
    });
    app.put(`${API_PREFIX}/staff/account-lifecycle`, async (request) => {
      const auth = requireAuth(request); assertCsrf(request, auth.session);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      const settings = parseOrThrow(accountLifecycleSettings, request.body ?? {});
      await db.transaction().execute(async (trx) => {
        await trx.updateTable("site_settings").set({ value_json: JSON.stringify(settings), updated_at: Date.now() }).where("key", "=", "account_lifecycle").execute();
        await trx.insertInto("audit_logs").values({ actor_id: Number(auth.user.id), action: "account_lifecycle.update", target_type: "settings", target_id: "account_lifecycle", detail_json: JSON.stringify(settings), ip: request.ip, created_at: Date.now() }).execute();
      });
      return { settings };
    });
  };
}
