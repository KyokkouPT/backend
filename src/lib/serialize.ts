import type { EffectivePromo, Promo, TorrentSummary, UserSummary } from "@kyokkou/contracts";
import type { Selectable } from "kysely";
import type { ClassesTable, UsersTable } from "../db/types.js";

const PROMO_VALUES = new Set<string>(["free", "2x", "50", "30", "none"]);

export function ratioFor(uploaded: number, downloaded: number): number | null {
  if (downloaded <= 0) return null;
  return Math.round((uploaded / downloaded) * 100) / 100;
}

export function toUserSummary(
  user: Selectable<UsersTable>,
  classRow?: Selectable<ClassesTable> | null,
): UserSummary {
  const className = classRow
    ? {
        slug: classRow.slug,
        name: classRow.name,
        rank: Number(classRow.rank),
        badge: classRow.badge,
        color: classRow.color,
      }
    : {
        slug: user.class_key,
        name: user.class_key,
        rank: 0,
        badge: null,
        color: null,
      };

  return {
    id: Number(user.id),
    username: user.username,
    role: user.role,
    class_key: classRow?.slug ?? user.class_key,
    class: className,
    status: user.status,
    uploaded: Number(user.uploaded),
    downloaded: Number(user.downloaded),
    raw_uploaded: Number(user.raw_uploaded ?? 0),
    raw_downloaded: Number(user.raw_downloaded ?? 0),
    bonus: Number(user.bonus),
    ratio: ratioFor(Number(user.uploaded), Number(user.downloaded)),
    seedtime: Number(user.seedtime),
    created_at: Number(user.created_at),
  };
}

/** 头像色相：用户名稳定哈希到 0..359。 */
export function hueFor(name: string): number {
  let hash = 0;
  for (const char of name) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360;
  }
  return hash;
}

export function parseMeta(json: string | null): Record<string, string | number | boolean> {
  if (!json) return {};
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const output: Record<string, string | number | boolean> = {};
    for (const [key, raw] of Object.entries(value)) {
      if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
        output[key] = raw;
      }
    }
    return output;
  } catch {
    return {};
  }
}

export type TorrentJoinRow = {
  id: number;
  name: string;
  size: number;
  files_count: number;
  promo: string;
  zero_bonus: number;
  hr?: string | null;
  /** 所在分区是否启用了 H&R 策略（由查询带上；没有就是 0）。 */
  section_hnr_enabled?: number | null;
  seeders: number;
  leechers: number;
  completed: number;
  created_at: number;
  meta_json: string | null;
  section_slug: string;
  section_name: string;
  category_slug: string;
  category_name: string;
  uploader_id: number | null;
  uploader_name: string | null;
  pin_level?: number | null;
  pin_note?: string | null;
  anonymous?: number | null;
  hot?: number | null;
  dead_at?: number | null;
  favorite_count?: number | null;
};

/**
 * 生成列表/详情用的种子摘要。
 *
 * `effective` 必须是调用方按当前促销策略算好的值 —— 不能在展示层另算一份，
 * 否则会出现「列表显示免费、结算却扣流量」这种不一致。
 */
export function toTorrentSummary(
  row: TorrentJoinRow,
  tags: string[],
  owned: boolean,
  effective: EffectivePromo = { promo: "none", source: "torrent", candidates: [] },
  favoriteCount = 0,
): TorrentSummary {
  const promo: Promo = PROMO_VALUES.has(row.promo) ? (row.promo as Promo) : "none";
  const anonymous = Number(row.anonymous ?? 0) === 1;

  return {
    id: Number(row.id),
    name: row.name,
    section: { slug: row.section_slug, name: row.section_name },
    category: { slug: row.category_slug, name: row.category_name },
    // 匿名发布时对外不暴露上传者身份；`owned` 仍按真实归属计算，
    // 这样作者自己仍能看到「这是我发布的」并可以下载。
    uploader:
      !anonymous && row.uploader_id !== null && row.uploader_name
        ? { id: Number(row.uploader_id), name: row.uploader_name, hue: hueFor(row.uploader_name) }
        : null,
    size: Number(row.size),
    files_count: Number(row.files_count),
    promo,
    effective_promo: effective,
    pin_level: Number(row.pin_level ?? 0),
    pin_note: row.pin_note ?? null,
    anonymous,
    hot: Number(row.hot ?? 0) === 1,
    dead: row.dead_at !== null && row.dead_at !== undefined,
    favorite_count: Number(row.favorite_count ?? favoriteCount),
    zero_bonus: Number(row.zero_bonus) === 1,
    // 把种子级覆盖与分区策略合起来算一次，前端不必再拿策略表。
    ...(() => {
      const mode = row.hr === "on" || row.hr === "off" ? row.hr : "inherit";
      const sectionOn = Number(row.section_hnr_enabled ?? 0) === 1;
      const enabled = mode === "off" ? false : mode === "on" ? true : sectionOn;
      return { hnr: enabled, hnr_mode: mode };
    })(),
    seeders: Number(row.seeders),
    leechers: Number(row.leechers),
    completed: Number(row.completed),
    created_at: Number(row.created_at),
    tags,
    meta: parseMeta(row.meta_json),
    owned,
    download_url: `/t/${String(row.id)}/download`,
  };
}

export function numberCount(row: { count: number | string | null } | undefined): number {
  const raw = row?.count ?? 0;
  const value = typeof raw === "string" ? Number(raw) : raw;
  return Number.isFinite(value) ? Number(value) : 0;
}
