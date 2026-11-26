import type { Migration } from "./types.js";

export const migration038: Migration = {
  version: 38,
  name: "lifecycle_mail",
  async up({ db }) {
    await db.schema.createTable("lifecycle_mail_settings").ifNotExists()
      .addColumn("id", "integer", (column) => column.primaryKey())
      .addColumn("enabled", "integer", (column) => column.notNull())
      .addColumn("revision", "integer", (column) => column.notNull()).execute();
    if (!await db.selectFrom("lifecycle_mail_settings").select("id").where("id", "=", 1).executeTakeFirst()) {
      await db.insertInto("lifecycle_mail_settings").values({ id: 1, enabled: 0, revision: 0 }).execute();
    }
    await db.schema.createTable("lifecycle_mail").ifNotExists()
      .addColumn("key", "varchar(64)", (column) => column.primaryKey())
      .addColumn("user_id", "bigint", (column) => column.notNull())
      .addColumn("kind", "varchar(24)", (column) => column.notNull())
      .addColumn("signature", "varchar(64)", (column) => column.notNull())
      .addColumn("subject", "varchar(190)", (column) => column.notNull())
      .addColumn("body", "text", (column) => column.notNull())
      .addColumn("status", "varchar(16)", (column) => column.notNull())
      .addColumn("attempts", "integer", (column) => column.notNull())
      .addColumn("next_attempt_at", "bigint", (column) => column.notNull())
      .addColumn("locked_until", "bigint", (column) => column.notNull())
      .addColumn("claim", "varchar(64)")
      .addColumn("sent_at", "bigint")
      .addColumn("last_error", "varchar(64)")
      .addColumn("created_at", "bigint", (column) => column.notNull()).execute();
    for (const [name, columns] of [
      ["lifecycle_mail_due_idx", ["status", "next_attempt_at"]],
      ["lifecycle_mail_user_idx", ["user_id"]],
    ] as const) {
      try { await db.schema.createIndex(name).on("lifecycle_mail").columns([...columns]).execute(); }
      catch (error) { if (!/already exists|duplicate key name/i.test(String(error))) throw error; }
    }
  },
};
