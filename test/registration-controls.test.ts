import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@kyokkou/config";
import { API_PREFIX, updateStaffSettingsBody } from "@kyokkou/contracts";
import { assertEmailDomainAllowed, registrationIpHash } from "../src/lib/registration-controls.js";
import { createTestContext, setCookieValues, type TestContext } from "./helpers.js";

let ctx: TestContext;
let counter = 0;
beforeAll(async () => { ctx = await createTestContext({ rateLimit: false }); });
afterAll(async () => { await ctx.app.close(); await ctx.db.destroy(); });
async function settings(patch: object) {
  await ctx.db.updateTable("site_settings").set({ value_json: JSON.stringify({ ...DEFAULT_SETTINGS.registration, ...patch }) }).where("key", "=", "registration").execute();
}
async function signup(ip: string, extra: object = {}) {
  counter += 1;
  const sequence = counter;
  const csrf = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/auth/csrf`, remoteAddress: ip });
  const token = setCookieValues(csrf.headers).get("kp_csrf") ?? "";
  return ctx.app.inject({ method: "POST", url: `${API_PREFIX}/auth/signup`, remoteAddress: ip,
    headers: { cookie: `kp_csrf=${token}`, "x-csrf-token": token },
    payload: { username: `quota-${String(sequence)}`, email: `quota-${String(sequence)}@example.com`,
      password: "signup-quota-password", password_confirm: "signup-quota-password", rules_accepted: true, ...extra } });
}

describe("registration controls", () => {
  it("does not reset untouched policies when a partial settings body is parsed", () => {
    expect(updateStaffSettingsBody.parse({ registration: { verification: "email" } })).toEqual({ registration: { verification: "email" } });
  });
  it("rejects malformed domain configuration", () => {
    expect(updateStaffSettingsBody.safeParse({ registration: { email_deny_domains: ["a..example.com"] } }).success).toBe(false);
    expect(updateStaffSettingsBody.safeParse({ registration: { email_allow_domains: ["https://example.com"] } }).success).toBe(false);
  });
  it("normalizes mapped IPv4 and does not store raw registration IPs", () => {
    expect(registrationIpHash("::ffff:10.1.2.3", "secret")).toBe(registrationIpHash("10.1.2.3", "secret"));
    expect(registrationIpHash("10.1.2.3", "secret")).toMatch(/^[a-f0-9]{64}$/);
    expect(registrationIpHash("10.1.2.3", "secret")).not.toBe(registrationIpHash("10.1.2.3", "other"));
  });
  it("uses exact domain matching with deny precedence and explicit subdomains", () => {
    const rules = { ...DEFAULT_SETTINGS.registration, email_allow_domains: ["EXAMPLE.COM", "*.example.net"], email_deny_domains: ["blocked.example.net"] };
    expect(() => assertEmailDomainAllowed("u@example.com", rules)).not.toThrow();
    expect(() => assertEmailDomainAllowed("u@a.example.net", rules)).not.toThrow();
    for (const email of ["u@notexample.com", "u@example.net", "u@blocked.example.net"]) {
      expect(() => assertEmailDomainAllowed(email, rules)).toThrow();
    }
  });
  it("enforces the same IP cap under concurrent registrations", async () => {
    await settings({ max_accounts_per_ip: 1 });
    const responses = await Promise.all([signup("10.77.0.1"), signup("10.77.0.1")]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 403]);
    expect(responses.find((response) => response.statusCode === 403)?.json()).toMatchObject({ code: "registration_ip_limit" });
    expect((await signup("10.77.0.2")).statusCode).toBe(201);
  });
  it("does not consume an invitation when the site is full", async () => {
    const inviter = await ctx.db.selectFrom("users").select("id").where("username", "=", "lightbringer").executeTakeFirstOrThrow();
    const count = await ctx.db.selectFrom("users").select((eb) => eb.fn.countAll().as("count")).executeTakeFirstOrThrow();
    await settings({ open: false, max_users: Number(count.count) });
    await ctx.db.insertInto("invites").values({ code: "QUOTAINVITE", inviter_id: inviter.id, invited_user_id: null,
      status: "unused", note: null, expires_at: Date.now() + 3600000, created_at: Date.now(), used_at: null, email: null, username: null }).execute();
    const response = await signup("10.77.0.3", { invite_code: "QUOTAINVITE" });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "registration_capacity_reached" });
    expect((await ctx.db.selectFrom("invites").select("status").where("code", "=", "QUOTAINVITE").executeTakeFirstOrThrow()).status).toBe("unused");
  });
  it("rejects blocked domains before creating an account and persists pending expiration", async () => {
    await settings({ email_deny_domains: ["example.com"] });
    expect((await signup("10.77.0.4")).json()).toMatchObject({ code: "email_domain_not_allowed" });
    await settings({ verification: "admin", pending_ttl_hours: 24 });
    const response = await signup("10.77.0.4");
    expect(response.statusCode).toBe(201);
    const user = await ctx.db.selectFrom("users").select(["registration_expires_at", "registration_ip_hash"])
      .where("username", "=", `quota-${String(counter)}`).executeTakeFirstOrThrow();
    expect(Number(user.registration_expires_at)).toBeGreaterThan(Date.now() + 23 * 3600000);
    expect(user.registration_ip_hash).toMatch(/^[a-f0-9]{64}$/);
  });
});
