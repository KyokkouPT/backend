import type { Migration } from "./types.js";

/**
 * 044_tracker_observability · 客户端信息、announce 日志、死种清理、多 Tracker。
 *
 * - `peers.client_name` / `client_family`：从 peer_id 前缀识别的客户端；
 *   用于客户端统计与黑白名单，不影响结算。
 * - `announce_logs`：可选的 announce 采样日志（默认关闭），带保留期。
 *   热路径写库开销大，所以默认不开，只在运营排查时临时开启。
 * - `tracker_urls`：额外 Tracker 地址（HTTP/HTTPS/UDP），供客户端列表展示。
 * - `torrents.dead_at`：死种标记时间；由定时任务按「长期无做种」判定。
 *
 * 全部是可空/带默认值的新增，不改变现有行为。
 */
export const migration044: Migration = {
  version: 44,
  name: "tracker_observability",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";
    const tables = await db.introspection.getTables();
    const peerColumns = tables.find((table) => table.name === "peers")?.columns ?? [];
    const torrentColumns = tables.find((table) => table.name === "torrents")?.columns ?? [];

    if (!peerColumns.some((column) => column.name === "client_name")) {
      await db.schema.alterTable("peers").addColumn("client_name", "varchar(64)").execute();
    }
    if (!peerColumns.some((column) => column.name === "client_family")) {
      await db.schema.alterTable("peers").addColumn("client_family", "varchar(32)").execute();
    }

    if (!torrentColumns.some((column) => column.name === "dead_at")) {
      await db.schema.alterTable("torrents").addColumn("dead_at", "bigint").execute();
    }

    try {
      await db.schema
        .createIndex("peers_client_family_idx")
        .on("peers")
        .column("client_family")
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    await db.schema
      .createTable("announce_logs")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint")
      .addColumn("torrent_id", "bigint")
      .addColumn("event", "varchar(16)")
      .addColumn("ip", "varchar(64)")
      .addColumn("uploaded", "bigint", (col) => col.notNull().defaultTo(0))
      .addColumn("downloaded", "bigint", (col) => col.notNull().defaultTo(0))
      .addColumn("left_bytes", "bigint", (col) => col.notNull().defaultTo(0))
      .addColumn("client_name", "varchar(64)")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("announce_logs_created_idx")
        .on("announce_logs")
        .column("created_at")
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    await db.schema
      .createTable("tracker_urls")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("url", "varchar(255)", (col) => col.notNull().unique())
      .addColumn("label", "varchar(64)")
      .addColumn("protocol", "varchar(8)", (col) => col.notNull().defaultTo("https"))
      .addColumn("display_order", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("enabled", "integer", (col) => col.notNull().defaultTo(1))
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    await db.schema
      .createTable("tracker_settings")
      .ifNotExists()
      .addColumn("id", "integer", (col) => col.primaryKey())
      .addColumn("revision", "integer", (col) => col.notNull())
      .addColumn("policy_json", "text", (col) => col.notNull())
      .execute();

    const existing = await db
      .selectFrom("tracker_settings")
      .select("id")
      .where("id", "=", 1)
      .executeTakeFirst();

    if (!existing) {
      await db
        .insertInto("tracker_settings")
        .values({
          id: 1,
          revision: 0,
          policy_json: JSON.stringify({
            announce_log_enabled: false,
            announce_log_retention_days: 7,
            dead_torrent_enabled: false,
            dead_after_days: 90,
            dead_min_seeders: 0,
            /** 死种处理：只标记（mark）还是同时软删除（delete）。 */
            dead_action: "mark",
          }),
        })
        .execute();
    }
  },
};
