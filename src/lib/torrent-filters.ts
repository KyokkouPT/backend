import type { SectionField } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { parseFieldFilters, type FieldFilter } from "./torrent-fields.js";

/**
 * 浏览页与 RSS 共用的列表查询参数解析。
 *
 * 两边必须完全一致，否则「RSS 使用与浏览页一致的筛选条件」就会慢慢跑偏，
 * 所以解析逻辑只在这里实现一次。
 */

export type TorrentSort = "added_desc" | "seeders_desc" | "size_desc" | "completed_desc";

export type TorrentFilters = {
  limit: number;
  cursor?: number;
  section?: string;
  category?: string;
  promo?: string;
  uploader?: string;
  q?: string;
  sort: TorrentSort;
  since?: number;
  until?: number;
  fields: FieldFilter[];
};

const SORTS = new Set<TorrentSort>(["added_desc", "seeders_desc", "size_desc", "completed_desc"]);
const DEFAULT_SORT: TorrentSort = "added_desc";

function firstString(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) return value;
  if (Array.isArray(value)) {
    const found = value.find((item) => typeof item === "string" && item.length > 0);
    if (typeof found === "string") return found;
  }
  return undefined;
}

function firstNumber(value: unknown): number | undefined {
  const text = firstString(value);
  if (text === undefined) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** 读取分区字段定义；无分区时返回全部分区的并集（同 key 取第一个）。 */
export async function loadFieldDefinitions(
  db: Db,
  sectionSlug?: string,
): Promise<SectionField[]> {
  const query = db.selectFrom("sections").select(["slug", "config_json"]).orderBy("display_order", "asc");
  const rows = sectionSlug
    ? await query.where("slug", "=", sectionSlug).execute()
    : await query.execute();

  const output: SectionField[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    let config: unknown;
    try {
      config = JSON.parse(row.config_json);
    } catch {
      continue;
    }
    if (typeof config !== "object" || config === null) continue;
    const fields = (config as { fields?: unknown }).fields;
    if (!Array.isArray(fields)) continue;

    for (const raw of fields) {
      if (typeof raw !== "object" || raw === null) continue;
      const candidate = raw as Partial<SectionField>;
      if (typeof candidate.key !== "string" || candidate.key.length === 0) continue;
      if (seen.has(candidate.key)) continue;
      seen.add(candidate.key);
      output.push(candidate as SectionField);
    }
  }

  return output;
}

export type ParseListOptions = {
  /** 默认条数（浏览 20，RSS 30）。 */
  defaultLimit: number;
  /** 条数上限（浏览 50，RSS 100）。 */
  maxLimit: number;
  /** RSS 兼容 `cat` 别名。 */
  allowCatAlias?: boolean;
};

/**
 * 解析列表查询参数。
 *
 * `fields` 必须来自 `loadFieldDefinitions`；不在其中的 `field.*` 会被忽略。
 */
export function parseListQuery(
  query: Record<string, unknown>,
  fields: SectionField[],
  options: ParseListOptions,
): TorrentFilters {
  const sortText = firstString(query.sort) ?? DEFAULT_SORT;
  const sort: TorrentSort = SORTS.has(sortText as TorrentSort) ? (sortText as TorrentSort) : DEFAULT_SORT;
  const rawLimit = firstNumber(query.limit) ?? options.defaultLimit;
  const limit = Math.min(options.maxLimit, Math.max(1, Math.trunc(rawLimit)));

  const category =
    firstString(query.category) ?? (options.allowCatAlias ? firstString(query.cat) : undefined);

  const cursor = firstNumber(query.cursor);

  return {
    limit,
    sort,
    fields: parseFieldFilters(query, fields),
    // cursor 只在 added_desc 下有效，其它排序忽略，避免出现空页。
    ...(cursor !== undefined && sort === "added_desc" ? { cursor: Math.trunc(cursor) } : {}),
    ...(firstString(query.section) ? { section: firstString(query.section) } : {}),
    ...(category ? { category } : {}),
    ...(firstString(query.promo) ? { promo: firstString(query.promo) } : {}),
    ...(firstString(query.uploader) ? { uploader: firstString(query.uploader) } : {}),
    ...(firstString(query.q) ? { q: firstString(query.q) } : {}),
    ...(firstNumber(query.since) !== undefined ? { since: firstNumber(query.since) } : {}),
    ...(firstNumber(query.until) !== undefined ? { until: firstNumber(query.until) } : {}),
  };
}
