/**
 * H&R 达标判定。
 *
 * 两个维度：
 * - **做种时长**：认领后累计做种的秒数；
 * - **分享率**：该种子的 `snatch.uploaded / snatch.downloaded`（**不是**全站分享率）。
 *
 * 四种模式：
 * - `seed_time`：只要做种够时长（历史行为，默认）；
 * - `ratio`：只要分享率够；
 * - `either`：**任一**满足即达标（宽松，鼓励保种）；
 * - `both`：两个都满足才算达标（最严）。
 *
 * 判定所需参数全部从**义务行**读取，不从策略读取 ——
 * 义务创建时把 `requirement` / `min_ratio` / `required_seconds` 快照下来，
 * 之后改策略不改变历史义务的结果（这一点有测试锁住）。
 */

export type HnrRequirement = "seed_time" | "ratio" | "either" | "both";

/** 所有合法模式，供契约与规范化共用。 */
export const HNR_REQUIREMENTS = ["seed_time", "ratio", "either", "both"] as const;

/** 收口非法值：只接受四种模式，其余一律退回 seed_time（历史行为）。 */
export function normalizeHnrRequirement(raw: string): HnrRequirement {
  return raw === "ratio" || raw === "either" || raw === "both" ? raw : "seed_time";
}

export type HnrVerdictInput = {
  requirement: string;
  requiredSeconds: number;
  seededSeconds: number;
  minRatio: number;
  uploaded: number;
  downloaded: number;
};

export type HnrVerdict = {
  /** 是否达标。 */
  reached: boolean;
  seedTimeOk: boolean;
  ratioOk: boolean;
  /** 实际分享率；下载为 0 时按「无穷大」处理，直接算达标。 */
  ratio: number | null;
};

/** 分享率：下载为 0 视为达标（没有可分享的下载量，不该因此永远不达标）。 */
export function shareRatio(uploaded: number, downloaded: number): number | null {
  if (downloaded <= 0) return null;
  return uploaded / downloaded;
}

export function evaluateHnrVerdict(input: HnrVerdictInput): HnrVerdict {
  const requirement = normalizeHnrRequirement(input.requirement);

  const seedTimeOk = input.seededSeconds >= input.requiredSeconds;
  const ratio = shareRatio(input.uploaded, input.downloaded);
  // 没有下载量（ratio === null）算分享率达标：否则"下了一点点就停"会永远不达标。
  const ratioOk = ratio === null ? true : ratio >= input.minRatio;

  const reached =
    requirement === "seed_time"
      ? seedTimeOk
      : requirement === "ratio"
        ? ratioOk
        : requirement === "either"
          ? seedTimeOk || ratioOk
          : seedTimeOk && ratioOk;

  return { reached, seedTimeOk, ratioOk, ratio };
}

/** 判定这个模式是否需要读取 snatch 的流量数据（避免无谓查询）。 */
export function needsTrafficStats(requirement: string): boolean {
  return requirement === "ratio" || requirement === "either" || requirement === "both";
}
