import type { Migration } from "./types.js";

/**
 * 029_password_resets · 密码找回令牌。
 *
 * - 只存 token 的 SHA-256，不存明文；
 * - 每行独立过期、一次性使用；
 * - request_ip_hash 只保存哈希，用于限额与排障时避免长期保留原始 IP；
 * - token_hash 唯一，防止重复令牌被复用。
 */
export const migration029: Migration = {
  version: 29,
  name: "password_resets",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("password_resets")
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint", (col) => col.notNull())
      .addColumn("token_hash", "varchar(64)", (col) => col.notNull().unique())
      .addColumn("request_ip_hash", "varchar(64)")
      .addColumn("expires_at", "bigint", (col) => col.notNull())
      .addColumn("used_at", "bigint")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    await db.schema
      .createIndex("password_resets_user_created_idx")
      .on("password_resets")
      .columns(["user_id", "created_at"])
      .execute();

    await db.schema
      .createIndex("password_resets_expires_idx")
      .on("password_resets")
      .columns(["expires_at"])
      .execute();
  },
};