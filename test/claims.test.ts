import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";
import { createClaim, giveUpClaim, listMyClaims, settleClaims, type ClaimsPolicy } from "../src/lib/claims.js";

/**
 * 种子认领。
 *
 * 重点：
 * 1. 只允许认领「无人做种」的种子（有人保种就没必要占任务名额）；
 * 2. 进度用基线差值算（seedtime / snatch.uploaded），重复结算不重复计数；
 * 3. 主动放弃比到期未达标扣得少；已达标时放弃不扣；
 * 4. 结算幂等：跑两次不会二次扣费；
 * 5. 默认关闭。
 */

let ctx: TestContext;
let admin: LoggedIn;
let axue: LoggedIn;
let torrentId = 0;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

const POLICY: ClaimsPolicy = {
  enabled: true,
  ttl_days: 30,
  max_per_user: 2,
  max_per_torrent: 5,
  standard_seed_hours: 300,
  standard_uploaded_times: 2,
  give_up_deduct: 400,
  unreached_deduct: 600,
};

async function setPolicy(patch: Partial<ClaimsPolicy>): Promise<void> {
  const row = await ctx.db
    .selectFrom("site_settings")
    .select("value_json")
    .where("key", "=", "claims")
    .executeTakeFirst();
  const current = row ? (JSON.parse(row.value_json) as Record<string, unknown>) : {};
  const value = JSON.stringify({ ...POLICY, ...current, ...patch });
  await ctx.db
    .insertInto("site_settings")
    .values({ key: "claims", value_json: value, updated_at: Date.now() })
    .onConflict((oc) => oc.column("key").doUpdateSet({ value_json: value, updated_at: Date.now() }))
    .execute();
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  axue = await login(ctx.app, "axue", TEST_PASSWORD);

  const torrent = await ctx.db
    .selectFrom("torrents")
    .select(["id"])
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .executeTakeFirstOrThrow();
  torrentId = Number(torrent.id);
});

beforeEach(async () => {
  await ctx.db.deleteFrom("claims").execute();
  await ctx.db.updateTable("users").set({ bonus: 10000, seedtime: 0 }).execute();
  await ctx.db.updateTable("torrents").set({ seeders: 0 }).where("id", "=", torrentId).execute();
  await ctx.db.deleteFrom("snatches").where("user_id", "=", axue.userId).execute();
  await setPolicy({ enabled: true });
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("发起认领", () => {
  it("无人做种时可以认领，返回 201", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/claim`,
      headers: headers(axue),
    });
    expect(res.statusCode).toBe(201);

    const row = await ctx.db.selectFrom("claims").selectAll().executeTakeFirstOrThrow();
    expect(row.status).toBe("active");
    expect(Number(row.expires_at)).toBeGreaterThan(Date.now());
  });

  it("有人做种时拒绝", async () => {
    await ctx.db.updateTable("torrents").set({ seeders: 3 }).where("id", "=", torrentId).execute();
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/claim`,
      headers: headers(axue),
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("claim_has_seeders");
  });

  it("重复认领同一颗种子返回 409", async () => {
    await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });
    await expect(
      createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY }),
    ).rejects.toMatchObject({ code: "claim_exists" });
  });

  it("站点关闭时拒绝", async () => {
    await setPolicy({ enabled: false });
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/claim`,
      headers: headers(axue),
    });
    expect(res.statusCode).toBe(403);
    expect((res.json() as { code: string }).code).toBe("claim_disabled");
  });

  it("每人同时认领数受限", async () => {
    // max_per_user = 2，先占满
    const others = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .where("id", "!=", torrentId)
      .limit(2)
      .execute();
    for (const row of others) {
      await ctx.db.updateTable("torrents").set({ seeders: 0 }).where("id", "=", Number(row.id)).execute();
      await createClaim(ctx.db, { userId: axue.userId, torrentId: Number(row.id), policy: POLICY });
    }

    await expect(
      createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY }),
    ).rejects.toMatchObject({ code: "claim_user_limit" });
  });
});

describe("进度与达标", () => {
  it("做种时长按基线差值计算", async () => {
    const id = await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });
    // 认领后做种 300 小时
    await ctx.db
      .updateTable("users")
      .set({ seedtime: 300 * 3600 })
      .where("id", "=", axue.userId)
      .execute();

    // 到期后结算
    await ctx.db
      .updateTable("claims")
      .set({ expires_at: Date.now() - 1000 })
      .where("id", "=", id)
      .execute();
    const result = await settleClaims(ctx.db, { policy: POLICY });
    expect(result.reached).toBe(1);
    expect(result.unreached).toBe(0);
    expect(result.deducted).toBe(0);
  });

  it("上传量按倍数 × 种子体积达标", async () => {
    const torrent = await ctx.db
      .selectFrom("torrents")
      .select("size")
      .where("id", "=", torrentId)
      .executeTakeFirstOrThrow();
    const id = await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });

    await ctx.db
      .insertInto("snatches")
      .values({
        user_id: axue.userId,
        torrent_id: torrentId,
        uploaded: Number(torrent.size) * 2,
        downloaded: 0,
        seedtime: 0,
        last_announce_at: Date.now(),
        status: "seeding",
        completed_at: null,
      })
      .execute();

    await ctx.db
      .updateTable("claims")
      .set({ expires_at: Date.now() - 1000 })
      .where("id", "=", id)
      .execute();

    const result = await settleClaims(ctx.db, { policy: POLICY });
    expect(result.reached).toBe(1);
  });

  it("到期未达标 → unreached 并扣费（幂等）", async () => {
    const id = await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });
    await ctx.db.updateTable("claims").set({ expires_at: Date.now() - 1000 }).where("id", "=", id).execute();

    const before = await ctx.db
      .selectFrom("users")
      .select("bonus")
      .where("id", "=", axue.userId)
      .executeTakeFirstOrThrow();

    const first = await settleClaims(ctx.db, { policy: POLICY });
    expect(first.unreached).toBe(1);
    expect(first.deducted).toBe(600);

    const after = await ctx.db
      .selectFrom("users")
      .select("bonus")
      .where("id", "=", axue.userId)
      .executeTakeFirstOrThrow();
    expect(Number(before.bonus) - Number(after.bonus)).toBe(600);

    const ledger = await ctx.db
      .selectFrom("bonus_ledger")
      .select(["kind", "delta"])
      .where("ref_type", "=", "claim")
      .execute();
    expect(ledger.some((row) => row.kind === "claim_deduct" && Number(row.delta) === -600)).toBe(true);

    // 再跑一次不该二次扣费
    const second = await settleClaims(ctx.db, { policy: POLICY });
    expect(second.deducted).toBe(0);
    const again = await ctx.db
      .selectFrom("users")
      .select("bonus")
      .where("id", "=", axue.userId)
      .executeTakeFirstOrThrow();
    expect(Number(again.bonus)).toBe(Number(after.bonus));
  });

  it("余额不足时扣到 0，不出现负魔力", async () => {
    await ctx.db.updateTable("users").set({ bonus: 100 }).where("id", "=", axue.userId).execute();
    const id = await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });
    await ctx.db.updateTable("claims").set({ expires_at: Date.now() - 1000 }).where("id", "=", id).execute();

    const result = await settleClaims(ctx.db, { policy: POLICY });
    expect(result.deducted).toBe(100);

    const row = await ctx.db
      .selectFrom("users")
      .select("bonus")
      .where("id", "=", axue.userId)
      .executeTakeFirstOrThrow();
    expect(Number(row.bonus)).toBe(0);
  });
});

describe("放弃", () => {
  it("未达标放弃扣 give_up_deduct", async () => {
    const id = await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });
    const result = await giveUpClaim(ctx.db, { claimId: id, userId: axue.userId, policy: POLICY });
    expect(result.deducted).toBe(400);

    const row = await ctx.db.selectFrom("claims").select("status").where("id", "=", id).executeTakeFirstOrThrow();
    expect(row.status).toBe("given_up");
  });

  it("已达标时放弃不扣费，直接记 reached", async () => {
    const id = await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });
    await ctx.db.updateTable("users").set({ seedtime: 300 * 3600 }).where("id", "=", axue.userId).execute();

    const result = await giveUpClaim(ctx.db, { claimId: id, userId: axue.userId, policy: POLICY });
    expect(result.deducted).toBe(0);

    const row = await ctx.db.selectFrom("claims").select("status").where("id", "=", id).executeTakeFirstOrThrow();
    expect(row.status).toBe("reached");
  });

  it("不能放弃别人的认领", async () => {
    const id = await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });
    await expect(
      giveUpClaim(ctx.db, { claimId: id, userId: admin.userId, policy: POLICY }),
    ).rejects.toMatchObject({ code: "claim_not_owner" });
  });
});

describe("接口与页面数据", () => {
  it("种子详情页的 claim 状态", async () => {
    const before = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/claim`,
      headers: headers(axue),
    });
    expect(before.statusCode).toBe(200);
    expect((before.json() as { claim: unknown }).claim).toBeNull();

    await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });

    const after = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/claim`,
      headers: headers(axue),
    });
    expect((after.json() as { claim: { id: number } | null }).claim).not.toBeNull();
  });

  it("我的认领列表带进度", async () => {
    await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });
    await ctx.db.updateTable("users").set({ seedtime: 100 * 3600 }).where("id", "=", axue.userId).execute();

    const items = await listMyClaims(ctx.db, axue.userId, POLICY);
    expect(items).toHaveLength(1);
    expect(items[0]!.progress.seeded_seconds).toBe(100 * 3600);
    expect(items[0]!.progress.required_seconds).toBe(300 * 3600);
    expect(items[0]!.progress.reached).toBe(false);
  });

  it("接口：列表、放弃、站务手动结算", async () => {
    await createClaim(ctx.db, { userId: axue.userId, torrentId, policy: POLICY });

    const list = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/claims`,
      headers: headers(axue),
    });
    expect(list.statusCode).toBe(200);
    const body = list.json() as { items: { id: number }[]; policy: { enabled: boolean } };
    expect(body.items).toHaveLength(1);
    expect(body.policy.enabled).toBe(true);

    const settle = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/claims/settle`,
      headers: headers(admin),
      payload: {},
    });
    expect(settle.statusCode).toBe(200);

    const giveUp = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/me/claims/${String(body.items[0]!.id)}`,
      headers: headers(axue),
    });
    expect(giveUp.statusCode).toBe(200);
  });

  it("缺 CSRF 403", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/claim`,
      headers: { cookie: axue.cookieHeader },
    });
    expect(res.statusCode).toBe(403);
  });
});
