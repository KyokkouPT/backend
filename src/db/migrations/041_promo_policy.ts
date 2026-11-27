import type { Migration } from "./types.js";

/**
 * 041_promo_policy · 促销体系。
 *
 * - `promo_policy`：单行策略表，默认全关（不改变现有站点行为）；
 * - `torrents.promo_ends_at`：单种促销到期时间，用于到期自动转换；
 * - `torrents.promo_source`：记录促销来源（torrent/site/auto），便于审计与解释。
 *
 * 默认关闭的原因：促销会直接改变流量结算，属于经济策略，不能在升级时
 * 悄悄改变线上站点行为。
 */
export const migration041: Migration = {
  version: 41,
  name: "promo_policy",
  async up({ db }) {
    await db.schema
      .createTable("promo_policy")
      .ifNotExists()
      .addColumn("id", "integer", (column) => column.primaryKey())
      .addColumn("revision", "integer", (column) => column.notNull())
      .addColumn("policy_json", "text", (column) => column.notNull())
      .execute();

    const existing = await db
      .selectFrom("promo_policy")
      .select("id")
      .where("id", "=", 1)
      .executeTakeFirst();

    if (!existing) {
      await db
        .insertInto("promo_policy")
        .values({
          id: 1,
          revision: 0,
          policy_json: JSON.stringify({
            site_promo: "none",
            site_promo_ends_at: null,
            stack_mode: "best",
            expire_promo: "none",
            random_enabled: false,
            random_chance_percent: 0,
            large_torrent_bytes: 0,
            large_torrent_promo: "none",
          }),
        })
        .execute();
    }

    const tables = await db.introspection.getTables();
    const columns = tables.find((table) => table.name === "torrents")?.columns ?? [];

    if (!columns.some((column) => column.name === "promo_ends_at")) {
      await db.schema
        .alterTable("torrents")
        .addColumn("promo_ends_at", "bigint")
        .execute();
    }

    if (!columns.some((column) => column.name === "promo_source")) {
      await db.schema
        .alterTable("torrents")
        .addColumn("promo_source", "varchar(16)", (column) => column.notNull().defaultTo("torrent"))
        .execute();
    }

    try {
      await db.schema
        .createIndex("torrents_promo_ends_idx")
        .on("torrents")
        .column("promo_ends_at")
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }
  },
};
