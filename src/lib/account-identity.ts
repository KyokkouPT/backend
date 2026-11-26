import { sql, SqliteAdapter } from "kysely";
import type { Db } from "../db/db.js";
import { HttpProblem } from "./problem.js";

/** Call inside the caller's transaction before changing account identity or creating obligations. */
export async function lockMutableAccount(db: Db, userId: number): Promise<void> {
  await db.updateTable("users").set({ last_seen_at: sql`last_seen_at` }).where("id", "=", userId).execute();
  const query = db.selectFrom("anonymized_accounts").select("user_id").where("user_id", "=", userId);
  const currentRead = db.getExecutor().adapter instanceof SqliteAdapter ? query : query.forUpdate();
  const erased = await currentRead.executeTakeFirst();
  if (erased) throw new HttpProblem(409, "account_anonymized", "账号已匿名化，保留的历史主体不可恢复或修改身份");
}
