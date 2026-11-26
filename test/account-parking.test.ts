import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, login, type TestContext, type LoggedIn } from "./helpers.js";
import { setAccountParking } from "../src/lib/account-lifecycle.js";

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;
beforeAll(async () => { ctx = await createTestContext({ rateLimit: false }); admin = await login(ctx.app); user = await login(ctx.app, "axue"); });
afterAll(async () => { await ctx.app.close(); await ctx.db.destroy(); });
const headers = (auth: LoggedIn) => ({ cookie: auth.cookieHeader, "x-csrf-token": auth.csrfToken });
const policy = (enabled: boolean) => ctx.app.inject({ method: "PUT", url: "/api/v1/staff/account-lifecycle", headers: headers(admin), payload: { parking_enabled: enabled } });
const park = (parked: boolean) => ctx.app.inject({ method: "PUT", url: "/api/v1/me/lifecycle/parking", headers: headers(user), payload: { parked } });

describe("self-service account parking", () => {
  it("defaults off and requires authentication, CSRF and staff settings permission", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/me/lifecycle" })).statusCode).toBe(401);
    const state = await ctx.app.inject({ method: "GET", url: "/api/v1/me/lifecycle", headers: headers(user) });
    expect(state.json()).toEqual({ parking_enabled: false, parked_at: null });
    expect(state.headers["cache-control"]).toBe("private, no-store");
    expect((await park(true)).json()).toMatchObject({ code: "parking_unavailable" });
    expect((await ctx.app.inject({ method: "PUT", url: "/api/v1/me/lifecycle/parking", headers: { cookie: user.cookieHeader }, payload: { parked: true } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "PUT", url: "/api/v1/staff/account-lifecycle", headers: headers(user), payload: { parking_enabled: true } })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/staff/account-lifecycle", headers: headers(user) })).statusCode).toBe(403);
  });
  it("stores concurrent parking once, preserves obligations and cannot target another account", async () => {
    expect((await policy(true)).statusCode).toBe(200);
    const before = await ctx.db.selectFrom("users").select(["id", "status", "warnings", "passkey", "bonus"]).where("username", "=", "axue").executeTakeFirstOrThrow();
    const results = await Promise.all([park(true), park(true), park(true)]);
    expect(results.map((result) => result.statusCode)).toEqual([200, 200, 200]);
    expect(new Set(results.map((result) => result.json().parked_at)).size).toBe(1);
    expect(await ctx.db.selectFrom("users").select(["id", "status", "warnings", "passkey", "bonus"]).where("id", "=", before.id).executeTakeFirstOrThrow()).toEqual(before);
    expect(await ctx.db.selectFrom("audit_logs").selectAll().where("action", "=", "account.park").execute()).toHaveLength(1);
    expect((await ctx.app.inject({ method: "PUT", url: "/api/v1/me/lifecycle/parking", headers: headers(user), payload: { parked: true, user_id: 1 } })).statusCode).toBe(400);
  });
  it("allows leaving parking after the module is disabled and keeps sessions valid", async () => {
    await policy(false);
    expect((await park(false)).json()).toEqual({ parking_enabled: false, parked_at: null });
    expect((await park(false)).statusCode).toBe(200);
    expect(await ctx.db.selectFrom("audit_logs").selectAll().where("action", "=", "account.unpark").execute()).toHaveLength(1);
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/me/lifecycle", headers: headers(user) })).statusCode).toBe(200);
  });
  it("rechecks current account status and never parks a banned account", async () => {
    await policy(true);
    const row = await ctx.db.selectFrom("users").select("id").where("username", "=", "axue").executeTakeFirstOrThrow();
    await ctx.db.updateTable("users").set({ status: "banned" }).where("id", "=", row.id).execute();
    await expect(setAccountParking(ctx.db, { databaseDriver: "sqlite" }, Number(row.id), true)).rejects.toMatchObject({ code: "parking_unavailable" });
    await ctx.db.updateTable("users").set({ status: "active" }).where("id", "=", row.id).execute();
  });
});
