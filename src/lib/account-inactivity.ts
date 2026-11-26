import { createHash } from "node:crypto";
import { sql, SqliteAdapter } from "kysely";
import { inactivityPolicy, type InactivityPolicy, type InactivityPreviewResponse, type AccountLifecyclePreviewResponse } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { previewAccountLifecycle } from "./account-lifecycle.js";
import { HttpProblem } from "./problem.js";
import { enqueueLifecycleMail, cancelLifecycleMail } from "./lifecycle-mail.js";

const DAY = 86_400_000;
type Candidate = AccountLifecyclePreviewResponse["items"][number];

export async function getInactivityPolicy(db: Db): Promise<InactivityPolicy> {
  const row = await db.selectFrom("inactivity_policy").selectAll().where("id", "=", 1).executeTakeFirstOrThrow();
  return inactivityPolicy.parse({ enabled: Boolean(row.enabled), revision: Number(row.revision), policy: JSON.parse(row.policy_json) });
}

// Serialize configuration changes and batches. Always acquire this before user locks.
async function lockPolicy(db: Db) {
  await db.updateTable("inactivity_policy").set({ revision: sql`revision` }).where("id", "=", 1).execute();
}

export async function saveInactivityPolicy(db: Db, input: InactivityPolicy, actorId: number, ip: string | null = null) {
  const next = inactivityPolicy.parse(input);
  return db.transaction().execute(async (trx) => {
    await lockPolicy(trx);
    const current = await getInactivityPolicy(trx);
    if (current.revision !== next.revision) throw new HttpProblem(409, "inactivity_policy_changed", "策略已被修改，请刷新后重新预览并保存");
    if (current.enabled === next.enabled && JSON.stringify(current.policy) === JSON.stringify(next.policy)) return current;
    const saved = { ...next, revision: current.revision + 1 };
    await trx.updateTable("inactivity_policy").set({ enabled: Number(saved.enabled), revision: saved.revision, policy_json: JSON.stringify(saved.policy), cursor: 0 }).where("id", "=", 1).execute();
    // Every genuine policy change starts a fresh, complete notification period.
    await trx.deleteFrom("inactivity_notices").where("disabled_at", "is", null).execute();
    await trx.updateTable("lifecycle_mail").set({ status: "cancelled" }).where("kind", "=", "inactivity").where("status", "=", "pending").execute();
    await trx.insertInto("audit_logs").values({ actor_id: actorId, action: "account.inactivity_policy", target_type: "settings", target_id: "inactivity",
      detail_json: JSON.stringify(saved), ip, created_at: Date.now() }).execute();
    return saved;
  });
}

function signature(settings: InactivityPolicy, item: Candidate): string {
  return createHash("sha256").update(JSON.stringify([settings.revision, item.last_activity_at, item.parked_at, item.threshold_days, item.reason])).digest("hex");
}

/** Shared by the read-only preview and the locked executor. */
async function evaluate(db: Db, settings: InactivityPolicy, item: Candidate, now: number): Promise<InactivityPreviewResponse["items"][number]> {
  const notice = await db.selectFrom("inactivity_notices").selectAll().where("user_id", "=", item.user_id).executeTakeFirst();
  const valid = notice?.signature === signature(settings, item) && notice.disabled_at === null;
  let nextAction: InactivityPreviewResponse["items"][number]["next_action"] = "none";
  if (notice?.disabled_at != null && item.status === "suspended") nextAction = "suspended";
  else if (settings.enabled && item.action !== "none") nextAction = valid ? (now >= Number(notice.disable_at) ? "suspend" : "wait") : "notify";
  const showNotice = valid || nextAction === "suspended";
  return { ...item, next_action: nextAction, notified_at: showNotice ? Number(notice!.notified_at) : null,
    disable_at: showNotice ? Number(notice!.disable_at) : null, disabled_at: nextAction === "suspended" ? Number(notice!.disabled_at) : null };
}

export async function previewInactivity(db: Db, options: { afterId?: number; limit?: number; now?: number } = {}): Promise<InactivityPreviewResponse> {
  const settings = await getInactivityPolicy(db);
  const candidates = await previewAccountLifecycle(db, settings.policy, options);
  const items = [];
  for (const item of candidates.items) items.push(await evaluate(db, settings, item, candidates.evaluated_at));
  return { ...candidates, items, enabled: settings.enabled, revision: settings.revision };
}

/** Bounded round-robin batch. Cursor and actions commit together, including notifications. */
export async function runAccountInactivity(db: Db, options: { now?: number; limit?: number } = {}) {
  const now = options.now ?? Date.now();
  const transaction = db.transaction();
  // MySQL repeatable-read snapshots would hide activity committed while waiting for a user lock.
  const currentReads = db.getExecutor().adapter instanceof SqliteAdapter ? transaction : transaction.setIsolationLevel("read committed");
  return currentReads.execute(async (trx) => {
    await lockPolicy(trx);
    const settings = await getInactivityPolicy(trx);
    const result = { scanned: 0, notified: 0, suspended: 0, cancelled: 0 };
    if (!settings.enabled) return result;
    const { cursor } = await trx.selectFrom("inactivity_policy").select("cursor").where("id", "=", 1).executeTakeFirstOrThrow();
    const limit = Math.max(1, Math.min(100, options.limit ?? 100));
    const rows = await trx.selectFrom("users").select("id").where("id", ">", Number(cursor)).orderBy("id").limit(limit + 1).execute();
    for (const row of rows.slice(0, limit)) {
      const userId = Number(row.id);
      await trx.updateTable("users").set({ last_seen_at: sql`last_seen_at` }).where("id", "=", userId).execute();
      const candidates = await previewAccountLifecycle(trx, settings.policy, { afterId: userId - 1, limit: 1, now });
      const item = candidates.items[0];
      if (!item || item.user_id !== userId) continue;
      const decision = await evaluate(trx, settings, item, now);
      result.scanned++;
      if (decision.next_action === "none") {
        const deleted = await trx.deleteFrom("inactivity_notices").where("user_id", "=", userId).where("disabled_at", "is", null).executeTakeFirst();
        result.cancelled += Number(deleted.numDeletedRows);
        if (Number(deleted.numDeletedRows) > 0) await audit(trx, userId, "cancelled", { reason: item.reason, revision: settings.revision }, now);
        if (Number(deleted.numDeletedRows) > 0) await cancelLifecycleMail(trx, userId, "inactivity");
      } else if (decision.next_action === "notify") {
        const deadline = Math.max(now + settings.policy.notice_days * DAY, item.last_activity_at + item.threshold_days * DAY);
        await trx.deleteFrom("inactivity_notices").where("user_id", "=", userId).execute();
        await trx.insertInto("inactivity_notices").values({ user_id: userId, signature: signature(settings, item), notified_at: now, disable_at: deadline, disabled_at: null }).execute();
        await trx.insertInto("notifications").values({ user_id: userId, kind: "account", title: "账号不活跃提醒",
          body: `账号因长期未活跃，最早将于 ${new Date(deadline).toISOString()} 停用。请在此之前登录访问站点或进行有效的 Tracker 上报；恢复活跃将取消本次待停用。`, link_url: "/me", read_at: null, created_at: now }).execute();
        await audit(trx, userId, "notified", { reason: item.reason, disable_at: deadline, revision: settings.revision }, now);
        await enqueueLifecycleMail(trx, { userId, kind: "inactivity", signature: signature(settings, item), subject: "账号不活跃提醒",
          body: `账号因长期未活跃，最早将于 ${new Date(deadline).toISOString()} 停用。请登录访问站点或进行有效的 Tracker 上报以恢复活跃。如需帮助请联系站务。`, now });
        result.notified++;
      } else if (decision.next_action === "suspend") {
        await trx.updateTable("users").set({ status: "suspended", suspended_until: null }).where("id", "=", userId).execute();
        await trx.updateTable("inactivity_notices").set({ disabled_at: now }).where("user_id", "=", userId).execute();
        await trx.deleteFrom("sessions").where("user_id", "=", userId).execute();
        await trx.insertInto("notifications").values({ user_id: userId, kind: "account", title: "账号因长期不活跃已停用",
          body: "提前通知期已结束，账号已停用。历史发布与账本保留，如需恢复请联系站务或提交申诉。", link_url: "/appeals", read_at: null, created_at: now }).execute();
        await audit(trx, userId, "suspended", { reason: item.reason, notified_at: decision.notified_at, revision: settings.revision }, now);
        result.suspended++;
      }
    }
    await trx.updateTable("inactivity_policy").set({ cursor: rows.length > limit ? Number(rows[limit - 1]!.id) : 0 }).where("id", "=", 1).execute();
    return result;
  });
}

/** Staff restoration gives a fresh activity period; history remains in audit/notifications. Call inside the status transaction. */
export async function resetAccountInactivity(db: Db, userId: number, now: number) {
  await db.updateTable("users").set({ last_seen_at: now, suspended_until: null }).where("id", "=", userId).execute();
  await db.deleteFrom("inactivity_notices").where("user_id", "=", userId).execute();
  await cancelLifecycleMail(db, userId);
  await db.deleteFrom("account_erasure_notices").where("user_id", "=", userId).execute();
}

async function audit(db: Db, userId: number, action: string, details: object, now: number) {
  await db.insertInto("audit_logs").values({ actor_id: null, action: `account.inactivity_${action}`, target_type: "user", target_id: String(userId), detail_json: JSON.stringify(details), ip: null, created_at: now }).execute();
}
