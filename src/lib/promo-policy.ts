import type { PromoPolicy } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { DEFAULT_PROMO_POLICY } from "./promo.js";

/**
 * 促销策略读写。
 *
 * 与站内其他策略一致：单行表 + `revision` 乐观锁，保存时带当前版本，
 * 冲突返回 409，避免两个管理员同时改覆盖彼此。
 */

const POLICY_ID = 1;

export type LoadedPromoPolicy = {
  policy: PromoPolicy;
  revision: number;
};

function parsePolicy(json: string): PromoPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ...DEFAULT_PROMO_POLICY };
  }
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_PROMO_POLICY };

  // 逐字段兜底：旧版本策略缺少新字段时用默认值补齐，不让整站因一个键缺失而崩。
  const record = raw as Record<string, unknown>;
  const promoValue = (value: unknown, fallback: PromoPolicy["site_promo"]) =>
    typeof value === "string" ? (value as PromoPolicy["site_promo"]) : fallback;

  return {
    site_promo: promoValue(record.site_promo, DEFAULT_PROMO_POLICY.site_promo),
    site_promo_ends_at:
      typeof record.site_promo_ends_at === "number" ? record.site_promo_ends_at : null,
    stack_mode:
      record.stack_mode === "stack" || record.stack_mode === "site_override"
        ? record.stack_mode
        : "best",
    expire_promo: promoValue(record.expire_promo, DEFAULT_PROMO_POLICY.expire_promo),
    random_enabled: record.random_enabled === true,
    random_chance_percent:
      typeof record.random_chance_percent === "number" ? record.random_chance_percent : 0,
    large_torrent_bytes:
      typeof record.large_torrent_bytes === "number" ? record.large_torrent_bytes : 0,
    large_torrent_promo: promoValue(
      record.large_torrent_promo,
      DEFAULT_PROMO_POLICY.large_torrent_promo,
    ),
  };
}

export async function loadPromoPolicy(db: Db): Promise<LoadedPromoPolicy> {
  const row = await db
    .selectFrom("promo_policy")
    .select(["policy_json", "revision"])
    .where("id", "=", POLICY_ID)
    .executeTakeFirst();

  if (!row) return { policy: { ...DEFAULT_PROMO_POLICY }, revision: 0 };
  return { policy: parsePolicy(row.policy_json), revision: Number(row.revision) };
}

export async function savePromoPolicy(
  db: Db,
  patch: Partial<PromoPolicy>,
  expectedRevision: number,
): Promise<LoadedPromoPolicy> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("promo_policy")
      .select(["policy_json", "revision"])
      .where("id", "=", POLICY_ID)
      .executeTakeFirst();

    const current = row
      ? { policy: parsePolicy(row.policy_json), revision: Number(row.revision) }
      : { policy: { ...DEFAULT_PROMO_POLICY }, revision: 0 };

    if (current.revision !== expectedRevision) {
      throw new PromoPolicyConflictError(current.revision);
    }

    // 写入时收敛越界值，不能只靠读取时纠偏（否则脏值会落库）。
    const next = parsePolicy(JSON.stringify({ ...current.policy, ...patch }));
    const nextRevision = current.revision + 1;

    if (row) {
      await trx
        .updateTable("promo_policy")
        .set({ policy_json: JSON.stringify(next), revision: nextRevision })
        .where("id", "=", POLICY_ID)
        .execute();
    } else {
      await trx
        .insertInto("promo_policy")
        .values({ id: POLICY_ID, revision: nextRevision, policy_json: JSON.stringify(next) })
        .execute();
    }

    return { policy: next, revision: nextRevision };
  });
}

export class PromoPolicyConflictError extends Error {
  readonly currentRevision: number;

  constructor(currentRevision: number) {
    super("promo policy revision conflict");
    this.name = "PromoPolicyConflictError";
    this.currentRevision = currentRevision;
  }
}
