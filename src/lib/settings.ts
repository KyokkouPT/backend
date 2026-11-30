import { DEFAULT_SETTINGS, settingsSchema, type Settings } from "@kyokkou/config";
import type { Db } from "../db/db.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 读取 site_settings 并合并默认值。
 *
 * **必须做一层深合并**：库里的每个 `value_json` 是加入新字段之前写下的快照，
 * 整体覆盖会让新增字段凭空消失（例如给 `economy` 加了 `request_vote_days`，
 * 老库里的 `economy` 没有这个键 → 读到 `undefined` → 用到它的接口直接 500）。
 * 这在升级已有站点时一定会发生，不是边缘情况。
 *
 * 只合并一层：settings 的嵌套层级就是「分组 → 字段」，再深的对象（数组、JSON 配置）
 * 按整体覆盖处理，避免数组被索引合并成怪东西。
 *
 * schema 校验失败说明数据损坏，直接抛错而不是静默兜底。
 */
export async function loadSettings(db: Db): Promise<Settings> {
  const rows = await db.selectFrom("site_settings").select(["key", "value_json"]).execute();
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };

  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value_json);
    } catch {
      // 坏 JSON 保留默认值，避免整站不可用；下一次 Staff 保存会覆盖。
      continue;
    }

    const base = merged[row.key];
    if (isPlainObject(base) && isPlainObject(parsed)) {
      const next: Record<string, unknown> = { ...base };
      for (const [field, value] of Object.entries(parsed)) {
        // 只接受默认值里存在的字段，避免脏数据把 schema 撑爆。
        if (field in base) next[field] = value;
      }
      merged[row.key] = next;
    } else {
      merged[row.key] = parsed;
    }
  }

  return settingsSchema.parse(merged);
}
