import type { Migration } from "./types.js";

/**
 * 048_donations · 捐赠与支付网关接口。
 *
 * 本项目**不接法币支付网关资金流**，只留接口和人工记账能力：
 * - `donations`：每一笔捐赠意向/记录。金额用「最小单位整数 + 小数位数」存，
 *   避免浮点误差，也能同时表达人民币(2)、日元(0)、科威特第纳尔(3)。
 * - `payment_settings`：单行策略，默认关闭。
 *
 * 为什么金额拆成 `amount_minor` + `amount_scale`：
 * 不同币种的最小单位位数不同（JPY 无小数位、KWD 三位）。
 * 只存"分"会让 JPY 少两位、KWD 少一位，日后对接网关必然出错。
 *
 * `provider_ref` 唯一索引：网关回调可能重试，靠它做幂等，
 * 同一外部单号不会重复入账。SQLite/MySQL/PostgreSQL 都允许多个 NULL，
 * 所以人工记账（无外部单号）不受影响。
 */
export const migration048: Migration = {
  version: 48,
  name: "donations",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("donations")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("user_id", "bigint", (col) => col.notNull())
      /** pending | paid | failed | refunded | cancelled */
      .addColumn("status", "varchar(16)", (col) => col.notNull().defaultTo("pending"))
      /** 渠道：manual（人工）/ 网关标识，如 stripe、alipay */
      .addColumn("provider", "varchar(32)", (col) => col.notNull().defaultTo("manual"))
      /** 网关侧单号；人工记账可为空 */
      .addColumn("provider_ref", "varchar(128)")
      /** 具体支付方式文本：银行转账 / PayPal / 微信… */
      .addColumn("method", "varchar(64)")
      .addColumn("currency", "varchar(8)", (col) => col.notNull().defaultTo("CNY"))
      /** 最小单位金额，例如 10000 + scale 2 = 100.00 元 */
      .addColumn("amount_minor", "bigint", (col) => col.notNull().defaultTo(0))
      /** 小数位数：CNY=2、JPY=0、KWD=3 */
      .addColumn("amount_scale", "integer", (col) => col.notNull().defaultTo(2))
      .addColumn("note", "varchar(500)")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .addColumn("updated_at", "bigint", (col) => col.notNull())
      .addColumn("paid_at", "bigint")
      /** 人工确认/审核人 */
      .addColumn("reviewed_by", "bigint")
      /** 捐赠者权益授予时间与到期；null 到期表示永久 */
      .addColumn("donor_granted_at", "bigint")
      .addColumn("donor_expires_at", "bigint")
      .execute();

    try {
      await db.schema
        .createIndex("donations_user_created_idx")
        .on("donations")
        .columns(["user_id", "created_at"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    try {
      await db.schema
        .createIndex("donations_status_created_idx")
        .on("donations")
        .columns(["status", "created_at"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    // 外部单号唯一：网关回调重试时的幂等锚点
    try {
      await db.schema
        .createIndex("donations_provider_ref_uq")
        .unique()
        .on("donations")
        .columns(["provider", "provider_ref"])
        .execute();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists|duplicate key name/i.test(message)) throw error;
    }

    await db.schema
      .createTable("payment_settings")
      .ifNotExists()
      .addColumn("id", "integer", (col) => col.primaryKey())
      .addColumn("revision", "integer", (col) => col.notNull())
      .addColumn("policy_json", "text", (col) => col.notNull())
      .execute();

    const existing = await db
      .selectFrom("payment_settings")
      .select("id")
      .where("id", "=", 1)
      .executeTakeFirst();

    if (!existing) {
      await db
        .insertInto("payment_settings")
        .values({
          id: 1,
          revision: 0,
          policy_json: JSON.stringify({
            // 默认关闭：捐赠涉及对外承诺，不能在升级时自动开放。
            enabled: false,
            provider: "manual",
            currency: "CNY",
            amount_scale: 2,
            min_amount_minor: 1000,
            max_amount_minor: 100000000,
            // 默认不自动授予权益：退款/拒付时回收困难。
            auto_grant_donor: false,
            donor_grant_days: 0,
            public_note: "",
          }),
        })
        .execute();
    }
  },
};
