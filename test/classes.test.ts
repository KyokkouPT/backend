import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { validateCronExpression } from "../src/lib/scheduler.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

let ctx: TestContext;
let admin: LoggedIn;
let member: LoggedIn;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  member = await login(ctx.app, "axue", TEST_PASSWORD);
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

async function userId(username: string): Promise<number> {
  const row = await ctx.db
    .selectFrom("users")
    .select("id")
    .where("username", "=", username)
    .executeTakeFirst();
  if (!row) throw new Error(`user ${username} not found`);
  return Number(row.id);
}

describe("class system", () => {
  it("exposes classes and gates staff permissions", async () => {
    const classes = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/classes` });
    expect(classes.statusCode).toBe(200);
    const slugs = (classes.json() as { items: { slug: string }[] }).items.map((item) => item.slug);
    expect(slugs).toContain("user");
    expect(slugs).toContain("member");

    const meAdmin = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/auth/me`,
      headers: { cookie: admin.cookieHeader },
    });
    expect(meAdmin.statusCode).toBe(200);
    const adminBody = meAdmin.json() as { permissions: string[]; user: { class: { slug: string } } };
    expect(adminBody.permissions).toContain("staff.available");
    expect(adminBody.user.class.slug).toBe("owner");

    const meMember = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/auth/me`,
      headers: { cookie: member.cookieHeader },
    });
    const memberBody = meMember.json() as { permissions: string[] };
    expect(memberBody.permissions).not.toContain("staff.available");
    expect(memberBody.permissions.some((p) => p.startsWith("staff."))).toBe(false);
  });

  it("keeps 17 fixed classes and rejects create/delete/rank changes", async () => {
    const list = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/classes`,
      headers: { cookie: admin.cookieHeader },
    });
    expect(list.statusCode).toBe(200);
    const items = (list.json() as { items: { slug: string; rank: number; name: string }[] }).items;
    expect(items).toHaveLength(17);
    expect(items.map((item) => item.slug)).toEqual([
      "leechwarn",
      "user",
      "member",
      "advanced",
      "elite",
      "master",
      "legend",
      "glory",
      "supreme",
      "hall",
      "vip",
      "retiree",
      "uploader",
      "staff",
      "administrator",
      "sysop",
      "owner",
    ]);

    const created = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { slug: "test-tier", name: "测试等级", rank: 35, permissions: [] },
    });
    expect(created.statusCode).toBe(400);

    const removed = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/classes/vip`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
    });
    expect(removed.statusCode).toBe(400);

    const rankChange = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/vip`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { rank: 105 },
    });
    expect(rankChange.statusCode).toBe(400);

    const invalid = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/vip`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { permissions: ["staff.users"] },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("allows manual changes to auto classes", async () => {
    const target = await userId("axue");
    const promote = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/users/${String(target)}/class`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { class_slug: "member" },
    });
    expect(promote.statusCode).toBe(200);

    const downgrade = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/users/${String(target)}/class`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { class_slug: "user" },
    });
    expect(downgrade.statusCode).toBe(200);
    const row = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select(["c.slug", "u.demote_due_at"])
      .where("u.id", "=", target)
      .executeTakeFirstOrThrow();
    expect(row.slug).toBe("user");
    expect(row.demote_due_at).toBeNull();

    const unknown = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/users/${String(target)}/class`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { class_slug: "nope" },
    });
    expect(unknown.statusCode).toBe(400);
  });

  it("does not let personal grants bypass the staff gate", async () => {
    const target = await userId("axue");
    const saved = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/users/${String(target)}/permissions`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { extra: ["staff.access"], denied: [] },
    });
    expect(saved.statusCode).toBe(200);

    const me = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/auth/me`,
      headers: { cookie: member.cookieHeader },
    });
    const body = me.json() as { permissions: string[] };
    expect(body.permissions).not.toContain("staff.access");
    expect(body.permissions.some((p) => p.startsWith("staff."))).toBe(false);
  });

  it("warns once per continuous demotion episode and again after recovery", async () => {
    const target = await userId("root");
    const advanced = await ctx.db
      .selectFrom("classes")
      .select(["id", "demote_rule_json"])
      .where("slug", "=", "advanced")
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("classes")
      .set({ demote_grace_days: 7 })
      .where("id", "=", advanced.id)
      .execute();
    await ctx.db
      .updateTable("users")
      .set({
        class_id: Number(advanced.id),
        class_key: "advanced",
        created_at: Date.now() - 60 * 86_400_000,
        uploaded: 0,
        downloaded: 50 * 1024 ** 3,
        demote_due_at: null,
      })
      .where("id", "=", target)
      .execute();

    const warningCount = async (): Promise<number> => {
      const rows = await ctx.db
        .selectFrom("notifications")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .where("user_id", "=", target)
        .where("title", "=", "等级调整预告")
        .executeTakeFirst();
      return Number(rows?.count ?? 0);
    };
    const before = await warningCount();

    const recalc = () =>
      ctx.app.inject({
        method: "POST",
        url: `${API_PREFIX}/staff/classes/recalc`,
        headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
        payload: {},
      });

    expect((await recalc()).statusCode).toBe(200);
    expect(await warningCount()).toBe(before + 1);
    const firstDue = await ctx.db
      .selectFrom("users")
      .select("demote_due_at")
      .where("id", "=", target)
      .executeTakeFirstOrThrow();
    expect(firstDue.demote_due_at).not.toBeNull();

    // 连续不达标：不重复发预告。
    expect((await recalc()).statusCode).toBe(200);
    expect(await warningCount()).toBe(before + 1);

    // 达标一次：清除 due；再次不达标则重新发预告。
    await ctx.db
      .updateTable("users")
      .set({ uploaded: 100 * 1024 ** 3 })
      .where("id", "=", target)
      .execute();
    expect((await recalc()).statusCode).toBe(200);
    const recovered = await ctx.db
      .selectFrom("users")
      .select("demote_due_at")
      .where("id", "=", target)
      .executeTakeFirstOrThrow();
    expect(recovered.demote_due_at).toBeNull();

    await ctx.db
      .updateTable("users")
      .set({ uploaded: 0 })
      .where("id", "=", target)
      .execute();
    expect((await recalc()).statusCode).toBe(200);
    expect(await warningCount()).toBe(before + 2);

    await ctx.db
      .updateTable("classes")
      .set({ demote_grace_days: 7, demote_rule_json: advanced.demote_rule_json })
      .where("id", "=", advanced.id)
      .execute();
  });

  it("does not demote when the demote rule exists but is not triggered", async () => {
    const target = await userId("root");
    const advanced = await ctx.db
      .selectFrom("classes")
      .select("id")
      .where("slug", "=", "advanced")
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("classes")
      .set({ demote_grace_days: 0 })
      .where("id", "=", advanced.id)
      .execute();
    await ctx.db
      .updateTable("users")
      .set({
        class_id: Number(advanced.id),
        class_key: "advanced",
        created_at: Date.now(),
        uploaded: 100 * 1024 ** 3,
        downloaded: 50 * 1024 ** 3,
        demote_due_at: null,
      })
      .where("id", "=", target)
      .execute();

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/recalc`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const row = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select(["c.slug", "u.demote_due_at"])
      .where("u.id", "=", target)
      .executeTakeFirstOrThrow();
    expect(row.slug).toBe("advanced");
    expect(row.demote_due_at).toBeNull();
  });

  it("uses the promotion rule when no demote rule exists", async () => {
    const target = await userId("root");
    const advanced = await ctx.db
      .selectFrom("classes")
      .select("id")
      .where("slug", "=", "advanced")
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("classes")
      .set({ demote_rule_json: null, demote_grace_days: 0 })
      .where("id", "=", advanced.id)
      .execute();
    await ctx.db
      .updateTable("users")
      .set({
        class_id: Number(advanced.id),
        class_key: "advanced",
        created_at: Date.now(),
        uploaded: 100 * 1024 ** 3,
        downloaded: 50 * 1024 ** 3,
        demote_due_at: null,
      })
      .where("id", "=", target)
      .execute();

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/recalc`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    const row = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select("c.slug")
      .where("u.id", "=", target)
      .executeTakeFirstOrThrow();
    expect(row.slug).toBe("advanced");
    await ctx.db
      .updateTable("classes")
      .set({
        demote_rule_json: JSON.stringify({
          logic: "any",
          conditions: [{ metric: "ratio", op: "<", value: 1.45 }],
        }),
        demote_grace_days: 7,
      })
      .where("id", "=", advanced.id)
      .execute();
  });

  it("runs recalc: promotes eligible users and demotes when ratio drops", async () => {
    const target = await userId("axue");
    const userClass = await ctx.db
      .selectFrom("classes")
      .select("id")
      .where("slug", "=", "user")
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("users")
      .set({
        class_id: Number(userClass.id),
        class_key: "user",
        max_class_once: Number(userClass.id),
        uploaded: 200 * 1024 ** 3,
        downloaded: 60 * 1024 ** 3,
        seed_points: 50000,
        created_at: Date.now() - 60 * 86_400_000,
      })
      .where("id", "=", target)
      .execute();

    const first = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/recalc`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {},
    });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json() as { promoted: number };
    expect(firstBody.promoted).toBeGreaterThanOrEqual(1);

    const promotedRow = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select(["c.slug", "u.invite_balance"])
      .where("u.id", "=", target)
      .executeTakeFirstOrThrow();
    expect(promotedRow.slug).toBe("member");
    expect(Number(promotedRow.invite_balance)).toBeGreaterThanOrEqual(1);

    await ctx.db
      .updateTable("users")
      .set({ uploaded: 0, downloaded: 30 * 1024 ** 3 })
      .where("id", "=", target)
      .execute();
    await ctx.db
      .updateTable("classes")
      .set({ demote_grace_days: 0 })
      .where("slug", "=", "member")
      .execute();

    const second = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/recalc`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {},
    });
    expect(second.statusCode).toBe(200);
    expect((second.json() as { demoted: number }).demoted).toBeGreaterThanOrEqual(1);

    const demotedRow = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select("c.slug")
      .where("u.id", "=", target)
      .executeTakeFirstOrThrow();
    expect(demotedRow.slug).toBe("user");

    const beforeRePromotion = await ctx.db
      .selectFrom("users")
      .select("invite_balance")
      .where("id", "=", target)
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("users")
      .set({ uploaded: 200 * 1024 ** 3, downloaded: 60 * 1024 ** 3 })
      .where("id", "=", target)
      .execute();
    await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/recalc`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {},
    });
    const rePromoted = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select(["c.slug", "u.invite_balance"])
      .where("u.id", "=", target)
      .executeTakeFirstOrThrow();
    expect(rePromoted.slug).toBe("member");
    expect(Number(rePromoted.invite_balance)).toBe(Number(beforeRePromotion.invite_balance));

    const runs = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/classes/runs`,
      headers: { cookie: admin.cookieHeader },
    });
    expect(runs.statusCode).toBe(200);
    expect((runs.json() as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(2);
  });

  it("does not auto-promote out of leechwarn through an empty rule", async () => {
    const target = await userId("axue");
    const leechwarn = await ctx.db
      .selectFrom("classes")
      .select("id")
      .where("slug", "=", "leechwarn")
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("users")
      .set({
        class_id: Number(leechwarn.id),
        class_key: "leechwarn",
        uploaded: 2 * 1024 ** 3,
        downloaded: 100 * 1024 ** 3,
        demote_due_at: null,
        class_locked_until: null,
      })
      .where("id", "=", target)
      .execute();

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/recalc`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {},
    });
    expect(res.statusCode).toBe(200);

    const row = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select("c.slug")
      .where("u.id", "=", target)
      .executeTakeFirstOrThrow();
    expect(row.slug).toBe("leechwarn");

    // 恢复分享率后应自动回到新用户，而不是永久卡在受限。
    await ctx.db
      .updateTable("users")
      .set({ uploaded: 60 * 1024 ** 3 })
      .where("id", "=", target)
      .execute();
    await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/recalc`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {},
    });
    const recovered = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select("c.slug")
      .where("u.id", "=", target)
      .executeTakeFirstOrThrow();
    expect(recovered.slug).toBe("user");
  });

  it("reads and updates configurable recovery bands", async () => {
    const initial = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/classes/recovery-bands`,
      headers: { cookie: admin.cookieHeader },
    });
    expect(initial.statusCode).toBe(200);
    const bands = (initial.json() as {
      items: {
        min_download_bytes: number;
        max_download_bytes: number | null;
        min_ratio: number;
        display_order: number;
      }[];
    }).items;
    expect(bands).toHaveLength(5);

    const updated = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/recovery-bands`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {
        items: bands.map((band, index) => ({ ...band, display_order: (index + 1) * 10 })),
      },
    });
    expect(updated.statusCode).toBe(200);

    const invalid = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/recovery-bands`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {
        items: [
          {
            min_download_bytes: 100,
            max_download_bytes: 50,
            min_ratio: 0.4,
            display_order: 0,
          },
        ],
      },
    });
    expect(invalid.statusCode).toBe(400);

    const gap = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/recovery-bands`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {
        items: [
          { min_download_bytes: 0, max_download_bytes: 50, min_ratio: 0.4, display_order: 10 },
          { min_download_bytes: 100, max_download_bytes: null, min_ratio: 0.5, display_order: 20 },
        ],
      },
    });
    expect(gap.statusCode).toBe(400);

    const overlap = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/recovery-bands`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {
        items: [
          { min_download_bytes: 0, max_download_bytes: 100, min_ratio: 0.4, display_order: 10 },
          { min_download_bytes: 50, max_download_bytes: null, min_ratio: 0.5, display_order: 20 },
        ],
      },
    });
    expect(overlap.statusCode).toBe(400);

    const capped = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/recovery-bands`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {
        items: [
          { min_download_bytes: 0, max_download_bytes: 100, min_ratio: 0.4, display_order: 10 },
        ],
      },
    });
    expect(capped.statusCode).toBe(400);
  });

  it("validates cron expressions and their minimum interval", () => {
    expect(validateCronExpression("*/15 * * * *").ok).toBe(true);
    expect(validateCronExpression("* * * * *").ok).toBe(false);
    expect(validateCronExpression("not-a-cron").ok).toBe(false);
  });

  it("stops at the lower level when conditions are identical", async () => {
    const target = await userId("axue");
    const member = await ctx.db
      .selectFrom("classes")
      .select("promote_rule_json")
      .where("slug", "=", "member")
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("classes")
      .set({ promote_rule_json: member.promote_rule_json })
      .where("slug", "=", "advanced")
      .execute();

    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/notifications`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {
        promote: "欢迎 {username} 来到 {new_class}（{site_name}）",
        demote: "你被调整为 {new_class}：{reason}",
        demote_warning: "将在 {date} 调整为 {new_class}",
      },
    });

    const userClass = await ctx.db
      .selectFrom("classes")
      .select("id")
      .where("slug", "=", "user")
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("users")
      .set({
        class_id: Number(userClass.id),
        class_key: "user",
        uploaded: 200 * 1024 ** 3,
        downloaded: 60 * 1024 ** 3,
        seed_points: 50000,
        created_at: Date.now() - 60 * 86_400_000,
        demote_due_at: null,
        class_locked_until: null,
      })
      .where("id", "=", target)
      .execute();

    const run = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/recalc`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: {},
    });
    expect(run.statusCode).toBe(200);

    const row = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select("c.slug")
      .where("u.id", "=", target)
      .executeTakeFirstOrThrow();
    expect(row.slug).toBe("member");

    const notification = await ctx.db
      .selectFrom("notifications")
      .select(["title", "body"])
      .where("user_id", "=", target)
      .where("title", "=", "等级提升")
      .orderBy("id", "desc")
      .executeTakeFirst();
    expect(notification?.body).toContain("欢迎 axue 来到 成员");
  });

  it("enforces user capability nodes", async () => {
    const target = await userId("axue");
    const retiree = await ctx.db
      .selectFrom("classes")
      .select(["id", "permissions_json"])
      .where("slug", "=", "retiree")
      .executeTakeFirstOrThrow();
    const originalPermissions = retiree.permissions_json;

    const updated = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/retiree`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { permissions: [] },
    });
    expect(updated.statusCode).toBe(200);

    const assigned = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/users/${String(target)}/class`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { class_slug: "retiree" },
    });
    expect(assigned.statusCode).toBe(200);

    const download = await ctx.app.inject({
      method: "GET",
      url: "/t/1/download",
      headers: { cookie: member.cookieHeader },
    });
    expect(download.statusCode).toBe(403);

    const invite = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/invites`,
      headers: { cookie: member.cookieHeader, "x-csrf-token": member.csrfToken },
      payload: {},
    });
    expect(invite.statusCode).toBe(403);

    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/classes/retiree`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { permissions: JSON.parse(originalPermissions) as string[] },
    });
    const userClass = await ctx.db
      .selectFrom("classes")
      .select("id")
      .where("slug", "=", "user")
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("users")
      .set({ class_id: Number(userClass.id), class_key: "user" })
      .where("id", "=", target)
      .execute();
  });

  it("simulates class decisions with granular permissions", async () => {
    const target = await userId("axue");

    const simulation = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/simulate`,
      headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
      payload: { user_id: target },
    });
    expect(simulation.statusCode).toBe(200);
    const body = simulation.json() as {
      action: string;
      current: { slug: string };
      metrics: { age_days: number };
      blocked_reason: string | null;
    };
    expect(["promote", "demote", "keep"]).toContain(body.action);
    expect(body.current.slug).toBe("user");
    expect(body.metrics.age_days).toBeGreaterThanOrEqual(0);

    const forbiddenSimulation = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/classes/simulate`,
      headers: { cookie: member.cookieHeader, "x-csrf-token": member.csrfToken },
      payload: { user_id: target },
    });
    expect(forbiddenSimulation.statusCode).toBe(403);

    const history = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/classes/history?user_id=${String(target)}`,
      headers: { cookie: admin.cookieHeader },
    });
    expect(history.statusCode).toBe(200);
    expect((history.json() as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(1);

    const forbiddenHistory = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/classes/history`,
      headers: { cookie: member.cookieHeader },
    });
    expect(forbiddenHistory.statusCode).toBe(403);
  });

  it("cascades multiple demotions in one recalc run", async () => {
    const target = await userId("axue");
    const slugs = ["advanced", "member", "user"];
    const classRows = await ctx.db
      .selectFrom("classes")
      .select(["id", "slug", "demote_grace_days"])
      .where("slug", "in", slugs)
      .execute();
    const originalUser = await ctx.db
      .selectFrom("users")
      .select(["class_id", "uploaded", "downloaded", "class_locked_until", "demote_due_at"])
      .where("id", "=", target)
      .executeTakeFirstOrThrow();
    const advanced = classRows.find((row) => row.slug === "advanced");
    if (!advanced) throw new Error("advanced class missing");

    try {
      await ctx.db
        .updateTable("classes")
        .set({ demote_grace_days: 0 })
        .where("slug", "in", slugs)
        .execute();
      await ctx.db
        .updateTable("users")
        .set({
          class_id: Number(advanced.id),
          class_key: "advanced",
          uploaded: 30 * 1024 ** 3,
          downloaded: 100 * 1024 ** 3,
          class_locked_until: null,
          demote_due_at: null,
        })
        .where("id", "=", target)
        .execute();

      const beforeHistory = await ctx.db
        .selectFrom("user_class_history")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .where("user_id", "=", target)
        .executeTakeFirst();

      const run = await ctx.app.inject({
        method: "POST",
        url: `${API_PREFIX}/staff/classes/recalc`,
        headers: { cookie: admin.cookieHeader, "x-csrf-token": admin.csrfToken },
        payload: {},
      });
      expect(run.statusCode).toBe(200);
      expect((run.json() as { demoted: number }).demoted).toBeGreaterThanOrEqual(3);

      const row = await ctx.db
        .selectFrom("users as u")
        .innerJoin("classes as c", "c.id", "u.class_id")
        .select("c.slug")
        .where("u.id", "=", target)
        .executeTakeFirstOrThrow();
      expect(row.slug).toBe("leechwarn");

      const afterHistory = await ctx.db
        .selectFrom("user_class_history")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .where("user_id", "=", target)
        .executeTakeFirst();
      expect(Number(afterHistory?.count ?? 0) - Number(beforeHistory?.count ?? 0)).toBeGreaterThanOrEqual(3);
    } finally {
      for (const row of classRows) {
        await ctx.db
          .updateTable("classes")
          .set({ demote_grace_days: Number(row.demote_grace_days) })
          .where("id", "=", row.id)
          .execute();
      }
      await ctx.db
        .updateTable("users")
        .set({
          class_id: originalUser.class_id,
          class_key: "user",
          uploaded: Number(originalUser.uploaded),
          downloaded: Number(originalUser.downloaded),
          class_locked_until: originalUser.class_locked_until,
          demote_due_at: originalUser.demote_due_at,
        })
        .where("id", "=", target)
        .execute();
    }
  });
});
