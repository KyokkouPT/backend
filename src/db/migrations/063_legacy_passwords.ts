import type { Migration } from "./types.js";

/**
 * 063_legacy_passwords · 兼容导入用户的旧密码。
 *
 * 从 NexusPHP（或其它系统）导入用户时，**密码哈希无法转换**：
 * 它是 `sha256(secret + sha256(password))` 或老的 `md5(secret+password+secret)`，
 * 而我们用 scrypt。强行转换不可能，让所有人重置密码又太粗暴。
 *
 * 折中方案：把旧的 `secret` + `passhash` 存到这张表。
 * 登录时先按 scrypt 校验；失败再按旧算法校验一次，
 * **成功就立刻用 scrypt 重写并删除这条记录** —— 旧算法只在新密码设好之前存在。
 *
 * 这样做的风险面很小：
 * - 只有导入的用户会有记录；
 * - 校验成功即销毁，不会长期保留弱哈希；
 * - 修改密码（含找回密码）会顺带删除记录（见 `password-reset.ts` / me 路由）。
 */
export const migration063: Migration = {
  version: 63,
  name: "legacy_passwords",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("legacy_passwords")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint", (col) => col.notNull().unique())
      /** nexusphp-sha256 | nexusphp-md5 */
      .addColumn("scheme", "varchar(32)", (col) => col.notNull())
      /** 旧系统的 secret（十六进制存储，避免二进制列在不同驱动下的差异）。 */
      .addColumn("secret_hex", "varchar(128)", (col) => col.notNull().defaultTo(""))
      .addColumn("passhash", "varchar(128)", (col) => col.notNull())
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();
  },
};
