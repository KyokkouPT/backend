import type { Db } from "../db/db.js";
import { hashPassword } from "./password.js";
import { verifyLegacyPassword } from "./legacy-password.js";

/**
 * 旧密码迁移到 scrypt。
 *
 * 只在 scrypt 校验失败时调用；一旦旧算法校验通过，
 * **立即** 用 scrypt 重写 `password_hash` 并删除 `legacy_passwords` 记录。
 *
 * 设计原因：旧哈希是弱算法（无迭代），长期保留等于把弱哈希留在库里。
 * 让它在用户第一次成功登录时自然消失，既不影响用户，也不扩大风险面。
 */
export async function tryUpgradeLegacyPassword(
  db: Db,
  input: { userId: number; password: string },
): Promise<boolean> {
  const row = await db
    .selectFrom("legacy_passwords")
    .select(["id", "scheme", "secret_hex", "passhash"])
    .where("user_id", "=", input.userId)
    .executeTakeFirst();
  if (!row) return false;

  const ok = verifyLegacyPassword({
    scheme: row.scheme,
    secretHex: row.secret_hex,
    passhash: row.passhash,
    password: input.password,
  });
  if (!ok) return false;

  // 先写新哈希，再删旧记录：顺序反了会在中途崩溃时把用户锁在门外。
  const hashed = await hashPassword(input.password);
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable("users")
      .set({ password_hash: hashed })
      .where("id", "=", input.userId)
      .execute();
    await trx.deleteFrom("legacy_passwords").where("user_id", "=", input.userId).execute();
  });

  return true;
}
