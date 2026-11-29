import type { Migration } from "./types.js";

/**
 * 050_hnr_pardon · H&R 豁免留痕。
 *
 * 原表只有 `resolved_at`，无法回答「谁在什么时候因为什么豁免的」。
 * 处罚类操作必须可追溯，所以补两列：
 * - `pardoned_by`：执行豁免的站务账号；
 * - `pardon_reason`：豁免理由（必填，与站内其他处罚一致）。
 *
 * `status` 仍是 varchar(16)，`pardoned` 直接可用，不需要改列。
 */
export const migration050: Migration = {
  version: 50,
  name: "hnr_pardon",
  async up({ db }) {
    const tables = await db.introspection.getTables();
    const columns = tables.find((table) => table.name === "hnr_obligations")?.columns ?? [];
    const has = (name: string) => columns.some((column) => column.name === name);

    if (!has("pardoned_by")) {
      await db.schema.alterTable("hnr_obligations").addColumn("pardoned_by", "bigint").execute();
    }

    if (!has("pardon_reason")) {
      await db.schema
        .alterTable("hnr_obligations")
        .addColumn("pardon_reason", "varchar(200)")
        .execute();
    }
  },
};
