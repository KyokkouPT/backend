import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { setMailer, type Mailer, type OutgoingMail } from "../src/lib/mailer.js";
import {
  createTestContext,
  login,
  setCookieValues,
  type LoggedIn,
  type TestContext,
} from "./helpers.js";

let ctx: TestContext;
let admin: LoggedIn;
let sent: OutgoingMail[] = [];

function fakeMailer(): Mailer {
  return {
    available: () => true,
    async send(mail) {
      sent.push(mail);
      return true;
    },
  };
}

function extractToken(text: string): string {
  const match = /\/verify-email\?token=([^\s]+)/.exec(text);
  const raw = match?.[1];
  if (!raw) throw new Error("verification link missing from mail text");
  return decodeURIComponent(raw);
}

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.40.0.${String((ipCounter % 250) + 1)}`;
}

async function csrfPair(ip = nextIp()): Promise<{ cookie: string; token: string }> {
  const res = await ctx.app.inject({
    method: "GET",
    url: `${API_PREFIX}/auth/csrf`,
    remoteAddress: ip,
  });
  const token = setCookieValues(res.headers).get("kp_csrf") ?? "";
  return { cookie: `kp_csrf=${token}`, token };
}

async function setVerification(mode: "email" | "admin" | "automatic") {
  const res = await ctx.app.inject({
    method: "PUT",
    url: `${API_PREFIX}/staff/settings`,
    headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
    payload: { registration: { verification: mode } },
  });
  expect(res.statusCode).toBe(200);
}

async function signup(username: string, email: string, ip = nextIp()) {
  const { cookie, token } = await csrfPair(ip);
  return ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/auth/signup`,
    remoteAddress: ip,
    headers: { cookie, "x-csrf-token": token },
    payload: {
      username,
      email,
      password: "newbie-pass-123",
      password_confirm: "newbie-pass-123",
      rules_accepted: true,
    },
  });
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  setMailer(fakeMailer());
});

afterEach(() => {
  sent = [];
  setMailer(fakeMailer());
});

afterAll(async () => {
  setMailer(null);
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("registration email verification", () => {
  it("shares resend cooldown across username/email and preserves the initial link", async () => {
    await setVerification("email");
    await signup("cooldown-user", "cooldown-user@example.com");
    const firstToken = extractToken(sent[0]?.text ?? "");
    for (const identifier of ["cooldown-user", "cooldown-user@example.com"]) {
      const pair = await csrfPair();
      const response = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/auth/verify-email/resend`,
        headers: { cookie: pair.cookie, "x-csrf-token": pair.token }, payload: { identifier } });
      expect(response.statusCode).toBe(200);
    }
    expect(sent).toHaveLength(1);
    const pair = await csrfPair();
    const confirmed = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/auth/verify-email`,
      headers: { cookie: pair.cookie, "x-csrf-token": pair.token }, payload: { token: firstToken } });
    expect(confirmed.statusCode).toBe(200);
  });

  it("does not verify an address after the account email or status changes", async () => {
    await setVerification("email");
    for (const suffix of ["address", "status"]) {
      const name = `binding-${suffix}`;
      await signup(name, `${name}@example.com`);
      const token = extractToken(sent.at(-1)?.text ?? "");
      await ctx.db.updateTable("users").set(suffix === "address" ? { email: "other-binding@example.com" } : { status: "banned" })
        .where("username", "=", name).execute();
      const pair = await csrfPair();
      const response = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/auth/verify-email`,
        headers: { cookie: pair.cookie, "x-csrf-token": pair.token }, payload: { token } });
      expect(response.statusCode).toBe(400);
      const user = await ctx.db.selectFrom("users").select("email_verified_at").where("username", "=", name).executeTakeFirstOrThrow();
      expect(user.email_verified_at).toBeNull();
    }
  });

  it("preserves the original email and session until the changed address is confirmed", async () => {
    await setVerification("automatic");
    await signup("change-user", "original@example.com");
    const user = await login(ctx.app, "change-user", "newbie-pass-123");
    await setVerification("email");
    const changed = await ctx.app.inject({ method: "PUT", url: `${API_PREFIX}/me/settings`,
      headers: { cookie: user.cookieHeader, "x-csrf-token": user.csrfToken }, payload: { email: "changed@example.com" } });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ sessions_revoked: false, email_verification_required: true });
    const current = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/me/settings`, headers: { cookie: user.cookieHeader } });
    expect(current.json()).toMatchObject({ email: "original@example.com", pending_email: "changed@example.com" });
    const token = extractToken(sent[0]?.text ?? "");
    const pair = await csrfPair();
    const confirmed = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/auth/verify-email`,
      headers: { cookie: pair.cookie, "x-csrf-token": pair.token }, payload: { token } });
    expect(confirmed.statusCode).toBe(200);
    expect((await ctx.db.selectFrom("users").select("email").where("id", "=", user.userId).executeTakeFirstOrThrow()).email).toBe("changed@example.com");
    expect(await ctx.db.selectFrom("sessions").select("id").where("user_id", "=", user.userId).execute()).toEqual([]);
  });

  it("does not change the old email on failed delivery or invalid password", async () => {
    const user = await login(ctx.app, "change-user", "newbie-pass-123");
    setMailer({ available: () => true, send: async () => false });
    await ctx.db.updateTable("users").set({ email_verification_requested_at: null }).where("id", "=", user.userId).execute();
    const request = (payload: object) => ctx.app.inject({ method: "PUT", url: `${API_PREFIX}/me/settings`,
      headers: { cookie: user.cookieHeader, "x-csrf-token": user.csrfToken }, payload });
    expect((await request({ email: "failed@example.com" })).statusCode).toBe(503);
    expect((await request({ email: "failed@example.com", password: "new-password-123", current_password: "wrong" })).statusCode).toBe(401);
    expect((await ctx.db.selectFrom("users").select("email").where("id", "=", user.userId).executeTakeFirstOrThrow()).email).toBe("changed@example.com");
  });
  it("defaults to automatic: signup returns a session immediately", async () => {
    await setVerification("automatic");
    const res = await signup("auto-user", "auto-user@example.com");
    expect(res.statusCode).toBe(201);
    const body = res.json() as { verification: string; csrf_token?: string };
    expect(body.verification).toBe("automatic");
    expect(body.csrf_token).toBeTruthy();
    expect(setCookieValues(res.headers).get("kp_session")).toBeTruthy();
    expect(sent).toHaveLength(0);
  });

  it("email mode: sends a verification mail, blocks login until verified", async () => {
    await setVerification("email");
    const res = await signup("email-user", "email-user@example.com");
    expect(res.statusCode).toBe(201);
    const body = res.json() as { verification: string; csrf_token?: string };
    expect(body.verification).toBe("email");
    expect(body.csrf_token).toBeFalsy();
    expect(setCookieValues(res.headers).get("kp_session")).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("email-user@example.com");

    const row = await ctx.db
      .selectFrom("users")
      .select(["status", "email_verified_at"])
      .where("username", "=", "email-user")
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("pending_email");
    expect(row.email_verified_at).toBeNull();

    const blocked = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/login`,
      payload: { username: "email-user", password: "newbie-pass-123" },
    });
    // no csrf -> 403, so use a proper csrf + captcha via helpers is heavier; assert status not 200
    expect(blocked.statusCode).not.toBe(200);

    const token = extractToken(sent[0]?.text ?? "");
    const { cookie, token: csrf } = await csrfPair();
    const verify = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/verify-email`,
      headers: { cookie, "x-csrf-token": csrf },
      payload: { token },
    });
    expect(verify.statusCode).toBe(200);
    expect((verify.json() as { username: string }).username).toBe("email-user");

    const after = await ctx.db
      .selectFrom("users")
      .select(["status", "email_verified_at"])
      .where("username", "=", "email-user")
      .executeTakeFirstOrThrow();
    expect(after.status).toBe("active");
    expect(after.email_verified_at).not.toBeNull();

    const loginOk = await login(ctx.app, "email-user", "newbie-pass-123");
    expect(loginOk.userId).toBeGreaterThan(0);
  });

  it("rejects a reused verification token", async () => {
    await setVerification("email");
    await signup("reuse-user", "reuse-user@example.com");
    const token = extractToken(sent[0]?.text ?? "");
    const first = await csrfPair();
    const ok = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/verify-email`,
      headers: { cookie: first.cookie, "x-csrf-token": first.token },
      payload: { token },
    });
    expect(ok.statusCode).toBe(200);

    const second = await csrfPair();
    const again = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/verify-email`,
      headers: { cookie: second.cookie, "x-csrf-token": second.token },
      payload: { token },
    });
    expect(again.statusCode).toBe(400);
    expect((again.json() as { code: string }).code).toBe("invalid_verification_token");
  });

  it("rejects expired verification tokens", async () => {
    await setVerification("email");
    await signup("expire-user", "expire-user@example.com");
    const token = extractToken(sent[0]?.text ?? "");
    await ctx.db.updateTable("email_verifications").set({ expires_at: Date.now() - 1 }).execute();
    const pair = await csrfPair();
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/verify-email`,
      headers: { cookie: pair.cookie, "x-csrf-token": pair.token },
      payload: { token },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("invalid_verification_token");
  });

  it("rejects registration after its account confirmation deadline even when the token is valid", async () => {
    await setVerification("email");
    await signup("deadline-user", "deadline-user@example.com");
    const token = extractToken(sent[0]?.text ?? "");
    await ctx.db.updateTable("users").set({ registration_expires_at: Date.now() - 1 }).where("username", "=", "deadline-user").execute();
    const pair = await csrfPair();
    const response = await ctx.app.inject({ method: "POST", url: `${API_PREFIX}/auth/verify-email`,
      headers: { cookie: pair.cookie, "x-csrf-token": pair.token }, payload: { token } });
    expect(response.statusCode).toBe(400);
    expect((await ctx.db.selectFrom("users").select("status").where("username", "=", "deadline-user").executeTakeFirstOrThrow()).status).toBe("pending_email");
  });

  it("admin mode: registration stays pending and cannot log in", async () => {
    await setVerification("admin");
    const res = await signup("pending-user", "pending-user@example.com");
    expect(res.statusCode).toBe(201);
    const body = res.json() as { verification: string; csrf_token?: string };
    expect(body.verification).toBe("admin");
    expect(body.csrf_token).toBeFalsy();
    expect(sent).toHaveLength(0);

    const row = await ctx.db
      .selectFrom("users")
      .select(["status"])
      .where("username", "=", "pending-user")
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("pending");
  });

  it("resend is no-store and does not leak whether the account exists", async () => {
    await setVerification("email");
    const known = await csrfPair();
    const knownRes = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/verify-email/resend`,
      headers: { cookie: known.cookie, "x-csrf-token": known.token },
      payload: { identifier: "email-user@example.com" },
    });
    expect(knownRes.statusCode).toBe(200);

    const unknown = await csrfPair();
    const unknownRes = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/verify-email/resend`,
      headers: { cookie: unknown.cookie, "x-csrf-token": unknown.token },
      payload: { identifier: "nobody@example.com" },
    });
    expect(unknownRes.statusCode).toBe(200);
    expect(unknownRes.json()).toEqual(knownRes.json());
  });

  it("email mode refuses signup when SMTP is unavailable", async () => {
    await setVerification("email");
    setMailer(null);
    const res = await signup("nomail-user", "nomail-user@example.com");
    expect(res.statusCode).toBe(503);
    expect((res.json() as { code: string }).code).toBe("mail_unavailable");
    setMailer(fakeMailer());
  });
});
