import type { Migration } from "./types.js";

/**
 * 062_claims · 种子认领（保种任务）。
 *
 * 语义（借鉴 NexusPHP 的 Claim，但简化成"单周期任务"而不是月度结算）：
 * 1. 用户对一颗**当前无人做种**的种子发起认领；
 * 2. 认领后要在有效期内达到标准之一：做种满 `standard_seed_hours` 小时，
 *    或上传满 `standard_uploaded_times × 种子体积`；
 * 3. 达标 → `reached`；到期未达标 → `unreached` 并按配置扣魔力；
 * 4. 中途自己放弃 → `given_up` 并扣魔力（比到期未达标扣得少，鼓励早点说；
 *    拖着不处理反而更贵，这样任务能尽快被别人接手）。
 *
 * 进度用**基线差值**计算（`seed_time_begin` / `uploaded_begin`），
 * 而不是每个 tick 累加：这样多次 announce、重复结算、进程重启都不会重复计数。
 *
 * 说明：NexusPHP 的 `bonus_multiplier` 是"认领期间魔力翻倍"。
 * 本项目是 DSL 公式，所以改成把 `claim_count` 暴露成公式变量，
 * 由站长自己写 `result = result * (1 + 0.2 * claim_count)`，不在这里硬编码倍率。
 */
export const migration062: Migration = {
  version: 62,
  name: "claims",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("claims")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint", (col) => col.notNull())
      .addColumn("torrent_id", "bigint", (col) => col.notNull())
      /** active | reached | unreached | given_up | removed */
      .addColumn("status", "varchar(16)", (col) => col.notNull().defaultTo("active"))
      /** 认领当时的基线：用差值算进度，避免重复计数。 */
      .addColumn("seed_time_begin", "bigint", (col) => col.notNull().defaultTo(0))
      .addColumn("uploaded_begin", "bigint", (col) => col.notNull().defaultTo(0))
      .addColumn("expires_at", "bigint", (col) => col.notNull())
      .addColumn("resolved_at", "bigint")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .execute();

    for (const [name, columns, unique] of [
      ["claims_active_idx", ["status", "expires_at"], false],
      ["claims_user_idx", ["user_id", "status"], false],
      ["claims_torrent_idx", ["torrent_id", "status"], false],
    ] as const) {
      try {
        const builder = db.schema.createIndex(name).on("claims").columns([...columns]);
        await (unique ? builder.unique() : builder).execute();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/already exists|duplicate key name/i.test(message)) throw error;
      }
    }
  },
};
