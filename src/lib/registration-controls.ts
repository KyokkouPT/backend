import { createHmac } from "node:crypto";
import { domainToASCII } from "node:url";
import { sql, type Transaction } from "kysely";
import type { RegistrationSettings } from "@kyokkou/config";
import type { Database } from "../db/types.js";
import { HttpProblem } from "./problem.js";

export function registrationIpHash(ip: string, secret: string): string {
  let normalized = ip.trim().toLowerCase().replace(/^::ffff:/, "");
  if (normalized.includes(":")) normalized = new URL(`http://[${normalized}]/`).hostname;
  return createHmac("sha256", secret).update(`registration-ip:${normalized}`).digest("hex");
}

export function assertEmailDomainAllowed(email: string, settings: RegistrationSettings): void {
  const domain = domainToASCII(email.slice(email.lastIndexOf("@") + 1)).toLowerCase();
  const matches = (entry: string) => {
    const rule = entry.toLowerCase();
    return rule.startsWith("*.") ? domain.endsWith(rule.slice(1)) && domain !== rule.slice(2) : domain === rule;
  };
  if (settings.email_deny_domains.some(matches) || (settings.email_allow_domains.length > 0 && !settings.email_allow_domains.some(matches))) {
    throw new HttpProblem(400, "email_domain_not_allowed", "该邮箱域名不符合站点注册策略");
  }
}

/** Acquire the singleton writer lock BEFORE reading quotas or consuming an invite. */
export async function assertRegistrationCapacity(trx: Transaction<Database>, settings: RegistrationSettings, ipHash: string): Promise<void> {
  const guard = await trx.updateTable("registration_guard").set({ revision: sql`revision + 1` }).where("id", "=", 1).executeTakeFirst();
  if (Number(guard.numUpdatedRows) !== 1) throw new HttpProblem(503, "registration_unavailable", "注册暂不可用");
  if (settings.max_users > 0) {
    const count = await trx.selectFrom("users").select((eb) => eb.fn.countAll().as("count")).executeTakeFirstOrThrow();
    if (Number(count.count) >= settings.max_users) throw new HttpProblem(403, "registration_capacity_reached", "站点注册名额已满");
  }
  if (settings.max_accounts_per_ip > 0) {
    const count = await trx.selectFrom("users").select((eb) => eb.fn.countAll().as("count"))
      .where("registration_ip_hash", "=", ipHash).executeTakeFirstOrThrow();
    if (Number(count.count) >= settings.max_accounts_per_ip) throw new HttpProblem(403, "registration_ip_limit", "当前网络已达到注册数量限制");
  }
}
