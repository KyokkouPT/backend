import { createHash, randomUUID } from "node:crypto";
import { sql } from "kysely";
import type { Db } from "../db/db.js";
import { getMailer } from "./mailer.js";
import { HttpProblem } from "./problem.js";

export async function lifecycleMailStatus(db: Db) {
  const settings = await db.selectFrom("lifecycle_mail_settings").selectAll().where("id", "=", 1).executeTakeFirstOrThrow();
  const counts = await db.selectFrom("lifecycle_mail").select(["status", (eb) => eb.fn.countAll<number>().as("total"),
    sql<number>`sum(case when attempts > 0 then 1 else 0 end)`.as("retried")]).groupBy("status").execute();
  const mailer = getMailer();
  return { enabled: Boolean(settings.enabled), revision: Number(settings.revision), smtp_available: Boolean(mailer && (!mailer.available || mailer.available())),
    pending: Number(counts.find((row) => row.status === "pending")?.total ?? 0),
    failed: Number(counts.find((row) => row.status === "pending")?.retried ?? 0),
    sent: Number(counts.find((row) => row.status === "sent")?.total ?? 0) };
}

export async function saveLifecycleMailSettings(db: Db, input: { enabled: boolean; revision: number }, actorId: number, ip: string) {
  await db.transaction().execute(async (trx) => {
    const updated = await trx.updateTable("lifecycle_mail_settings").set({ enabled: Number(input.enabled), revision: input.revision + 1 })
      .where("id", "=", 1).where("revision", "=", input.revision).executeTakeFirst();
    if (Number(updated.numUpdatedRows) !== 1) throw new HttpProblem(409, "lifecycle_mail_settings_changed", "邮件设置已修改，请刷新");
    if (!input.enabled) await trx.updateTable("lifecycle_mail").set({ status: "cancelled" }).where("status", "=", "pending").execute();
    await trx.insertInto("audit_logs").values({ actor_id: actorId, action: "account.lifecycle_mail_settings", target_type: "settings", target_id: "lifecycle_mail",
      detail_json: JSON.stringify(input), ip, created_at: Date.now() }).execute();
  });
  return lifecycleMailStatus(db);
}

/** Called in the transaction that creates the matching account notice. */
export async function enqueueLifecycleMail(db: Db, input: { userId: number; kind: "inactivity" | "erasure"; signature: string; subject: string; body: string; now: number }) {
  const settings = await db.selectFrom("lifecycle_mail_settings").select("enabled").where("id", "=", 1).executeTakeFirstOrThrow();
  if (!settings.enabled) return;
  const key = createHash("sha256").update(`${input.kind}:${input.userId}:${input.signature}`).digest("hex");
  if (await db.selectFrom("lifecycle_mail").select("key").where("key", "=", key).executeTakeFirst()) return;
  await db.insertInto("lifecycle_mail").values({ key, user_id: input.userId, kind: input.kind, signature: input.signature,
    subject: input.subject, body: input.body, status: "pending", attempts: 0, next_attempt_at: input.now,
    locked_until: 0, claim: null, sent_at: null, last_error: null, created_at: input.now }).execute();
}

export async function cancelLifecycleMail(db: Db, userId: number, kind?: "inactivity" | "erasure") {
  let query = db.updateTable("lifecycle_mail").set({ status: "cancelled" }).where("user_id", "=", userId).where("status", "=", "pending");
  if (kind) query = query.where("kind", "=", kind);
  await query.execute();
}

/** SMTP runs after commit. Claims expire after a minute so a crashed worker can retry. */
export async function deliverLifecycleMail(db: Db, options: { now?: number; limit?: number; baseUrl?: string } = {}) {
  const now = options.now ?? Date.now();
  const result = { sent: 0, failed: 0, cancelled: 0 };
  const mailer = getMailer();
  if (!mailer || (mailer.available && !mailer.available())) return result;
  const settings = await db.selectFrom("lifecycle_mail_settings").select("enabled").where("id", "=", 1).executeTakeFirstOrThrow();
  if (!settings.enabled) return result;
  const rows = await db.selectFrom("lifecycle_mail").selectAll().where("status", "=", "pending").where("next_attempt_at", "<=", now)
    .where("locked_until", "<=", now).orderBy("next_attempt_at").limit(Math.max(1, Math.min(50, options.limit ?? 20))).execute();
  for (const row of rows) {
    const claim = randomUUID();
    const locked = await db.updateTable("lifecycle_mail").set({ locked_until: now + 60_000, claim, attempts: sql`attempts + 1` })
      .where("key", "=", row.key).where("status", "=", "pending").where("locked_until", "<=", now).executeTakeFirst();
    if (!Number(locked.numUpdatedRows)) continue;
    const [user, currentSettings] = await Promise.all([
      db.selectFrom("users").select(["email", "email_verified_at", "status", "last_seen_at"]).where("id", "=", row.user_id).executeTakeFirst(),
      db.selectFrom("lifecycle_mail_settings").select("enabled").where("id", "=", 1).executeTakeFirstOrThrow(),
    ]);
    // A restored/active account must not receive an obsolete suspension/erasure notice.
    const notice = await db.selectFrom("inactivity_notices").selectAll().where("user_id", "=", row.user_id).executeTakeFirst();
    const valid = row.kind !== "inactivity" || (notice?.signature === row.signature && notice.disabled_at === null && Number(notice.disable_at) > now && Number(user?.last_seen_at ?? 0) <= Number(row.created_at));
    const erasureNotice = row.kind === "erasure" ? await db.selectFrom("account_erasure_notices").selectAll().where("user_id", "=", row.user_id).executeTakeFirst() : null;
    const validErasure = row.kind !== "erasure" || (erasureNotice?.signature === row.signature && Number(erasureNotice.erase_at) > now && user?.status === "suspended" && Number(user.last_seen_at ?? 0) <= Number(row.created_at));
    if (!currentSettings.enabled || !valid || !validErasure || !user || user.email_verified_at === null || (user.status !== "active" && user.status !== "suspended")) {
      await db.updateTable("lifecycle_mail").set({ status: "cancelled", locked_until: 0, claim: null, last_error: "notice_obsolete_or_recipient_unavailable" }).where("key", "=", row.key).where("claim", "=", claim).execute();
      result.cancelled++;
      continue;
    }
    const link = options.baseUrl ? `\n\n${options.baseUrl.replace(/\/$/, "")}/notifications` : "";
    let accepted = false;
    try { accepted = await mailer.send({ to: user.email, subject: row.subject, text: row.body + link, messageId: `<${row.key}@kyokkou.invalid>` }); }
    catch { /* Keep retry errors generic so SMTP credentials never reach the queue. */ }
    await db.updateTable("lifecycle_mail").set({ status: accepted ? "sent" : "pending", sent_at: accepted ? now : null,
      next_attempt_at: now + Math.min(24 * 60, 5 * 2 ** Math.min(Number(row.attempts), 8)) * 60_000,
      last_error: accepted ? null : "smtp_delivery_failed", locked_until: 0, claim: null }).where("key", "=", row.key).where("claim", "=", claim).execute();
    if (accepted) result.sent++; else result.failed++;
  }
  return result;
}
