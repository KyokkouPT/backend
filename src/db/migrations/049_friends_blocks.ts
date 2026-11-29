import type { Migration } from "./types.js";

/**
 * 049_friends_blocks · 好友与屏蔽。
 *
 * `friendships` 用「有向行 + 状态」表示：
 * - `pending`：requester 已发出申请，等 addressee 处理；
 * - `accepted`：双方互为好友。
 *
 * 为什么不做双向各存一行：一行就够表达关系，
 * 双向写会在并发下产生「一边成功一边失败」的半条关系。
 *
 * `(requester_id, addressee_id)` 唯一：同一对方向不能重复申请。
 * 反向（B→A）在应用层检查，因为需要区分「待处理」与「已是好友」。
 *
 * `user_blocks` 是单向屏蔽：`(blocker_id, blocked_id)` 唯一。
 * 屏蔽与好友是两张表，避免状态机纠缠（屏蔽会顺带删除好友关系）。
 */
export const migration049: Migration = {
  version: 49,
  name: "friends_blocks",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("friendships")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("requester_id", "bigint", (col) => col.notNull())
      .addColumn("addressee_id", "bigint", (col) => col.notNull())
      .addColumn("status", "varchar(16)", (col) => col.notNull().defaultTo("pending"))
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .addColumn("responded_at", "bigint")
      .execute();

    try {
      await db.schema
        .createIndex("friendships_pair_uq")
        .unique()
        .on("friendships")
        .columns(["requester_id", "addressee_id"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    // 查「我的好友/申请」两个方向都要走索引
    for (const [name, column] of [
      ["friendships_requester_idx", "requester_id"],
      ["friendships_addressee_idx", "addressee_id"],
    ] as const) {
      try {
        await db.schema.createIndex(name).on("friendships").column(column).execute();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/already exists|duplicate key name/i.test(message)) throw error;
      }
    }

    await db.schema
      .createTable("user_blocks")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("blocker_id", "bigint", (col) => col.notNull())
      .addColumn("blocked_id", "bigint", (col) => col.notNull())
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("user_blocks_pair_uq")
        .unique()
        .on("user_blocks")
        .columns(["blocker_id", "blocked_id"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    try {
      await db.schema
        .createIndex("user_blocks_blocked_idx")
        .on("user_blocks")
        .column("blocked_id")
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }
  },
};
