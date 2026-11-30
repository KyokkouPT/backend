import type { Migration } from "./types.js";

/**
 * 061_speed_tiers · 上传/下载速度档。
 *
 * 先说清楚它**不是**什么：**不做限速**。
 * BitTorrent 协议里 Tracker 只能记账，没法给客户端限速；
 * NexusPHP 的 `uploadspeed` / `downloadspeed` 两张表也只有 `name` 一列 ——
 * 是让用户**自己申报**带宽档位，用于展示、统计和 SeedBox 分类。
 *
 * 所以这里如实做成「可维护的档位字典 + 用户选择」：
 * - `speed_tiers`：`kind`（upload|download）/ `name` / `sort_order` / `enabled`；
 * - `users.upload_speed_id` / `download_speed_id`：指向档位，可为空（未申报）。
 *
 * 不建外键（项目统一策略：等级/字典类数据靠应用层校验），
 * 但删档位时要**先把引用它的用户置空**，否则会留下悬空 id。
 */
export const migration061: Migration = {
  version: 61,
  name: "speed_tiers",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";
    const tables = await db.introspection.getTables();
    const hasTable = (name: string) => tables.some((table) => table.name === name);
    const columnsOf = (name: string) =>
      tables.find((table) => table.name === name)?.columns.map((column) => column.name) ?? [];

    if (!hasTable("speed_tiers")) {
      await db.schema
        .createTable("speed_tiers")
        .addColumn("id", idType, (col) =>
          dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
        )
        .addColumn("kind", "varchar(16)", (col) => col.notNull())
        .addColumn("name", "varchar(64)", (col) => col.notNull())
        .addColumn("sort_order", "integer", (col) => col.notNull().defaultTo(100))
        .addColumn("enabled", "integer", (col) => col.notNull().defaultTo(1))
        .addColumn("created_at", "bigint", (col) => col.notNull())
        .execute();

      try {
        await db.schema
          .createIndex("speed_tiers_kind_idx")
          .on("speed_tiers")
          .columns(["kind", "sort_order"])
          .execute();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/already exists|duplicate key name/i.test(message)) throw error;
      }

      // 预置一套常见档位，省得站长从零填；用户端默认不选。
      const now = Date.now();
      const presets: { kind: string; name: string; sortOrder: number }[] = [
        { kind: "upload", name: "≤ 1 Mbps", sortOrder: 10 },
        { kind: "upload", name: "1–10 Mbps", sortOrder: 20 },
        { kind: "upload", name: "10–50 Mbps", sortOrder: 30 },
        { kind: "upload", name: "50–100 Mbps", sortOrder: 40 },
        { kind: "upload", name: "100 Mbps – 1 Gbps", sortOrder: 50 },
        { kind: "upload", name: "≥ 1 Gbps（SeedBox / 机房）", sortOrder: 60 },
        { kind: "download", name: "≤ 10 Mbps", sortOrder: 10 },
        { kind: "download", name: "10–50 Mbps", sortOrder: 20 },
        { kind: "download", name: "50–100 Mbps", sortOrder: 30 },
        { kind: "download", name: "100 Mbps – 1 Gbps", sortOrder: 40 },
        { kind: "download", name: "≥ 1 Gbps", sortOrder: 50 },
      ];
      await db
        .insertInto("speed_tiers")
        .values(
          presets.map((preset) => ({
            kind: preset.kind,
            name: preset.name,
            sort_order: preset.sortOrder,
            enabled: 1,
            created_at: now,
          })),
        )
        .execute();
    }

    const userColumns = columnsOf("users");
    if (!userColumns.includes("upload_speed_id")) {
      await db.schema.alterTable("users").addColumn("upload_speed_id", "bigint").execute();
    }
    if (!userColumns.includes("download_speed_id")) {
      await db.schema.alterTable("users").addColumn("download_speed_id", "bigint").execute();
    }
  },
};
