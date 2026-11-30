import type { Migration } from "./types.js";

/**
 * 053_private_messages · 私信。
 *
 * 会话模型：
 * - `pm_threads` 用**规范化的一对**表示 `(user_lo, user_hi)`（`lo < hi`），
 *   `unique(lo, hi)` 保证两人之间只有一条会话，不会因为谁先发而建出两条。
 * - `pm_messages` 只存正文与发信人；不带"已读"字段 ——
 *   已读是**每个人自己的状态**，放在 `pm_thread_views`。
 * - `pm_thread_views` 每个用户每会话一行：`last_read_id` 做已读游标（不用时间戳，
 *   同一毫秒两条消息会算错），`hidden_at` 做"我这边删掉"（对方仍可见）。
 *
 * 顺带给 `user_preferences` 补 `accept_pm`（默认接受），
 * 用于用户自己关掉收件 —— 屏蔽是最强手段，这个是不撕破脸的软拒绝。
 */
export const migration053: Migration = {
  version: 53,
  name: "private_messages",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("pm_threads")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_lo", "bigint", (col) => col.notNull())
      .addColumn("user_hi", "bigint", (col) => col.notNull())
      .addColumn("last_message_at", "bigint", (col) => col.notNull())
      .addColumn("last_message_id", "bigint", (col) => col.notNull())
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("pm_threads_pair_uq")
        .unique()
        .on("pm_threads")
        .columns(["user_lo", "user_hi"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    for (const [name, column] of [
      ["pm_threads_lo_idx", "user_lo"],
      ["pm_threads_hi_idx", "user_hi"],
    ] as const) {
      try {
        await db.schema.createIndex(name).on("pm_threads").column(column).execute();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/already exists|duplicate key name/i.test(message)) throw error;
      }
    }

    await db.schema
      .createTable("pm_messages")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("thread_id", "bigint", (col) => col.notNull())
      .addColumn("sender_id", "bigint", (col) => col.notNull())
      .addColumn("body", "text", (col) => col.notNull())
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("pm_messages_thread_idx")
        .on("pm_messages")
        .columns(["thread_id", "id"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    await db.schema
      .createTable("pm_thread_views")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("thread_id", "bigint", (col) => col.notNull())
      .addColumn("user_id", "bigint", (col) => col.notNull())
      .addColumn("last_read_id", "bigint", (col) => col.notNull().defaultTo(0))
      .addColumn("hidden_at", "bigint")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("pm_views_thread_user_uq")
        .unique()
        .on("pm_thread_views")
        .columns(["thread_id", "user_id"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    // 未读总数只按 user_id 查，单独建索引。
    try {
      await db.schema.createIndex("pm_views_user_idx").on("pm_thread_views").column("user_id").execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    const prefColumns =
      (await db.introspection.getTables())
        .find((table) => table.name === "user_preferences")
        ?.columns.map((column) => column.name) ?? [];
    if (!prefColumns.includes("accept_pm")) {
      await db.schema
        .alterTable("user_preferences")
        .addColumn("accept_pm", "integer", (col) => col.notNull().defaultTo(1))
        .execute();
    }
  },
};
