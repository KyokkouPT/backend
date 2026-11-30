import type { Db } from "../db/db.js";

/**
 * Tracker 运营设置。
 *
 * 三项都在默认关闭状态：announce 日志写库开销大、死种删除会隐藏内容，
 * 都属于运营决策，不能在升级时悄悄打开。
 */

export type TrackerPolicy = {
  /** 客户端准入模式：off 不检查 / blacklist 命中拒绝 / whitelist 只放行命中。 */
  client_mode: "off" | "blacklist" | "whitelist";
  announce_log_enabled: boolean;
  announce_log_retention_days: number;
  dead_torrent_enabled: boolean;
  dead_after_days: number;
  dead_min_seeders: number;
  dead_action: "mark" | "delete";
};

export const DEFAULT_TRACKER_POLICY: TrackerPolicy = {
  client_mode: "off",
  announce_log_enabled: false,
  announce_log_retention_days: 7,
  dead_torrent_enabled: false,
  dead_after_days: 90,
  dead_min_seeders: 0,
  dead_action: "mark",
};

const SETTINGS_ID = 1;

function parsePolicy(json: string): TrackerPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ...DEFAULT_TRACKER_POLICY };
  }
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_TRACKER_POLICY };
  const record = raw as Record<string, unknown>;
  const num = (value: unknown, fallback: number, min: number, max: number) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(value)));
  };

  return {
    client_mode:
      record.client_mode === "blacklist" || record.client_mode === "whitelist"
        ? record.client_mode
        : "off",
    announce_log_enabled: record.announce_log_enabled === true,
    announce_log_retention_days: num(record.announce_log_retention_days, 7, 1, 90),
    dead_torrent_enabled: record.dead_torrent_enabled === true,
    dead_after_days: num(record.dead_after_days, 90, 1, 3650),
    dead_min_seeders: num(record.dead_min_seeders, 0, 0, 100000),
    dead_action: record.dead_action === "delete" ? "delete" : "mark",
  };
}

export async function loadTrackerPolicy(
  db: Db,
): Promise<{ policy: TrackerPolicy; revision: number }> {
  const row = await db
    .selectFrom("tracker_settings")
    .select(["policy_json", "revision"])
    .where("id", "=", SETTINGS_ID)
    .executeTakeFirst();
  if (!row) return { policy: { ...DEFAULT_TRACKER_POLICY }, revision: 0 };
  return { policy: parsePolicy(row.policy_json), revision: Number(row.revision) };
}

export class TrackerPolicyConflictError extends Error {
  readonly currentRevision: number;
  constructor(currentRevision: number) {
    super("tracker policy revision conflict");
    this.name = "TrackerPolicyConflictError";
    this.currentRevision = currentRevision;
  }
}

export async function saveTrackerPolicy(
  db: Db,
  patch: Partial<TrackerPolicy>,
  expectedRevision: number,
): Promise<{ policy: TrackerPolicy; revision: number }> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("tracker_settings")
      .select(["policy_json", "revision"])
      .where("id", "=", SETTINGS_ID)
      .executeTakeFirst();

    const current = row
      ? { policy: parsePolicy(row.policy_json), revision: Number(row.revision) }
      : { policy: { ...DEFAULT_TRACKER_POLICY }, revision: 0 };

    if (current.revision !== expectedRevision) {
      throw new TrackerPolicyConflictError(current.revision);
    }

    // 写入时就要收敛，不能只依赖读取时纠偏 —— 否则越界值会真的落库，
    // 下次别人改别的字段时又被写回去。
    const next = parsePolicy(JSON.stringify({ ...current.policy, ...patch }));
    const nextRevision = current.revision + 1;

    if (row) {
      await trx
        .updateTable("tracker_settings")
        .set({ policy_json: JSON.stringify(next), revision: nextRevision })
        .where("id", "=", SETTINGS_ID)
        .execute();
    } else {
      await trx
        .insertInto("tracker_settings")
        .values({ id: SETTINGS_ID, revision: nextRevision, policy_json: JSON.stringify(next) })
        .execute();
    }

    return { policy: next, revision: nextRevision };
  });
}

export type DeadTorrentResult = {
  marked: number;
  deleted: number;
};

/**
 * 死种清理。
 *
 * 判定：`seeders = 0`、`leechers <= dead_min_seeders`、且 `created_at` 早于 `dead_after_days`。
 * 只处理 approved 且未删除、未标记的种子。
 *
 * `dead_action = mark` 只打标记（列表上显示「死种」提示，仍可见）；
 * `delete` 走软删除（对外隐藏，可恢复）。
 */
export async function runDeadTorrentCleanup(
  db: Db,
  options: { now?: number; limit?: number } = {},
): Promise<DeadTorrentResult> {
  const now = options.now ?? Date.now();
  const limit = options.limit ?? 200;
  const { policy } = await loadTrackerPolicy(db);

  if (!policy.dead_torrent_enabled) return { marked: 0, deleted: 0 };

  const cutoff = now - policy.dead_after_days * 86_400_000;

  const rows = await db
    .selectFrom("torrents")
    .select(["id", "name", "seeders", "leechers", "created_at"])
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .where("dead_at", "is", null)
    .where("seeders", "=", 0)
    .where("created_at", "<=", cutoff)
    .orderBy("created_at", "asc")
    .limit(limit)
    .execute();

  if (rows.length === 0) return { marked: 0, deleted: 0 };

  const targets = rows
    .filter((row) => Number(row.leechers) <= policy.dead_min_seeders)
    .map((row) => Number(row.id));

  if (targets.length === 0) return { marked: 0, deleted: 0 };

  let marked = 0;
  let deleted = 0;

  for (const id of targets) {
    await db.transaction().execute(async (trx) => {
      const patch: { dead_at: number; deleted_at?: number; delete_reason?: string } = {
        dead_at: now,
      };
      if (policy.dead_action === "delete") {
        patch.deleted_at = now;
        patch.delete_reason = `死种自动清理：超过 ${String(policy.dead_after_days)} 天无做种`;
      }
      await trx.updateTable("torrents").set(patch).where("id", "=", id).execute();

      await trx
        .insertInto("audit_logs")
        .values({
          actor_id: null,
          action: "torrent.dead",
          target_type: "torrent",
          target_id: String(id),
          detail_json: JSON.stringify({ action: policy.dead_action }),
          ip: null,
          created_at: now,
        })
        .execute();
    });

    if (policy.dead_action === "delete") deleted += 1;
    else marked += 1;
  }

  return { marked, deleted };
}

/** 清理过期 announce 日志。 */
export async function pruneAnnounceLogs(
  db: Db,
  options: { now?: number } = {},
): Promise<number> {
  const now = options.now ?? Date.now();
  const { policy } = await loadTrackerPolicy(db);
  const cutoff = now - policy.announce_log_retention_days * 86_400_000;

  const result = await db
    .deleteFrom("announce_logs")
    .where("created_at", "<", cutoff)
    .executeTakeFirst();

  return Number(result?.numDeletedRows ?? 0);
}
