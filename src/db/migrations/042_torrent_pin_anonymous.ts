import type { Migration } from "./types.js";

/**
 * 042_torrent_pin_anonymous · 置顶、匿名发布、删除原因。
 *
 * - `pin_level`：0 不置顶、1 一级置顶、2 二级置顶；一级排在最前；
 * - `pin_note`：置顶说明（为什么置顶），展示在列表里，便于运营解释；
 * - `anonymous`：匿名发布；列表与详情不暴露上传者；
 * - `delete_reason`：软删除原因，恢复时保留痕迹便于审计。
 *
 * 都是可空/带默认值的新列，不改变现有行的语义。
 */
export const migration042: Migration = {
  version: 42,
  name: "torrent_pin_anonymous",
  async up({ db }) {
    const tables = await db.introspection.getTables();
    const columns = tables.find((table) => table.name === "torrents")?.columns ?? [];
    const has = (name: string) => columns.some((column) => column.name === name);

    if (!has("pin_level")) {
      await db.schema
        .alterTable("torrents")
        .addColumn("pin_level", "integer", (column) => column.notNull().defaultTo(0))
        .execute();
    }

    if (!has("pin_note")) {
      await db.schema.alterTable("torrents").addColumn("pin_note", "varchar(120)").execute();
    }

    if (!has("anonymous")) {
      await db.schema
        .alterTable("torrents")
        .addColumn("anonymous", "integer", (column) => column.notNull().defaultTo(0))
        .execute();
    }

    if (!has("delete_reason")) {
      await db.schema.alterTable("torrents").addColumn("delete_reason", "varchar(500)").execute();
    }

    try {
      await db.schema
        .createIndex("torrents_pin_level_idx")
        .on("torrents")
        .columns(["pin_level", "created_at"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }
  },
};
