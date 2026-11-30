import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  pmConversationResponse,
  pmThreadsResponse,
  replyPmBody,
  sendPmBody,
  sendPmResponse,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import { getConversation, hideThread, listThreads, replyPm, sendPm } from "../lib/pm.js";

/**
 * 私信接口。
 *
 * 全部只需登录 + CSRF（写）；没有额外权限点 —— 谁能收私信由
 * `user_preferences.accept_pm` 和屏蔽关系决定，不靠等级。
 */
export function pmRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    app.get(`${API_PREFIX}/me/pm`, async (request) => {
      const auth = requireAuth(request);
      const result = await listThreads(db, Number(auth.user.id));
      return pmThreadsResponse.parse({ items: result.items, unread_total: result.unreadTotal });
    });

    app.get(`${API_PREFIX}/me/pm/:id`, async (request) => {
      const auth = requireAuth(request);
      const threadId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(threadId) || threadId <= 0) throw notFound("pm_not_found", "会话不存在");

      const query = request.query as Record<string, unknown>;
      const before = Number(query.before);

      return pmConversationResponse.parse(
        await getConversation(db, {
          threadId,
          userId: Number(auth.user.id),
          ...(Number.isFinite(before) && before > 0 ? { before } : {}),
        }),
      );
    });

    app.post(`${API_PREFIX}/me/pm`, async (request, reply) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(sendPmBody, request.body ?? {});

      const result = await sendPm(db, {
        fromUserId: Number(auth.user.id),
        to: body.to,
        body: body.body,
      });

      return reply
        .status(201)
        .send(sendPmResponse.parse({ ok: true, thread_id: result.threadId, message_id: result.messageId }));
    });

    app.post(`${API_PREFIX}/me/pm/:id`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const threadId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(threadId) || threadId <= 0) throw notFound("pm_not_found", "会话不存在");

      const body = parseOrThrow(replyPmBody, request.body ?? {});
      const result = await replyPm(db, {
        threadId,
        userId: Number(auth.user.id),
        body: body.body,
      });

      return { ok: true, message_id: result.messageId };
    });

    app.delete(`${API_PREFIX}/me/pm/:id`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const threadId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(threadId) || threadId <= 0) throw notFound("pm_not_found", "会话不存在");

      await hideThread(db, { threadId, userId: Number(auth.user.id) });
      return { ok: true };
    });
  };
}
