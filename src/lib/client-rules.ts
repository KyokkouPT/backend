import type { Db } from "../db/db.js";

/**
 * 客户端黑白名单判定。
 *
 * 规则匹配的是 `identifyClient` 得出的**家族键**与**展示名**（任一命中即算命中），
 * 不是 NexusPHP 那种 peer_id/agent 双正则 + 版本号阈值 —— 那套要运营写正则、
 * 数匹配组、填版本起点，实际很少有人配得对。
 *
 * 语义：
 * - `off`：不检查（默认，升级不改变现有行为）；
 * - `blacklist`：命中 deny 就拒；没有命中就放行；
 * - `whitelist`：命中 allow 才放行；没有命中就拒。
 *
 * 规则按 `priority` 升序，**第一条命中的生效**：想把某个客户端从黑名单里放出来，
 * 加一条更高优先级的 allow 即可，不需要改别的规则。
 */

export type ClientMode = "off" | "blacklist" | "whitelist";

export type ClientRule = {
  id: number;
  name: string;
  pattern: string;
  action: "allow" | "deny";
  priority: number;
  enabled: boolean;
  comment: string | null;
};

export type ClientVerdict = {
  allowed: boolean;
  /** 命中的规则；没命中为 null。 */
  rule: ClientRule | null;
  /** 拒绝原因，直接回给客户端。 */
  reason: string | null;
};

const CACHE_TTL_MS = 5_000;

type CacheEntry = { at: number; rules: ClientRule[]; compiled: { rule: ClientRule; re: RegExp }[] };

/**
 * 进程内短缓存。
 *
 * announce 是热路径（每秒可能几十次），不能每次都查库。
 * 5 秒的窗口足够让站务改完规则后"立刻"生效，又不会把数据库打爆。
 */
let cache: CacheEntry | null = null;

export function clearClientRuleCache(): void {
  cache = null;
}

async function loadCompiled(db: Db): Promise<CacheEntry> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache;

  const rows = await db
    .selectFrom("client_rules")
    .selectAll()
    .where("enabled", "=", 1)
    .orderBy("priority", "asc")
    .orderBy("id", "asc")
    .execute();

  const rules: ClientRule[] = [];
  const compiled: { rule: ClientRule; re: RegExp }[] = [];

  for (const row of rows) {
    const rule: ClientRule = {
      id: Number(row.id),
      name: row.name,
      pattern: row.pattern,
      action: row.action === "allow" ? "allow" : "deny",
      priority: Number(row.priority),
      enabled: Number(row.enabled) === 1,
      comment: row.comment ?? null,
    };
    rules.push(rule);
    try {
      // 正则写错了不能把整个 tracker 拖死：跳过这一条，其它规则照常生效。
      compiled.push({ rule, re: new RegExp(row.pattern, "i") });
    } catch {
      // 忽略无效正则（保存时已校验，这里只是防御）。
    }
  }

  cache = { at: now, rules, compiled };
  return cache;
}

/**
 * 判定一个客户端是否放行。
 *
 * 传入 `identifyClient` 的结果：家族键（如 `qbittorrent`）与展示名（如 `qBittorrent 4.6.2`）。
 */
export async function evaluateClient(
  db: Db,
  input: { family: string; name: string; mode: ClientMode },
): Promise<ClientVerdict> {
  if (input.mode === "off") return { allowed: true, rule: null, reason: null };

  const { compiled } = await loadCompiled(db);

  const hit = compiled.find(
    (entry) => entry.re.test(input.family) || entry.re.test(input.name),
  )?.rule ?? null;

  if (input.mode === "whitelist") {
    if (hit && hit.action === "allow") return { allowed: true, rule: hit, reason: null };
    return {
      allowed: false,
      rule: hit,
      reason: hit
        ? `client not allowed: ${input.name}`
        : `client not allowed: ${input.name} (not in whitelist)`,
    };
  }

  // blacklist
  if (hit && hit.action === "deny") {
    return { allowed: false, rule: hit, reason: `client not allowed: ${input.name}` };
  }
  return { allowed: true, rule: hit, reason: null };
}

/** 校验正则是否能编译；站务保存前必须过这一关。 */
export function isValidPattern(pattern: string): boolean {
  if (pattern.trim().length === 0 || pattern.length > 200) return false;
  try {
    new RegExp(pattern, "i");
    return true;
  } catch {
    return false;
  }
}
