import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { isIP } from "node:net";
import { encodeBencode, encodeBytes } from "../lib/bencode.js";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/db.js";
import { loadSettings } from "../lib/settings.js";
import { recordAnnounce } from "../tracker/persist.js";
import { bufferToAscii, parseRawQuery } from "../tracker/raw-query.js";
import { compactIPv4, compactIPv6, normalizeIp } from "../tracker/registry.js";
import { countPeers, listPeers, removePeer, syncTorrentCounts, upsertPeer } from "../tracker/peer-store.js";
import { loadPromoPolicy } from "../lib/promo-policy.js";
import { effectivePromoFor } from "../lib/promo.js";
import { loadTrackerPolicy } from "../tracker/policy.js";
import { identifyClient } from "../tracker/client-id.js";
import { evaluateClient } from "../lib/client-rules.js";

function failure(reason: string): Buffer {
  return encodeBencode({ "failure reason": reason });
}

function asInt(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

export function trackerRoutes(deps: { db: Db; config: AppConfig }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    /** GET /announce、/announce/:passkey */
    const announce = async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header("cache-control", "no-store");
      reply.type("text/plain");

      const query = parseRawQuery(request.raw.url);
      const params = request.params as { passkey?: string };
      const passkey = params.passkey ?? bufferToAscii(query.get("passkey")?.[0]);
      const infoHashBuffer = query.get("info_hash")?.[0];
      const peerIdBuffer = query.get("peer_id")?.[0];

      if (!infoHashBuffer || infoHashBuffer.length !== 20) {
        return reply.send(failure("invalid info_hash"));
      }
      if (!peerIdBuffer || peerIdBuffer.length !== 20) {
        return reply.send(failure("invalid peer_id"));
      }
      if (!passkey) return reply.send(failure("missing passkey"));

      const user = await db
        .selectFrom("users")
        .selectAll()
        .where("passkey", "=", passkey)
        .executeTakeFirst();
      if (!user || user.status !== "active") return reply.send(failure("invalid passkey"));

      const peerIdHexEarly = peerIdBuffer.toString("hex");
      const identity = identifyClient(peerIdHexEarly);

      // 促销/运营策略每次 announce 读一次：改动需要立即生效，不做进程内缓存。
      const [{ policy: promoPolicy }, { policy: trackerPolicy }] = await Promise.all([
        loadPromoPolicy(db),
        loadTrackerPolicy(db),
      ]);

      // 客户端准入放在最前面：被拒绝的客户端不该产生任何副作用（建 peer、记日志、算流量）。
      if (trackerPolicy.client_mode !== "off") {
        const verdict = await evaluateClient(db, {
          family: identity.family,
          name: identity.name,
          mode: trackerPolicy.client_mode,
        });
        if (!verdict.allowed) {
          return reply.send(failure(verdict.reason ?? "client not allowed"));
        }
      }

      const infoHashHex = infoHashBuffer.toString("hex");
      const torrent = await db
        .selectFrom("torrents")
        .selectAll()
        .where("info_hash", "=", infoHashHex)
        .where("status", "=", "approved")
        .where("deleted_at", "is", null)
        .executeTakeFirst();
      if (!torrent) return reply.send(failure("torrent not found or not approved"));

      const port = asInt(bufferToAscii(query.get("port")?.[0]));
      if (port <= 0 || port > 65535) return reply.send(failure("invalid port"));

      const uploaded = asInt(bufferToAscii(query.get("uploaded")?.[0]));
      const downloaded = asInt(bufferToAscii(query.get("downloaded")?.[0]));
      const left = asInt(bufferToAscii(query.get("left")?.[0]));
      const eventText = bufferToAscii(query.get("event")?.[0]).toLowerCase();
      const event = ["started", "stopped", "completed"].includes(eventText) ? eventText : "";

      const requestedIp = bufferToAscii(query.get("ip")?.[0]);
      const ip = requestedIp && isIP(requestedIp) !== 0 ? requestedIp : normalizeIp(request.ip);
      const peerIdHex = peerIdHexEarly;
      const now = Date.now();

      if (event === "stopped") {
        await removePeer(db, Number(torrent.id), Number(user.id), peerIdHex);
      } else {
        await upsertPeer(db, {
          torrentId: Number(torrent.id),
          peerIdHex,
          ip,
          port,
          userId: Number(user.id),
          lastSeen: now,
          left,
          seeder: left === 0,
        });
      }

      // announce 日志：默认关闭；开启时按保留期采样写入。
      if (trackerPolicy.announce_log_enabled) {
        await db
          .insertInto("announce_logs")
          .values({
            user_id: Number(user.id),
            torrent_id: Number(torrent.id),
            event,
            ip,
            uploaded,
            downloaded,
            left_bytes: left,
            client_name: identity.name,
            created_at: now,
          })
          .execute();
      }

      await recordAnnounce(db, {
        user,
        torrent,
        peerIdHex,
        uploaded,
        downloaded,
        left,
        event,
        // 结算用生效促销，与浏览页展示共用同一个解析函数。
        promo: effectivePromoFor(promoPolicy, torrent.promo, Number(torrent.size)),
      });

      const settings = await loadSettings(db);
      await syncTorrentCounts(db, Number(torrent.id));
      const counts = await countPeers(db, Number(torrent.id));

      const fresh = await db
        .selectFrom("torrents")
        .select(["completed"])
        .where("id", "=", torrent.id)
        .executeTakeFirst();

      const numwant = Math.min(
        asInt(bufferToAscii(query.get("numwant")?.[0])) || 50,
        settings.tracker.max_peers,
      );
      const selected = await listPeers(db, Number(torrent.id), {
        limit: numwant,
        excludeUserId: Number(user.id),
        excludePeerIdHex: peerIdHex,
      });
      const peers4 = compactIPv4(selected);
      const peers6 = settings.tracker.allow_ipv6 ? compactIPv6(selected) : Buffer.alloc(0);

      const body = encodeBencode({
        complete: counts.seeders,
        incomplete: counts.leechers,
        downloaded: Number(fresh?.completed ?? torrent.completed),
        interval: settings.tracker.announce_interval,
        "min interval": settings.tracker.min_interval,
        peers: peers4,
        ...(settings.tracker.allow_ipv6 ? { peers6 } : {}),
      });

      return reply.send(body);
    };

    /** GET /scrape、/scrape/:passkey */
    const scrape = async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header("cache-control", "no-store");
      reply.type("text/plain");

      const query = parseRawQuery(request.raw.url);
      const params = request.params as { passkey?: string };
      const passkey = params.passkey ?? bufferToAscii(query.get("passkey")?.[0]);
      if (!passkey) return reply.send(failure("missing passkey"));

      const user = await db
        .selectFrom("users")
        .select(["id", "status"])
        .where("passkey", "=", passkey)
        .executeTakeFirst();
      if (!user || user.status !== "active") return reply.send(failure("invalid passkey"));

      const requestedHashes = query.get("info_hash") ?? [];
      const hashes =
        requestedHashes.length > 0
          ? requestedHashes
          : (
              await db
                .selectFrom("torrents")
                .select("info_hash")
                .where("status", "=", "approved")
                .where("deleted_at", "is", null)
                .limit(50)
                .execute()
            ).map((row) => Buffer.from(row.info_hash, "hex"));

      const parts: Buffer[] = [Buffer.from("d5:filesd", "ascii")];

      for (const hash of hashes) {
        if (hash.length !== 20) continue;
        const hex = hash.toString("hex");
        const torrent = await db
          .selectFrom("torrents")
          .select(["id", "completed", "status", "deleted_at"])
          .where("info_hash", "=", hex)
          .executeTakeFirst();
        if (!torrent || torrent.status !== "approved" || torrent.deleted_at !== null) continue;

        const counts = await countPeers(db, Number(torrent.id));
        parts.push(
          encodeBytes(hash),
          encodeBencode({
            complete: counts.seeders,
            incomplete: counts.leechers,
            downloaded: Number(torrent.completed),
          }),
        );
      }

      parts.push(Buffer.from("ee", "ascii"));
      return reply.send(Buffer.concat(parts));
    };

    app.get("/announce", announce);
    app.get("/announce/:passkey", announce);
    app.get("/scrape", scrape);
    app.get("/scrape/:passkey", scrape);
  };
}
