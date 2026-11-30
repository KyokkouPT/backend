import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@kyokkou/config";
import { createTestContext, type TestContext } from "./helpers.js";
import { loadSettings } from "../src/lib/settings.js";

/**
 * 设置深合并。
 *
 * 加新字段时，老库里的 `site_settings.<group>` 是**没有该字段的快照**。
 * 如果只是按键整体覆盖，新字段就变成 undefined，用到它的接口直接 500。
 * 这个 bug 在容器里先炸过一次（economy 缺 request_vote_days），
 * 在真实站点升级时同样会炸，所以单独锁一条用例。
 */
let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("loadSettings", () => {
  it("库里存的旧 economy 对象不会吞掉新增字段", async () => {
    // 模拟升级前存下的快照：只有老字段
    await ctx.db.deleteFrom("site_settings").where("key", "=", "economy").execute();
    await ctx.db
      .insertInto("site_settings")
      .values({
        key: "economy",
        value_json: JSON.stringify({
          bonus_enabled: false,
          exchange_enabled: true,
          request_min_bounty: 700,
          request_max_bounty: 9000,
        }),
        updated_at: Date.now(),
      })
      .execute();

    const settings = await loadSettings(ctx.db);
    // 老字段按库里的值
    expect(settings.economy.bonus_enabled).toBe(false);
    expect(settings.economy.request_min_bounty).toBe(700);
    // 新字段回落到默认值，而不是 undefined
    expect(settings.economy.request_vote_days).toBe(DEFAULT_SETTINGS.economy.request_vote_days);
    expect(settings.economy.request_min_votes).toBe(DEFAULT_SETTINGS.economy.request_min_votes);
  });

  it("损坏的 JSON 保留默认值", async () => {
    await ctx.db.deleteFrom("site_settings").where("key", "=", "site").execute();
    await ctx.db
      .insertInto("site_settings")
      .values({ key: "site", value_json: "{not json", updated_at: Date.now() })
      .execute();

    const settings = await loadSettings(ctx.db);
    expect(settings.site).toEqual(DEFAULT_SETTINGS.site);
  });

  it("未知字段被忽略，不会污染设置", async () => {
    await ctx.db.deleteFrom("site_settings").where("key", "=", "economy").execute();
    await ctx.db
      .insertInto("site_settings")
      .values({
        key: "economy",
        value_json: JSON.stringify({ ...DEFAULT_SETTINGS.economy, legacy_field: 1 }),
        updated_at: Date.now(),
      })
      .execute();

    const settings = await loadSettings(ctx.db);
    expect("legacy_field" in settings.economy).toBe(false);
    expect(settings.economy.request_min_bounty).toBe(DEFAULT_SETTINGS.economy.request_min_bounty);
  });
});
