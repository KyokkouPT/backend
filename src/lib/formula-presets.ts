import { DEFAULT_BONUS_FORMULA, DEFAULT_SEED_POINTS_FORMULA } from "@kyokkou/config";

/**
 * 魔力值 / 做种积分的预设公式模板。
 *
 * 存在的理由：DSL 灵活但学习成本高（docs/29 §7.7.64）。给站长几套现成的、
 * 语义写在名字里的公式，比让他从零写 `atan` 曲线现实得多。
 *
 * 这些只是**文本模板**：套用后仍要走正常保存流程（校验 + 写入 + 重算），
 * 不做任何隐式生效。
 */
export type FormulaPreset = {
  key: string;
  name: string;
  /** 这套公式在算什么、适合什么站；给不懂 DSL 的人看。 */
  description: string;
  /** 魔力值公式 */
  bonus: string;
  /** 做种积分公式；不叠加捐赠/勋章等倍率 */
  seedPoints: string;
};

/** 时间衰减 + 稀缺加权 + 软上限，与 NexusPHP 数学等价。 */
const CLASSIC = DEFAULT_BONUS_FORMULA;

const DECAY_ONLY = `tzero = 4
zero_weight = 0.2

A = sum(
  (1 - 10 ^ (-t.age_weeks / tzero))
  * t.size_gb
  * if(t.is_zero_bonus, zero_weight, 1)
)

result = A`;

const LINEAR_SEEDERS = `per_seeder = 0.5

result = seeders * per_seeder`;

const SIZE_ONLY = `rate_per_gb = 1.5

result = sum(t.size_gb) * rate_per_gb`;

export const FORMULA_PRESETS: FormulaPreset[] = [
  {
    key: "classic",
    name: "经典模式（NexusPHP 等价）",
    description:
      "按种子体积 × 时间衰减 × 稀缺加权求和，再用 atan 做软上限。" +
      "大种子、老种子的边际收益递减，是 NexusPHP 站点长期使用的默认口径。",
    bonus: CLASSIC,
    seedPoints: DEFAULT_SEED_POINTS_FORMULA,
  },
  {
    key: "decay_only",
    name: "仅时间衰减（无软上限）",
    description:
      "保留「新种子给得多、老种子给得少」和零魔标记，但去掉 atan 软上限。" +
      "适合想让大做种量用户拿到线性回报的站。",
    bonus: DECAY_ONLY,
    seedPoints: DECAY_ONLY,
  },
  {
    key: "linear_seeders",
    name: "简单线性（按做种数）",
    description:
      "每个在保种的种子给固定分数，不看体积、不看时间。" +
      "最简单的口径，鼓励「多种几个种子」而不是「囤大包」。",
    bonus: LINEAR_SEEDERS,
    seedPoints: LINEAR_SEEDERS,
  },
  {
    key: "size_only",
    name: "纯体积",
    description:
      "只看做种总体积，不看时间、不看稀缺、不看零魔标记。" +
      "最容易理解，但会让「早期抢下的热门大包」永久吃收益。",
    bonus: SIZE_ONLY,
    seedPoints: SIZE_ONLY,
  },
];

export function presetsFor(kind: "bonus" | "seed_points"): { key: string; name: string; description: string; formula: string }[] {
  return FORMULA_PRESETS.map((preset) => ({
    key: preset.key,
    name: preset.name,
    description: preset.description,
    formula: kind === "seed_points" ? preset.seedPoints : preset.bonus,
  }));
}
