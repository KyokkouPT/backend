import type { AppConfig } from "../config.js";
import type { Db } from "../db/db.js";
import { loadSettings } from "./settings.js";
import { HttpProblem } from "./problem.js";
import type { AccountLifecyclePreviewPolicy, AccountLifecyclePreviewResponse } from "@kyokkou/contracts";
import { computePermissions, loadAllClasses, loadOverrides } from "./classes.js";
import { sql } from "kysely";

export async function accountParkingState(db: Db, userId: number) {
  const [settings, state] = await Promise.all([
    loadSettings(db), db.selectFrom("account_lifecycle").select("parked_at").where("user_id", "=", userId).executeTakeFirst(),
  ]);
  return { parking_enabled: settings.account_lifecycle.parking_enabled, parked_at: state?.parked_at == null ? null : Number(state.parked_at) };
}

/** Read-only policy calculation; no notifications, status updates or destruction. */
export async function previewAccountLifecycle(db: Db, policy: AccountLifecyclePreviewPolicy, options: { afterId?: number; limit?: number; now?: number } = {}): Promise<AccountLifecyclePreviewResponse> {
  const now = options.now ?? Date.now();
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const [rows, classes] = await Promise.all([
    db.selectFrom("users as u").leftJoin("account_lifecycle as l", "l.user_id", "u.id")
      .select(["u.id", "u.username", "u.status", "u.role", "u.class_id", "u.class_key", "u.created_at", "u.last_seen_at", "u.raw_uploaded", "u.raw_downloaded", "l.parked_at"])
      .where("u.id", ">", options.afterId ?? 0).orderBy("u.id").limit(limit + 1).execute(),
    loadAllClasses(db),
  ]);
  const items: AccountLifecyclePreviewResponse["items"] = [];
  for (const row of rows.slice(0, limit)) {
    const classRow = classes.find((item) => row.class_id === null ? item.slug === "user" : Number(item.id) === Number(row.class_id)) ?? null;
    const lastActivity = Math.max(Number(row.created_at), Number(row.last_seen_at ?? 0));
    const inactiveDays = Math.max(0, Math.floor((now - lastActivity) / 86_400_000));
    const parked = row.parked_at !== null;
    const noTransfer = Number(row.raw_uploaded) === 0 && Number(row.raw_downloaded) === 0;
    const threshold = parked ? policy.parked_days : noTransfer ? policy.no_transfer_days : policy.inactive_days;
    let reason: AccountLifecyclePreviewResponse["items"][number]["reason"] = parked ? "parked" : noTransfer ? "no_transfer" : "inactive";
    let action: AccountLifecyclePreviewResponse["items"][number]["action"] = "none";
    const permissions = computePermissions(classRow, await loadOverrides(db, Number(row.id), now), now);
    if (row.status !== "active") reason = "status_exempt";
    else if (row.role === "admin" || row.role === "moderator" || permissions.some((permission) => permission.startsWith("staff."))) reason = "staff_exempt";
    else if (!classRow) reason = "class_unknown";
    else if (Number(classRow.rank) >= policy.exempt_rank) reason = "rank_exempt";
    else if (threshold === 0) reason = "threshold_disabled";
    else if (now >= lastActivity + threshold * 86_400_000) action = "disable_candidate";
    else if (now >= lastActivity + (threshold - policy.notice_days) * 86_400_000) action = "notify";
    else reason = "not_due";
    items.push({ user_id: Number(row.id), username: row.username, status: row.status, class_name: classRow?.name ?? null,
      parked_at: row.parked_at === null ? null : Number(row.parked_at), last_activity_at: lastActivity, inactive_days: inactiveDays, threshold_days: threshold, action, reason });
  }
  return { evaluated_at: now, next_cursor: rows.length > limit ? Number(items.at(-1)?.user_id) : null, items };
}

/** Parking declares absence. It never cancels H&R, assessments or other obligations. */
export async function setAccountParking(db: Db, config: Pick<AppConfig, "databaseDriver">, userId: number, parked: boolean, ip: string | null = null) {
  return db.transaction().execute(async (trx) => {
    const now = Date.now();
    await trx.updateTable("users").set({ last_seen_at: sql`last_seen_at` }).where("id", "=", userId).execute();
    const insert = trx.insertInto("account_lifecycle").values({ user_id: userId, parked_at: null, updated_at: now });
    if (config.databaseDriver === "mysql" || config.databaseDriver === "mariadb") {
      await insert.onDuplicateKeyUpdate({ updated_at: now }).execute();
    } else {
      await insert.onConflict((conflict) => conflict.column("user_id").doUpdateSet({ updated_at: now })).execute();
    }
    const state = await accountParkingState(trx, userId);
    const user = await trx.selectFrom("users").select("status").where("id", "=", userId).executeTakeFirst();
    if (!user) throw new HttpProblem(404, "user_not_found", "账号不存在");
    if (parked && (!state.parking_enabled || user.status !== "active")) {
      throw new HttpProblem(403, "parking_unavailable", "站点未开放停放或账号状态不允许停放");
    }
    if ((state.parked_at !== null) === parked) return state;
    const parkedAt = parked ? now : null;
    await trx.updateTable("account_lifecycle").set({ parked_at: parkedAt, updated_at: now }).where("user_id", "=", userId).execute();
    await trx.deleteFrom("inactivity_notices").where("user_id", "=", userId).where("disabled_at", "is", null).execute();
    await trx.insertInto("audit_logs").values({ actor_id: userId, action: parked ? "account.park" : "account.unpark", target_type: "user", target_id: String(userId), detail_json: null, ip, created_at: now }).execute();
    return { parking_enabled: state.parking_enabled, parked_at: parkedAt };
  });
}
