import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { createTestContext, login, type TestContext, type LoggedIn } from "./helpers.js";
import { getAccountErasureSettings, previewAccountErasure, saveAccountErasureSettings, runAccountErasure } from "../src/lib/account-erasure.js";
import { migration039 } from "../src/db/migrations/039_account_anonymization.js";
import { createSession } from "../src/auth/session.js";
import { resetAccountInactivity } from "../src/lib/account-inactivity.js";
import { lockMutableAccount } from "../src/lib/account-identity.js";
import { signDownHash } from "../src/lib/downhash.js";
import { initSchedulers, stopSchedulers } from "../src/lib/scheduler.js";

const DAY = 86_400_000;
const policy = { retention_days: 180, notice_days: 30, exempt_rank: 100 };
let ctx: TestContext, admin: LoggedIn, userId: number;
beforeAll(async () => { ctx = await createTestContext({ rateLimit: false }); admin = await login(ctx.app); });
afterAll(async () => { stopSchedulers(); await ctx.app.close(); await ctx.db.destroy(); });
beforeEach(async () => {
  const current = await getAccountErasureSettings(ctx.db);
  await saveAccountErasureSettings(ctx.db, { ...current, enabled: false, policy }, admin.userId);
  const source = await ctx.db.selectFrom("users").selectAll().where("username", "=", "axue").executeTakeFirstOrThrow();
  const { id: _id, ...fields } = source;
  const suffix = randomBytes(6).toString("hex");
  const userClass = await ctx.db.selectFrom("classes").select("id").where("slug", "=", "user").executeTakeFirstOrThrow();
  await ctx.db.insertInto("users").values({ ...fields, username: `erasure-${suffix}`, email: `${suffix}@example.invalid`, passkey: randomBytes(16).toString("hex"),
    status: "suspended", role: "user", class_id: Number(userClass.id), class_key: "user", created_at: Date.now() - 600 * DAY, last_seen_at: Date.now() - 500 * DAY }).execute();
  const user = await ctx.db.selectFrom("users").select("id").where("username", "=", `erasure-${suffix}`).executeTakeFirstOrThrow();
  userId = Number(user.id);
  await ctx.db.insertInto("inactivity_notices").values({ user_id: userId, signature: "original-inactivity", notified_at: Date.now() - 410 * DAY,
    disable_at: Date.now() - 400 * DAY, disabled_at: Date.now() - 400 * DAY }).execute();
});
async function enable(patch: Partial<typeof policy> = {}) {
  const settings = await getAccountErasureSettings(ctx.db);
  const draft = { ...policy, ...patch };
  const preview = await previewAccountErasure(ctx.db, { policy: draft, actorId: admin.userId });
  return saveAccountErasureSettings(ctx.db, { ...settings, enabled: true, policy: draft, preview_token: preview.preview_token }, admin.userId);
}
async function item(now: number) { return (await previewAccountErasure(ctx.db, { now, afterId: userId - 1, limit: 1 })).items[0]!; }
const headers = () => ({ cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken });

describe("account retention and anonymization", () => {
  it("defaults off, reenters migration and requires a recent matching preview to enable", async () => {
    await migration039.up({ db: ctx.db, dialect: "sqlite" }); await migration039.up({ db: ctx.db, dialect: "sqlite" });
    expect((await getAccountErasureSettings(ctx.db)).enabled).toBe(false);
    expect((await runAccountErasure(ctx.db)).notified).toBe(0);
    const settings = await getAccountErasureSettings(ctx.db);
    await expect(saveAccountErasureSettings(ctx.db, { ...settings, enabled: true }, admin.userId)).rejects.toMatchObject({ code: "erasure_preview_required" });
    const preview = await previewAccountErasure(ctx.db, { actorId: admin.userId });
    await expect(saveAccountErasureSettings(ctx.db, { ...settings, enabled: true, policy: { ...policy, retention_days: 181 }, preview_token: preview.preview_token }, admin.userId)).rejects.toMatchObject({ code: "erasure_preview_required" });
    await expect(saveAccountErasureSettings(ctx.db, { ...settings, enabled: true, preview_token: preview.preview_token }, userId)).rejects.toMatchObject({ code: "erasure_preview_required" });
    await ctx.db.updateTable("account_erasure_previews").set({ expires_at: Date.now() - 1 }).execute();
    await expect(saveAccountErasureSettings(ctx.db, { ...settings, enabled: true, preview_token: preview.preview_token }, admin.userId)).rejects.toMatchObject({ code: "erasure_preview_required" });
    await enable();
    await expect(saveAccountErasureSettings(ctx.db, { ...settings, enabled: false }, admin.userId)).rejects.toMatchObject({ code: "erasure_policy_changed" });
  });
  it("enforces API permission, CSRF, input limits and private paginated output", async () => {
    const settings = await getAccountErasureSettings(ctx.db);
    expect((await ctx.app.inject({ method: "PUT", url: "/api/v1/staff/account-erasure", headers: { cookie: admin.cookieHeader }, payload: settings })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "POST", url: "/api/v1/staff/account-erasure/preview", headers: headers(), payload: { policy: { ...policy, notice_days: 0 } } })).statusCode).toBe(400);
    const response = await ctx.app.inject({ method: "GET", url: "/api/v1/staff/account-erasure/preview?limit=1", headers: headers() });
    expect(response.statusCode).toBe(200); expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json().items).toHaveLength(1); expect(response.json().next_cursor).not.toBeNull();
    expect(response.body).not.toContain("password_hash");
  });
  it("honors the retention boundary and gives already overdue users a complete notice", async () => {
    const now = Date.now();
    await ctx.db.updateTable("inactivity_notices").set({ disabled_at: now - 150 * DAY }).where("user_id", "=", userId).execute();
    await enable(); expect((await item(now - 1)).reason).toBe("retention"); expect((await item(now)).action).toBe("notify");
    await runAccountErasure(ctx.db, { now });
    expect(await item(now)).toMatchObject({ action: "wait", erase_at: now + 30 * DAY });
    expect((await item(now + 30 * DAY - 1)).action).toBe("wait");
    expect((await item(now + 30 * DAY)).action).toBe("anonymize");
  });
  it("blocks unresolved appeals, resets the deadline after resolution, and rechecks at execution time", async () => {
    const now = Date.now(); await enable(); await runAccountErasure(ctx.db, { now });
    await ctx.db.insertInto("appeals").values({ user_id: userId, kind: "ban", reason: "保留账号", target_id: null, status: "open", resolved_by: null,
      resolved_at: null, resolution_note: null, created_at: now }).execute();
    expect(await item(now + 30 * DAY)).toMatchObject({ action: "blocked", blockers: ["open_appeal"] });
    await runAccountErasure(ctx.db, { now: now + 30 * DAY });
    expect(await ctx.db.selectFrom("anonymized_accounts").select("user_id").where("user_id", "=", userId).execute()).toHaveLength(0);
    await ctx.db.updateTable("appeals").set({ status: "withdrawn" }).where("user_id", "=", userId).execute();
    await runAccountErasure(ctx.db, { now: now + 31 * DAY });
    expect(await item(now + 31 * DAY)).toMatchObject({ action: "wait", erase_at: now + 61 * DAY });
  });
  it("exempts management, ranks and manually suspended accounts and cancels after restoration", async () => {
    const now = Date.now(); await enable(); await runAccountErasure(ctx.db, { now });
    await ctx.db.updateTable("users").set({ role: "moderator" }).where("id", "=", userId).execute();
    expect((await item(now + 40 * DAY)).reason).toBe("staff_exempt");
    await runAccountErasure(ctx.db, { now: now + 40 * DAY });
    await ctx.db.updateTable("users").set({ role: "user" }).where("id", "=", userId).execute();
    await enable({ exempt_rank: 1 }); expect((await item(now)).reason).toBe("rank_exempt");
    await enable();
    await ctx.db.transaction().execute(async (trx) => {
      await trx.updateTable("users").set({ status: "active" }).where("id", "=", userId).execute();
      await resetAccountInactivity(trx, userId, now);
    });
    expect((await item(now)).reason).toBe("not_inactivity_suspended");
    await ctx.db.updateTable("users").set({ status: "suspended" }).where("id", "=", userId).execute();
    expect((await item(now + 1000 * DAY)).reason).toBe("not_inactivity_suspended");
  });
  it("anonymizes once under concurrency, revokes credentials and preserves historical associations", async () => {
    const now = Date.now();
    const original = await ctx.db.selectFrom("users").selectAll().where("id", "=", userId).executeTakeFirstOrThrow();
    const openTorrentReports = await ctx.db.selectFrom("reports").select("target_id").where("target_type", "=", "torrent").where("status", "=", "open").execute();
    const excluded = new Set(openTorrentReports.map((row) => row.target_id));
    const torrent = (await ctx.db.selectFrom("torrents").select("id").orderBy("id").execute()).find((row) => !excluded.has(String(row.id)));
    if (!torrent) throw new Error("no unreported torrent fixture");
    await ctx.db.updateTable("torrents").set({ uploader_id: userId }).where("id", "=", torrent.id).execute();
    await ctx.db.insertInto("hnr_obligations").values({ user_id: userId, torrent_id: Number(torrent.id), policy_id: null, required_seconds: 100, seeded_seconds: 10,
      deadline_at: now + DAY, status: "inspecting", resolved_at: null, created_at: now,
      requirement: "seed_time", min_ratio: 1 }).execute();
    const obligations = await ctx.db.selectFrom("hnr_obligations").selectAll().where("user_id", "=", userId).execute();
    const downloadToken = signDownHash("test-session-secret-at-least-32-bytes-long", original.passkey, userId, Number(torrent.id));
    await createSession(ctx.db, userId, { ip: "192.0.2.1" });
    await ctx.db.insertInto("password_resets").values({ user_id: userId, token_hash: randomBytes(32).toString("hex"), request_ip_hash: null, expires_at: now + DAY, used_at: null, created_at: now }).execute();
    await ctx.db.insertInto("twofa_recovery_codes").values({ user_id: userId, code_hash: "test-recovery", used_at: null, created_at: now }).execute();
    await ctx.db.insertInto("bonus_ledger").values({ user_id: userId, kind: "adjust", delta: 10, balance_after: 10, ref_type: null, ref_id: null, note: "历史记录", created_at: now }).execute();
    const ledger = await ctx.db.selectFrom("bonus_ledger").selectAll().where("user_id", "=", userId).execute();
    await enable(); await Promise.all([runAccountErasure(ctx.db, { now }), runAccountErasure(ctx.db, { now })]);
    const results = await Promise.all([runAccountErasure(ctx.db, { now: now + 30 * DAY }), runAccountErasure(ctx.db, { now: now + 30 * DAY })]);
    expect(results.reduce((sum, result) => sum + result.anonymized, 0)).toBeGreaterThanOrEqual(1);
    const erased = await ctx.db.selectFrom("users").selectAll().where("id", "=", userId).executeTakeFirstOrThrow();
    expect(erased.username).toMatch(/^anon_[0-9a-f]{24}$/); expect(erased.email).not.toBe(original.email);
    expect(erased).toMatchObject({ status: "banned", password_hash: "", twofa_secret: null, registration_ip_hash: null });
    expect(erased.passkey).not.toBe(original.passkey);
    expect(await ctx.db.selectFrom("bonus_ledger").selectAll().where("user_id", "=", userId).execute()).toEqual(ledger);
    expect(await ctx.db.selectFrom("hnr_obligations").selectAll().where("user_id", "=", userId).execute()).toEqual(obligations);
    expect(Number((await ctx.db.selectFrom("torrents").select("uploader_id").where("id", "=", torrent.id).executeTakeFirstOrThrow()).uploader_id)).toBe(userId);
    expect((await ctx.app.inject({ method: "GET", url: `/t/${torrent.id}/download?downhash=${encodeURIComponent(downloadToken)}` })).statusCode).toBe(401);
    const announce = await ctx.app.inject({ method: "GET", url: `/announce/${original.passkey}?info_hash=${"%01".repeat(20)}&peer_id=${"%02".repeat(20)}` });
    expect(announce.body).toContain("invalid passkey");
    for (const table of ["sessions", "password_resets", "twofa_recovery_codes"] as const) expect(await ctx.db.selectFrom(table).select("id").where("user_id", "=", userId).execute()).toHaveLength(0);
    expect(await ctx.db.selectFrom("audit_logs").select("id").where("action", "=", "account.erasure_completed").where("target_id", "=", String(userId)).execute()).toHaveLength(1);
    expect((await ctx.app.inject({ method: "POST", url: `/api/v1/staff/users/${userId}/restore`, headers: headers(), payload: {} })).statusCode).toBe(409);
    expect((await ctx.app.inject({ method: "PUT", url: `/api/v1/staff/users/${userId}`, headers: headers(), payload: { password: "cannot-restore-123" } })).statusCode).toBe(409);
    await expect(createSession(ctx.db, userId, {})).rejects.toMatchObject({ code: "account_anonymized" });
  });
  it("lists outstanding transactions, reports and anomalies as blockers", async () => {
    const now = Date.now();
    await ctx.db.insertInto("exchange_items").values({ key: `erasure-${randomBytes(8).toString("hex")}`, name: "匿名化阻塞验证",
      description: null, price: 1, inventory: null, limit_per_user: null, enabled: 1, payload_json: "{}", display_order: 0,
      direction: "buy", type: "gift_bonus", amount: 1, params_json: "{}", min_class_rank: null }).execute();
    const exchange = await ctx.db.selectFrom("exchange_items").select("id").where("name", "=", "匿名化阻塞验证").executeTakeFirstOrThrow();
    await ctx.db.insertInto("requests").values({ user_id: userId, title: "未结求种", description: null, category_id: null, bounty_bonus: 100, status: "open", created_at: now, resolved_at: null, fulfilled_by: null }).execute();
    await ctx.db.insertInto("redemptions").values({ user_id: userId, item_id: Number(exchange.id), price: 1, status: "pending", created_at: now,
      idempotency_key: randomBytes(16).toString("hex"), type: null, params_json: null, actor_id: null, item_key: null }).execute();
    const user = await ctx.db.selectFrom("users").select("username").where("id", "=", userId).executeTakeFirstOrThrow();
    await ctx.db.insertInto("reports").values({ reporter_id: admin.userId, target_type: "user", target_id: user.username, target_label: user.username, reason: "待复核", detail: null,
      status: "open", resolved_by: null, resolved_at: null, created_at: now }).execute();
    await ctx.db.insertInto("anomalies").values({ user_id: userId, kind: "test", severity: "low", status: "open", detail_json: null, resolved_by: null, resolved_at: null, created_at: now }).execute();
    await enable();
    expect((await item(now)).blockers).toEqual(["unsettled_request", "unsettled_redemption", "open_report", "open_anomaly"]);
    await runAccountErasure(ctx.db, { now });
    expect((await item(now + 1000 * DAY)).action).toBe("blocked");
  });
  it("executes through the leased scheduler without browser requests", async () => {
    await enable(); await runAccountErasure(ctx.db, { now: Date.now() - 31 * DAY });
    vi.useFakeTimers();
    try {
      initSchedulers(ctx.db, { info: () => undefined, error: () => undefined }, "erasure-scheduler");
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1000);
      expect((await item(Date.now())).action).toBe("anonymized");
    } finally { stopSchedulers(); vi.useRealTimers(); }
  });
  it("serializes new obligations against anonymization and preserves a full notice after re-enabling", async () => {
    const now = Date.now(); await enable(); await runAccountErasure(ctx.db, { now });
    await saveAccountErasureSettings(ctx.db, { ...await getAccountErasureSettings(ctx.db), enabled: false }, admin.userId);
    await runAccountErasure(ctx.db, { now: now + 1000 * DAY });
    expect((await item(now)).anonymized_at).toBeNull();
    await enable(); await runAccountErasure(ctx.db, { now: now + 1001 * DAY });
    expect((await item(now + 1001 * DAY)).erase_at).toBe(now + 1031 * DAY);
    await Promise.allSettled([
      runAccountErasure(ctx.db, { now: now + 1031 * DAY }),
      ctx.db.transaction().execute(async (trx) => {
        await lockMutableAccount(trx, userId);
        await trx.insertInto("appeals").values({ user_id: userId, kind: "ban", reason: "并发申诉", target_id: null, status: "open", resolved_by: null, resolved_at: null, resolution_note: null, created_at: now }).execute();
      }),
    ]);
    const erased = await ctx.db.selectFrom("anonymized_accounts").select("user_id").where("user_id", "=", userId).executeTakeFirst();
    const appeal = await ctx.db.selectFrom("appeals").select("id").where("user_id", "=", userId).where("status", "=", "open").executeTakeFirst();
    expect(Boolean(erased) && Boolean(appeal)).toBe(false);
  });
});
