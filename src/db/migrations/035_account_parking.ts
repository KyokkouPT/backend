import type { Migration } from "./types.js";

export const migration035: Migration = {
  version: 35,
  name: "account_parking",
  async up({ db }) {
    await db.schema.createTable("account_lifecycle").ifNotExists()
      .addColumn("user_id", "bigint", (column) => column.primaryKey())
      .addColumn("parked_at", "bigint")
      .addColumn("updated_at", "bigint", (column) => column.notNull()).execute();
    if (!await db.selectFrom("site_settings").select("key").where("key", "=", "account_lifecycle").executeTakeFirst()) {
      await db.insertInto("site_settings").values({ key: "account_lifecycle", value_json: JSON.stringify({ parking_enabled: false }), updated_at: Date.now() }).execute();
    }
  },
};
