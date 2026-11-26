import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestContext, login, type TestContext, type LoggedIn } from "./helpers.js";

let ctx: TestContext;
let admin: LoggedIn;
beforeAll(async () => { ctx = await createTestContext({ rateLimit: false }); admin = await login(ctx.app); });
afterAll(async () => { await ctx.app.close(); await ctx.db.destroy(); });

it("configures expiry in whole hours, preserves existing invitations, and rejects expired codes", async () => {
  const headers = { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken };
  const create = () => ctx.app.inject({ method: "POST", url: "/api/v1/me/invites", headers, payload: {} });
  const original = (await create()).json();
  expect(original.expires_at - original.created_at).toBe(720 * 3_600_000);
  for (const hours of [0, 1.5, 8761]) {
    expect((await ctx.app.inject({ method: "PUT", url: "/api/v1/staff/settings", headers,
      payload: { registration: { invite_ttl_hours: hours } } })).statusCode).toBe(400);
  }
  expect((await ctx.app.inject({ method: "PUT", url: "/api/v1/staff/settings", headers,
    payload: { registration: { invite_ttl_hours: 2 } } })).statusCode).toBe(200);
  const generated = await create();
  expect(generated.statusCode).toBe(201);
  const next = generated.json();
  expect(next.expires_at - next.created_at).toBe(2 * 3_600_000);
  const old = await ctx.db.selectFrom("invites").select("expires_at").where("code", "=", original.code).executeTakeFirstOrThrow();
  expect(Number(old.expires_at)).toBe(original.expires_at);
  await ctx.db.updateTable("invites").set({ expires_at: Date.now() - 1 }).where("code", "=", next.code).execute();
  expect((await ctx.app.inject({ method: "GET", url: `/api/v1/invites/${next.code}` })).json().valid).toBe(false);
  const bootstrap = (await ctx.app.inject({ method: "GET", url: "/api/v1/bootstrap", headers })).json();
  expect(bootstrap.site.registration.invite_ttl_hours).toBe(2);
});
