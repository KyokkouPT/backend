import nodemailer from "nodemailer";
import type { SmtpConfig } from "../config.js";

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  messageId?: string;
}

export interface Mailer {
  /** true 表示 SMTP 已接受；false 表示配置缺失、发送失败或未接受。 */
  send(mail: OutgoingMail): Promise<boolean>;
  /** 当前是否启用 SMTP；密码找回必须显式检查，不能假装发信成功。 */
  available?(): boolean;
  /** 主动连接 SMTP 验证配置；不支持的实现视为可用。 */
  verify?(): Promise<boolean>;
}

export interface MailerLogger {
  warn: (obj: unknown, message: string) => void;
}

let activeMailer: Mailer | null = null;

/** app 启动时注入；测试可替换为记录型 fake。 */
export function setMailer(mailer: Mailer | null): void {
  activeMailer = mailer;
}

export function getMailer(): Mailer | null {
  return activeMailer;
}

/** 测试/健康检查用：主动验证 SMTP 连接，避免等到用户请求才发现不可达。 */
export async function verifyMailer(mailer: Mailer | null = activeMailer): Promise<boolean> {
  if (!mailer) return false;
  if (mailer.verify) return mailer.verify();
  return true;
}

/**
 * 标准 SMTP 发送器（nodemailer）。
 * 失败只记录日志并返回 false，绝不向上抛：邮件是通知的旁路，不能影响 API。
 */
export function createMailer(config: SmtpConfig, logger: MailerLogger): Mailer {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.user && config.pass
      ? { auth: { user: config.user, pass: config.pass } }
      : {}),
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
  });

  return {
    available() {
      return true;
    },
    async verify(): Promise<boolean> {
      try {
        await transport.verify();
        return true;
      } catch (error) {
        logger.warn({ err: error }, "smtp verification failed");
        return false;
      }
    },
    async send(mail: OutgoingMail): Promise<boolean> {
      try {
        await transport.sendMail({
          from: config.from,
          to: mail.to,
          subject: mail.subject,
          text: mail.text,
          ...(mail.messageId ? { messageId: mail.messageId } : {}),
        });
        return true;
      } catch (error) {
        logger.warn({ err: error, to: mail.to }, "smtp send failed");
        return false;
      }
    },
  };
}
