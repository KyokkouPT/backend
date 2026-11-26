import type { AppConfig } from "../config.js";
import type { Db } from "../db/db.js";
import { loadSettings } from "./settings.js";
import { HttpProblem } from "./problem.js";

export async function accountParkingState(db: Db, userId: number) {
  const [settings, state] = await Promise.all([
    loadSettings(db), db.selectFrom("account_lifecycle").select("parked_at").where("user_id", "=", userId).executeTakeFirst(),
  ]);
  return { parking_enabled: settings.account_lifecycle.parking_enabled, parked_at: state?.parked_at == null ? null : Number(state.parked_at) };
}

/** Parking declares absence. It never cancels H&R, assessments or other obligations. */
export async function setAccountParking(db: Db, config: Pick<AppConfig, "databaseDriver">, userId: number, parked: boolean, ip: string | null = null) {
  return db.transaction().execute(async (trx) => {
    const now = Date.now();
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
    await trx.insertInto("audit_logs").values({ actor_id: userId, action: parked ? "account.park" : "account.unpark", target_type: "user", target_id: String(userId), detail_json: null, ip, created_at: now }).execute();
    return { parking_enabled: state.parking_enabled, parked_at: parkedAt };
  });
}
