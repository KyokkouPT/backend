import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { DEFAULT_LOGIN_SECURITY } from "@kyokkou/config";
import { loginIdentifierHash, normalizeLoginIp, pruneLoginEvents } from "../src/lib/login-security.js";
import { generateTotpSecret, totpCode } from "../src/lib/totp.js";
import { captchaPair, createTestContext, login, setCookieValues, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

let ctx: TestContext;
let admin: LoggedIn;
beforeAll(async () => { ctx = await createTestContext({ rateLimit: false }); admin = await login(ctx.app); });
afterEach(async () => {
  await ctx.db.deleteFrom("login_events").execute();
  await ctx.db.deleteFrom("login_attempt_locks").execute();
  await ctx.db.updateTable("site_settings").set({ value_json: JSON.stringify(DEFAULT_LOGIN_SECURITY) }).where("key", "=", "login_security").execute();
});
afterAll(async () => { await ctx.app.close(); await ctx.db.destroy(); });
const headers = () => ({ cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken });
async function configure(patch: Partial<typeof DEFAULT_LOGIN_SECURITY> = {}) {
  const response = await ctx.app.inject({ method: "PUT", url: `${API_PREFIX}/staff/login-security`, headers: headers(), payload: { ...DEFAULT_LOGIN_SECURITY, enabled: true, ...patch } });
  expect(response.statusCode).toBe(200);
}
async function attempt(username: string, password = "incorrect-password", ip = "10.81.0.1", extra: object = {}) {
  const csrf = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/auth/csrf` });
  const token = setCookieValues(csrf.headers).get("kp_csrf") ?? "";
  const captcha = await captchaPair(ctx.app);
  return ctx.app.inject({ method: "POST", url: `${API_PREFIX}/auth/login`, remoteAddress: ip,
    headers: { cookie: `kp_csrf=${token}; ${captcha.cookie}`, "x-csrf-token": token, "user-agent": "Kyokkou test client" },
    payload: { username, password, captcha_code: captcha.code, ...extra } });
}

describe("persistent login security", () => {
  it("defaults off, normalizes IPs, and hashes both account aliases to one key", async () => {
    expect(normalizeLoginIp("::ffff:10.1.2.3")).toBe("10.1.2.3");
    expect(normalizeLoginIp("2001:0db8:0:0::1")).toBe("2001:db8::1");
    expect(loginIdentifierHash("secret", "axue", 3)).toBe(loginIdentifierHash("secret", "axue@example.com", 3));
    expect((await attempt("axue")).statusCode).toBe(401);
    expect((await attempt("axue", TEST_PASSWORD)).statusCode).toBe(200);
    expect(await ctx.db.selectFrom("login_events").selectAll().execute()).toEqual([]);
  });
  it("requires CSRF and settings permission, and rejects invalid limits", async () => {
    expect((await ctx.app.inject({ method: "PUT", url: `${API_PREFIX}/staff/login-security`, headers: { cookie: admin.cookieHeader }, payload: DEFAULT_LOGIN_SECURITY })).statusCode).toBe(403);
    const user = await login(ctx.app, "axue");
    expect((await ctx.app.inject({ method: "PUT", url: `${API_PREFIX}/staff/login-security`, headers: { cookie: user.cookieHeader, "x-csrf-token": user.csrfToken }, payload: DEFAULT_LOGIN_SECURITY })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "PUT", url: `${API_PREFIX}/staff/login-security`, headers: headers(), payload: { ...DEFAULT_LOGIN_SECURITY, max_failures_per_ip: 0 } })).statusCode).toBe(400);
  });
  it("counts username and email failures together across IPs and expires the rolling window", async () => {
    await configure({ max_failures_per_account: 2 });
    expect((await attempt("axue", "bad-password", "10.81.0.2")).statusCode).toBe(401);
    expect((await attempt("axue@example.com", "bad-password", "10.81.0.3")).statusCode).toBe(401);
    const blocked = await attempt("axue", TEST_PASSWORD, "10.81.0.4");
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ code: "login_rate_limited" });
    expect(setCookieValues(blocked.headers).get("kp_session")).toBeUndefined();
    await ctx.db.updateTable("login_events").set({ created_at: Date.now() - 16 * 60_000 }).execute();
    expect((await attempt("axue", TEST_PASSWORD, "10.81.0.4")).statusCode).toBe(200);
  });
  it("serializes simultaneous failures from one IP and does not extend lockouts with blocked attempts", async () => {
    await configure({ max_failures_per_ip: 3 });
    const results = await Promise.all(Array.from({ length: 8 }, (_, index) => attempt(`unknown-${String(index)}`)));
    expect(results.filter((response) => response.statusCode === 401)).toHaveLength(3);
    expect(results.filter((response) => response.statusCode === 429)).toHaveLength(5);
    expect(await ctx.db.selectFrom("login_events").selectAll().where("outcome", "=", "invalid_credentials").execute()).toHaveLength(3);
  });
  it("gives unknown identifiers the same threshold response", async () => {
    await configure({ max_failures_per_account: 1 });
    expect((await attempt("not-a-real-user", "anything", "10.81.0.5")).statusCode).toBe(401);
    expect((await attempt("not-a-real-user", "anything", "10.81.0.6")).json()).toMatchObject({ code: "login_rate_limited" });
  });
  it("counts wrong second factors but not the initial missing-code prompt", async () => {
    await configure({ max_failures_per_account: 1 });
    const secret = generateTotpSecret();
    await ctx.db.updateTable("users").set({ twofa_enabled: 1, twofa_secret: secret }).where("username", "=", "axue").execute();
    try {
      expect((await attempt("axue", TEST_PASSWORD)).json()).toMatchObject({ code: "twofa_required" });
      expect((await attempt("axue", TEST_PASSWORD, "10.81.0.1", { totp_code: "not-a-code" })).json()).toMatchObject({ code: "twofa_required" });
      expect((await attempt("axue", TEST_PASSWORD, "10.81.0.1", { totp_code: totpCode(secret) })).statusCode).toBe(429);
    } finally { await ctx.db.updateTable("users").set({ twofa_enabled: 0, twofa_secret: null }).where("username", "=", "axue").execute(); }
  });
  it("supports private paginated history and shared-IP reporting without exposing identifier hashes", async () => {
    await configure();
    await attempt("axue", TEST_PASSWORD);
    await attempt("root", TEST_PASSWORD);
    await attempt("unknown-history-user");
    const result = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/staff/login-events?limit=1`, headers: headers() });
    expect(result.statusCode).toBe(200);
    expect(result.json().items).toHaveLength(1);
    expect(result.json().next_cursor).toBeTruthy();
    expect(result.body).not.toContain("identifier_hash");
    expect(result.body).not.toContain(TEST_PASSWORD);
    expect(result.headers["cache-control"]).toContain("no-store");
    const shared = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/staff/shared-ips`, headers: headers() });
    expect(shared.json().items).toMatchObject([{ ip: "10.81.0.1", users: 2 }]);
    const next = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/staff/login-events?limit=1&before=${String(result.json().next_cursor)}`, headers: headers() });
    expect(next.json().items[0].id).toBeLessThan(result.json().items[0].id);
    await ctx.db.insertInto("user_permission_overrides").values({ user_id: admin.userId, permission: "staff.ip_view", effect: "deny", expires_at: null, actor_id: admin.userId, created_at: Date.now() }).execute();
    try { expect((await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/staff/login-events`, headers: headers() })).statusCode).toBe(403); }
    finally { await ctx.db.deleteFrom("user_permission_overrides").where("user_id", "=", admin.userId).where("permission", "=", "staff.ip_view").execute(); }
  });
  it("prunes expired history and lock keys without deleting recent records", async () => {
    await configure();
    await attempt("axue", TEST_PASSWORD);
    await pruneLoginEvents(ctx.db, 30, Date.now() + 31 * 86_400_000);
    expect(await ctx.db.selectFrom("login_events").selectAll().execute()).toEqual([]);
    expect(await ctx.db.selectFrom("login_attempt_locks").selectAll().execute()).toEqual([]);
  });
});
