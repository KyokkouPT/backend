import type { Migration } from "./types.js";

/**
 * 047_favorites · 种子收藏。
 *
 * `(user_id, torrent_id)` 唯一 —— 同一个人对同一份种子只能收藏一次。
 * 用唯一索引而不是应用层判断：并发点两次时数据库直接拒绝，
 * 不需要额外加锁。
 *
 * 反向查询（某人收藏了哪些、某种子被多少人收藏）各建一个索引：
 * 收藏列表按时间倒序分页，热度统计按 torrent_id 聚合。
 */
export const migration047: Migration = {
  version: 47,
  name: "favorites",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("favorites")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint", (col) => col.notNull())
      .addColumn("torrent_id", "bigint", (col) => col.notNull())
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("favorites_user_torrent_uq")
        .unique()
        .on("favorites")
        .columns(["user_id", "torrent_id"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    // 收藏列表：按用户取、按时间倒序游标分页
    try {
      await db.schema
        .createIndex("favorites_user_created_idx")
        .on("favorites")
        .columns(["user_id", "created_at"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    // 热度统计：按 torrent_id 聚合
    try {
      await db.schema
        .createIndex("favorites_torrent_idx")
        .on("favorites")
        .column("torrent_id")
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }
  },
};
