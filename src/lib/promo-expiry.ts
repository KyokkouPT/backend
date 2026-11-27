import type { Promo } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { expiredPromoOf, normalizePromo } from "./promo.js";
import { loadPromoPolicy } from "./promo-policy.js";

/**
 * 促销到期自动转换。
 *
 * 单种促销可以带 `promo_ends_at`；到期后按策略的 `expire_promo` 转换
 * （`none` 表示不转换，保持原值）。
 *
 * 为什么不放在 announce 里顺手改：
 * - announce 是热路径，写操作越少越好；
 * - 到期转换需要写审计，放在定时任务里更容易追溯「谁在什么时候被自动改了」。
 *
 * 所以这里由调度器批量处理，announce 只读当前值。
 */

export type PromoExpiryResult = {
  converted: number;
  cleared: number;
};

const BATCH = 200;

/**
 * 处理已到期的促销。
 *
 * 每次调用最多处理 `BATCH` 条，避免一次锁住大批行；未处理完的留给下一轮。
 */
export async function runPromoExpiry(
  db: Db,
  options: { now?: number; limit?: number; actorId?: number | null } = {},
): Promise<PromoExpiryResult> {
  const now = options.now ?? Date.now();
  const limit = options.limit ?? BATCH;
  const { policy } = await loadPromoPolicy(db);
  const expirePromo = expiredPromoOf(policy);

  const rows = await db
    .selectFrom("torrents")
    .select(["id", "promo", "promo_ends_at"])
    .where("promo_ends_at", "is not", null)
    .where("promo_ends_at", "<=", now)
    .where("deleted_at", "is", null)
    .orderBy("promo_ends_at", "asc")
    .limit(limit)
    .execute();

  if (rows.length === 0) return { converted: 0, cleared: 0 };

  let converted = 0;
  let cleared = 0;

  for (const row of rows) {
    const next = expirePromo === null ? null : (expirePromo as Promo);

    // 只改促销相关列；到期时间清空，避免下一轮重复处理。
    const patch: { promo?: string; promo_ends_at: null; promo_source?: string } = {
      promo_ends_at: null,
    };
    if (next !== null) {
      patch.promo = next;
      patch.promo_source = "auto";
    }

    await db.transaction().execute(async (trx) => {
      await trx.updateTable("torrents").set(patch).where("id", "=", row.id).execute();
      await trx
        .insertInto("audit_logs")
        .values({
          actor_id: options.actorId ?? null,
          action: "promo.expire",
          target_type: "torrent",
          target_id: String(row.id),
          detail_json: JSON.stringify({
            before: normalizePromo(row.promo),
            after: next === null ? normalizePromo(row.promo) : next,
            converted: next !== null,
          }),
          ip: null,
          created_at: now,
        })
        .execute();
    });

    if (next !== null) converted += 1;
    else cleared += 1;
  }

  return { converted, cleared };
}

/**
 * 设置单种促销及其到期时间。
 *
 * 到期时间只用于「之后自动转换」，不改变当前生效值。
 */
export async function setTorrentPromo(
  db: Db,
  input: {
    torrentId: number;
    promo: string;
    endsAt?: number | null;
    actorId: number | null;
  },
): Promise<void> {
  await db
    .updateTable("torrents")
    .set({
      promo: input.promo,
      promo_ends_at: input.endsAt ?? null,
      promo_source: "torrent",
    })
    .where("id", "=", input.torrentId)
    .execute();
}
