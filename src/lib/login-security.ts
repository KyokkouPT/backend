import { createHmac } from "node:crypto";
import { sql } from "kysely";
import type { LoginSecuritySettings } from "@kyokkou/config";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/db.js";
import { HttpProblem } from "./problem.js";

const FAILURE_OUTCOMES = ["invalid_credentials", "twofa_failure"];
export function normalizeLoginIp(ip: string): string {
  const value = ip.trim().toLowerCase().replace(/^::ffff:/, "");
  return value.includes(":") ? new URL(`http://[${value}]/`).hostname.slice(1, -1) : value;
}
export function loginIdentifierHash(secret: string, identifier: string, userId: number | null): string {
  const key = userId === null ? `unknown:${identifier.trim().toLowerCase()}` : `user:${String(userId)}`;
  return createHmac("sha256", secret).update(`login-identifier:${key}`).digest("hex");
}
type Attempt = { userId: number | null; identifierHash: string; ip: string; userAgent: string; hasTwofaCode: boolean };
type LoginResult<T> = { ok: true; value: T } | { ok: false; error: HttpProblem };

/** KDF runs before this short transaction. Locks serialize only budget checks,
 * outcome recording and session creation, across all server instances. */
export async function guardedLogin<T>(db: Db, config: AppConfig, settings: LoginSecuritySettings,
  attempt: Attempt, run: (transaction: Db) => Promise<T>): Promise<LoginResult<T>> {
  if (!settings.enabled) {
    try { return { ok: true, value: await run(db) }; }
    catch (error) { if (error instanceof HttpProblem) return { ok: false, error }; throw error; }
  }
  const ip = normalizeLoginIp(attempt.ip);
  return db.transaction().execute(async (trx): Promise<LoginResult<T>> => {
    const now = Date.now();
    const ipKey = createHmac("sha256", config.sessionSecret).update(`login-ip:${ip}`).digest("hex");
    for (const key of [ipKey, attempt.identifierHash].sort()) {
      const insert = trx.insertInto("login_attempt_locks").values({ key, revision: 0, touched_at: now });
      if (config.databaseDriver === "mysql" || config.databaseDriver === "mariadb") {
        await insert.onDuplicateKeyUpdate({ revision: sql`revision + 1`, touched_at: now }).execute();
      } else {
        await insert.onConflict((conflict) => conflict.column("key").doUpdateSet({ revision: sql`login_attempt_locks.revision + 1`, touched_at: now })).execute();
      }
    }
    const cutoff = now - settings.window_minutes * 60_000;
    const base = () => trx.selectFrom("login_events").select((eb) => eb.fn.countAll().as("count"))
      .where("created_at", ">=", cutoff).where("outcome", "in", FAILURE_OUTCOMES);
    const byIp = await base().where("ip", "=", ip).executeTakeFirstOrThrow();
    const byAccount = await base().where("identifier_hash", "=", attempt.identifierHash).executeTakeFirstOrThrow();
    const record = async (outcome: string) => {
      await trx.insertInto("login_events").values({ user_id: attempt.userId, identifier_hash: attempt.identifierHash,
        ip, user_agent: attempt.userAgent.slice(0, 500), outcome: outcome.slice(0, 40), created_at: now }).execute();
    };
    if (Number(byIp.count) >= settings.max_failures_per_ip || Number(byAccount.count) >= settings.max_failures_per_account) {
      await record("blocked");
      return { ok: false, error: new HttpProblem(429, "login_rate_limited", "登录失败次数过多，请稍后重试") };
    }
    let value: T;
    try { value = await run(trx); }
    catch (error) {
      if (!(error instanceof HttpProblem)) throw error;
      await record(error.code === "twofa_required" && attempt.hasTwofaCode ? "twofa_failure" : error.code);
      return { ok: false, error };
    }
    await record("success");
    return { ok: true, value };
  });
}

export async function pruneLoginEvents(db: Db, retentionDays: number, now = Date.now()): Promise<void> {
  const cutoff = now - retentionDays * 86_400_000;
  await db.deleteFrom("login_events").where("created_at", "<", cutoff).execute();
  await db.deleteFrom("login_attempt_locks").where("touched_at", "<", cutoff).execute();
}
