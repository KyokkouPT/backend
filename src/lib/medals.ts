import type { Medal, MedalPolicy, UserMedal } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { HttpProblem } from "../lib/problem.js";

/**
 * 勋章。
 *
 * 设计要点：
 * 1. 同一勋章不重复持有（`user_medals` 唯一索引）。重复发放按「续期」处理，
 *    不插新行 —— 否则佩戴状态与过期时间会有多份真相。
 * 2. 只有**佩戴中且未过期**的勋章参与魔力加成，佩戴数量受 `max_wear` 限制。
 * 3. 加成用**乘数相乘**而不是相加：两个 1.1 倍等于 1.21 倍，
 *    与站内促销/等级的倍率语义一致。
 */

export const DEFAULT_MEDAL_POLICY: MedalPolicy = { enabled: false, max_wear: 3 };

const POLICY_ID = 1;

function parsePolicy(json: string): MedalPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ...DEFAULT_MEDAL_POLICY };
  }
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_MEDAL_POLICY };
  const record = raw as Record<string, unknown>;
  const maxWear =
    typeof record.max_wear === "number" && Number.isFinite(record.max_wear)
      ? Math.min(20, Math.max(1, Math.trunc(record.max_wear)))
      : DEFAULT_MEDAL_POLICY.max_wear;

  return { enabled: record.enabled === true, max_wear: maxWear };
}

export async function loadMedalPolicy(
  db: Db,
): Promise<{ policy: MedalPolicy; revision: number }> {
  const row = await db
    .selectFrom("medal_policy")
    .select(["policy_json", "revision"])
    .where("id", "=", POLICY_ID)
    .executeTakeFirst();
  if (!row) return { policy: { ...DEFAULT_MEDAL_POLICY }, revision: 0 };
  return { policy: parsePolicy(row.policy_json), revision: Number(row.revision) };
}

export class MedalPolicyConflictError extends Error {
  readonly currentRevision: number;
  constructor(currentRevision: number) {
    super("medal policy revision conflict");
    this.name = "MedalPolicyConflictError";
    this.currentRevision = currentRevision;
  }
}

export async function saveMedalPolicy(
  db: Db,
  patch: Partial<MedalPolicy>,
  expectedRevision: number,
): Promise<{ policy: MedalPolicy; revision: number }> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("medal_policy")
      .select(["policy_json", "revision"])
      .where("id", "=", POLICY_ID)
      .executeTakeFirst();

    const current = row
      ? { policy: parsePolicy(row.policy_json), revision: Number(row.revision) }
      : { policy: { ...DEFAULT_MEDAL_POLICY }, revision: 0 };

    if (current.revision !== expectedRevision) {
      throw new MedalPolicyConflictError(current.revision);
    }

    // 写入时收敛越界值，与其他策略保持一致。
    const next = parsePolicy(JSON.stringify({ ...current.policy, ...patch }));
    const nextRevision = current.revision + 1;

    if (row) {
      await trx
        .updateTable("medal_policy")
        .set({ policy_json: JSON.stringify(next), revision: nextRevision })
        .where("id", "=", POLICY_ID)
        .execute();
    } else {
      await trx
        .insertInto("medal_policy")
        .values({ id: POLICY_ID, revision: nextRevision, policy_json: JSON.stringify(next) })
        .execute();
    }

    return { policy: next, revision: nextRevision };
  });
}

function toMedal(row: {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  color: string | null;
  bonus_multiplier: number;
  duration_days: number;
  enabled: number;
  display_order: number;
}): Medal {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    description: row.description,
    color: row.color,
    bonus_multiplier: Number(row.bonus_multiplier),
    duration_days: Number(row.duration_days),
    enabled: Number(row.enabled) === 1,
    display_order: Number(row.display_order),
  };
}

export async function listMedals(db: Db, options: { onlyEnabled?: boolean } = {}): Promise<Medal[]> {
  let builder = db.selectFrom("medals").selectAll().orderBy("display_order", "asc").orderBy("id", "asc");
  if (options.onlyEnabled) builder = builder.where("enabled", "=", 1);
  const rows = await builder.execute();
  return rows.map(toMedal);
}

/**
 * 用户持有的勋章。
 *
 * 过期记录仍会返回（`expires_at` 在过去），前端可以显示「已过期」；
 * 但加权计算只算未过期的。
 */
export async function listUserMedals(
  db: Db,
  userId: number,
  now = Date.now(),
): Promise<UserMedal[]> {
  const rows = await db
    .selectFrom("user_medals as um")
    .innerJoin("medals as m", "m.id", "um.medal_id")
    .select([
      "m.id as id",
      "m.slug as slug",
      "m.name as name",
      "m.description as description",
      "m.color as color",
      "m.bonus_multiplier as bonus_multiplier",
      "m.duration_days as duration_days",
      "m.enabled as enabled",
      "m.display_order as display_order",
      "um.granted_at as granted_at",
      "um.expires_at as expires_at",
      "um.worn as worn",
      "um.source as source",
    ])
    .where("um.user_id", "=", userId)
    .orderBy("m.display_order", "asc")
    .orderBy("um.granted_at", "asc")
    .execute();

  return rows.map((row) => ({
    medal: {
      ...toMedal(row),
      // 过期与否由 expires_at 表达，enabled 仍反映全局开关。
      enabled: Number(row.enabled) === 1 && (row.expires_at === null || Number(row.expires_at) > now),
    },
    granted_at: Number(row.granted_at),
    expires_at: row.expires_at === null ? null : Number(row.expires_at),
    worn: Number(row.worn) === 1,
    source: row.source,
  }));
}

/**
 * 计算用户的勋章魔力乘数。
 *
 * 只算「佩戴中 + 未过期 + 勋章启用」的条目；没有则返回 1。
 * 策略关闭时恒为 1 —— 关闭意味着整体不生效，而不是保留已发勋章的效果。
 */
export async function medalMultiplier(db: Db, userId: number, now = Date.now()): Promise<number> {
  const { policy } = await loadMedalPolicy(db);
  if (!policy.enabled) return 1;

  const rows = await db
    .selectFrom("user_medals as um")
    .innerJoin("medals as m", "m.id", "um.medal_id")
    .select(["m.bonus_multiplier as bonus_multiplier", "um.expires_at as expires_at"])
    .where("um.user_id", "=", userId)
    .where("um.worn", "=", 1)
    .where("m.enabled", "=", 1)
    .execute();

  let multiplier = 1;
  for (const row of rows) {
    if (row.expires_at !== null && Number(row.expires_at) <= now) continue;
    const value = Number(row.bonus_multiplier);
    if (Number.isFinite(value) && value > 0) multiplier *= value;
  }
  return multiplier;
}

/**
 * 批量版本：一次查出多个用户的乘数，避免结算循环里逐人查库。
 *
 * `runBonusSettlement` 会遍历所有 active 用户，逐条查询会成为瓶颈。
 */
export async function medalMultipliers(
  db: Db,
  userIds: number[],
  now = Date.now(),
): Promise<Map<number, number>> {
  const output = new Map<number, number>();
  for (const id of userIds) output.set(id, 1);
  if (userIds.length === 0) return output;

  const { policy } = await loadMedalPolicy(db);
  if (!policy.enabled) return output;

  const rows = await db
    .selectFrom("user_medals as um")
    .innerJoin("medals as m", "m.id", "um.medal_id")
    .select([
      "um.user_id as user_id",
      "m.bonus_multiplier as bonus_multiplier",
      "um.expires_at as expires_at",
    ])
    .where("um.user_id", "in", userIds)
    .where("um.worn", "=", 1)
    .where("m.enabled", "=", 1)
    .execute();

  for (const row of rows) {
    if (row.expires_at !== null && Number(row.expires_at) <= now) continue;
    const value = Number(row.bonus_multiplier);
    if (!Number.isFinite(value) || value <= 0) continue;
    const key = Number(row.user_id);
    output.set(key, (output.get(key) ?? 1) * value);
  }

  return output;
}

/* ============================ 发放 / 撤销 / 佩戴 ============================ */

export async function createMedal(
  db: Db,
  input: {
    slug: string;
    name: string;
    description?: string;
    color?: string;
    bonus_multiplier: number;
    duration_days: number;
    display_order?: number;
  },
): Promise<Medal> {
  const existing = await db
    .selectFrom("medals")
    .select("id")
    .where("slug", "=", input.slug)
    .executeTakeFirst();
  if (existing) throw new HttpProblem(409, "medal_exists", "勋章标识已存在");

  await db
    .insertInto("medals")
    .values({
      slug: input.slug,
      name: input.name.trim(),
      description: input.description?.trim() || null,
      color: input.color?.trim() || null,
      bonus_multiplier: input.bonus_multiplier,
      duration_days: input.duration_days,
      enabled: 1,
      display_order: input.display_order ?? 0,
      created_at: Date.now(),
    })
    .execute();

  const row = await db.selectFrom("medals").selectAll().where("slug", "=", input.slug).executeTakeFirstOrThrow();
  return toMedal(row);
}

export async function updateMedal(
  db: Db,
  slug: string,
  patch: {
    name?: string;
    description?: string | null;
    color?: string | null;
    bonus_multiplier?: number;
    duration_days?: number;
    enabled?: boolean;
    display_order?: number;
  },
): Promise<Medal> {
  const row = await db.selectFrom("medals").selectAll().where("slug", "=", slug).executeTakeFirst();
  if (!row) throw new HttpProblem(404, "medal_not_found", "勋章不存在");

  const values: Record<string, unknown> = {};
  if (patch.name !== undefined) values.name = patch.name.trim();
  if (patch.description !== undefined) values.description = patch.description?.trim() || null;
  if (patch.color !== undefined) values.color = patch.color?.trim() || null;
  if (patch.bonus_multiplier !== undefined) values.bonus_multiplier = patch.bonus_multiplier;
  if (patch.duration_days !== undefined) values.duration_days = patch.duration_days;
  if (patch.enabled !== undefined) values.enabled = patch.enabled ? 1 : 0;
  if (patch.display_order !== undefined) values.display_order = patch.display_order;

  if (Object.keys(values).length > 0) {
    await db.updateTable("medals").set(values).where("id", "=", row.id).execute();
  }

  const updated = await db.selectFrom("medals").selectAll().where("id", "=", row.id).executeTakeFirstOrThrow();
  return toMedal(updated);
}

/**
 * 发放勋章。
 *
 * 已持有时按「续期」处理：从当前时间重新计算过期时间（取较晚者），
 * 而不是插入第二条 —— 唯一索引会直接拒绝重复插入。
 */
export async function grantMedal(
  db: Db,
  input: {
    userId: number;
    medalSlug: string;
    durationDays?: number;
    note?: string;
    now?: number;
  },
): Promise<{ renewed: boolean }> {
  const now = input.now ?? Date.now();
  const medal = await db
    .selectFrom("medals")
    .selectAll()
    .where("slug", "=", input.medalSlug)
    .executeTakeFirst();
  if (!medal) throw new HttpProblem(404, "medal_not_found", "勋章不存在");

  const days = input.durationDays ?? Number(medal.duration_days);
  const expiresAt = days > 0 ? now + days * 86_400_000 : null;

  const existing = await db
    .selectFrom("user_medals")
    .select(["id", "expires_at", "granted_at"])
    .where("user_id", "=", input.userId)
    .where("medal_id", "=", medal.id)
    .executeTakeFirst();

  if (existing) {
    // 续期：永久（null）优先保留；否则取较晚的过期时间。
    let nextExpires: number | null = expiresAt;
    if (existing.expires_at === null) nextExpires = null;
    else if (expiresAt !== null) nextExpires = Math.max(Number(existing.expires_at), expiresAt);

    await db
      .updateTable("user_medals")
      .set({ expires_at: nextExpires, note: input.note?.trim() || null })
      .where("id", "=", existing.id)
      .execute();

    return { renewed: true };
  }

  await db
    .insertInto("user_medals")
    .values({
      user_id: input.userId,
      medal_id: medal.id,
      granted_at: now,
      expires_at: expiresAt,
      worn: 0,
      source: "staff",
      note: input.note?.trim() || null,
    })
    .execute();

  return { renewed: false };
}

export async function revokeMedal(
  db: Db,
  input: { userId: number; medalSlug: string },
): Promise<void> {
  const medal = await db
    .selectFrom("medals")
    .select("id")
    .where("slug", "=", input.medalSlug)
    .executeTakeFirst();
  if (!medal) throw new HttpProblem(404, "medal_not_found", "勋章不存在");

  const result = await db
    .deleteFrom("user_medals")
    .where("user_id", "=", input.userId)
    .where("medal_id", "=", medal.id)
    .executeTakeFirst();

  if (Number(result?.numDeletedRows ?? 0) === 0) {
    throw new HttpProblem(404, "user_medal_not_found", "该用户没有这枚勋章");
  }
}

/**
 * 佩戴 / 取消佩戴。
 *
 * 佩戴数量受策略 `max_wear` 限制；超出时拒绝并告知当前已佩戴数，
 * 而不是静默替换掉最早的一枚 —— 用户应该明确知道自己换下了什么。
 */
export async function setMedalWorn(
  db: Db,
  input: { userId: number; medalSlug: string; worn: boolean; now?: number },
): Promise<{ worn: boolean; wornCount: number; maxWear: number }> {
  const now = input.now ?? Date.now();
  const { policy } = await loadMedalPolicy(db);
  if (!policy.enabled) throw new HttpProblem(403, "medals_disabled", "勋章功能未开启");

  const medal = await db
    .selectFrom("medals")
    .select(["id", "enabled"])
    .where("slug", "=", input.medalSlug)
    .executeTakeFirst();
  if (!medal) throw new HttpProblem(404, "medal_not_found", "勋章不存在");
  if (Number(medal.enabled) !== 1) throw new HttpProblem(400, "medal_disabled", "该勋章已停用");

  const owned = await db
    .selectFrom("user_medals")
    .select(["id", "expires_at"])
    .where("user_id", "=", input.userId)
    .where("medal_id", "=", medal.id)
    .executeTakeFirst();
  if (!owned) throw new HttpProblem(404, "user_medal_not_found", "你还没有这枚勋章");

  if (input.worn && owned.expires_at !== null && Number(owned.expires_at) <= now) {
    throw new HttpProblem(400, "medal_expired", "该勋章已过期，无法佩戴");
  }

  const wornRows = await db
    .selectFrom("user_medals")
    .select(["id", "medal_id"])
    .where("user_id", "=", input.userId)
    .where("worn", "=", 1)
    .execute();

  const alreadyWorn = wornRows.some((row) => Number(row.medal_id) === Number(medal.id));

  if (input.worn && !alreadyWorn && wornRows.length >= policy.max_wear) {
    throw new HttpProblem(400, "wear_limit_reached", `最多同时佩戴 ${String(policy.max_wear)} 枚勋章`, [
      { path: "medal_slug", message: `已达佩戴上限（${String(policy.max_wear)}）` },
    ]);
  }

  await db
    .updateTable("user_medals")
    .set({ worn: input.worn ? 1 : 0 })
    .where("id", "=", owned.id)
    .execute();

  const wornCount = input.worn
    ? alreadyWorn
      ? wornRows.length
      : wornRows.length + 1
    : wornRows.length - (alreadyWorn ? 1 : 0);

  return { worn: input.worn, wornCount, maxWear: policy.max_wear };
}

/** 清理过期且仍佩戴的勋章：取消佩戴，避免过期后仍占佩戴位。 */
export async function expireWornMedals(db: Db, now = Date.now()): Promise<number> {
  const result = await db
    .updateTable("user_medals")
    .set({ worn: 0 })
    .where("worn", "=", 1)
    .where("expires_at", "is not", null)
    .where("expires_at", "<=", now)
    .executeTakeFirst();

  return Number(result?.numUpdatedRows ?? 0);
}
