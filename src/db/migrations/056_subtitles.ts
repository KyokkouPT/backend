import { sql } from "kysely";
import type { Migration } from "./types.js";

/**
 * 056_subtitles · 字幕。
 *
 * 设计取舍：
 * - 语言**不建独立表**，用一张固定的 ISO 639-1 白名单（在代码里校验）。
 *   NexusPHP 建了 `language` 表支持任意多语言，但那套 CRUD 只为字幕服务，
 *   收益远小于维护成本；要扩语种改一个数组即可。
 * - 文件存 `BLOB`（与 `.torrent` 同策略）：单文件上限 2MB，量不大，
 *   不引入对象存储。`subtitle_blob` 不参与任何列表查询，避免把二进制读进内存。
 * - `hits` 是下载次数：字幕的价值就看被用了多少次。
 * - 匿名：`anonymous = 1` 时对外隐藏上传者（站务仍可查 `user_id`）。
 * - 不做独立审核流程：沿用种子的 `subtitle.upload` 权限即可上传，
 *   违规走举报 + 站务删除（`subtitle.manage`），比多一层审核队列更省人力。
 */
export const migration056: Migration = {
  version: 56,
  name: "subtitles",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";
    /**
     * 二进制列类型必须按方言写：
     * - MySQL/MariaDB 的 `BLOB` 只有 64KB，2MB 字幕会 `Data too long` → 用 `LONGBLOB`；
     * - PostgreSQL 没有 `blob` 类型 → `bytea`；
     * - SQLite 用 `blob`。
     * Kysely 不做类型映射，传什么就生成什么，所以这里显式区分。
     */
    // Kysely 只接受自己的类型白名单（没有 longblob），用 sql 片段绕过校验直接下发生成 SQL。
    const blobType = dialect === "postgres" ? "bytea" : dialect === "sqlite" ? "blob" : sql`longblob`;

    await db.schema
      .createTable("subtitles")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("torrent_id", "bigint", (col) => col.notNull())
      .addColumn("user_id", "bigint", (col) => col.notNull())
      // ISO 639-1 小写两字母，另有 "zh-tw" 这类带地区的写法。
      .addColumn("lang", "varchar(16)", (col) => col.notNull())
      .addColumn("title", "varchar(190)", (col) => col.notNull())
      .addColumn("filename", "varchar(190)", (col) => col.notNull())
      .addColumn("ext", "varchar(10)", (col) => col.notNull())
      .addColumn("size", "bigint", (col) => col.notNull())
      .addColumn("anonymous", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("hits", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("subtitle_blob", blobType, (col) => col.notNull())
      .addColumn("deleted_at", "bigint")
      .addColumn("deleted_by", "bigint")
      .addColumn("delete_reason", "varchar(200)")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("subtitles_torrent_idx")
        .on("subtitles")
        .columns(["torrent_id", "id"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    try {
      await db.schema.createIndex("subtitles_user_idx").on("subtitles").column("user_id").execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    // 新权限点要回填：已有站点里 `classes.permissions_json` 是历史快照。
    // 字幕管理权与「管理评论」同一档，所以只补给已有 `comment.moderate` 的等级。
    const classes = await db.selectFrom("classes").select(["id", "permissions_json"]).execute();
    for (const row of classes) {
      let list: unknown;
      try {
        list = JSON.parse(row.permissions_json);
      } catch {
        continue;
      }
      if (!Array.isArray(list)) continue;
      const permissions = list.filter((item): item is string => typeof item === "string");
      if (permissions.includes("subtitle.manage")) continue;
      if (!permissions.includes("comment.moderate")) continue;
      await db
        .updateTable("classes")
        .set({ permissions_json: JSON.stringify([...permissions, "subtitle.manage"]) })
        .where("id", "=", row.id)
        .execute();
    }
  },
};
