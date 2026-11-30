import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * F2 · 私信。
 *
 * 重点：
 * 1. 两人之间只有一条会话（规范化 lo/hi），谁先发都一样；
 * 2. 未读用消息 id 游标算，读一次清零；
 * 3. 隐藏是单向的，对方再发会重新顶出来；
 * 4. 屏蔽 / 关闭收件都能挡住发信，但两者的连带效果不同。
 */

let ctx: TestContext;
let axue: LoggedIn;
let root: LoggedIn;
let admin: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function send(from: LoggedIn, to: string, body: string) {
  return ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/me/pm`,
    headers: headers(from),
    payload: { to, body },
  });
}

async function threads(session: LoggedIn) {
  const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/me/pm`, headers: headers(session) });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    items: { id: number; peer_name: string; unread: number; preview: string; last_from_me: boolean }[];
    unread_total: number;
  };
}

async function conversation(session: LoggedIn, threadId: number, query = "") {
  const res = await ctx.app.inject({
    method: "GET",
    url: `${API_PREFIX}/me/pm/${String(threadId)}${query}`,
    headers: headers(session),
  });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    thread: { id: number; peer_name: string; peer_accepts: boolean; blocked: boolean };
    items: { id: number; body: string; from_me: boolean }[];
    next_before: number | null;
  };
}

beforeAll(async () => {
  ctx = await createTestContext();
  axue = await login(ctx.app, "axue", TEST_PASSWORD);
  root = await login(ctx.app, "root", TEST_PASSWORD);
  admin = await login(ctx.app, "lightbringer");
});

beforeEach(async () => {
  await ctx.db.deleteFrom("pm_messages").execute();
  await ctx.db.deleteFrom("pm_thread_views").execute();
  await ctx.db.deleteFrom("pm_threads").execute();
  await ctx.db.deleteFrom("user_blocks").execute();
  await ctx.db.updateTable("user_preferences").set({ accept_pm: 1 }).execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("发信与列表", () => {
  it("首次发信建会话，收件人看到未读与预览", async () => {
    const res = await send(axue, "root", "你好，第一条");
    expect(res.statusCode).toBe(201);
    const body = res.json() as { thread_id: number; message_id: number };
    expect(body.thread_id).toBeGreaterThan(0);

    const mine = await threads(axue);
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]!.peer_name).toBe("root");
    expect(mine.items[0]!.last_from_me).toBe(true);
    // 自己发的，自己不算未读
    expect(mine.items[0]!.unread).toBe(0);
    expect(mine.unread_total).toBe(0);

    const theirs = await threads(root);
    expect(theirs.items[0]!.unread).toBe(1);
    expect(theirs.unread_total).toBe(1);
    expect(theirs.items[0]!.preview).toContain("你好，第一条");
  });

  it("双方互发只产生一条会话", async () => {
    const first = await send(axue, "root", "我是 axue");
    const threadId = (first.json() as { thread_id: number }).thread_id;

    // 反向由 root 发起新私信，应该落到同一条会话
    const reverse = await send(root, "axue", "我是 root");
    expect(reverse.statusCode).toBe(201);
    expect((reverse.json() as { thread_id: number }).thread_id).toBe(threadId);

    const rows = await ctx.db.selectFrom("pm_threads").select("id").execute();
    expect(rows).toHaveLength(1);
  });

  it("读一次就清零未读", async () => {
    await send(axue, "root", "未读消息");
    const list = await threads(root);
    expect(list.items[0]!.unread).toBe(1);

    await conversation(root, list.items[0]!.id);

    const after = await threads(root);
    expect(after.items[0]!.unread).toBe(0);
    expect(after.unread_total).toBe(0);
  });

  it("给自己发被拒；收件人不存在 404；空内容 400", async () => {
    expect((await send(axue, "axue", "自言自语")).statusCode).toBe(400);
    expect((await send(axue, "no_such_user", "喂")).statusCode).toBe(404);
    expect((await send(axue, "root", "   ")).statusCode).toBe(400);
  });

  it("缺 CSRF 被拒、未登录 401", async () => {
    const noCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/pm`,
      headers: { cookie: axue.cookieHeader },
      payload: { to: "root", body: "没有 csrf" },
    });
    expect(noCsrf.statusCode).toBe(403);

    const anon = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/me/pm` });
    expect(anon.statusCode).toBe(401);
  });
});

describe("会话读取", () => {
  it("非参与者看不到会话（404）", async () => {
    const res = await send(axue, "root", "只有我们俩");
    const threadId = (res.json() as { thread_id: number }).thread_id;

    const other = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/pm/${String(threadId)}`,
      headers: headers(admin),
    });
    expect(other.statusCode).toBe(404);
  });

  it("分页：更早的消息用 before 游标", async () => {
    const res = await send(axue, "root", "第 1 条");
    const threadId = (res.json() as { thread_id: number }).thread_id;
    for (let index = 2; index <= 35; index += 1) {
      await ctx.app.inject({
        method: "POST",
        url: `${API_PREFIX}/me/pm/${String(threadId)}`,
        headers: headers(axue),
        payload: { body: `第 ${String(index)} 条` },
      });
    }

    const page1 = await conversation(root, threadId);
    expect(page1.items).toHaveLength(30);
    expect(page1.next_before).not.toBeNull();
    expect(page1.items.at(-1)!.body).toBe("第 35 条");

    const page2 = await conversation(root, threadId, `?before=${String(page1.next_before)}`);
    expect(page2.items).toHaveLength(5);
    expect(page2.next_before).toBeNull();
  });
});

describe("回复", () => {
  it("双方都能回复，消息按时间正序返回", async () => {
    const res = await send(axue, "root", "一");
    const threadId = (res.json() as { thread_id: number }).thread_id;

    await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/pm/${String(threadId)}`,
      headers: headers(root),
      payload: { body: "二" },
    });

    const data = await conversation(axue, threadId);
    expect(data.items.map((item) => item.body)).toEqual(["一", "二"]);
    expect(data.items[1]!.from_me).toBe(false);
  });

  it("回复非本人会话 404", async () => {
    const res = await send(axue, "root", "私密");
    const threadId = (res.json() as { thread_id: number }).thread_id;
    const other = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/pm/${String(threadId)}`,
      headers: headers(admin),
      payload: { body: "插话" },
    });
    expect(other.statusCode).toBe(404);
  });
});

describe("隐藏与重新出现", () => {
  it("隐藏只影响我这边", async () => {
    const res = await send(axue, "root", "删掉这条会话");
    const threadId = (res.json() as { thread_id: number }).thread_id;

    const del = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/me/pm/${String(threadId)}`,
      headers: headers(root),
    });
    expect(del.statusCode).toBe(200);

    expect((await threads(root)).items).toHaveLength(0);
    expect((await threads(axue)).items).toHaveLength(1);
  });

  it("对方再发消息，会话重新出现", async () => {
    const res = await send(axue, "root", "第一条");
    const threadId = (res.json() as { thread_id: number }).thread_id;
    // 先读掉，再隐藏 —— 这样新消息的未读就是 1 而不是 2。
    await conversation(root, threadId);
    await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/me/pm/${String(threadId)}`,
      headers: headers(root),
    });

    await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/pm/${String(threadId)}`,
      headers: headers(axue),
      payload: { body: "再发一条" },
    });

    const list = await threads(root);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]!.unread).toBe(1);
  });
});

describe("屏蔽与关闭收件", () => {
  it("屏蔽后双向都发不了", async () => {
    await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/users/axue/block`,
      headers: headers(root),
      payload: {},
    });

    expect((await send(root, "axue", "被屏蔽")).statusCode).toBe(403);
    expect((await send(axue, "root", "反向也不行")).statusCode).toBe(403);
  });

  it("已有会话在屏蔽后也发不了回复", async () => {
    const res = await send(axue, "root", "先发一条");
    const threadId = (res.json() as { thread_id: number }).thread_id;

    await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/users/root/block`,
      headers: headers(axue),
      payload: {},
    });

    const reply = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/pm/${String(threadId)}`,
      headers: headers(root),
      payload: { body: "屏蔽后回复" },
    });
    expect(reply.statusCode).toBe(403);
  });

  it("关闭收件后新会话被拒，且不留下空会话", async () => {
    await ctx.db
      .updateTable("user_preferences")
      .set({ accept_pm: 0 })
      .where("user_id", "=", root.userId)
      .execute();

    const res = await send(axue, "root", "能收到吗");
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("pm_not_accepted");

    const rows = await ctx.db.selectFrom("pm_threads").select("id").execute();
    expect(rows).toHaveLength(0);
  });

  it("关闭收件后，进行中的会话也发不出去（但历史仍可读）", async () => {
    const res = await send(axue, "root", "历史消息");
    const threadId = (res.json() as { thread_id: number }).thread_id;

    await ctx.db
      .updateTable("user_preferences")
      .set({ accept_pm: 0 })
      .where("user_id", "=", root.userId)
      .execute();

    const reply = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/pm/${String(threadId)}`,
      headers: headers(axue),
      payload: { body: "继续发" },
    });
    expect(reply.statusCode).toBe(403);

    // 历史仍可读
    const data = await conversation(axue, threadId);
    expect(data.items.map((item) => item.body)).toEqual(["历史消息"]);
  });
});

describe("偏好与徽标", () => {
  it("preferences 暴露 accept_pm 并可关闭", async () => {
    const before = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/preferences`,
      headers: headers(axue),
    });
    expect((before.json() as { accept_pm: boolean }).accept_pm).toBe(true);

    const put = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/me/preferences`,
      headers: headers(axue),
      payload: { accept_pm: false },
    });
    expect(put.statusCode).toBe(200);

    const after = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/preferences`,
      headers: headers(axue),
    });
    expect((after.json() as { accept_pm: boolean }).accept_pm).toBe(false);
  });

  it("bootstrap 带 pm_unread", async () => {
    await send(axue, "root", "未读");
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/bootstrap`,
      headers: headers(root),
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { counts: { pm_unread: number } }).counts.pm_unread).toBe(1);
  });
});
