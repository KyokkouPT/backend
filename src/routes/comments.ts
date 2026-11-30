import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  commentsResponse,
  createCommentBody,
  deleteCommentBody,
  updateCommentBody,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import {
  createComment,
  deleteComment,
  listComments,
  listCommentsForStaff,
  updateComment,
} from "../lib/comments.js";

/**
 * 评论接口。
 *
 * 读：登录即可（`user.view_comments` 只是"能看别人发过的评论列表"这个额外能力，
 * 种子页的评论区不该要求它，否则普通用户看不到任何讨论）。
 * 写：`comment.post` + CSRF。
 * 站务删除：`comment.moderate`，理由必填并写审计。
 */
export function commentRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    app.get(`${API_PREFIX}/torrents/:id/comments`, async (request) => {
      const auth = requireAuth(request);
      const torrentId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(torrentId) || torrentId <= 0) {
        throw notFound("torrent_not_found", "种子不存在");
      }

      const query = request.query as Record<string, unknown>;
      const limit = Number(query.limit);
      const before = Number(query.before);

      const canPost = auth.permissions.includes("comment.post");
      // 封禁/停用账号即使有权限点也不该能发（登录已经挡过一次，这里再兜一次）。
      const statusAllows = auth.user.status === "active";

      return commentsResponse.parse(
        await listComments(db, {
          torrentId,
          viewerId: Number(auth.user.id),
          canModerate: auth.permissions.includes("comment.moderate"),
          canComment: canPost && statusAllows,
          cannotReason: !canPost
            ? "当前等级不能发表评论"
            : !statusAllows
              ? "账号状态不允许发表评论"
              : null,
          ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
          ...(Number.isFinite(before) && before > 0 ? { before } : {}),
        }),
      );
    });

    app.post(`${API_PREFIX}/torrents/:id/comments`, async (request, reply) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes("comment.post")) {
        throw new HttpProblem(403, "forbidden", "当前等级不能发表评论");
      }
      assertCsrf(request, auth.session);

      const torrentId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(torrentId) || torrentId <= 0) {
        throw notFound("torrent_not_found", "种子不存在");
      }
      const body = parseOrThrow(createCommentBody, request.body ?? {});

      const id = await createComment(db, {
        torrentId,
        userId: Number(auth.user.id),
        body: body.body,
        parentId: body.parent_id,
      });

      return reply.status(201).send({ ok: true, id });
    });

    app.put(`${API_PREFIX}/comments/:id`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const commentId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(commentId) || commentId <= 0) {
        throw notFound("comment_not_found", "评论不存在");
      }
      const body = parseOrThrow(updateCommentBody, request.body ?? {});

      await updateComment(db, {
        commentId,
        userId: Number(auth.user.id),
        body: body.body,
      });

      return { ok: true };
    });

    /**
     * 删除评论。
     *
     * 作者删自己的：不需要理由。
     * 站务删别人的：`comment.moderate` + 理由 + 审计。
     * 两种都走软删（`deleted_at`），不做物理删除。
     */
    app.delete(`${API_PREFIX}/comments/:id`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const commentId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(commentId) || commentId <= 0) {
        throw notFound("comment_not_found", "评论不存在");
      }

      const raw = request.body ?? {};
      const canModerate = auth.permissions.includes("comment.moderate");
      const staffReason =
        typeof (raw as { reason?: unknown }).reason === "string"
          ? (raw as { reason: string }).reason
          : null;

      // 站务带理由时走校验；作者自删允许 body 为空。
      const body = canModerate && staffReason !== null ? parseOrThrow(deleteCommentBody, raw) : null;

      const result = await deleteComment(db, {
        commentId,
        actorId: Number(auth.user.id),
        staff: canModerate,
        reason: body?.reason ?? null,
      });

      return { ok: true, removed: result.removed };
    });

    /** 站务视角：含已删评论，用于举报核查。 */
    app.get(`${API_PREFIX}/staff/torrents/:id/comments`, async (request) => {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffReports) && !auth.permissions.includes("comment.moderate")) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }

      const torrentId = Number((request.params as { id: string }).id);
      if (!Number.isInteger(torrentId) || torrentId <= 0) {
        throw notFound("torrent_not_found", "种子不存在");
      }

      const query = request.query as Record<string, unknown>;
      const limit = Number(query.limit);
      const before = Number(query.before);

      return {
        items: await listCommentsForStaff(db, {
          torrentId,
          ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
          ...(Number.isFinite(before) && before > 0 ? { before } : {}),
        }),
      };
    });
  };
}
