import type { Migration } from "./types.js";

export const migration032: Migration = {
  version: 32,
  name: "registration_controls",
  async up({ db }) {
    const tables = await db.introspection.getTables();
    const columns = tables.find((table) => table.name === "users")?.columns ?? [];
    if (!columns.some((column) => column.name === "registration_ip_hash")) {
      await db.schema.alterTable("users").addColumn("registration_ip_hash", "varchar(64)").execute();
    }
    if (!columns.some((column) => column.name === "registration_expires_at")) {
      await db.schema.alterTable("users").addColumn("registration_expires_at", "bigint").execute();
    }
    try {
      await db.schema.createIndex("users_registration_ip_idx").on("users").column("registration_ip_hash").execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }
    await db.schema.createTable("registration_guard").ifNotExists()
      .addColumn("id", "integer", (col) => col.primaryKey())
      .addColumn("revision", "bigint", (col) => col.notNull().defaultTo(0)).execute();
    if (!await db.selectFrom("registration_guard").select("id").where("id", "=", 1).executeTakeFirst()) {
      await db.insertInto("registration_guard").values({ id: 1, revision: 0 }).execute();
    }
  },
};
