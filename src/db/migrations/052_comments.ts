import type { Migration } from "./types.js";

/**
 * 052_comments · 种子评论。
 *
 * 设计要点：
 * - `parent_id` 只支持**一层**回复（回复的评论不能再被回复，服务端会拒绝）。
 *   两层树能表达「问答」，再深就变成论坛，而本项目明确不做论坛。
 * - `torrent_id` 与 `user_id` 都**不建外键**（项目统一策略：删用户走匿名化、
 *   删种子走软删），但都建索引，因为「某颗种子的评论」和「某人发过的评论」是最常查的两条路。
 * - `deleted_at` 软删除：站务删评论要留痕，不能物理消失，否则举报记录会指向空。
 * - 不做点赞/感谢：`thanks` 表在 NexusPHP 里是独立玩法，本项目未规划，先不建半套。
 */
export const migration052: Migration = {
  version: 52,
  name: "comments",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("comments")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("torrent_id", "bigint", (col) => col.notNull())
      .addColumn("user_id", "bigint", (col) => col.notNull())
      .addColumn("parent_id", "bigint")
      .addColumn("body", "text", (col) => col.notNull())
      .addColumn("edited_at", "bigint")
      .addColumn("edited_by", "bigint")
      // 站务删除：留痕，供举报处理与审计追溯。
      .addColumn("deleted_at", "bigint")
      .addColumn("deleted_by", "bigint")
      .addColumn("delete_reason", "varchar(200)")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    // 详情页：按种子取一页评论（含回复），id 倒序游标。
    try {
      await db.schema
        .createIndex("comments_torrent_idx")
        .on("comments")
        .columns(["torrent_id", "id"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    // 「某人发过的评论」：用户主页/反作弊复核会用。
    try {
      await db.schema.createIndex("comments_user_idx").on("comments").column("user_id").execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    try {
      await db.schema.createIndex("comments_parent_idx").on("comments").column("parent_id").execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }
  },
};
