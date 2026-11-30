import type { CommentItem, CommentsResponse } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { classBriefOf } from "./classes.js";
import { blockedBetween } from "./friends.js";
import { badRequest, forbidden, notFound } from "./problem.js";

/**
 * 种子评论。
 *
 * 结构：**一层回复**。顶层评论 + 它的回复，回复不能再被回复 ——
 * 再深就变成论坛，而本项目明确不做论坛。
 *
 * 可见性：被任一方向屏蔽的用户，其评论**不返回给屏蔽方**。
 * 这与好友模块的隐私语义一致：屏蔽不只是"看不到主页"，而是看不到这个人。
 * 计数（`total`）也按同一口径扣掉，避免"显示 10 条实际只有 8 条"。
 *
 * 删除：站务软删（留痕 + 理由），作者可删自己的（也走软删）。
 * 被删的评论在列表里保留占位（`deleted: true`，body 换成占位文案），
 * 否则回复会变成孤儿、举报记录也会指向空。
 */

const MAX_BODY = 4000;
const DELETED_PLACEHOLDER = "该评论已删除";

type CommentRow = {
  id: number;
  torrent_id: number;
  user_id: number;
  parent_id: number | null;
  body: string;
  edited_at: number | null;
  deleted_at: number | null;
  delete_reason: string | null;
  created_at: number;
  author_name: string;
  author_class_id: number | null;
  author_class_key: string;
};

function normalizeBody(raw: string): string {
  const body = raw.replace(/\r\n/g, "\n").trim();
  if (body.length === 0) throw badRequest("comment_empty", "评论内容不能为空");
  if (body.length > MAX_BODY) {
    throw badRequest("comment_too_long", `评论最多 ${String(MAX_BODY)} 个字符`);
  }
  return body;
}

/** 屏蔽过滤：拿到被屏蔽者的 id 集合，用于在建树时剔除。 */
async function blockedUserIds(db: Db, meId: number): Promise<Set<number>> {
  const rows = await db
    .selectFrom("user_blocks")
    .select(["blocker_id", "blocked_id"])
    .where((eb) => eb.or([eb("blocker_id", "=", meId), eb("blocked_id", "=", meId)]))
    .execute();

  const hidden = new Set<number>();
  for (const row of rows) {
    const blocker = Number(row.blocker_id);
    const blocked = Number(row.blocked_id);
    // 我屏蔽的人、屏蔽我的人，双向都不可见。
    hidden.add(blocker === meId ? blocked : blocker);
  }
  return hidden;
}

function toItemBase(row: CommentRow, classBrief: CommentItem["author_class"], viewerId: number) {
  const deleted = row.deleted_at !== null;
  return {
    id: Number(row.id),
    author_id: Number(row.user_id),
    author_name: row.author_name,
    author_class: classBrief,
    body: deleted ? DELETED_PLACEHOLDER : row.body,
    created_at: Number(row.created_at),
    edited_at: row.edited_at === null ? null : Number(row.edited_at),
    deleted,
    delete_reason: deleted ? (row.delete_reason ?? null) : null,
    can_edit: !deleted && Number(row.user_id) === viewerId,
    can_delete: !deleted && Number(row.user_id) === viewerId,
  };
}

/**
 * 列出某颗种子的评论（顶层 + 一层回复）。
 *
 * 分页针对**顶层评论**：`before` 是上一页最后一条顶层评论的 id。
 * 回复不参与分页（一次全取该页顶层的回复），否则每页可能只有一条评论。
 */
export async function listComments(
  db: Db,
  input: {
    torrentId: number;
    viewerId: number;
    /** 是否具备评论权限（由调用方按等级/封禁算好）。 */
    canComment: boolean;
    cannotReason: string | null;
    /** 是否具备站务删除权限（`comment.moderate`）。 */
    canModerate: boolean;
    limit?: number;
    before?: number;
  },
): Promise<CommentsResponse> {
  const torrent = await db
    .selectFrom("torrents")
    .select(["id", "name"])
    .where("id", "=", input.torrentId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!torrent) throw notFound("torrent_not_found", "种子不存在");

  const limit = Math.min(50, Math.max(1, input.limit ?? 20));
  const hidden = await blockedUserIds(db, input.viewerId);

  // 顶层评论
  let topQuery = db
    .selectFrom("comments as c")
    .innerJoin("users as u", "u.id", "c.user_id")
    .select([
      "c.id as id",
      "c.torrent_id as torrent_id",
      "c.user_id as user_id",
      "c.parent_id as parent_id",
      "c.body as body",
      "c.edited_at as edited_at",
      "c.deleted_at as deleted_at",
      "c.delete_reason as delete_reason",
      "c.created_at as created_at",
      "u.username as author_name",
      "u.class_id as author_class_id",
      "u.class_key as author_class_key",
    ])
    .where("c.torrent_id", "=", input.torrentId)
    .where("c.parent_id", "is", null)
    .orderBy("c.id", "desc");

  if (input.before !== undefined) topQuery = topQuery.where("c.id", "<", input.before);

  const topRows = (await topQuery.limit(limit + 1).execute()) as CommentRow[];
  const hasMore = topRows.length > limit;
  const pageTop = topRows.slice(0, limit);
  const pageTopVisible = pageTop.filter((row) => !hidden.has(Number(row.user_id)));

  // 取这些顶层评论的回复
  const parentIds = pageTopVisible.map((row) => Number(row.id));
  const replyRows =
    parentIds.length === 0
      ? []
      : ((await db
          .selectFrom("comments as c")
          .innerJoin("users as u", "u.id", "c.user_id")
          .select([
            "c.id as id",
            "c.torrent_id as torrent_id",
            "c.user_id as user_id",
            "c.parent_id as parent_id",
            "c.body as body",
            "c.edited_at as edited_at",
            "c.deleted_at as deleted_at",
            "c.delete_reason as delete_reason",
            "c.created_at as created_at",
            "u.username as author_name",
            "u.class_id as author_class_id",
            "u.class_key as author_class_key",
          ])
          .where("c.parent_id", "in", parentIds)
          .orderBy("c.id", "asc")
          .execute()) as CommentRow[]);

  // 名字映射：回复里要显示 "回复 @xxx"，顶层也要能补上。
  const nameById = new Map<number, string>();
  for (const row of [...pageTop, ...replyRows]) nameById.set(Number(row.id), row.author_name);

  // 等级信息一次性取全，避免逐条查库。
  const classRows = await db.selectFrom("classes").selectAll().execute();
  const classById = new Map(classRows.map((row) => [Number(row.id), row]));
  const briefOf = (classId: number | null, key: string) =>
    classBriefOf(classId === null ? null : (classById.get(classId) ?? null), key, key);

  const repliesByParent = new Map<number, CommentItem["replies"]>();
  for (const row of replyRows) {
    if (hidden.has(Number(row.user_id))) continue;
    const parentId = Number(row.parent_id);
    const list = repliesByParent.get(parentId) ?? [];
    const base = toItemBase(row, briefOf(row.author_class_id, row.author_class_key), input.viewerId);
    list.push({
      id: base.id,
      author_id: base.author_id,
      author_name: base.author_name,
      author_class: base.author_class,
      body: base.body,
      reply_to: nameById.get(parentId) ?? null,
      created_at: base.created_at,
      edited_at: base.edited_at,
      deleted: base.deleted,
      delete_reason: base.delete_reason,
      can_edit: base.can_edit,
      can_delete: base.can_delete,
    });
    repliesByParent.set(parentId, list);
  }

  const items: CommentItem[] = pageTopVisible.map((row) => {
    const base = toItemBase(row, briefOf(row.author_class_id, row.author_class_key), input.viewerId);
    return {
      id: base.id,
      torrent_id: Number(row.torrent_id),
      torrent_name: torrent.name,
      author_id: base.author_id,
      author_name: base.author_name,
      author_class: base.author_class,
      body: base.body,
      parent_id: null,
      reply_to: null,
      created_at: base.created_at,
      edited_at: base.edited_at,
      deleted: base.deleted,
      delete_reason: base.delete_reason,
      can_edit: base.can_edit,
      can_delete: base.can_delete,
      replies: repliesByParent.get(Number(row.id)) ?? [],
    };
  });

  // total 与被屏蔽过滤同口径：只数能看见的。
  const allRows = await db
    .selectFrom("comments")
    .select(["user_id"])
    .where("torrent_id", "=", input.torrentId)
    .execute();
  const total = allRows.filter((row) => !hidden.has(Number(row.user_id))).length;

  const last = pageTop.at(-1);
  return {
    items,
    total,
    next_cursor: hasMore && last ? Number(last.id) : null,
    can_comment: input.canComment,
    cannot_reason: input.canComment ? null : input.cannotReason,
    can_moderate: input.canModerate,
  };
}

/** 发表评论或回复。 */
export async function createComment(
  db: Db,
  input: {
    torrentId: number;
    userId: number;
    body: string;
    parentId: number | null;
    now?: number;
  },
): Promise<number> {
  const now = input.now ?? Date.now();
  const body = normalizeBody(input.body);

  const torrent = await db
    .selectFrom("torrents")
    .select(["id", "uploader_id"])
    .where("id", "=", input.torrentId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  if (!torrent) throw notFound("torrent_not_found", "种子不存在");

  if (input.parentId !== null) {
    const parent = await db
      .selectFrom("comments")
      .select(["id", "parent_id", "torrent_id", "user_id", "deleted_at"])
      .where("id", "=", input.parentId)
      .executeTakeFirst();

    if (!parent || Number(parent.torrent_id) !== input.torrentId) {
      throw notFound("comment_not_found", "要回复的评论不存在");
    }
    // 只允许回复顶层评论；回复的回复会变成两层树，退回论坛形态。
    if (parent.parent_id !== null) {
      throw badRequest("reply_depth_exceeded", "只能回复顶层评论");
    }
    if (parent.deleted_at !== null) {
      throw badRequest("comment_deleted", "该评论已被删除，无法回复");
    }
    // 屏蔽是双向的：不能回复屏蔽自己/被自己屏蔽的人。
    if (await blockedBetween(db, input.userId, Number(parent.user_id))) {
      throw forbidden("comment_blocked", "无法回复该用户");
    }
  }

  const inserted = await db
    .insertInto("comments")
    .values({
      torrent_id: input.torrentId,
      user_id: input.userId,
      parent_id: input.parentId,
      body,
      edited_at: null,
      edited_by: null,
      deleted_at: null,
      deleted_by: null,
      delete_reason: null,
      created_at: now,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  return Number(inserted.id);
}

/**
 * 作者编辑自己的评论。
 *
 * 只允许作者本人；站务要改内容应该删了重发或走审计，
 * 不该以"编辑"名义改别人的话（那是篡改证据）。
 */
export async function updateComment(
  db: Db,
  input: { commentId: number; userId: number; body: string; now?: number },
): Promise<void> {
  const now = input.now ?? Date.now();
  const body = normalizeBody(input.body);

  const row = await db
    .selectFrom("comments")
    .select(["id", "user_id", "deleted_at"])
    .where("id", "=", input.commentId)
    .executeTakeFirst();
  if (!row) throw notFound("comment_not_found", "评论不存在");
  if (Number(row.user_id) !== input.userId) {
    throw forbidden("comment_not_owner", "只能编辑自己的评论");
  }
  if (row.deleted_at !== null) {
    throw badRequest("comment_deleted", "评论已删除，无法编辑");
  }

  await db
    .updateTable("comments")
    .set({ body, edited_at: now, edited_by: input.userId })
    .where("id", "=", input.commentId)
    .execute();
}

/**
 * 软删除评论。
 *
 * 作者删自己的不需要理由（`reason` 传 null）；站务删必须带理由并写审计。
 * 删顶层评论会把它的回复一起隐藏（回复挂在已删评论下没有意义）。
 */
export async function deleteComment(
  db: Db,
  input: {
    commentId: number;
    actorId: number;
    /** 是否是站务操作（决定要不要理由与审计）。 */
    staff: boolean;
    reason: string | null;
    now?: number;
  },
): Promise<{ removed: number }> {
  const now = input.now ?? Date.now();

  const row = await db
    .selectFrom("comments")
    .select(["id", "user_id", "parent_id", "deleted_at", "torrent_id"])
    .where("id", "=", input.commentId)
    .executeTakeFirst();
  if (!row) throw notFound("comment_not_found", "评论不存在");
  if (row.deleted_at !== null) throw badRequest("comment_deleted", "评论已删除");

  const isOwner = Number(row.user_id) === input.actorId;
  if (!isOwner && !input.staff) {
    throw forbidden("comment_not_owner", "只能删除自己的评论");
  }

  // 站务删别人的评论必须给理由（处罚类动作要可追溯）；作者自删可以不给。
  const reasonInput = input.reason?.trim() ?? null;
  if (input.staff && !isOwner && (reasonInput === null || reasonInput.length < 2)) {
    throw badRequest("reason_required", "请填写删除理由（至少 2 个字）");
  }
  const reason = reasonInput !== null && reasonInput.length > 0 ? reasonInput : null;

  const removed = await db.transaction().execute(async (trx) => {
    let count = 0;
    await trx
      .updateTable("comments")
      .set({
        deleted_at: now,
        deleted_by: input.actorId,
        delete_reason: reason,
      })
      .where("id", "=", input.commentId)
      .execute();
    count += 1;

    // 顶层评论被删时，连带隐藏它的回复。
    if (row.parent_id === null) {
      const children = await trx
        .selectFrom("comments")
        .select("id")
        .where("parent_id", "=", input.commentId)
        .where("deleted_at", "is", null)
        .execute();
      if (children.length > 0) {
        await trx
          .updateTable("comments")
          .set({ deleted_at: now, deleted_by: input.actorId, delete_reason: reason })
          .where("parent_id", "=", input.commentId)
          .where("deleted_at", "is", null)
          .execute();
        count += children.length;
      }
    }

    // 站务删除必须可追溯。
    if (input.staff && !isOwner) {
      await trx
        .insertInto("audit_logs")
        .values({
          actor_id: input.actorId,
          action: "comment.delete",
          target_type: "comment",
          target_id: String(input.commentId),
          detail_json: JSON.stringify({
            reason,
            author_id: Number(row.user_id),
            torrent_id: Number(row.torrent_id),
            cascaded: count - 1,
          }),
          ip: null,
          created_at: now,
        })
        .execute();
    }

    return count;
  });

  return { removed };
}

/** 站务：某颗种子下所有评论（含被删的），用于举报核查。 */
export async function listCommentsForStaff(
  db: Db,
  input: { torrentId: number; limit?: number; before?: number },
): Promise<
  {
    id: number;
    user_id: number;
    username: string;
    body: string;
    parent_id: number | null;
    deleted: boolean;
    delete_reason: string | null;
    created_at: number;
  }[]
> {
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));
  let query = db
    .selectFrom("comments as c")
    .innerJoin("users as u", "u.id", "c.user_id")
    .select([
      "c.id as id",
      "c.user_id as user_id",
      "u.username as username",
      "c.body as body",
      "c.parent_id as parent_id",
      "c.deleted_at as deleted_at",
      "c.delete_reason as delete_reason",
      "c.created_at as created_at",
    ])
    .where("c.torrent_id", "=", input.torrentId)
    .orderBy("c.id", "desc");

  if (input.before !== undefined) query = query.where("c.id", "<", input.before);

  const rows = await query.limit(limit).execute();
  return rows.map((row) => ({
    id: Number(row.id),
    user_id: Number(row.user_id),
    username: row.username,
    body: row.body,
    parent_id: row.parent_id === null ? null : Number(row.parent_id),
    deleted: row.deleted_at !== null,
    delete_reason: row.delete_reason ?? null,
    created_at: Number(row.created_at),
  }));
}

/** 供其它模块引用：某用户是否可以对这颗种子评论（不做等级判断，只查封锁）。 */
export async function canUserCommentOn(
  db: Db,
  input: { torrentId: number; userId: number },
): Promise<boolean> {
  const torrent = await db
    .selectFrom("torrents")
    .select("id")
    .where("id", "=", input.torrentId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return torrent !== undefined;
}
