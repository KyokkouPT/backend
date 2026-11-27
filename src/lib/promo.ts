import type { EffectivePromo, Promo, PromoPolicy, PromoSource } from "@kyokkou/contracts";

/**
 * 促销生效计算。
 *
 * 设计要点：
 * - 单种促销存在 `torrents.promo`，全站促销与自动规则存在策略里；
 * - 生效值由 `resolveEffectivePromo` 统一算出，**浏览页展示**与
 *   **Tracker 流量结算**必须用同一个函数，否则会出现「页面显示免费但照扣流量」；
 * - 叠加方式由策略的 `stack_mode` 决定，默认取最优惠（`best`）。
 *
 * 优惠程度排序（数字越小越优惠）：
 *   free(0) < 30(1) < 50(2) < 2x(3) < none(4)
 *
 * 注意 `2x` 与 `free` 不是同一维度：2x 只放大上传，free 只免除下载。
 * 所以在 `stack` 模式下它们可以相乘，而在 `best` 模式下按上表取一个。
 */

/** 优惠程度：数字越小越优惠。 */
const PROMO_RANK: Record<Promo, number> = {
  free: 0,
  "30": 1,
  "50": 2,
  "2x": 3,
  none: 4,
};

/** 促销对下载量的系数（1 表示不打折）。 */
export function downloadFactorOf(promo: Promo): number {
  switch (promo) {
    case "free":
      return 0;
    case "50":
      return 0.5;
    case "30":
      return 0.3;
    default:
      return 1;
  }
}

/** 促销对上传量的系数。 */
export function uploadFactorOf(promo: Promo): number {
  return promo === "2x" ? 2 : 1;
}

export const DEFAULT_PROMO_POLICY: PromoPolicy = {
  site_promo: "none",
  site_promo_ends_at: null,
  stack_mode: "best",
  expire_promo: "none",
  random_enabled: false,
  random_chance_percent: 0,
  large_torrent_bytes: 0,
  large_torrent_promo: "none",
};

function isPromo(value: string): value is Promo {
  return value === "free" || value === "2x" || value === "50" || value === "30" || value === "none";
}

/** 把库里读出的字符串收敛成合法 Promo，避免脏数据把结算搞崩。 */
export function normalizePromo(value: string | null | undefined): Promo {
  return typeof value === "string" && isPromo(value) ? value : "none";
}

export type ResolveInput = {
  /** 单种设置值（`torrents.promo`）。 */
  torrentPromo: Promo;
  /** 种子体积，用于大种子自动促销。 */
  size: number;
  /** 判定全站促销是否仍有效。 */
  now: number;
  policy: PromoPolicy;
};

/**
 * 计算生效促销。
 *
 * 纯函数：不读数据库、不用随机数。随机促销在**写入时**决定（见 `rollRandomPromo`），
 * 这样同一个种子每次结算的结果稳定，不会出现「刷新一次促销就变了」。
 */
export function resolveEffectivePromo(input: ResolveInput): EffectivePromo {
  const { torrentPromo, size, now, policy } = input;
  const candidates: { promo: Promo; source: PromoSource }[] = [];

  if (torrentPromo !== "none") {
    candidates.push({ promo: torrentPromo, source: "torrent" });
  }

  const siteActive =
    policy.site_promo !== "none" &&
    (policy.site_promo_ends_at === null || policy.site_promo_ends_at > now);
  if (siteActive) {
    candidates.push({ promo: policy.site_promo, source: "site" });
  }

  const largeActive =
    policy.large_torrent_promo !== "none" &&
    policy.large_torrent_bytes > 0 &&
    size >= policy.large_torrent_bytes;
  if (largeActive) {
    candidates.push({ promo: policy.large_torrent_promo, source: "auto" });
  }

  if (candidates.length === 0) {
    return { promo: "none", source: "torrent", candidates: [] };
  }

  if (policy.stack_mode === "site_override" && siteActive) {
    // 全站促销直接覆盖单种：自动规则仍参与，但取其中更优惠的一个。
    const pool = candidates.filter((item) => item.source !== "torrent");
    const best = pickBest(pool);
    return { promo: best.promo, source: best.source, candidates: sortCandidates(candidates) };
  }

  if (policy.stack_mode === "stack") {
    const stacked = stackPromos(candidates);
    return {
      promo: stacked.promo,
      // 叠加结果没有单一来源，标记为最优惠的那条来源，便于前端解释。
      source: pickBest(candidates).source,
      candidates: sortCandidates(candidates),
    };
  }

  const best = pickBest(candidates);
  return { promo: best.promo, source: best.source, candidates: sortCandidates(candidates) };
}

function pickBest(candidates: { promo: Promo; source: PromoSource }[]): {
  promo: Promo;
  source: PromoSource;
} {
  return [...candidates].sort((a, b) => PROMO_RANK[a.promo] - PROMO_RANK[b.promo])[0]!;
}

function sortCandidates(
  candidates: { promo: Promo; source: PromoSource }[],
): { promo: Promo; source: PromoSource }[] {
  return [...candidates].sort((a, b) => PROMO_RANK[a.promo] - PROMO_RANK[b.promo]);
}

/**
 * 相乘叠加。
 *
 * 上传与下载是两个维度：
 * - 下载系数取所有促销里最小的（free 直接 0）；
 * - 上传系数取所有促销里最大的（2x 为 2）。
 *
 * 组合出最接近「相乘」语义的合法 Promo。因为 Promo 是枚举而非任意倍率，
 * 这里只表达能表达的结果：下载被免则 free；上传双倍且下载不打折则 2x；
 * 其余情况以下载折扣优先（下载免/折比上传加成更影响用户观感）。
 */
function stackPromos(candidates: { promo: Promo; source: PromoSource }[]): { promo: Promo } {
  const download = Math.min(...candidates.map((item) => downloadFactorOf(item.promo)));
  const upload = Math.max(...candidates.map((item) => uploadFactorOf(item.promo)));

  if (download === 0) return { promo: "free" };
  if (download === 0.3) return { promo: "30" };
  if (download === 0.5) return { promo: "50" };
  if (upload > 1) return { promo: "2x" };
  return { promo: "none" };
}

/**
 * 随机促销抽取。
 *
 * 只在**上传时**调用一次并把结果写进 `torrents.promo`，这样同一份种子
 * 的促销是稳定的；不在每次 announce 时重掷。
 *
 * `random` 可注入，便于测试与可复现。
 */
export function rollRandomPromo(
  policy: PromoPolicy,
  random: () => number = Math.random,
): Promo | null {
  if (!policy.random_enabled || policy.random_chance_percent <= 0) return null;
  if (random() * 100 >= policy.random_chance_percent) return null;

  // 命中后在各促销间均匀抽取（不含 none：命中即给一个真实促销）。
  const pool: Promo[] = ["free", "2x", "50", "30"];
  const index = Math.min(pool.length - 1, Math.floor(random() * pool.length));
  return pool[index] ?? null;
}

/** 促销到期后的转换值；未配置时返回 null，表示不做转换。 */
export function expiredPromoOf(policy: PromoPolicy): Promo | null {
  return policy.expire_promo === "none" ? null : policy.expire_promo;
}

/** 便捷封装：按策略算出某个种子的生效促销值。 */
export function effectivePromoFor(
  policy: PromoPolicy,
  torrentPromo: string,
  size: number,
  now = Date.now(),
): Promo {
  return resolveEffectivePromo({
    torrentPromo: normalizePromo(torrentPromo),
    size,
    now,
    policy,
  }).promo;
}
