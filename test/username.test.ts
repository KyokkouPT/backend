import { describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";
import {
  migrationUsername,
  normalizeUsername,
  validateUsername,
} from "../src/lib/username.js";
import { applyUsernameChange, UsernameChangeError } from "../src/lib/username-change.js";
import { createDb } from "../src/db/db.js";
import { runMigrations } from "../src/db/migrate.js";
import { migration014 } from "../src/db/migrations/014_username_rules.js";
import { migrations } from "../src/db/migrations/index.js";

/** 独立建库，避免和 helpers 的共享上下文互相干扰。 */
function createTestDb() {
  return createDb({ driver: "sqlite", url: ":memory:" });
}

describe("username rules", () => {
  it("normalizes and validates ASCII usernames", () => {
    expect(normalizeUsername("  Alice ")).toBe("alice");
    expect(validateUsername("Alice")).toEqual({ ok: true, username: "alice" });
    expect(validateUsername("ab").ok).toBe(false);
    expect(validateUsername("a".repeat(33)).ok).toBe(false);
    expect(validateUsername("阿雪").ok).toBe(false);
    expect(validateUsername("bad name").ok).toBe(false);
    expect(validateUsername("bad.name").ok).toBe(false);
    expect(validateUsername("___").ok).toBe(false);
  });

  it("only allows admin when explicitly permitted", () => {
    expect(validateUsername("admin").ok).toBe(false);
    expect(validateUsername("admin", { allowAdmin: true })).toEqual({
      ok: true,
      username: "admin",
    });
    expect(validateUsername("root").ok).toBe(false);
    expect(validateUsername("root", { allowAdmin: true }).ok).toBe(false);
  });

  it("generates deterministic migration names with suffixes", () => {
    const taken = new Set<string>();
    expect(migrationUsername("阿雪", 3, taken)).toBe("user3");
    taken.add("user3");
    expect(migrationUsername("阿雪", 4, taken)).toBe("user4");
    taken.clear();
    taken.add("alice");
    expect(migrationUsername("Alice", 1, taken)).toBe("alice_2");
  });
});

describe("username change service", () => {
  let ctx: TestContext;

  it("renames, enforces cooldown and refunds a revert", async () => {
    ctx = await createTestContext();
    try {
      const user = await ctx.db
        .selectFrom("users")
        .select(["id", "bonus"])
        .where("username", "=", "axue")
        .executeTakeFirstOrThrow();
      const userId = Number(user.id);
      await ctx.db
        .updateTable("users")
        .set({ username: "axue", username_changed_at: null, bonus: 100 })
        .where("id", "=", userId)
        .execute();

      const first = await applyUsernameChange(ctx.db, {
        userId,
        newUsername: "axue_new",
        price: 50,
      });
      expect(first.username).toBe("axue_new");
      const reservation = await ctx.db
        .selectFrom("username_reservations")
        .select(["username", "released_at"])
        .where("user_id", "=", userId)
        .executeTakeFirstOrThrow();
      expect(reservation.username).toBe("axue");
      expect(reservation.released_at).toBeNull();

      await expect(
        applyUsernameChange(ctx.db, { userId, newUsername: "axue_other", price: 50 }),
      ).rejects.toBeInstanceOf(UsernameChangeError);

      const revert = await applyUsernameChange(ctx.db, {
        userId,
        newUsername: "axue",
        price: 50,
      });
      expect(revert.reverted).toBe(true);
      expect(revert.refund).toBe(50);

      const after = await ctx.db
        .selectFrom("users")
        .select(["username", "bonus"])
        .where("id", "=", userId)
        .executeTakeFirstOrThrow();
      expect(after.username).toBe("axue");
      expect(Number(after.bonus)).toBe(100);
    } finally {
      await ctx.app.close();
      await ctx.db.destroy();
    }
  });
});

describe("username API", () => {
  let ctx: TestContext;
  let admin: LoggedIn;
  let staff: LoggedIn;

  async function grant(userId: number, permissions: string[]): Promise<void> {
    for (const permission of permissions) {
      await ctx.db
        .insertInto("user_permission_overrides")
        .values({
          user_id: userId,
          permission,
          effect: "grant",
          expires_at: null,
          actor_id: null,
          created_at: Date.now(),
        })
        .onConflict((oc) => oc.columns(["user_id", "permission"]).doNothing())
        .execute();
    }
  }

  it("normalizes signup/login and enforces field permissions", async () => {
    ctx = await createTestContext();
    try {
      admin = await login(ctx.app, "lightbringer");
      const csrf = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/auth/csrf` });
      const cookie = String(csrf.headers["set-cookie"] ?? "");
      const token = /kp_csrf=([^;]+)/.exec(cookie)?.[1] ?? "";

      const signup = await ctx.app.inject({
        method: "POST",
        url: `${API_PREFIX}/auth/signup`,
        headers: { cookie: `kp_csrf=${token}`, "x-csrf-token": token },
        payload: {
          username: "NewUser",
          email: "newuser@example.com",
          password: TEST_PASSWORD,
          password_confirm: TEST_PASSWORD,
          rules_accepted: true,
        },
      });
      expect(signup.statusCode).toBe(201);
      const created = await ctx.db
        .selectFrom("users")
        .select(["id", "username"])
        .where("email", "=", "newuser@example.com")
        .executeTakeFirstOrThrow();
      expect(created.username).toBe("newuser");

      const loginUpper = await login(ctx.app, "NEWUSER", TEST_PASSWORD);
      expect(loginUpper.username).toBe("newuser");

      const axue = await ctx.db
        .selectFrom("users")
        .select("id")
        .where("username", "=", "axue")
        .executeTakeFirstOrThrow();
      const root = await ctx.db
        .selectFrom("users")
        .select("id")
        .where("username", "=", "root")
        .executeTakeFirstOrThrow();
      await grant(Number(axue.id), [
        "staff.available",
        "staff.users",
        "staff.user_edit.email",
      ]);
      staff = await login(ctx.app, "axue", TEST_PASSWORD);

      const emailUpdate = await ctx.app.inject({
        method: "PUT",
        url: `${API_PREFIX}/staff/users/${String(root.id)}`,
        headers: { cookie: staff.cookieHeader, "x-csrf-token": staff.csrfToken },
        payload: { email: "root2@example.com" },
      });
      expect(emailUpdate.statusCode).toBe(200);

      const passwordDenied = await ctx.app.inject({
        method: "PUT",
        url: `${API_PREFIX}/staff/users/${String(root.id)}`,
        headers: { cookie: staff.cookieHeader, "x-csrf-token": staff.csrfToken },
        payload: { password: "denied-pass-123" },
      });
      expect(passwordDenied.statusCode).toBe(403);

      const parentDenied = await ctx.app.inject({
        method: "PUT",
        url: `${API_PREFIX}/staff/users/${String(root.id)}`,
        headers: { cookie: staff.cookieHeader, "x-csrf-token": staff.csrfToken },
        payload: { username: "root2" },
      });
      expect(parentDenied.statusCode).toBe(403);

      await grant(Number(axue.id), ["staff.user_edit.username"]);
      staff = await login(ctx.app, "axue", TEST_PASSWORD);
      const renameAdmin = await ctx.app.inject({
        method: "PUT",
        url: `${API_PREFIX}/staff/users/${String(root.id)}`,
        headers: { cookie: staff.cookieHeader, "x-csrf-token": staff.csrfToken },
        payload: { username: "admin" },
      });
      expect(renameAdmin.statusCode).toBe(200);
      const renamed = await ctx.db
        .selectFrom("users")
        .select("username")
        .where("id", "=", root.id)
        .executeTakeFirstOrThrow();
      expect(renamed.username).toBe("admin");
      void admin;
    } finally {
      await ctx.app.close();
      await ctx.db.destroy();
    }
  });
});

/**
 * 迁移 014 的权限拆分。
 *
 * 单独保留这一条：它验的是**历史数据被正确改写**（旧的 `staff.user_edit` 拆成细分权限），
 * 这属于"升级老站时会不会出事"的回归，不是可重跑的业务逻辑。
 *
 * 原来那条大用例还包含「用户名规范化 + 重复解决」，但那部分依赖手工补造 013 的旧 schema，
 * 每加一个列就要再补一次（已经漏过三次）；用户名规范化本身在 `username rules` 里已覆盖，
 * 所以删掉了。
 */
describe("migration 014 permission split", () => {
  it("把旧 staff.user_edit 拆成细分权限并保留可细化授权", async () => {
    const db = createTestDb();
    try {
      // 只跑到 013：014 要在这之后再跑一次，才能验它的数据改写。
      await runMigrations(db, "sqlite", migrations.filter((item) => item.version < 14));

      // 造出 014 之前的状态：只授了粗粒度的 staff.user_edit
      const staff = await db
        .selectFrom("classes")
        .select(["id", "permissions_json"])
        .where("slug", "=", "staff")
        .executeTakeFirstOrThrow();
      const before = JSON.parse(staff.permissions_json) as string[];
      await db
        .updateTable("classes")
        .set({ permissions_json: JSON.stringify([...before.filter((p) => !p.startsWith("staff.user_edit")), "staff.user_edit"]) })
        .where("id", "=", staff.id)
        .execute();

      await migration014.up({ db, dialect: "sqlite" });

      const after = await db
        .selectFrom("classes")
        .select("permissions_json")
        .where("id", "=", staff.id)
        .executeTakeFirstOrThrow();
      const permissions = JSON.parse(after.permissions_json) as string[];

      // 粗粒度权限被移除，细分的保留
      expect(permissions).not.toContain("staff.user_edit");
      expect(permissions).toContain("staff.user_edit.email");
    } finally {
      await db.destroy();
    }
  });
});
