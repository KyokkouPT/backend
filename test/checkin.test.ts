import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import {
  DEFAULT_CHECKIN_POLICY,
  CheckinPolicyConflictError,
  checkinStatusFor,
  dayKeyOf,
  loadCheckinPolicy,
  performCheckin,
  performMakeup,
  rewardForStreak,
  saveCheckinPolicy,
  shiftDayKey,
  streakBonusFor,
} from "../src/lib/checkin.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * E1 · 每日签到。
 *
 * 重点是日期与连续天数的正确性：签到最容易出的 bug 是时区偏移导致
 * 「同一天能签两次」或「跨天后连续天数中断」。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

/** 基准时区（默认东八区）某天的 UTC 时间戳中段，保证落在该日中间。 */
function noonOf(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  // 取该日本地 12:00 对应的 UTC
  return Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1, 12, 0, 0) - 480 * 60_000;
}

async function resetRecords(): Promise<void> {
  await ctx.db.deleteFrom("checkin_records").execute();
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue", TEST_PASSWORD);
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("日期工具", () => {
  it("按基准时区把时间戳切成日期", () => {
    // UTC 2026-01-01 20:00 = 东八区 2026-01-02 04:00
    const timestamp = Date.UTC(2026, 0, 1, 20, 0, 0);
    expect(dayKeyOf(timestamp, 480)).toBe("2026-01-02");
    expect(dayKeyOf(timestamp, 0)).toBe("2026-01-01");
  });

  it("跨月与跨年加减天数正确", () => {
    expect(shiftDayKey("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftDayKey("2024-03-01", -1)).toBe("2024-02-29");
    expect(shiftDayKey("2026-01-01", -1)).toBe("2025-12-31");
    expect(shiftDayKey("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("奖励计算", () => {
  const policy = { ...DEFAULT_CHECKIN_POLICY, base_reward: 10, increment: 5, max_reward: 30 };

  it("首日为 base，逐日递增到上限", () => {
    expect(rewardForStreak(policy, 1)).toBe(10);
    expect(rewardForStreak(policy, 2)).toBe(15);
    expect(rewardForStreak(policy, 5)).toBe(30);
    // 超过上限后不再增长
    expect(rewardForStreak(policy, 10)).toBe(30);
  });

  it("阶梯奖励只在正好命中那天给", () => {
    const withBonus = { ...policy, streak_bonuses: [{ days: 7, bonus: 20 }] };
    expect(streakBonusFor(withBonus, 6)).toBe(0);
    expect(streakBonusFor(withBonus, 7)).toBe(20);
    expect(streakBonusFor(withBonus, 8)).toBe(0);
  });
});

describe("签到策略", () => {
  it("默认关闭", async () => {
    const loaded = await loadCheckinPolicy(ctx.db);
    expect(loaded.policy.enabled).toBe(false);
    expect(loaded.policy.base_reward).toBeGreaterThan(0);
  });

  it("保存递增 revision，旧 revision 冲突，越界值收敛", async () => {
    const before = await loadCheckinPolicy(ctx.db);
    const saved = await saveCheckinPolicy(
      ctx.db,
      { enabled: true, max_reward: 999999 },
      before.revision,
    );
    expect(saved.revision).toBe(before.revision + 1);
    expect(saved.policy.enabled).toBe(true);
    // 越界值在写入时被收敛
    expect(saved.policy.max_reward).toBeLessThanOrEqual(100000);

    await expect(
      saveCheckinPolicy(ctx.db, { base_reward: 20 }, before.revision),
    ).rejects.toBeInstanceOf(CheckinPolicyConflictError);

    const current = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(ctx.db, { enabled: false }, current.revision);
  });
});

describe("签到", () => {
  it("策略关闭时拒绝签到", async () => {
    await resetRecords();
    await expect(performCheckin(ctx.db, user.userId)).rejects.toMatchObject({
      code: "checkin_disabled",
    });
  });

  it("签到成功发奖励、写记录与账本，同日重复签到被拒", async () => {
    await resetRecords();
    const current = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(
      ctx.db,
      { enabled: true, base_reward: 10, increment: 2, max_reward: 50, makeup_price: 0 },
      current.revision,
    );

    const now = Date.now();
    const balanceBefore = Number(
      (await ctx.db.selectFrom("users").select("bonus").where("id", "=", user.userId).executeTakeFirstOrThrow())
        .bonus,
    );

    const result = await performCheckin(ctx.db, user.userId, { now });
    expect(result.reward).toBe(10);
    expect(result.streak).toBe(1);
    expect(result.balance).toBe(balanceBefore + result.reward + result.streak_bonus);

    // 记录与账本
    const record = await ctx.db
      .selectFrom("checkin_records")
      .select(["day", "reward", "streak", "makeup"])
      .where("user_id", "=", user.userId)
      .executeTakeFirstOrThrow();
    expect(record.day).toBe(dayKeyOf(now, 480));
    expect(Number(record.reward)).toBe(10);
    expect(record.streak).toBe(1);
    expect(Number(record.makeup)).toBe(0);

    const ledger = await ctx.db
      .selectFrom("bonus_ledger")
      .select(["kind", "delta"])
      .where("user_id", "=", user.userId)
      .where("kind", "=", "checkin")
      .executeTakeFirst();
    expect(ledger).toBeTruthy();
    expect(Number(ledger!.delta)).toBe(10);

    // 同日重复
    await expect(performCheckin(ctx.db, user.userId, { now })).rejects.toMatchObject({
      code: "already_checked_in",
    });
  });

  it("连续签到递增奖励，断签重置", async () => {
    await resetRecords();
    const current = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(
      ctx.db,
      { enabled: true, base_reward: 10, increment: 5, max_reward: 100, streak_bonuses: [] },
      current.revision,
    );

    const today = dayKeyOf(Date.now(), 480);
    const d1 = shiftDayKey(today, -4);
    const d2 = shiftDayKey(today, -3);
    const d3 = shiftDayKey(today, -2);

    const r1 = await performCheckin(ctx.db, user.userId, { now: noonOf(d1) });
    expect(r1.reward).toBe(10);
    expect(r1.streak).toBe(1);

    const r2 = await performCheckin(ctx.db, user.userId, { now: noonOf(d2) });
    expect(r2.reward).toBe(15);
    expect(r2.streak).toBe(2);

    const r3 = await performCheckin(ctx.db, user.userId, { now: noonOf(d3) });
    expect(r3.reward).toBe(20);
    expect(r3.streak).toBe(3);

    // 跳过一天（today-1 未签），今天签到应重置为 1
    const r4 = await performCheckin(ctx.db, user.userId, { now: noonOf(today) });
    expect(r4.streak).toBe(1);
    expect(r4.reward).toBe(10);
  });

  it("阶梯奖励在命中那天计入", async () => {
    await resetRecords();
    const current = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(
      ctx.db,
      {
        enabled: true,
        base_reward: 10,
        increment: 0,
        max_reward: 10,
        streak_bonuses: [{ days: 2, bonus: 30 }],
      },
      current.revision,
    );

    const today = dayKeyOf(Date.now(), 480);
    await performCheckin(ctx.db, user.userId, { now: noonOf(shiftDayKey(today, -1)) });
    const day2 = await performCheckin(ctx.db, user.userId, { now: noonOf(today) });
    expect(day2.streak).toBe(2);
    expect(day2.streak_bonus).toBe(30);
    expect(day2.reward).toBe(10);
  });

  it("收益冻结期间不能签到", async () => {
    await resetRecords();
    const now = Date.now();
    await ctx.db
      .updateTable("users")
      .set({ bonus_frozen_until: now + 86_400_000 })
      .where("id", "=", user.userId)
      .execute();

    try {
      await expect(performCheckin(ctx.db, user.userId, { now })).rejects.toMatchObject({
        code: "bonus_frozen",
      });
    } finally {
      await ctx.db
        .updateTable("users")
        .set({ bonus_frozen_until: null })
        .where("id", "=", user.userId)
        .execute();
    }
  });
});

describe("签到状态", () => {
  it("未签到时给出今日奖励与明天预告", async () => {
    await resetRecords();
    const current = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(
      ctx.db,
      { enabled: true, base_reward: 10, increment: 5, max_reward: 100, streak_bonuses: [] },
      current.revision,
    );

    const now = Date.now();
    const status = await checkinStatusFor(ctx.db, user.userId, { now });
    expect(status.enabled).toBe(true);
    expect(status.checked_in_today).toBe(false);
    expect(status.streak).toBe(0);
    expect(status.today_reward).toBe(10);
    expect(status.next_reward).toBe(15);

    await performCheckin(ctx.db, user.userId, { now });
    const after = await checkinStatusFor(ctx.db, user.userId, { now });
    expect(after.checked_in_today).toBe(true);
    expect(after.streak).toBe(1);
    expect(after.recent_days.length).toBe(1);
  });
});

describe("补签", () => {
  it("补签扣费并写入两条账本", async () => {
    await resetRecords();
    const current = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(
      ctx.db,
      { enabled: true, base_reward: 10, increment: 0, max_reward: 10, makeup_price: 50, streak_bonuses: [] },
      current.revision,
    );

    // 给足余额
    await ctx.db.updateTable("users").set({ bonus: 1000 }).where("id", "=", user.userId).execute();

    const today = dayKeyOf(Date.now(), 480);
    const target = shiftDayKey(today, -2);
    const result = await performMakeup(ctx.db, user.userId, target, { now: Date.now() });
    expect(result.reward).toBe(10);
    expect(result.balance).toBe(1000 - 50 + 10);

    const ledger = await ctx.db
      .selectFrom("bonus_ledger")
      .select(["kind", "delta"])
      .where("user_id", "=", user.userId)
      .where("kind", "in", ["checkin", "checkin_makeup_fee"])
      .orderBy("id", "desc")
      .limit(2)
      .execute();
    const kinds = ledger.map((row) => row.kind).sort();
    expect(kinds).toEqual(["checkin", "checkin_makeup_fee"]);

    // 补签记录标记 makeup=1
    const record = await ctx.db
      .selectFrom("checkin_records")
      .select("makeup")
      .where("user_id", "=", user.userId)
      .where("day", "=", target)
      .executeTakeFirstOrThrow();
    expect(Number(record.makeup)).toBe(1);
  });

  it("不能补今天或未来、不能重复补、余额不足被拒", async () => {
    await resetRecords();
    const today = dayKeyOf(Date.now(), 480);
    const now = Date.now();

    await expect(performMakeup(ctx.db, user.userId, today, { now })).rejects.toMatchObject({
      code: "invalid_makeup_day",
    });

    const future = shiftDayKey(today, 5);
    await expect(performMakeup(ctx.db, user.userId, future, { now })).rejects.toMatchObject({
      code: "invalid_makeup_day",
    });

    const tooOld = shiftDayKey(today, -60);
    await expect(performMakeup(ctx.db, user.userId, tooOld, { now })).rejects.toMatchObject({
      code: "makeup_too_old",
    });

    // 重复补
    const target = shiftDayKey(today, -1);
    await performMakeup(ctx.db, user.userId, target, { now });
    await expect(performMakeup(ctx.db, user.userId, target, { now })).rejects.toMatchObject({
      code: "already_checked_in",
    });

    // 余额不足
    await ctx.db.updateTable("users").set({ bonus: 1 }).where("id", "=", user.userId).execute();
    await expect(
      performMakeup(ctx.db, user.userId, shiftDayKey(today, -3), { now }),
    ).rejects.toMatchObject({ code: "insufficient_bonus" });
  });

  it("补签关闭时拒绝", async () => {
    const current = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(ctx.db, { makeup_price: 0 }, current.revision);
    await expect(
      performMakeup(ctx.db, user.userId, shiftDayKey(dayKeyOf(Date.now(), 480), -1)),
    ).rejects.toMatchObject({ code: "makeup_disabled" });
  });
});

describe("签到接口", () => {
  it("未登录读状态只返回开关，不泄露他人数据", async () => {
    const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/me/checkin` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      enabled: boolean;
      streak: number;
      recent_days: unknown[];
    };
    expect(body.streak).toBe(0);
    expect(body.recent_days).toHaveLength(0);
  });

  it("登录后签到、重复签到 409、缺 CSRF 403", async () => {
    await resetRecords();
    const current = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(ctx.db, { enabled: true, makeup_price: 0 }, current.revision);

    const status = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/checkin`,
      headers: headers(user),
    });
    expect(status.statusCode).toBe(200);
    expect((status.json() as { checked_in_today: boolean }).checked_in_today).toBe(false);

    const noCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/checkin`,
      headers: { cookie: user.cookieHeader },
      payload: {},
    });
    expect(noCsrf.statusCode).toBe(403);

    const ok = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/checkin`,
      headers: headers(user),
      payload: {},
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json() as { reward: number; streak: number; balance: number };
    expect(body.streak).toBe(1);

    const again = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/checkin`,
      headers: headers(user),
      payload: {},
    });
    expect(again.statusCode).toBe(409);
    expect((again.json() as { code: string }).code).toBe("already_checked_in");
  });

  it("策略接口需要 settings 权限且带乐观锁", async () => {
    const forbidden = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/checkin-policy`,
      headers: headers(user),
    });
    expect(forbidden.statusCode).toBe(403);

    const read = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/checkin-policy`,
      headers: headers(admin),
    });
    expect(read.statusCode).toBe(200);
    const body = read.json() as { revision: number };

    const saved = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/checkin-policy`,
      headers: headers(admin),
      payload: { base_reward: 15, revision: body.revision },
    });
    expect(saved.statusCode).toBe(200);
    const savedBody = saved.json() as { policy: { base_reward: number }; revision: number };
    expect(savedBody.policy.base_reward).toBe(15);

    const stale = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/checkin-policy`,
      headers: headers(admin),
      payload: { base_reward: 20, revision: body.revision },
    });
    expect(stale.statusCode).toBe(409);

    // 复位到关闭
    const current = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/checkin-policy`,
      headers: headers(admin),
    });
    const currentBody = current.json() as { revision: number };
    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/checkin-policy`,
      headers: headers(admin),
      payload: { enabled: false, base_reward: 10, revision: currentBody.revision },
    });
  });

  it("补签接口走真实流程", async () => {
    await resetRecords();
    const current = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(
      ctx.db,
      { enabled: true, base_reward: 10, increment: 0, max_reward: 10, makeup_price: 30, streak_bonuses: [] },
      current.revision,
    );
    await ctx.db.updateTable("users").set({ bonus: 500 }).where("id", "=", user.userId).execute();

    const today = dayKeyOf(Date.now(), 480);
    const target = shiftDayKey(today, -5);

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/checkin/makeup`,
      headers: headers(user),
      payload: { date: target },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { reward: number }).reward).toBe(10);

    const invalid = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/checkin/makeup`,
      headers: headers(user),
      payload: { date: "not-a-date" },
    });
    expect(invalid.statusCode).toBe(400);

    const current2 = await loadCheckinPolicy(ctx.db);
    await saveCheckinPolicy(ctx.db, { enabled: false, makeup_price: 0 }, current2.revision);
  });
});