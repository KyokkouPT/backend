import type { Migration } from "./types.js";

export const migration039: Migration = {
  version: 39,
  name: "account_anonymization",
  async up({ db }) {
    await db.schema.createTable("account_erasure_policy").ifNotExists()
      .addColumn("id", "integer", (column) => column.primaryKey())
      .addColumn("revision", "integer", (column) => column.notNull())
      .addColumn("enabled", "integer", (column) => column.notNull())
      .addColumn("policy_json", "text", (column) => column.notNull())
      .addColumn("cursor", "bigint", (column) => column.notNull()).execute();
    if (!await db.selectFrom("account_erasure_policy").select("id").where("id", "=", 1).executeTakeFirst()) {
      await db.insertInto("account_erasure_policy").values({ id: 1, revision: 0, enabled: 0, cursor: 0,
        policy_json: JSON.stringify({ retention_days: 180, notice_days: 30, exempt_rank: 100 }) }).execute();
    }
    await db.schema.createTable("account_erasure_notices").ifNotExists()
      .addColumn("user_id", "bigint", (column) => column.primaryKey())
      .addColumn("signature", "varchar(64)", (column) => column.notNull())
      .addColumn("notified_at", "bigint", (column) => column.notNull())
      .addColumn("erase_at", "bigint", (column) => column.notNull()).execute();
    await db.schema.createTable("anonymized_accounts").ifNotExists()
      .addColumn("user_id", "bigint", (column) => column.primaryKey())
      .addColumn("anonymized_at", "bigint", (column) => column.notNull()).execute();
    await db.schema.createTable("account_erasure_previews").ifNotExists()
      .addColumn("token_hash", "varchar(64)", (column) => column.primaryKey())
      .addColumn("actor_id", "bigint", (column) => column.notNull())
      .addColumn("revision", "integer", (column) => column.notNull())
      .addColumn("policy_hash", "varchar(64)", (column) => column.notNull())
      .addColumn("expires_at", "bigint", (column) => column.notNull()).execute();
  },
};
