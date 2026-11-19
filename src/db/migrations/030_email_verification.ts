import type { Migration } from "./types.js";

/**
 * 030_email_verification · 注册邮箱验证。
 *
 * users.email_verified_at   null = 未验证；非 null = 验证完成时间
 * email_verifications       token 只存 SHA-256，一次性、可过期
 * user_status 新增 pending 语义由迁移写入字符串，不需要改列类型。
 */
export const migration030: Migration = {
  version: 30,
  name: "email_verification",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    try {
      await db.schema
        .alterTable("users")
        .addColumn("email_verified_at", "bigint")
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/duplicate column|already exists/i.test(message)) throw error;
    }

    await db.schema
      .createTable("email_verifications")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint", (col) => col.notNull())
      .addColumn("email", "varchar(190)", (col) => col.notNull())
      .addColumn("token_hash", "varchar(64)", (col) => col.notNull().unique())
      .addColumn("expires_at", "bigint", (col) => col.notNull())
      .addColumn("used_at", "bigint")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    await db.schema
      .createIndex("email_verifications_user_created_idx")
      .on("email_verifications")
      .columns(["user_id", "created_at"])
      .execute();

    await db.schema
      .createIndex("email_verifications_expires_idx")
      .on("email_verifications")
      .columns(["expires_at"])
      .execute();

    // 已有用户视为已验证，避免升级后把存量账号锁死。
    await db
      .updateTable("users")
      .set({ email_verified_at: Date.now() })
      .where("email_verified_at", "is", null)
      .execute();
  },
};