import type { FastifyPluginAsync } from "fastify";
import { API_PREFIX, acceptDownloadRulesBody, downloadRulesResponse, staffDownloadRulesResponse, saveDownloadRulesBody, publishDownloadRulesBody } from "@kyokkou/contracts";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import type { Db } from "../db/db.js";
import { acceptDownloadRules, downloadRulesFor, publishDownloadRules, saveDownloadRulesDraft } from "../lib/download-rules.js";
import { HttpProblem } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";

export function downloadRulesRoutes({ db }: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    app.addHook("onSend", async (_request, reply, payload) => { reply.header("cache-control", "private, no-store"); return payload; });
    app.get(`${API_PREFIX}/download-rules`, async (request) => downloadRulesResponse.parse(await downloadRulesFor(db, request.auth ? Number(request.auth.user.id) : null)));
    app.post(`${API_PREFIX}/download-rules/accept`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(acceptDownloadRulesBody, request.body ?? {});
      await acceptDownloadRules(db, Number(auth.user.id), body.version);
      return downloadRulesResponse.parse(await downloadRulesFor(db, Number(auth.user.id)));
    });
    app.get(`${API_PREFIX}/staff/download-rules`, async (request) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes("staff.settings")) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      const state = await db.selectFrom("download_rule_state").select(["draft_markdown", "draft_revision"]).where("id", "=", 1).executeTakeFirstOrThrow();
      return staffDownloadRulesResponse.parse({ ...await downloadRulesFor(db, Number(auth.user.id)), ...state });
    });
    app.put(`${API_PREFIX}/staff/download-rules`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      if (!auth.permissions.includes("staff.settings")) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      const body = parseOrThrow(saveDownloadRulesBody, request.body ?? {});
      await saveDownloadRulesDraft(db, body, Number(auth.user.id));
      return { ok: true };
    });
    app.post(`${API_PREFIX}/staff/download-rules/publish`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      if (!auth.permissions.includes("staff.settings")) throw new HttpProblem(403, "forbidden", "没有站点设置权限");
      const body = parseOrThrow(publishDownloadRulesBody, request.body ?? {});
      return { ok: true, version: await publishDownloadRules(db, body.revision, Number(auth.user.id)) };
    });
  };
}
