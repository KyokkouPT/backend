import type { PmConversationResponse, PmMessage, PmThread } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { classBriefOf, type ClassRow } from "./classes.js";
import { blockedBetween } from "./friends.js";
import { badRequest, forbidden, notFound } from "./problem.js";

/**
 * 私信。
 *
 * 会话用**规范化的一对** `(lo, hi)`（lo < hi）：谁先发都落到同一条会话，
 * `unique(lo, hi)` 兜住并发建会话。
 *
 * 已读状态放 `pm_thread_views.last_read_id`（消息 id 而不是时间戳）——
 * 同一毫秒内的两条消息用时间戳会算错未读。
 *
 * 删除是**单向隐藏**（`hidden_at`）：我删掉不影响对方；对方再发消息会把会话重新顶出来。
 *
 * 屏蔽与"不接受私信"的差别：
 * - 屏蔽（`user_blocks`）：双向、立即、且连带主页/评论不可见；
 * - `accept_pm = 0`：**谁发的都收不到**（含已有会话），但仍能读到历史、
 *   对方主页/评论照常可见 —— 这是"不撕破脸"的软拒绝。
 */

const MAX_BODY = 4000;
const PREVIEW_LIMIT = 60;
const THREAD_PAGE = 50;
const MESSAGE_PAGE = 30;

function normalizeBody(raw: string): string {
  const body = raw.replace(/\r\n/g, "\n").trim();
  if (body.length === 0) throw badRequest("pm_empty", "私信内容不能为空");
  if (body.length > MAX_BODY) throw badRequest("pm_too_long", `私信最多 ${String(MAX_BODY)} 个字符`);
  return body;
}

function pair(a: number, b: number): { lo: number; hi: number } {
  return a < b ? { lo: a, hi: b } : { lo: b, hi: a };
}

function preview(body: string): string {
  const single = body.replace(/\s+/g, " ").trim();
  return single.length > PREVIEW_LIMIT ? `${single.slice(0, PREVIEW_LIMIT)}…` : single;
}

async function classIndex(db: Db): Promise<(classId: number | null, key: string) => ReturnType<typeof classBriefOf>> {
  const rows = await db.selectFrom("classes").selectAll().execute();
  const byId = new Map<number, ClassRow>(rows.map((row) => [Number(row.id), row]));
  return (classId, key) => classBriefOf(classId === null ? null : (byId.get(classId) ?? null), key, key);
}

/** 按 id 或用户名解析收件人。 */
async function resolveRecipient(db: Db, to: string) {
  const trimmed = to.trim();
  const asId = Number(trimmed);
  const row =
    Number.isInteger(asId) && asId > 0
      ? await db.selectFrom("users").selectAll().where("id", "=", asId).executeTakeFirst()
      : await db
          .selectFrom("users")
          .selectAll()
          .where("username", "=", trimmed.toLowerCase())
          .executeTakeFirst();

  if (!row) throw notFound("user_not_found", "收件人不存在");
  if (row.status !== "active") throw badRequest("user_inactive", "该用户当前不在活跃状态");
  return row;
}

async function acceptPmOf(db: Db, userId: number): Promise<boolean> {
  const row = await db
    .selectFrom("user_preferences")
    .select("accept_pm")
    .where("user_id", "=", userId)
    .executeTakeFirst();
  // 没有偏好行时按默认值（接受）。
  return row === undefined ? true : Number(row.accept_pm) === 1;
}

/** 未读私信总数（会话级消息数），供 bootstrap 徽标。 */
export async function unreadPmCount(db: Db, userId: number): Promise<number> {
  const row = await db
    .selectFrom("pm_messages as m")
    .innerJoin("pm_thread_views as v", (join) =>
      join.onRef("v.thread_id", "=", "m.thread_id").on("v.user_id", "=", userId),
    )
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .where("m.sender_id", "!=", userId)
    .whereRef("m.id", ">", "v.last_read_id")
    .where("v.hidden_at", "is", null)
    .executeTakeFirst();

  return Number(row?.count ?? 0);
}

/** 会话列表：按最后消息时间倒序，带预览与未读数。 */
export async function listThreads(
  db: Db,
  userId: number,
): Promise<{ items: PmThread[]; unreadTotal: number }> {
  const rows = await db
    .selectFrom("pm_threads as t")
    .innerJoin("pm_thread_views as v", (join) =>
      join.onRef("v.thread_id", "=", "t.id").on("v.user_id", "=", userId),
    )
    .select([
      "t.id as id",
      "t.user_lo as user_lo",
      "t.user_hi as user_hi",
      "t.last_message_at as last_message_at",
      "t.last_message_id as last_message_id",
      "v.last_read_id as last_read_id",
    ])
    .where("v.hidden_at", "is", null)
    .orderBy("t.last_message_at", "desc")
    .limit(THREAD_PAGE)
    .execute();

  if (rows.length === 0) return { items: [], unreadTotal: 0 };

  const threadIds = rows.map((row) => Number(row.id));
  const peerIds = [
    ...new Set(rows.map((row) => (Number(row.user_lo) === userId ? Number(row.user_hi) : Number(row.user_lo)))),
  ];
  const lastIds = rows.map((row) => Number(row.last_message_id));

  const [peers, lastMessages, unreadRows, brief] = await Promise.all([
    db
      .selectFrom("users")
      .select(["id", "username", "class_id", "class_key"])
      .where("id", "in", peerIds)
      .execute(),
    db
      .selectFrom("pm_messages")
      .select(["id", "sender_id", "body"])
      .where("id", "in", lastIds)
      .execute(),
    // 未读：对方发的、id 大于我的游标
    db
      .selectFrom("pm_messages as m")
      .innerJoin("pm_thread_views as v", (join) =>
        join.onRef("v.thread_id", "=", "m.thread_id").on("v.user_id", "=", userId),
      )
      .select(["m.thread_id as thread_id", (eb) => eb.fn.countAll<number>().as("count")])
      .where("m.thread_id", "in", threadIds)
      .where("m.sender_id", "!=", userId)
      .whereRef("m.id", ">", "v.last_read_id")
      .groupBy("m.thread_id")
      .execute(),
    classIndex(db),
  ]);

  const peerById = new Map(peers.map((row) => [Number(row.id), row]));
  const messageById = new Map(lastMessages.map((row) => [Number(row.id), row]));
  const unreadByThread = new Map(unreadRows.map((row) => [Number(row.thread_id), Number(row.count)]));

  const items: PmThread[] = [];
  for (const row of rows) {
    const peerId = Number(row.user_lo) === userId ? Number(row.user_hi) : Number(row.user_lo);
    const peer = peerById.get(peerId);
    if (!peer) continue; // 用户被彻底删除时跳过，不显示空会话
    const last = messageById.get(Number(row.last_message_id));

    items.push({
      id: Number(row.id),
      peer_id: peerId,
      peer_name: peer.username,
      peer_class: brief(peer.class_id === null ? null : Number(peer.class_id), peer.class_key),
      last_message_at: Number(row.last_message_at),
      preview: last ? preview(last.body) : "",
      last_from_me: last ? Number(last.sender_id) === userId : false,
      unread: unreadByThread.get(Number(row.id)) ?? 0,
    });
  }

  return {
    items,
    unreadTotal: items.reduce((sum, item) => sum + item.unread, 0),
  };
}

/** 会话详情；读取时把已读游标推到最新并取消隐藏。 */
export async function getConversation(
  db: Db,
  input: { threadId: number; userId: number; before?: number; now?: number },
): Promise<PmConversationResponse> {
  const now = input.now ?? Date.now();
  const thread = await db
    .selectFrom("pm_threads")
    .selectAll()
    .where("id", "=", input.threadId)
    .executeTakeFirst();
  if (!thread) throw notFound("pm_not_found", "会话不存在");

  const isLo = Number(thread.user_lo) === input.userId;
  const isHi = Number(thread.user_hi) === input.userId;
  if (!isLo && !isHi) throw notFound("pm_not_found", "会话不存在");

  const peerId = isLo ? Number(thread.user_hi) : Number(thread.user_lo);

  let query = db
    .selectFrom("pm_messages as m")
    .innerJoin("users as u", "u.id", "m.sender_id")
    .select([
      "m.id as id",
      "m.sender_id as sender_id",
      "u.username as sender_name",
      "m.body as body",
      "m.created_at as created_at",
    ])
    .where("m.thread_id", "=", input.threadId)
    .orderBy("m.id", "desc");

  if (input.before !== undefined) query = query.where("m.id", "<", input.before);
  const rows = await query.limit(MESSAGE_PAGE + 1).execute();

  const hasMore = rows.length > MESSAGE_PAGE;
  const page = rows.slice(0, MESSAGE_PAGE).reverse();

  const items: PmMessage[] = page.map((row) => ({
    id: Number(row.id),
    sender_id: Number(row.sender_id),
    sender_name: row.sender_name,
    body: row.body,
    created_at: Number(row.created_at),
    from_me: Number(row.sender_id) === input.userId,
  }));

  // 读到最新即已读：游标推到会话最后一条消息，并取消隐藏。
  await db
    .insertInto("pm_thread_views")
    .values({
      thread_id: input.threadId,
      user_id: input.userId,
      last_read_id: Number(thread.last_message_id),
      hidden_at: null,
      created_at: now,
    })
    .onConflict((oc) =>
      oc.columns(["thread_id", "user_id"]).doUpdateSet({
        last_read_id: Number(thread.last_message_id),
        hidden_at: null,
      }),
    )
    .execute();

  const [peer, brief, blocked, peerAccepts] = await Promise.all([
    db
      .selectFrom("users")
      .select(["id", "username", "class_id", "class_key"])
      .where("id", "=", peerId)
      .executeTakeFirst(),
    classIndex(db),
    blockedBetween(db, input.userId, peerId),
    acceptPmOf(db, peerId),
  ]);

  if (!peer) throw notFound("pm_not_found", "对方账号不存在");

  return {
    thread: {
      id: Number(thread.id),
      peer_id: peerId,
      peer_name: peer.username,
      peer_class: brief(peer.class_id === null ? null : Number(peer.class_id), peer.class_key),
      peer_accepts: peerAccepts,
      blocked,
    },
    items,
    next_before: hasMore && page.length > 0 ? Number(page[0]!.id) : null,
  };
}

/** 内部：找或建会话。 */
async function findOrCreateThread(
  db: Db,
  a: number,
  b: number,
  now: number,
): Promise<{ id: number; created: boolean }> {
  const { lo, hi } = pair(a, b);

  const existing = await db
    .selectFrom("pm_threads")
    .select("id")
    .where("user_lo", "=", lo)
    .where("user_hi", "=", hi)
    .executeTakeFirst();
  if (existing) return { id: Number(existing.id), created: false };

  try {
    const inserted = await db
      .insertInto("pm_threads")
      .values({
        user_lo: lo,
        user_hi: hi,
        last_message_at: now,
        last_message_id: 0,
        created_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { id: Number(inserted.id), created: true };
  } catch (error) {
    // 并发下另一个请求刚建好：回读即可，不当作失败。
    const retry = await db
      .selectFrom("pm_threads")
      .select("id")
      .where("user_lo", "=", lo)
      .where("user_hi", "=", hi)
      .executeTakeFirst();
    if (retry) return { id: Number(retry.id), created: false };
    throw error;
  }
}

/** 写完消息后的公共收尾：更新会话指针 + 双方视图（取消隐藏、发件人已读）。 */
async function afterMessage(
  db: Db,
  input: { threadId: number; senderId: number; messageId: number; now: number },
): Promise<void> {
  await db
    .updateTable("pm_threads")
    .set({ last_message_at: input.now, last_message_id: input.messageId })
    .where("id", "=", input.threadId)
    .execute();

  const thread = await db
    .selectFrom("pm_threads")
    .select(["user_lo", "user_hi"])
    .where("id", "=", input.threadId)
    .executeTakeFirstOrThrow();

  for (const userId of [Number(thread.user_lo), Number(thread.user_hi)]) {
    const isSender = userId === input.senderId;
    await db
      .insertInto("pm_thread_views")
      .values({
        thread_id: input.threadId,
        user_id: userId,
        // 自己发的消息自己是读过的
        last_read_id: isSender ? input.messageId : 0,
        // 新消息把会话重新顶出来（对方之前隐藏过也会恢复）
        hidden_at: null,
        created_at: input.now,
      })
      .onConflict((oc) =>
        oc.columns(["thread_id", "user_id"]).doUpdateSet({
          hidden_at: null,
          ...(isSender ? { last_read_id: input.messageId } : {}),
        }),
      )
      .execute();
  }
}

/** 发私信（首次自动建会话）。 */
export async function sendPm(
  db: Db,
  input: { fromUserId: number; to: string; body: string; now?: number },
): Promise<{ threadId: number; messageId: number }> {
  const now = input.now ?? Date.now();
  const body = normalizeBody(input.body);
  const recipient = await resolveRecipient(db, input.to);

  if (Number(recipient.id) === input.fromUserId) {
    throw badRequest("pm_self", "不能给自己发私信");
  }

  if (await blockedBetween(db, input.fromUserId, Number(recipient.id))) {
    throw forbidden("pm_blocked", "无法向该用户发送私信");
  }

  const { id: threadId, created } = await findOrCreateThread(db, input.fromUserId, Number(recipient.id), now);

  // 已经有会话时允许继续发；新会话要求对方没有关闭收件。
  if (created && !(await acceptPmOf(db, Number(recipient.id)))) {
    // 建了会话又拒发会留下空会话，直接回滚掉。
    await db.deleteFrom("pm_thread_views").where("thread_id", "=", threadId).execute();
    await db.deleteFrom("pm_threads").where("id", "=", threadId).execute();
    throw forbidden("pm_not_accepted", "对方当前不接受私信");
  }

  const inserted = await db
    .insertInto("pm_messages")
    .values({ thread_id: threadId, sender_id: input.fromUserId, body, created_at: now })
    .returning("id")
    .executeTakeFirstOrThrow();
  const messageId = Number(inserted.id);

  await afterMessage(db, { threadId, senderId: input.fromUserId, messageId, now });
  return { threadId, messageId };
}

/** 在已有会话里回复。 */
export async function replyPm(
  db: Db,
  input: { threadId: number; userId: number; body: string; now?: number },
): Promise<{ messageId: number }> {
  const now = input.now ?? Date.now();
  const body = normalizeBody(input.body);

  const thread = await db
    .selectFrom("pm_threads")
    .select(["id", "user_lo", "user_hi"])
    .where("id", "=", input.threadId)
    .executeTakeFirst();
  if (!thread) throw notFound("pm_not_found", "会话不存在");

  const peerId =
    Number(thread.user_lo) === input.userId
      ? Number(thread.user_hi)
      : Number(thread.user_hi) === input.userId
        ? Number(thread.user_lo)
        : null;
  if (peerId === null) throw notFound("pm_not_found", "会话不存在");

  if (await blockedBetween(db, input.userId, peerId)) {
    throw forbidden("pm_blocked", "无法向该用户发送私信");
  }
  // 关掉收件就是一条都不收，包括进行中的对话；要更强的隔离用屏蔽。
  if (!(await acceptPmOf(db, peerId))) {
    throw forbidden("pm_not_accepted", "对方当前不接受私信");
  }

  const inserted = await db
    .insertInto("pm_messages")
    .values({ thread_id: input.threadId, sender_id: input.userId, body, created_at: now })
    .returning("id")
    .executeTakeFirstOrThrow();
  const messageId = Number(inserted.id);

  await afterMessage(db, { threadId: input.threadId, senderId: input.userId, messageId, now });
  return { messageId };
}

/** 我这边隐藏会话；对方不受影响。 */
export async function hideThread(
  db: Db,
  input: { threadId: number; userId: number; now?: number },
): Promise<void> {
  const now = input.now ?? Date.now();
  const thread = await db
    .selectFrom("pm_threads")
    .select(["id", "user_lo", "user_hi"])
    .where("id", "=", input.threadId)
    .executeTakeFirst();
  if (!thread) throw notFound("pm_not_found", "会话不存在");
  if (Number(thread.user_lo) !== input.userId && Number(thread.user_hi) !== input.userId) {
    throw notFound("pm_not_found", "会话不存在");
  }

  await db
    .insertInto("pm_thread_views")
    .values({
      thread_id: input.threadId,
      user_id: input.userId,
      last_read_id: 0,
      hidden_at: now,
      created_at: now,
    })
    .onConflict((oc) =>
      oc.columns(["thread_id", "user_id"]).doUpdateSet({ hidden_at: now }),
    )
    .execute();
}
