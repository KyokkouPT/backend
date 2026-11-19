import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMailer, verifyMailer, type OutgoingMail } from "../src/lib/mailer.js";
import { createTestContext, type TestContext } from "./helpers.js";

/**
 * 真实 SMTP 集成测试（Docker）。
 *
 * 两个 Mailpit：
 * - smtp-primary：密码找回端到端测试专用，不启用认证。
 * - smtp-reject：启用认证，本文件用正确凭据验证成功、错误凭据验证失败。
 *
 * 通过 KP_SMTP_DOCKER=1 显式开启，避免普通 pnpm test 依赖 Docker。
 */
const enabled = process.env.KP_SMTP_DOCKER === "1";
const AUTH_API = process.env.KP_SMTP_REJECT_API ?? "http://127.0.0.1:31081";
const AUTH_HOST = process.env.KP_SMTP_REJECT_HOST ?? "127.0.0.1";
const AUTH_PORT = Number(process.env.KP_SMTP_REJECT_PORT ?? "31026");

type MailpitMessage = {
  ID: string;
  Subject: string;
  To: { Address: string }[];
};

type MailpitList = { messages: MailpitMessage[] };

async function clearMailbox(): Promise<void> {
  const response = await fetch(`${AUTH_API}/api/v1/messages`, { method: "DELETE" });
  if (!response.ok) throw new Error(`mailbox clear failed: ${String(response.status)}`);
}

async function listMailbox(): Promise<MailpitMessage[]> {
  const response = await fetch(`${AUTH_API}/api/v1/messages`);
  if (!response.ok) throw new Error(`mailbox list failed: ${String(response.status)}`);
  return ((await response.json()) as MailpitList).messages;
}

describe.skipIf(!enabled)("docker smtp", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext({ seed: false });
  });

  beforeEach(async () => {
    await clearMailbox();
  });

  afterAll(async () => {
    await ctx.app.close();
    await ctx.db.destroy();
  });

  it("delivers through an authenticated SMTP server", async () => {
    const mailer = createMailer(
      {
        host: AUTH_HOST,
        port: AUTH_PORT,
        secure: false,
        user: "editor",
        pass: "secret",
        from: "noreply@example.com",
      },
      { warn: () => undefined },
    );
    expect(await verifyMailer(mailer)).toBe(true);

    const mail: OutgoingMail = {
      to: "reset@example.com",
      subject: "重置密码",
      text: "请打开 /reset-password?token=test-token",
    };
    expect(await mailer.send(mail)).toBe(true);

    const messages = await listMailbox();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.Subject).toBe("重置密码");
    expect(messages[0]?.To[0]?.Address).toBe("reset@example.com");
  });

  it("returns false when the authenticated server refuses the credentials", async () => {
    const mailer = createMailer(
      {
        host: AUTH_HOST,
        port: AUTH_PORT,
        secure: false,
        user: "wrong-user",
        pass: "wrong-pass",
        from: "noreply@example.com",
      },
      { warn: () => undefined },
    );

    expect(
      await mailer.send({
        to: "reset@example.com",
        subject: "should fail",
        text: "body",
      }),
    ).toBe(false);

    expect(await listMailbox()).toHaveLength(0);
  });
});