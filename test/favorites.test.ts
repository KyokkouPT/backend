import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { addFavorite, favoriteStateOf, removeFavorite } from "../src/lib/favorites.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * E3 · 收藏。
 *
 * 重点验证：
 * 1. 幂等（重复收藏 / 重复取消都不报错）；
 * 2. 只允许收藏已通过且未删除的种子；
 * 3. 种子下架后收藏记录保留但标为不可用（不能让用户以为记录消失）；
 * 4. 收藏数批量统计正确。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function approvedIds(limit = 3): Promise<number[]> {
  const rows = await ctx.db
    .selectFrom("torrents")
    .select("id")
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .orderBy("id", "asc")
    .limit(limit)
    .execute();
  return rows.map((row) => Number(row.id));
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue", TEST_PASSWORD);
});

beforeEach(async () => {
  // 只清本文件用到的两个账号，避免影响其他并行用例（清全表会误删）。
  await ctx.db
    .deleteFrom("favorites")
    .where("user_id", "in", [user.userId, admin.userId])
    .execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("收藏状态与幂等", () => {
  it("重复收藏幂等，取消后计数归零", async () => {
    const [id] = await approvedIds(1);
    expect(id).toBeTruthy();

    const first = await addFavorite(ctx.db, user.userId, id!);
    expect(first.count).toBe(1);

    // 再收藏一次：不报错，计数不变
    const second = await addFavorite(ctx.db, user.userId, id!);
    expect(second.count).toBe(1);

    const state = await favoriteStateOf(ctx.db, id!, user.userId);
    expect(state.favorited).toBe(true);
    expect(state.count).toBe(1);

    const removed = await removeFavorite(ctx.db, user.userId, id!);
    expect(removed.count).toBe(0);

    // 重复取消也幂等
    const again = await removeFavorite(ctx.db, user.userId, id!);
    expect(again.count).toBe(0);

    const after = await favoriteStateOf(ctx.db, id!, user.userId);
    expect(after.favorited).toBe(false);
  });

  it("未登录只看总数，favorited 恒为 false", async () => {
    const [id] = await approvedIds(1);
    await addFavorite(ctx.db, user.userId, id!);

    const state = await favoriteStateOf(ctx.db, id!, null);
    expect(state.favorited).toBe(false);
    expect(state.count).toBe(1);
  });

  it("不能收藏未通过或已删除的种子", async () => {
    const [id] = await approvedIds(1);

    await ctx.db.updateTable("torrents").set({ status: "pending" }).where("id", "=", id!).execute();
    await expect(addFavorite(ctx.db, user.userId, id!)).rejects.toMatchObject({
      code: "torrent_not_found",
    });

    await ctx.db.updateTable("torrents").set({ status: "approved" }).where("id", "=", id!).execute();
    await ctx.db.updateTable("torrents").set({ deleted_at: Date.now() }).where("id", "=", id!).execute();
    await expect(addFavorite(ctx.db, user.userId, id!)).rejects.toMatchObject({
      code: "torrent_not_found",
    });

    // 复位
    await ctx.db.updateTable("torrents").set({ deleted_at: null }).where("id", "=", id!).execute();
  });

  it("多个用户收藏同一种子，计数累加", async () => {
    const [id] = await approvedIds(1);
    await addFavorite(ctx.db, user.userId, id!);
    await addFavorite(ctx.db, admin.userId, id!);

    const state = await favoriteStateOf(ctx.db, id!, user.userId);
    expect(state.count).toBe(2);
    expect(state.favorited).toBe(true);
  });
});

describe("收藏接口", () => {
  it("状态、收藏、取消与 CSRF", async () => {
    const [id] = await approvedIds(1);

    const initial = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents/${String(id)}/favorite`,
      headers: headers(user),
    });
    expect(initial.statusCode).toBe(200);
    expect((initial.json() as { favorited: boolean }).favorited).toBe(false);

    const noCsrf = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/torrents/${String(id)}/favorite`,
      headers: { cookie: user.cookieHeader },
      payload: { favorited: true },
    });
    expect(noCsrf.statusCode).toBe(403);

    const add = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/torrents/${String(id)}/favorite`,
      headers: headers(user),
      payload: { favorited: true },
    });
    expect(add.statusCode).toBe(200);
    const added = add.json() as { favorited: boolean; count: number };
    expect(added.favorited).toBe(true);
    expect(added.count).toBe(1);

    const remove = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/torrents/${String(id)}/favorite`,
      headers: headers(user),
      payload: { favorited: false },
    });
    expect(remove.statusCode).toBe(200);
    expect((remove.json() as { count: number }).count).toBe(0);
  });

  it("未登录可以读状态但不能写", async () => {
    const [id] = await approvedIds(1);

    const read = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents/${String(id)}/favorite`,
    });
    expect(read.statusCode).toBe(200);

    const write = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/torrents/${String(id)}/favorite`,
      payload: { favorited: true },
    });
    expect(write.statusCode).toBe(401);
  });

  it("列表接口分页、含不可用条目、排序为最近收藏优先", async () => {
    const ids = await approvedIds(3);
    expect(ids.length).toBe(3);

    for (const id of ids) {
      await addFavorite(ctx.db, user.userId, id);
    }

    const list = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/favorites?limit=2`,
      headers: headers(user),
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as {
      items: { torrent: { id: number }; created_at: number; unavailable: boolean }[];
      next_cursor: number | null;
      total: number;
    };
    expect(body.items).toHaveLength(2);
    expect(body.total).toBe(3);
    expect(body.next_cursor).toBeTruthy();

    // 最近的在前（后收藏的 id 更大）
    expect(body.items[0]!.torrent.id).toBe(ids[2]);

    const next = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/favorites?limit=2&before=${String(body.next_cursor)}`,
      headers: headers(user),
    });
    const nextBody = next.json() as { items: { torrent: { id: number } }[] };
    expect(nextBody.items).toHaveLength(1);

    // 把其中一份下架，列表应标为不可用但仍在
    const target = ids[0]!;
    await ctx.db.updateTable("torrents").set({ deleted_at: Date.now() }).where("id", "=", target).execute();

    const afterDelete = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/favorites?limit=10`,
      headers: headers(user),
    });
    const afterBody = afterDelete.json() as {
      items: { torrent: { id: number }; unavailable: boolean }[];
      total: number;
    };
    expect(afterBody.total).toBe(3);
    const item = afterBody.items.find((entry) => entry.torrent.id === target);
    expect(item).toBeTruthy();
    expect(item!.unavailable).toBe(true);

    await ctx.db.updateTable("torrents").set({ deleted_at: null }).where("id", "=", target).execute();
  });

  it("列表未登录返回 401", async () => {
    const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/me/favorites` });
    expect(res.statusCode).toBe(401);
  });
});

describe("列表里的收藏数", () => {
  it("浏览列表带出 favorite_count", async () => {
    const ids = await approvedIds(2);
    await addFavorite(ctx.db, user.userId, ids[0]!);
    await addFavorite(ctx.db, admin.userId, ids[0]!);
    await addFavorite(ctx.db, user.userId, ids[1]!);

    const list = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents?limit=50` });
    expect(list.statusCode).toBe(200);
    const items = (list.json() as { items: { id: number; favorite_count: number }[] }).items;

    const first = items.find((item) => item.id === ids[0]);
    expect(first?.favorite_count).toBe(2);

    const second = items.find((item) => item.id === ids[1]);
    expect(second?.favorite_count).toBe(1);
  });

  it("详情页带出 favorite_count", async () => {
    const [id] = await approvedIds(1);
    await addFavorite(ctx.db, user.userId, id!);

    const detail = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents/${String(id)}` });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as { favorite_count: number }).favorite_count).toBe(1);
  });
});
