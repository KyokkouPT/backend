import type { Migration } from "./types.js";

/**
 * 065_hnr_void_rearm · 允许「作废后重新下载」重新计算 H&R。
 *
 * 问题：`hnr_obligations` 对 `(user_id, torrent_id)` 有唯一约束。
 * 站务关停 H&R 时把进行中的义务置为 `voided`，这一行会一直占着位置；
 * 用户之后**删掉文件重新下载**时，`evaluateHnr` 命中已有的 voided 行直接返回，
 * 于是这颗种子对该用户**永久免检** —— 这正是"作废变成免死金牌"的漏洞。
 *
 * 修法：作废时记下当时的累计下载量 `reset_downloaded`。
 * 之后 announce 若发现 `downloaded` 超过了这个基线、且新增量达到触发门槛，
 * 就把同一行**重置**为 `inspecting`（清零做种秒数、重新给考察期、
 * 按当前策略重新快照达标条件），而不是新建一行（唯一约束不允许）。
 *
 * 语义因此变成：
 * - 作废时已经下完的，不会因为再 announce 就复活（downloaded 没变）；
 * - 用户重新下载（downloaded 增长）且增量过门槛 → 重新算 H&R。
 */
export const migration065: Migration = {
  version: 65,
  name: "hnr_void_rearm",
  async up({ db }) {
    const columns =
      (await db.introspection.getTables())
        .find((table) => table.name === "hnr_obligations")
        ?.columns.map((column) => column.name) ?? [];

    if (!columns.includes("reset_downloaded")) {
      await db.schema
        .alterTable("hnr_obligations")
        .addColumn("reset_downloaded", "bigint")
        .execute();
    }
  },
};
