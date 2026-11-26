import type { Migration } from "./types.js";

export const migration034: Migration = {
  version: 34,
  name: "login_security",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";
    await db.schema.createTable("login_events").ifNotExists()
      .addColumn("id", idType, (col) => dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement())
      .addColumn("user_id", "bigint")
      .addColumn("identifier_hash", "varchar(64)", (col) => col.notNull())
      .addColumn("ip", "varchar(64)", (col) => col.notNull())
      .addColumn("user_agent", "varchar(500)", (col) => col.notNull())
      .addColumn("outcome", "varchar(40)", (col) => col.notNull())
      .addColumn("created_at", "bigint", (col) => col.notNull()).execute();
    await db.schema.createTable("login_attempt_locks").ifNotExists()
      .addColumn("key", "varchar(64)", (col) => col.primaryKey())
      .addColumn("revision", "bigint", (col) => col.notNull())
      .addColumn("touched_at", "bigint", (col) => col.notNull()).execute();
    for (const [name, columns] of [
      ["login_events_ip_time_idx", ["ip", "created_at"]],
      ["login_events_identifier_time_idx", ["identifier_hash", "created_at"]],
      ["login_events_created_idx", ["created_at"]],
    ] as const) {
      try { await db.schema.createIndex(name).on("login_events").columns([...columns]).execute(); }
      catch (error) { if (!/already exists|duplicate key name/i.test(error instanceof Error ? error.message : String(error))) throw error; }
    }
    if (!await db.selectFrom("site_settings").select("key").where("key", "=", "login_security").executeTakeFirst()) {
      await db.insertInto("site_settings").values({ key: "login_security", value_json: JSON.stringify({ enabled: false,
        max_failures_per_ip: 20, max_failures_per_account: 10, window_minutes: 15, retention_days: 30 }), updated_at: Date.now() }).execute();
    }
  },
};
