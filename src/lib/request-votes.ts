import type { Db } from "../db/db.js";
import { createNotification } from "./notifications.js";
import { badRequest, conflict, forbidden, notFound } from "./problem.js";

/**
 * 求种投票（候选机制）。
 *
 * NexusPHP 的 offers 是「先投票、够票才允许上传」。本项目的求种已经有悬赏托管与站务结算，
 * 缺的是**投票与超时裁决**：没人支持的求种应该自动退钱，而不是永远挂着占版面。
 *
 * 规则（刻意简单）：
 * - 一人一票，可改票，也可撤票（`vote = 0`）；
 * - 不能给自己投；
 * - 投票期结束时：支持票 ≥ `min_votes` **且** 支持票 > 反对票 → 通过（清掉截止时间，
 *   继续等人交付）；否则 → `rejected` + 退还托管悬赏 + 通知求种人。
 *
 * 不在 `requests` 上存计数：投票量小，聚合足够；冗余计数一旦漂移就要写修复脚本。
 */

export type VoteSummary = { up: number; down: number; mine: number };

/** 批量取一组求种的票数与我的投票（列表用，避免 N+1）。 */
export async function voteSummaries(
  db: Db,
  requestIds: number[],
  viewerId: number | null,
): Promise<Map<number, VoteSummary>> {
  const output = new Map<number, VoteSummary>();
  if (requestIds.length === 0) return output;

  const rows = await db
    .selectFrom("request_votes")
    .select(["request_id", "vote", "user_id"])
    .where("request_id", "in", requestIds)
    .execute();

  for (const row of rows) {
    const id = Number(row.request_id);
    const entry = output.get(id) ?? { up: 0, down: 0, mine: 0 };
    if (Number(row.vote) > 0) entry.up += 1;
    else entry.down += 1;
    if (viewerId !== null && Number(row.user_id) === viewerId) entry.mine = Number(row.vote);
    output.set(id, entry);
  }

  // 没有投票的求种也要有零值，前端不必判空。
  for (const id of requestIds) {
    if (!output.has(id)) output.set(id, { up: 0, down: 0, mine: 0 });
  }
  return output;
}

/**
 * 投票 / 改票 / 撤票。
 *
 * `vote = 0` 表示撤销自己的票（再次点击同一按钮即可）。
 */
export async function voteRequest(
  db: Db,
  input: { requestId: number; userId: number; vote: number; now?: number },
): Promise<VoteSummary> {
  const now = input.now ?? Date.now();
  if (![1, -1, 0].includes(input.vote)) {
    throw badRequest("invalid_vote", "投票值只能是 1、-1 或 0");
  }

  const request = await db
    .selectFrom("requests")
    .select(["id", "user_id", "status", "deadline_at"])
    .where("id", "=", input.requestId)
    .executeTakeFirst();
  if (!request) throw notFound("request_not_found", "求种不存在");
  if (request.status !== "open") throw conflict("request_not_open", "该求种已结束，无法投票");
  if (Number(request.user_id) === input.userId) {
    throw forbidden("vote_self", "不能给自己的求种投票");
  }
  if (request.deadline_at !== null && Number(request.deadline_at) <= now) {
    throw conflict("vote_closed", "投票期已结束");
  }

  if (input.vote === 0) {
    await db
      .deleteFrom("request_votes")
      .where("request_id", "=", input.requestId)
      .where("user_id", "=", input.userId)
      .execute();
  } else {
    await db
      .insertInto("request_votes")
      .values({
        request_id: input.requestId,
        user_id: input.userId,
        vote: input.vote,
        created_at: now,
        updated_at: now,
      })
      .onConflict((oc) =>
        oc.columns(["request_id", "user_id"]).doUpdateSet({ vote: input.vote, updated_at: now }),
      )
      .execute();
  }

  const summary = await voteSummaries(db, [input.requestId], input.userId);
  return summary.get(input.requestId) ?? { up: 0, down: 0, mine: 0 };
}

/**
 * 到期的求种做裁决。
 *
 * 只处理 `status = open` 且 `deadline_at` 已过的记录。
 * 通过 → 清掉截止时间（继续等人交付）；不通过 → 驳回 + 退还托管悬赏。
 *
 * 幂等：条件更新带 `status = open`，重复跑不会二次退款。
 */
export async function expireRequestVotes(
  db: Db,
  input: { now?: number; minVotes?: number } = {},
): Promise<{ approved: number; rejected: number; refunded: number }> {
  const now = input.now ?? Date.now();

  const due = await db
    .selectFrom("requests")
    .select(["id", "user_id", "title", "bounty_bonus", "deadline_at"])
    .where("status", "=", "open")
    .where("deadline_at", "is not", null)
    .where("deadline_at", "<=", now)
    .execute();

  let approved = 0;
  let rejected = 0;
  let refunded = 0;

  for (const request of due) {
    const summary = await voteSummaries(db, [Number(request.id)], null);
    const votes = summary.get(Number(request.id)) ?? { up: 0, down: 0, mine: 0 };
    const minVotes = input.minVotes ?? 0;
    const pass = votes.up >= minVotes && votes.up > votes.down;

    if (pass) {
      // 通过：只是取消期限，求种继续等人交付。
      const updated = await db
        .updateTable("requests")
        .set({ deadline_at: null })
        .where("id", "=", request.id)
        .where("status", "=", "open")
        .where("deadline_at", "is not", null)
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows ?? 0) > 0) approved += 1;
      continue;
    }

    const bounty = Number(request.bounty_bonus);
    const reason =
      votes.up <= votes.down
        ? `投票期结束：支持 ${String(votes.up)} / 反对 ${String(votes.down)}`
        : `投票期结束：支持票 ${String(votes.up)} 未达最低要求 ${String(minVotes)}`;

    const changed = await db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable("requests")
        .set({
          status: "rejected",
          resolved_at: now,
          reject_reason: reason.slice(0, 200),
        })
        .where("id", "=", request.id)
        .where("status", "=", "open")
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows ?? 0) === 0) return false;

      // 退还托管悬赏（求种时已经扣过，这里原路退回）。
      if (bounty > 0) {
        const current = await trx
          .selectFrom("users")
          .select("bonus")
          .where("id", "=", request.user_id)
          .executeTakeFirstOrThrow();
        const nextBalance = Number(current.bonus) + bounty;
        await trx
          .updateTable("users")
          .set({ bonus: nextBalance })
          .where("id", "=", request.user_id)
          .execute();
        await trx
          .insertInto("bonus_ledger")
          .values({
            user_id: Number(request.user_id),
            kind: "request_refund",
            delta: bounty,
            balance_after: nextBalance,
            ref_type: "request",
            ref_id: String(request.id),
            note: `求种驳回退款：${request.title.slice(0, 80)}`,
            created_at: now,
          })
          .execute();
      }

      return true;
    });

    if (changed) {
      rejected += 1;
      if (bounty > 0) refunded += 1;
      await createNotification(db, {
        userId: Number(request.user_id),
        kind: "request",
        title: "求种未获通过",
        body: `「${request.title}」${reason}，托管悬赏 ${String(bounty)} 魔力值已退回。`,
        linkUrl: "/requests",
      });
    }
  }

  return { approved, rejected, refunded };
}
