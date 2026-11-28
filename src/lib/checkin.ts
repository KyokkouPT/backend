import type { CheckinPolicy, CheckinStatus } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { HttpProblem } from "../lib/problem.js";

/**
 * 每日签到。
 *
 * 关键设计：
 * 1. **日期按基准时区计算**，存成 `YYYY-MM-DD` 字符串。用时间戳会让
 *    「今天」在跨时区/夏令时下产生歧义，也无法直接做唯一约束。
 * 2. 连续天数由「昨天是否有记录」推导，不额外维护计数器 —— 补签后
 *    连续天数会自动重算，不需要修复脚本。
 * 3. 发奖励与写记录在同一事务里，并用唯一索引兜底，避免并发重复领取。
 */

export const DEFAULT_CHECKIN_POLICY: CheckinPolicy = {
  enabled: false,
  base_reward: 10,
  increment: 2,
  max_reward: 50,
  timezone_offset_minutes: 480,
  makeup_price: 0,
  streak_bonuses: [
    { days: 7, bonus: 20 },
    { days: 30, bonus: 100 },
  ],
};

const POLICY_ID = 1;

function parsePolicy(json: string): CheckinPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ...DEFAULT_CHECKIN_POLICY };
  }
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_CHECKIN_POLICY };

  const record = raw as Record<string, unknown>;
  const num = (value: unknown, fallback: number, min: number, max: number) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
  };

  const bonuses = Array.isArray(record.streak_bonuses)
    ? record.streak_bonuses
        .filter(
          (item): item is { days: number; bonus: number } =>
            typeof item === "object" &&
            item !== null &&
            typeof (item as { days?: unknown }).days === "number" &&
            typeof (item as { bonus?: unknown }).bonus === "number",
        )
        .map((item) => ({ days: Math.trunc(item.days), bonus: item.bonus }))
        .slice(0, 20)
    : DEFAULT_CHECKIN_POLICY.streak_bonuses;

  return {
    enabled: record.enabled === true,
    base_reward: num(record.base_reward, 10, 0, 100000),
    increment: num(record.increment, 2, 0, 10000),
    max_reward: num(record.max_reward, 50, 0, 100000),
    timezone_offset_minutes: Math.trunc(num(record.timezone_offset_minutes, 480, -720, 840)),
    makeup_price: num(record.makeup_price, 0, 0, 100000),
    streak_bonuses: bonuses,
  };
}

export async function loadCheckinPolicy(
  db: Db,
): Promise<{ policy: CheckinPolicy; revision: number }> {
  const row = await db
    .selectFrom("checkin_policy")
    .select(["policy_json", "revision"])
    .where("id", "=", POLICY_ID)
    .executeTakeFirst();
  if (!row) return { policy: { ...DEFAULT_CHECKIN_POLICY }, revision: 0 };
  return { policy: parsePolicy(row.policy_json), revision: Number(row.revision) };
}

export class CheckinPolicyConflictError extends Error {
  readonly currentRevision: number;
  constructor(currentRevision: number) {
    super("checkin policy revision conflict");
    this.name = "CheckinPolicyConflictError";
    this.currentRevision = currentRevision;
  }
}

export async function saveCheckinPolicy(
  db: Db,
  patch: Partial<CheckinPolicy>,
  expectedRevision: number,
): Promise<{ policy: CheckinPolicy; revision: number }> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("checkin_policy")
      .select(["policy_json", "revision"])
      .where("id", "=", POLICY_ID)
      .executeTakeFirst();

    const current = row
      ? { policy: parsePolicy(row.policy_json), revision: Number(row.revision) }
      : { policy: { ...DEFAULT_CHECKIN_POLICY }, revision: 0 };

    if (current.revision !== expectedRevision) {
      throw new CheckinPolicyConflictError(current.revision);
    }

    // 写入时收敛越界值，避免脏值落库（与促销/热门策略同一处理）。
    const next = parsePolicy(JSON.stringify({ ...current.policy, ...patch }));
    const nextRevision = current.revision + 1;

    if (row) {
      await trx
        .updateTable("checkin_policy")
        .set({ policy_json: JSON.stringify(next), revision: nextRevision })
        .where("id", "=", POLICY_ID)
        .execute();
    } else {
      await trx
        .insertInto("checkin_policy")
        .values({ id: POLICY_ID, revision: nextRevision, policy_json: JSON.stringify(next) })
        .execute();
    }

    return { policy: next, revision: nextRevision };
  });
}

/* ============================ 日期工具 ============================ */

/** 把时间戳转成基准时区下的 YYYY-MM-DD。 */
export function dayKeyOf(timestamp: number, offsetMinutes: number): string {
  const shifted = new Date(timestamp + offsetMinutes * 60_000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${String(year)}-${month}-${day}`;
}

/** 在 YYYY-MM-DD 上加减天数，返回同样格式。 */
export function shiftDayKey(day: string, deltaDays: number): string {
  const [year, month, dayPart] = day.split("-").map(Number);
  const base = Date.UTC(year ?? 1970, (month ?? 1) - 1, dayPart ?? 1);
  const shifted = new Date(base + deltaDays * 86_400_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${String(y)}-${m}-${d}`;
}

/* ============================ 奖励计算 ============================ */

/**
 * 连续第 n 天（1 起）的基础奖励：`base + (n-1) * increment`，不超过 `max`。
 */
export function rewardForStreak(policy: CheckinPolicy, streak: number): number {
  if (streak <= 0) return policy.base_reward;
  const raw = policy.base_reward + (streak - 1) * policy.increment;
  return Math.min(policy.max_reward, Math.max(policy.base_reward, raw));
}

/** 连续第 n 天命中的阶梯奖励（没有则 0）。 */
export function streakBonusFor(policy: CheckinPolicy, streak: number): number {
  const matched = policy.streak_bonuses.filter((item) => item.days === streak);
  return matched.reduce((sum, item) => sum + item.bonus, 0);
}

/* ============================ 查询 ============================ */

/** 读取某用户某天的签到记录。 */
async function recordOf(db: Db, userId: number, day: string) {
  return db
    .selectFrom("checkin_records")
    .selectAll()
    .where("user_id", "=", userId)
    .where("day", "=", day)
    .executeTakeFirst();
}

/**
 * 从指定日期往前数连续签到天数。
 *
 * `fromDay` 本身没有记录时返回 0；有记录则从它开始往前累加。
 */
async function countStreak(db: Db, userId: number, fromDay: string): Promise<number> {
  // 一次取最近 400 天的记录，避免逐日查库；超过 400 天连续的场景不现实。
  const from = shiftDayKey(fromDay, -400);
  const rows = await db
    .selectFrom("checkin_records")
    .select("day")
    .where("user_id", "=", userId)
    .where("day", ">=", from)
    .where("day", "<=", fromDay)
    .orderBy("day", "desc")
    .execute();

  const days = new Set(rows.map((row) => row.day));
  if (!days.has(fromDay)) return 0;

  let streak = 0;
  let cursor = fromDay;
  while (days.has(cursor)) {
    streak += 1;
    cursor = shiftDayKey(cursor, -1);
  }
  return streak;
}

/**
 * 今日签到状态。
 *
 * 返回 `today_reward` 与 `next_reward`：前者是今天签到能拿（或已拿）的，
 * 后者用于「明天再来会更多」的提示，帮助形成连续签到。
 */
export async function checkinStatusFor(
  db: Db,
  userId: number,
  options: { now?: number } = {},
): Promise<CheckinStatus> {
  const now = options.now ?? Date.now();
  const { policy } = await loadCheckinPolicy(db);
  const today = dayKeyOf(now, policy.timezone_offset_minutes);
  const yesterday = shiftDayKey(today, -1);

  const todayRecord = await recordOf(db, userId, today);
  const streakBeforeToday = await countStreak(db, userId, yesterday);

  const checkedInToday = todayRecord !== undefined;
  const streak = checkedInToday ? await countStreak(db, userId, today) : streakBeforeToday;

  const todayReward = checkedInToday
    ? Number(todayRecord!.reward) + Number(todayRecord!.streak_bonus)
    : rewardForStreak(policy, streakBeforeToday + 1) + streakBonusFor(policy, streakBeforeToday + 1);

  const tomorrowStreak = checkedInToday ? streak + 1 : streakBeforeToday + 1;
  const nextReward =
    rewardForStreak(policy, tomorrowStreak + (checkedInToday ? 0 : 1)) +
    streakBonusFor(policy, tomorrowStreak + (checkedInToday ? 0 : 1));

  // 最近 30 天记录，供前端画日历
  const from = shiftDayKey(today, -29);
  const recentRows = await db
    .selectFrom("checkin_records")
    .select(["day", "reward", "streak_bonus"])
    .where("user_id", "=", userId)
    .where("day", ">=", from)
    .where("day", "<=", today)
    .orderBy("day", "asc")
    .execute();

  return {
    enabled: policy.enabled,
    checked_in_today: checkedInToday,
    streak,
    today_reward: todayReward,
    next_reward: nextReward,
    recent_days: recentRows.map((row) => ({
      date: row.day,
      reward: Number(row.reward) + Number(row.streak_bonus),
    })),
    makeup: {
      available: policy.makeup_price > 0,
      price: policy.makeup_price,
    },
  };
}

/* ============================ 签到 ============================ */

export type CheckinResult = {
  reward: number;
  streak: number;
  balance: number;
  streak_bonus: number;
};

/**
 * 执行今日签到。
 *
 * 幂等：今天已签到会抛 409，而不是重复发奖励。
 * 发奖励、写记录、写账本在同一事务内。
 */
export async function performCheckin(
  db: Db,
  userId: number,
  options: { now?: number } = {},
): Promise<CheckinResult> {
  const now = options.now ?? Date.now();
  const { policy } = await loadCheckinPolicy(db);

  if (!policy.enabled) {
    throw new HttpProblem(403, "checkin_disabled", "签到功能未开启");
  }

  const today = dayKeyOf(now, policy.timezone_offset_minutes);
  const yesterday = shiftDayKey(today, -1);

  return db.transaction().execute(async (trx) => {
    const existing = await recordOf(trx as unknown as Db, userId, today);
    if (existing) {
      throw new HttpProblem(409, "already_checked_in", "今天已经签到过了");
    }

    const streakBefore = await countStreak(trx as unknown as Db, userId, yesterday);
    const streak = streakBefore + 1;
    const reward = rewardForStreak(policy, streak);
    const bonus = streakBonusFor(policy, streak);
    const total = reward + bonus;

    // 账号冻结期间不允许签到领奖（与兑换一致）。
    const user = await trx
      .selectFrom("users")
      .select(["id", "bonus", "bonus_frozen_until", "status"])
      .where("id", "=", userId)
      .executeTakeFirst();
    if (!user) throw new HttpProblem(404, "user_not_found", "账号不存在");
    if (user.status !== "active" && user.status !== "suspended") {
      throw new HttpProblem(403, "account_unavailable", "账号当前不可用");
    }
    if (user.bonus_frozen_until !== null && Number(user.bonus_frozen_until) > now) {
      throw new HttpProblem(403, "bonus_frozen", "收益冻结期间不能签到领奖");
    }

    const balance = Number(user.bonus) + total;

    try {
      await trx
        .insertInto("checkin_records")
        .values({
          user_id: userId,
          day: today,
          reward,
          streak,
          streak_bonus: bonus,
          makeup: 0,
          created_at: now,
        })
        .execute();
    } catch (error) {
      // 并发下唯一索引兜底：另一个请求已经签过。
      const message = error instanceof Error ? error.message : String(error);
      if (/unique|duplicate/i.test(message)) {
        throw new HttpProblem(409, "already_checked_in", "今天已经签到过了");
      }
      throw error;
    }

    await trx.updateTable("users").set({ bonus: balance }).where("id", "=", userId).execute();

    await trx
      .insertInto("bonus_ledger")
      .values({
        user_id: userId,
        kind: "checkin",
        delta: total,
        balance_after: balance,
        ref_type: "checkin",
        ref_id: today,
        note: bonus > 0 ? `连续 ${String(streak)} 天（含阶梯奖励 ${String(bonus)}）` : `连续 ${String(streak)} 天`,
        created_at: now,
      })
      .execute();

    return { reward, streak, balance, streak_bonus: bonus };
  });
}

/**
 * 补签。
 *
 * 只能补「今天之前、最近 30 天内、且没有记录」的日期。
 * 补签按当时应有的连续天数计算奖励，并从余额扣除补签费用。
 */
export async function performMakeup(
  db: Db,
  userId: number,
  day: string,
  options: { now?: number } = {},
): Promise<CheckinResult> {
  const now = options.now ?? Date.now();
  const { policy } = await loadCheckinPolicy(db);

  if (!policy.enabled) throw new HttpProblem(403, "checkin_disabled", "签到功能未开启");
  if (policy.makeup_price <= 0) throw new HttpProblem(403, "makeup_disabled", "补签未开启");

  const today = dayKeyOf(now, policy.timezone_offset_minutes);
  if (day >= today) throw new HttpProblem(400, "invalid_makeup_day", "只能补签今天之前的日期");

  const earliest = shiftDayKey(today, -30);
  if (day < earliest) throw new HttpProblem(400, "makeup_too_old", "只能补签最近 30 天");

  return db.transaction().execute(async (trx) => {
    const existing = await recordOf(trx as unknown as Db, userId, day);
    if (existing) throw new HttpProblem(409, "already_checked_in", "该日期已有签到记录");

    // 补签当天的连续天数 = 前一天连续数 + 1
    const streakBefore = await countStreak(trx as unknown as Db, userId, shiftDayKey(day, -1));
    const streak = streakBefore + 1;
    const reward = rewardForStreak(policy, streak);
    const bonus = streakBonusFor(policy, streak);

    const user = await trx
      .selectFrom("users")
      .select(["id", "bonus", "bonus_frozen_until", "status"])
      .where("id", "=", userId)
      .executeTakeFirst();
    if (!user) throw new HttpProblem(404, "user_not_found", "账号不存在");
    if (user.status !== "active" && user.status !== "suspended") {
      throw new HttpProblem(403, "account_unavailable", "账号当前不可用");
    }
    if (user.bonus_frozen_until !== null && Number(user.bonus_frozen_until) > now) {
      throw new HttpProblem(403, "bonus_frozen", "收益冻结期间不能补签");
    }

    const current = Number(user.bonus);
    if (current < policy.makeup_price) {
      throw new HttpProblem(400, "insufficient_bonus", "魔力值不足以支付补签费用");
    }

    const balance = current - policy.makeup_price + reward + bonus;

    try {
      await trx
        .insertInto("checkin_records")
        .values({
          user_id: userId,
          day,
          reward,
          streak,
          streak_bonus: bonus,
          makeup: 1,
          created_at: now,
        })
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/unique|duplicate/i.test(message)) {
        throw new HttpProblem(409, "already_checked_in", "该日期已有签到记录");
      }
      throw error;
    }

    await trx.updateTable("users").set({ bonus: balance }).where("id", "=", userId).execute();

    // 两条账本：一条扣补签费，一条发签到奖励，便于审计区分。
    await trx
      .insertInto("bonus_ledger")
      .values([
        {
          user_id: userId,
          kind: "checkin_makeup_fee",
          delta: -policy.makeup_price,
          balance_after: current - policy.makeup_price,
          ref_type: "checkin",
          ref_id: day,
          note: `补签 ${day}`,
          created_at: now,
        },
        {
          user_id: userId,
          kind: "checkin",
          delta: reward + bonus,
          balance_after: balance,
          ref_type: "checkin",
          ref_id: day,
          note: `补签奖励（连续 ${String(streak)} 天）`,
          created_at: now,
        },
      ])
      .execute();

    return { reward: reward + bonus, streak, balance, streak_bonus: bonus };
  });
}
