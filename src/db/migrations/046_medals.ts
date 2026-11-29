import type { Migration } from "./types.js";

/**
 * 046_medals · 勋章。
 *
 * - `medals`：勋章定义（乘数、有效期、启用）；
 * - `user_medals`：发放记录，`(user_id, medal_id)` 唯一 —— 同一勋章不重复持有，
 *   再次发放按「续期/升级」处理而不是插入第二条；
 * - `medal_policy`：单行策略，默认关闭，含佩戴上限。
 *
 * 为什么 `worn` 放在 user_medals 而不是单独表：佩戴状态天然属于
 * 「某人对某勋章」的关系，独立表会产生两处真相。
 */
export const migration046: Migration = {
  version: 46,
  name: "medals",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("medals")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("slug", "varchar(32)", (col) => col.notNull().unique())
      .addColumn("name", "varchar(64)", (col) => col.notNull())
      .addColumn("description", "varchar(500)")
      .addColumn("color", "varchar(32)")
      .addColumn("bonus_multiplier", "double precision", (col) => col.notNull().defaultTo(1))
      .addColumn("duration_days", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("enabled", "integer", (col) => col.notNull().defaultTo(1))
      .addColumn("display_order", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    await db.schema
      .createTable("user_medals")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint", (col) => col.notNull())
      .addColumn("medal_id", "bigint", (col) => col.notNull())
      .addColumn("granted_at", "bigint", (col) => col.notNull())
      .addColumn("expires_at", "bigint")
      .addColumn("worn", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("source", "varchar(32)", (col) => col.notNull().defaultTo("staff"))
      .addColumn("note", "varchar(200)")
      .execute();

    try {
      await db.schema
        .createIndex("user_medals_user_medal_uq")
        .unique()
        .on("user_medals")
        .columns(["user_id", "medal_id"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    try {
      await db.schema
        .createIndex("user_medals_expires_idx")
        .on("user_medals")
        .column("expires_at")
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    await db.schema
      .createTable("medal_policy")
      .ifNotExists()
      .addColumn("id", "integer", (col) => col.primaryKey())
      .addColumn("revision", "integer", (col) => col.notNull())
      .addColumn("policy_json", "text", (col) => col.notNull())
      .execute();

    const existing = await db
      .selectFrom("medal_policy")
      .select("id")
      .where("id", "=", 1)
      .executeTakeFirst();

    if (!existing) {
      await db
        .insertInto("medal_policy")
        .values({
          id: 1,
          revision: 0,
          policy_json: JSON.stringify({ enabled: false, max_wear: 3 }),
        })
        .execute();
    }
  },
};
