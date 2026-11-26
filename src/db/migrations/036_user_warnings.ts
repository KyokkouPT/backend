import type { Migration } from "./types.js";

export const migration036: Migration = {
  version: 36,
  name: "user_warnings",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";
    await db.schema.createTable("user_warnings").ifNotExists()
      .addColumn("id", idType, (column) => dialect === "postgres" ? column.primaryKey() : column.primaryKey().autoIncrement())
      .addColumn("user_id", "bigint", (column) => column.notNull())
      .addColumn("actor_id", "bigint")
      .addColumn("reason", "text", (column) => column.notNull())
      .addColumn("expires_at", "bigint")
      .addColumn("expired_at", "bigint")
      .addColumn("revoked_at", "bigint")
      .addColumn("created_at", "bigint", (column) => column.notNull()).execute();
    for (const [name, columns] of [
      ["user_warnings_user_idx", ["user_id", "id"]],
      ["user_warnings_expiry_idx", ["expires_at", "expired_at", "revoked_at"]],
    ] as const) {
      try { await db.schema.createIndex(name).on("user_warnings").columns([...columns]).execute(); }
      catch (error) { if (!/already exists|duplicate key name/i.test(error instanceof Error ? error.message : String(error))) throw error; }
    }
  },
};
