import type { Migration } from "./types.js";

/**
 * 054_request_votes · 求种投票（候选机制）。
 *
 * NexusPHP 的 offers 是「先投票、够票才允许上传」。本项目已有求种（悬赏托管 + 站务结算），
 * 缺的是**投票与超时裁决**：没人支持的求种应该自动退钱，而不是永远挂着。
 *
 * - `request_votes`：一人一票，可改票（`unique(request_id, user_id)`），
 *   `vote` 用 `1` / `-1` 而不是 "+1" 字符串，省掉跨库的字符串比较差异。
 * - `requests.deadline_at`：投票截止时间；null 表示不设期限（历史数据与站务手动延长）。
 * - `requests.reject_reason`：超时/站务驳回的理由，展示给求种人。
 *
 * 不在 requests 上存 `votes_up/votes_down` 计数：投票量小，聚合查询足够，
 * 冗余计数一旦漂移就要写修复脚本（种子的 seeders/leechers 已经吃过这个苦）。
 */
export const migration054: Migration = {
  version: 54,
  name: "request_votes",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("request_votes")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("request_id", "bigint", (col) => col.notNull())
      .addColumn("user_id", "bigint", (col) => col.notNull())
      // 1 = 支持，-1 = 反对
      .addColumn("vote", "integer", (col) => col.notNull())
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .addColumn("updated_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("request_votes_unique")
        .unique()
        .on("request_votes")
        .columns(["request_id", "user_id"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    try {
      await db.schema
        .createIndex("request_votes_request_idx")
        .on("request_votes")
        .column("request_id")
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    const columns =
      (await db.introspection.getTables())
        .find((table) => table.name === "requests")
        ?.columns.map((column) => column.name) ?? [];

    if (!columns.includes("deadline_at")) {
      await db.schema.alterTable("requests").addColumn("deadline_at", "bigint").execute();
    }
    if (!columns.includes("reject_reason")) {
      await db.schema.alterTable("requests").addColumn("reject_reason", "varchar(200)").execute();
    }
  },
};
