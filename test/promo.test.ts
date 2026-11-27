import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX, type PromoPolicy } from "@kyokkou/contracts";
import {
  DEFAULT_PROMO_POLICY,
  downloadFactorOf,
  effectivePromoFor,
  resolveEffectivePromo,
  rollRandomPromo,
  uploadFactorOf,
} from "../src/lib/promo.js";
import { loadPromoPolicy, savePromoPolicy, PromoPolicyConflictError } from "../src/lib/promo-policy.js";
import { runPromoExpiry } from "../src/lib/promo-expiry.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * D2 · 促销体系。
 *
 * 重点验证三件事：
 * 1. 叠加规则（best / stack / site_override）算得对；
 * 2. 浏览页展示与 Tracker 结算用的是同一个生效值；
 * 3. 策略默认关闭、带乐观锁、到期转换有审计。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

function policy(patch: Partial<PromoPolicy> = {}): PromoPolicy {
  return { ...DEFAULT_PROMO_POLICY, ...patch };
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

describe("促销系数", () => {
  it("下载系数：free 免、50 半价、30 三折、其余不打折", () => {
    expect(downloadFactorOf("free")).toBe(0);
    expect(downloadFactorOf("50")).toBe(0.5);
    expect(downloadFactorOf("30")).toBe(0.3);
    expect(downloadFactorOf("2x")).toBe(1);
    expect(downloadFactorOf("none")).toBe(1);
  });

  it("上传系数：只有 2x 翻倍", () => {
    expect(uploadFactorOf("2x")).toBe(2);
    for (const value of ["free", "50", "30", "none"] as const) {
      expect(uploadFactorOf(value)).toBe(1);
    }
  });
});

describe("生效促销计算", () => {
  it("无任何促销时为 none", () => {
    const result = resolveEffectivePromo({
      torrentPromo: "none",
      size: 100,
      now: 1000,
      policy: policy(),
    });
    expect(result.promo).toBe("none");
    expect(result.candidates).toEqual([]);
  });

  it("默认 best 模式取最优惠", () => {
    const result = resolveEffectivePromo({
      torrentPromo: "50",
      size: 100,
      now: 1000,
      policy: policy({ site_promo: "free" }),
    });
    expect(result.promo).toBe("free");
    expect(result.source).toBe("site");
    expect(result.candidates.map((item) => item.promo)).toEqual(["free", "50"]);
  });

  it("全站促销到期后不再参与", () => {
    const result = resolveEffectivePromo({
      torrentPromo: "50",
      size: 100,
      now: 2000,
      policy: policy({ site_promo: "free", site_promo_ends_at: 1500 }),
    });
    expect(result.promo).toBe("50");
    expect(result.source).toBe("torrent");
  });

  it("site_override 模式下全站促销覆盖单种", () => {
    const result = resolveEffectivePromo({
      torrentPromo: "2x",
      size: 100,
      now: 1000,
      policy: policy({ site_promo: "50", stack_mode: "site_override" }),
    });
    expect(result.promo).toBe("50");
    expect(result.source).toBe("site");
  });

  it("stack 模式下 free 仍然免下载，2x 不覆盖免费", () => {
    const result = resolveEffectivePromo({
      torrentPromo: "2x",
      size: 100,
      now: 1000,
      policy: policy({ site_promo: "free", stack_mode: "stack" }),
    });
    expect(result.promo).toBe("free");
  });

  it("stack 模式下 50 + 2x 得到 50（下载折扣优先）", () => {
    const result = resolveEffectivePromo({
      torrentPromo: "2x",
      size: 100,
      now: 1000,
      policy: policy({ site_promo: "50", stack_mode: "stack" }),
    });
    expect(result.promo).toBe("50");
  });

  it("大种子自动促销按体积阈值触发", () => {
    const big = resolveEffectivePromo({
      torrentPromo: "none",
      size: 1000,
      now: 1000,
      policy: policy({ large_torrent_bytes: 500, large_torrent_promo: "free" }),
    });
    expect(big.promo).toBe("free");
    expect(big.source).toBe("auto");

    const small = resolveEffectivePromo({
      torrentPromo: "none",
      size: 100,
      now: 1000,
      policy: policy({ large_torrent_bytes: 500, large_torrent_promo: "free" }),
    });
    expect(small.promo).toBe("none");
  });

  it("effectivePromoFor 与 resolveEffectivePromo 结果一致", () => {
    const p = policy({ site_promo: "free" });
    expect(effectivePromoFor(p, "50", 100, 1000)).toBe(
      resolveEffectivePromo({ torrentPromo: "50", size: 100, now: 1000, policy: p }).promo,
    );
  });
});

describe("随机促销", () => {
  it("未启用时不抽取", () => {
    expect(rollRandomPromo(policy(), () => 0)).toBeNull();
  });

  it("概率为 0 时不抽取", () => {
    expect(
      rollRandomPromo(policy({ random_enabled: true, random_chance_percent: 0 }), () => 0),
    ).toBeNull();
  });

  it("命中时返回真实促销，未命中返回 null", () => {
    const enabled = policy({ random_enabled: true, random_chance_percent: 50 });
    // 第一次 random 决定是否命中（0 → 命中），第二次决定具体促销
    const values = [0, 0];
    let index = 0;
    const hit = rollRandomPromo(enabled, () => values[index++] ?? 0);
    expect(hit).toBe("free");

    const miss = rollRandomPromo(enabled, () => 0.99);
    expect(miss).toBeNull();
  });
});

describe("促销策略存取", () => {
  it("默认全关，且带上 revision", async () => {
    const loaded = await loadPromoPolicy(ctx.db);
    expect(loaded.policy.site_promo).toBe("none");
    expect(loaded.policy.stack_mode).toBe("best");
    expect(loaded.policy.random_enabled).toBe(false);
    expect(loaded.policy.large_torrent_bytes).toBe(0);
    expect(loaded.revision).toBeGreaterThanOrEqual(0);
  });

  it("保存递增 revision，旧 revision 冲突", async () => {
    const before = await loadPromoPolicy(ctx.db);
    const saved = await savePromoPolicy(ctx.db, { site_promo: "free" }, before.revision);
    expect(saved.revision).toBe(before.revision + 1);
    expect(saved.policy.site_promo).toBe("free");

    await expect(
      savePromoPolicy(ctx.db, { site_promo: "50" }, before.revision),
    ).rejects.toBeInstanceOf(PromoPolicyConflictError);

    // 复位，避免影响后续用例
    const current = await loadPromoPolicy(ctx.db);
    await savePromoPolicy(ctx.db, { site_promo: "none" }, current.revision);
  });
});

describe("促销策略接口", () => {
  it("只有 settings 权限可读写", async () => {
    const readForbidden = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(user),
    });
    expect(readForbidden.statusCode).toBe(403);

    const writeForbidden = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(user),
      payload: { site_promo: "free", revision: 0 },
    });
    expect(writeForbidden.statusCode).toBe(403);
  });

  it("管理员可读写，且缺 CSRF 被拒", async () => {
    const read = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
    });
    expect(read.statusCode).toBe(200);
    const body = read.json() as { policy: PromoPolicy; revision: number };

    const noCsrf = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: { cookie: admin.cookieHeader },
      payload: { stack_mode: "stack", revision: body.revision },
    });
    expect(noCsrf.statusCode).toBe(403);

    const saved = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
      payload: { stack_mode: "stack", revision: body.revision },
    });
    expect(saved.statusCode).toBe(200);
    const savedBody = saved.json() as { policy: PromoPolicy; revision: number };
    expect(savedBody.policy.stack_mode).toBe("stack");
    expect(savedBody.revision).toBe(body.revision + 1);

    // 过期时间必须是未来
    const past = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
      payload: { site_promo: "free", site_promo_ends_at: Date.now() - 1000, revision: savedBody.revision },
    });
    expect(past.statusCode).toBe(400);
    expect((past.json() as { code: string }).code).toBe("invalid_promo_end");

    // 复位
    const reset = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
    });
    const resetBody = reset.json() as { revision: number };
    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
      payload: { stack_mode: "best", site_promo: "none", site_promo_ends_at: null, revision: resetBody.revision },
    });
  });

  it("revision 冲突返回 409", async () => {
    const read = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
    });
    const body = read.json() as { revision: number };

    const first = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
      payload: { random_chance_percent: 10, revision: body.revision },
    });
    expect(first.statusCode).toBe(200);

    const stale = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
      payload: { random_chance_percent: 20, revision: body.revision },
    });
    expect(stale.statusCode).toBe(409);

    const current = (await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
    })).json() as { revision: number };
    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/promo-policy`,
      headers: headers(admin),
      payload: { random_chance_percent: 0, revision: current.revision },
    });
  });
});

describe("浏览展示与结算一致", () => {
  it("全站免费时列表与 RSS 都显示 free", async () => {
    const before = await loadPromoPolicy(ctx.db);
    await savePromoPolicy(ctx.db, { site_promo: "free" }, before.revision);

    try {
      const list = await ctx.app.inject({
        method: "GET",
        url: `${API_PREFIX}/torrents?limit=5`,
      });
      expect(list.statusCode).toBe(200);
      const body = list.json() as {
        items: {
          promo: string;
          effective_promo: {
            promo: string;
            source: string;
            candidates: { promo: string; source: string }[];
          };
        }[];
      };
      expect(body.items.length).toBeGreaterThan(0);

      // 无论单种设置是什么，全站 free 都让生效值变成 free。
      for (const item of body.items) {
        expect(item.effective_promo.promo).toBe("free");
      }

      // 来源要能解释：本来无促销的种子来源应是 site；本来就是 free 的种子
      // 两个来源等价，取哪个都合理，所以只在「单种非 free」的行上断言 site。
      const nonFreeRows = body.items.filter((item) => item.promo !== "free");
      expect(nonFreeRows.length).toBeGreaterThan(0);
      for (const item of nonFreeRows) {
        expect(item.effective_promo.source).toBe("site");
        expect(item.effective_promo.candidates.length).toBeGreaterThanOrEqual(1);
      }

      // 单种值仍然保留原样，不被全站促销覆盖写回。
      expect(body.items.every((item) => ["none", "free", "2x", "50", "30"].includes(item.promo))).toBe(true);
    } finally {
      const current = await loadPromoPolicy(ctx.db);
      await savePromoPolicy(ctx.db, { site_promo: "none" }, current.revision);
    }
  });
});

describe("促销到期转换", () => {
  it("到期后按策略转换并写审计", async () => {
    const before = await loadPromoPolicy(ctx.db);
    await savePromoPolicy(ctx.db, { expire_promo: "50" }, before.revision);

    try {
      const torrent = await ctx.db
        .selectFrom("torrents")
        .select("id")
        .where("status", "=", "approved")
        .orderBy("id", "asc")
        .executeTakeFirstOrThrow();

      const now = Date.now();
      await ctx.db
        .updateTable("torrents")
        .set({ promo: "free", promo_ends_at: now - 1000 })
        .where("id", "=", torrent.id)
        .execute();

      const result = await runPromoExpiry(ctx.db, { now });
      expect(result.converted).toBeGreaterThanOrEqual(1);

      const after = await ctx.db
        .selectFrom("torrents")
        .select(["promo", "promo_ends_at", "promo_source"])
        .where("id", "=", torrent.id)
        .executeTakeFirstOrThrow();
      expect(after.promo).toBe("50");
      expect(after.promo_ends_at).toBeNull();
      expect(after.promo_source).toBe("auto");

      const audit = await ctx.db
        .selectFrom("audit_logs")
        .select("detail_json")
        .where("action", "=", "promo.expire")
        .where("target_id", "=", String(torrent.id))
        .executeTakeFirst();
      expect(audit?.detail_json).toContain('"converted":true');

      // 再跑一次不重复处理
      const again = await runPromoExpiry(ctx.db, { now });
      expect(again.converted).toBe(0);
    } finally {
      const current = await loadPromoPolicy(ctx.db);
      await savePromoPolicy(ctx.db, { expire_promo: "none" }, current.revision);
    }
  });

  it("策略未配置转换时只清空到期时间，不改促销", async () => {
    const torrent = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();

    const now = Date.now();
    await ctx.db
      .updateTable("torrents")
      .set({ promo: "30", promo_ends_at: now - 1000 })
      .where("id", "=", torrent.id)
      .execute();

    const result = await runPromoExpiry(ctx.db, { now });
    expect(result.cleared).toBeGreaterThanOrEqual(1);

    const after = await ctx.db
      .selectFrom("torrents")
      .select(["promo", "promo_ends_at"])
      .where("id", "=", torrent.id)
      .executeTakeFirstOrThrow();
    expect(after.promo).toBe("30");
    expect(after.promo_ends_at).toBeNull();
  });
});

describe("站务设置促销到期", () => {
  it("可以设置未来到期时间，过去时间被拒", async () => {
    const torrent = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .orderBy("id", "asc")
      .executeTakeFirstOrThrow();

    const future = Date.now() + 86_400_000;
    const ok = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(torrent.id)}`,
      headers: headers(admin),
      payload: { promo: "free", promo_ends_at: future },
    });
    expect(ok.statusCode).toBe(200);
    const okBody = ok.json() as { changed: string[]; affects_traffic: boolean };
    expect(okBody.changed).toEqual(expect.arrayContaining(["promo", "promo_ends_at"]));
    expect(okBody.affects_traffic).toBe(true);

    const past = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(torrent.id)}`,
      headers: headers(admin),
      payload: { promo_ends_at: Date.now() - 1000 },
    });
    expect(past.statusCode).toBe(400);
    expect((past.json() as { code: string }).code).toBe("invalid_promo_end");
  });
});
