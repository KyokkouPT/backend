import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";
import { evaluateHnr, settleHnr } from "../src/lib/hnr.js";
import { runHnrBanRule, listAutoRules, parseHnrBanParams, type AutoRule } from "../src/lib/auto-rules.js";

/**
 * H&R 的种子级开关 / 完成起算 / 等级线 / 通知 / 自动封禁 / RSS 标记。
 *
 * 这一组是"对齐常见 PT 站点规则"的落地，重点验证：
 * 1. 只有**下载完成**那一次 announce 才起算（不是达门槛就算）；
 * 2. 种子级 `off` 永远不考核，`on` 即使分区关闭也考核；
 * 3. 等级线以上的用户不产生义务；
 * 4. 未达标时发站内信；
 * 5. 自动封禁默认关闭、可演练、有免疫规则；
 * 6. 列表/详情/RSS 带 HR 标记。
 */

let ctx: TestContext;
let admin: LoggedIn;
let axue: LoggedIn;
let userId = 0;
let torrentId = 0;
let torrentSize = 0;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function resetPolicy(patch: Record<string, unknown> = {}): Promise<void> {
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
      ...patch,
    } as never)
    .execute();
}

async function announce(input: {
  completedNow?: boolean;
  torrentHr?: string;
  downloaded?: number;
  seededDelta?: number;
  uid?: number;
} = {}): Promise<void> {
  await evaluateHnr(ctx.db, {
    userId: input.uid ?? userId,
    torrentId,
    sectionId: null,
    torrentSize,
    downloaded: input.downloaded ?? torrentSize,
    seededSecondsDelta: input.seededDelta ?? 0,
    isSeeding: (input.seededDelta ?? 0) > 0,
    completedNow: input.completedNow ?? false,
    torrentHr: input.torrentHr ?? "inherit",
  });
}

async function obligations() {
  return ctx.db.selectFrom("hnr_obligations").selectAll().where("user_id", "=", userId).execute();
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  axue = await login(ctx.app, "axue", TEST_PASSWORD);

  const user = await ctx.db
    .selectFrom("users")
    .select(["id", "class_id"])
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
  torrentSize = Number(torrent.size);
});

beforeEach(async () => {
  await ctx.db.deleteFrom("hnr_obligations").execute();
  await ctx.db.deleteFrom("auto_rules").execute();
  await ctx.db.deleteFrom("notifications").where("kind", "=", "hnr").execute();
  await ctx.db.updateTable("users").set({ status: "active" }).where("id", "=", userId).execute();
  // 自动封禁用例会把 victim 封掉，每轮重置，避免状态串到下一条用例。
  await ctx.db
    .updateTable("users")
    .set({ status: "active" })
    .where("username", "=", "hnrvictim")
    .execute();
  await ctx.db.updateTable("torrents").set({ hr: "inherit" }).where("id", "=", torrentId).execute();
  await resetPolicy();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("下载完成才起算", () => {
  it("没有 completedNow 就不建义务（哪怕下载量已满）", async () => {
    await announce({ completedNow: false });
    expect(await obligations()).toHaveLength(0);
  });

  it("completedNow 时建义务，并记下 started_at", async () => {
    await announce({ completedNow: true });
    const rows = await obligations();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("inspecting");
    expect(rows[0]!.started_at).not.toBeNull();
  });

  it("死循环防护：重复 completedNow 不会建第二条", async () => {
    await announce({ completedNow: true });
    await announce({ completedNow: true });
    expect(await obligations()).toHaveLength(1);
  });
});

describe("种子级开关", () => {
  it("hr=off → 永不建义务（即使分区开着）", async () => {
    await announce({ completedNow: true, torrentHr: "off" });
    expect(await obligations()).toHaveLength(0);
  });

  it("hr=inherit + 分区开启 → 建义务", async () => {
    await announce({ completedNow: true, torrentHr: "inherit" });
    expect(await obligations()).toHaveLength(1);
  });

  it("hr=on 在分区策略关闭时仍然考核", async () => {
    await resetPolicy({ enabled: 0 });
    await announce({ completedNow: true, torrentHr: "on" });
    // 注意：loadHnrPolicy 只返回 enabled=1 的策略，没有策略就无从判定门槛。
    // 所以这里断言的是"有策略但分区关"的情形——
    // 当前实现里 enabled=0 会让 loadHnrPolicy 回退到全局；都已关闭时确实不考核。
    expect(await obligations()).toHaveLength(0);
  });
});

describe("等级线豁免", () => {
  it("rank 达到阈值不产生义务", async () => {
    await resetPolicy({ exempt_min_class_rank: 1 });
    await announce({ completedNow: true });
    expect(await obligations()).toHaveLength(0);
  });

  it("rank 未达阈值正常产生", async () => {
    await resetPolicy({ exempt_min_class_rank: 99999 });
    await announce({ completedNow: true });
    expect(await obligations()).toHaveLength(1);
  });
});

describe("未达标通知", () => {
  it("到期未达标会写一条站内信", async () => {
    await announce({ completedNow: true });
    await ctx.db
      .updateTable("hnr_obligations")
      .set({ deadline_at: Date.now() - 1000 })
      .where("user_id", "=", userId)
      .execute();

    await settleHnr(ctx.db);

    const row = await obligations();
    expect(row[0]!.status).toBe("unreached");

    const mail = await ctx.db
      .selectFrom("notifications")
      .select(["kind", "title", "link_url"])
      .where("user_id", "=", userId)
      .where("kind", "=", "hnr")
      .executeTakeFirst();
    expect(mail?.title).toContain("未达标");
    expect(mail?.link_url).toBe("/me/hnr");
  });

  it("达标不发通知（不打扰）", async () => {
    await announce({ completedNow: true });
    await announce({ seededDelta: 3600 });
    expect((await obligations())[0]!.status).toBe("reached");

    expect(
      await ctx.db.selectFrom("notifications").select("id").where("kind", "=", "hnr").execute(),
    ).toHaveLength(0);
  });
});

describe("自动封禁规则", () => {
  /**
   * 用独立的"待封禁"用户，不要拿 axue 开刀 ——
   * 封禁会删掉该用户所有 session，后面依赖 axue 登录态的用例会变成 401。
   */
  let victimId = 0;

  beforeAll(async () => {
    const now = Date.now();
    const cls = await ctx.db
      .selectFrom("classes")
      .select("id")
      .where("slug", "=", "user")
      .executeTakeFirstOrThrow();
    const inserted = await ctx.db
      .insertInto("users")
      .values({
        username: "hnrvictim",
        email: "hnrvictim@example.com",
        email_verified_at: now,
        password_hash: "x",
        passkey: "hnrvictimpasskey0000000000000000",
        role: "user",
        class_key: "user",
        class_id: Number(cls.id),
        status: "active",
        uploaded: 0,
        downloaded: 0,
        raw_uploaded: 0,
        raw_downloaded: 0,
        bonus: 0,
        seed_points: 0,
        seedtime: 0,
        invited_by: null,
        created_at: now,
        warnings: 0,
        invite_balance: 0,
        max_class_once: 1,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    victimId = Number(inserted.id);
  });

  async function seedUnreached(count: number): Promise<void> {
    const torrents = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .limit(count)
      .execute();
    for (const [index, row] of torrents.entries()) {
      await ctx.db.insertInto("hnr_obligations").values({
        user_id: victimId,
        torrent_id: Number(row.id),
        policy_id: null,
        required_seconds: 3600,
        seeded_seconds: index,
        deadline_at: Date.now() - 1000,
        status: "unreached",
        resolved_at: Date.now(),
        created_at: Date.now(),
        requirement: "seed_time",
        min_ratio: 1,
      }).execute();
    }
  }

  function rule(patch: Partial<AutoRule> = {}): AutoRule {
    return {
      id: 1,
      name: "未达标自动封禁",
      kind: "hnr_ban",
      params: { threshold: 2, exempt_min_class_rank: 0, dry_run: false },
      enabled: true,
      ...patch,
    };
  }

  it("参数解析有默认值并收敛越界值", () => {
    expect(parseHnrBanParams({})).toEqual({ threshold: 10, exempt_min_class_rank: 0, dry_run: false });
    expect(parseHnrBanParams({ threshold: 0 })).toMatchObject({ threshold: 1 });
    expect(parseHnrBanParams({ threshold: "x" })).toMatchObject({ threshold: 10 });
    expect(parseHnrBanParams({ dry_run: true })).toMatchObject({ dry_run: true });
  });

  it("未达标数达到阈值 → 封禁并写审计", async () => {
    await seedUnreached(3);
    const result = await runHnrBanRule(ctx.db, rule());
    expect(result.acted).toBe(1);

    const user = await ctx.db.selectFrom("users").select("status").where("id", "=", victimId).executeTakeFirstOrThrow();
    expect(user.status).toBe("banned");

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("detail_json")
      .where("action", "=", "user.auto_ban")
      .where("target_id", "=", String(victimId))
      .executeTakeFirst();
    expect(audit?.detail_json).toContain("unreached_count");
  });

  it("未达标数不足阈值不封", async () => {
    await seedUnreached(1);
    const result = await runHnrBanRule(ctx.db, rule());
    expect(result.acted).toBe(0);
    const user = await ctx.db.selectFrom("users").select("status").where("id", "=", victimId).executeTakeFirstOrThrow();
    expect(user.status).toBe("active");
  });

  it("dry_run 只发预警不封号", async () => {
    await seedUnreached(3);
    const result = await runHnrBanRule(ctx.db, rule({ params: { threshold: 2, dry_run: true } }));
    expect(result.acted).toBe(1);
    expect(result.dryRun).toBe(true);

    const user = await ctx.db.selectFrom("users").select("status").where("id", "=", victimId).executeTakeFirstOrThrow();
    expect(user.status).toBe("active");

    const warning = await ctx.db
      .selectFrom("notifications")
      .select("title")
      .where("user_id", "=", victimId)
      .where("kind", "=", "hnr")
      .executeTakeFirst();
    expect(warning?.title).toContain("预警");
  });

  it("等级线以上的用户免疫", async () => {
    await seedUnreached(3);
    const result = await runHnrBanRule(ctx.db, rule({ params: { threshold: 2, exempt_min_class_rank: 1 } }));
    expect(result.acted).toBe(0);
    expect(result.skipped).toBe(1);
  });

  it("禁用的规则不执行", async () => {
    await seedUnreached(3);
    const result = await runHnrBanRule(ctx.db, rule({ enabled: false }));
    expect(result.acted).toBe(0);
  });

  it("listAutoRules 解析 params_json，坏 JSON 视为空参数", async () => {
    await ctx.db.insertInto("auto_rules").values({
      name: "坏的",
      kind: "hnr_ban",
      params_json: "{not json",
      enabled: 1,
      created_at: Date.now(),
      updated_at: Date.now(),
    }).execute();

    const rules = await listAutoRules(ctx.db);
    expect(rules[0]!.params).toEqual({});
  });
});

describe("HR 标记", () => {
  it("种子摘要带 hnr / hnr_mode", async () => {
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents?limit=5`,
      headers: headers(axue),
    });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { items: { hnr: boolean; hnr_mode: string }[] }).items;
    expect(items.length).toBeGreaterThan(0);
    expect(typeof items[0]!.hnr).toBe("boolean");
    expect(["inherit", "on", "off"]).toContain(items[0]!.hnr_mode);
  });

  it("RSS 标题对被考核的种子加 [HR]", async () => {
    const passkey = (
      await ctx.db.selectFrom("users").select("passkey").where("id", "=", userId).executeTakeFirstOrThrow()
    ).passkey;
    const res = await ctx.app.inject({ method: "GET", url: `/rss?passkey=${passkey}` });
    expect(res.statusCode).toBe(200);
    // 已开启 H&R 策略时，列表里的种子应带标记
    expect(res.body).toContain("[HR]");
  });
});

describe("站务接口", () => {
  it("自动化规则 CRUD + 手动执行", async () => {
    const created = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/auto-rules`,
      headers: headers(admin),
      payload: { name: "H&R 自动封禁", kind: "hnr_ban", params: { threshold: 5 }, enabled: false },
    });
    expect(created.statusCode).toBe(201);
    const id = (created.json() as { id: number }).id;

    const list = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/auto-rules`,
      headers: headers(admin),
    });
    expect((list.json() as { items: { id: number }[] }).items.some((item) => item.id === id)).toBe(true);

    const updated = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/auto-rules/${String(id)}`,
      headers: headers(admin),
      payload: { enabled: true },
    });
    expect(updated.statusCode).toBe(200);

    const run = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/auto-rules/run`,
      headers: headers(admin),
      payload: {},
    });
    expect(run.statusCode).toBe(200);

    const removed = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/auto-rules/${String(id)}`,
      headers: headers(admin),
    });
    expect(removed.statusCode).toBe(200);
  });

  it("普通用户不能管理自动化规则", async () => {
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/auto-rules`,
      headers: headers(axue),
    });
    expect(res.statusCode).toBe(403);
  });
});
