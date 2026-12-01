import { createHash } from "node:crypto";

/**
 * 旧系统（NexusPHP）的密码校验。
 *
 * NexusPHP 现行算法：`passhash = sha256(secret + sha256(password))`
 * （见 `app/Repositories/UserRepository.php:147`）；
 * 老库还存在 `md5(secret + password + secret)` 的历史格式。
 *
 * 这里只做**校验**，不做生成 —— 校验成功后调用方会立刻用 scrypt 重写，
 * 见 `src/auth/legacy-upgrade.ts`。
 */

export type LegacyScheme = "nexusphp-sha256" | "nexusphp-md5";

/** 用给定算法算出期望值，便于导入时自检。 */
export function computeLegacyPasshash(
  scheme: LegacyScheme,
  secretHex: string,
  password: string,
): string {
  const secret = Buffer.from(secretHex, "hex");
  if (scheme === "nexusphp-sha256") {
    const inner = createHash("sha256").update(password).digest();
    return createHash("sha256").update(secret).update(inner).digest("hex");
  }
  return createHash("md5").update(secret).update(password).update(secret).digest("hex");
}

export function verifyLegacyPassword(input: {
  scheme: string;
  secretHex: string;
  passhash: string;
  password: string;
}): boolean {
  if (input.scheme !== "nexusphp-sha256" && input.scheme !== "nexusphp-md5") return false;
  if (input.passhash.trim().length === 0) return false;

  let expected: string;
  try {
    expected = computeLegacyPasshash(input.scheme, input.secretHex, input.password);
  } catch {
    return false;
  }

  // 长度不等直接 false；相等再逐字符比较（这里不涉密到需要恒时，但保持一致做法）。
  const a = Buffer.from(expected);
  const b = Buffer.from(input.passhash.toLowerCase());
  if (a.length !== b.length) return false;
  return a.equals(b);
}
