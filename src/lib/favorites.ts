import type { Db } from "../db/db.js";
import { HttpProblem } from "../lib/problem.js";

/**
 * 收藏。
 *
 * 设计要点：
 * - 只允许收藏「已通过且未删除」的种子，避免收藏到一半被下架的内容；
 * - 取消收藏是幂等的：重复取消不报错，避免前端重试时出现无意义的 404；
 * - 种子被删除后**保留收藏记录**，列表里标为不可用 —— 直接删会让用户
 *   以为自己的收藏无故消失了。
 */

export async function favoriteStateOf(
  db: Db,
  torrentId: number,
  userId: number | null,
): Promise<{ favorited: boolean; count: number }> {
  const countRow = await db
    .selectFrom("favorites")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("torrent_id", "=", torrentId)
    .executeTakeFirst();
  const count = Number(countRow?.count ?? 0);

  if (userId === null) return { favorited: false, count };

  const row = await db
    .selectFrom("favorites")
    .select("id")
    .where("torrent_id", "=", torrentId)
    .where("user_id", "=", userId)
    .executeTakeFirst();

  return { favorited: row !== undefined, count };
}

/** 收藏。已收藏时视为成功（幂等），返回当前总数。 */
export async function addFavorite(
  db: Db,
  userId: number,
  torrentId: number,
  now = Date.now(),
): Promise<{ count: number }> {
  // 必须是已通过且未删除的种子。
  const torrent = await db
    .selectFrom("torrents")
    .select(["id"])
    .where("id", "=", torrentId)
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!torrent) throw new HttpProblem(404, "torrent_not_found", "种子不存在或不可收藏");

  const existing = await db
    .selectFrom("favorites")
    .select("id")
    .where("user_id", "=", userId)
    .where("torrent_id", "=", torrentId)
    .executeTakeFirst();

  if (!existing) {
    try {
      await db
        .insertInto("favorites")
        .values({ user_id: userId, torrent_id: torrentId, created_at: now })
        .execute();
    } catch (error) {
      // 并发重复收藏：唯一索引拒绝后退化为「已收藏」，仍返回成功。
      const message = error instanceof Error ? error.message : String(error);
      if (!/unique|duplicate/i.test(message)) throw error;
    }
  }

  const countRow = await db
    .selectFrom("favorites")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("torrent_id", "=", torrentId)
    .executeTakeFirst();

  return { count: Number(countRow?.count ?? 0) };
}

/** 取消收藏。未收藏也视为成功（幂等）。 */
export async function removeFavorite(
  db: Db,
  userId: number,
  torrentId: number,
): Promise<{ count: number }> {
  await db
    .deleteFrom("favorites")
    .where("user_id", "=", userId)
    .where("torrent_id", "=", torrentId)
    .execute();

  const countRow = await db
    .selectFrom("favorites")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("torrent_id", "=", torrentId)
    .executeTakeFirst();

  return { count: Number(countRow?.count ?? 0) };
}
