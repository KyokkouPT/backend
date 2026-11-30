import type { ClaimItem, ClaimProgress } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { HttpProblem, badRequest, conflict, forbidden, notFound } from "./problem.js";

/**
 * 种子认领（保种任务）。
 *
 * 规则见迁移 062 的注释。这里只强调两个实现要点：
 *
 * 1. **进度用基线差值算**（`user.seedtime - seed_time_begin`、
 *    `snatch.uploaded - uploaded_begin`），不在 announce 里累加。
 *    差值天然幂等：重复结算、进程重启、多次 announce 都不会重复计数。
 * 2. **处罚与退款都写账本**（`bonus_ledger`），和购买/悬赏一个口径，
 *    用户查魔力流水时能看到"认领未达标 -600"。
 */

export type ClaimsPolicy = {
  enabled: boolean;
  ttl_days: number;
  max_per_user: number;
  max_per_torrent: number;
  standard_seed_hours: number;
  standard_uploaded_times: number;
  give_up_deduct: number;
  unreached_deduct: number;
};

/** 认领时需要的最小上下文，避免把整个 settings 传进来。 */
export type ClaimContext = {
  policy: ClaimsPolicy;
};

const DAY_MS = 86_400_000;

async function deductBonus(
  db: Db,
  input: { userId: number; amount: number; reason: string; claimId: number; now: number },
): Promise<number> {
  if (input.amount <= 0) return 0;

  return db.transaction().execute(async (trx) => {
    const user = await trx
      .selectFrom("users")
      .select("bonus")
      .where("id", "=", input.userId)
      .executeTakeFirstOrThrow();

    // 余额不足就扣到 0，不允许出现负魔力 —— 负余额会让后续所有扣费逻辑都要加特判。
    const balance = Number(user.bonus);
    const actual = Math.min(balance, input.amount);
    if (actual === 0) return 0;

    const next = balance - actual;
    await trx.updateTable("users").set({ bonus: next }).where("id", "=", input.userId).execute();
    await trx
      .insertInto("bonus_ledger")
      .values({
        user_id: input.userId,
        kind: "claim_deduct",
        delta: -actual,
        balance_after: next,
        ref_type: "claim",
        ref_id: String(input.claimId),
        note: input.reason.slice(0, 100),
        created_at: input.now,
      })
      .execute();

    return actual;
  });
}

/** 计算某条认领的当前进度。 */
export async function claimProgress(
  db: Db,
  claim: { id: number; user_id: number; torrent_id: number; seed_time_begin: number; uploaded_begin: number },
  policy: ClaimsPolicy,
): Promise<ClaimProgress> {
  const [user, snatch, torrent] = await Promise.all([
    db.selectFrom("users").select("seedtime").where("id", "=", claim.user_id).executeTakeFirst(),
    db
      .selectFrom("snatches")
      .select("uploaded")
      .where("user_id", "=", claim.user_id)
      .where("torrent_id", "=", claim.torrent_id)
      .executeTakeFirst(),
    db.selectFrom("torrents").select("size").where("id", "=", claim.torrent_id).executeTakeFirst(),
  ]);

  const seededSeconds = Math.max(0, Number(user?.seedtime ?? 0) - Number(claim.seed_time_begin));
  const uploadedBytes = Math.max(0, Number(snatch?.uploaded ?? 0) - Number(claim.uploaded_begin));
  const requiredSeconds = policy.standard_seed_hours * 3600;
  const requiredBytes = Math.floor(Number(torrent?.size ?? 0) * policy.standard_uploaded_times);

  return {
    seeded_seconds: seededSeconds,
    uploaded_bytes: uploadedBytes,
    required_seconds: requiredSeconds,
    required_bytes: requiredBytes,
    // 两者满足其一即算达标（与 NexusPHP 的 OR 语义一致）。
    reached: seededSeconds >= requiredSeconds || (requiredBytes > 0 && uploadedBytes >= requiredBytes),
  };
}

/** 发起认领。 */
export async function createClaim(
  db: Db,
  input: { userId: number; torrentId: number; policy: ClaimsPolicy; now?: number },
): Promise<number> {
  const now = input.now ?? Date.now();
  if (!input.policy.enabled) {
    throw new HttpProblem(403, "claim_disabled", "站点当前未开启认领");
  }

  const torrent = await db
    .selectFrom("torrents")
    .select(["id", "seeders", "size"])
    .where("id", "=", input.torrentId)
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!torrent) throw notFound("torrent_not_found", "种子不存在");

  // 只允许认领"没人做种"的种子：有人保种就没必要占用一个任务名额。
  if (Number(torrent.seeders) > 0) {
    throw badRequest("claim_has_seeders", "该种子已有做种者，无需认领");
  }

  const [mine, perTorrent, existing] = await Promise.all([
    db
      .selectFrom("claims")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("user_id", "=", input.userId)
      .where("status", "=", "active")
      .executeTakeFirst(),
    db
      .selectFrom("claims")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("torrent_id", "=", input.torrentId)
      .where("status", "=", "active")
      .executeTakeFirst(),
    db
      .selectFrom("claims")
      .select("id")
      .where("user_id", "=", input.userId)
      .where("torrent_id", "=", input.torrentId)
      .where("status", "=", "active")
      .executeTakeFirst(),
  ]);

  if (existing) throw conflict("claim_exists", "你已经认领了这颗种子");
  if (Number(mine?.count ?? 0) >= input.policy.max_per_user) {
    throw badRequest("claim_user_limit", `最多同时认领 ${String(input.policy.max_per_user)} 个种子`);
  }
  if (Number(perTorrent?.count ?? 0) >= input.policy.max_per_torrent) {
    throw badRequest("claim_torrent_limit", "该种子认领人数已满");
  }

  const [user, snatch] = await Promise.all([
    db.selectFrom("users").select("seedtime").where("id", "=", input.userId).executeTakeFirstOrThrow(),
    db
      .selectFrom("snatches")
      .select("uploaded")
      .where("user_id", "=", input.userId)
      .where("torrent_id", "=", input.torrentId)
      .executeTakeFirst(),
  ]);

  const inserted = await db
    .insertInto("claims")
    .values({
      user_id: input.userId,
      torrent_id: input.torrentId,
      status: "active",
      seed_time_begin: Number(user.seedtime),
      uploaded_begin: Number(snatch?.uploaded ?? 0),
      expires_at: now + input.policy.ttl_days * DAY_MS,
      resolved_at: null,
      created_at: now,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  return Number(inserted.id);
}

/** 主动放弃：立刻结算并扣费（比到期未达标轻，鼓励早说，好让别人接手）。 */
export async function giveUpClaim(
  db: Db,
  input: { claimId: number; userId: number; policy: ClaimsPolicy; now?: number },
): Promise<{ deducted: number }> {
  const now = input.now ?? Date.now();
  const claim = await db
    .selectFrom("claims")
    .selectAll()
    .where("id", "=", input.claimId)
    .executeTakeFirst();
  if (!claim) throw notFound("claim_not_found", "认领不存在");
  if (Number(claim.user_id) !== input.userId) throw forbidden("claim_not_owner", "只能放弃自己的认领");
  if (claim.status !== "active") throw badRequest("claim_not_active", "该认领已结束");

  const progress = await claimProgress(db, claim, input.policy);
  const status = progress.reached ? "reached" : "given_up";

  await db
    .updateTable("claims")
    .set({ status, resolved_at: now })
    .where("id", "=", input.claimId)
    .where("status", "=", "active")
    .execute();

  // 已经达标就别罚了：直接按 reached 处理。
  const deducted = progress.reached
    ? 0
    : await deductBonus(db, {
        userId: input.userId,
        amount: input.policy.give_up_deduct,
        reason: "放弃认领",
        claimId: input.claimId,
        now,
      });

  return { deducted };
}

/**
 * 到期结算（定时任务）。
 *
 * 幂等：只处理 `status = active` 且 `expires_at <= now` 的记录，
 * 条件更新保证重复跑不会二次扣费。
 */
export async function settleClaims(
  db: Db,
  input: { policy: ClaimsPolicy; now?: number },
): Promise<{ reached: number; unreached: number; deducted: number }> {
  const now = input.now ?? Date.now();
  const due = await db
    .selectFrom("claims")
    .selectAll()
    .where("status", "=", "active")
    .where("expires_at", "<=", now)
    .limit(500)
    .execute();

  let reached = 0;
  let unreached = 0;
  let deducted = 0;

  for (const claim of due) {
    const progress = await claimProgress(db, claim, input.policy);
    const status = progress.reached ? "reached" : "unreached";

    const updated = await db
      .updateTable("claims")
      .set({ status, resolved_at: now })
      .where("id", "=", claim.id)
      .where("status", "=", "active")
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows ?? 0) === 0) continue;

    if (progress.reached) {
      reached += 1;
      continue;
    }

    unreached += 1;
    deducted += await deductBonus(db, {
      userId: Number(claim.user_id),
      amount: input.policy.unreached_deduct,
      reason: "认领到期未达标",
      claimId: Number(claim.id),
      now,
    });
  }

  return { reached, unreached, deducted };
}

/** 我的认领列表（含进度，供页面直接展示）。 */
export async function listMyClaims(
  db: Db,
  userId: number,
  policy: ClaimsPolicy,
): Promise<ClaimItem[]> {
  const rows = await db
    .selectFrom("claims as c")
    .innerJoin("torrents as t", "t.id", "c.torrent_id")
    .select([
      "c.id as id",
      "c.torrent_id as torrent_id",
      "c.status as status",
      "c.expires_at as expires_at",
      "c.resolved_at as resolved_at",
      "c.created_at as created_at",
      "c.seed_time_begin as seed_time_begin",
      "c.uploaded_begin as uploaded_begin",
      "t.name as name",
      "t.size as size",
    ])
    .where("c.user_id", "=", userId)
    .orderBy("c.status", "asc")
    .orderBy("c.expires_at", "asc")
    .limit(200)
    .execute();

  const items: ClaimItem[] = [];
  for (const row of rows) {
    const progress = await claimProgress(
      db,
      {
        id: Number(row.id),
        user_id: userId,
        torrent_id: Number(row.torrent_id),
        seed_time_begin: Number(row.seed_time_begin),
        uploaded_begin: Number(row.uploaded_begin),
      },
      policy,
    );

    items.push({
      id: Number(row.id),
      torrent_id: Number(row.torrent_id),
      torrent_name: row.name,
      torrent_size: Number(row.size),
      status: row.status as ClaimItem["status"],
      expires_at: Number(row.expires_at),
      resolved_at: row.resolved_at === null ? null : Number(row.resolved_at),
      created_at: Number(row.created_at),
      progress,
    });
  }

  return items;
}

/** 当前用户是否已认领这颗种子（种子详情页用来切换按钮文案）。 */
export async function activeClaimOf(
  db: Db,
  input: { userId: number; torrentId: number },
): Promise<{ id: number; expires_at: number } | null> {
  const row = await db
    .selectFrom("claims")
    .select(["id", "expires_at"])
    .where("user_id", "=", input.userId)
    .where("torrent_id", "=", input.torrentId)
    .where("status", "=", "active")
    .executeTakeFirst();

  return row === undefined ? null : { id: Number(row.id), expires_at: Number(row.expires_at) };
}
