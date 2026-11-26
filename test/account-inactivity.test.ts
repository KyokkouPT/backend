import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from "vitest";
import { createTestContext, login, type TestContext, type LoggedIn } from "./helpers.js";
import { getInactivityPolicy, saveInactivityPolicy, previewInactivity, runAccountInactivity } from "../src/lib/account-inactivity.js";
import { touchAccountActivity } from "../src/lib/account-activity.js";
import { setAccountParking } from "../src/lib/account-lifecycle.js";
import { restoreSuspendedUsers } from "../src/lib/assessments.js";
import { initSchedulers, stopSchedulers } from "../src/lib/scheduler.js";
import { migration037 } from "../src/db/migrations/037_account_inactivity.js";

let ctx: TestContext, admin: LoggedIn, user: LoggedIn;
const DAY = 86_400_000;
const policy = { no_transfer_days: 30, inactive_days: 180, parked_days: 365, notice_days: 7, exempt_rank: 100 };
const headers = (auth: LoggedIn) => ({ cookie: auth.cookieHeader, "x-csrf-token": auth.csrfToken });
beforeAll(async () => { ctx = await createTestContext({ rateLimit: false }); admin = await login(ctx.app); user = await login(ctx.app, "axue"); });
afterAll(async () => { stopSchedulers(); await ctx.app.close(); await ctx.db.destroy(); });
beforeEach(async () => {
  await ctx.db.deleteFrom("inactivity_notices").execute();
  await ctx.db.deleteFrom("account_lifecycle").where("user_id", "=", user.userId).execute();
  await ctx.db.deleteFrom("notifications").where("kind", "=", "account").execute();
  await ctx.db.updateTable("users").set({ status: "active", role: "user", suspended_until: null, created_at: Date.now() - 600 * DAY,
    last_seen_at: Date.now() - 500 * DAY, raw_uploaded: 0, raw_downloaded: 0 }).where("id", "=", user.userId).execute();
  const current = await getInactivityPolicy(ctx.db);
  await saveInactivityPolicy(ctx.db, { revision: current.revision, enabled: false, policy }, admin.userId);
});
async function enable() { const current = await getInactivityPolicy(ctx.db); return saveInactivityPolicy(ctx.db, { ...current, enabled: true }, admin.userId); }
async function state() { return ctx.db.selectFrom("users").select(["status", "suspended_until"]).where("id", "=", user.userId).executeTakeFirstOrThrow(); }
async function preview(now: number) { return (await previewInactivity(ctx.db, { now })).items.find((item) => item.user_id === user.userId)!; }

describe("inactivity notice and suspension", () => {
  it("defaults off, protects configuration with permissions/CSRF, validates and rejects stale revisions", async () => {
    await migration037.up({ db: ctx.db, dialect: "sqlite" });
    await migration037.up({ db: ctx.db, dialect: "sqlite" });
    expect((await getInactivityPolicy(ctx.db)).enabled).toBe(false);
    expect((await runAccountInactivity(ctx.db)).notified).toBe(0);
    const settings = await getInactivityPolicy(ctx.db);
    const request = { method: "PUT" as const, url: "/api/v1/staff/account-inactivity", payload: { ...settings, enabled: true } };
    expect((await ctx.app.inject({ ...request, headers: headers(user) })).statusCode).toBe(403);
    expect((await ctx.app.inject({ ...request, headers: { cookie: admin.cookieHeader } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ ...request, headers: headers(admin), payload: { ...settings, policy: { ...policy, notice_days: 31 } } })).statusCode).toBe(400);
    expect((await ctx.app.inject({ ...request, headers: headers(admin) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ ...request, headers: headers(admin) })).statusCode).toBe(409);
    const response = await ctx.app.inject({ method: "GET", url: "/api/v1/staff/account-inactivity/preview?limit=1", headers: headers(admin) });
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json().items).toHaveLength(1);
    expect(response.json().next_cursor).not.toBeNull();
  });
  it("gives already overdue accounts a full notice period, matches preview, revokes sessions and stays idempotent", async () => {
    const now = Date.now(); await enable();
    expect((await preview(now)).next_action).toBe("notify");
    await Promise.all([runAccountInactivity(ctx.db, { now }), runAccountInactivity(ctx.db, { now })]);
    expect(await ctx.db.selectFrom("notifications").select("id").where("user_id", "=", user.userId).where("title", "=", "账号不活跃提醒").execute()).toHaveLength(1);
    expect(await preview(now)).toMatchObject({ next_action: "wait", disable_at: now + 7 * DAY });
    expect((await runAccountInactivity(ctx.db, { now: now + 7 * DAY - 1 })).suspended).toBe(0);
    expect((await preview(now + 7 * DAY)).next_action).toBe("suspend");
    await Promise.all([runAccountInactivity(ctx.db, { now: now + 7 * DAY }), runAccountInactivity(ctx.db, { now: now + 7 * DAY })]);
    expect(await ctx.db.selectFrom("audit_logs").select("id").where("action", "=", "account.inactivity_suspended").where("target_id", "=", String(user.userId)).where("created_at", "=", now + 7 * DAY).execute()).toHaveLength(1);
    expect(await state()).toEqual({ status: "suspended", suspended_until: null });
    expect(await ctx.db.selectFrom("sessions").select("id").where("user_id", "=", user.userId).execute()).toHaveLength(0);
    expect(await preview(now + 7 * DAY)).toMatchObject({ next_action: "suspended" });
    // A later assessment timer cannot undo an inactivity suspension.
    await ctx.db.updateTable("users").set({ suspended_until: now - 1 }).where("id", "=", user.userId).execute();
    await restoreSuspendedUsers(ctx.db); expect((await state()).status).toBe("suspended");
  });
  it("cancels after activity and restarts the full notice period after policy changes and re-enabling", async () => {
    const now = Date.now(); await enable(); await runAccountInactivity(ctx.db, { now });
    await touchAccountActivity(ctx.db, user.userId, now + DAY);
    expect((await preview(now + 7 * DAY)).next_action).toBe("none");
    await runAccountInactivity(ctx.db, { now: now + 7 * DAY });
    expect(await ctx.db.selectFrom("inactivity_notices").selectAll().where("user_id", "=", user.userId).execute()).toHaveLength(0);
    await runAccountInactivity(ctx.db, { now: now + 40 * DAY });
    const settings = await getInactivityPolicy(ctx.db);
    await saveInactivityPolicy(ctx.db, { ...settings, policy: { ...policy, notice_days: 8 } }, admin.userId);
    await runAccountInactivity(ctx.db, { now: now + 46 * DAY });
    expect(await preview(now + 46 * DAY)).toMatchObject({ next_action: "wait", disable_at: now + 54 * DAY });
    await saveInactivityPolicy(ctx.db, { ...await getInactivityPolicy(ctx.db), enabled: false }, admin.userId);
    await runAccountInactivity(ctx.db, { now: now + 100 * DAY }); expect((await state()).status).toBe("active");
    await enable(); await runAccountInactivity(ctx.db, { now: now + 101 * DAY });
    expect(await preview(now + 101 * DAY)).toMatchObject({ next_action: "wait", disable_at: now + 109 * DAY });
  });
  it("rechecks management exemptions and parking changes before disabling", async () => {
    const now = Date.now(); await enable(); await runAccountInactivity(ctx.db, { now });
    await ctx.db.updateTable("users").set({ role: "moderator" }).where("id", "=", user.userId).execute();
    await runAccountInactivity(ctx.db, { now: now + 7 * DAY }); expect((await state()).status).toBe("active");
    expect(await preview(now + 7 * DAY)).toMatchObject({ reason: "staff_exempt", next_action: "none" });
    await ctx.db.updateTable("users").set({ role: "user" }).where("id", "=", user.userId).execute();
    await runAccountInactivity(ctx.db, { now });
    await ctx.db.updateTable("site_settings").set({ value_json: JSON.stringify({ parking_enabled: true }) }).where("key", "=", "account_lifecycle").execute();
    await setAccountParking(ctx.db, { databaseDriver: "sqlite" }, user.userId, true);
    await runAccountInactivity(ctx.db, { now: now + 7 * DAY });
    expect(await preview(now + 7 * DAY)).toMatchObject({ reason: "parked", next_action: "wait", disable_at: now + 14 * DAY });
  });
  it("restores via staff action with fresh activity, and scans beyond the first page", async () => {
    const now = Date.now(); await enable();
    for (let index = 0; index < 30; index++) await runAccountInactivity(ctx.db, { now, limit: 1 });
    expect((await preview(now)).next_action).toBe("wait");
    await runAccountInactivity(ctx.db, { now: now + 7 * DAY });
    const response = await ctx.app.inject({ method: "POST", url: `/api/v1/staff/users/${user.userId}/restore`, headers: headers(admin), payload: {} });
    expect(response.statusCode).toBe(200);
    expect((await preview(Date.now())).next_action).toBe("none");
    expect((await state()).status).toBe("active");
  });
  it("runs the leased background task without page requests", async () => {
    await enable(); vi.useFakeTimers();
    try {
      initSchedulers(ctx.db, { info: () => undefined, error: () => undefined }, "inactivity-test");
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1000);
      expect((await preview(Date.now())).next_action).toBe("wait");
    } finally { stopSchedulers(); vi.useRealTimers(); }
  });
});
