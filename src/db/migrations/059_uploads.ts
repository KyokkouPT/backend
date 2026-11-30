import { sql } from "kysely";
import type { Migration } from "./types.js";

/**
 * 059_uploads · 统一上传（首期用于自定义页面里的配图）。
 *
 * 设计：
 * - 一张表管所有上传，`kind` 区分用途（现在只有 `image`），
 *   将来加头像/附件不用再建表；
 * - 文件存 BLOB，按方言选类型：MySQL/MariaDB 必须 `LONGBLOB`
 *   （普通 `BLOB` 只有 64KB，图片很容易超）；
 * - `sha256` 存内容摘要：既方便前端做缓存失效，也方便站务核查重复文件；
 * - `filename` 存原始文件名（展示用），实际 URL 只带 id，**不把用户文件名拼进路径**；
 * - 删除是真删（`deleted_at` 不做）：图片没有审计意义，
 *   但「管理员关掉上传」不会删老数据 —— 那是另一回事，只挡新上传。
 */
export const migration059: Migration = {
  version: 59,
  name: "uploads",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";
    const blobType = dialect === "postgres" ? "bytea" : dialect === "sqlite" ? "blob" : sql`longblob`;

    await db.schema
      .createTable("uploads")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint", (col) => col.notNull())
      /** 用途：image（后续可扩展 avatar / attachment）。 */
      .addColumn("kind", "varchar(16)", (col) => col.notNull().defaultTo("image"))
      .addColumn("mime", "varchar(64)", (col) => col.notNull())
      .addColumn("ext", "varchar(10)", (col) => col.notNull())
      .addColumn("filename", "varchar(190)", (col) => col.notNull())
      .addColumn("size", "bigint", (col) => col.notNull())
      .addColumn("sha256", "varchar(64)", (col) => col.notNull())
      .addColumn("blob", blobType, (col) => col.notNull())
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema.createIndex("uploads_user_idx").on("uploads").column("user_id").execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }
  },
};
