import type { RegistrationSettings } from "@kyokkou/config";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/db.js";
import { newToken, sha256 } from "../auth/session.js";
import { getMailer } from "./mailer.js";
import { HttpProblem } from "./problem.js";

/**
 * 注册邮箱验证（NexusPHP verification=email/admin/automatic 语义）。
 *
 * - email：注册后发验证邮件，验证前不能登录；
 * - admin：注册后进入 pending，等 Staff 审核；
 * - automatic：注册即生效（默认，保持既有行为）。
 *
 * token 只存 SHA-256，一次性、可过期；验证成功写入 users.email_verified_at。
 */
export const HOUR_MS = 60 * 60 * 1000;

export type RegistrationOutcome =
  | { mode: "automatic"; status: "active" }
  | { mode: "admin"; status: "pending" }
  | { mode: "email"; status: "pending_email" };

export function initialStatusFor(verification: RegistrationSettings["verification"]): RegistrationOutcome {
  if (verification === "email") return { mode: "email", status: "pending_email" };
  if (verification === "admin") return { mode: "admin", status: "pending" };
  return { mode: "automatic", status: "active" };
}

/** 仅 email 模式需要校验 SMTP 可用，避免注册完却永远收不到邮件。 */
export function assertVerificationMailerIfNeeded(
  verification: RegistrationSettings["verification"],
): void {
  if (verification !== "email") return;
  const mailer = getMailer();
  if (!mailer || (mailer.available && !mailer.available())) {
    throw new HttpProblem(503, "mail_unavailable", "邮件服务暂不可用，暂时无法开放注册，请联系管理员");
  }
}

export async function issueEmailVerification(
  db: Db,
  config: AppConfig,
  settings: RegistrationSettings,
  user: { id: number; username: string; email: string },
): Promise<void> {
  const mailer = getMailer();
  if (!mailer) throw new HttpProblem(503, "mail_unavailable", "邮件服务暂不可用");

  const now = Date.now();
  const token = newToken();
  const expiresAt = now + settings.verification_token_ttl_hours * HOUR_MS;

  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom("email_verifications")
      .where("user_id", "=", user.id)
      .where("used_at", "is", null)
      .execute();
    await trx
      .insertInto("email_verifications")
      .values({
        user_id: user.id,
        email: user.email,
        token_hash: sha256(token),
        expires_at: expiresAt,
        used_at: null,
        created_at: now,
      })
      .execute();
  });

  const link = `${config.baseUrl}/verify-email?token=${encodeURIComponent(token)}`;
  const hours = String(settings.verification_token_ttl_hours);
  const sent = await mailer.send({
    to: user.email,
    subject: `[${new URL(config.baseUrl).hostname}] 请验证你的邮箱`,
    text: [
      `${user.username}，你好：`,
      "",
      "感谢注册。请点击下面的链接完成邮箱验证：",
      "",
      link,
      "",
      `链接 ${hours} 小时内有效，且只能使用一次。`,
      "如果这不是你发起的，请忽略本邮件。",
    ].join("\n"),
  });

  // 发信失败时删除刚写入的 token，避免用户拿到无效链接。
  if (!sent) {
    await db
      .deleteFrom("email_verifications")
      .where("token_hash", "=", sha256(token))
      .execute();
    throw new HttpProblem(503, "mail_send_failed", "验证邮件发送失败，请稍后重试或联系管理员");
  }
}

export type VerifyEmailResult = { ok: true; username: string };

export async function verifyEmailToken(db: Db, token: string): Promise<VerifyEmailResult> {
  const tokenHash = sha256(token.trim());
  const now = Date.now();

  const row = await db
    .selectFrom("email_verifications")
    .selectAll()
    .where("token_hash", "=", tokenHash)
    .executeTakeFirst();

  if (!row || row.used_at !== null || Number(row.expires_at) <= now) {
    throw new HttpProblem(400, "invalid_verification_token", "验证链接无效或已过期，请重新发送");
  }

  const userId = Number(row.user_id);
  const user = await db
    .selectFrom("users")
    .select(["id", "username", "email", "status"])
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!user) throw new HttpProblem(400, "invalid_verification_token", "验证链接无效或已过期");

  await db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable("email_verifications")
      .set({ used_at: now })
      .where("id", "=", row.id)
      .where("used_at", "is", null)
      .execute();
    if (Number(updated[0]?.numUpdatedRows ?? 0) === 0) {
      throw new HttpProblem(400, "invalid_verification_token", "验证链接无效或已过期");
    }

    await trx
      .updateTable("email_verifications")
      .set({ used_at: now })
      .where("user_id", "=", userId)
      .where("used_at", "is", null)
      .execute();

    // 只在 pending_email 时提升为 active，避免覆盖 Staff 的封禁/停用。
    if (user.status === "pending_email") {
      await trx
        .updateTable("users")
        .set({ status: "active", email_verified_at: now })
        .where("id", "=", userId)
        .where("status", "=", "pending_email")
        .execute();
    } else {
      await trx
        .updateTable("users")
        .set({ email_verified_at: now })
        .where("id", "=", userId)
        .execute();
    }
  });

  return { ok: true, username: user.username };
}

/** 重新发送验证邮件（同一邮箱冷却由调用方决定）。 */
export async function resendEmailVerification(
  db: Db,
  config: AppConfig,
  settings: RegistrationSettings,
  identifier: string,
): Promise<void> {
  const mailer = getMailer();
  if (!mailer || (mailer.available && !mailer.available())) {
    throw new HttpProblem(503, "mail_unavailable", "邮件服务暂不可用");
  }

  const needle = identifier.trim().toLowerCase();
  const user = await db
    .selectFrom("users")
    .select(["id", "username", "email", "status"])
    .where((eb) => eb.or([eb("username", "=", needle), eb("email", "=", needle)]))
    .executeTakeFirst();

  // 防枚举：不存在、已验证、非 email 模式都静默返回。
  if (!user || user.status !== "pending_email") return;

  await issueEmailVerification(db, config, settings, {
    id: Number(user.id),
    username: user.username,
    email: user.email,
  });
}

export async function pruneExpiredEmailVerifications(db: Db, now = Date.now()): Promise<number> {
  const deleted = await db
    .deleteFrom("email_verifications")
    .where("expires_at", "<", now)
    .execute();
  return Number(deleted[0]?.numDeletedRows ?? 0);
}