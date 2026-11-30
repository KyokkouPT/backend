import type { Db } from "../db/db.js";
import { computePermissions, type ClassRow } from "./classes.js";
import type { FormulaContext, FormulaTorrent, FormulaUserMetrics } from "./bonus-formula.js";

export type BonusUserContext = FormulaContext & {
  id: number;
  username: string;
  status: string;
  frozenUntil: number | null;
};

type UserBatchRow = {
  id: number;
  username: string;
  status: string;
  class_id: number | null;
  uploaded: number;
  downloaded: number;
  bonus: number;
  created_at: number;
  bonus_frozen_until: number | null;
};

type OverrideBatchRow = {
  user_id: number;
  permission: string;
  effect: "grant" | "deny";
  expires_at: number | null;
};

function userMetrics(user: UserBatchRow, isDonor: boolean, now: number): FormulaUserMetrics {
  return {
    seeders: 0,
    totalGb: 0,
    totalBytes: 0,
    avgSizeGb: 0,
    uploaded: Number(user.uploaded),
    downloaded: Number(user.downloaded),
    ratio: Number(user.downloaded) > 0 ? Number(user.uploaded) / Number(user.downloaded) : 0,
    ageDays: Math.max(0, Math.floor((now - Number(user.created_at)) / 86_400_000)),
    bonus: Number(user.bonus),
    isDonor,
    hour: new Date(now).getHours(),
    dayOfWeek: new Date(now).getDay(),
    userId: Number(user.id),
    // 由调用方批量填充（要额外两次聚合查询，不能放在单用户构造里）。
    haremCount: 0,
    haremSeeding: 0,
    claimCount: 0,
  };
}

/**
 * 批量构建公式上下文：用户、做种种子、捐赠身份。
 * 调用方传入一批用户 id，避免在用户循环里逐条查库。
 */
export async function loadBonusContexts(
  db: Db,
  userIds: number[],
  now = Date.now(),
): Promise<Map<number, BonusUserContext>> {
  const output = new Map<number, BonusUserContext>();
  if (userIds.length === 0) return output;

  const [users, torrentRows, overrideRows, classRows, haremRows, haremSeedingRows, claimRows] = await Promise.all([
    db
      .selectFrom("users")
      .select([
        "id",
        "username",
        "status",
        "class_id",
        "uploaded",
        "downloaded",
        "bonus",
        "created_at",
        "bonus_frozen_until",
      ])
      .where("id", "in", userIds)
      .where("status", "=", "active")
      .execute(),
    db
      .selectFrom("snatches as sn")
      .innerJoin("torrents as t", "t.id", "sn.torrent_id")
      .select([
        "sn.user_id as user_id",
        "t.id as id",
        "t.size as size",
        "t.created_at as created_at",
        "t.seeders as seeders",
        "t.zero_bonus as zero_bonus",
        "t.promo as promo",
      ])
      .where("sn.user_id", "in", userIds)
      .where("sn.status", "=", "seeding")
      .where("t.status", "=", "approved")
      .where("t.deleted_at", "is", null)
      .execute(),
    db
      .selectFrom("user_permission_overrides")
      .select(["user_id", "permission", "effect", "expires_at"])
      .where("user_id", "in", userIds)
      .execute(),
    db.selectFrom("classes").selectAll().execute(),
    // 后宫总数：我邀请来、且仍然 active 的用户。
    db
      .selectFrom("users")
      .select(["invited_by as inviter", (eb) => eb.fn.countAll<number>().as("count")])
      .where("invited_by", "in", userIds)
      .where("status", "=", "active")
      .groupBy("invited_by")
      .execute(),
    // 后宫加成只算「邀请来的人正在保种」的那部分，避免空号也吃加成。
    db
      .selectFrom("users as u")
      .innerJoin("snatches as sn", "sn.user_id", "u.id")
      .select(["u.invited_by as inviter", (eb) => eb.fn.count<number>("u.id").distinct().as("count")])
      .where("u.invited_by", "in", userIds)
      .where("u.status", "=", "active")
      .where("sn.status", "=", "seeding")
      .groupBy("u.invited_by")
      .execute(),
    // 认领中的任务数：把倍率交给公式，不在这里硬编码。
    db
      .selectFrom("claims")
      .select(["user_id", (eb) => eb.fn.countAll<number>().as("count")])
      .where("user_id", "in", userIds)
      .where("status", "=", "active")
      .groupBy("user_id")
      .execute(),
  ]);

  const claimCountBy = new Map(claimRows.map((row) => [Number(row.user_id), Number(row.count)]));

  const haremCountBy = new Map(
    haremRows
      .filter((row) => row.inviter !== null)
      .map((row) => [Number(row.inviter), Number(row.count)]),
  );
  const haremSeedingBy = new Map(
    haremSeedingRows
      .filter((row) => row.inviter !== null)
      .map((row) => [Number(row.inviter), Number(row.count)]),
  );

  const classById = new Map<number, ClassRow>(classRows.map((row) => [Number(row.id), row]));
  const overridesByUser = new Map<number, OverrideBatchRow[]>();
  for (const row of overrideRows) {
    const list = overridesByUser.get(Number(row.user_id)) ?? [];
    list.push(row as OverrideBatchRow);
    overridesByUser.set(Number(row.user_id), list);
  }

  const torrentsByUser = new Map<number, FormulaTorrent[]>();
  for (const row of torrentRows) {
    const created = Number(row.created_at);
    const ageDays = Math.max(0, (now - created) / 86_400_000);
    const list = torrentsByUser.get(Number(row.user_id)) ?? [];
    list.push({
      id: Number(row.id),
      sizeBytes: Number(row.size),
      ageWeeks: ageDays / 7,
      ageDays,
      seeders: Number(row.seeders),
      zeroBonus: Number(row.zero_bonus) === 1,
      promo: row.promo,
    });
    torrentsByUser.set(Number(row.user_id), list);
  }

  for (const user of users) {
    const id = Number(user.id);
    const classRow = user.class_id === null ? null : (classById.get(Number(user.class_id)) ?? null);
    const overrides = (overridesByUser.get(id) ?? []).map((row) => ({
      ...row,
      expires_at: row.expires_at === null ? null : Number(row.expires_at),
    }));
    const permissions = computePermissions(classRow, overrides, now);
    const userTorrents = torrentsByUser.get(id) ?? [];
    const totalBytes = userTorrents.reduce((sum, item) => sum + item.sizeBytes, 0);
    const metrics = userMetrics(user, permissions.includes("user.donor"), now);
    metrics.seeders = userTorrents.length;
    metrics.totalBytes = totalBytes;
    metrics.totalGb = totalBytes / 1024 ** 3;
    metrics.avgSizeGb = userTorrents.length > 0 ? metrics.totalGb / userTorrents.length : 0;
    metrics.haremCount = haremCountBy.get(id) ?? 0;
    metrics.haremSeeding = haremSeedingBy.get(id) ?? 0;
    metrics.claimCount = claimCountBy.get(id) ?? 0;
    output.set(id, {
      id,
      username: user.username,
      status: user.status,
      frozenUntil:
        user.bonus_frozen_until === null ? null : Number(user.bonus_frozen_until),
      user: metrics,
      torrents: userTorrents,
    });
  }

  return output;
}
