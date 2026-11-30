import type { Migration } from "./types.js";

/**
 * 060_client_rules · 客户端黑白名单。
 *
 * NexusPHP 用 `agent_allowed_family` + `agent_allowed_exception` 做基于正则的
 * 客户端准入，还能判"版本太低"。那套模型对运营太重（每条规则要写 peer_id 正则、
 * agent 正则、匹配组数、版本起点）。
 *
 * 这里保留**意图**，简化**形式**：
 * - 一条规则 = 一个正则 + 一个动作（allow / deny）+ 优先级；
 * - 三种全局模式：
 *   - `off`（默认）：不检查，行为与之前完全一致；
 *   - `blacklist`：命中 deny 规则就拒绝，其余放行；
 *   - `whitelist`：只有命中 allow 规则才放行，其余拒绝。
 * - 规则按 `priority` 升序逐条匹配，**第一条命中的生效**，
 *   这样"给某客户端开白"可以压在"黑名单"前面，行为可预测。
 *
 * 默认 `off` 是刻意的：升级后不能因为新功能把所有现有客户端拒之门外。
 */
export const migration060: Migration = {
  version: 60,
  name: "client_rules",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("client_rules")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      /** 展示用名称，例如 "qBittorrent 4.6+" */
      .addColumn("name", "varchar(120)", (col) => col.notNull())
      /** 对 agent 字符串（announce 的 `&key=` 不含 agent，这里用 peer_id 前缀）匹配的正则。 */
      .addColumn("pattern", "varchar(200)", (col) => col.notNull())
      /** allow / deny */
      .addColumn("action", "varchar(8)", (col) => col.notNull().defaultTo("deny"))
      .addColumn("priority", "integer", (col) => col.notNull().defaultTo(100))
      .addColumn("enabled", "integer", (col) => col.notNull().defaultTo(1))
      .addColumn("comment", "varchar(200)")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .addColumn("updated_at", "bigint", (col) => col.notNull())
      .execute();

    try {
      await db.schema
        .createIndex("client_rules_priority_idx")
        .on("client_rules")
        .columns(["enabled", "priority"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    // 模式存进已有的 tracker_settings.policy_json，不新建表：
    // 它和别的 tracker 策略属于同一层配置，拆开反而要多一处一致性问题。
    const row = await db
      .selectFrom("tracker_settings")
      .select(["id", "policy_json"])
      .where("id", "=", 1)
      .executeTakeFirst();
    if (row) {
      let policy: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(row.policy_json);
        if (typeof parsed === "object" && parsed !== null) policy = parsed as Record<string, unknown>;
      } catch {
        policy = {};
      }
      if (policy.client_mode === undefined) {
        policy.client_mode = "off";
        await db
          .updateTable("tracker_settings")
          .set({ policy_json: JSON.stringify(policy) })
          .where("id", "=", 1)
          .execute();
      }
    }
  },
};
