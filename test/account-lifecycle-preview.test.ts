import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountLifecyclePreviewPolicy } from "@kyokkou/contracts";
import { previewAccountLifecycle } from "../src/lib/account-lifecycle.js";
import { touchAccountActivity } from "../src/lib/account-activity.js";
import { createTestContext, login, type TestContext, type LoggedIn } from "./helpers.js";

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;
const policy = { no_transfer_days: 30, inactive_days: 180, parked_days: 365, notice_days: 7, exempt_rank: 100 };
const DAY = 86_400_000;
beforeAll(async () => { ctx = await createTestContext({ rateLimit: false }); admin = await login(ctx.app); user = await login(ctx.app, "axue"); });
afterAll(async () => { await ctx.app.close(); await ctx.db.destroy(); });
const headers = (auth: LoggedIn) => ({ cookie: auth.cookieHeader, "x-csrf-token": auth.csrfToken });
async function age(days: number, now: number, raw = 0) {
  await ctx.db.updateTable("users").set({ created_at: now - 500 * DAY, last_seen_at: now - days * DAY,
    raw_uploaded: raw, raw_downloaded: 0, status: "active" }).where("id", "=", user.userId).execute();
  await ctx.db.deleteFrom("account_lifecycle").where("user_id", "=", user.userId).execute();
}
async function result(now: number, patch: Partial<typeof policy> = {}) {
  return (await previewAccountLifecycle(ctx.db, { ...policy, ...patch }, { now })).items.find((item) => item.user_id === user.userId)!;
}

describe("read-only lifecycle policy preview and activity", () => {
  it("tracks authenticated browsing, throttles writes, and never moves activity backwards", async () => {
    const now = Date.now();
    await age(40, now);
    await ctx.app.inject({ method: "GET", url: "/api/v1/bootstrap", headers: headers(user) });
    const current = await ctx.db.selectFrom("users").select("last_seen_at").where("id", "=", user.userId).executeTakeFirstOrThrow();
    expect(Number(current.last_seen_at)).toBeGreaterThanOrEqual(now);
    await touchAccountActivity(ctx.db, user.userId, now - DAY);
    await touchAccountActivity(ctx.db, user.userId, now + 1000);
    expect((await ctx.db.selectFrom("users").select("last_seen_at").where("id", "=", user.userId).executeTakeFirstOrThrow()).last_seen_at).toBe(current.last_seen_at);
    await ctx.db.updateTable("users").set({ status: "suspended", last_seen_at: now - 40 * DAY }).where("id", "=", user.userId).execute();
    await touchAccountActivity(ctx.db, user.userId, now);
    expect((await ctx.db.selectFrom("users").select("last_seen_at").where("id", "=", user.userId).executeTakeFirstOrThrow()).last_seen_at).toBe(now - 40 * DAY);
  });
  it("requires staff settings permission and CSRF, validates the complete draft, and changes no policies", async () => {
    const request = { method: "POST" as const, url: "/api/v1/staff/account-lifecycle/preview", payload: { policy } };
    expect((await ctx.app.inject({ ...request, headers: headers(user) })).statusCode).toBe(403);
    expect((await ctx.app.inject({ ...request, headers: { cookie: admin.cookieHeader } })).statusCode).toBe(403);
    expect(accountLifecyclePreviewPolicy.safeParse({ ...policy, no_transfer_days: 5 }).success).toBe(false);
    const before = await ctx.db.selectFrom("site_settings").selectAll().orderBy("key").execute();
    const response = await ctx.app.inject({ ...request, headers: headers(admin) });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(await ctx.db.selectFrom("site_settings").selectAll().orderBy("key").execute()).toEqual(before);
    expect(JSON.stringify(response.json())).not.toContain("password_hash");
  });
  it("handles exact warning/disable boundaries and preserves accounts and notices", async () => {
    const now = Date.now();
    await age(23, now);
    expect(await result(now - 1)).toMatchObject({ action: "none", reason: "not_due" });
    expect(await result(now)).toMatchObject({ action: "notify", reason: "no_transfer" });
    const before = await ctx.db.selectFrom("users").selectAll().where("id", "=", user.userId).executeTakeFirstOrThrow();
    const notices = await ctx.db.selectFrom("notifications").selectAll().execute();
    expect(await result(now + 7 * DAY)).toMatchObject({ action: "disable_candidate", reason: "no_transfer" });
    expect(await ctx.db.selectFrom("users").selectAll().where("id", "=", user.userId).executeTakeFirstOrThrow()).toEqual(before);
    expect(await ctx.db.selectFrom("notifications").selectAll().execute()).toEqual(notices);
  });
  it("distinguishes parked, real-traffic and zero-traffic tiers; zero disables each tier", async () => {
    const now = Date.now();
    await age(200, now, 1);
    expect(await result(now)).toMatchObject({ action: "disable_candidate", reason: "inactive", threshold_days: 180 });
    await ctx.db.insertInto("account_lifecycle").values({ user_id: user.userId, parked_at: now - 250 * DAY, updated_at: now }).execute();
    expect(await result(now)).toMatchObject({ action: "none", reason: "not_due", threshold_days: 365 });
    expect(await result(now + 165 * DAY)).toMatchObject({ action: "disable_candidate", reason: "parked" });
    expect(await result(now, { parked_days: 0 })).toMatchObject({ action: "none", reason: "threshold_disabled" });
  });
  it("exempts management, configured ranks and non-active accounts, and paginates by account ID", async () => {
    const now = Date.now();
    await age(500, now);
    expect(await result(now, { exempt_rank: 1 })).toMatchObject({ action: "none", reason: "rank_exempt" });
    await ctx.db.updateTable("users").set({ status: "banned" }).where("id", "=", user.userId).execute();
    expect(await result(now)).toMatchObject({ action: "none", reason: "status_exempt" });
    const page = await previewAccountLifecycle(ctx.db, policy, { now, limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.reason).toBe("staff_exempt");
    const next = await previewAccountLifecycle(ctx.db, policy, { now, afterId: page.next_cursor!, limit: 1 });
    expect(next.items[0]?.user_id).not.toBe(page.items[0]?.user_id);
  });
});
