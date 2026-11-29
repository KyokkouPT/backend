import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import {
  DEFAULT_MEDAL_POLICY,
  MedalPolicyConflictError,
  createMedal,
  expireWornMedals,
  grantMedal,
  listMedals,
  listUserMedals,
  loadMedalPolicy,
  medalMultiplier,
  medalMultipliers,
  revokeMedal,
  saveMedalPolicy,
  setMedalWorn,
  updateMedal,
} from "../src/lib/medals.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * E2 · 勋章。
 *
 * 重点：
 * 1. 唯一持有（重复发放按续期处理，不插新行）；
 * 2. 只有「佩戴中 + 未过期 + 启用」的勋章参与乘数；
 * 3. 佩戴上限精确且在边界上正确；
 * 4. 策略关闭时乘数恒为 1（关闭意味着整体失效）。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function enableMedals(maxWear = 3): Promise<void> {
  const current = await loadMedalPolicy(ctx.db);
  await saveMedalPolicy(ctx.db, { enabled: true, max_wear: maxWear }, current.revision);
}

async function disableMedals(): Promise<void> {
  const current = await loadMedalPolicy(ctx.db);
  await saveMedalPolicy(ctx.db, { enabled: false, max_wear: 3 }, current.revision);
}

/**
 * 每个用例开始时清空该用户的勋章持有与佩戴状态。
 *
 * 用例之间共享同一个测试库，佩戴位会累积；不清会互相干扰（已踩过）。
 */
async function resetUserMedals(): Promise<void> {
  await ctx.db.deleteFrom("user_medals").where("user_id", "=", user.userId).execute();
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue", TEST_PASSWORD);
});

beforeEach(async () => {
  await resetUserMedals();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("勋章策略", () => {
  it("默认关闭，佩戴上限有默认值", async () => {
    const loaded = await loadMedalPolicy(ctx.db);
    expect(loaded.policy).toEqual(DEFAULT_MEDAL_POLICY);
    expect(loaded.policy.enabled).toBe(false);
  });

  it("保存递增 revision、旧 revision 冲突、越界值收敛", async () => {
    const before = await loadMedalPolicy(ctx.db);
    const saved = await saveMedalPolicy(ctx.db, { enabled: true, max_wear: 999 }, before.revision);
    expect(saved.revision).toBe(before.revision + 1);
    expect(saved.policy.max_wear).toBe(20);

    await expect(
      saveMedalPolicy(ctx.db, { max_wear: 5 }, before.revision),
    ).rejects.toBeInstanceOf(MedalPolicyConflictError);

    const current = await loadMedalPolicy(ctx.db);
    await saveMedalPolicy(ctx.db, { enabled: false, max_wear: 3 }, current.revision);
  });
});

describe("勋章定义", () => {
  it("创建后可按顺序列出，slug 重复被拒", async () => {
    const slug = `qa-medal-${String(Date.now())}`;
    const medal = await createMedal(ctx.db, {
      slug,
      name: "QA 勋章",
      bonus_multiplier: 1.1,
      duration_days: 30,
      display_order: 5,
    });
    expect(medal.slug).toBe(slug);
    expect(medal.bonus_multiplier).toBe(1.1);
    expect(medal.enabled).toBe(true);

    const list = await listMedals(ctx.db);
    expect(list.some((item) => item.slug === slug)).toBe(true);

    await expect(
      createMedal(ctx.db, { slug, name: "重复", bonus_multiplier: 1, duration_days: 0 }),
    ).rejects.toMatchObject({ code: "medal_exists" });
  });

  it("更新可改乘数、有效期与启用状态", async () => {
    const slug = `qa-medal-upd-${String(Date.now())}`;
    await createMedal(ctx.db, { slug, name: "更新测试", bonus_multiplier: 1.2, duration_days: 10 });

    const updated = await updateMedal(ctx.db, slug, {
      bonus_multiplier: 1.5,
      duration_days: 0,
      enabled: false,
    });
    expect(updated.bonus_multiplier).toBe(1.5);
    expect(updated.duration_days).toBe(0);
    expect(updated.enabled).toBe(false);
  });
});

describe("发放与续期", () => {
  it("首次发放创建记录，重复发放按续期处理不插新行", async () => {
    const slug = `qa-grant-${String(Date.now())}`;
    await createMedal(ctx.db, { slug, name: "发放测试", bonus_multiplier: 1.1, duration_days: 10 });

    // 用显式时间，避免同毫秒内两次发放导致过期时间看不出变化。
    const t0 = Date.now();
    const first = await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug, now: t0 });
    expect(first.renewed).toBe(false);

    const rows = await ctx.db
      .selectFrom("user_medals")
      .select(["id", "expires_at"])
      .where("user_id", "=", user.userId)
      .execute();
    expect(rows).toHaveLength(1);
    const firstExpiry = Number(rows[0]!.expires_at);

    // 一天后续期，过期时间应顺延
    const second = await grantMedal(ctx.db, {
      userId: user.userId,
      medalSlug: slug,
      durationDays: 10,
      now: t0 + 86_400_000,
    });
    expect(second.renewed).toBe(true);

    const after = await ctx.db
      .selectFrom("user_medals")
      .select(["id", "expires_at"])
      .where("user_id", "=", user.userId)
      .execute();
    // 仍然只有一行，且过期时间被延后
    expect(after).toHaveLength(1);
    expect(Number(after[0]!.expires_at)).toBeGreaterThan(firstExpiry);
  });

  it("永久勋章的续期不会退化成有期限", async () => {
    const slug = `qa-perm-${String(Date.now())}`;
    await createMedal(ctx.db, { slug, name: "永久", bonus_multiplier: 1.2, duration_days: 0 });

    await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug });
    await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug, durationDays: 5 });

    const row = await ctx.db
      .selectFrom("user_medals as um")
      .innerJoin("medals as m", "m.id", "um.medal_id")
      .select("um.expires_at as expires_at")
      .where("um.user_id", "=", user.userId)
      .where("m.slug", "=", slug)
      .executeTakeFirstOrThrow();
    expect(row.expires_at).toBeNull();
  });

  it("撤销后记录消失，重复撤销 404", async () => {
    const slug = `qa-revoke-${String(Date.now())}`;
    await createMedal(ctx.db, { slug, name: "撤销测试", bonus_multiplier: 1, duration_days: 0 });
    await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug });

    await revokeMedal(ctx.db, { userId: user.userId, medalSlug: slug });
    await expect(revokeMedal(ctx.db, { userId: user.userId, medalSlug: slug })).rejects.toMatchObject({
      code: "user_medal_not_found",
    });
  });
});

describe("佩戴与乘数", () => {
  it("佩戴上限精确：达到上限后拒绝，取消后可再佩戴", async () => {
    await enableMedals(2);
    const stamp = String(Date.now());
    const slugs = [`qa-w1-${stamp}`, `qa-w2-${stamp}`, `qa-w3-${stamp}`];
    for (const slug of slugs) {
      await createMedal(ctx.db, { slug, name: slug, bonus_multiplier: 1.05, duration_days: 0 });
      await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug });
    }

    const first = await setMedalWorn(ctx.db, { userId: user.userId, medalSlug: slugs[0]!, worn: true });
    expect(first.wornCount).toBe(1);
    const second = await setMedalWorn(ctx.db, { userId: user.userId, medalSlug: slugs[1]!, worn: true });
    expect(second.wornCount).toBe(2);

    // 第三枚超限
    await expect(
      setMedalWorn(ctx.db, { userId: user.userId, medalSlug: slugs[2]!, worn: true }),
    ).rejects.toMatchObject({ code: "wear_limit_reached" });

    // 取消一枚后可佩戴
    const unworn = await setMedalWorn(ctx.db, { userId: user.userId, medalSlug: slugs[0]!, worn: false });
    expect(unworn.wornCount).toBe(1);
    const third = await setMedalWorn(ctx.db, { userId: user.userId, medalSlug: slugs[2]!, worn: true });
    expect(third.wornCount).toBe(2);

    await disableMedals();
  });

  it("乘数按佩戴中的勋章相乘，未佩戴的不算", async () => {
    await enableMedals(3);
    const stamp = String(Date.now());
    const a = `qa-m1-${stamp}`;
    const b = `qa-m2-${stamp}`;

    await createMedal(ctx.db, { slug: a, name: "A", bonus_multiplier: 1.1, duration_days: 0 });
    await createMedal(ctx.db, { slug: b, name: "B", bonus_multiplier: 1.2, duration_days: 0 });
    await grantMedal(ctx.db, { userId: user.userId, medalSlug: a });
    await grantMedal(ctx.db, { userId: user.userId, medalSlug: b });

    // 都没佩戴 → 1
    expect(await medalMultiplier(ctx.db, user.userId)).toBe(1);

    await setMedalWorn(ctx.db, { userId: user.userId, medalSlug: a, worn: true });
    const one = await medalMultiplier(ctx.db, user.userId);
    expect(one).toBeCloseTo(1.1, 6);

    await setMedalWorn(ctx.db, { userId: user.userId, medalSlug: b, worn: true });
    const two = await medalMultiplier(ctx.db, user.userId);
    // 相乘而不是相加
    expect(two).toBeCloseTo(1.32, 6);

    const batch = await medalMultipliers(ctx.db, [user.userId, 999999]);
    expect(batch.get(user.userId)).toBeCloseTo(1.32, 6);
    expect(batch.get(999999)).toBe(1);

    await disableMedals();
  });

  it("策略关闭时乘数恒为 1", async () => {
    await disableMedals();
    expect(await medalMultiplier(ctx.db, user.userId)).toBe(1);

    // 关闭状态下也不能佩戴
    const slug = `qa-off-${String(Date.now())}`;
    await createMedal(ctx.db, { slug, name: "关闭测试", bonus_multiplier: 2, duration_days: 0 });
    await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug });
    await expect(
      setMedalWorn(ctx.db, { userId: user.userId, medalSlug: slug, worn: true }),
    ).rejects.toMatchObject({ code: "medals_disabled" });
  });

  it("停用的勋章不参与乘数，也不能佩戴", async () => {
    await enableMedals(3);
    const slug = `qa-disabled-${String(Date.now())}`;
    await createMedal(ctx.db, { slug, name: "停用测试", bonus_multiplier: 3, duration_days: 0 });
    await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug });
    await setMedalWorn(ctx.db, { userId: user.userId, medalSlug: slug, worn: true });
    expect(await medalMultiplier(ctx.db, user.userId)).toBeGreaterThan(1);

    await updateMedal(ctx.db, slug, { enabled: false });
    // 停用后立刻不参与
    const after = await medalMultiplier(ctx.db, user.userId);
    expect(after).toBe(1);

    await disableMedals();
  });

  it("过期勋章不能佩戴，且不参与乘数", async () => {
    await enableMedals(3);
    const now = Date.now();
    const slug = `qa-expire-${String(Date.now())}`;
    await createMedal(ctx.db, { slug, name: "过期测试", bonus_multiplier: 2, duration_days: 1 });
    await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug, now });

    // 已过期的时间点
    const later = now + 5 * 86_400_000;
    await expect(
      setMedalWorn(ctx.db, { userId: user.userId, medalSlug: slug, worn: true, now: later }),
    ).rejects.toMatchObject({ code: "medal_expired" });

    // 先佩戴，再推进时间 → 乘数应回到 1
    await setMedalWorn(ctx.db, { userId: user.userId, medalSlug: slug, worn: true, now });
    expect(await medalMultiplier(ctx.db, user.userId, now)).toBeGreaterThan(1);
    expect(await medalMultiplier(ctx.db, user.userId, later)).toBe(1);

    // 定时任务会取消佩戴
    const cleared = await expireWornMedals(ctx.db, later);
    expect(cleared).toBeGreaterThanOrEqual(1);

    const row = await ctx.db
      .selectFrom("user_medals as um")
      .innerJoin("medals as m", "m.id", "um.medal_id")
      .select("um.worn as worn")
      .where("um.user_id", "=", user.userId)
      .where("m.slug", "=", slug)
      .executeTakeFirstOrThrow();
    expect(Number(row.worn)).toBe(0);

    await disableMedals();
  });
});

describe("用户侧接口", () => {
  it("列出自己的勋章与佩戴上限", async () => {
    await enableMedals(2);
    // 自己造一枚，不依赖其他用例留下的数据（beforeEach 会清空）。
    const slug = `qa-mine-${String(Date.now())}`;
    await createMedal(ctx.db, { slug, name: "我的", bonus_multiplier: 1.05, duration_days: 0 });
    await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug });

    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/medals`,
      headers: headers(user),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: unknown[]; max_wear: number; worn_count: number };
    expect(body.max_wear).toBe(2);
    expect(body.items.length).toBeGreaterThan(0);

    await disableMedals();
  });

  it("佩戴接口受上限与策略约束，缺 CSRF 被拒", async () => {
    await enableMedals(1);
    const stamp = String(Date.now());
    const a = `qa-api-1-${stamp}`;
    const b = `qa-api-2-${stamp}`;
    for (const slug of [a, b]) {
      await createMedal(ctx.db, { slug, name: slug, bonus_multiplier: 1.05, duration_days: 0 });
      await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug });
    }

    const noCsrf = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/me/medals/wear`,
      headers: { cookie: user.cookieHeader },
      payload: { medal_slug: a, worn: true },
    });
    expect(noCsrf.statusCode).toBe(403);

    const ok = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/me/medals/wear`,
      headers: headers(user),
      payload: { medal_slug: a, worn: true },
    });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { worn_count: number }).worn_count).toBe(1);

    const over = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/me/medals/wear`,
      headers: headers(user),
      payload: { medal_slug: b, worn: true },
    });
    expect(over.statusCode).toBe(400);
    expect((over.json() as { code: string }).code).toBe("wear_limit_reached");

    // 复位
    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/me/medals/wear`,
      headers: headers(user),
      payload: { medal_slug: a, worn: false },
    });
    await disableMedals();
  });
});

describe("站务接口", () => {
  it("定义管理需要 settings 权限", async () => {
    const forbidden = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/medals`,
      headers: headers(user),
    });
    expect(forbidden.statusCode).toBe(403);

    const ok = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/medals`,
      headers: headers(admin),
    });
    expect(ok.statusCode).toBe(200);
  });

  it("创建、更新与发放链路可用并写审计", async () => {
    const slug = `qa-staff-${String(Date.now())}`;

    const created = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/medals`,
      headers: headers(admin),
      payload: { slug, name: "站务创建", bonus_multiplier: 1.15, duration_days: 7 },
    });
    expect(created.statusCode).toBe(201);

    const duplicate = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/medals`,
      headers: headers(admin),
      payload: { slug, name: "重复", bonus_multiplier: 1, duration_days: 0 },
    });
    expect(duplicate.statusCode).toBe(409);

    const invalidSlug = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/medals`,
      headers: headers(admin),
      payload: { slug: "Bad Slug!", name: "非法", bonus_multiplier: 1, duration_days: 0 },
    });
    expect(invalidSlug.statusCode).toBe(400);

    const updated = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/medals/${slug}`,
      headers: headers(admin),
      payload: { bonus_multiplier: 1.3 },
    });
    expect(updated.statusCode).toBe(200);

    const granted = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/medals/grant`,
      headers: headers(admin),
      payload: { username: "axue", medal_slug: slug, duration_days: 3 },
    });
    expect(granted.statusCode).toBe(200);
    expect((granted.json() as { renewed: boolean }).renewed).toBe(false);

    const renewed = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/medals/grant`,
      headers: headers(admin),
      payload: { username: "axue", medal_slug: slug },
    });
    expect((renewed.json() as { renewed: boolean }).renewed).toBe(true);

    const revoked = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/medals/revoke`,
      headers: headers(admin),
      payload: { username: "axue", medal_slug: slug },
    });
    expect(revoked.statusCode).toBe(200);

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("action")
      .where("action", "in", ["medal.create", "medal.update", "medal.grant", "medal.renew", "medal.revoke"])
      .execute();
    expect(audit.length).toBeGreaterThanOrEqual(5);
  });

  it("发放给不存在的用户返回 404", async () => {
    const slug = `qa-nouser-${String(Date.now())}`;
    await createMedal(ctx.db, { slug, name: "无用户", bonus_multiplier: 1, duration_days: 0 });

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/medals/grant`,
      headers: headers(admin),
      payload: { username: "no-such-user-xyz", medal_slug: slug },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("公开主页勋章", () => {
  it("只暴露佩戴中的勋章", async () => {
    await enableMedals(3);
    const stamp = String(Date.now());
    const worn = `qa-pub-worn-${stamp}`;
    const hidden = `qa-pub-hidden-${stamp}`;

    for (const slug of [worn, hidden]) {
      await createMedal(ctx.db, { slug, name: slug, bonus_multiplier: 1.05, duration_days: 0 });
      await grantMedal(ctx.db, { userId: user.userId, medalSlug: slug });
    }
    await setMedalWorn(ctx.db, { userId: user.userId, medalSlug: worn, worn: true });

    const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/users/axue/medals` });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { items: { medal: { slug: string } }[] }).items;
    const slugs = items.map((item) => item.medal.slug);
    expect(slugs).toContain(worn);
    expect(slugs).not.toContain(hidden);

    // 策略关闭时公开列表为空
    await disableMedals();
    const off = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/users/axue/medals` });
    expect((off.json() as { items: unknown[] }).items).toHaveLength(0);
  });
});
