import type { Migration } from "./types.js";

/**
 * 043_torrent_hot · 自动热门。
 *
 * - `torrents.hot`：热门标记（0/1）；
 * - `torrents.hot_source`：标记来源 `auto`（定时重算）/ `manual`（人工干预）；
 * - `hot_policy`：单行策略表，默认关闭。
 *
 * 为什么单独存 hot_source：自动重算时不能覆盖人工置为热门的种子，
 * 否则运营手动挑的内容会在下一轮被算法清掉。
 */
export const migration043: Migration = {
  version: 43,
  name: "torrent_hot",
  async up({ db }) {
    const tables = await db.introspection.getTables();
    const columns = tables.find((table) => table.name === "torrents")?.columns ?? [];
    const has = (name: string) => columns.some((column) => column.name === name);

    if (!has("hot")) {
      await db.schema
        .alterTable("torrents")
        .addColumn("hot", "integer", (column) => column.notNull().defaultTo(0))
        .execute();
    }

    if (!has("hot_source")) {
      await db.schema
        .alterTable("torrents")
        .addColumn("hot_source", "varchar(16)", (column) => column.notNull().defaultTo("auto"))
        .execute();
    }

    try {
      await db.schema
        .createIndex("torrents_hot_idx")
        .on("torrents")
        .columns(["hot", "seeders"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    await db.schema
      .createTable("hot_policy")
      .ifNotExists()
      .addColumn("id", "integer", (column) => column.primaryKey())
      .addColumn("revision", "integer", (column) => column.notNull())
      .addColumn("policy_json", "text", (column) => column.notNull())
      .execute();

    const existing = await db
      .selectFrom("hot_policy")
      .select("id")
      .where("id", "=", 1)
      .executeTakeFirst();

    if (!existing) {
      await db
        .insertInto("hot_policy")
        .values({
          id: 1,
          revision: 0,
          policy_json: JSON.stringify({
            enabled: false,
            min_seeders: 1,
            min_completed: 10,
            max_marked: 20,
            within_days: 30,
          }),
        })
        .execute();
    }
  },
};
