import type { Migration } from "./types.js";

/**
 * 051_user_rainbow · 彩虹 ID。
 *
 * NexusPHP 的 `rainbow_id` 是商店里能买的纯装饰项：买了以后用户名用渐变色显示。
 * 这里用 `int` 而不是 boolean，和项目里其它开关列保持一致（SQLite 无原生 bool），
 * 也让将来扩展成「等级 0/1/2」时不用再改列。
 */
export const migration051: Migration = {
  version: 51,
  name: "user_rainbow",
  async up({ db }) {
    const tables = await db.introspection.getTables();
    const columns = tables.find((table) => table.name === "users")?.columns ?? [];
    if (columns.some((column) => column.name === "rainbow_id")) return;

    await db.schema
      .alterTable("users")
      .addColumn("rainbow_id", "integer", (col) => col.notNull().defaultTo(0))
      .execute();
  },
};
