import type { Kysely } from "kysely";
import type { Database } from "../db/types.js";
import { createNotification } from "./notifications.js";

/**
 * 自动化规则。
 *
 * 目前只实现 `hnr_ban`：未达标数量超过阈值 → 自动封禁。
 * 表结构预留了 `kind/params_json`，后续加 `class_demote` / `warn` / `notify`
 * 只需写新的执行器，不用改表。
 *
 * 设计原则：
 * - **默认关闭**。自动封号是不可逆的处罚，绝不能升级后自己生效。
 * - 每次执行都写审计，并给用户发通知说明原因。
 * - 免疫规则优先：管理员/版主、等级线以上、有指定权限的人不会被自动处置。
 */

export type AutoRule = {
  id: number;
  name: string;
  kind: string;
  params: Record<string, unknown>;
  enabled: boolean;
};

/** `hnr_ban` 的参数。 */
export type HnrBanParams = {
  /** 未达标超过多少个才封；默认 10。 */
  threshold: number;
  /** 等级 rank 达到该值的用户免疫；0 = 不启用。 */
  exempt_min_class_rank: number;
  /** 是否在封禁前先警告（true 时只通知不封）。 */
  dry_run: boolean;
};

export function parseHnrBanParams(raw: Record<string, unknown>): HnrBanParams {
  const num = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return {
    threshold: Math.max(1, num(raw.threshold, 10)),
    exempt_min_class_rank: Math.max(0, num(raw.exempt_min_class_rank, 0)),
    dry_run: raw.dry_run === true,
  };
}

export async function listAutoRules(db: Kysely<Database>): Promise<AutoRule[]> {
  const rows = await db
    .selectFrom("auto_rules")
    .selectAll()
    .orderBy("id", "asc")
    .execute();

  return rows.map((row) => {
    let params: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(row.params_json ?? "{}");
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        params = parsed as Record<string, unknown>;
      }
    } catch {
      // 坏 JSON 视为空参数：宁可不执行，也不要用错误参数去封号。
    }
    return {
      id: Number(row.id),
      name: row.name,
      kind: row.kind,
      params,
      enabled: Number(row.enabled) === 1,
    };
  });
}

export type AutoRunResult = {
  rule: string;
  /** 命中并处置的用户数。 */
  acted: number;
  /** 因为免疫规则跳过的用户数。 */
  skipped: number;
  dryRun: boolean;
};

/**
 * 执行 `hnr_ban`：统计每个用户未达标的 H&R 数量，超过阈值则封禁。
 *
 * 只统计 `status = 'unreached'`。`pardoned` / `cleared` 已经处理过，不再算。
 * 已经 banned 的用户跳过，避免重复写审计。
 */
export async function runHnrBanRule(
  db: Kysely<Database>,
  rule: AutoRule,
  now = Date.now(),
): Promise<AutoRunResult> {
  const params = parseHnrBanParams(rule.params);
  const result: AutoRunResult = { rule: rule.name, acted: 0, skipped: 0, dryRun: params.dry_run };

  if (!rule.enabled) return result;

  const counts = await db
    .selectFrom("hnr_obligations")
    .select(["user_id", (eb) => eb.fn.countAll<number>().as("count")])
    .where("status", "=", "unreached")
    .groupBy("user_id")
    .execute();

  for (const row of counts) {
    const userId = Number(row.user_id);
    const count = Number(row.count);
    if (count < params.threshold) continue;

    const user = await db
      .selectFrom("users as u")
      .leftJoin("classes as c", "c.id", "u.class_id")
      .select([
        "u.id as id",
        "u.username as username",
        "u.status as status",
        "u.role as role",
        "c.rank as class_rank",
        "c.exempt_hr as exempt_hr",
      ])
      .where("u.id", "=", userId)
      .executeTakeFirst();

    if (!user) continue;
    if (user.status === "banned") continue;

    // 免疫：管理员/版主、等级线以上、等级自带 exempt_hr。
    const immunized =
      user.role === "admin" ||
      user.role === "moderator" ||
      Number(user.exempt_hr ?? 0) === 1 ||
      (params.exempt_min_class_rank > 0 &&
        Number(user.class_rank ?? 0) >= params.exempt_min_class_rank);

    if (immunized) {
      result.skipped += 1;
      continue;
    }

    if (params.dry_run) {
      // 演练模式：只通知，不改状态。
      await createNotification(db, {
        userId,
        kind: "hnr",
        title: "H&R 未达标数量过多（预警）",
        body:
          `你有 ${String(count)} 个 H&R 未达标记录，超过阈值 ${String(params.threshold)} 个。` +
          "站点已开启自动处置演练，正式开启后会被自动封禁，请尽快处理。",
        linkUrl: "/me/hnr",
      });
      result.acted += 1;
      continue;
    }

    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable("users")
        .set({ status: "banned" })
        .where("id", "=", userId)
        .where("status", "!=", "banned")
        .execute();
      // 封禁后立刻踢掉所有会话，不能让已登录的客户端继续用。
      await trx.deleteFrom("sessions").where("user_id", "=", userId).execute();
      await trx
        .insertInto("audit_logs")
        .values({
          actor_id: null,
          action: "user.auto_ban",
          target_type: "user",
          target_id: String(userId),
          detail_json: JSON.stringify({
            rule: rule.name,
            rule_id: rule.id,
            unreached_count: count,
            threshold: params.threshold,
          }),
          ip: null,
          created_at: now,
        })
        .execute();
    });

    await createNotification(db, {
      userId,
      kind: "hnr",
      title: "账号已被自动封禁",
      body:
        `H&R 未达标记录达到 ${String(count)} 个（阈值 ${String(params.threshold)}），账号已被自动封禁。` +
        "如有疑问请通过申诉入口提交申诉。",
      linkUrl: "/appeals",
    });

    result.acted += 1;
  }

  return result;
}

/** 跑所有启用的 `hnr_ban` 规则。 */
export async function runAutoRules(db: Kysely<Database>, now = Date.now()): Promise<AutoRunResult[]> {
  const rules = await listAutoRules(db);
  const results: AutoRunResult[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.kind === "hnr_ban") results.push(await runHnrBanRule(db, rule, now));
    // 其它 kind：尚未实现执行器，跳过（不要因为不认识就报错中断其它规则）。
  }
  return results;
}
