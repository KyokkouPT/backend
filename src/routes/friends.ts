import type { FastifyPluginAsync } from "fastify";
import { API_PREFIX, friendsResponse, friendshipState } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { notFound } from "../lib/problem.js";
import {
  acceptFriendRequest,
  blockUser,
  friendshipBetween,
  listRelations,
  removeFriendship,
  sendFriendRequest,
  unblockUser,
} from "../lib/friends.js";

/**
 * 好友与屏蔽。
 *
 * 全部是用户对自己的关系操作，因此只需要登录 + CSRF，不需要 staff 权限。
 * 目标用户以用户名寻址（与 `/u/:name` 主页一致）。
 */
export function friendRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    /** 用户名 → 用户 id；不存在直接 404。 */
    async function targetId(name: string): Promise<number> {
      const row = await db
        .selectFrom("users")
        .select(["id", "status"])
        .where("username", "=", name.toLowerCase())
        .executeTakeFirst();
      if (!row || row.status !== "active") throw notFound("user_not_found", "用户不存在");
      return Number(row.id);
    }

    app.get(`${API_PREFIX}/me/friends`, async (request) => {
      const auth = requireAuth(request);
      const relations = await listRelations(db, Number(auth.user.id));
      return friendsResponse.parse(relations);
    });

    /** 查询我与目标用户的关系状态；未登录时恒为 none。 */
    app.get(`${API_PREFIX}/users/:name/friendship`, async (request) => {
      const name = (request.params as { name: string }).name;
      if (!request.auth) return friendshipState.parse({ status: "none" });

      const other = await targetId(name);
      const status = await friendshipBetween(db, Number(request.auth.user.id), other);
      return friendshipState.parse({ status });
    });

    app.post(`${API_PREFIX}/users/:name/friendship`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const name = (request.params as { name: string }).name;

      const status = await sendFriendRequest(db, Number(auth.user.id), name.toLowerCase());
      return friendshipState.parse({ status });
    });

    app.post(`${API_PREFIX}/users/:name/friendship/accept`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const name = (request.params as { name: string }).name;

      const status = await acceptFriendRequest(db, Number(auth.user.id), name.toLowerCase());
      return friendshipState.parse({ status });
    });

    /** 删好友 / 取消申请 / 拒绝申请，三者是同一个入口。 */
    app.delete(`${API_PREFIX}/users/:name/friendship`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const name = (request.params as { name: string }).name;

      await removeFriendship(db, Number(auth.user.id), name.toLowerCase());
      return friendshipState.parse({ status: "none" });
    });

    app.post(`${API_PREFIX}/users/:name/block`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const name = (request.params as { name: string }).name;

      await blockUser(db, Number(auth.user.id), name.toLowerCase());
      return friendshipState.parse({ status: "blocked_by_me" });
    });

    app.delete(`${API_PREFIX}/users/:name/block`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const name = (request.params as { name: string }).name;

      await unblockUser(db, Number(auth.user.id), name.toLowerCase());
      return friendshipState.parse({ status: "none" });
    });
  };
}
