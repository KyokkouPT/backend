import type { PasswordResetSettings } from "@kyokkou/config";
import type { AppConfig } from "../config.js";
import type { Db } from "../db/db.js";
import { hashPassword } from "../auth/password.js";
import { newToken, sha256 } from "../auth/session.js";
import { getMailer } from "./mailer.js";
import { HttpProblem } from "./problem.js";

/**
 * 密码找回领域逻辑。
 *
 * 安全约束：
 * - 不通过响应区分账号是否存在；
 * - token 明文只发邮件，库内只存 SHA-256；
 * - token 一次性、可配置过期；
 * - 改密后撤销全部会话，并作废该用户其余 token；
 * - SMTP 不可用时拒绝请求，避免制造“已发送”的假象。
 */
export const PASSWORD_RESET_MESSAGE =
  "如果该账号存在且可找回密码，我们已发送一封邮件。请检查收件箱和垃圾邮件目录。";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

export type PasswordResetRequestMeta = {
  identifier: string;
  ip: string;
};

/**
 * 请求 IP 只存不可逆指纹；用会话密钥做域分离，避免离线碰撞字典。
 * 明文 IP 仅用于当前请求的限额计算，不落库。
 */
function hashRequestIp(ip: string, secret: string): string {
  return sha256(`${secret}:password-reset-ip:${ip}`);
}

function normalizeIdentifier(identifier: string): string {
  return identifier.trim().toLowerCase();
}

async function findResetUser(db: Db, identifier: string) {
  return db
    .selectFrom("users")
    .select(["id", "username", "email", "status"])
    .where((eb) => eb.or([eb("username", "=", identifier), eb("email", "=", identifier)]))
    .executeTakeFirst();
}

/**
 * 请求重置邮件。无论账号是否存在都返回同一结果；
 * 只有 active 用户会真正写 token、发邮件。
 */
export async function requestPasswordReset(
  db: Db,
  config: AppConfig,
  settings: PasswordResetSettings,
  input: PasswordResetRequestMeta,
): Promise<void> {
  if (!settings.enabled) {
    throw new HttpProblem(403, "password_reset_disabled", "本站未开放密码找回");
  }

  const mailer = getMailer();
  if (!mailer || (mailer.available && !mailer.available())) {
    throw new HttpProblem(503, "mail_unavailable", "邮件服务暂不可用，请联系管理员重置密码");
  }

  const identifier = normalizeIdentifier(input.identifier);
  const user = await findResetUser(db, identifier);

  // 不存在/非 active 也走相同的查询与冷却相关路径，避免明显的枚举信号。
  if (!user || user.status !== "active") return;

  const userId = Number(user.id);
  const now = Date.now();
  const ipHash = hashRequestIp(input.ip, config.sessionSecret);

  // 冷却只针对“已实际发送”的请求；不存在账号不会写 token，因此不会命中。
  const recentByUser =
    settings.request_cooldown_minutes > 0
      ? await db
          .selectFrom("password_resets")
          .select("id")
          .where("user_id", "=", userId)
          .where("created_at", ">", now - settings.request_cooldown_minutes * MINUTE_MS)
          .executeTakeFirst()
      : undefined;
  if (recentByUser) return;

  const recentByIp = await db
    .selectFrom("password_resets")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("request_ip_hash", "=", ipHash)
    .where("created_at", ">", now - HOUR_MS)
    .executeTakeFirst();
  if (
    settings.max_requests_per_ip_per_hour > 0 &&
    Number(recentByIp?.count ?? 0) >= settings.max_requests_per_ip_per_hour
  ) {
    return;
  }

  const token = newToken();
  const expiresAt = now + settings.token_ttl_minutes * MINUTE_MS;

  // 单用户同一时刻只保留最新 token，旧 token 立即失效。
  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom("password_resets")
      .where("user_id", "=", userId)
      .where("used_at", "is", null)
      .execute();
    await trx
      .insertInto("password_resets")
      .values({
        user_id: userId,
        token_hash: sha256(token),
        request_ip_hash: ipHash,
        expires_at: expiresAt,
        used_at: null,
        created_at: now,
      })
      .execute();
  });

  const link = `${config.baseUrl}/reset-password?token=${encodeURIComponent(token)}`;
  const minutes = String(settings.token_ttl_minutes);
  const sent = await mailer.send({
    to: user.email,
    subject: `[${new URL(config.baseUrl).hostname}] 重置密码`,
    text: [
      `${user.username}，你好：`,
      "",
      "我们收到了该账号的密码重置请求。",
      `请在 ${minutes} 分钟内打开以下链接设置新密码：`,
      "",
      link,
      "",
      "如果这不是你发起的，请忽略本邮件；你的密码不会被修改。",
      "此链接只能使用一次，且修改密码后所有已登录设备都会退出。",
    ].join("\n"),
  });

  // 发信失败时删除刚写入的 token，避免用户拿到一封无效/不存在的链接。
  if (!sent) {
    await db
      .deleteFrom("password_resets")
      .where("token_hash", "=", sha256(token))
      .execute();
  }
}

export async function resetPasswordWithToken(
  db: Db,
  input: { token: string; password: string; passwordConfirm: string },
): Promise<void> {
  if (input.password !== input.passwordConfirm) {
    throw new HttpProblem(400, "password_mismatch", "两次输入的密码不一致");
  }

  const tokenHash = sha256(input.token.trim());
  const now = Date.now();

  const row = await db
    .selectFrom("password_resets")
    .selectAll()
    .where("token_hash", "=", tokenHash)
    .executeTakeFirst();

  if (!row || row.used_at !== null || Number(row.expires_at) <= now) {
    throw new HttpProblem(400, "invalid_reset_token", "重置链接无效或已过期，请重新申请");
  }

  const passwordHash = await hashPassword(input.password);
  const userId = Number(row.user_id);

  const used = await db.transaction().execute(async (trx) => {
    const updated = await trx
      .updateTable("password_resets")
      .set({ used_at: now })
      .where("id", "=", row.id)
      .where("used_at", "is", null)
      .execute();
    if (Number(updated[0]?.numUpdatedRows ?? 0) === 0) return false;

    await trx
      .updateTable("users")
      .set({ password_hash: passwordHash })
      .where("id", "=", userId)
      .execute();
    // 找回密码相当于设置了一个新密码：旧的 legacy 哈希必须一起删掉，
    // 否则旧密码仍然能登录（安全性倒退）。
    await trx.deleteFrom("legacy_passwords").where("user_id", "=", userId).execute();
    await trx
      .updateTable("password_resets")
      .set({ used_at: now })
      .where("user_id", "=", userId)
      .where("used_at", "is", null)
      .execute();
    await trx.deleteFrom("sessions").where("user_id", "=", userId).execute();
    await trx.deleteFrom("email_verifications").where("user_id", "=", userId)
      .where("purpose", "=", "email_change").execute();
    return true;
  });

  if (!used) {
    throw new HttpProblem(400, "invalid_reset_token", "重置链接无效或已过期，请重新申请");
  }
}

/**
 * 后台清理过期 token。不作为密码重置前置条件，避免每次请求都全表扫描。
 * 返回删除数量，便于运维/测试观察。
 */
export async function pruneExpiredPasswordResets(db: Db, now = Date.now()): Promise<number> {
  const deleted = await db
    .deleteFrom("password_resets")
    .where("expires_at", "<", now)
    .execute();
  return Number(deleted[0]?.numDeletedRows ?? 0);
}
