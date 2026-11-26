import type { Migration } from "./types.js";

export const migration031: Migration = {
  version: 31,
  name: "email_verification_purpose",
  async up({ db }) {
    // Introspection makes partially applied MySQL/MariaDB DDL safe to retry.
    let tables = await db.introspection.getTables();
    if (!tables.find((table) => table.name === "users")?.columns.some((column) => column.name === "email_verification_requested_at")) {
      await db.schema.alterTable("users").addColumn("email_verification_requested_at", "bigint").execute();
    }
    tables = await db.introspection.getTables();
    const columns = tables.find((table) => table.name === "email_verifications")?.columns ?? [];
    if (!columns.some((column) => column.name === "purpose")) {
      await db.schema.alterTable("email_verifications").addColumn("purpose", "varchar(24)", (col) => col.notNull().defaultTo("registration")).execute();
    }
    if (!columns.some((column) => column.name === "source_email")) {
      await db.schema.alterTable("email_verifications").addColumn("source_email", "varchar(190)").execute();
    }
  },
};
