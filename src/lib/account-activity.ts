import type { Db } from "../db/db.js";

export const ACTIVITY_WRITE_INTERVAL_MS = 5 * 60_000;

/** Persist real authenticated activity, throttled and monotonic across instances. */
export async function touchAccountActivity(db: Db, userId: number, now = Date.now()): Promise<void> {
  await db.updateTable("users").set({ last_seen_at: now }).where("id", "=", userId).where("status", "=", "active")
    .where((eb) => eb.or([eb("last_seen_at", "is", null), eb("last_seen_at", "<", now - ACTIVITY_WRITE_INTERVAL_MS)])).execute();
}
