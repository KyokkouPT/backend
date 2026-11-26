import type { Migration } from "./types.js";

export const migration033: Migration = {
  version: 33,
  name: "download_rules",
  async up({ db }) {
    await db.schema.createTable("download_rule_state").ifNotExists()
      .addColumn("id", "integer", (col) => col.primaryKey())
      .addColumn("draft_markdown", "text", (col) => col.notNull())
      .addColumn("draft_revision", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("lock_revision", "bigint", (col) => col.notNull().defaultTo(0))
      .addColumn("current_version", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("enabled", "integer", (col) => col.notNull().defaultTo(0)).execute();
    await db.schema.createTable("download_rule_versions").ifNotExists()
      .addColumn("version", "integer", (col) => col.primaryKey())
      .addColumn("markdown", "text", (col) => col.notNull())
      .addColumn("published_at", "bigint", (col) => col.notNull())
      .addColumn("publisher_id", "bigint", (col) => col.notNull()).execute();
    await db.schema.createTable("download_rule_acceptances").ifNotExists()
      .addColumn("user_id", "bigint", (col) => col.notNull())
      .addColumn("version", "integer", (col) => col.notNull())
      .addColumn("accepted_at", "bigint", (col) => col.notNull())
      .addPrimaryKeyConstraint("download_rule_acceptances_pk", ["user_id", "version"]).execute();
    if (!await db.selectFrom("download_rule_state").select("id").where("id", "=", 1).executeTakeFirst()) {
      await db.insertInto("download_rule_state").values({ id: 1, draft_markdown: "", draft_revision: 0, lock_revision: 0, current_version: 0, enabled: 0 }).execute();
    }
  },
};
