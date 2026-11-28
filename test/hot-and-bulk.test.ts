import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX, type HotPolicy } from "@kyokkou/contracts";
import {
  DEFAULT_HOT_POLICY,
  HotPolicyConflictError,
  loadHotPolicy,
  recomputeHot,
  saveHotPolicy,
  setTorrentHot,
} from "../src/lib/hot.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * D3b · 自动热门与批量移动分区。
 *
 * 重点：
 * 1. 热门评分 `seeders*3 + completed` 的排序与阈值过滤；
 * 2. 人工标记不被自动重算覆盖；
 * 3. 策略关闭时只清 auto 标记；
 * 4. 批量移动逐条校验目标分区必填字段，失败不阻塞其余。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

function policy(patch: Partial<HotPolicy> = {}): HotPolicy {
  return { ...DEFAULT_HOT_POLICY, ...patch };
}

/** 清掉所有 hot 标记，让每个用例从干净状态开始。 */
async function resetHot(): Promise<void> {
  await ctx.db.updateTable("torrents").set({ hot: 0, hot_source: "auto" }).execute();
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue", TEST_PASSWORD);
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("热门策略存取", () => {
  it("默认关闭", async () => {
    const loaded = await loadHotPolicy(ctx.db);
    expect(loaded.policy.enabled).toBe(false);
    expect(loaded.policy.max_marked).toBeGreaterThan(0);
    expect(loaded.revision).toBeGreaterThanOrEqual(0);
  });

  it("保存递增 revision，旧 revision 冲突", async () => {
    const before = await loadHotPolicy(ctx.db);
    const saved = await saveHotPolicy(ctx.db, { enabled: true }, before.revision);
    expect(saved.revision).toBe(before.revision + 1);
    expect(saved.policy.enabled).toBe(true);

    await expect(
      saveHotPolicy(ctx.db, { max_marked: 5 }, before.revision),
    ).rejects.toBeInstanceOf(HotPolicyConflictError);

    const current = await loadHotPolicy(ctx.db);
    await saveHotPolicy(ctx.db, { enabled: false }, current.revision);
  });
});

describe("热门重算", () => {
  it("按 seeders*3 + completed 排序，并受 max_marked 限制", async () => {
    await resetHot();
    const rows = await ctx.db
      .selectFrom("torrents")
      .select(["id", "seeders", "completed"])
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .execute();
    expect(rows.length).toBeGreaterThanOrEqual(3);

    const current = await loadHotPolicy(ctx.db);
    await saveHotPolicy(
      ctx.db,
      { enabled: true, min_seeders: 0, min_completed: 0, max_marked: 3, within_days: 0 },
      current.revision,
    );

    const result = await recomputeHot(ctx.db);
    expect(result.marked).toBe(3);

    const expected = [...rows]
      .map((row) => ({
        id: Number(row.id),
        score: Number(row.seeders) * 3 + Number(row.completed),
      }))
      .sort((a, b) => b.score - a.score || a.id - b.id)
      .slice(0, 3)
      .map((row) => row.id);

    const marked = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("hot", "=", 1)
      .orderBy("id", "asc")
      .execute();
    expect(marked.map((row) => Number(row.id)).sort((a, b) => a - b)).toEqual(
      [...expected].sort((a, b) => a - b),
    );
  });

  it("min_seeders / min_completed 过滤生效", async () => {
    await resetHot();
    const current = await loadHotPolicy(ctx.db);
    await saveHotPolicy(
      ctx.db,
      { enabled: true, min_seeders: 1000, min_completed: 0, max_marked: 10, within_days: 0 },
      current.revision,
    );

    const result = await recomputeHot(ctx.db);
    expect(result.marked).toBe(0);

    const marked = await ctx.db.selectFrom("torrents").select("id").where("hot", "=", 1).execute();
    expect(marked).toHaveLength(0);
  });

  it("策略关闭时只清 auto 标记，保留人工标记", async () => {
    await resetHot();
    const ids = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .orderBy("id", "asc")
      .limit(2)
      .execute();
    const manualId = Number(ids[0]!.id);
    const autoId = Number(ids[1]!.id);

    await setTorrentHot(ctx.db, manualId, true);
    await ctx.db.updateTable("torrents").set({ hot: 1, hot_source: "auto" }).where("id", "=", autoId).execute();

    const current = await loadHotPolicy(ctx.db);
    await saveHotPolicy(ctx.db, { enabled: false }, current.revision);

    const result = await recomputeHot(ctx.db);
    expect(result.marked).toBe(0);
    expect(result.manualKept).toBeGreaterThanOrEqual(1);

    const manualRow = await ctx.db
      .selectFrom("torrents")
      .select(["hot", "hot_source"])
      .where("id", "=", manualId)
      .executeTakeFirstOrThrow();
    expect(Number(manualRow.hot)).toBe(1);
    expect(manualRow.hot_source).toBe("manual");

    const autoRow = await ctx.db
      .selectFrom("torrents")
      .select("hot")
      .where("id", "=", autoId)
      .executeTakeFirstOrThrow();
    expect(Number(autoRow.hot)).toBe(0);
  });

  it("自动重算不覆盖人工标记", async () => {
    await resetHot();
    const ids = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .orderBy("id", "desc")
      .limit(1)
      .execute();
    const manualId = Number(ids[0]!.id);

    await setTorrentHot(ctx.db, manualId, true);

    const current = await loadHotPolicy(ctx.db);
    await saveHotPolicy(
      ctx.db,
      { enabled: true, min_seeders: 0, min_completed: 0, max_marked: 1, within_days: 0 },
      current.revision,
    );

    await recomputeHot(ctx.db);

    const row = await ctx.db
      .selectFrom("torrents")
      .select(["hot", "hot_source"])
      .where("id", "=", manualId)
      .executeTakeFirstOrThrow();
    // 人工标记保留（若恰好也在 auto 名单里，来源仍是 manual）
    expect(Number(row.hot)).toBe(1);
    expect(row.hot_source).toBe("manual");
  });
});

describe("热门策略接口", () => {
  it("只有 settings 权限可读写", async () => {
    const read = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/hot-policy`,
      headers: headers(user),
    });
    expect(read.statusCode).toBe(403);

    const write = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/hot-policy`,
      headers: headers(user),
      payload: { enabled: true, revision: 0 },
    });
    expect(write.statusCode).toBe(403);
  });

  it("管理员可读写、revision 冲突 409、缺 CSRF 被拒", async () => {
    const read = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/hot-policy`,
      headers: headers(admin),
    });
    expect(read.statusCode).toBe(200);
    const body = read.json() as { policy: HotPolicy; revision: number };

    const noCsrf = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/hot-policy`,
      headers: { cookie: admin.cookieHeader },
      payload: { max_marked: 5, revision: body.revision },
    });
    expect(noCsrf.statusCode).toBe(403);

    const saved = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/hot-policy`,
      headers: headers(admin),
      payload: { max_marked: 5, revision: body.revision },
    });
    expect(saved.statusCode).toBe(200);
    const savedBody = saved.json() as { policy: HotPolicy; revision: number };
    expect(savedBody.policy.max_marked).toBe(5);
    expect(savedBody.revision).toBe(body.revision + 1);

    const stale = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/hot-policy`,
      headers: headers(admin),
      payload: { max_marked: 8, revision: body.revision },
    });
    expect(stale.statusCode).toBe(409);
    expect((stale.json() as { code: string }).code).toBe("revision_conflict");

    const current = (await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/hot-policy`,
      headers: headers(admin),
    })).json() as { revision: number };
    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/hot-policy`,
      headers: headers(admin),
      payload: { enabled: false, max_marked: 20, revision: current.revision },
    });
  });

  it("立即重算接口可用且写审计", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/hot-policy/recompute`,
      headers: headers(admin),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { marked: number; unmarked: number; manualKept: number };
    expect(typeof body.marked).toBe("number");

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("action")
      .where("action", "=", "hot_policy.recompute")
      .executeTakeFirst();
    expect(audit).toBeTruthy();
  });
});

describe("人工热门标记", () => {
  it("需要 torrent.pin 权限，普通用户被拒", async () => {
    const ids = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .orderBy("id", "asc")
      .limit(1)
      .execute();
    const id = Number(ids[0]!.id);

    const res = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/torrents/${String(id)}/hot`,
      headers: headers(user),
      payload: { hot: true },
    });
    expect(res.statusCode).toBe(403);
  });

  it("管理员可标记与取消，写审计", async () => {
    const ids = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .orderBy("id", "asc")
      .limit(1)
      .execute();
    const id = Number(ids[0]!.id);

    const set = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/torrents/${String(id)}/hot`,
      headers: headers(admin),
      payload: { hot: true },
    });
    expect(set.statusCode).toBe(200);

    const row = await ctx.db
      .selectFrom("torrents")
      .select(["hot", "hot_source"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(Number(row.hot)).toBe(1);
    expect(row.hot_source).toBe("manual");

    const unset = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/torrents/${String(id)}/hot`,
      headers: headers(admin),
      payload: { hot: false },
    });
    expect(unset.statusCode).toBe(200);

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("action")
      .where("action", "=", "torrent.hot")
      .where("target_id", "=", String(id))
      .execute();
    expect(audit.length).toBeGreaterThanOrEqual(2);
  });
});

describe("首页热门列表", () => {
  it("策略关闭时 hot 为空，标记后出现", async () => {
    await resetHot();
    const before = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/home` });
    expect(before.statusCode).toBe(200);
    expect((before.json() as { hot: unknown[] }).hot).toHaveLength(0);

    const ids = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .orderBy("id", "asc")
      .limit(1)
      .execute();
    const id = Number(ids[0]!.id);
    await setTorrentHot(ctx.db, id, true);

    const after = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/home` });
    const hot = (after.json() as { hot: { id: number; hot: boolean }[] }).hot;
    expect(hot.length).toBe(1);
    expect(hot[0]?.id).toBe(id);
    expect(hot[0]?.hot).toBe(true);

    await setTorrentHot(ctx.db, id, false);
  });
});

describe("批量移动分区", () => {
  it("移动到目标分区并按必填字段跳过不完整的种子", async () => {
    // 造一个带必填字段的目标分区
    const slug = `qa-bulk-${String(Date.now())}`;
    await ctx.db
      .insertInto("sections")
      .values({
        slug,
        name: "QA 批量",
        display_order: 99,
        review_mode: "post",
        config_json: JSON.stringify({
          charter: {},
          fields: [
            {
              key: "qa_required",
              label: "必填项",
              type: "text",
              required: true,
              filterable: false,
              display_order: 0,
            },
          ],
        }),
      })
      .execute();
    const sectionRow = await ctx.db
      .selectFrom("sections")
      .select("id")
      .where("slug", "=", slug)
      .executeTakeFirstOrThrow();
    await ctx.db
      .insertInto("categories")
      .values({
        section_id: Number(sectionRow.id),
        slug: `${slug}-cat`,
        name: "默认",
        display_order: 0,
      })
      .execute();

    const ids = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .orderBy("id", "asc")
      .limit(3)
      .execute();
    const targetIds = ids.map((row) => Number(row.id));

    // 只给第一个种子补上必填字段
    await ctx.db
      .updateTable("torrents")
      .set({ meta_json: JSON.stringify({ qa_required: "ok" }) })
      .where("id", "=", targetIds[0]!)
      .execute();

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/torrents/bulk-move`,
      headers: headers(admin),
      payload: { ids: targetIds, section: slug, category: `${slug}-cat` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      moved: number;
      skipped: { id: number; reason: string }[];
    };
    expect(body.moved).toBe(1);
    expect(body.skipped.length).toBe(targetIds.length - 1);
    expect(body.skipped[0]?.reason).toContain("必填字段");

    const moved = await ctx.db
      .selectFrom("torrents as t")
      .innerJoin("sections as s", "s.id", "t.section_id")
      .select("s.slug as slug")
      .where("t.id", "=", targetIds[0]!)
      .executeTakeFirstOrThrow();
    expect(moved.slug).toBe(slug);

    // 未移动的仍在原分区
    const notMoved = await ctx.db
      .selectFrom("torrents as t")
      .innerJoin("sections as s", "s.id", "t.section_id")
      .select("s.slug as slug")
      .where("t.id", "=", targetIds[1]!)
      .executeTakeFirstOrThrow();
    expect(notMoved.slug).not.toBe(slug);
  });

  it("分类必须属于目标分区；空列表与越权被拒", async () => {
    const bad = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/torrents/bulk-move`,
      headers: headers(admin),
      payload: { ids: [1], section: "movie", category: "music-lossless" },
    });
    expect(bad.statusCode).toBe(400);
    expect((bad.json() as { code: string }).code).toBe("invalid_category");

    const empty = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/torrents/bulk-move`,
      headers: headers(admin),
      payload: { ids: [], section: "movie", category: "movie-film" },
    });
    expect(empty.statusCode).toBe(400);

    const forbidden = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/torrents/bulk-move`,
      headers: headers(user),
      payload: { ids: [1], section: "movie", category: "movie-film" },
    });
    expect(forbidden.statusCode).toBe(403);
  });
});
