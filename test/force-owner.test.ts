import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forceOwner } from "../src/db/force-owner.js";
import { verifyPassword } from "../src/auth/password.js";
import { createTestContext, login, type TestContext } from "./helpers.js";

let ctx: TestContext;
beforeAll(async () => { ctx = await createTestContext(); });
afterAll(async () => { await ctx.app.close(); await ctx.db.destroy(); });

describe("isolated owner recovery", () => {
  it("changes only the target account and revokes its sessions", async () => {
    await login(ctx.app, "axue");
    const settings = await ctx.db.selectFrom("site_settings").selectAll().execute();
    const sections = await ctx.db.selectFrom("sections").selectAll().execute();
    const other = await ctx.db.selectFrom("users").selectAll().where("username", "=", "lightbringer").executeTakeFirstOrThrow();
    await forceOwner(ctx.db, { username: "axue", password: "recovered-password", nodeEnv: "development" });
    const user = await ctx.db.selectFrom("users").selectAll().where("username", "=", "axue").executeTakeFirstOrThrow();
    expect(user.role).toBe("admin");
    expect(user.class_key).toBe("owner");
    expect(await verifyPassword(user.password_hash, "recovered-password")).toBe(true);
    expect(await ctx.db.selectFrom("sessions").selectAll().where("user_id", "=", user.id).execute()).toEqual([]);
    expect(await ctx.db.selectFrom("site_settings").selectAll().execute()).toEqual(settings);
    expect(await ctx.db.selectFrom("sections").selectAll().execute()).toEqual(sections);
    expect(await ctx.db.selectFrom("users").selectAll().where("id", "=", other.id).executeTakeFirstOrThrow()).toEqual(other);
  });
  it("creates one owner with preferences and no demo changes", async () => {
    const before = await ctx.db.selectFrom("users").select("id").execute();
    const result = await forceOwner(ctx.db, { username: "recovery-owner", password: "recovered-password", nodeEnv: "test" });
    expect(result.created).toBe(true);
    expect(await ctx.db.selectFrom("users").select("id").execute()).toHaveLength(before.length + 1);
    expect(await ctx.db.selectFrom("user_preferences").selectAll().where("user_id", "=", result.userId).executeTakeFirst()).toBeTruthy();
  });
  it("rejects production before writing", async () => {
    await expect(forceOwner(ctx.db, { username: "blocked-owner", password: "some-password", nodeEnv: "production" })).rejects.toThrow();
    expect(await ctx.db.selectFrom("users").select("id").where("username", "=", "blocked-owner").executeTakeFirst()).toBeUndefined();
  });
  it("fails closed when the owner class is missing", async () => {
    await ctx.db.updateTable("classes").set({ slug: "missing-owner" }).where("slug", "=", "owner").execute();
    try {
      await expect(forceOwner(ctx.db, { username: "no-fallback", password: "some-password", nodeEnv: "test" })).rejects.toThrow(/owner/);
    } finally {
      await ctx.db.updateTable("classes").set({ slug: "owner" }).where("slug", "=", "missing-owner").execute();
    }
  });
});
