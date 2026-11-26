import { createHash, randomBytes } from "node:crypto";
import { sql, SqliteAdapter } from "kysely";
import { accountErasureSettings, type AccountErasureSettings, type AccountErasurePreviewResponse } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { computePermissions, loadAllClasses, loadOverrides } from "./classes.js";
import { cancelLifecycleMail, enqueueLifecycleMail } from "./lifecycle-mail.js";
import { HttpProblem } from "./problem.js";

const DAY = 86_400_000;
type ErasureItem = AccountErasurePreviewResponse["items"][number];
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export async function getAccountErasureSettings(db: Db): Promise<AccountErasureSettings> {
  const row = await db.selectFrom("account_erasure_policy").selectAll().where("id", "=", 1).executeTakeFirstOrThrow();
  return accountErasureSettings.parse({ enabled: Boolean(row.enabled), revision: Number(row.revision), policy: JSON.parse(row.policy_json) });
}

async function lockPolicy(db: Db) {
  await db.updateTable("account_erasure_policy").set({ revision: sql`revision` }).where("id", "=", 1).execute();
}

export async function saveAccountErasureSettings(db: Db, input: AccountErasureSettings & { preview_token?: string }, actorId: number, ip: string | null = null) {
  const settings = accountErasureSettings.parse({ enabled: input.enabled, revision: input.revision, policy: input.policy });
  return db.transaction().execute(async (trx) => {
    await lockPolicy(trx);
    const current = await getAccountErasureSettings(trx);
    if (current.revision !== settings.revision) throw new HttpProblem(409, "erasure_policy_changed", "匿名化策略已修改，请刷新并重新预览");
    if (current.enabled === settings.enabled && JSON.stringify(current.policy) === JSON.stringify(settings.policy)) return current;
    if (settings.enabled) {
      const receipt = await trx.deleteFrom("account_erasure_previews").where("token_hash", "=", digest(input.preview_token ?? ""))
        .where("actor_id", "=", actorId).where("revision", "=", current.revision)
        .where("policy_hash", "=", digest(JSON.stringify(settings.policy))).where("expires_at", ">", Date.now()).executeTakeFirst();
      if (Number(receipt.numDeletedRows) !== 1) throw new HttpProblem(409, "erasure_preview_required", "请先预览当前匿名化策略，再保存启用，预览有效期30分钟");
    }
    const saved = { ...settings, revision: current.revision + 1 };
    await trx.updateTable("account_erasure_policy").set({ enabled: Number(saved.enabled), revision: saved.revision,
      policy_json: JSON.stringify(saved.policy), cursor: 0 }).where("id", "=", 1).execute();
    await trx.deleteFrom("account_erasure_notices").execute();
    await trx.updateTable("lifecycle_mail").set({ status: "cancelled" }).where("kind", "=", "erasure").where("status", "=", "pending").execute();
    await trx.insertInto("audit_logs").values({ actor_id: actorId, action: "account.erasure_policy", target_type: "settings", target_id: "account_erasure",
      detail_json: JSON.stringify(saved), ip, created_at: Date.now() }).execute();
    return saved;
  });
}

async function blockersFor(db: Db, userId: number, username: string): Promise<string[]> {
  const uploadedTorrents = await db.selectFrom("torrents").select("id").where("uploader_id", "=", userId).execute();
  const targetIds = [...uploadedTorrents.map((row) => String(row.id)), username, String(userId)];
  const counts = await Promise.all([
    db.selectFrom("requests").select("id").where("user_id", "=", userId).where("status", "not in", ["fulfilled", "cancelled"]).executeTakeFirst(),
    db.selectFrom("redemptions").select("id").where("user_id", "=", userId).where("status", "not in", ["completed", "failed", "cancelled"]).executeTakeFirst(),
    db.selectFrom("appeals").select("id").where("user_id", "=", userId).where("status", "=", "open").executeTakeFirst(),
    db.selectFrom("reports").select("id").where("status", "=", "open").where((eb) => eb.or([
      eb("reporter_id", "=", userId), eb.and([eb("target_type", "=", "user"), eb("target_id", "in", [String(userId), username])]),
    ])).executeTakeFirst(),
    db.selectFrom("anomalies").select("id").where("user_id", "=", userId).where("status", "=", "open").executeTakeFirst(),
    db.selectFrom("assessment_assignments").select("id").where("user_id", "=", userId).where("status", "in", ["assigned", "claimed", "in_progress"]).executeTakeFirst(),
    db.selectFrom("reports").select("id").where("status", "=", "open").where("target_id", "in", targetIds).executeTakeFirst(),
  ]);
  const reasons = ["unsettled_request", "unsettled_redemption", "open_appeal", "open_report", "open_anomaly", "active_assessment"];
  return reasons.filter((_reason, index) => Boolean(counts[index]));
}

function noticeSignature(settings: AccountErasureSettings, item: ErasureItem, activityAt: number) {
  return digest(JSON.stringify([settings.revision, item.disabled_at, activityAt, settings.policy]));
}

async function evaluateAccount(db: Db, settings: AccountErasureSettings, userId: number, now: number) {
  const user = await db.selectFrom("users").selectAll().where("id", "=", userId).executeTakeFirstOrThrow();
  const [disabled, erased, notice] = await Promise.all([
    db.selectFrom("inactivity_notices").select("disabled_at").where("user_id", "=", userId).executeTakeFirst(),
    db.selectFrom("anonymized_accounts").select("anonymized_at").where("user_id", "=", userId).executeTakeFirst(),
    db.selectFrom("account_erasure_notices").selectAll().where("user_id", "=", userId).executeTakeFirst(),
  ]);
  const activityAt = Math.max(Number(user.last_seen_at ?? 0), Number(user.created_at), Number(disabled?.disabled_at ?? 0));
  const item: ErasureItem = { user_id: userId, username: user.username, status: user.status,
    disabled_at: disabled?.disabled_at == null ? null : Number(disabled.disabled_at), retention_until: null,
    notified_at: null, erase_at: null, anonymized_at: erased ? Number(erased.anonymized_at) : null,
    action: "none", reason: "not_inactivity_suspended", blockers: [] };
  if (erased) { item.action = "anonymized"; item.reason = "anonymized"; return { item, signature: "" }; }
  const classes = await loadAllClasses(db);
  const classRow = classes.find((row) => user.class_id === null ? row.slug === "user" : Number(row.id) === Number(user.class_id));
  const permissions = computePermissions(classRow ?? null, await loadOverrides(db, userId, now), now);
  if (user.role === "admin" || user.role === "moderator" || permissions.some((permission) => permission.startsWith("staff."))) item.reason = "staff_exempt";
  else if (!classRow) item.reason = "class_unknown";
  else if (Number(classRow.rank) >= settings.policy.exempt_rank) item.reason = "rank_exempt";
  else if (user.status === "suspended" && item.disabled_at !== null) {
    item.retention_until = activityAt + settings.policy.retention_days * DAY;
    item.blockers = await blockersFor(db, userId, user.username);
    if (item.blockers.length) { item.action = "blocked"; item.reason = "blocked"; }
    else if (now < item.retention_until - settings.policy.notice_days * DAY) item.reason = "retention";
    else {
      item.reason = "eligible";
      item.action = "notify";
      if (notice && notice.signature === noticeSignature(settings, item, activityAt)) {
        item.notified_at = Number(notice.notified_at);
        item.erase_at = Number(notice.erase_at);
        item.action = now >= item.erase_at ? "anonymize" : "wait";
      }
    }
  }
  return { item, signature: noticeSignature(settings, item, activityAt) };
}

export async function previewAccountErasure(db: Db, options: { policy?: AccountErasureSettings["policy"]; afterId?: number; limit?: number; now?: number; actorId?: number } = {}): Promise<AccountErasurePreviewResponse> {
  const now = options.now ?? Date.now();
  const saved = await getAccountErasureSettings(db);
  const settings = { ...saved, policy: options.policy ?? saved.policy };
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const rows = await db.selectFrom("users").select("id").where("id", ">", options.afterId ?? 0).orderBy("id").limit(limit + 1).execute();
  const items: ErasureItem[] = [];
  for (const row of rows.slice(0, limit)) items.push((await evaluateAccount(db, settings, Number(row.id), now)).item);
  const response: AccountErasurePreviewResponse = { evaluated_at: now, revision: saved.revision, enabled: saved.enabled,
    next_cursor: rows.length > limit ? items.at(-1)!.user_id : null, items };
  if (options.actorId !== undefined) {
    const token = randomBytes(32).toString("base64url");
    await db.deleteFrom("account_erasure_previews").where("expires_at", "<=", now).execute();
    await db.insertInto("account_erasure_previews").values({ token_hash: digest(token), actor_id: options.actorId, revision: saved.revision,
      policy_hash: digest(JSON.stringify(settings.policy)), expires_at: now + 30 * 60_000 }).execute();
    response.preview_token = token;
  }
  return response;
}

/** Scheduled, bounded and serialized with policy saves. Rechecks every account while holding its row lock. */
export async function runAccountErasure(db: Db, options: { now?: number; limit?: number } = {}) {
  const now = options.now ?? Date.now();
  const transaction = db.transaction();
  const currentReads = db.getExecutor().adapter instanceof SqliteAdapter ? transaction : transaction.setIsolationLevel("read committed");
  return currentReads.execute(async (trx) => {
    await lockPolicy(trx);
    const settings = await getAccountErasureSettings(trx);
    const result = { scanned: 0, notified: 0, anonymized: 0, blocked: 0 };
    if (!settings.enabled) return result;
    const { cursor } = await trx.selectFrom("account_erasure_policy").select("cursor").where("id", "=", 1).executeTakeFirstOrThrow();
    const limit = Math.max(1, Math.min(100, options.limit ?? 100));
    const rows = await trx.selectFrom("users").select("id").where("id", ">", Number(cursor)).orderBy("id").limit(limit + 1).execute();
    for (const row of rows.slice(0, limit)) {
      const userId = Number(row.id);
      await trx.updateTable("users").set({ last_seen_at: sql`last_seen_at` }).where("id", "=", userId).execute();
      const { item, signature } = await evaluateAccount(trx, settings, userId, now);
      result.scanned++;
      if (item.action === "notify") {
        const eraseAt = Math.max(item.retention_until!, now + settings.policy.notice_days * DAY);
        await trx.deleteFrom("account_erasure_notices").where("user_id", "=", userId).execute();
        await trx.insertInto("account_erasure_notices").values({ user_id: userId, signature, notified_at: now, erase_at: eraseAt }).execute();
        const body = `账号因长期不活跃处于停用状态，最早于 ${new Date(eraseAt).toISOString()} 匿名化。届时将清除个人资料与认证凭证，保留历史发布、账本和 H&R 关联。如需保留账号，请在此之前联系站务或提交申诉。`;
        await trx.insertInto("notifications").values({ user_id: userId, kind: "account", title: "账号匿名化提前通知", body, link_url: "/appeals", read_at: null, created_at: now }).execute();
        await enqueueLifecycleMail(trx, { userId, kind: "erasure", signature, subject: "账号匿名化提前通知", body, now });
        await audit(trx, userId, "notice", { erase_at: eraseAt, revision: settings.revision }, now);
        result.notified++;
      } else if (item.action === "anonymize") {
        await anonymizeAccount(trx, userId, now);
        result.anonymized++;
      } else if (item.action === "none" || item.action === "blocked") {
        // A newly opened dispute cancels the old deadline. A fresh full notice follows its resolution.
        const cancelled = await trx.deleteFrom("account_erasure_notices").where("user_id", "=", userId).executeTakeFirst();
        await cancelLifecycleMail(trx, userId, "erasure");
        if (Number(cancelled.numDeletedRows)) await audit(trx, userId, "cancelled", { reason: item.reason, blockers: item.blockers }, now);
        if (item.action === "blocked") result.blocked++;
      }
    }
    await trx.updateTable("account_erasure_policy").set({ cursor: rows.length > limit ? Number(rows[limit - 1]!.id) : 0 }).where("id", "=", 1).execute();
    return result;
  });
}

async function anonymizeAccount(db: Db, userId: number, now: number) {
  const anonymous = `anon_${randomBytes(12).toString("hex")}`;
  const user = await db.selectFrom("users").select(["username", "email"]).where("id", "=", userId).executeTakeFirstOrThrow();
  await db.insertInto("anonymized_accounts").values({ user_id: userId, anonymized_at: now }).execute();
  await db.updateTable("users").set({ username: anonymous, email: `${anonymous}@example.invalid`, password_hash: "", passkey: randomBytes(32).toString("hex"),
    email_verified_at: null, email_verification_requested_at: null, registration_ip_hash: null, registration_expires_at: null,
    status: "banned", role: "user", suspended_until: null, last_seen_at: null, twofa_secret: null, twofa_enabled: 0,
    custom_title: null, invite_balance: 0, username_changed_at: null, class_locked_until: null, demote_due_at: null }).where("id", "=", userId).execute();
  for (const table of ["sessions", "password_resets", "email_verifications", "twofa_recovery_codes", "user_permission_overrides", "user_preferences",
    "peers", "tracker_sessions", "username_reservations", "notifications", "account_lifecycle", "account_erasure_notices", "lifecycle_mail"] as const) {
    await db.deleteFrom(table).where("user_id", "=", userId).execute();
  }
  await db.updateTable("username_changes").set({ old_username: anonymous, new_username: anonymous }).where("user_id", "=", userId).execute();
  await db.updateTable("invites").set({ email: null, username: null, note: null, expires_at: 0 }).where("inviter_id", "=", userId).execute();
  await db.updateTable("invites").set({ email: null, username: null, note: null }).where((eb) => eb.or([
    eb("invited_user_id", "=", userId), eb("email", "=", user.email), eb("username", "=", user.username),
  ])).execute();
  await db.updateTable("login_events").set({ identifier_hash: digest(anonymous), ip: "", user_agent: "" }).where("user_id", "=", userId).execute();
  await db.updateTable("audit_logs").set({ ip: null, detail_json: JSON.stringify({ anonymized: true }) }).where((eb) => eb.or([
    eb("actor_id", "=", userId), eb.and([eb("target_type", "=", "user"), eb("target_id", "=", String(userId))]),
  ])).execute();
  await db.updateTable("reports").set({ target_id: String(userId), target_label: anonymous }).where("target_type", "=", "user").where("target_id", "in", [String(userId), user.username]).execute();
  await audit(db, userId, "completed", { anonymous_subject: anonymous }, now);
}

async function audit(db: Db, userId: number, action: string, details: object, now: number) {
  await db.insertInto("audit_logs").values({ actor_id: null, action: `account.erasure_${action}`, target_type: "user", target_id: String(userId),
    detail_json: JSON.stringify(details), ip: null, created_at: now }).execute();
}
