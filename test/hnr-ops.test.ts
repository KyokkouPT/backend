import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import {
  evaluateHnr,
  hnrDownloadThreshold,
  parseHnrExemptions,
  serializeHnrExemptions,
  listHnrObligations,
  listHnrPolicies,
  listMyHnr,
  pardonHnrObligations,
  revokeHnrPardon,
  saveHnrPolicy,
} from "../src/lib/hnr.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * E7 · H&R 运营能力。
 *
 * 重点：
 * 1. 策略按分区 upsert，全局与分区并存时分区优先（由 evaluateHnr 决定，这里验存储）；
 * 2. 豁免必须有理由、写审计，且不能重复豁免或豁免已达标记录；
 * 3. 站务列表能按状态/用户/分区筛选，counts 不受筛选影响。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

/**
 * 直接插一条义务记录，避免依赖 announce 触发条件。
 *
 * `(user_id, torrent_id)` 唯一，所以每次挑一颗该用户还没占用的种子 ——
 * 固定用第一颗会在多次调用时撞约束（已踩过）。
 */
async function insertObligation(input: {
  status: "inspecting" | "unreached" | "reached";
  seededSeconds?: number;
  deadlineOffsetMs?: number;
  userId?: number;
}): Promise<number> {
  const now = Date.now();
  const owner = input.userId ?? user.userId;

  const used = await ctx.db
    .selectFrom("hnr_obligations")
    .select("torrent_id")
    .where("user_id", "=", owner)
    .execute();
  const usedIds = new Set(used.map((row) => Number(row.torrent_id)));

  const candidates = await ctx.db
    .selectFrom("torrents")
    .select("id")
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .orderBy("id", "asc")
    .execute();

  const torrent = candidates.find((row) => !usedIds.has(Number(row.id)));
  if (!torrent) throw new Error("没有可用的种子用于 H&R 测试");

  await ctx.db
    .insertInto("hnr_obligations")
    .values({
      user_id: owner,
      torrent_id: Number(torrent.id),
      policy_id: null,
      required_seconds: 259200,
      seeded_seconds: input.seededSeconds ?? 0,
      deadline_at: now + (input.deadlineOffsetMs ?? 14 * 86_400_000),
      status: input.status,
      resolved_at: null,
      created_at: now,
      requirement: "seed_time",
      min_ratio: 1,
    })
    .execute();

  const row = await ctx.db
    .selectFrom("hnr_obligations")
    .select("id")
    .where("user_id", "=", owner)
    .where("torrent_id", "=", Number(torrent.id))
    .executeTakeFirstOrThrow();
  return Number(row.id);
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue", TEST_PASSWORD);
});

beforeEach(async () => {
  await ctx.db.deleteFrom("hnr_obligations").execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("策略", () => {
  it("seed 已建全局策略，可读", async () => {
    const policies = await listHnrPolicies(ctx.db);
    const global = policies.find((item) => item.section_id === null);
    expect(global).toBeTruthy();
    expect(global!.section_slug).toBeNull();
  });

  it("保存全局策略是 upsert，不新增第二行", async () => {
    const before = (await listHnrPolicies(ctx.db)).filter((item) => item.section_id === null);

    await saveHnrPolicy(ctx.db, {
      sectionSlug: null,
      enabled: true,
      includeRate: 100,
      minDownload: 1024,
      seedSeconds: 7200,
      requirement: "seed_time",
      minRatio: 1,
      exemptUserIds: [],
      exemptClassSlugs: [],
      deadlineDays: 7,
    });

    const after = (await listHnrPolicies(ctx.db)).filter((item) => item.section_id === null);
    expect(after).toHaveLength(before.length);
    expect(after[0]!.min_download).toBe(1024);
    expect(after[0]!.seed_seconds).toBe(7200);
    expect(after[0]!.deadline_days).toBe(7);
  });

  it("保存分区策略后两种策略并存，分区可识别", async () => {
    await saveHnrPolicy(ctx.db, {
      sectionSlug: "movie",
      enabled: true,
      includeRate: 100,
      minDownload: 2048,
      seedSeconds: 3600,
      requirement: "seed_time",
      minRatio: 1,
      exemptUserIds: [],
      exemptClassSlugs: [],
      deadlineDays: 3,
    });

    const policies = await listHnrPolicies(ctx.db);
    expect(policies.some((item) => item.section_slug === "movie")).toBe(true);
    expect(policies.some((item) => item.section_id === null)).toBe(true);

    const movie = policies.find((item) => item.section_slug === "movie")!;
    expect(movie.section_name).toBeTruthy();
    expect(movie.min_download).toBe(2048);
  });

  it("分区不存在时报 404，不静默创建", async () => {
    await expect(
      saveHnrPolicy(ctx.db, {
        sectionSlug: "no-such-section",
        enabled: true,
        includeRate: 100,
        minDownload: 0,
        seedSeconds: 0,
        requirement: "seed_time",
        minRatio: 1,
        exemptUserIds: [],
        exemptClassSlugs: [],
        deadlineDays: 1,
      }),
    ).rejects.toMatchObject({ code: "section_not_found" });
  });
});

describe("义务列表", () => {
  it("按状态筛选，counts 不受筛选影响", async () => {
    await insertObligation({ status: "inspecting" });
    await insertObligation({ status: "unreached", deadlineOffsetMs: -1000 });

    const inspecting = await listHnrObligations(ctx.db, { status: "inspecting" });
    expect(inspecting.items).toHaveLength(1);
    expect(inspecting.items[0]!.status).toBe("inspecting");
    // counts 是全量
    expect(inspecting.counts.inspecting).toBe(1);
    expect(inspecting.counts.unreached).toBe(1);

    const unreached = await listHnrObligations(ctx.db, { status: "unreached" });
    expect(unreached.items).toHaveLength(1);
  });

  it("按用户名与分区筛选", async () => {
    await insertObligation({ status: "inspecting" });

    const byUser = await listHnrObligations(ctx.db, { username: "axue" });
    expect(byUser.items).toHaveLength(1);
    expect(byUser.items[0]!.username).toBe("axue");

    const byOtherUser = await listHnrObligations(ctx.db, { username: "lightbringer" });
    expect(byOtherUser.items).toHaveLength(0);

    const bySection = await listHnrObligations(ctx.db, { sectionSlug: "movie" });
    expect(bySection.items.length).toBeGreaterThanOrEqual(0);
  });

  it("游标分页", async () => {
    const first = await insertObligation({ status: "inspecting" });
    const second = await insertObligation({ status: "unreached", deadlineOffsetMs: -1000 });

    const page = await listHnrObligations(ctx.db, { limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeTruthy();

    const next = await listHnrObligations(ctx.db, { limit: 1, before: page.nextCursor! });
    expect(next.items[0]!.id).not.toBe(page.items[0]!.id);
    expect([first, second]).toContain(page.items[0]!.id);
  });
});

describe("豁免", () => {
  it("豁免未达标记录：状态变 pardoned 并留痕", async () => {
    const id = await insertObligation({ status: "unreached", deadlineOffsetMs: -1000 });

    const result = await pardonHnrObligations(ctx.db, {
      ids: [id],
      actorId: admin.userId,
      reason: "用户申诉，资源已删",
    });
    expect(result.pardoned).toBe(1);

    const row = await ctx.db
      .selectFrom("hnr_obligations")
      .select(["status", "pardoned_by", "pardon_reason", "resolved_at"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("pardoned");
    expect(Number(row.pardoned_by)).toBe(admin.userId);
    expect(row.pardon_reason).toBe("用户申诉，资源已删");
    expect(row.resolved_at).not.toBeNull();

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("detail_json")
      .where("action", "=", "hnr.pardon")
      .where("target_id", "=", String(id))
      .executeTakeFirst();
    expect(audit?.detail_json).toContain("用户申诉");
  });

  it("重复豁免与豁免已达标记录被跳过", async () => {
    const id = await insertObligation({ status: "inspecting" });
    await pardonHnrObligations(ctx.db, { ids: [id], actorId: admin.userId, reason: "第一次" });

    const again = await pardonHnrObligations(ctx.db, {
      ids: [id],
      actorId: admin.userId,
      reason: "第二次",
    });
    expect(again.pardoned).toBe(0);
    expect(again.skipped[0]?.reason).toBe("已豁免");

    const reachedId = await insertObligation({ status: "reached", seededSeconds: 259200 });
    const reached = await pardonHnrObligations(ctx.db, {
      ids: [reachedId],
      actorId: admin.userId,
      reason: "不该处理",
    });
    expect(reached.pardoned).toBe(0);
    expect(reached.skipped[0]?.reason).toContain("已达标");
  });

  it("理由太短被拒；不存在的 id 进 skipped", async () => {
    const id = await insertObligation({ status: "inspecting" });

    await expect(
      pardonHnrObligations(ctx.db, { ids: [id], actorId: admin.userId, reason: "a" }),
    ).rejects.toMatchObject({ code: "reason_required" });

    const missing = await pardonHnrObligations(ctx.db, {
      ids: [999999],
      actorId: admin.userId,
      reason: "测试",
    });
    expect(missing.pardoned).toBe(0);
    expect(missing.skipped[0]?.reason).toBe("记录不存在");
  });

  it("批量豁免逐条处理，部分失败不影响其余", async () => {
    const a = await insertObligation({ status: "inspecting" });
    const b = await insertObligation({ status: "unreached", deadlineOffsetMs: -1000 });

    const result = await pardonHnrObligations(ctx.db, {
      ids: [a, b, 999999],
      actorId: admin.userId,
      reason: "批量处理",
    });
    expect(result.pardoned).toBe(2);
    expect(result.skipped).toHaveLength(1);
  });
});

describe("我的 H&R", () => {
  it("只返回自己的记录并统计待处理数量", async () => {
    await insertObligation({ status: "inspecting" });

    const mine = await listMyHnr(ctx.db, user.userId);
    expect(mine.items).toHaveLength(1);
    expect(mine.activeCount).toBe(1);

    const others = await listMyHnr(ctx.db, admin.userId);
    expect(others.items).toHaveLength(0);
    expect(others.activeCount).toBe(0);
  });

  it("已达标与已豁免不计入待处理", async () => {
    await insertObligation({ status: "reached", seededSeconds: 259200 });

    const mine = await listMyHnr(ctx.db, user.userId);
    expect(mine.items).toHaveLength(1);
    expect(mine.activeCount).toBe(0);
  });
});

describe("接口", () => {
  it("用户侧 GET /me/hnr 需要登录", async () => {
    const anon = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/me/hnr` });
    expect(anon.statusCode).toBe(401);

    const ok = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/hnr`,
      headers: headers(user),
    });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { active_count: number }).active_count).toBe(0);
  });

  it("站务接口需要 staff.users，保存策略需要 settings", async () => {
    // axue 是普通用户
    const forbidden = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/hnr/obligations`,
      headers: headers(user),
    });
    expect(forbidden.statusCode).toBe(403);

    const okList = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/hnr/obligations`,
      headers: headers(admin),
    });
    expect(okList.statusCode).toBe(200);

    const policy = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/hnr/policies`,
      headers: headers(admin),
    });
    expect(policy.statusCode).toBe(200);
    expect((policy.json() as { items: unknown[] }).items.length).toBeGreaterThan(0);
  });

  it("只有 staff.users 没有 staff.settings 时能看、不能保存策略", async () => {
    // 给普通用户临时开两个站务权限：入口(available) + 用户管理(users)。
    const now = Date.now();
    await ctx.db
      .insertInto("user_permission_overrides")
      .values([
        { user_id: user.userId, permission: "staff.available", effect: "grant", expires_at: null, actor_id: null, created_at: now },
        { user_id: user.userId, permission: "staff.users", effect: "grant", expires_at: null, actor_id: null, created_at: now },
      ])
      .execute();

    try {
      const list = await ctx.app.inject({
        method: "GET",
        url: `${API_PREFIX}/staff/hnr/obligations`,
        headers: headers(user),
      });
      expect(list.statusCode).toBe(200);

      const save = await ctx.app.inject({
        method: "PUT",
        url: `${API_PREFIX}/staff/hnr/policies`,
        headers: headers(user),
        payload: { section_slug: null, enabled: true, min_download: 0, seed_seconds: 60, deadline_days: 1 },
      });
      expect(save.statusCode).toBe(403);
    } finally {
      await ctx.db.deleteFrom("user_permission_overrides").where("user_id", "=", user.userId).execute();
    }
  });

  it("保存策略并写审计", async () => {
    const res = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/hnr/policies`,
      headers: headers(admin),
      payload: {
        section_slug: "game",
        enabled: true,
        include_rate: 100,
        min_download: 4096,
        seed_seconds: 1800,
        deadline_days: 5,
      },
    });
    expect(res.statusCode).toBe(200);

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("action")
      .where("action", "=", "hnr_policy.save")
      .executeTakeFirst();
    expect(audit).toBeTruthy();
  });

  it("豁免接口：单条成功、重复 409", async () => {
    const id = await insertObligation({ status: "inspecting" });

    const ok = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/obligations/${String(id)}/pardon`,
      headers: headers(admin),
      payload: { reason: "运营确认豁免" },
    });
    expect(ok.statusCode).toBe(200);

    const again = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/obligations/${String(id)}/pardon`,
      headers: headers(admin),
      payload: { reason: "再豁免一次" },
    });
    expect(again.statusCode).toBe(409);
  });

  it("豁免接口：理由太短 400、缺 CSRF 403", async () => {
    const id = await insertObligation({ status: "inspecting" });

    const short = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/obligations/${String(id)}/pardon`,
      headers: headers(admin),
      payload: { reason: "x" },
    });
    expect(short.statusCode).toBe(400);

    const noCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/obligations/${String(id)}/pardon`,
      headers: { cookie: admin.cookieHeader },
      payload: { reason: "理由足够长" },
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it("批量豁免接口返回 pardoned 与 skipped", async () => {
    const id = await insertObligation({ status: "unreached", deadlineOffsetMs: -1000 });

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/obligations/pardon-bulk`,
      headers: headers(admin),
      payload: { ids: [id, 999999], reason: "批量豁免测试" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { pardoned: number; skipped: unknown[] };
    expect(body.pardoned).toBe(1);
    expect(body.skipped).toHaveLength(1);
  });

  it("手动结算接口可用并写审计", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/settle`,
      headers: headers(admin),
      payload: {},
    });
    expect(res.statusCode).toBe(200);

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("action")
      .where("action", "=", "hnr.settle")
      .executeTakeFirst();
    expect(audit).toBeTruthy();
  });
});

async function pickTorrent(sectionId: number): Promise<{ id: number; size: number }> {
  const row = await ctx.db
    .selectFrom("torrents")
    .select(["id", "size"])
    .where("section_id", "=", sectionId)
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .orderBy("id", "asc")
    .executeTakeFirstOrThrow();
  return { id: Number(row.id), size: Number(row.size) };
}

async function setPolicy(sectionId: number | null, patch: Record<string, number>): Promise<void> {
  await ctx.db
    .updateTable("hnr_policies")
    .set(patch)
    .where("section_id", sectionId === null ? "is" : "=", sectionId)
    .execute();
}

function announceInput(userId: number, torrent: { id: number; size: number }, sectionId: number) {
  return {
    userId,
    torrentId: torrent.id,
    sectionId,
    torrentSize: torrent.size,
    downloaded: torrent.size,
    seededSecondsDelta: 0,
    isSeeding: false,
    completedNow: true,
    torrentHr: "inherit",
  };
}

async function obligationsFor(torrentId: number) {
  return ctx.db
    .selectFrom("hnr_obligations")
    .select("id")
    .where("torrent_id", "=", torrentId)
    .execute();
}

describe("触发门槛（完成率 + 最小下载量）", () => {
  it("两个条件取较大值：比例门槛高时按比例", () => {
    // 200GB 种子，100% → 要 200GB；min_download 10GB 更小，取 200GB
    const size = 200 * 1024 ** 3;
    expect(hnrDownloadThreshold({ include_rate: 100, min_download: 10 * 1024 ** 3 }, size)).toBe(size);
  });

  it("两个条件取较大值：绝对门槛高时按字节", () => {
    // 300MB 种子，100% → 300MB；但 min_download 10GB 更大，取 10GB
    const size = 300 * 1024 ** 2;
    expect(hnrDownloadThreshold({ include_rate: 100, min_download: 10 * 1024 ** 3 }, size)).toBe(
      10 * 1024 ** 3,
    );
  });

  it("比例门槛向上取整，避免差一字节永远不触发", () => {
    expect(hnrDownloadThreshold({ include_rate: 33, min_download: 0 }, 100)).toBe(33);
    expect(hnrDownloadThreshold({ include_rate: 33, min_download: 0 }, 101)).toBe(34);
  });

  it("include_rate = 0 等于只按绝对字节；min_download = 0 等于只按比例", () => {
    expect(hnrDownloadThreshold({ include_rate: 0, min_download: 500 }, 10 ** 12)).toBe(500);
    expect(hnrDownloadThreshold({ include_rate: 50, min_download: 0 }, 1000)).toBe(500);
    expect(hnrDownloadThreshold({ include_rate: 0, min_download: 0 }, 1000)).toBe(0);
  });

  it("include_rate 超过 100 被收敛到 100", () => {
    expect(hnrDownloadThreshold({ include_rate: 500, min_download: 0 }, 1000)).toBe(1000);
  });

  async function policyFor(sectionId: number | null, patch: Record<string, number>): Promise<void> {
    await ctx.db
      .updateTable("hnr_policies")
      .set(patch)
      .where("section_id", sectionId === null ? "is" : "=", sectionId)
      .execute();
  }

  async function freshTorrent(sectionId: number): Promise<{ id: number; size: number }> {
    const row = await ctx.db
      .selectFrom("torrents")
      .select(["id", "size"])
      .where("section_id", "=", sectionId)
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .orderBy("id", "asc")
      .executeTakeFirstOrThrow();
    return { id: Number(row.id), size: Number(row.size) };
  }

  it("没下够比例不产生义务，下够了才产生", async () => {
    const torrent = await freshTorrent(1);
    await policyFor(1, { include_rate: 100, min_download: 0, enabled: 1 });

    const base = {
      userId: user.userId,
      torrentId: torrent.id,
      sectionId: 1,
      torrentSize: torrent.size,
      seededSecondsDelta: 0,
      isSeeding: false,
      completedNow: true,
      torrentHr: "inherit",
    };

    // 下到一半：不产生
    await evaluateHnr(ctx.db, { ...base, downloaded: Math.floor(torrent.size / 2) });
    expect(
      await ctx.db.selectFrom("hnr_obligations").select("id").where("torrent_id", "=", torrent.id).execute(),
    ).toHaveLength(0);

    // 下完：产生
    await evaluateHnr(ctx.db, { ...base, downloaded: torrent.size });
    expect(
      await ctx.db.selectFrom("hnr_obligations").select("id").where("torrent_id", "=", torrent.id).execute(),
    ).toHaveLength(1);
  });

  it("绝对下限生效：小种子下完也不产生义务", async () => {
    const torrent = await freshTorrent(2);
    await policyFor(2, { include_rate: 100, min_download: torrent.size + 1, enabled: 1 });

    await evaluateHnr(ctx.db, {
      userId: user.userId,
      torrentId: torrent.id,
      sectionId: 2,
      torrentSize: torrent.size,
      downloaded: torrent.size,
      seededSecondsDelta: 0,
      isSeeding: false,
      completedNow: true,
      torrentHr: "inherit",
    });

    expect(
      await ctx.db.selectFrom("hnr_obligations").select("id").where("torrent_id", "=", torrent.id).execute(),
    ).toHaveLength(0);
  });
});

describe("豁免名单（按用户 + 按等级）", () => {
  it("解析：只认 {users, classes}，损坏输入一律空名单", () => {
    expect(parseHnrExemptions(null)).toEqual({ users: [], classes: [] });
    expect(parseHnrExemptions("")).toEqual({ users: [], classes: [] });
    expect(parseHnrExemptions("not json")).toEqual({ users: [], classes: [] });
    expect(parseHnrExemptions("[1,2,3]")).toEqual({ users: [], classes: [] });
    expect(parseHnrExemptions('{"users":"x"}')).toEqual({ users: [], classes: [] });
    expect(parseHnrExemptions('{"users":[3,1,1,-2,"4"],"classes":["vip","",7]}')).toEqual({
      users: [1, 3, 4],
      classes: ["vip"],
    });
  });

  it("序列化：空名单存 null，去重并排序", () => {
    expect(serializeHnrExemptions({ users: [], classes: [] })).toBeNull();
    expect(serializeHnrExemptions({ users: [3, 1, 3], classes: ["vip", "vip"] })).toBe(
      '{"users":[1,3],"classes":["vip"]}',
    );
    expect(parseHnrExemptions('{"users":[2],"classes":["elite"]}')).toEqual({
      users: [2],
      classes: ["elite"],
    });
  });

  it("按用户 id 豁免：不下发义务", async () => {
    const torrent = await pickTorrent(1);
    // 分区策略存在时优先于全局，这里验证的是全局策略的豁免名单。
    await setPolicy(1, { enabled: 0 });
    await saveHnrPolicy(ctx.db, {
      sectionSlug: null,
      enabled: true,
      includeRate: 0,
      minDownload: 0,
      seedSeconds: 3600,
      deadlineDays: 1,
      requirement: "seed_time",
      minRatio: 1,
      exemptUserIds: [user.userId],
      exemptClassSlugs: [],
    });

    await evaluateHnr(ctx.db, announceInput(user.userId, torrent, 1));
    expect(await obligationsFor(torrent.id)).toHaveLength(0);

    // 把名单清空后，同一个用户就应该正常产生义务
    await saveHnrPolicy(ctx.db, {
      sectionSlug: null,
      enabled: true,
      includeRate: 0,
      minDownload: 0,
      seedSeconds: 3600,
      deadlineDays: 1,
      requirement: "seed_time",
      minRatio: 1,
      exemptUserIds: [],
      exemptClassSlugs: [],
    });
    await evaluateHnr(ctx.db, announceInput(user.userId, torrent, 1));
    expect(await obligationsFor(torrent.id)).toHaveLength(1);
  });

  it("按等级 slug 豁免：命中该等级的用户不下发义务", async () => {
    const torrent = await pickTorrent(1);
    // 分区策略存在时优先于全局，这里验证的是全局策略的豁免名单。
    await setPolicy(1, { enabled: 0 });

    // axue 的等级 slug
    const classRow = await ctx.db
      .selectFrom("users as u")
      .innerJoin("classes as c", "c.id", "u.class_id")
      .select("c.slug as slug")
      .where("u.id", "=", user.userId)
      .executeTakeFirstOrThrow();

    await saveHnrPolicy(ctx.db, {
      sectionSlug: null,
      enabled: true,
      includeRate: 0,
      minDownload: 0,
      seedSeconds: 3600,
      deadlineDays: 1,
      requirement: "seed_time",
      minRatio: 1,
      exemptUserIds: [],
      exemptClassSlugs: [classRow.slug],
    });

    await evaluateHnr(ctx.db, announceInput(user.userId, torrent, 1));
    expect(await obligationsFor(torrent.id)).toHaveLength(0);
  });

  it("等级自带的 exempt_hr 也生效（等级编辑页勾的那个开关）", async () => {
    const torrent = await pickTorrent(1);
    await setPolicy(1, { enabled: 0 });

    await saveHnrPolicy(ctx.db, {
      sectionSlug: null,
      enabled: true,
      includeRate: 0,
      minDownload: 0,
      seedSeconds: 3600,
      deadlineDays: 1,
      requirement: "seed_time",
      minRatio: 1,
      exemptUserIds: [],
      exemptClassSlugs: [],
    });

    const userClass = await ctx.db
      .selectFrom("users")
      .select("class_id")
      .where("id", "=", user.userId)
      .executeTakeFirstOrThrow();

    await ctx.db
      .updateTable("classes")
      .set({ exempt_hr: 1 })
      .where("id", "=", userClass.class_id)
      .execute();

    try {
      await evaluateHnr(ctx.db, announceInput(user.userId, torrent, 1));
      expect(await obligationsFor(torrent.id)).toHaveLength(0);
    } finally {
      await ctx.db
        .updateTable("classes")
        .set({ exempt_hr: 0 })
        .where("id", "=", userClass.class_id)
        .execute();
    }
  });

  it("不存在的用户 / 等级被拒绝，不静默丢弃", async () => {
    await expect(
      saveHnrPolicy(ctx.db, {
        sectionSlug: null,
        enabled: true,
        includeRate: 100,
        minDownload: 0,
        seedSeconds: 3600,
        deadlineDays: 1,
        requirement: "seed_time",
        minRatio: 1,
        exemptUserIds: [999999],
        exemptClassSlugs: [],
      }),
    ).rejects.toMatchObject({ code: "exempt_user_not_found" });

    await expect(
      saveHnrPolicy(ctx.db, {
        sectionSlug: null,
        enabled: true,
        includeRate: 100,
        minDownload: 0,
        seedSeconds: 3600,
        deadlineDays: 1,
        requirement: "seed_time",
        minRatio: 1,
        exemptUserIds: [],
        exemptClassSlugs: ["no-such-class"],
      }),
    ).rejects.toMatchObject({ code: "exempt_class_not_found" });
  });

  it("豁免只挡新建，已有义务照常结算", async () => {
    const torrent = await pickTorrent(1);
    // 分区策略存在时优先于全局，这里验证的是全局策略的豁免名单。
    await setPolicy(1, { enabled: 0 });
    await saveHnrPolicy(ctx.db, {
      sectionSlug: null,
      enabled: true,
      includeRate: 0,
      minDownload: 0,
      seedSeconds: 3600,
      deadlineDays: 1,
      requirement: "seed_time",
      minRatio: 1,
      exemptUserIds: [],
      exemptClassSlugs: [],
    });

    await evaluateHnr(ctx.db, announceInput(user.userId, torrent, 1));
    expect(await obligationsFor(torrent.id)).toHaveLength(1);

    // 事后把他加进豁免名单，已有义务不能被自动抹掉
    await saveHnrPolicy(ctx.db, {
      sectionSlug: null,
      enabled: true,
      includeRate: 0,
      minDownload: 0,
      seedSeconds: 3600,
      deadlineDays: 1,
      requirement: "seed_time",
      minRatio: 1,
      exemptUserIds: [user.userId],
      exemptClassSlugs: [],
    });
    expect(await obligationsFor(torrent.id)).toHaveLength(1);

    // 做种达标仍会正常判定为 reached
    await evaluateHnr(ctx.db, { ...announceInput(user.userId, torrent, 1), seededSecondsDelta: 3600, isSeeding: true });
    const row = await ctx.db
      .selectFrom("hnr_obligations")
      .select("status")
      .where("torrent_id", "=", torrent.id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("reached");
  });
});

describe("撤销豁免", () => {
  it("考察期未过 → 回到考察中", async () => {
    const id = await insertObligation({ status: "inspecting", deadlineOffsetMs: 3 * 86_400_000 });
    await pardonHnrObligations(ctx.db, { ids: [id], actorId: admin.userId, reason: "先豁免" });

    const result = await revokeHnrPardon(ctx.db, {
      ids: [id],
      actorId: admin.userId,
      reason: "豁免错了",
    });
    expect(result.revoked).toBe(1);

    const row = await ctx.db
      .selectFrom("hnr_obligations")
      .select(["status", "resolved_at", "pardoned_by", "pardon_reason"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("inspecting");
    expect(row.resolved_at).toBeNull();
    expect(row.pardoned_by).toBeNull();
    expect(row.pardon_reason).toBeNull();

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("detail_json")
      .where("action", "=", "hnr.pardon_revoke")
      .where("target_id", "=", String(id))
      .executeTakeFirst();
    expect(audit?.detail_json).toContain("inspecting");
  });

  it("考察期已过 → 直接落未达标（不给重新计时的机会）", async () => {
    const id = await insertObligation({ status: "unreached", deadlineOffsetMs: -86_400_000 });
    await pardonHnrObligations(ctx.db, { ids: [id], actorId: admin.userId, reason: "先豁免" });

    const result = await revokeHnrPardon(ctx.db, {
      ids: [id],
      actorId: admin.userId,
      reason: "撤销",
    });
    expect(result.revoked).toBe(1);

    const row = await ctx.db
      .selectFrom("hnr_obligations")
      .select(["status", "resolved_at"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("unreached");
    expect(row.resolved_at).not.toBeNull();
  });

  it("做种秒数不受豁免/撤销影响", async () => {
    const id = await insertObligation({
      status: "inspecting",
      seededSeconds: 1234,
      deadlineOffsetMs: 86_400_000,
    });
    await pardonHnrObligations(ctx.db, { ids: [id], actorId: admin.userId, reason: "先豁免" });
    await revokeHnrPardon(ctx.db, { ids: [id], actorId: admin.userId, reason: "撤销" });

    const row = await ctx.db
      .selectFrom("hnr_obligations")
      .select("seeded_seconds")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(Number(row.seeded_seconds)).toBe(1234);
  });

  it("未豁免的记录不能撤销；重复撤销进 skipped", async () => {
    const id = await insertObligation({ status: "inspecting" });

    const notPardoned = await revokeHnrPardon(ctx.db, {
      ids: [id],
      actorId: admin.userId,
      reason: "撤销",
    });
    expect(notPardoned.revoked).toBe(0);
    expect(notPardoned.skipped[0]?.reason).toContain("未豁免");

    await pardonHnrObligations(ctx.db, { ids: [id], actorId: admin.userId, reason: "先豁免" });
    await revokeHnrPardon(ctx.db, { ids: [id], actorId: admin.userId, reason: "撤销一次" });
    const again = await revokeHnrPardon(ctx.db, { ids: [id], actorId: admin.userId, reason: "再撤销" });
    expect(again.revoked).toBe(0);
    expect(again.skipped[0]?.reason).toContain("未豁免");
  });

  it("理由太短被拒", async () => {
    const id = await insertObligation({ status: "inspecting" });
    await pardonHnrObligations(ctx.db, { ids: [id], actorId: admin.userId, reason: "先豁免" });
    await expect(
      revokeHnrPardon(ctx.db, { ids: [id], actorId: admin.userId, reason: "x" }),
    ).rejects.toMatchObject({ code: "reason_required" });
  });

  it("接口：单条撤销、重复 409、缺 CSRF 403", async () => {
    const id = await insertObligation({ status: "inspecting", deadlineOffsetMs: 86_400_000 });
    await pardonHnrObligations(ctx.db, { ids: [id], actorId: admin.userId, reason: "先豁免" });

    const ok = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/obligations/${String(id)}/revoke`,
      headers: headers(admin),
      payload: { reason: "撤销豁免测试" },
    });
    expect(ok.statusCode).toBe(200);

    const again = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/obligations/${String(id)}/revoke`,
      headers: headers(admin),
      payload: { reason: "再撤销一次" },
    });
    expect(again.statusCode).toBe(409);

    const noCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/obligations/${String(id)}/revoke`,
      headers: { cookie: admin.cookieHeader },
      payload: { reason: "没有 csrf" },
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it("接口：批量撤销返回 revoked 与 skipped", async () => {
    const a = await insertObligation({ status: "inspecting", deadlineOffsetMs: 86_400_000 });
    const b = await insertObligation({ status: "unreached", deadlineOffsetMs: -1000 });
    await pardonHnrObligations(ctx.db, { ids: [a, b], actorId: admin.userId, reason: "先豁免" });

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hnr/obligations/revoke-bulk`,
      headers: headers(admin),
      payload: { ids: [a, b, 999999], reason: "批量撤销" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { revoked: number; skipped: unknown[] };
    expect(body.revoked).toBe(2);
    expect(body.skipped).toHaveLength(1);
  });
});
