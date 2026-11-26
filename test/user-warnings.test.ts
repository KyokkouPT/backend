import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestContext, login, type TestContext, type LoggedIn } from "./helpers.js";
import { cancelWarningExpiries, expireUserWarnings, issueUserWarning } from "../src/lib/user-warnings.js";
import { sql } from "kysely";
import { initSchedulers, stopSchedulers } from "../src/lib/scheduler.js";

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;
const DAY = 86_400_000;
beforeAll(async () => { ctx = await createTestContext({ rateLimit: false }); admin = await login(ctx.app); user = await login(ctx.app, "axue"); });
beforeEach(async () => {
  await ctx.db.deleteFrom("user_warnings").execute();
  await ctx.db.deleteFrom("audit_logs").where("action", "in", ["user.warn", "user.warning_expired"]).execute();
  await ctx.db.updateTable("users").set({ warnings: 2 }).where("id", "=", user.userId).execute();
});
afterAll(async () => { await ctx.app.close(); await ctx.db.destroy(); });
const headers = (auth: LoggedIn) => ({ cookie: auth.cookieHeader, "x-csrf-token": auth.csrfToken });
const url = () => `/api/v1/staff/users/${String(user.userId)}/warnings`;
async function count() { return Number((await ctx.db.selectFrom("users").select("warnings").where("id", "=", user.userId).executeTakeFirstOrThrow()).warnings); }
function issue(durationDays: number, now = Date.now()) { return issueUserWarning(ctx.db, { userId: user.userId, actorId: admin.userId, reason: "测试限期警告", durationDays, now }); }

describe("individual warning expiry", () => {
  it("requires staff permission and CSRF; refuses self-warning and invalid bodies", async () => {
    expect((await ctx.app.inject({ method: "GET", url: url(), headers: headers(user) })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "POST", url: url(), headers: { cookie: admin.cookieHeader }, payload: {} })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "POST", url: url(), headers: headers(user), payload: {} })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "POST", url: url(), headers: headers(admin), payload: { duration_days: -1 } })).statusCode).toBe(400);
    expect((await ctx.app.inject({ method: "POST", url: `/api/v1/staff/users/${String(admin.userId)}/warnings`, headers: headers(admin), payload: {} })).json()).toMatchObject({ code: "self_action" });
    expect(await count()).toBe(2);
  });
  it("keeps old and permanent warnings; expires each temporary warning once at its boundary", async () => {
    const now = Date.now();
    await issue(0, now); await issue(1, now);
    expect(await count()).toBe(4);
    expect(await expireUserWarnings(ctx.db, { now: now + DAY - 1 })).toBe(0);
    expect(await expireUserWarnings(ctx.db, { now: now + DAY })).toBe(1);
    expect(await count()).toBe(3);
    expect(await expireUserWarnings(ctx.db, { now: now + 5000 * DAY })).toBe(0);
    expect(await ctx.db.selectFrom("audit_logs").selectAll().where("action", "=", "user.warning_expired").execute()).toHaveLength(1);
  });
  it("serializes concurrent issuance and expiry without duplicate decrements or notifications", async () => {
    const now = Date.now();
    await Promise.all(Array.from({ length: 6 }, () => issue(1, now)));
    expect(await count()).toBe(8);
    const notifications = await ctx.db.selectFrom("notifications").selectAll().where("title", "=", "一条警告已到期解除").execute();
    const results = await Promise.all(Array.from({ length: 3 }, () => expireUserWarnings(ctx.db, { now: now + DAY })));
    expect(results.reduce((sum, value) => sum + value, 0)).toBe(6);
    expect(await count()).toBe(2);
    expect((await ctx.db.selectFrom("notifications").selectAll().where("title", "=", "一条警告已到期解除").execute()).length - notifications.length).toBe(6);
  });
  it("cancels outstanding expiry when staff rebases the total through the existing edit API", async () => {
    const now = Date.now(); await issue(1, now);
    const response = await ctx.app.inject({ method: "PUT", url: `/api/v1/staff/users/${String(user.userId)}`, headers: headers(admin), payload: { warnings: 5 } });
    expect(response.statusCode).toBe(200);
    expect(await expireUserWarnings(ctx.db, { now: now + DAY })).toBe(0);
    expect(await count()).toBe(5);
    expect((await ctx.db.selectFrom("user_warnings").select("revoked_at").executeTakeFirstOrThrow()).revoked_at).not.toBeNull();
  });
  it("serializes absolute resets against expiration and never underflows", async () => {
    const now = Date.now(); await issue(1, now);
    await Promise.all([expireUserWarnings(ctx.db, { now: now + DAY }), ctx.db.transaction().execute(async (trx) => {
      await trx.updateTable("users").set({ warnings: 0 }).where("id", "=", user.userId).execute();
      await cancelWarningExpiries(trx, user.userId, now + DAY);
    })]);
    expect(await count()).toBe(0);
    await issue(1, now); await ctx.db.updateTable("users").set({ warnings: 0 }).where("id", "=", user.userId).execute();
    await expireUserWarnings(ctx.db, { now: now + DAY }); expect(await count()).toBe(0);
  });
  it("preserves additional permanent assessment increments during expiry", async () => {
    const now = Date.now(); await issue(1, now);
    await Promise.all([expireUserWarnings(ctx.db, { now: now + DAY }), ctx.db.updateTable("users").set({ warnings: sql`warnings + 2` }).where("id", "=", user.userId).execute()]);
    expect(await count()).toBe(4);
  });
  it("supports the legacy warn action, private paginated history and safe manual settlement", async () => {
    const response = await ctx.app.inject({ method: "POST", url: `/api/v1/staff/users/${String(user.userId)}/warn`, headers: headers(admin), payload: { reason: "原有快捷警告" } });
    expect(response.statusCode).toBe(200);
    await issue(1);
    const history = await ctx.app.inject({ method: "GET", url: `${url()}?limit=1`, headers: headers(admin) });
    expect(history.headers["cache-control"]).toBe("private, no-store");
    expect(history.json()).toMatchObject({ total_warnings: 4, items: [{ reason: "测试限期警告" }] });
    const next = await ctx.app.inject({ method: "GET", url: `${url()}?before=${String(history.json().next_cursor)}`, headers: headers(admin) });
    expect(next.json().items[0]).toMatchObject({ reason: "原有快捷警告", expires_at: null });
    expect((await ctx.app.inject({ method: "POST", url: `${url()}/settle`, headers: headers(admin) })).json()).toMatchObject({ ok: true, expired: 0 });
  });
  it("expires warnings through the leased scheduler without a browser request", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-26T00:00:00Z"));
      await issue(1, Date.now() - 2 * DAY);
      initSchedulers(ctx.db, { info: () => undefined, error: () => undefined }, "warning-scheduler-test");
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1000);
      expect(await count()).toBe(2);
      expect(await ctx.db.selectFrom("audit_logs").selectAll().where("action", "=", "user.warning_expired").execute()).toHaveLength(1);
    } finally { stopSchedulers(); vi.useRealTimers(); }
  });
});
