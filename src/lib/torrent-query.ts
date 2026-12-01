import { sql } from "kysely";
import type { TorrentDetail, TorrentFile, TorrentSummary } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { toTorrentSummary } from "./serialize.js";
import type { FieldFilter } from "./torrent-fields.js";
import type { EffectivePromo, PromoPolicy } from "@kyokkou/contracts";
import { normalizePromo, resolveEffectivePromo } from "./promo.js";
import type { TorrentFilters, TorrentSort } from "./torrent-filters.js";

export type { TorrentFilters, TorrentSort } from "./torrent-filters.js";

/**
 * 把字段筛选翻译成 `exists (...)` 子查询。
 *
 * - text 字段：大小写不敏感的子串匹配；
 * - select / boolean / number：精确或区间比较，保留索引。
 *
 * 不使用方言特定的 cast / concat；LIKE 的转义字符固定用 `!`，
 * 因为它在 SQLite / MySQL / MariaDB / PostgreSQL 里都是普通单字符字面量。
 */
function fieldFilterPredicate(filter: FieldFilter): ReturnType<typeof sql<boolean>> {
  if (filter.kind === "number") {
    const conditions = [sql<boolean>`fv.field_key = ${filter.key}`];
    if (filter.value !== undefined) conditions.push(sql<boolean>`fv.value_number = ${filter.value}`);
    if (filter.min !== undefined) conditions.push(sql<boolean>`fv.value_number >= ${filter.min}`);
    if (filter.max !== undefined) conditions.push(sql<boolean>`fv.value_number <= ${filter.max}`);
    return sql<boolean>`exists (select 1 from torrent_field_values fv where fv.torrent_id = t.id and ${sql.join(conditions, sql` and `)})`;
  }

  const value =
    filter.mode === "contains"
      ? sql<boolean>`lower(fv.value_text) like lower(${likePattern(filter.value)}) escape '!'`
      : sql<boolean>`fv.value_text = ${filter.value}`;
  return sql<boolean>`exists (select 1 from torrent_field_values fv where fv.torrent_id = t.id and fv.field_key = ${filter.key} and ${value})`;
}

/** 把用户输入包成子串模式，并转义 LIKE 元字符。 */
function likePattern(value: string): string {
  return `%${value.replace(/[!%_]/g, (char) => `!${char}`)}%`;
}

type SummaryRow = {
  id: number;
  name: string;
  size: number;
  files_count: number;
  promo: string;
  zero_bonus: number;
  seeders: number;
  leechers: number;
  completed: number;
  created_at: number;
  meta_json: string | null;
  uploader_id: number | null;
  section_slug: string;
  section_name: string;
  category_slug: string;
  category_name: string;
  uploader_name: string | null;
  pin_level: number;
  pin_note: string | null;
  anonymous: number;
  hot: number;
  dead_at: number | null;
  hr: string;
  section_hnr_enabled: number | null;
  /** 由 `favoriteCountsFor` 批量填充，不来自 SQL 列。 */
  favorite_count?: number;
};

const SUMMARY_COLUMNS = [
  "t.id as id",
  "t.name as name",
  "t.size as size",
  "t.files_count as files_count",
  "t.promo as promo",
  "t.zero_bonus as zero_bonus",
  "t.seeders as seeders",
  "t.leechers as leechers",
  "t.completed as completed",
  "t.created_at as created_at",
  "t.meta_json as meta_json",
  "t.pin_level as pin_level",
  "t.pin_note as pin_note",
  "t.anonymous as anonymous",
  "t.hot as hot",
  "t.dead_at as dead_at",
  // 种子级 H&R 覆盖 + 该分区是否有启用的 H&R 策略（相关子查询，避免 join 膨胀）。
  "t.hr as hr",
  sql<number>`(
    select case when count(*) > 0 then 1 else 0 end
    from hnr_policies hp
    where hp.enabled = 1
      and (hp.section_id = t.section_id or hp.section_id is null)
  )`.as("section_hnr_enabled"),
  "t.uploader_id as uploader_id",
  "s.slug as section_slug",
  "s.name as section_name",
  "c.slug as category_slug",
  "c.name as category_name",
  "u.username as uploader_name",
] as const;

/**
 * 把策略算出的生效促销接进摘要。
 *
 * `promoFor` 由调用方传入（通常基于已加载的策略），这样一次列表请求只算一次策略、
 * 不额外查库；默认实现表示「不叠加、按单种值」。
 */
function toSummary(
  row: SummaryRow,
  tags: string[],
  viewerId: number | null,
  promoFor: PromoResolver = identityPromo,
  favoriteCount = 0,
): TorrentSummary {
  return toTorrentSummary(
    {
      id: Number(row.id),
      name: row.name,
      size: Number(row.size),
      files_count: Number(row.files_count),
      promo: row.promo,
      zero_bonus: Number(row.zero_bonus),
      seeders: Number(row.seeders),
      leechers: Number(row.leechers),
      completed: Number(row.completed),
      created_at: Number(row.created_at),
      meta_json: row.meta_json,
      section_slug: row.section_slug,
      section_name: row.section_name,
      category_slug: row.category_slug,
      category_name: row.category_name,
      uploader_id: row.uploader_id === null ? null : Number(row.uploader_id),
      uploader_name: row.uploader_name,
      pin_level: Number(row.pin_level ?? 0),
      pin_note: row.pin_note ?? null,
      anonymous: Number(row.anonymous ?? 0),
      hot: Number(row.hot ?? 0),
      dead_at: row.dead_at === null ? null : Number(row.dead_at),
      hr: row.hr ?? "inherit",
      section_hnr_enabled: Number(row.section_hnr_enabled ?? 0),
    },
    tags,
    viewerId !== null && row.uploader_id !== null && Number(row.uploader_id) === viewerId,
    promoFor(row.promo, Number(row.size)),
    favoriteCount,
  );
}

/** 生效促销解析器：输入单种值与体积，返回生效促销。 */
export type PromoResolver = (torrentPromo: string, size: number) => EffectivePromo;

const identityPromo: PromoResolver = (torrentPromo) => ({
  promo: (torrentPromo as EffectivePromo["promo"]) ?? "none",
  source: "torrent",
  candidates: [],
});

/** 从策略构造解析器；策略只加载一次，闭包内复用。 */
export function promoResolverFrom(policy: PromoPolicy, now = Date.now()): PromoResolver {
  return (torrentPromo, size) =>
    resolveEffectivePromo({
      torrentPromo: normalizePromo(torrentPromo),
      size,
      now,
      policy,
    });
}

/**
 * 批量统计收藏数。
 *
 * 放在批量查询里而不是每行子查询：列表页一次会返回 20 条，
 * 逐行 count 会变成 20 次额外查询。
 */
async function favoriteCountsFor(db: Db, ids: number[]): Promise<Map<number, number>> {
  const output = new Map<number, number>();
  if (ids.length === 0) return output;

  const rows = await db
    .selectFrom("favorites")
    .select(["torrent_id"])
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("torrent_id", "in", ids)
    .groupBy("torrent_id")
    .execute();

  for (const row of rows) {
    output.set(Number(row.torrent_id), Number(row.count));
  }
  return output;
}

async function tagsFor(db: Db, ids: number[]): Promise<Map<number, string[]>> {
  const output = new Map<number, string[]>();
  if (ids.length === 0) return output;

  const rows = await db
    .selectFrom("torrent_tags as tt")
    .innerJoin("tags as tg", "tg.id", "tt.tag_id")
    .select(["tt.torrent_id as torrent_id", "tg.name as name"])
    .where("tt.torrent_id", "in", ids)
    .execute();

  for (const row of rows) {
    const key = Number(row.torrent_id);
    const list = output.get(key) ?? [];
    list.push(row.name);
    output.set(key, list);
  }
  return output;
}

export async function listTorrents(
  db: Db,
  filters: TorrentFilters,
  viewerId: number | null,
  promoFor: PromoResolver = identityPromo,
): Promise<{ items: TorrentSummary[]; nextCursor: string | null }> {
  let query = db
    .selectFrom("torrents as t")
    .innerJoin("sections as s", "s.id", "t.section_id")
    .innerJoin("categories as c", "c.id", "t.category_id")
    .leftJoin("users as u", "u.id", "t.uploader_id")
    .select(SUMMARY_COLUMNS)
    .where("t.status", "=", "approved")
    .where("t.deleted_at", "is", null);

  if (filters.section) query = query.where("s.slug", "=", filters.section);
  if (filters.category) query = query.where("c.slug", "=", filters.category);
  if (filters.promo) query = query.where("t.promo", "=", filters.promo);
  if (filters.uploader) query = query.where("u.username", "=", filters.uploader);
  if (filters.q) {
    query = query.where(sql<boolean>`lower(t.name) like ${`%${filters.q.toLowerCase()}%`}`);
  }
  if (filters.since !== undefined) query = query.where("t.created_at", ">=", filters.since);
  if (filters.until !== undefined) query = query.where("t.created_at", "<=", filters.until);

  for (const filter of filters.fields) {
    query = query.where(fieldFilterPredicate(filter));
  }

  // cursor 只在 added_desc 下有效；其它排序返回单页，不复用 cursor。
  if (filters.sort === "added_desc" && filters.cursor !== undefined) {
    query = query.where("t.id", "<", filters.cursor);
  }

  switch (filters.sort) {
    case "seeders_desc":
      query = query.orderBy("t.seeders", "desc").orderBy("t.id", "desc");
      break;
    case "size_desc":
      query = query.orderBy("t.size", "desc").orderBy("t.id", "desc");
      break;
    case "completed_desc":
      query = query.orderBy("t.completed", "desc").orderBy("t.id", "desc");
      break;
    case "added_desc":
    default:
      // 置顶优先：2 级 > 1 级 > 不置顶，同级内按发布时间倒序。
      query = query
        .orderBy("t.pin_level", "desc")
        .orderBy("t.created_at", "desc")
        .orderBy("t.id", "desc");
      break;
  }

  const rows = (await query.limit(filters.limit + 1).execute()) as unknown as SummaryRow[];
  const page = rows.slice(0, filters.limit);
  const tags = await tagsFor(db, page.map((row) => Number(row.id)));

  const favorites = await favoriteCountsFor(
    db,
    page.map((row) => Number(row.id)),
  );
  const items = page.map((row) =>
    toSummary(
      row,
      tags.get(Number(row.id)) ?? [],
      viewerId,
      promoFor,
      favorites.get(Number(row.id)) ?? 0,
    ),
  );
  const nextCursor =
    filters.sort === "added_desc" && rows.length > filters.limit
      ? String(page[page.length - 1]?.id ?? "")
      : null;

  return { items, nextCursor: nextCursor && nextCursor.length > 0 ? nextCursor : null };
}

async function filesFor(db: Db, torrentId: number): Promise<TorrentFile[]> {
  const rows = await db
    .selectFrom("torrent_files")
    .select(["path", "size"])
    .where("torrent_id", "=", torrentId)
    .orderBy("id", "asc")
    .execute();

  return rows.map((row) => ({ path: row.path, size: Number(row.size) }));
}

export async function loadTorrentDetail(
  db: Db,
  id: number,
  viewerId: number | null,
  promoFor: PromoResolver = identityPromo,
): Promise<TorrentDetail | null> {
  const row = (await db
    .selectFrom("torrents as t")
    .innerJoin("sections as s", "s.id", "t.section_id")
    .innerJoin("categories as c", "c.id", "t.category_id")
    .leftJoin("users as u", "u.id", "t.uploader_id")
    .select([
      ...SUMMARY_COLUMNS,
      "t.description as description",
      "t.info_hash as info_hash",
      "t.section_id as section_id",
    ])
    .where("t.id", "=", id)
    .where("t.status", "=", "approved")
    .where("t.deleted_at", "is", null)
    .executeTakeFirst()) as unknown as
    | (SummaryRow & { description: string | null; info_hash: string; section_id: number })
    | undefined;

  if (!row) return null;

  const [tags, files, relatedRows, favoriteCounts] = await Promise.all([
    tagsFor(db, [id]),
    filesFor(db, id),
    db
      .selectFrom("torrents as t")
      .innerJoin("sections as s", "s.id", "t.section_id")
      .innerJoin("categories as c", "c.id", "t.category_id")
      .leftJoin("users as u", "u.id", "t.uploader_id")
      .select(SUMMARY_COLUMNS)
      .where("t.status", "=", "approved")
      .where("t.deleted_at", "is", null)
      .where("t.section_id", "=", Number(row.section_id))
      .where("t.id", "!=", id)
      .orderBy("t.created_at", "desc")
      .limit(6)
      .execute(),
    favoriteCountsFor(db, [id]),
  ]);

  const relatedTagMap = await tagsFor(
    db,
    relatedRows.map((related) => Number(related.id)),
  );

  const summary = toSummary(
    row,
    tags.get(id) ?? [],
    viewerId,
    promoFor,
    favoriteCounts.get(id) ?? 0,
  );

  return {
    ...summary,
    info_hash: row.info_hash,
    description: row.description,
    files,
    related: (relatedRows as unknown as SummaryRow[]).map((related) =>
      toSummary(related, relatedTagMap.get(Number(related.id)) ?? [], viewerId, promoFor),
    ),
  };
}

export async function loadReviewQueue(db: Db): Promise<TorrentDetail[]> {
  const rows = (await db
    .selectFrom("torrents as t")
    .innerJoin("sections as s", "s.id", "t.section_id")
    .innerJoin("categories as c", "c.id", "t.category_id")
    .leftJoin("users as u", "u.id", "t.uploader_id")
    .select([...SUMMARY_COLUMNS, "t.description as description", "t.info_hash as info_hash"])
    .where("t.status", "=", "pending")
    .where("t.deleted_at", "is", null)
    .orderBy("t.created_at", "asc")
    .limit(50)
    .execute()) as unknown as (SummaryRow & { description: string | null; info_hash: string })[];

  const tagMap = await tagsFor(db, rows.map((row) => Number(row.id)));
  const ids = rows.map((row) => Number(row.id));

  const fileRows =
    ids.length > 0
      ? await db
          .selectFrom("torrent_files")
          .select(["torrent_id", "path", "size"])
          .where("torrent_id", "in", ids)
          .orderBy("id", "asc")
          .execute()
      : [];

  const filesByTorrent = new Map<number, TorrentFile[]>();
  for (const file of fileRows) {
    const key = Number(file.torrent_id);
    const list = filesByTorrent.get(key) ?? [];
    list.push({ path: file.path, size: Number(file.size) });
    filesByTorrent.set(key, list);
  }

  return rows.map((row) => ({
    ...toSummary(row, tagMap.get(Number(row.id)) ?? [], null),
    info_hash: row.info_hash,
    description: row.description,
    files: filesByTorrent.get(Number(row.id)) ?? [],
    related: [],
  }));
}
