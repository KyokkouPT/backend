import type { BlockedEntry, FriendEntry, FriendshipStatus } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { classBriefOf, loadClassById } from "../lib/classes.js";
import { HttpProblem } from "../lib/problem.js";

/**
 * 好友与屏蔽。
 *
 * 语义约定（刻意保持简单、可预期）：
 * - 好友关系用**一行**表示（requester/addressee + pending/accepted），
 *   不做双向各存一行：双向写会在并发下留下半条关系。
 * - 屏蔽是单向的；屏蔽时顺带删除好友关系与待处理申请。
 * - 被任意一方屏蔽时，双方在对方视角下"不存在"（主页 404、不能互加好友）。
 *   这是隐私语义，不是"隐藏按钮"。
 */

/** 存在任一方对另一方的屏蔽时返回 true。 */
export async function blockedBetween(
  db: Db,
  a: number,
  b: number,
): Promise<boolean> {
  const row = await db
    .selectFrom("user_blocks")
    .select("id")
    .where((eb) =>
      eb.or([
        eb.and([eb("blocker_id", "=", a), eb("blocked_id", "=", b)]),
        eb.and([eb("blocker_id", "=", b), eb("blocked_id", "=", a)]),
      ]),
    )
    .executeTakeFirst();
  return row !== undefined;
}

/** 我是否屏蔽了对方。 */
async function iBlocked(db: Db, meId: number, otherId: number): Promise<boolean> {
  const row = await db
    .selectFrom("user_blocks")
    .select("id")
    .where("blocker_id", "=", meId)
    .where("blocked_id", "=", otherId)
    .executeTakeFirst();
  return row !== undefined;
}

/** 查询两人之间的关系状态。 */
export async function friendshipBetween(
  db: Db,
  meId: number,
  otherId: number,
): Promise<FriendshipStatus> {
  if (meId === otherId) return "none";

  if (await iBlocked(db, meId, otherId)) return "blocked_by_me";

  const theirBlock = await db
    .selectFrom("user_blocks")
    .select("id")
    .where("blocker_id", "=", otherId)
    .where("blocked_id", "=", meId)
    .executeTakeFirst();
  if (theirBlock) return "blocked_me";

  const row = await db
    .selectFrom("friendships")
    .select(["requester_id", "addressee_id", "status"])
    .where((eb) =>
      eb.or([
        eb.and([eb("requester_id", "=", meId), eb("addressee_id", "=", otherId)]),
        eb.and([eb("requester_id", "=", otherId), eb("addressee_id", "=", meId)]),
      ]),
    )
    .executeTakeFirst();

  if (!row) return "none";
  if (row.status === "accepted") return "friends";
  return Number(row.requester_id) === meId ? "pending_out" : "pending_in";
}

/** 目标用户必须存在且为 active。 */
async function requireActiveUser(
  db: Db,
  username: string,
): Promise<{ id: number; username: string }> {
  const row = await db
    .selectFrom("users")
    .select(["id", "username", "status"])
    .where("username", "=", username)
    .executeTakeFirst();

  // 被屏蔽的账号对外表现为不存在，避免泄露"被拉黑"这一事实。
  if (!row || row.status !== "active") {
    throw new HttpProblem(404, "user_not_found", "用户不存在");
  }
  return { id: Number(row.id), username: row.username };
}

/** 解析目标用户并做通用校验（不能是自己、不能处于屏蔽关系）。 */
async function resolveTarget(
  db: Db,
  meId: number,
  username: string,
): Promise<{ id: number; username: string }> {
  const target = await requireActiveUser(db, username);
  if (target.id === meId) {
    throw new HttpProblem(400, "cannot_target_self", "不能对自己执行该操作");
  }
  if (await blockedBetween(db, meId, target.id)) {
    // 不区分"我屏蔽了对方"与"对方屏蔽了我"，避免反向推断。
    throw new HttpProblem(409, "user_unavailable", "当前无法与该用户建立关系");
  }
  return target;
}

/** 发送好友申请。 */
export async function sendFriendRequest(
  db: Db,
  meId: number,
  username: string,
  now = Date.now(),
): Promise<FriendshipStatus> {
  const target = await resolveTarget(db, meId, username);
  const status = await friendshipBetween(db, meId, target.id);

  if (status === "friends") {
    throw new HttpProblem(409, "already_friends", "你们已经是好友");
  }
  if (status === "pending_out") {
    throw new HttpProblem(409, "request_exists", "申请已发出，等待对方确认");
  }
  if (status === "pending_in") {
    // 不自动接受：让用户明确去申请列表点确认。
    throw new HttpProblem(409, "request_incoming", "对方已向你发送申请，请在好友申请中确认");
  }

  try {
    await db
      .insertInto("friendships")
      .values({
        requester_id: meId,
        addressee_id: target.id,
        status: "pending",
        created_at: now,
        responded_at: null,
      })
      .execute();
  } catch (error) {
    // 并发重复申请：唯一索引兜底，按"已发出"处理。
    const message = error instanceof Error ? error.message : String(error);
    if (!/unique|duplicate/i.test(message)) throw error;
    throw new HttpProblem(409, "request_exists", "申请已发出，等待对方确认");
  }

  return "pending_out";
}

/** 接受好友申请（只有收到申请的一方能接受）。 */
export async function acceptFriendRequest(
  db: Db,
  meId: number,
  username: string,
  now = Date.now(),
): Promise<FriendshipStatus> {
  const target = await requireActiveUser(db, username);
  if (target.id === meId) {
    throw new HttpProblem(400, "cannot_target_self", "不能对自己执行该操作");
  }

  const row = await db
    .selectFrom("friendships")
    .select(["id", "status"])
    .where("requester_id", "=", target.id)
    .where("addressee_id", "=", meId)
    .executeTakeFirst();

  if (!row) throw new HttpProblem(404, "request_not_found", "没有来自该用户的申请");
  if (row.status === "accepted") return "friends";

  await db
    .updateTable("friendships")
    .set({ status: "accepted", responded_at: now })
    .where("id", "=", row.id)
    .execute();

  return "friends";
}

/**
 * 解除关系：删除好友、取消已发出的申请，或拒绝收到的申请。
 *
 * 三种场景共用同一个入口，因为对用户来说都是"不再有这个关系"。
 * 不存在关系时幂等返回。
 */
export async function removeFriendship(
  db: Db,
  meId: number,
  username: string,
): Promise<void> {
  const target = await requireActiveUser(db, username);

  await db
    .deleteFrom("friendships")
    .where((eb) =>
      eb.or([
        eb.and([eb("requester_id", "=", meId), eb("addressee_id", "=", target.id)]),
        eb.and([eb("requester_id", "=", target.id), eb("addressee_id", "=", meId)]),
      ]),
    )
    .execute();
}

/** 屏蔽用户：同时删除两边的好友关系与申请。 */
export async function blockUser(
  db: Db,
  meId: number,
  username: string,
  now = Date.now(),
): Promise<void> {
  const target = await requireActiveUser(db, username);
  if (target.id === meId) {
    throw new HttpProblem(400, "cannot_target_self", "不能屏蔽自己");
  }

  await db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom("user_blocks")
      .select("id")
      .where("blocker_id", "=", meId)
      .where("blocked_id", "=", target.id)
      .executeTakeFirst();

    if (!existing) {
      await trx
        .insertInto("user_blocks")
        .values({ blocker_id: meId, blocked_id: target.id, created_at: now })
        .execute();
    }

    // 屏蔽意味着关系终止：好友与待处理申请一并清除。
    await trx
      .deleteFrom("friendships")
      .where((eb) =>
        eb.or([
          eb.and([eb("requester_id", "=", meId), eb("addressee_id", "=", target.id)]),
          eb.and([eb("requester_id", "=", target.id), eb("addressee_id", "=", meId)]),
        ]),
      )
      .execute();
  });
}

/** 解除屏蔽。幂等。 */
export async function unblockUser(db: Db, meId: number, username: string): Promise<void> {
  const target = await requireActiveUser(db, username);
  await db
    .deleteFrom("user_blocks")
    .where("blocker_id", "=", meId)
    .where("blocked_id", "=", target.id)
    .execute();
}

/** 批量把用户行补成对外结构（含等级）。 */
async function toEntries(
  db: Db,
  rows: { id: number; username: string; class_id: number | null; class_key: string; created_at: number; accepted_at: number | null }[],
): Promise<FriendEntry[]> {
  if (rows.length === 0) return [];

  const classRows = await db.selectFrom("classes").selectAll().execute();
  const byId = new Map(classRows.map((row) => [Number(row.id), row]));

  return rows.map((row) => {
    const classRow = row.class_id === null ? null : (byId.get(Number(row.class_id)) ?? null);
    return {
      id: Number(row.id),
      name: row.username,
      class_key: classRow?.slug ?? row.class_key,
      class: classBriefOf(classRow, row.class_key, row.class_key),
      created_at: Number(row.created_at),
      accepted_at: row.accepted_at === null ? null : Number(row.accepted_at),
    };
  });
}

/** 好友/申请一行的查询字段。 */
const ENTRY_SELECT = [
  "u.id as id",
  "u.username as username",
  "u.class_id as class_id",
  "u.class_key as class_key",
  "f.created_at as created_at",
  "f.responded_at as accepted_at",
] as const;

/** 我的好友、收到的申请、发出的申请、黑名单。 */
export async function listRelations(
  db: Db,
  meId: number,
): Promise<{
  friends: FriendEntry[];
  incoming: FriendEntry[];
  outgoing: FriendEntry[];
  blocked: BlockedEntry[];
}> {
  // 好友关系只存一行，所以"我的好友"要从两个方向查再合并。
  const [
    acceptedAsRequester,
    acceptedAsAddressee,
    pendingIncoming,
    pendingOutgoing,
    blockRows,
  ] = await Promise.all([
    db
      .selectFrom("friendships as f")
      .innerJoin("users as u", "u.id", "f.addressee_id")
      .select(ENTRY_SELECT)
      .where("f.requester_id", "=", meId)
      .where("f.status", "=", "accepted")
      .orderBy("f.responded_at", "desc")
      .execute(),
    db
      .selectFrom("friendships as f")
      .innerJoin("users as u", "u.id", "f.requester_id")
      .select(ENTRY_SELECT)
      .where("f.addressee_id", "=", meId)
      .where("f.status", "=", "accepted")
      .orderBy("f.responded_at", "desc")
      .execute(),
    // 别人向我发出、等我确认
    db
      .selectFrom("friendships as f")
      .innerJoin("users as u", "u.id", "f.requester_id")
      .select(ENTRY_SELECT)
      .where("f.addressee_id", "=", meId)
      .where("f.status", "=", "pending")
      .orderBy("f.created_at", "desc")
      .execute(),
    // 我发出、等别人确认
    db
      .selectFrom("friendships as f")
      .innerJoin("users as u", "u.id", "f.addressee_id")
      .select(ENTRY_SELECT)
      .where("f.requester_id", "=", meId)
      .where("f.status", "=", "pending")
      .orderBy("f.created_at", "desc")
      .execute(),
    db
      .selectFrom("user_blocks as b")
      .innerJoin("users as u", "u.id", "b.blocked_id")
      .select(["u.id as id", "u.username as username", "b.created_at as blocked_at"])
      .where("b.blocker_id", "=", meId)
      .orderBy("b.created_at", "desc")
      .execute(),
  ]);

  const [asRequester, asAddressee, incoming, outgoing] = await Promise.all([
    toEntries(db, acceptedAsRequester),
    toEntries(db, acceptedAsAddressee),
    toEntries(db, pendingIncoming),
    toEntries(db, pendingOutgoing),
  ]);

  // 同一个好友可能两个方向都有历史行，合并去重。
  const seen = new Set<number>();
  const friends = [...asRequester, ...asAddressee].filter((entry) => {
    if (seen.has(entry.id)) return false;
    seen.add(entry.id);
    return true;
  });

  return {
    friends,
    incoming,
    outgoing,
    blocked: blockRows.map((row) => ({
      id: Number(row.id),
      name: row.username,
      blocked_at: Number(row.blocked_at),
    })),
  };
}
