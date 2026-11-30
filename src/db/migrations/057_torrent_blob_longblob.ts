import { sql } from "kysely";
import type { Migration } from "./types.js";

/**
 * 057_torrent_blob_longblob · 修 `torrents.torrent_blob` 的类型。
 *
 * 001_init 里用的是 Kysely 的 `blob`，它只做字符串透传：
 * MySQL/MariaDB 上生成的是 `BLOB`（上限 **64KB**），
 * 而接口允许上传 5MB 的 `.torrent` —— 超过 64KB 的种子在 MySQL/MariaDB 上
 * 会以 `Data too long for column` 失败。SQLite（无长度限制）与 PostgreSQL（bytea）
 * 都没有这个问题，所以本地和 PG 测试一直是绿的。
 *
 * 只有 MySQL/MariaDB 需要改，且 DDL 非事务，必须能重复执行。
 */
export const migration057: Migration = {
  version: 57,
  name: "torrent_blob_longblob",
  async up({ db, dialect }) {
    if (dialect !== "mysql" && dialect !== "mariadb") return;

    try {
      await sql`alter table ${sql.table("torrents")} modify column ${sql.ref("torrent_blob")} longblob`.execute(db);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 已经改过（类型相同）时 MySQL 会直接成功；其它错误必须暴露。
      if (!/already|duplicate|unknown column/i.test(message)) throw error;
    }
  },
};
