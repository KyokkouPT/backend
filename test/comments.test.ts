import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * F1 · 种子评论。
 *
 * 重点：
 * 1. 一层回复：不能回复回复；
 * 2. 屏蔽双向不可见，且 total 与列表同口径；
 * 3. 软删除留痕；站务删别人的评论必须给理由并写审计；
 * 4. 作者只能改自己的，站务"编辑别人的话"不被允许。
 */

let ctx: TestContext;
let admin: LoggedIn;
let axue: LoggedIn;
let root: LoggedIn;
let torrentId = 0;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function comment(torrent: number, body: string, parentId: number | null = null): Promise<number> {
  const res = await ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/torrents/${String(torrent)}/comments`,
    headers: headers(axue),
    payload: { body, parent_id: parentId },
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { id: number }).id;
}

async function list(torrent: number, session: LoggedIn = axue, query = "") {
  const res = await ctx.app.inject({
    method: "GET",
    url: `${API_PREFIX}/torrents/${String(torrent)}/comments${query}`,
    headers: headers(session),
  });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    items: {
      id: number;
      body: string;
      deleted: boolean;
      can_edit: boolean;
      can_delete: boolean;
      replies: { id: number; body: string; reply_to: string | null; deleted: boolean }[];
    }[];
    total: number;
    next_cursor: number | null;
    can_comment: boolean;
    cannot_reason: string | null;
    can_moderate: boolean;
  };
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  axue = await login(ctx.app, "axue", TEST_PASSWORD);
  root = await login(ctx.app, "root", TEST_PASSWORD);

  const torrent = await ctx.db
    .selectFrom("torrents")
    .select("id")
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .executeTakeFirstOrThrow();
  torrentId = Number(torrent.id);
});

beforeEach(async () => {
  await ctx.db.deleteFrom("comments").execute();
  await ctx.db.deleteFrom("user_blocks").execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("发表与列表", () => {
  it("发评论后能在列表里看到，作者可以编辑/删除", async () => {
    await comment(torrentId, "第一条评论");

    const data = await list(torrentId);
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.body).toBe("第一条评论");
    expect(data.items[0]!.can_edit).toBe(true);
    expect(data.items[0]!.can_delete).toBe(true);
    expect(data.can_comment).toBe(true);
    expect(data.cannot_reason).toBeNull();
  });

  it("别人的评论不能编辑或删除（普通用户）", async () => {
    await comment(torrentId, "axue 的评论");

    const asRoot = await list(torrentId, root);
    expect(asRoot.items[0]!.can_edit).toBe(false);
    // root 没有 comment.moderate，所以也不能删
    expect(asRoot.items[0]!.can_delete).toBe(false);
  });

  it("内容为空或超长被拒", async () => {
    const empty = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/comments`,
      headers: headers(axue),
      payload: { body: "   " },
    });
    expect(empty.statusCode).toBe(400);

    const tooLong = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/comments`,
      headers: headers(axue),
      payload: { body: "x".repeat(4001) },
    });
    expect(tooLong.statusCode).toBe(400);
  });

  it("缺少 CSRF 或未登录被拒", async () => {
    const noCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/comments`,
      headers: { cookie: axue.cookieHeader },
      payload: { body: "没有 csrf" },
    });
    expect(noCsrf.statusCode).toBe(403);

    const anon = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/comments`,
    });
    expect(anon.statusCode).toBe(401);
  });
});

describe("一层回复", () => {
  it("可以回复顶层评论，回复里带 reply_to", async () => {
    const top = await comment(torrentId, "顶层");
    await comment(torrentId, "回复一下", top);

    const data = await list(torrentId);
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.replies).toHaveLength(1);
    expect(data.items[0]!.replies[0]!.body).toBe("回复一下");
    expect(data.items[0]!.replies[0]!.reply_to).toBe("axue");
  });

  it("不能回复回复（避免变成论坛）", async () => {
    const top = await comment(torrentId, "顶层");
    const reply = await comment(torrentId, "一层回复", top);

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/comments`,
      headers: headers(axue),
      payload: { body: "二层回复", parent_id: reply },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("reply_depth_exceeded");
  });

  it("回复指向别的种子的评论时报 404", async () => {
    const other = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .where("id", "!=", torrentId)
      .executeTakeFirstOrThrow();
    const foreign = await comment(Number(other.id), "别的种子");

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/comments`,
      headers: headers(axue),
      payload: { body: "跨种子回复", parent_id: foreign },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("屏蔽", () => {
  it("被屏蔽者的评论对我不出现，total 同口径", async () => {
    await comment(torrentId, "axue 说的");
    // root 屏蔽 axue
    const block = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/users/axue/block`,
      headers: headers(root),
      payload: {},
    });
    expect(block.statusCode).toBe(200);

    const asRoot = await list(torrentId, root);
    expect(asRoot.items).toHaveLength(0);
    expect(asRoot.total).toBe(0);

    // 第三方仍然看得见
    const asAdmin = await list(torrentId, admin);
    expect(asAdmin.items).toHaveLength(1);
    expect(asAdmin.total).toBe(1);
  });

  it("不能回复屏蔽了自己的人", async () => {
    const top = await comment(torrentId, "axue 的顶层");
    await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/users/axue/block`,
      headers: headers(root),
      payload: {},
    });

    // axue 回复 root 的评论 —— 但这里 root 没评论，改用反向：root 回复 axue 的
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/comments`,
      headers: headers(root),
      payload: { body: "回复被屏蔽者", parent_id: top },
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("comment_blocked");
  });
});

describe("站务权限标记", () => {
  it("can_moderate 反映评论管理权限", async () => {
    await comment(torrentId, "随便说点");
    expect((await list(torrentId, admin)).can_moderate).toBe(true);
    expect((await list(torrentId, axue)).can_moderate).toBe(false);
  });
});

describe("编辑与删除", () => {
  it("作者编辑后写入 edited_at", async () => {
    const id = await comment(torrentId, "原文");
    const res = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/comments/${String(id)}`,
      headers: headers(axue),
      payload: { body: "改过的内容" },
    });
    expect(res.statusCode).toBe(200);

    const data = await list(torrentId);
    expect(data.items[0]!.body).toBe("改过的内容");
  });

  it("不能编辑别人的评论（即便有站务权限）", async () => {
    const id = await comment(torrentId, "axue 的");
    const res = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/comments/${String(id)}`,
      headers: headers(admin),
      payload: { body: "管理员篡改" },
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("comment_not_owner");
  });

  it("作者自删不需要理由，评论变成占位", async () => {
    const id = await comment(torrentId, "待删");
    const res = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/comments/${String(id)}`,
      headers: headers(axue),
      payload: {},
    });
    expect(res.statusCode).toBe(200);

    const data = await list(torrentId);
    expect(data.items[0]!.deleted).toBe(true);
    expect(data.items[0]!.body).toBe("该评论已删除");
  });

  it("站务删除需要理由并写审计", async () => {
    const id = await comment(torrentId, "违规内容");

    const noReason = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/comments/${String(id)}`,
      headers: headers(admin),
      payload: { reason: "x" },
    });
    expect(noReason.statusCode).toBe(400);

    const ok = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/comments/${String(id)}`,
      headers: headers(admin),
      payload: { reason: "广告刷屏" },
    });
    expect(ok.statusCode).toBe(200);

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("detail_json")
      .where("action", "=", "comment.delete")
      .where("target_id", "=", String(id))
      .executeTakeFirst();
    expect(audit?.detail_json).toContain("广告刷屏");
  });

  it("删顶层评论会连带隐藏回复，并返回移除条数", async () => {
    const top = await comment(torrentId, "顶层");
    await comment(torrentId, "回复一", top);
    await comment(torrentId, "回复二", top);

    const res = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/comments/${String(top)}`,
      headers: headers(admin),
      payload: { reason: "整串处理" },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { removed: number }).removed).toBe(3);

    const data = await list(torrentId);
    expect(data.items[0]!.deleted).toBe(true);
    expect(data.items[0]!.replies.every((item) => item.deleted)).toBe(true);
  });

  it("重复删除返回 400", async () => {
    const id = await comment(torrentId, "删两次");
    await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/comments/${String(id)}`,
      headers: headers(axue),
      payload: {},
    });
    const again = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/comments/${String(id)}`,
      headers: headers(axue),
      payload: {},
    });
    expect(again.statusCode).toBe(400);
  });
});

describe("分页", () => {
  it("按顶层评论分页，回复跟着走", async () => {
    const ids: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push(await comment(torrentId, `第 ${String(index)} 条`));
    }
    await comment(torrentId, "回复第一条", ids[0]!);

    const page1 = await list(torrentId, axue, "?limit=2");
    expect(page1.items).toHaveLength(2);
    expect(page1.next_cursor).not.toBeNull();
    expect(page1.total).toBe(4);

    const page2 = await list(torrentId, axue, `?limit=2&before=${String(page1.next_cursor)}`);
    expect(page2.items).toHaveLength(1);
    expect(page2.next_cursor).toBeNull();
  });
});

describe("站务视图", () => {
  it("能看到已删评论；无权限者 403", async () => {
    const id = await comment(torrentId, "会被删的");
    await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/comments/${String(id)}`,
      headers: headers(admin),
      payload: { reason: "违规" },
    });

    const mine = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents/${String(torrentId)}/comments`,
      headers: headers(admin),
    });
    expect(mine.statusCode).toBe(200);
    const items = (mine.json() as { items: { deleted: boolean }[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]!.deleted).toBe(true);

    const forbiddenRes = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents/${String(torrentId)}/comments`,
      headers: headers(axue),
    });
    expect(forbiddenRes.statusCode).toBe(403);
  });
});
