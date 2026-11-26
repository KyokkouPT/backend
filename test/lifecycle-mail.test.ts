import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestContext, login, type TestContext, type LoggedIn } from "./helpers.js";
import { getInactivityPolicy, saveInactivityPolicy, runAccountInactivity } from "../src/lib/account-inactivity.js";
import { deliverLifecycleMail, lifecycleMailStatus, saveLifecycleMailSettings } from "../src/lib/lifecycle-mail.js";
import { setMailer, createMailer, type OutgoingMail } from "../src/lib/mailer.js";
import { migration038 } from "../src/db/migrations/038_lifecycle_mail.js";

const DAY = 86_400_000;
let ctx: TestContext, admin: LoggedIn, user: LoggedIn;
let sent: OutgoingMail[];
beforeAll(async () => { ctx = await createTestContext({ rateLimit: false }); admin = await login(ctx.app); user = await login(ctx.app, "axue"); });
afterAll(async () => { setMailer(null); await ctx.app.close(); await ctx.db.destroy(); });
beforeEach(async () => {
  sent = [];
  setMailer({ available: () => true, send: async (mail) => { sent.push(mail); return true; } });
  await ctx.db.deleteFrom("lifecycle_mail").execute();
  await ctx.db.deleteFrom("inactivity_notices").execute();
  await ctx.db.updateTable("users").set({ status: "active", role: "user", email_verified_at: Date.now(), created_at: Date.now() - 600 * DAY,
    last_seen_at: Date.now() - 500 * DAY }).where("id", "=", user.userId).execute();
  await ctx.db.updateTable("inactivity_policy").set({ cursor: 0 }).where("id", "=", 1).execute();
  await saveInactivityPolicy(ctx.db, { ...await getInactivityPolicy(ctx.db), enabled: true }, admin.userId);
  await saveLifecycleMailSettings(ctx.db, { enabled: true, revision: (await lifecycleMailStatus(ctx.db)).revision }, admin.userId, "127.0.0.1");
});

describe("durable lifecycle emails", () => {
  it("reenters migration, protects settings, and defaults off on new installations", async () => {
    await migration038.up({ db: ctx.db, dialect: "sqlite" });
    await migration038.up({ db: ctx.db, dialect: "sqlite" });
    const settings = await lifecycleMailStatus(ctx.db);
    const request = { method: "PUT" as const, url: "/api/v1/staff/account-lifecycle/email", payload: { enabled: false, revision: settings.revision } };
    expect((await ctx.app.inject({ ...request, headers: { cookie: admin.cookieHeader } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ ...request, headers: { cookie: user.cookieHeader, "x-csrf-token": user.csrfToken } })).statusCode).toBe(403);
    const response = await ctx.app.inject({ ...request, headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    const isolated = await createTestContext({ seed: false });
    try { expect((await lifecycleMailStatus(isolated.db)).enabled).toBe(false); }
    finally { await isolated.app.close(); await isolated.db.destroy(); }
  });
  it("commits one outbox entry, atomically claims concurrent delivery, and retries failures", async () => {
    const now = Date.now();
    await Promise.all([runAccountInactivity(ctx.db, { now }), runAccountInactivity(ctx.db, { now })]);
    setMailer({ send: async () => { throw new Error("sensitive SMTP error"); } });
    expect((await deliverLifecycleMail(ctx.db, { now })).failed).toBeGreaterThan(0);
    const failed = await ctx.db.selectFrom("lifecycle_mail").selectAll().where("user_id", "=", user.userId).executeTakeFirstOrThrow();
    expect(failed.last_error).toBe("smtp_delivery_failed");
    setMailer({ send: async (mail) => { sent.push(mail); return true; } });
    expect((await deliverLifecycleMail(ctx.db, { now: now + 299_999 })).sent).toBe(0);
    await Promise.all([deliverLifecycleMail(ctx.db, { now: now + 300_000 }), deliverLifecycleMail(ctx.db, { now: now + 300_000 })]);
    const email = (await ctx.db.selectFrom("users").select("email").where("id", "=", user.userId).executeTakeFirstOrThrow()).email;
    expect(sent.filter((mail) => mail.to === email)).toHaveLength(1);
    expect(sent[0]?.messageId).toMatch(/@kyokkou.invalid>$/);
  });
  it("cancels obsolete notices and retains pending mail when SMTP is unavailable", async () => {
    const now = Date.now(); await runAccountInactivity(ctx.db, { now });
    setMailer(null); expect((await deliverLifecycleMail(ctx.db, { now })).sent).toBe(0);
    expect((await lifecycleMailStatus(ctx.db)).pending).toBeGreaterThan(0);
    await ctx.db.updateTable("users").set({ last_seen_at: now + 1000 }).where("id", "=", user.userId).execute();
    setMailer({ send: async (mail) => { sent.push(mail); return true; } });
    await deliverLifecycleMail(ctx.db, { now: now + 1000 });
    expect((await ctx.db.selectFrom("lifecycle_mail").select("status").where("user_id", "=", user.userId).executeTakeFirstOrThrow()).status).toBe("cancelled");
  });
  it.skipIf(process.env.KP_SMTP_DOCKER !== "1")("delivers a real lifecycle message to Docker SMTP", async () => {
    const address = `lifecycle-${Date.now()}@example.invalid`;
    await ctx.db.updateTable("users").set({ email: address }).where("id", "=", user.userId).execute();
    const now = Date.now(); await runAccountInactivity(ctx.db, { now });
    setMailer(createMailer({ host: process.env.KP_SMTP_PRIMARY_HOST!, port: Number(process.env.KP_SMTP_PRIMARY_PORT),
      secure: false, user: null, pass: null, from: "noreply@example.invalid" }, { warn: () => undefined }));
    expect((await deliverLifecycleMail(ctx.db, { now })).sent).toBeGreaterThan(0);
    const mailbox = await fetch(`${process.env.KP_SMTP_PRIMARY_API}/api/v1/messages`);
    const messages = await mailbox.json() as { messages: { To: { Address: string }[]; Subject: string }[] };
    expect(messages.messages.some((mail) => mail.To.some((to) => to.Address === address) && mail.Subject === "账号不活跃提醒")).toBe(true);
  });
});
