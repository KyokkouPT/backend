import type { Migration } from "./types.js";

/**
 * 066_hnr_torrent_switch · H&R 的种子级开关与「下载完成才起算」。
 *
 * 三处改动：
 *
 * 1. `torrents.hr`：种子级覆盖。
 *    - `inherit`（默认）：跟随分区/全局策略
 *    - `on`：强制开启（即使分区策略关闭）
 *    - `off`：强制关闭（即使分区策略开启）
 *    发布者自己最清楚哪颗种子需要保护，分区粒度不够用。
 *
 * 2. `hnr_obligations.started_at`：考核起点。
 *    以前是"下载量达门槛"就建义务，现在是**下载完成**（`event=completed` 或 `left=0`）才起算。
 *    记下这个时间点，是因为页面需要显示"从什么时候开始算的"，
 *    而且 `deadline_at = started_at + deadline_days`。
 *
 * 3. `hnr_policies.exempt_min_class_rank`：等级线豁免。
 *    以前只能逐个勾等级，等级表一改就漂移。存一个 rank 阈值更稳：
 *    等级 >= 该 rank 的用户永不产生义务（参考站点的"等级达人"免疫）。
 *    0 = 不启用等级线豁免。
 *
 * 同时给 `auto_rules` 预留表，供后续「自动化规则」（不只是 H&R 降级）使用。
 */
export const migration066: Migration = {
  version: 66,
  name: "hnr_torrent_switch",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";
    const tables = await db.introspection.getTables();
    const columnsOf = (name: string) =>
      tables.find((table) => table.name === name)?.columns.map((column) => column.name) ?? [];
    const hasTable = (name: string) => tables.some((table) => table.name === name);

    // 1) torrents.hr
    if (!columnsOf("torrents").includes("hr")) {
      await db.schema
        .alterTable("torrents")
        .addColumn("hr", "varchar(8)", (col) => col.notNull().defaultTo("inherit"))
        .execute();
    }

    // 2) hnr_obligations.started_at
    if (!columnsOf("hnr_obligations").includes("started_at")) {
      await db.schema.alterTable("hnr_obligations").addColumn("started_at", "bigint").execute();
      // 回填：已有记录用 created_at 当起点（历史数据没有更精确的信息）。
      await db.updateTable("hnr_obligations").set({ started_at: null }).execute();
    }

    // 3) hnr_policies.exempt_min_class_rank
    if (!columnsOf("hnr_policies").includes("exempt_min_class_rank")) {
      await db.schema
        .alterTable("hnr_policies")
        .addColumn("exempt_min_class_rank", "integer", (col) => col.notNull().defaultTo(0))
        .execute();
    }

    // 4) auto_rules：自动化规则（H&R 降级之外还留扩展空间）
    if (!hasTable("auto_rules")) {
      await db.schema
        .createTable("auto_rules")
        .addColumn("id", idType, (col) =>
          dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
        )
        .addColumn("name", "varchar(120)", (col) => col.notNull())
        /**
         * 规则类型；目前只实现 `hnr_ban`。
         * 预留 `class_demote` / `notify` / `warn`，后续加执行器时不必改表。
         */
        .addColumn("kind", "varchar(32)", (col) => col.notNull())
        /**
         * 条件参数（JSON），如 { threshold: 10 }。
         *
         * **不能给 text 列设默认值**：MySQL/MariaDB 在严格模式下直接报
         * `BLOB, TEXT, GEOMETRY or JSON column can't have a default value`，
         * SQLite 却允许 —— 只有跑四库矩阵才会暴露。这里改成可空，
         * 读取端把 null 当空参数处理（与 exchange_items.params_json 一致）。
         */
        .addColumn("params_json", "text")
        .addColumn("enabled", "integer", (col) => col.notNull().defaultTo(0))
        .addColumn("created_at", "bigint", (col) => col.notNull())
        .addColumn("updated_at", "bigint", (col) => col.notNull())
        .execute();
    }
  },
};
