import { sql } from "kysely";
import type { Db } from "../db/db.js";
import { HttpProblem } from "./problem.js";

/** Every warning mutation locks users first, then its warning rows. */
async function lockWarningAccount(db: Db, userId: number) {
  const updated = await db.updateTable("users").set({ warnings: sql`warnings` }).where("id", "=", userId).executeTakeFirst();
  // MySQL may report zero changed rows for a no-op; check existence explicitly.
  const user = await db.selectFrom("users").select(["id", "status"]).where("id", "=", userId).executeTakeFirst();
  if (!user) throw new HttpProblem(404, "user_not_found", "用户不存在");
  return { user, updated };
}

export async function issueUserWarning(db: Db, input: { userId: number; actorId: number; reason: string; durationDays: number; ip?: string | null; now?: number }) {
  const now = input.now ?? Date.now();
  if (!Number.isInteger(input.durationDays) || input.durationDays < 0 || input.durationDays > 3650 || input.reason.trim().length < 2 || input.reason.length > 1000) {
    throw new HttpProblem(400, "invalid_warning", "警告原因或有效天数无效");
  }
  if (input.userId === input.actorId) throw new HttpProblem(400, "self_action", "不能对自己执行该操作");
  return db.transaction().execute(async (trx) => {
    const { user } = await lockWarningAccount(trx, input.userId);
    const expiresAt = input.durationDays === 0 ? null : now + input.durationDays * 86_400_000;
    await trx.updateTable("users").set({ warnings: sql`warnings + 1` }).where("id", "=", input.userId).execute();
    await trx.insertInto("user_warnings").values({ user_id: input.userId, actor_id: input.actorId, reason: input.reason.trim(),
      expires_at: expiresAt, expired_at: null, revoked_at: null, created_at: now }).execute();
    await trx.insertInto("audit_logs").values({ actor_id: input.actorId, action: "user.warn", target_type: "user", target_id: String(input.userId),
      detail_json: JSON.stringify({ reason: input.reason.trim(), expires_at: expiresAt }), ip: input.ip ?? null, created_at: now }).execute();
    await trx.insertInto("notifications").values({ user_id: input.userId, kind: "account", title: "收到站务警告",
      body: `${input.reason.trim()}\n${expiresAt === null ? "此警告为永久警告。" : `此警告有效期 ${String(input.durationDays)} 天，到期自动解除。`}`,
      link_url: "/appeals", read_at: null, created_at: now }).execute();
    return { status: user.status, expires_at: expiresAt };
  });
}

/** Called inside the staff edit transaction after the account row is updated. */
export async function cancelWarningExpiries(db: Db, userId: number, now = Date.now()): Promise<void> {
  await db.updateTable("user_warnings").set({ revoked_at: now }).where("user_id", "=", userId)
    .where("expired_at", "is", null).where("revoked_at", "is", null).execute();
}

export async function expireUserWarnings(db: Db, options: { userId?: number; now?: number; limit?: number } = {}): Promise<number> {
  const now = options.now ?? Date.now();
  let query = db.selectFrom("user_warnings").select(["id", "user_id"]).where("expires_at", "<=", now)
    .where("expired_at", "is", null).where("revoked_at", "is", null);
  if (options.userId !== undefined) query = query.where("user_id", "=", options.userId);
  const due = await query.orderBy("user_id").orderBy("id").limit(Math.max(1, Math.min(1000, options.limit ?? 200))).execute();
  let changed = 0;
  for (const row of due) {
    changed += await db.transaction().execute(async (trx) => {
      const user = await trx.selectFrom("users").select("id").where("id", "=", row.user_id).executeTakeFirst();
      if (!user) return 0;
      await lockWarningAccount(trx, Number(row.user_id));
      const claim = await trx.updateTable("user_warnings").set({ expired_at: now }).where("id", "=", row.id)
        .where("expires_at", "<=", now).where("expired_at", "is", null).where("revoked_at", "is", null).executeTakeFirst();
      if (Number(claim.numUpdatedRows) === 0) return 0;
      await trx.updateTable("users").set({ warnings: sql`case when warnings > 0 then warnings - 1 else 0 end` }).where("id", "=", row.user_id).execute();
      await trx.insertInto("audit_logs").values({ actor_id: null, action: "user.warning_expired", target_type: "user", target_id: String(row.user_id),
        detail_json: JSON.stringify({ warning_id: Number(row.id) }), ip: null, created_at: now }).execute();
      await trx.insertInto("notifications").values({ user_id: Number(row.user_id), kind: "account", title: "一条警告已到期解除",
        body: "一条限期警告已到期解除；其他警告和已有义务不受影响。", link_url: "/me", read_at: null, created_at: now }).execute();
      return 1;
    });
  }
  return changed;
}
