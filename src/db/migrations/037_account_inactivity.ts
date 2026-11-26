import type { Migration } from "./types.js";

export const migration037: Migration = {
  version: 37,
  name: "account_inactivity",
  async up({ db }) {
    await db.schema.createTable("inactivity_policy").ifNotExists()
      .addColumn("id", "integer", (c) => c.primaryKey())
      .addColumn("revision", "integer", (c) => c.notNull())
      .addColumn("enabled", "integer", (c) => c.notNull())
      .addColumn("policy_json", "text", (c) => c.notNull())
      .addColumn("cursor", "bigint", (c) => c.notNull()).execute();
    await db.schema.createTable("inactivity_notices").ifNotExists()
      .addColumn("user_id", "bigint", (c) => c.primaryKey())
      .addColumn("signature", "varchar(64)", (c) => c.notNull())
      .addColumn("notified_at", "bigint", (c) => c.notNull())
      .addColumn("disable_at", "bigint", (c) => c.notNull())
      .addColumn("disabled_at", "bigint").execute();
    if (!await db.selectFrom("inactivity_policy").select("id").where("id", "=", 1).executeTakeFirst()) {
      await db.insertInto("inactivity_policy").values({ id: 1, revision: 0, enabled: 0, cursor: 0,
        policy_json: JSON.stringify({ no_transfer_days: 30, inactive_days: 180, parked_days: 365, notice_days: 7, exempt_rank: 100 }) }).execute();
    }
  },
};
