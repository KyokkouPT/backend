import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import {
  acceptFriendRequest,
  blockUser,
  blockedBetween,
  friendshipBetween,
  listRelations,
  removeFriendship,
  sendFriendRequest,
  unblockUser,
} from "../src/lib/friends.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * E4 · 好友与屏蔽。
 *
 * 重点：
 * 1. 好友关系一行表示，pending → accepted 单向推进；
 * 2. 屏蔽是单向的，且会终止既有好友关系；
 * 3. 被屏蔽双方在对方视角下"不存在"（主页 404），避免反推谁拉黑了谁。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue", TEST_PASSWORD);
});

beforeEach(async () => {
  await ctx.db.deleteFrom("friendships").execute();
  await ctx.db.deleteFrom("user_blocks").execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("好友申请", () => {
  it("申请 → 待确认 → 接受 → 互为好友", async () => {
    const status1 = await sendFriendRequest(ctx.db, user.userId, "lightbringer");
    expect(status1).toBe("pending_out");

    expect(await friendshipBetween(ctx.db, user.userId, admin.userId)).toBe("pending_out");
    expect(await friendshipBetween(ctx.db, admin.userId, user.userId)).toBe("pending_in");

    const accepted = await acceptFriendRequest(ctx.db, admin.userId, "axue");
    expect(accepted).toBe("friends");

    expect(await friendshipBetween(ctx.db, user.userId, admin.userId)).toBe("friends");
    expect(await friendshipBetween(ctx.db, admin.userId, user.userId)).toBe("friends");

    // 只有一行，不是双向两行
    const rows = await ctx.db.selectFrom("friendships").select("id").execute();
    expect(rows).toHaveLength(1);

    // 双方列表都能看到对方
    const mine = await listRelations(ctx.db, user.userId);
    expect(mine.friends.map((entry) => entry.name)).toContain("lightbringer");
    const theirs = await listRelations(ctx.db, admin.userId);
    expect(theirs.friends.map((entry) => entry.name)).toContain("axue");
  });

  it("重复申请、已是好友、反向待确认都被拒", async () => {
    await sendFriendRequest(ctx.db, user.userId, "lightbringer");

    await expect(sendFriendRequest(ctx.db, user.userId, "lightbringer")).rejects.toMatchObject({
      code: "request_exists",
    });

    // 反向：对方已发申请，应提示去确认而不是自动接受
    await expect(sendFriendRequest(ctx.db, admin.userId, "axue")).rejects.toMatchObject({
      code: "request_incoming",
    });

    await acceptFriendRequest(ctx.db, admin.userId, "axue");
    await expect(sendFriendRequest(ctx.db, user.userId, "lightbringer")).rejects.toMatchObject({
      code: "already_friends",
    });
  });

  it("不能加自己、不能加不存在的用户", async () => {
    await expect(sendFriendRequest(ctx.db, user.userId, "axue")).rejects.toMatchObject({
      code: "cannot_target_self",
    });
    await expect(sendFriendRequest(ctx.db, user.userId, "no-such-user")).rejects.toMatchObject({
      code: "user_not_found",
    });
  });

  it("删除好友后状态回到 none，且幂等", async () => {
    await sendFriendRequest(ctx.db, user.userId, "lightbringer");
    await acceptFriendRequest(ctx.db, admin.userId, "axue");

    await removeFriendship(ctx.db, user.userId, "lightbringer");
    expect(await friendshipBetween(ctx.db, user.userId, admin.userId)).toBe("none");

    // 再删一次不报错
    await removeFriendship(ctx.db, user.userId, "lightbringer");
    expect(await friendshipBetween(ctx.db, user.userId, admin.userId)).toBe("none");
  });

  it("取消自己发出的申请", async () => {
    await sendFriendRequest(ctx.db, user.userId, "lightbringer");
    await removeFriendship(ctx.db, user.userId, "lightbringer");
    expect(await friendshipBetween(ctx.db, user.userId, admin.userId)).toBe("none");

    const mine = await listRelations(ctx.db, user.userId);
    expect(mine.outgoing).toHaveLength(0);
  });
});

describe("屏蔽", () => {
  it("屏蔽终止好友关系，解除后可重新申请", async () => {
    await sendFriendRequest(ctx.db, user.userId, "lightbringer");
    await acceptFriendRequest(ctx.db, admin.userId, "axue");
    expect(await friendshipBetween(ctx.db, user.userId, admin.userId)).toBe("friends");

    await blockUser(ctx.db, user.userId, "lightbringer");
    expect(await friendshipBetween(ctx.db, user.userId, admin.userId)).toBe("blocked_by_me");
    // 对方视角：被我屏蔽
    expect(await friendshipBetween(ctx.db, admin.userId, user.userId)).toBe("blocked_me");
    expect(await blockedBetween(ctx.db, user.userId, admin.userId)).toBe(true);

    // 好友行已被清除
    const rows = await ctx.db.selectFrom("friendships").select("id").execute();
    expect(rows).toHaveLength(0);

    await unblockUser(ctx.db, user.userId, "lightbringer");
    expect(await friendshipBetween(ctx.db, user.userId, admin.userId)).toBe("none");

    // 解除后可以重新申请
    expect(await sendFriendRequest(ctx.db, admin.userId, "axue")).toBe("pending_out");
  });

  it("屏蔽后双方都不能互相申请", async () => {
    await blockUser(ctx.db, user.userId, "lightbringer");

    await expect(sendFriendRequest(ctx.db, admin.userId, "axue")).rejects.toMatchObject({
      code: "user_unavailable",
    });
    await expect(sendFriendRequest(ctx.db, user.userId, "lightbringer")).rejects.toMatchObject({
      code: "user_unavailable",
    });
  });

  it("屏蔽与解除都是幂等的", async () => {
    await blockUser(ctx.db, user.userId, "lightbringer");
    await blockUser(ctx.db, user.userId, "lightbringer");

    const blocks = await ctx.db.selectFrom("user_blocks").select("id").execute();
    expect(blocks).toHaveLength(1);

    await unblockUser(ctx.db, user.userId, "lightbringer");
    await unblockUser(ctx.db, user.userId, "lightbringer");
    expect(await blockedBetween(ctx.db, user.userId, admin.userId)).toBe(false);
  });

  it("不能屏蔽自己", async () => {
    await expect(blockUser(ctx.db, user.userId, "axue")).rejects.toMatchObject({
      code: "cannot_target_self",
    });
  });

  it("黑名单出现在我的关系列表里", async () => {
    await blockUser(ctx.db, user.userId, "lightbringer");
    const relations = await listRelations(ctx.db, user.userId);
    expect(relations.blocked.map((entry) => entry.name)).toContain("lightbringer");
  });
});

describe("主页可见性", () => {
  it("被屏蔽时对方主页返回 404", async () => {
    await blockUser(ctx.db, user.userId, "lightbringer");

    // 被屏蔽者看不到屏蔽者
    const hidden = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/users/axue`,
      headers: headers(admin),
    });
    expect(hidden.statusCode).toBe(404);

    // 屏蔽者自己也看不到对方（对称）
    const hiddenBack = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/users/lightbringer`,
      headers: headers(user),
    });
    expect(hiddenBack.statusCode).toBe(404);

    // 匿名访问不受影响（屏蔽是双人之间的事）
    const anon = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/users/axue` });
    expect(anon.statusCode).toBe(200);
  });

  it("未屏蔽时主页正常", async () => {
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/users/axue`,
      headers: headers(admin),
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("接口", () => {
  it("关系状态查询：未登录恒为 none", async () => {
    const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/users/lightbringer/friendship` });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { status: string }).status).toBe("none");
  });

  it("完整 HTTP 流程：申请 → 接受 → 删除", async () => {
    const send = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/users/lightbringer/friendship`,
      headers: headers(user),
      payload: {},
    });
    expect(send.statusCode).toBe(200);
    expect((send.json() as { status: string }).status).toBe("pending_out");

    const accept = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/users/axue/friendship/accept`,
      headers: headers(admin),
      payload: {},
    });
    expect(accept.statusCode).toBe(200);
    expect((accept.json() as { status: string }).status).toBe("friends");

    const list = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/friends`,
      headers: headers(user),
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as { friends: { name: string }[]; incoming: unknown[]; outgoing: unknown[]; blocked: unknown[] };
    expect(body.friends.map((entry) => entry.name)).toContain("lightbringer");
    expect(body.incoming).toHaveLength(0);

    const remove = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/users/lightbringer/friendship`,
      headers: headers(user),
    });
    expect(remove.statusCode).toBe(200);
    expect((remove.json() as { status: string }).status).toBe("none");
  });

  it("缺 CSRF 与未登录都被拒", async () => {
    const noCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/users/lightbringer/friendship`,
      headers: { cookie: user.cookieHeader },
      payload: {},
    });
    expect(noCsrf.statusCode).toBe(403);

    const anon = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/users/lightbringer/friendship`,
      payload: {},
    });
    expect(anon.statusCode).toBe(401);

    const anonList = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/me/friends` });
    expect(anonList.statusCode).toBe(401);
  });

  it("屏蔽接口：屏蔽后列表出现，解除后消失", async () => {
    const block = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/users/lightbringer/block`,
      headers: headers(user),
      payload: {},
    });
    expect(block.statusCode).toBe(200);
    expect((block.json() as { status: string }).status).toBe("blocked_by_me");

    const listed = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/friends`,
      headers: headers(user),
    });
    expect((listed.json() as { blocked: { name: string }[] }).blocked.map((e) => e.name)).toContain(
      "lightbringer",
    );

    const unblock = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/users/lightbringer/block`,
      headers: headers(user),
    });
    expect(unblock.statusCode).toBe(200);

    const after = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/friends`,
      headers: headers(user),
    });
    expect((after.json() as { blocked: unknown[] }).blocked).toHaveLength(0);
  });
});
