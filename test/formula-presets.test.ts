import { describe, expect, it } from "vitest";
import { compileFormula, FormulaError, sampleFormula } from "../src/lib/bonus-formula.js";
import { FORMULA_PRESETS, presetsFor } from "../src/lib/formula-presets.js";

/**
 * 预设公式模板。
 *
 * 这些是给"不懂 DSL 的站长"用的入口，所以最要紧的不是风格好看，
 * 而是**每一套都必须能编译、能算出有限结果** —— 点了套用却保存失败，
 * 比没有预设更糟。
 */
describe("公式预设", () => {
  it("每套预设都能编译（bonus 与 seed_points 两套都验）", () => {
    expect(FORMULA_PRESETS.length).toBeGreaterThanOrEqual(3);
    for (const preset of FORMULA_PRESETS) {
      for (const kind of ["bonus", "seed_points"] as const) {
        const formula = presetsFor(kind).find((item) => item.key === preset.key)!.formula;
        expect(() => compileFormula(formula), `${preset.key}/${kind}`).not.toThrow();
      }
    }
  });

  it("每套预设都能算出有限且非负的结果", () => {
    for (const preset of FORMULA_PRESETS) {
      for (const kind of ["bonus", "seed_points"] as const) {
        const formula = presetsFor(kind).find((item) => item.key === preset.key)!.formula;
        const evaluation = sampleFormula(formula);
        expect(Number.isFinite(evaluation.result), `${preset.key}/${kind}`).toBe(true);
        expect(evaluation.result, `${preset.key}/${kind}`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("线性预设确实是「做种数 × 系数」", () => {
    const formula = presetsFor("bonus").find((item) => item.key === "linear_seeders")!.formula;
    const evaluation = sampleFormula(formula);
    // 样例上下文有 2 个做种，per_seeder = 0.5
    expect(evaluation.result).toBeCloseTo(1, 6);
  });

  it("纯体积预设不看时间与零魔标记：结果等于体积乘系数", () => {
    const formula = presetsFor("bonus").find((item) => item.key === "size_only")!.formula;
    const evaluation = sampleFormula(formula);
    // 用另一种写法算同一件事，顺便验证 sum(t.size_gb) 与 total_gb 一致。
    const direct = sampleFormula("result = total_gb * 1.5");
    expect(evaluation.result).toBeCloseTo(direct.result, 6);
    expect(evaluation.result).toBeGreaterThan(0);
  });

  it("kind 只影响返回的公式文本，不影响预设条数与顺序", () => {
    const bonus = presetsFor("bonus");
    const seedPoints = presetsFor("seed_points");
    expect(seedPoints.map((item) => item.key)).toEqual(bonus.map((item) => item.key));
    // 经典模式两套公式不同（做种积分不叠捐赠倍率）
    const classicBonus = bonus.find((item) => item.key === "classic")!.formula;
    const classicSeed = seedPoints.find((item) => item.key === "classic")!.formula;
    expect(classicBonus).not.toBe(classicSeed);
  });

  it("预设公式出错时抛的是 FormulaError（保存前校验依赖这个类型）", () => {
    expect(() => compileFormula("result = (((")).toThrow(FormulaError);
  });
});
