/** 从找回邮件正文提取 token；测试必须走真实邮件内容，不读数据库明文。 */
export function parsePasswordResetLink(text: string): string {
  const match = /\/reset-password\?token=([^\s]+)/.exec(text);
  const raw = match?.[1];
  if (!raw) throw new Error("password reset link missing from mail text");
  return decodeURIComponent(raw);
}