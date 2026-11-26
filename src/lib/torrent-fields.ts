import type { SectionField } from "@kyokkou/contracts";

/**
 * 分区字段值的规范化与筛选语义。
 *
 * 存储约定（`torrent_field_values`）：
 * - `value_text` 保存规范化后的展示值；布尔字段固定为 `1` / `0`；
 * - `value_number` 只对 number 字段写入，用于精确比较与区间筛选；
 * - `(torrent_id, field_key)` 唯一，所以 multiselect 也只有一个值，
 *   按整体精确匹配处理（与 select 相同）。
 *
 * 筛选语义（浏览页与 RSS 共用，避免两边跑偏）：
 * - `text`：大小写不敏感的子串匹配（自由文本，精确匹配没有意义）；
 * - `select` / `multiselect`：精确匹配；
 * - `boolean`：接受 true/false、1/0、yes/no，统一比较 `1` / `0`；
 * - `number`：`field.<key>` 精确值；`field.<key>.min` / `field.<key>.max` 为闭区间。
 *   两者可同时使用。
 *
 * 未知字段、未标记 filterable 的字段一律忽略，不报错：RSS 阅读器可能长期
 * 保留旧参数，直接 400 会让订阅整体失效。
 */

export type FieldFilter =
  | { key: string; kind: "equals"; value: string; mode: "exact" | "contains" }
  | { key: string; kind: "number"; value?: number; min?: number; max?: number };

const TRUE_VALUES = new Set(["1", "true", "yes", "on", "是"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off", "否"]);

/** 把布尔字段的输入归一化成 `1` / `0`；无法识别时返回 null。 */
export function normalizeBoolean(raw: unknown): "1" | "0" | null {
  if (typeof raw === "boolean") return raw ? "1" : "0";
  if (typeof raw === "number") return raw !== 0 ? "1" : "0";
  if (typeof raw !== "string") return null;
  const text = raw.trim().toLowerCase();
  if (TRUE_VALUES.has(text)) return "1";
  if (FALSE_VALUES.has(text)) return "0";
  return null;
}

/** 把数字字段的输入归一化成数字；无法识别时返回 null。 */
export function normalizeNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text === "") return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export type NormalizedFieldValue = {
  /** 落库的展示值。 */
  text: string;
  /** 只有 number 字段有值。 */
  number: number | null;
};

/**
 * 按字段定义规范化一个上传值。
 * 无法识别时返回 null，由调用方决定报错还是忽略。
 */
export function normalizeFieldValue(
  field: SectionField,
  raw: unknown,
): NormalizedFieldValue | null {
  switch (field.type) {
    case "boolean": {
      const value = normalizeBoolean(raw);
      return value === null ? null : { text: value, number: null };
    }
    case "number": {
      const value = normalizeNumber(raw);
      if (value === null) return null;
      return { text: String(value), number: value };
    }
    case "text":
    case "select":
    case "multiselect":
    default: {
      if (typeof raw === "number" || typeof raw === "boolean") {
        return { text: String(raw).slice(0, 255), number: null };
      }
      if (typeof raw !== "string") return null;
      const text = raw.trim().slice(0, 255);
      return text === "" ? null : { text, number: null };
    }
  }
}

/** 字段值是否满足「已填写」判定（必填校验用）。 */
export function isFilledFieldValue(field: SectionField, raw: unknown): boolean {
  return normalizeFieldValue(field, raw) !== null;
}

type RawQuery = Record<string, unknown>;

function firstString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const first = value.find((item) => typeof item === "string");
    return typeof first === "string" ? first : undefined;
  }
  return undefined;
}

/**
 * 从查询参数里解析 `field.*`。
 *
 * `fields` 是目标分区（或无分区时全部分区）的字段定义；不在其中的 key 会被丢弃。
 * 同一个 key 重复出现时取第一个值（multiselect 语义按整体精确匹配）。
 */
export function parseFieldFilters(
  query: RawQuery,
  fields: SectionField[],
): FieldFilter[] {
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const filters: FieldFilter[] = [];
  const seen = new Set<string>();

  for (const [param, raw] of Object.entries(query)) {
    if (!param.startsWith("field.")) continue;
    const rest = param.slice("field.".length);
    if (rest.length === 0) continue;

    // 支持 field.<key> / field.<key>.min / field.<key>.max
    const rangeMatch = /^([a-z][a-z0-9_]{0,31})\.(min|max)$/.exec(rest);
    const key = rangeMatch ? rangeMatch[1]! : rest;
    const bound = rangeMatch ? rangeMatch[2] : null;
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(key)) continue;

    const field = byKey.get(key);
    if (!field || !field.filterable) continue;

    if (bound !== null) {
      if (field.type !== "number") continue;
      const value = normalizeNumber(firstString(raw));
      if (value === null) continue;
      const existing = filters.find((item) => item.key === key && item.kind === "number");
      if (existing && existing.kind === "number") {
        if (bound === "min") existing.min = value;
        else existing.max = value;
      } else {
        filters.push(bound === "min" ? { key, kind: "number", min: value } : { key, kind: "number", max: value });
      }
      continue;
    }

    if (seen.has(key)) continue;

    switch (field.type) {
      case "boolean": {
        const value = normalizeBoolean(firstString(raw));
        if (value === null) continue;
        seen.add(key);
        filters.push({ key, kind: "equals", value, mode: "exact" });
        break;
      }
      case "number": {
        const value = normalizeNumber(firstString(raw));
        if (value === null) continue;
        seen.add(key);
        filters.push({ key, kind: "number", value });
        break;
      }
      case "text": {
        const value = firstString(raw)?.trim();
        if (!value) continue;
        seen.add(key);
        filters.push({ key, kind: "equals", value, mode: "contains" });
        break;
      }
      case "select":
      case "multiselect":
      default: {
        const value = firstString(raw)?.trim();
        if (!value) continue;
        seen.add(key);
        filters.push({ key, kind: "equals", value, mode: "exact" });
        break;
      }
    }
  }

  // 同一 number key 可能先后出现精确值与区间，合并成一个谓词。
  const merged: FieldFilter[] = [];
  const numberByKey = new Map<string, Extract<FieldFilter, { kind: "number" }>>();
  for (const filter of filters) {
    if (filter.kind !== "number") {
      merged.push(filter);
      continue;
    }
    const existing = numberByKey.get(filter.key);
    if (!existing) {
      const copy = { ...filter };
      numberByKey.set(filter.key, copy);
      merged.push(copy);
      continue;
    }
    if (filter.value !== undefined) existing.value = filter.value;
    if (filter.min !== undefined) existing.min = filter.min;
    if (filter.max !== undefined) existing.max = filter.max;
  }

  return merged;
}
