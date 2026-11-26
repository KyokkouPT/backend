import type { Migration } from "./types.js";

/**
 * 040_torrent_field_numbers · 分区字段支持按类型筛选。
 *
 * - `value_text` 继续保存规范化后的展示值；
 * - 新增可空 `value_number`，只有 number 字段会写入，用于精确比较与区间筛选；
 * - 布尔字段统一规范化成 `1` / `0` 存进 `value_text`，查询时无需额外列。
 *
 * 回填不依赖各数据库的 cast 语法：先读出 sections.config_json 判断字段类型，
 * 再在应用层解析并只更新 number 字段的行，四种数据库走同一条路径。
 * MySQL/MariaDB 的 DDL 非事务，所以加列与建索引都做成可重入。
 */
export const migration040: Migration = {
  version: 40,
  name: "torrent_field_numbers",
  async up({ db }) {
    const tables = await db.introspection.getTables();
    const columns = tables.find((table) => table.name === "torrent_field_values")?.columns ?? [];
    if (!columns.some((column) => column.name === "value_number")) {
      await db.schema
        .alterTable("torrent_field_values")
        .addColumn("value_number", "double precision")
        .execute();
    }

    try {
      await db.schema
        .createIndex("torrent_fields_key_number_idx")
        .on("torrent_field_values")
        .columns(["field_key", "value_number"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    const sections = await db.selectFrom("sections").select(["config_json"]).execute();
    const numericKeys = new Set<string>();
    for (const section of sections) {
      let config: unknown;
      try {
        config = JSON.parse(section.config_json);
      } catch {
        continue;
      }
      if (typeof config !== "object" || config === null) continue;
      const fields = (config as { fields?: unknown }).fields;
      if (!Array.isArray(fields)) continue;
      for (const field of fields) {
        if (typeof field !== "object" || field === null) continue;
        const record = field as { key?: unknown; type?: unknown };
        if (typeof record.key === "string" && record.type === "number") numericKeys.add(record.key);
      }
    }

    if (numericKeys.size === 0) return;

    const rows = await db
      .selectFrom("torrent_field_values")
      .select(["id", "field_key", "value_text"])
      .where("field_key", "in", [...numericKeys])
      .execute();

    for (const row of rows) {
      const parsed = Number(row.value_text);
      if (row.value_text.trim() === "" || !Number.isFinite(parsed)) continue;
      await db
        .updateTable("torrent_field_values")
        .set({ value_number: parsed })
        .where("id", "=", row.id)
        .execute();
    }
  },
};
