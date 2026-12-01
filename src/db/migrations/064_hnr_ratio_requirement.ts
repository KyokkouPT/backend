import type { Migration } from "./types.js";

/**
 * 064_hnr_ratio_requirement · H&R 支持「分享率」维度与达标模式。
 *
 * 原来只有「做种时长」一个指标。这里加：
 * - `requirement`：`seed_time`（默认，向后兼容）/ `ratio` / `both`
 *   - `seed_time`：做种够时长即达标（原行为）
 *   - `ratio`：该种子的分享率 ≥ `min_ratio` 即达标
 *   - `both`：两个都要满足
 * - `min_ratio`：分享率门槛（按**这颗种子**的 snatch 累计上传/下载算，不是全站分享率）
 *
 * `hnr_obligations` 也要快照这两列：义务创建后改策略**不追溯**，
 * 否则运营一改配置，历史义务的判定标准就跟着变了。
 *
 * 换算默认值：`seed_time` 保持原样，新建策略时前端可切到 `both`。
 */
export const migration064: Migration = {
  version: 64,
  name: "hnr_ratio_requirement",
  async up({ db }) {
    const tables = await db.introspection.getTables();
    const columnsOf = (name: string) =>
      tables.find((table) => table.name === name)?.columns.map((column) => column.name) ?? [];

    const policyColumns = columnsOf("hnr_policies");
    if (!policyColumns.includes("requirement")) {
      await db.schema
        .alterTable("hnr_policies")
        .addColumn("requirement", "varchar(16)", (col) => col.notNull().defaultTo("seed_time"))
        .execute();
    }
    if (!policyColumns.includes("min_ratio")) {
      await db.schema
        .alterTable("hnr_policies")
        .addColumn("min_ratio", "double precision", (col) => col.notNull().defaultTo(1))
        .execute();
    }

    const obligationColumns = columnsOf("hnr_obligations");
    if (!obligationColumns.includes("requirement")) {
      await db.schema
        .alterTable("hnr_obligations")
        .addColumn("requirement", "varchar(16)", (col) => col.notNull().defaultTo("seed_time"))
        .execute();
    }
    if (!obligationColumns.includes("min_ratio")) {
      await db.schema
        .alterTable("hnr_obligations")
        .addColumn("min_ratio", "double precision", (col) => col.notNull().defaultTo(1))
        .execute();
    }
  },
};
