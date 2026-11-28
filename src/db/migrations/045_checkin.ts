import type { Migration } from "./types.js";

/**
 * 045_checkin · 每日签到。
 *
 * - `checkin_policy`：单行策略表，默认关闭；
 * - `checkin_records`：每人每天一条，`day` 存基准时区下的 YYYY-MM-DD。
 *
 * `day` 用文本而不是时间戳：签到按「本地日」判定，存成日期串能避免
 * 每次查询都做时区换算，也让唯一约束直接表达「一天只能签一次」。
 */
export const migration045: Migration = {
  version: 45,
  name: "checkin",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("checkin_policy")
      .ifNotExists()
      .addColumn("id", "integer", (col) => col.primaryKey())
      .addColumn("revision", "integer", (col) => col.notNull())
      .addColumn("policy_json", "text", (col) => col.notNull())
      .execute();

    const existing = await db
      .selectFrom("checkin_policy")
      .select("id")
      .where("id", "=", 1)
      .executeTakeFirst();

    if (!existing) {
      await db
        .insertInto("checkin_policy")
        .values({
          id: 1,
          revision: 0,
          policy_json: JSON.stringify({
            enabled: false,
            base_reward: 10,
            increment: 2,
            max_reward: 50,
            timezone_offset_minutes: 480,
            makeup_price: 0,
            streak_bonuses: [
              { days: 7, bonus: 20 },
              { days: 30, bonus: 100 },
            ],
          }),
        })
        .execute();
    }

    await db.schema
      .createTable("checkin_records")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint", (col) => col.notNull())
      .addColumn("day", "varchar(10)", (col) => col.notNull())
      .addColumn("reward", "double precision", (col) => col.notNull())
      .addColumn("streak", "integer", (col) => col.notNull())
      .addColumn("streak_bonus", "double precision", (col) => col.notNull().defaultTo(0))
      .addColumn("makeup", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("checkin_user_day_uq")
        .unique()
        .on("checkin_records")
        .columns(["user_id", "day"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    try {
      await db.schema
        .createIndex("checkin_day_idx")
        .on("checkin_records")
        .column("day")
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }
  },
};
