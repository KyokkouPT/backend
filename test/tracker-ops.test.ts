import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { identifyClient, KNOWN_CLIENT_FAMILIES } from "../src/tracker/client-id.js";
import {
  DEFAULT_TRACKER_POLICY,
  TrackerPolicyConflictError,
  loadTrackerPolicy,
  pruneAnnounceLogs,
  runDeadTorrentCleanup,
  saveTrackerPolicy,
} from "../src/tracker/policy.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * D3c · 客户端识别、announce 日志、死种清理、多 Tracker 地址。
 *
 * 这一组不改流量结算，重点验证：
 * 1. peer_id 前缀识别（含识别不出时返回 unknown，不猜测）；
 * 2. 死种判定与 mark/delete 两种处理；
 * 3. 日志保留期清理；
 * 4. Tracker 地址的协议校验与去重。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

/** 把 ASCII 字符串转成 peer_id 的十六进制表示。 */
function peerHex(ascii: string): string {
  return Buffer.from(ascii.padEnd(20, "0").slice(0, 20), "binary").toString("hex");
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

describe("客户端识别", () => {
  it("识别 qBittorrent 并解出可读版本", () => {
    const result = identifyClient(peerHex("-qB4600-"));
    expect(result.family).toBe("qbittorrent");
    expect(result.name).toBe("qBittorrent 4.6");
  });

  it("识别 Transmission / Deluge / uTorrent", () => {
    expect(identifyClient(peerHex("-TR4050-")).family).toBe("transmission");
    expect(identifyClient(peerHex("-DE2000-")).family).toBe("deluge");
    expect(identifyClient(peerHex("-UT3000-")).family).toBe("utorrent");
  });

  it("长短不合法时返回 unknown，不猜测", () => {
    expect(identifyClient("").family).toBe("unknown");
    expect(identifyClient("abcd").family).toBe("unknown");
    expect(identifyClient(peerHex("XXXX-XXXX-")).family).toBe("unknown");
  });

  it("已知家族表不含重复项", () => {
    const families = KNOWN_CLIENT_FAMILIES.map((item) => item.family);
    expect(new Set(families).size).toBe(families.length);
  });
});

describe("Tracker 策略", () => {
  it("默认全关", async () => {
    const loaded = await loadTrackerPolicy(ctx.db);
    expect(loaded.policy).toEqual(DEFAULT_TRACKER_POLICY);
    expect(loaded.policy.announce_log_enabled).toBe(false);
    expect(loaded.policy.dead_torrent_enabled).toBe(false);
  });

  it("保存递增 revision，旧 revision 冲突", async () => {
    const before = await loadTrackerPolicy(ctx.db);
    const saved = await saveTrackerPolicy(ctx.db, { announce_log_enabled: true }, before.revision);
    expect(saved.revision).toBe(before.revision + 1);
    expect(saved.policy.announce_log_enabled).toBe(true);

    await expect(
      saveTrackerPolicy(ctx.db, { dead_after_days: 30 }, before.revision),
    ).rejects.toBeInstanceOf(TrackerPolicyConflictError);

    const current = await loadTrackerPolicy(ctx.db);
    await saveTrackerPolicy(ctx.db, { announce_log_enabled: false }, current.revision);
  });

  it("越界值被收敛到合法范围", async () => {
    const before = await loadTrackerPolicy(ctx.db);
    const saved = await saveTrackerPolicy(
      ctx.db,
      { dead_after_days: 99999, announce_log_retention_days: -5 },
      before.revision,
    );
    expect(saved.policy.dead_after_days).toBe(3650);
    expect(saved.policy.announce_log_retention_days).toBe(1);

    const current = await loadTrackerPolicy(ctx.db);
    await saveTrackerPolicy(
      ctx.db,
      { dead_after_days: 90, announce_log_retention_days: 7 },
      current.revision,
    );
  });
});

describe("死种清理", () => {
  it("策略关闭时不做任何处理", async () => {
    const result = await runDeadTorrentCleanup(ctx.db);
    expect(result).toEqual({ marked: 0, deleted: 0 });
  });

  it("mark 模式只打标记，不隐藏种子", async () => {
    const torrent = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .orderBy("id", "asc")
      .executeTakeFirstOrThrow();
    const id = Number(torrent.id);

    // 造一个「很久以前、无做种」
    const oldCreated = Date.now() - 200 * 86_400_000;
    await ctx.db
      .updateTable("torrents")
      .set({ seeders: 0, leechers: 0, created_at: oldCreated, dead_at: null })
      .where("id", "=", id)
      .execute();

    const before = await loadTrackerPolicy(ctx.db);
    await saveTrackerPolicy(
      ctx.db,
      { dead_torrent_enabled: true, dead_after_days: 90, dead_min_seeders: 0, dead_action: "mark" },
      before.revision,
    );

    const result = await runDeadTorrentCleanup(ctx.db);
    expect(result.marked).toBeGreaterThanOrEqual(1);
    expect(result.deleted).toBe(0);

    const row = await ctx.db
      .selectFrom("torrents")
      .select(["dead_at", "deleted_at"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.dead_at).not.toBeNull();
    expect(row.deleted_at).toBeNull();

    // 仍可见（mark 不隐藏）
    const list = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents?limit=50` });
    const ids = (list.json() as { items: { id: number }[] }).items.map((item) => item.id);
    expect(ids).toContain(id);

    // 不重复处理
    const again = await runDeadTorrentCleanup(ctx.db);
    expect(again.marked).toBe(0);
  });

  it("delete 模式软删除死种", async () => {
    const torrent = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .where("dead_at", "is", null)
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    const id = Number(torrent.id);

    const oldCreated = Date.now() - 200 * 86_400_000;
    await ctx.db
      .updateTable("torrents")
      .set({ seeders: 0, leechers: 0, created_at: oldCreated })
      .where("id", "=", id)
      .execute();

    const before = await loadTrackerPolicy(ctx.db);
    await saveTrackerPolicy(ctx.db, { dead_action: "delete" }, before.revision);

    const result = await runDeadTorrentCleanup(ctx.db);
    expect(result.deleted).toBeGreaterThanOrEqual(1);

    const row = await ctx.db
      .selectFrom("torrents")
      .select(["dead_at", "deleted_at", "delete_reason"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.dead_at).not.toBeNull();
    expect(row.deleted_at).not.toBeNull();
    expect(row.delete_reason).toContain("死种自动清理");

    // 公开列表不可见
    const list = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents?limit=50` });
    expect((list.json() as { items: { id: number }[] }).items.map((item) => item.id)).not.toContain(id);

    // 复位策略
    const current = await loadTrackerPolicy(ctx.db);
    await saveTrackerPolicy(
      ctx.db,
      { dead_torrent_enabled: false, dead_action: "mark" },
      current.revision,
    );
  });

  it("有做种的种子不会被清理", async () => {
    const torrent = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .orderBy("id", "asc")
      .executeTakeFirstOrThrow();
    const id = Number(torrent.id);

    await ctx.db
      .updateTable("torrents")
      .set({ seeders: 5, leechers: 0, created_at: Date.now() - 400 * 86_400_000, dead_at: null })
      .where("id", "=", id)
      .execute();

    const before = await loadTrackerPolicy(ctx.db);
    await saveTrackerPolicy(
      ctx.db,
      { dead_torrent_enabled: true, dead_after_days: 90, dead_min_seeders: 0, dead_action: "mark" },
      before.revision,
    );

    const result = await runDeadTorrentCleanup(ctx.db);
    const row = await ctx.db
      .selectFrom("torrents")
      .select("dead_at")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.dead_at).toBeNull();
    expect(result.marked).toBeGreaterThanOrEqual(0);

    const current = await loadTrackerPolicy(ctx.db);
    await saveTrackerPolicy(ctx.db, { dead_torrent_enabled: false }, current.revision);
  });
});

describe("announce 日志保留期", () => {
  it("清理超过保留期的记录", async () => {
    const now = Date.now();
    await ctx.db
      .insertInto("announce_logs")
      .values([
        { user_id: 1, torrent_id: 1, event: "started", ip: "1.1.1.1", uploaded: 0, downloaded: 0, left_bytes: 0, client_name: "t", created_at: now - 30 * 86_400_000 },
        { user_id: 1, torrent_id: 1, event: "started", ip: "1.1.1.1", uploaded: 0, downloaded: 0, left_bytes: 0, client_name: "t", created_at: now },
      ])
      .execute();

    const pruned = await pruneAnnounceLogs(ctx.db, { now });
    expect(pruned).toBeGreaterThanOrEqual(1);

    const remaining = await ctx.db
      .selectFrom("announce_logs")
      .select("id")
      .where("created_at", ">=", now - 86_400_000)
      .execute();
    expect(remaining.length).toBeGreaterThanOrEqual(1);
  });
});

describe("Tracker 策略接口", () => {
  it("只有 settings 权限可读写，缺 CSRF 被拒，冲突 409", async () => {
    const forbidden = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/tracker-policy`,
      headers: headers(user),
    });
    expect(forbidden.statusCode).toBe(403);

    const read = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/tracker-policy`,
      headers: headers(admin),
    });
    expect(read.statusCode).toBe(200);
    const body = read.json() as { revision: number };

    const noCsrf = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/tracker-policy`,
      headers: { cookie: admin.cookieHeader },
      payload: { dead_after_days: 60, revision: body.revision },
    });
    expect(noCsrf.statusCode).toBe(403);

    const saved = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/tracker-policy`,
      headers: headers(admin),
      payload: { dead_after_days: 60, revision: body.revision },
    });
    expect(saved.statusCode).toBe(200);
    const savedBody = saved.json() as { policy: { dead_after_days: number }; revision: number };
    expect(savedBody.policy.dead_after_days).toBe(60);

    const stale = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/tracker-policy`,
      headers: headers(admin),
      payload: { dead_after_days: 30, revision: body.revision },
    });
    expect(stale.statusCode).toBe(409);

    const current = (await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/tracker-policy`,
      headers: headers(admin),
    })).json() as { revision: number };
    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/tracker-policy`,
      headers: headers(admin),
      payload: { dead_after_days: 90, revision: current.revision },
    });
  });
});

describe("多 Tracker 地址", () => {
  it("创建、去重、协议校验、上下线、删除", async () => {
    const url = `https://tracker-${String(Date.now())}.example/announce`;

    const created = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/tracker-urls`,
      headers: headers(admin),
      payload: { url, label: "备用" },
    });
    expect(created.statusCode).toBe(201);

    const duplicate = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/tracker-urls`,
      headers: headers(admin),
      payload: { url },
    });
    expect(duplicate.statusCode).toBe(409);

    const invalid = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/tracker-urls`,
      headers: headers(admin),
      payload: { url: "ftp://nope.example/announce" },
    });
    expect(invalid.statusCode).toBe(400);
    expect((invalid.json() as { code: string }).code).toBe("invalid_tracker_url");

    const list = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/tracker-urls`,
      headers: headers(admin),
    });
    expect(list.statusCode).toBe(200);
    const items = (list.json() as { items: { id: number; url: string; enabled: boolean }[] }).items;
    const target = items.find((item) => item.url === url);
    expect(target?.enabled).toBe(true);

    // 下线后公开列表看不到
    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/tracker-urls/${String(target!.id)}`,
      headers: headers(admin),
      payload: { enabled: false },
    });
    const publicList = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/tracker-urls` });
    expect(
      (publicList.json() as { items: { url: string }[] }).items.map((item) => item.url),
    ).not.toContain(url);

    // 删除
    const removed = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/tracker-urls/${String(target!.id)}`,
      headers: headers(admin),
    });
    expect(removed.statusCode).toBe(200);

    const missing = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/tracker-urls/${String(target!.id)}`,
      headers: headers(admin),
    });
    expect(missing.statusCode).toBe(404);
  });

  it("非 settings 权限不能管理地址", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/tracker-urls`,
      headers: headers(user),
      payload: { url: "https://x.example/announce" },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("客户端统计与 announce 日志接口", () => {
  it("统计按家族聚合，leechers = peers - seeders", async () => {
    const torrent = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .executeTakeFirstOrThrow();
    const userId = Number(
      (await ctx.db.selectFrom("users").select("id").where("username", "=", "axue").executeTakeFirstOrThrow()).id,
    );

    // 两个 qBittorrent peer，其中一个做种
    await ctx.db
      .deleteFrom("peers")
      .where("torrent_id", "=", torrent.id)
      .execute();
    await ctx.db
      .insertInto("peers")
      .values([
        {
          torrent_id: Number(torrent.id),
          user_id: userId,
          peer_id_hex: "a".repeat(40),
          ip: "10.0.0.1",
          port: 6881,
          left_bytes: 0,
          seeder: 1,
          last_seen: Date.now(),
          created_at: Date.now(),
          client_name: "qBittorrent 4.6",
          client_family: "qbittorrent",
        },
        {
          torrent_id: Number(torrent.id),
          user_id: userId,
          peer_id_hex: "b".repeat(40),
          ip: "10.0.0.2",
          port: 6882,
          left_bytes: 100,
          seeder: 0,
          last_seen: Date.now(),
          created_at: Date.now(),
          client_name: "Transmission 4.0",
          client_family: "transmission",
        },
      ])
      .execute();

    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/client-stats`,
      headers: headers(admin),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: { family: string; peers: number; seeders: number; leechers: number }[];
      total: number;
    };
    expect(body.total).toBeGreaterThanOrEqual(2);
    const qb = body.items.find((item) => item.family === "qbittorrent");
    expect(qb?.peers).toBe(1);
    expect(qb?.seeders).toBe(1);
    expect(qb?.leechers).toBe(0);

    const tr = body.items.find((item) => item.family === "transmission");
    expect(tr?.leechers).toBe(1);

    await ctx.db.deleteFrom("peers").where("torrent_id", "=", torrent.id).execute();
  });

  it("announce 日志分页与权限", async () => {
    const now = Date.now();
    await ctx.db
      .insertInto("announce_logs")
      .values(
        Array.from({ length: 3 }, (_, index) => ({
          user_id: null,
          torrent_id: null,
          event: "started",
          ip: "10.0.0.9",
          uploaded: index,
          downloaded: 0,
          left_bytes: 0,
          client_name: `Client ${String(index)}`,
          created_at: now,
        })),
      )
      .execute();

    const forbidden = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/announce-logs`,
      headers: headers(user),
    });
    expect(forbidden.statusCode).toBe(403);

    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/announce-logs?limit=2`,
      headers: headers(admin),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: { id: number; client_name: string | null }[];
      next_cursor: number | null;
    };
    expect(body.items).toHaveLength(2);
    expect(body.next_cursor).toBeTruthy();

    const next = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/announce-logs?limit=2&before=${String(body.next_cursor)}`,
      headers: headers(admin),
    });
    const nextItems = (next.json() as { items: { id: number }[] }).items;
    expect(nextItems.every((item) => !body.items.some((prev) => prev.id === item.id))).toBe(true);
  });
});

describe("announce 写入客户端信息", () => {
  it("开启日志后 announce 会记录客户端名", async () => {
    // 直接调用 peer 写入路径验证客户端字段落库
    const { upsertPeer } = await import("../src/tracker/peer-store.js");
    const torrent = await ctx.db
      .selectFrom("torrents")
      .select("id")
      .where("status", "=", "approved")
      .executeTakeFirstOrThrow();
    const userId = Number(
      (await ctx.db.selectFrom("users").select("id").where("username", "=", "axue").executeTakeFirstOrThrow()).id,
    );

    const hex = peerHex("-qB4600-");
    await upsertPeer(ctx.db, {
      torrentId: Number(torrent.id),
      userId,
      peerIdHex: hex,
      ip: "10.1.1.1",
      port: 6881,
      left: 0,
      seeder: true,
      lastSeen: Date.now(),
    });

    const row = await ctx.db
      .selectFrom("peers")
      .select(["client_name", "client_family"])
      .where("peer_id_hex", "=", hex)
      .executeTakeFirstOrThrow();
    expect(row.client_family).toBe("qbittorrent");
    expect(row.client_name).toContain("qBittorrent");

    await ctx.db.deleteFrom("peers").where("peer_id_hex", "=", hex).execute();
  });
});
