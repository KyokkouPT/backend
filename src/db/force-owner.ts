import { randomBytes } from "node:crypto";
import { hashPassword } from "../auth/password.js";
import { USERNAME_PATTERN } from "../lib/username.js";
import type { Db } from "./db.js";
import { lockMutableAccount } from "../lib/account-identity.js";

/** Isolated development recovery: never seed settings, sections or demo accounts. */
export async function forceOwner(db: Db, input: { username: string; password: string; nodeEnv: string }) {
  if (input.nodeEnv !== "development" && input.nodeEnv !== "test") {
    throw new Error("最高权限账号恢复仅允许 development/test 环境");
  }
  const username = input.username.trim().toLowerCase();
  if (!USERNAME_PATTERN.test(username) || !/[a-z0-9]/.test(username)) {
    throw new Error("用户名必须为 3–32 位小写字母、数字、下划线或连字符");
  }
  const passwordHash = await hashPassword(input.password);
  return db.transaction().execute(async (trx) => {
    const owner = await trx.selectFrom("classes").select(["id", "rank", "invite_quota"])
      .where("slug", "=", "owner").executeTakeFirst();
    if (!owner || Number(owner.rank) !== 160) throw new Error("缺少有效的 owner 等级，拒绝降级恢复");
    const now = Date.now();
    const existing = await trx.selectFrom("users").select("id").where("username", "=", username).executeTakeFirst();
    const values = {
      password_hash: passwordHash, role: "admin" as const, class_key: "owner", class_id: Number(owner.id),
      status: "active" as const, suspended_until: null, email_verified_at: now,
      max_class_once: Number(owner.id), class_locked_until: null, demote_due_at: null,
    };
    if (existing) {
      await lockMutableAccount(trx, Number(existing.id));
      await trx.updateTable("users").set(values).where("id", "=", existing.id).execute();
    } else {
      await trx.insertInto("users").values({
        ...values, username, email: `${username}@example.invalid`, passkey: randomBytes(16).toString("hex"),
        warnings: 0, invite_balance: Number(owner.invite_quota), uploaded: 0, downloaded: 0,
        raw_uploaded: 0, raw_downloaded: 0, bonus: 0, seed_points: 0, seedtime: 0,
        invited_by: null, created_at: now, last_seen_at: now,
      }).execute();
    }
    const user = await trx.selectFrom("users").select("id").where("username", "=", username).executeTakeFirstOrThrow();
    const preferences = await trx.selectFrom("user_preferences").select("user_id").where("user_id", "=", user.id).executeTakeFirst();
    if (!preferences) {
      await trx.insertInto("user_preferences").values({
        user_id: user.id, email_review: 1, email_hnr: 1, email_invite: 1, email_social: 0, email_weekly: 0,
        public_seeding: 1, public_published: 1, searchable: 1, updated_at: now,
      }).execute();
    }
    await trx.deleteFrom("sessions").where("user_id", "=", user.id).execute();
    await trx.insertInto("audit_logs").values({ actor_id: null, action: "development.force_owner",
      target_type: "user", target_id: String(user.id), detail_json: JSON.stringify({ created: !existing }), ip: null, created_at: now }).execute();
    return { userId: Number(user.id), created: !existing };
  });
}
