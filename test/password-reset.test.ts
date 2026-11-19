import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { setMailer, type Mailer, type OutgoingMail } from "../src/lib/mailer.js";
import { parsePasswordResetLink } from "./password-reset-helpers.js";
import {
  createTestContext,
  login,
  setCookieValues,
  TEST_PASSWORD,
  type LoggedIn,
  type TestContext,
} from "./helpers.js";

let ctx: TestContext;
let admin: LoggedIn;
let sent: OutgoingMail[] = [];
let requestIp = 1;

function nextIp(): string {
  requestIp += 1;
  return `10.20.0.${String((requestIp % 250) + 1)}`;
}

function fakeMailer(): Mailer {
  return {
    available: () => true,
    async send(mail) {
      sent.push(mail);
      return true;
    },
  };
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

async function requestReset(identifier: string, ip = nextIp()) {
  const { cookie, token } = await csrfPair(ip);
  return ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/auth/password/request`,
    remoteAddress: ip,
    headers: { cookie, "x-csrf-token": token },
    payload: { identifier },
  });
}

async function completeReset(
  token: string,
  password = "new-password-123",
  confirm = password,
  ip = nextIp(),
) {
  const { cookie, token: csrf } = await csrfPair(ip);
  return ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/auth/password/reset`,
    remoteAddress: ip,
    headers: { cookie, "x-csrf-token": csrf },
    payload: { token, password, password_confirm: confirm },
  });
}

async function setResetSettings(values: Record<string, unknown>) {
  const res = await ctx.app.inject({
    method: "PUT",
    url: `${API_PREFIX}/staff/settings`,
    headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
    payload: { password_reset: values },
  });
  expect(res.statusCode).toBe(200);
}

/** 清空该用户的找回请求，使“冷却”测试彼此独立。 */
async function clearResets() {
  await ctx.db.deleteFrom("password_resets").execute();
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
});

beforeEach(async () => {
  await clearResets();
  sent = [];
  setMailer(fakeMailer());
});

afterAll(async () => {
  setMailer(null);
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("password reset request", () => {
  it("requires CSRF and rejects malformed identifiers", async () => {
    const missingCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/password/request`,
      payload: { identifier: "axue@example.com" },
    });
    expect(missingCsrf.statusCode).toBe(403);

    const { cookie, token } = await csrfPair();
    const invalid = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/password/request`,
      headers: { cookie, "x-csrf-token": token },
      payload: { identifier: "" },
    });
    expect(invalid.statusCode).toBe(400);
    expect((invalid.json() as { code: string }).code).toBe("invalid_body");
  });

  it("returns the same response for unknown and known accounts", async () => {
    const unknown = await requestReset("nobody@example.com");
    const known = await requestReset("axue@example.com");

    expect(unknown.statusCode).toBe(200);
    expect(known.statusCode).toBe(200);
    expect(unknown.json()).toEqual(known.json());
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("axue@example.com");
  });

  it("enforces per-account cooldown without revealing it", async () => {
    await setResetSettings({ request_cooldown_minutes: 15 });

    const first = await requestReset("axue@example.com");
    const second = await requestReset("axue@example.com");

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(first.json()).toEqual(second.json());
    expect(sent).toHaveLength(1);
  });

  it("enforces the per-IP hourly limit across accounts", async () => {
    await setResetSettings({ request_cooldown_minutes: 0, max_requests_per_ip_per_hour: 1 });

    const sharedIp = "10.20.9.9";
    const first = await requestReset("axue@example.com", sharedIp);
    const second = await requestReset("lightbringer@example.com", sharedIp);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("does not send for suspended or banned accounts", async () => {
    const target = await ctx.db
      .selectFrom("users")
      .select("id")
      .where("username", "=", "axue")
      .executeTakeFirstOrThrow();
    await ctx.db.updateTable("users").set({ status: "banned" }).where("id", "=", target.id).execute();

    const banned = await requestReset("axue@example.com");
    expect(banned.statusCode).toBe(200);
    expect(sent).toHaveLength(0);

    await ctx.db.updateTable("users").set({ status: "active" }).where("id", "=", target.id).execute();
  });

  it("returns 503 instead of pretending mail was sent when SMTP is unavailable", async () => {
    setMailer(null);
    const res = await requestReset("axue@example.com");
    expect(res.statusCode).toBe(503);
    expect((res.json() as { code: string }).code).toBe("mail_unavailable");
  });

  it("can be disabled by staff settings", async () => {
    await setResetSettings({ enabled: false });
    const res = await requestReset("axue@example.com");
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("password_reset_disabled");
    await setResetSettings({ enabled: true });
  });
});

describe("password reset completion", () => {
  it("changes the password, revokes all sessions and consumes the token once", async () => {
    await setResetSettings({ request_cooldown_minutes: 0, max_requests_per_ip_per_hour: 0 });

    const existing = await login(ctx.app, "axue", TEST_PASSWORD);
    const requested = await requestReset("axue@example.com");
    expect(requested.statusCode).toBe(200);

    const mail = sent[0];
    expect(mail).toBeTruthy();
    const token = parsePasswordResetLink(mail?.text ?? "");
    expect(token.length).toBeGreaterThan(20);

    const mismatch = await completeReset(token, "new-password-123", "different-password-123");
    expect(mismatch.statusCode).toBe(400);
    expect((mismatch.json() as { code: string }).code).toBe("password_mismatch");

    const completed = await completeReset(token);
    expect(completed.statusCode).toBe(200);

    const oldSession = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/auth/me`,
      headers: { cookie: existing.cookieHeader },
    });
    expect(oldSession.statusCode).toBe(401);

    const reused = await completeReset(token, "another-password-123");
    expect(reused.statusCode).toBe(400);
    expect((reused.json() as { code: string }).code).toBe("invalid_reset_token");

    const rows = await ctx.db
      .selectFrom("password_resets")
      .select(["token_hash", "used_at"])
      .execute();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.used_at !== null)).toBe(true);


  });

  it("rejects expired tokens", async () => {
    await setResetSettings({ request_cooldown_minutes: 0, max_requests_per_ip_per_hour: 0 });

    const requested = await requestReset("axue@example.com");
    expect(requested.statusCode).toBe(200);
    const token = parsePasswordResetLink(sent[0]?.text ?? "");

    await ctx.db.updateTable("password_resets").set({ expires_at: Date.now() - 1 }).execute();

    const expired = await completeReset(token);
    expect(expired.statusCode).toBe(400);
    expect((expired.json() as { code: string }).code).toBe("invalid_reset_token");
  });

  it("invalidates the previous token when a new one is requested", async () => {
    await setResetSettings({ request_cooldown_minutes: 0, max_requests_per_ip_per_hour: 0 });

    const first = await requestReset("axue@example.com");
    expect(first.statusCode).toBe(200);
    const firstToken = parsePasswordResetLink(sent[0]?.text ?? "");

    await ctx.db.updateTable("password_resets").set({ created_at: 0 }).execute();
    const second = await requestReset("axue@example.com");
    expect(second.statusCode).toBe(200);
    const secondToken = parsePasswordResetLink(sent[1]?.text ?? "");
    expect(secondToken).not.toBe(firstToken);

    const stale = await completeReset(firstToken);
    expect(stale.statusCode).toBe(400);

    const fresh = await completeReset(secondToken, "fresh-password-123");
    expect(fresh.statusCode).toBe(200);
  });
});