import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, type LoggedIn, type TestContext } from "./helpers.js";
import { clearClientRuleCache, evaluateClient, isValidPattern } from "../src/lib/client-rules.js";
import { loadTrackerPolicy, saveTrackerPolicy } from "../src/tracker/policy.js";
import { identifyClient } from "../src/tracker/client-id.js";

/**
 * 客户端黑白名单。
 *
 * 重点：
 * 1. `off` 模式完全不影响行为（升级后不能把现有客户端挡在门外）；
 * 2. blacklist 命中 deny 才拒；whitelist 必须命中 allow；
 * 3. 规则按 priority 升序，第一条命中的生效（可以"白名单盖过黑名单"）；
 * 4. 正则写错在保存时就被拒，不会带着坏规则跑；
 * 5. 站务改完规则立刻生效（5 秒缓存会被主动清掉）。
 */

let ctx: TestContext;
let admin: LoggedIn;
let passkey = "";
let infoHashHex = "";
let torrentId = 0;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

function percentEncode(buffer: Buffer): string {
  return [...buffer].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
}

/** 造一个带真实客户端前缀的 peer_id（20 字节）。 */
function peerIdOf(prefix: string): Buffer {
  const raw = `${prefix}${"0".repeat(20 - prefix.length)}`.slice(0, 20);
  return Buffer.from(raw, "ascii");
}

function announce(peerId: Buffer, infoHash = infoHashHex): string {
  const params = [
    `info_hash=${percentEncode(Buffer.from(infoHash, "hex"))}`,
    `peer_id=${percentEncode(peerId)}`,
    "port=6881",
    "uploaded=0",
    "downloaded=0",
    "left=0",
    "compact=1",
    "event=started",
  ];
  return `/announce/${passkey}?${params.join("&")}`;
}

async function createRule(payload: {
  name?: string;
  pattern: string;
  action?: "allow" | "deny";
  priority?: number;
  enabled?: boolean;
}) {
  return ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/staff/client-rules`,
    headers: headers(admin),
    payload: {
      name: payload.name ?? "测试规则",
      pattern: payload.pattern,
      action: payload.action ?? "deny",
      priority: payload.priority ?? 100,
      enabled: payload.enabled ?? true,
    },
  });
}

async function setMode(mode: "off" | "blacklist" | "whitelist"): Promise<void> {
  const current = await loadTrackerPolicy(ctx.db);
  await saveTrackerPolicy(ctx.db, { client_mode: mode }, current.revision);
  clearClientRuleCache();
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");

  const user = await ctx.db
    .selectFrom("users")
    .select("passkey")
    .where("username", "=", "axue")
    .executeTakeFirstOrThrow();
  passkey = user.passkey;

  const torrent = await ctx.db
    .selectFrom("torrents")
    .select(["id", "info_hash"])
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .executeTakeFirstOrThrow();
  torrentId = Number(torrent.id);
  infoHashHex = torrent.info_hash;
});

beforeEach(async () => {
  await ctx.db.deleteFrom("client_rules").execute();
  await ctx.db.deleteFrom("peers").execute();
  clearClientRuleCache();
  await setMode("off");
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("模式语义", () => {
  it("off 模式下一律放行，连 deny 规则都不看", async () => {
    await createRule({ pattern: "qbittorrent", action: "deny" });
    const verdict = await evaluateClient(ctx.db, {
      family: "qbittorrent",
      name: "qBittorrent 4.6.2",
      mode: "off",
    });
    expect(verdict.allowed).toBe(true);
  });

  it("blacklist：命中 deny 才拒，没命中放行", async () => {
    await createRule({ pattern: "qbittorrent", action: "deny" });

    const denied = await evaluateClient(ctx.db, {
      family: "qbittorrent",
      name: "qBittorrent 4.6.2",
      mode: "blacklist",
    });
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toContain("qBittorrent");

    const allowed = await evaluateClient(ctx.db, {
      family: "transmission",
      name: "Transmission 4.0",
      mode: "blacklist",
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.rule).toBeNull();
  });

  it("whitelist：只有命中 allow 才放行", async () => {
    await createRule({ pattern: "transmission", action: "allow" });

    const allowed = await evaluateClient(ctx.db, {
      family: "transmission",
      name: "Transmission 4.0",
      mode: "whitelist",
    });
    expect(allowed.allowed).toBe(true);

    const denied = await evaluateClient(ctx.db, {
      family: "xunlei",
      name: "Xunlei 1.0",
      mode: "whitelist",
    });
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toContain("not in whitelist");
  });

  it("按 priority 升序，第一条命中的生效（allow 可以盖过 deny）", async () => {
    // 先加一条 deny（优先级低）
    await createRule({ name: "禁迅雷", pattern: "xunlei", action: "deny", priority: 200 });
    // 再加一条更高优先级的 allow
    await createRule({ name: "放行迅雷", pattern: "xunlei", action: "allow", priority: 10 });

    const verdict = await evaluateClient(ctx.db, {
      family: "xunlei",
      name: "Xunlei 1.0",
      mode: "blacklist",
    });
    expect(verdict.allowed).toBe(true);
    expect(verdict.rule?.name).toBe("放行迅雷");
  });

  it("禁用的规则不参与匹配", async () => {
    await createRule({ pattern: "qbittorrent", action: "deny", enabled: false });
    const verdict = await evaluateClient(ctx.db, {
      family: "qbittorrent",
      name: "qBittorrent 4.6.2",
      mode: "blacklist",
    });
    expect(verdict.allowed).toBe(true);
  });
});

describe("announce 拦截", () => {
  it("blacklist 下被拒的客户端拿不到 peer 列表，也不写 peer", async () => {
    await createRule({ pattern: "xunlei", action: "deny" });
    await setMode("blacklist");

    const res = await ctx.app.inject({
      method: "GET",
      url: announce(peerIdOf("-XL0012-")),
    });
    expect(res.body).toContain("client not allowed");
    expect(await ctx.db.selectFrom("peers").select("id").execute()).toHaveLength(0);
  });

  it("未被拒的客户端照常 announce", async () => {
    await createRule({ pattern: "xunlei", action: "deny" });
    await setMode("blacklist");

    const res = await ctx.app.inject({
      method: "GET",
      url: announce(peerIdOf("-qB4650-")),
    });
    expect(res.body).not.toContain("client not allowed");
    expect(await ctx.db.selectFrom("peers").select("id").where("torrent_id", "=", torrentId).execute()).toHaveLength(1);
  });

  it("off 模式下同一个客户端不被拦", async () => {
    await createRule({ pattern: "xunlei", action: "deny" });
    await setMode("off");

    const res = await ctx.app.inject({ method: "GET", url: announce(peerIdOf("-XL0012-")) });
    expect(res.body).not.toContain("client not allowed");
  });

  it("改规则后立刻生效（不依赖 5 秒缓存过期）", async () => {
    await setMode("blacklist");
    // 先跑一次，把空规则集读进缓存
    expect((await ctx.app.inject({ method: "GET", url: announce(peerIdOf("-TR4000-")) })).body).not.toContain(
      "client not allowed",
    );

    await createRule({ pattern: "transmission", action: "deny" });
    const res = await ctx.app.inject({ method: "GET", url: announce(peerIdOf("-TR4000-")) });
    expect(res.body).toContain("client not allowed");
  });
});

describe("站务接口", () => {
  it("列表返回规则与当前模式", async () => {
    await createRule({ name: "禁迅雷", pattern: "xunlei" });
    await setMode("blacklist");

    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/client-rules`,
      headers: headers(admin),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { mode: string; items: { name: string; pattern: string }[] };
    expect(body.mode).toBe("blacklist");
    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.pattern).toBe("xunlei");
  });

  it("非法正则 400，不会入库", async () => {
    const res = await createRule({ pattern: "([unclosed" });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("invalid_pattern");
    expect(await ctx.db.selectFrom("client_rules").select("id").execute()).toHaveLength(0);
  });

  it("更新与删除", async () => {
    const created = await createRule({ pattern: "xunlei", action: "deny" });
    const id = (created.json() as { id: number }).id;

    const updated = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/client-rules/${String(id)}`,
      headers: headers(admin),
      payload: { action: "allow", priority: 5 },
    });
    expect(updated.statusCode).toBe(200);

    const row = await ctx.db
      .selectFrom("client_rules")
      .select(["action", "priority"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.action).toBe("allow");
    expect(Number(row.priority)).toBe(5);

    const removed = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/client-rules/${String(id)}`,
      headers: headers(admin),
    });
    expect(removed.statusCode).toBe(200);
    expect(await ctx.db.selectFrom("client_rules").select("id").execute()).toHaveLength(0);
  });

  it("普通用户无权访问；缺 CSRF 403", async () => {
    const axue = await login(ctx.app, "axue", "test-password-123");
    const denied = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/client-rules`,
      headers: headers(axue),
    });
    expect(denied.statusCode).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/client-rules`,
      headers: { cookie: admin.cookieHeader },
      payload: { name: "x", pattern: "y" },
    });
    expect(noCsrf.statusCode).toBe(403);
  });
});

describe("工具函数", () => {
  it("isValidPattern 校验正则", () => {
    expect(isValidPattern("qbittorrent")).toBe(true);
    expect(isValidPattern("qbittorrent|deluge")).toBe(true);
    expect(isValidPattern("([")).toBe(false);
    expect(isValidPattern("")).toBe(false);
    expect(isValidPattern("x".repeat(201))).toBe(false);
  });

  it("identifyClient 能认出常见前缀（规则匹配依赖它）", () => {
    expect(identifyClient(peerIdOf("-qB4650-").toString("hex")).family).toBe("qbittorrent");
    expect(identifyClient(peerIdOf("-TR4000-").toString("hex")).family).toBe("transmission");
    expect(identifyClient(peerIdOf("-XL0012-").toString("hex")).family).toBe("xunlei");
  });
});
