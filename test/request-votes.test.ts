import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { expireRequestVotes, voteRequest, voteSummaries } from "../src/lib/request-votes.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * F3 · 求种投票（候选机制）。
 *
 * 重点：
 * 1. 一人一票、可改票、可撤票；不能给自己投；
 * 2. 到期裁决：够票保留（清期限），不够票驳回**并退还托管悬赏**；
 * 3. 裁决幂等：重复跑不会二次退款；
 * 4. 列表的票数 / my_vote / can_vote 正确。
 */

let ctx: TestContext;
let axue: LoggedIn;
let root: LoggedIn;
let admin: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function createRequest(session: LoggedIn, bounty = 500): Promise<number> {
  const res = await ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/requests`,
    headers: headers(session),
    payload: { title: "求一部测试片 2024", bounty },
  });
  expect(res.statusCode).toBe(201);
  const row = await ctx.db
    .selectFrom("requests")
    .select("id")
    .orderBy("id", "desc")
    .executeTakeFirstOrThrow();
  return Number(row.id);
}

async function vote(session: LoggedIn, id: number, value: 1 | -1 | 0) {
  return ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/requests/${String(id)}/vote`,
    headers: headers(session),
    payload: { vote: value },
  });
}

async function listRequests(session: LoggedIn) {
  const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/requests`, headers: headers(session) });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    items: {
      id: number;
      status: string;
      votes: { up: number; down: number };
      my_vote: number;
      can_vote: boolean;
      deadline_at: number | null;
      reject_reason: string | null;
    }[];
    policy: { vote_days: number; min_votes: number };
  };
}

beforeAll(async () => {
  ctx = await createTestContext();
  axue = await login(ctx.app, "axue", TEST_PASSWORD);
  root = await login(ctx.app, "root", TEST_PASSWORD);
  admin = await login(ctx.app, "lightbringer");
});

beforeEach(async () => {
  await ctx.db.deleteFrom("request_votes").execute();
  await ctx.db.deleteFrom("requests").execute();
  await ctx.db.deleteFrom("notifications").execute();
  await ctx.db.deleteFrom("bonus_ledger").execute();
  await ctx.db.updateTable("users").set({ bonus: 100000 }).where("username", "=", "axue").execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("投票", () => {
  it("投票计数、改票、撤票", async () => {
    const id = await createRequest(axue);

    const up = await vote(root, id, 1);
    expect(up.statusCode).toBe(200);
    expect((up.json() as { votes: { up: number; down: number } }).votes.up).toBe(1);

    // 改票：支持 → 反对
    const flip = await vote(root, id, -1);
    expect((flip.json() as { votes: { up: number; down: number } }).votes).toEqual({ up: 0, down: 1 });

    // 撤票
    const clear = await vote(root, id, 0);
    expect((clear.json() as { votes: { up: number; down: number } }).votes).toEqual({ up: 0, down: 0 });
    expect((await ctx.db.selectFrom("request_votes").select("id").execute())).toHaveLength(0);
  });

  it("不能给自己投；不存在的求种 404；非法票值 400", async () => {
    const id = await createRequest(axue);
    expect((await vote(axue, id, 1)).statusCode).toBe(403);

    expect((await vote(root, 999999, 1)).statusCode).toBe(404);

    const bad = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/requests/${String(id)}/vote`,
      headers: headers(root),
      payload: { vote: 5 },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("缺 CSRF 被拒", async () => {
    const id = await createRequest(axue);
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/requests/${String(id)}/vote`,
      headers: { cookie: root.cookieHeader },
      payload: { vote: 1 },
    });
    expect(res.statusCode).toBe(403);
  });

  it("列表带票数、我的票与 can_vote", async () => {
    const id = await createRequest(axue);
    await vote(root, id, 1);

    const asRoot = await listRequests(root);
    const mine = asRoot.items.find((item) => item.id === id)!;
    expect(mine.votes.up).toBe(1);
    expect(mine.my_vote).toBe(1);
    expect(mine.can_vote).toBe(true); // root 不是发起人

    const asAxue = await listRequests(axue);
    const own = asAxue.items.find((item) => item.id === id)!;
    expect(own.my_vote).toBe(0);
    expect(own.can_vote).toBe(false); // 自己的求种不能投

    expect(asRoot.policy.vote_days).toBeGreaterThanOrEqual(0);
    expect(asRoot.policy.min_votes).toBeGreaterThanOrEqual(0);
  });

  it("创建时按配置写入投票截止时间", async () => {
    const id = await createRequest(axue);
    const row = await ctx.db
      .selectFrom("requests")
      .select(["deadline_at", "reject_reason"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    // 默认 request_vote_days = 7
    expect(row.deadline_at).not.toBeNull();
    expect(Number(row.deadline_at)).toBeGreaterThan(Date.now());
    expect(row.reject_reason).toBeNull();
  });
});

describe("到期裁决", () => {
  it("票数达标 → 通过并清掉期限，不退款", async () => {
    const id = await createRequest(axue, 500);
    // 先把截止时间调到过去
    await ctx.db.updateTable("requests").set({ deadline_at: Date.now() - 1000 }).where("id", "=", id).execute();
    // 3 个不同用户投支持票（axue 是发起人，不能投）
    for (const by of [root.userId, admin.userId]) {
      await ctx.db
        .insertInto("request_votes")
        .values({ request_id: id, user_id: by, vote: 1, created_at: Date.now(), updated_at: Date.now() })
        .execute();
    }

    const before = await ctx.db
      .selectFrom("users")
      .select("bonus")
      .where("username", "=", "axue")
      .executeTakeFirstOrThrow();

    const result = await expireRequestVotes(ctx.db, { minVotes: 2 });
    expect(result.approved).toBe(1);
    expect(result.rejected).toBe(0);

    const row = await ctx.db
      .selectFrom("requests")
      .select(["status", "deadline_at"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("open");
    expect(row.deadline_at).toBeNull();

    const after = await ctx.db
      .selectFrom("users")
      .select("bonus")
      .where("username", "=", "axue")
      .executeTakeFirstOrThrow();
    expect(Number(after.bonus)).toBeCloseTo(Number(before.bonus), 6);
  });

  it("票数不足 → 驳回、退款、通知，且幂等", async () => {
    const id = await createRequest(axue, 500);
    await ctx.db.updateTable("requests").set({ deadline_at: Date.now() - 1000 }).where("id", "=", id).execute();

    // 一张反对票，minVotes 要求 3
    await ctx.db
      .insertInto("request_votes")
      .values({ request_id: id, user_id: root.userId, vote: -1, created_at: Date.now(), updated_at: Date.now() })
      .execute();

    const before = await ctx.db
      .selectFrom("users")
      .select("bonus")
      .where("username", "=", "axue")
      .executeTakeFirstOrThrow();

    const first = await expireRequestVotes(ctx.db, { minVotes: 3 });
    expect(first.rejected).toBe(1);
    expect(first.refunded).toBe(1);

    const row = await ctx.db
      .selectFrom("requests")
      .select(["status", "reject_reason"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("rejected");
    expect(row.reject_reason).toContain("投票期结束");

    const after = await ctx.db
      .selectFrom("users")
      .select("bonus")
      .where("username", "=", "axue")
      .executeTakeFirstOrThrow();
    expect(Number(after.bonus)).toBeCloseTo(Number(before.bonus) + 500, 6);

    const ledger = await ctx.db
      .selectFrom("bonus_ledger")
      .select(["kind", "delta"])
      .where("ref_type", "=", "request")
      .where("ref_id", "=", String(id))
      .execute();
    expect(ledger.some((entry) => entry.kind === "request_refund")).toBe(true);

    const notifications = await ctx.db
      .selectFrom("notifications")
      .select("id")
      .where("user_id", "=", axue.userId)
      .execute();
    expect(notifications.length).toBeGreaterThan(0);

    // 再跑一次：不应该二次退款
    const second = await expireRequestVotes(ctx.db, { minVotes: 3 });
    expect(second.rejected).toBe(0);
    const again = await ctx.db
      .selectFrom("users")
      .select("bonus")
      .where("username", "=", "axue")
      .executeTakeFirstOrThrow();
    expect(Number(again.bonus)).toBeCloseTo(Number(after.bonus), 6);
  });

  it("支持票多于反对票但未达最低票数 → 驳回", async () => {
    const id = await createRequest(axue, 500);
    await ctx.db.updateTable("requests").set({ deadline_at: Date.now() - 1000 }).where("id", "=", id).execute();
    await ctx.db
      .insertInto("request_votes")
      .values({ request_id: id, user_id: root.userId, vote: 1, created_at: Date.now(), updated_at: Date.now() })
      .execute();

    const result = await expireRequestVotes(ctx.db, { minVotes: 3 });
    expect(result.rejected).toBe(1);
    expect(result.refunded).toBe(1);
  });

  it("已结束的求种不能再投票", async () => {
    const id = await createRequest(axue);
    await ctx.db.updateTable("requests").set({ status: "fulfilled" }).where("id", "=", id).execute();

    const res = await vote(root, id, 1);
    expect(res.statusCode).toBe(409);
    expect((res.json() as { code: string }).code).toBe("request_not_open");
  });

  it("投票期已过的求种，接口拒绝投票", async () => {
    const id = await createRequest(axue);
    await ctx.db.updateTable("requests").set({ deadline_at: Date.now() - 1000 }).where("id", "=", id).execute();

    const res = await vote(root, id, 1);
    expect(res.statusCode).toBe(409);
    expect((res.json() as { code: string }).code).toBe("vote_closed");
  });
});

describe("底层函数", () => {
  it("voteSummaries 对没有投票的求种返回零值", async () => {
    const id = await createRequest(axue);
    const summary = await voteSummaries(ctx.db, [id], root.userId);
    expect(summary.get(id)).toEqual({ up: 0, down: 0, mine: 0 });
  });

  it("voteRequest 接受 0 当撤票，且不产生行", async () => {
    const id = await createRequest(axue);
    await voteRequest(ctx.db, { requestId: id, userId: root.userId, vote: 1 });
    const cleared = await voteRequest(ctx.db, { requestId: id, userId: root.userId, vote: 0 });
    expect(cleared).toEqual({ up: 0, down: 0, mine: 0 });
  });
});
