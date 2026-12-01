import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { evaluateHnrVerdict, needsTrafficStats, shareRatio } from "../src/lib/hnr-verdict.js";
import { evaluateHnr, settleHnr } from "../src/lib/hnr.js";
import { createTestContext, type TestContext } from "./helpers.js";

/**
 * H&R 的两个指标与三种组合模式。
 *
 * 重点：
 * 1. `seed_time` 保持历史行为（只看做种时长）；
 * 2. `ratio` / `both` 按**这颗种子**的 snatch 流量判定，不是全站分享率；
 * 3. 义务行快照 `requirement`/`min_ratio`，改策略**不追溯**已有义务。
 */

let ctx: TestContext;
let userId = 0;
let torrentId = 0;

beforeAll(async () => {
  ctx = await createTestContext();
  const user = await ctx.db
    .selectFrom("users")
    .select("id")
    .where("username", "=", "axue")
    .executeTakeFirstOrThrow();
  userId = Number(user.id);
  const torrent = await ctx.db
    .selectFrom("torrents")
    .select(["id", "size"])
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .executeTakeFirstOrThrow();
  torrentId = Number(torrent.id);
});

beforeEach(async () => {
  await ctx.db.deleteFrom("hnr_obligations").execute();
  await ctx.db.deleteFrom("snatches").where("user_id", "=", userId).execute();
  await ctx.db.updateTable("users").set({ seedtime: 0 }).where("id", "=", userId).execute();

  // 只有一条全局策略参与判定，先清掉所有分区策略避免干扰。
  await ctx.db.deleteFrom("hnr_policies").execute();
  await ctx.db
    .insertInto("hnr_policies")
    .values({
      section_id: null,
      enabled: 1,
      include_rate: 0,
      min_download: 0,
      seed_seconds: 3600,
      deadline_days: 30,
      exempt_json: null,
      requirement: "seed_time",
      min_ratio: 1,
      exempt_min_class_rank: 0,
      created_at: Date.now(),
    })
    .execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

async function setPolicy(patch: Record<string, unknown>): Promise<void> {
  await ctx.db.updateTable("hnr_policies").set(patch as never).where("section_id", "is", null).execute();
}

async function setTraffic(uploaded: number, downloaded: number): Promise<void> {
  await ctx.db.deleteFrom("snatches").where("user_id", "=", userId).where("torrent_id", "=", torrentId).execute();
  await ctx.db
    .insertInto("snatches")
    .values({
      user_id: userId,
      torrent_id: torrentId,
      uploaded,
      downloaded,
      seedtime: 0,
      last_announce_at: Date.now(),
      status: "seeding",
      completed_at: null,
    })
    .execute();
}

/**
 * 注意：`seeded_seconds` 是义务行自己的累加器（来自 announce 的增量），
 * 不读 snatch.seedtime。所以换流量数据不会清掉已累计的做种秒数。
 */
async function announce(seededDelta = 0): Promise<void> {
  await announceWithDownload(2048, seededDelta);
}

/** 指定累计下载量，用于验证「作废后重新下载」的判定。 */
async function announceWithDownload(downloaded: number, seededDelta = 0): Promise<void> {
  await evaluateHnr(ctx.db, {
    userId,
    torrentId,
    sectionId: null,
    torrentSize: 1024,
    downloaded,
    seededSecondsDelta: seededDelta,
    isSeeding: seededDelta > 0,
    completedNow: true,
    torrentHr: "inherit",
  });
}

async function obligation() {
  return ctx.db
    .selectFrom("hnr_obligations")
    .selectAll()
    .where("user_id", "=", userId)
    .where("torrent_id", "=", torrentId)
    .executeTakeFirstOrThrow();
}

describe("判定纯函数", () => {
  it("shareRatio：下载为 0 视为 null（即达标）", () => {
    expect(shareRatio(100, 0)).toBeNull();
    expect(shareRatio(100, 50)).toBe(2);
  });

  it("seed_time 模式只看时长", () => {
    const reached = evaluateHnrVerdict({
      requirement: "seed_time",
      requiredSeconds: 3600,
      seededSeconds: 3600,
      minRatio: 99,
      uploaded: 0,
      downloaded: 100,
    });
    expect(reached.reached).toBe(true); // 分享率极差也不影响
  });

  it("ratio 模式只看分享率", () => {
    const ok = evaluateHnrVerdict({
      requirement: "ratio",
      requiredSeconds: 3600,
      seededSeconds: 0,
      minRatio: 1.5,
      uploaded: 200,
      downloaded: 100,
    });
    expect(ok.reached).toBe(true);

    const notOk = evaluateHnrVerdict({
      requirement: "ratio",
      requiredSeconds: 3600,
      seededSeconds: 99999,
      minRatio: 1.5,
      uploaded: 100,
      downloaded: 100,
    });
    expect(notOk.reached).toBe(false); // 做种再久也没用
  });

  it("either 模式任一满足即可", () => {
    const onlySeed = evaluateHnrVerdict({
      requirement: "either",
      requiredSeconds: 3600,
      seededSeconds: 3600,
      minRatio: 9,
      uploaded: 0,
      downloaded: 100,
    });
    expect(onlySeed.reached).toBe(true);

    const onlyRatio = evaluateHnrVerdict({
      requirement: "either",
      requiredSeconds: 3600,
      seededSeconds: 0,
      minRatio: 1,
      uploaded: 200,
      downloaded: 100,
    });
    expect(onlyRatio.reached).toBe(true);

    const neither = evaluateHnrVerdict({
      requirement: "either",
      requiredSeconds: 3600,
      seededSeconds: 10,
      minRatio: 9,
      uploaded: 100,
      downloaded: 100,
    });
    expect(neither.reached).toBe(false);
  });

  it("both 模式必须两个都满足", () => {
    const onlySeed = evaluateHnrVerdict({
      requirement: "both",
      requiredSeconds: 3600,
      seededSeconds: 3600,
      minRatio: 1,
      uploaded: 50,
      downloaded: 100,
    });
    expect(onlySeed.reached).toBe(false);

    const onlyRatio = evaluateHnrVerdict({
      requirement: "both",
      requiredSeconds: 3600,
      seededSeconds: 10,
      minRatio: 1,
      uploaded: 200,
      downloaded: 100,
    });
    expect(onlyRatio.reached).toBe(false);

    const bothOk = evaluateHnrVerdict({
      requirement: "both",
      requiredSeconds: 3600,
      seededSeconds: 3600,
      minRatio: 1,
      uploaded: 200,
      downloaded: 100,
    });
    expect(bothOk.reached).toBe(true);
  });

  it("未知模式退回 seed_time（不因脏数据放行或误判）", () => {
    const verdict = evaluateHnrVerdict({
      requirement: "garbage",
      requiredSeconds: 3600,
      seededSeconds: 10,
      minRatio: 0,
      uploaded: 1000,
      downloaded: 1,
    });
    expect(verdict.reached).toBe(false);
  });

  it("needsTrafficStats 只在需要分享率时为真", () => {
    expect(needsTrafficStats("seed_time")).toBe(false);
    expect(needsTrafficStats("ratio")).toBe(true);
    expect(needsTrafficStats("either")).toBe(true);
    expect(needsTrafficStats("both")).toBe(true);
  });
});

describe("接入 announce 的判定", () => {
  it("新建义务时快照 requirement / min_ratio", async () => {
    await setPolicy({ requirement: "both", min_ratio: 2 });
    await setTraffic(0, 0);
    await announce(0);

    const row = await obligation();
    expect(row.requirement).toBe("both");
    expect(Number(row.min_ratio)).toBe(2);
  });

  it("ratio 模式：分享率达标即 reached，无需做种", async () => {
    await setPolicy({ requirement: "ratio", min_ratio: 1 });
    await setTraffic(0, 0);
    await announce(0);
    // 先造出义务，再补流量
    await setTraffic(300, 100);
    await announce(0);

    const row = await obligation();
    expect(row.status).toBe("reached");
  });

  it("both 模式：只做种够但分享率不足，仍是 inspecting", async () => {
    await setPolicy({ requirement: "both", min_ratio: 2 });
    await setTraffic(10, 100); // 分享率 0.1
    await announce(0);
    await announce(3600); // 做种达标

    const row = await obligation();
    expect(row.status).toBe("inspecting");
  });

  it("both 模式：补足分享率后 reached", async () => {
    await setPolicy({ requirement: "both", min_ratio: 2 });
    await setTraffic(10, 100);
    await announce(3600); // 做种已达标，分享率 0.1 不足
    expect((await obligation()).status).toBe("inspecting");

    await setTraffic(200, 100); // 分享率变成 2
    await announce(0); // 做种秒数保留在义务行上，不需要再累加
    expect((await obligation()).status).toBe("reached");
  });

  it("改策略不追溯：义务快照保留创建时的模式", async () => {
    await setPolicy({ requirement: "seed_time", min_ratio: 1 });
    await setTraffic(10, 100);
    await announce(0);
    await announce(3600);
    expect((await obligation()).status).toBe("reached");

    // 事后把策略改成 both + 高门槛
    await setPolicy({ requirement: "both", min_ratio: 99 });
    // 已有义务已 reached，结算不会把它改回未达标
    await settleHnr(ctx.db);
    expect((await obligation()).status).toBe("reached");
  });
});

describe("settleHnr 的定时结算", () => {
  it("ratio 模式在结算时按流量判定", async () => {
    await setPolicy({ requirement: "ratio", min_ratio: 1 });
    await setTraffic(0, 0);
    await announce(0);

    // 到期，但分享率已达标
    await ctx.db
      .updateTable("hnr_obligations")
      .set({ deadline_at: Date.now() - 1000 })
      .where("user_id", "=", userId)
      .execute();
    await setTraffic(500, 100);
    await settleHnr(ctx.db);

    expect((await obligation()).status).toBe("reached");
  });

  it("both 模式到期时只满足一个 → unreached", async () => {
    await setPolicy({ requirement: "both", min_ratio: 1 });
    await setTraffic(500, 100); // 分享率达标
    await announce(0);

    await ctx.db
      .updateTable("hnr_obligations")
      .set({ deadline_at: Date.now() - 1000 })
      .where("user_id", "=", userId)
      .execute();
    await settleHnr(ctx.db);

    // 做种 0 秒，只有分享率达标 → 不达标
    expect((await obligation()).status).toBe("unreached");
  });
});

describe("全站总开关", () => {
  async function setGlobalEnabled(enabled: boolean): Promise<void> {
    const value = JSON.stringify({ enabled, allow_new_policies: true });
    await ctx.db
      .insertInto("site_settings")
      .values({ key: "hnr", value_json: value, updated_at: Date.now() })
      .onConflict((oc) => oc.column("key").doUpdateSet({ value_json: value, updated_at: Date.now() }))
      .execute();
  }

  it("关闭后不再产生新义务", async () => {
    await setGlobalEnabled(false);
    await setPolicy({ requirement: "seed_time" });
    await announce(0);

    expect(
      await ctx.db.selectFrom("hnr_obligations").select("id").where("user_id", "=", userId).execute(),
    ).toHaveLength(0);
  });

  it("关闭后已有义务自动作废（不扣分、不再考察）", async () => {
    await setGlobalEnabled(true);
    await setPolicy({ requirement: "seed_time" });
    await setTraffic(0, 0);
    await announce(0);
    expect((await obligation()).status).toBe("inspecting");

    // 关掉总开关：下一次 announce 会把进行中的作废
    await setGlobalEnabled(false);
    await announce(3600);

    const row = await obligation();
    expect(row.status).toBe("voided");
    expect(row.resolved_at).not.toBeNull();
  });

  it("作废后即使做种达标也不会改回 reached", async () => {
    await setGlobalEnabled(true);
    await setPolicy({ requirement: "seed_time" });
    await announce(0);
    await setGlobalEnabled(false);
    await announce(7200);

    expect((await obligation()).status).toBe("voided");
  });

  it("作废只影响 inspecting，已达标/已未达标保持原状", async () => {
    await setGlobalEnabled(true);
    await setPolicy({ requirement: "seed_time" });
    await setTraffic(0, 0);
    // 先建出义务（这次不带做种增量），再累加到达标
    await announce(0);
    await announce(3600);
    expect((await obligation()).status).toBe("reached");

    await setGlobalEnabled(false);
    await announce(0);
    expect((await obligation()).status).toBe("reached");
  });

  it("缺 hnr 设置时按开启处理（升级不改变现状）", async () => {
    await ctx.db.deleteFrom("site_settings").where("key", "=", "hnr").execute();
    await setPolicy({ requirement: "seed_time" });
    await announce(0);
    expect(
      await ctx.db.selectFrom("hnr_obligations").select("id").where("user_id", "=", userId).execute(),
    ).toHaveLength(1);
  });
});

describe("关闭后再开启的语义", () => {
  async function setGlobalEnabled(enabled: boolean): Promise<void> {
    const value = JSON.stringify({ enabled, allow_new_policies: true });
    await ctx.db
      .insertInto("site_settings")
      .values({ key: "hnr", value_json: value, updated_at: Date.now() })
      .onConflict((oc) => oc.column("key").doUpdateSet({ value_json: value, updated_at: Date.now() }))
      .execute();
  }

  it("作废后重新下载（下载量增长过门槛）→ 重置为新的 inspecting 义务", async () => {
    await setGlobalEnabled(true);
    await setPolicy({ requirement: "seed_time", include_rate: 0, min_download: 0 });
    await setTraffic(0, 0);

    // 首次下载触发义务（downloaded=2048）
    await announce(0);
    expect((await obligation()).status).toBe("inspecting");

    // 关停 → 作废，基线记为当时的下载量
    await setGlobalEnabled(false);
    await announce(0);
    const voided = await obligation();
    expect(voided.status).toBe("voided");
    expect(Number(voided.reset_downloaded)).toBe(2048);

    // 重新开启，用户删了文件重新下载 → downloaded 继续增长
    await setGlobalEnabled(true);
    await announceWithDownload(4096);

    const rearmed = await obligation();
    expect(rearmed.status).toBe("inspecting");
    expect(Number(rearmed.seeded_seconds)).toBe(0); // 重置：做种秒数清零
    expect(rearmed.reset_downloaded).toBeNull();
    expect(await ctx.db.selectFrom("hnr_obligations").select("id").where("user_id", "=", userId).execute()).toHaveLength(1);
  });

  it("已达标（终态）后重新下载 → 从 0 重新算到门槛才重开", async () => {
    await setGlobalEnabled(true);
    // 门槛 4096
    await setPolicy({ requirement: "seed_time", include_rate: 0, min_download: 4096 });
    await setTraffic(0, 0);
    await announceWithDownload(4096);
    await announceWithDownload(4096, 3600); // 做种达标
    const reached = await obligation();
    expect(reached.status).toBe("reached");
    // 终态记录了下载基线
    expect(Number(reached.reset_downloaded)).toBe(4096);

    // 删了重下：增量 2000 < 门槛 → 不重开
    await announceWithDownload(6096);
    expect((await obligation()).status).toBe("reached");

    // 再下到 8192，增量 4096 达标 → 重开为 inspecting，且做种清零
    await announceWithDownload(8192);
    const rearmed = await obligation();
    expect(rearmed.status).toBe("inspecting");
    expect(Number(rearmed.seeded_seconds)).toBe(0);
    expect(rearmed.reset_downloaded).toBeNull();
  });

  it("进行中（inspecting）时继续下载 → 只累计做种，不重置进度", async () => {
    await setGlobalEnabled(true);
    await setPolicy({ requirement: "seed_time", include_rate: 0, min_download: 0 });
    await setTraffic(0, 0);
    await announce(0);
    await announce(600); // 做种 600 秒

    // 还没到 3600，继续下载更多
    await announceWithDownload(9999, 600);

    const row = await obligation();
    expect(row.status).toBe("inspecting");
    // 进度累加，没有归零
    expect(Number(row.seeded_seconds)).toBe(1200);
  });

  it("作废后重新下载但没到门槛 → 保持 voided；到了门槛才重新开始", async () => {
    await setGlobalEnabled(true);
    // 门槛 4096 字节：作废时下载了 2048，重下必须再涨够 4096 才触发
    await setPolicy({ requirement: "seed_time", include_rate: 0, min_download: 4096 });
    await setTraffic(0, 0);
    await announceWithDownload(4096); // 首次达到门槛，建义务
    expect((await obligation()).status).toBe("inspecting");

    await setGlobalEnabled(false);
    await announceWithDownload(4096); // 作废，基线 = 4096
    expect((await obligation()).status).toBe("voided");

    await setGlobalEnabled(true);

    // 只多下了 1000，增量 < 门槛 → 还是 voided
    await announceWithDownload(5096);
    expect((await obligation()).status).toBe("voided");

    // 再下到 8192，增量 = 4096，正好达到门槛 → 重新开始
    await announceWithDownload(8192);
    const rearmed = await obligation();
    expect(rearmed.status).toBe("inspecting");
    expect(Number(rearmed.seeded_seconds)).toBe(0);
  });

  it("作废后只是继续做种（下载量没涨）→ 保持 voided，不复活", async () => {
    await setGlobalEnabled(true);
    await setPolicy({ requirement: "seed_time" });
    await announce(0);
    await setGlobalEnabled(false);
    await announce(0);
    expect((await obligation()).status).toBe("voided");

    await setGlobalEnabled(true);
    await announce(3600); // 做种够了但没重新下载

    expect((await obligation()).status).toBe("voided");
  });

  it("重新开启后：老的 voided 不复活，也不会因为再 announce 而变成新义务", async () => {
    await setGlobalEnabled(true);
    await setPolicy({ requirement: "seed_time" });
    await announce(0);
    await setGlobalEnabled(false);
    await announce(0);
    expect((await obligation()).status).toBe("voided");

    // 重新开启，用户继续 announce（这颗种子早就下完了）
    await setGlobalEnabled(true);
    await announce(3600);

    const row = await obligation();
    // 保持 voided：不复活、不重新计时、也不新建第二条
    expect(row.status).toBe("voided");
    expect(Number(row.seeded_seconds)).toBe(0);
    expect(
      await ctx.db
        .selectFrom("hnr_obligations")
        .select("id")
        .where("user_id", "=", userId)
        .where("torrent_id", "=", torrentId)
        .execute(),
    ).toHaveLength(1);
  });

  it("重新开启后：关闭期间下完的种子，开启后第一次 announce 仍会建义务", async () => {
    await setGlobalEnabled(false);

    // 关闭期间用户下了一颗新种子（这里复用同一颗但要先清掉旧记录模拟"新种子"）
    await ctx.db.deleteFrom("hnr_obligations").execute();
    await setTraffic(0, 0);

    await setGlobalEnabled(true);
    await setPolicy({ requirement: "seed_time" });
    await announce(0);

    expect(
      await ctx.db.selectFrom("hnr_obligations").select("id").where("torrent_id", "=", torrentId).execute(),
    ).toHaveLength(1);
  });
});
