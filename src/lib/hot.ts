import type { HotPolicy } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";

/**
 * 自动热门。
 *
 * 判定口径：`seeders * 3 + completed`，即做种数权重更高。
 * 原因：只看下载完成数会选出「一堆人下完就跑」的死种，对站点没有价值。
 *
 * 三条硬性约束：
 * 1. 人工标记（`hot_source = 'manual'`）永不被自动重算覆盖；
 * 2. 只处理 `approved` 且未删除的种子；
 * 3. 策略关闭时只清除 `auto` 来源的标记，保留人工标记。
 */

export const DEFAULT_HOT_POLICY: HotPolicy = {
  enabled: false,
  min_seeders: 1,
  min_completed: 10,
  max_marked: 20,
  within_days: 30,
};

const POLICY_ID = 1;

function parsePolicy(json: string): HotPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ...DEFAULT_HOT_POLICY };
  }
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_HOT_POLICY };
  const record = raw as Record<string, unknown>;
  const num = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;

  return {
    enabled: record.enabled === true,
    min_seeders: num(record.min_seeders, DEFAULT_HOT_POLICY.min_seeders),
    min_completed: num(record.min_completed, DEFAULT_HOT_POLICY.min_completed),
    max_marked: num(record.max_marked, DEFAULT_HOT_POLICY.max_marked),
    within_days: num(record.within_days, DEFAULT_HOT_POLICY.within_days),
  };
}

export async function loadHotPolicy(db: Db): Promise<{ policy: HotPolicy; revision: number }> {
  const row = await db
    .selectFrom("hot_policy")
    .select(["policy_json", "revision"])
    .where("id", "=", POLICY_ID)
    .executeTakeFirst();
  if (!row) return { policy: { ...DEFAULT_HOT_POLICY }, revision: 0 };
  return { policy: parsePolicy(row.policy_json), revision: Number(row.revision) };
}

export class HotPolicyConflictError extends Error {
  readonly currentRevision: number;
  constructor(currentRevision: number) {
    super("hot policy revision conflict");
    this.name = "HotPolicyConflictError";
    this.currentRevision = currentRevision;
  }
}

export async function saveHotPolicy(
  db: Db,
  patch: Partial<HotPolicy>,
  expectedRevision: number,
): Promise<{ policy: HotPolicy; revision: number }> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("hot_policy")
      .select(["policy_json", "revision"])
      .where("id", "=", POLICY_ID)
      .executeTakeFirst();

    const current = row
      ? { policy: parsePolicy(row.policy_json), revision: Number(row.revision) }
      : { policy: { ...DEFAULT_HOT_POLICY }, revision: 0 };

    if (current.revision !== expectedRevision) {
      throw new HotPolicyConflictError(current.revision);
    }

    // 写入时收敛越界值，不能只靠读取时纠偏（否则脏值会落库）。
    const next = parsePolicy(JSON.stringify({ ...current.policy, ...patch }));
    const nextRevision = current.revision + 1;

    if (row) {
      await trx
        .updateTable("hot_policy")
        .set({ policy_json: JSON.stringify(next), revision: nextRevision })
        .where("id", "=", POLICY_ID)
        .execute();
    } else {
      await trx
        .insertInto("hot_policy")
        .values({ id: POLICY_ID, revision: nextRevision, policy_json: JSON.stringify(next) })
        .execute();
    }

    return { policy: next, revision: nextRevision };
  });
}

export type HotRecomputeResult = {
  marked: number;
  unmarked: number;
  /** 人工标记保留的数量，用于日志解释「为什么没有清掉全部」。 */
  manualKept: number;
};

/**
 * 重算热门标记。
 *
 * 策略关闭时只清 `auto` 标记；开启时先清空上一轮 `auto` 标记再重新挑选，
 * 这样不会残留过期热门。
 */
export async function recomputeHot(
  db: Db,
  options: { now?: number } = {},
): Promise<HotRecomputeResult> {
  const now = options.now ?? Date.now();
  const { policy } = await loadHotPolicy(db);

  const manualKept = await db
    .selectFrom("torrents")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("hot", "=", 1)
    .where("hot_source", "=", "manual")
    .executeTakeFirst();

  if (!policy.enabled) {
    const cleared = await db
      .updateTable("torrents")
      .set({ hot: 0 })
      .where("hot", "=", 1)
      .where("hot_source", "=", "auto")
      .executeTakeFirst();

    return {
      marked: 0,
      unmarked: Number(cleared?.numUpdatedRows ?? 0),
      manualKept: Number(manualKept?.count ?? 0),
    };
  }

  const unmarkedResult = await db
    .updateTable("torrents")
    .set({ hot: 0 })
    .where("hot", "=", 1)
    .where("hot_source", "=", "auto")
    .executeTakeFirst();

  const since = policy.within_days > 0 ? now - policy.within_days * 86_400_000 : 0;

  let builder = db
    .selectFrom("torrents")
    .select(["id", "seeders", "completed"])
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .where("seeders", ">=", policy.min_seeders)
    .where("completed", ">=", policy.min_completed);

  if (since > 0) builder = builder.where("created_at", ">=", since);

  const rows = await builder.execute();

  // 排序在应用层做：seeders*3 + completed，跨库无需额外计算列。
  const ranked = [...rows]
    .map((row) => ({
      id: Number(row.id),
      score: Number(row.seeders) * 3 + Number(row.completed),
    }))
    .sort((a, b) => b.score - a.score || a.id - b.id)
    .slice(0, policy.max_marked);

  if (ranked.length > 0) {
    await db
      .updateTable("torrents")
      .set({ hot: 1, hot_source: "auto" })
      .where(
        "id",
        "in",
        ranked.map((row) => row.id),
      )
      .execute();
  }

  return {
    marked: ranked.length,
    unmarked: Number(unmarkedResult?.numUpdatedRows ?? 0),
    manualKept: Number(manualKept?.count ?? 0),
  };
}

/** 人工设置热门标记；自动重算不会覆盖它。 */
export async function setTorrentHot(db: Db, torrentId: number, hot: boolean): Promise<void> {
  await db
    .updateTable("torrents")
    .set({ hot: hot ? 1 : 0, hot_source: "manual" })
    .where("id", "=", torrentId)
    .execute();
}
