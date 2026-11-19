import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createMailer, setMailer } from "../src/lib/mailer.js";
import { parsePasswordResetLink } from "./password-reset-helpers.js";
import { createTestContext, login, setCookieValues, type LoggedIn, type TestContext } from "./helpers.js";

const enabled = process.env.KP_SMTP_DOCKER === "1";
const PRIMARY_API = process.env.KP_SMTP_PRIMARY_API ?? "http://127.0.0.1:31080";
const PRIMARY_HOST = process.env.KP_SMTP_PRIMARY_HOST ?? "127.0.0.1";
const PRIMARY_PORT = Number(process.env.KP_SMTP_PRIMARY_PORT ?? "31025");

type MailpitMessage = { ID: string; Subject: string; To: { Address: string }[] };
type MailpitList = { messages: MailpitMessage[] };

async function clearMailbox(): Promise<void> {
  const response = await fetch(`${PRIMARY_API}/api/v1/messages`, { method: "DELETE" });
  if (!response.ok) throw new Error(`mailbox clear failed: ${String(response.status)}`);
}

async function listMailbox(): Promise<MailpitMessage[]> {
  const response = await fetch(`${PRIMARY_API}/api/v1/messages`);
  if (!response.ok) throw new Error(`mailbox list failed: ${String(response.status)}`);
  return ((await response.json()) as MailpitList).messages;
}

async function messageText(id: string): Promise<string> {
  const response = await fetch(`${PRIMARY_API}/api/v1/message/${encodeURIComponent(id)}`);
  if (!response.ok) throw new Error(`message fetch failed: ${String(response.status)}`);
  return await response.text();
}

async function csrfPair(app: TestContext["app"]): Promise<{ cookie: string; token: string }> {
  const res = await app.inject({ method: "GET", url: `${API_PREFIX}/auth/csrf` });
  const token = setCookieValues(res.headers).get("kp_csrf") ?? "";
  return { cookie: `kp_csrf=${token}`, token };
}

describe.skipIf(!enabled)("password reset with docker smtp", () => {
  let ctx: TestContext;
  let admin: LoggedIn;

  beforeAll(async () => {
    ctx = await createTestContext({ rateLimit: { max: 1000, timeWindow: "1 minute" } });
    admin = await login(ctx.app, "lightbringer");

    setMailer(
      createMailer(
        {
          host: PRIMARY_HOST,
          port: PRIMARY_PORT,
          secure: false,
          user: null,
          pass: null,
          from: "noreply@example.com",
        },
        { warn: () => undefined },
      ),
    );
  });

  beforeEach(async () => {
    await clearMailbox();
    await ctx.db.deleteFrom("password_resets").execute();
  });

  afterAll(async () => {
    setMailer(null);
    await ctx.app.close();
    await ctx.db.destroy();
  });

  it("delivers a real reset mail and completes the flow", async () => {
    const settings = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/settings`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {
        password_reset: {
          enabled: true,
          token_ttl_minutes: 30,
          request_cooldown_minutes: 0,
          max_requests_per_ip_per_hour: 0,
        },
      },
    });
    expect(settings.statusCode).toBe(200);

    const { cookie, token } = await csrfPair(ctx.app);
    const requested = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/password/request`,
      headers: { cookie, "x-csrf-token": token },
      payload: { identifier: "axue@example.com" },
    });
    expect(requested.statusCode).toBe(200);

    const messages = await listMailbox();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.To[0]?.Address).toBe("axue@example.com");

    const body = await messageText(messages[0]?.ID ?? "");
    const message = JSON.parse(body) as { Text?: string };
    const resetToken = parsePasswordResetLink(message.Text ?? "");

    const pair = await csrfPair(ctx.app);
    const completed = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/auth/password/reset`,
      headers: { cookie: pair.cookie, "x-csrf-token": pair.token },
      payload: {
        token: resetToken,
        password: "smtp-new-password-123",
        password_confirm: "smtp-new-password-123",
      },
    });
    expect(completed.statusCode, completed.body).toBe(200);
  });
});
