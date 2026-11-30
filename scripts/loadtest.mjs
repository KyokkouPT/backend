#!/usr/bin/env node
/**
 * 压测脚本（零依赖）。
 *
 * 为什么不用 k6/ab：这两样在目标服务器上不一定有；而压测要测的恰好是
 * 「Node 单进程 + 数据库」这个组合的表现，用 Node 自己打自己已经够说明问题，
 * 且能在任意机器上直接跑。
 *
 * 用法：
 *   node scripts/loadtest.mjs --mode=announce --duration=15 --concurrency=20
 *   node scripts/loadtest.mjs --mode=browse   --duration=15 --concurrency=20
 *   node scripts/loadtest.mjs --mode=mixed    --duration=30 --concurrency=30
 *
 * 参数：
 *   --base      后端地址，默认 http://127.0.0.1:31001
 *   --mode      announce | browse | bootstrap | mixed，默认 mixed
 *   --duration  秒，默认 10
 *   --concurrency 并发 worker 数，默认 10
 *   --passkey   announce 用；不给就从 SQLite 里读
 *   --info-hash announce 用；不给就从 SQLite 里读
 *   --db        SQLite 文件路径，默认 ./data/kyokkou.db
 *
 * 注意：announce 会被全局限流挡住，压测前用 RATE_LIMIT_MAX=0 启动后端，
 * 否则测到的是限流器的性能，不是业务性能。
 */

import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);

function arg(name, fallback) {
  const prefix = `--${name}=`;
  const found = process.argv.find((item) => item.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

const BASE = arg("base", "http://127.0.0.1:31001").replace(/\/+$/, "");
const MODE = arg("mode", "mixed");
const DURATION = Number(arg("duration", "10"));
const CONCURRENCY = Math.max(1, Number(arg("concurrency", "10")));
const DB_PATH = resolve(arg("db", "./data/kyokkou.db"));

/** 从 SQLite 直接读一个可用的 passkey 与 info_hash（只读，不写库）。 */
function readCredentials() {
  let passkey = arg("passkey", "");
  let infoHash = arg("info-hash", "");
  if (passkey && infoHash) return { passkey, infoHash };

  let Database;
  try {
    Database = require("better-sqlite3");
  } catch {
    throw new Error("需要 better-sqlite3 才能自动读凭据；或显式传 --passkey 与 --info-hash");
  }

  const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  try {
    passkey =
      passkey ||
      db.prepare("select passkey from users where status = 'active' order by id limit 1").get()
        ?.passkey ||
      "";
    infoHash =
      infoHash ||
      db
        .prepare(
          "select info_hash from torrents where status = 'approved' and deleted_at is null order by id limit 1",
        )
        .get()?.info_hash ||
      "";
  } finally {
    db.close();
  }

  if (!passkey || !infoHash) throw new Error("库里没有可用的 active 用户或已通过种子");
  return { passkey, infoHash };
}

function percentEncode(bytes) {
  return [...bytes].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
}

/** announce 的 info_hash 必须是原始字节编码；每次用不同 peer_id 模拟不同客户端。 */
function announceUrl(credentials, workerIndex, sequence) {
  const infoHashBytes = Uint8Array.from(
    credentials.infoHash.match(/.{2}/g).map((hex) => parseInt(hex, 16)),
  );
  // -qB4650- 前缀让客户端识别命中 qbittorrent，走真实分支。
  const peerTail = `${String(workerIndex).padStart(4, "0")}${String(sequence % 10000).padStart(4, "0")}`;
  const peerId = new TextEncoder().encode(`-qB4650-${peerTail}00000000`.slice(0, 20));
  return (
    `${BASE}/announce/${credentials.passkey}` +
    `?info_hash=${percentEncode(infoHashBytes)}` +
    `&peer_id=${percentEncode(peerId)}` +
    `&port=6881&uploaded=0&downloaded=0&left=0&compact=1&event=started`
  );
}

const ENDPOINTS = {
  browse: () => `${BASE}/api/v1/torrents?limit=20`,
  bootstrap: () => `${BASE}/api/v1/bootstrap`,
  home: () => `${BASE}/api/v1/home`,
};

function percentile(sorted, ratio) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * ratio));
  return sorted[index];
}

async function main() {
  const needsCredentials = MODE === "announce" || MODE === "mixed";
  const credentials = needsCredentials ? readCredentials() : null;

  const samples = [];
  const statusCounts = new Map();
  let errors = 0;
  let requests = 0;
  const deadline = Date.now() + DURATION * 1000;

  // 预热：让 JIT、连接池、SQLite 页缓存都进入稳态，避免把冷启动算进 p95。
  for (let index = 0; index < 20; index += 1) {
    try {
      await fetch(ENDPOINTS.browse());
    } catch {
      // 预热失败不计入结果；下面正式循环会暴露真实错误。
    }
  }

  async function worker(workerIndex) {
    let sequence = 0;
    while (Date.now() < deadline) {
      let url;
      if (MODE === "announce") url = announceUrl(credentials, workerIndex, sequence);
      else if (MODE === "mixed") {
        // 混合比例贴近真实流量：Tracker 最热，浏览与首屏次之。
        const roll = sequence % 10;
        url =
          roll < 6
            ? announceUrl(credentials, workerIndex, sequence)
            : roll < 9
              ? ENDPOINTS.browse()
              : ENDPOINTS.bootstrap();
      } else url = (ENDPOINTS[MODE] ?? ENDPOINTS.browse)();

      const started = process.hrtime.bigint();
      try {
        const response = await fetch(url);
        // 必须读完 body，否则测到的是"响应头到达"而不是完整请求。
        await response.arrayBuffer();
        const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
        samples.push(elapsed);
        requests += 1;
        statusCounts.set(response.status, (statusCounts.get(response.status) ?? 0) + 1);
        if (response.status >= 500) errors += 1;
      } catch {
        errors += 1;
        requests += 1;
        statusCounts.set("network", (statusCounts.get("network") ?? 0) + 1);
      }
      sequence += 1;
    }
  }

  const startedAt = Date.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, (_, index) => worker(index)));
  const elapsedSeconds = (Date.now() - startedAt) / 1000;

  const sorted = samples.slice().sort((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);

  console.log("");
  console.log(`模式 ${MODE} · 并发 ${String(CONCURRENCY)} · 时长 ${elapsedSeconds.toFixed(1)}s`);
  console.log(`请求数 ${String(requests)} · RPS ${(requests / elapsedSeconds).toFixed(1)}`);
  console.log(`错误 ${String(errors)}（${((errors / Math.max(1, requests)) * 100).toFixed(2)}%）`);
  console.log(
    `延迟 ms：p50 ${percentile(sorted, 0.5).toFixed(1)} · p95 ${percentile(sorted, 0.95).toFixed(1)}` +
      ` · p99 ${percentile(sorted, 0.99).toFixed(1)} · max ${(sorted.at(-1) ?? 0).toFixed(1)}` +
      ` · avg ${(total / Math.max(1, sorted.length)).toFixed(1)}`,
  );
  console.log(`状态码：${[...statusCounts.entries()].map(([code, count]) => `${code}×${count}`).join(" ")}`);

  // 非 2xx/3xx 一律视为失败退出，方便进 CI。
  const bad = [...statusCounts.entries()].filter(([code]) => typeof code === "number" && code >= 400);
  if (bad.length > 0) {
    console.log(`存在非预期状态码：${bad.map(([code, count]) => `${code}×${count}`).join(" ")}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
