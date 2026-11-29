import type { Kysely, Transaction } from "kysely";
import { HttpProblem } from "./problem.js";
import type { Database } from "../db/types.js";

type DbLike = Kysely<Database> | Transaction<Database>;

/** 分区策略优先，其次全局（section_id 为 null）。 */
export async function loadHnrPolicy(db: DbLike, sectionId: number | null) {
  if (sectionId !== null) {
    const bySection = await db
      .selectFrom("hnr_policies")
      .selectAll()
      .where("section_id", "=", sectionId)
      .where("enabled", "=", 1)
      .executeTakeFirst();
    if (bySection) return bySection;
  }

  return db
    .selectFrom("hnr_policies")
    .selectAll()
    .where("section_id", "is", null)
    .where("enabled", "=", 1)
    .executeTakeFirst();
}

/**
 * 计算「下载多少才算欠做种义务」。
 *
 * 两道门槛**都要满足**，因此取两者的较大值：
 * - `include_rate`（百分比，按种子自身大小）：下够 100% 表示必须下完整颗种子；
 * - `min_download`（绝对字节）：小于这个量的种子不追究。
 *
 * 把 `include_rate` 设为 0 等于关掉比例门槛，只看绝对字节；
 * 把 `min_download` 设为 0 等于关掉绝对门槛，只看比例。
 * `include_rate` 超过 100 会被收敛到 100（下得比整颗还多没有意义）。
 */
export function hnrDownloadThreshold(policy: {
  include_rate: number;
  min_download: number;
}, torrentSize: number): number {
  const rate = Math.min(100, Math.max(0, Number(policy.include_rate)));
  const floor = Math.max(0, Number(policy.min_download));
  const byRate = Math.ceil((Math.max(0, torrentSize) * rate) / 100);
  return Math.max(byRate, floor);
}

/** H&R 豁免名单：按用户 id 与按等级 slug，两者**并列**生效（命中任一即豁免）。 */
export type HnrExemptions = { users: number[]; classes: string[] };

/**
 * 解析 `exempt_json`。
 *
 * 只认 `{ "users": number[], "classes": string[] }` 一种形状；
 * 损坏/旧格式/其它形状一律视为空名单 —— 配置读不懂时宁可**不豁免**，
 * 也不要凭空豁免半个站。
 */
export function parseHnrExemptions(raw: string | null | undefined): HnrExemptions {
  const empty: HnrExemptions = { users: [], classes: [] };
  if (!raw) return empty;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return empty;

  const record = parsed as { users?: unknown; classes?: unknown };
  const users = Array.isArray(record.users)
    ? [
        ...new Set(
          record.users
            .map((value) => Number(value))
            .filter((value) => Number.isInteger(value) && value > 0),
        ),
      ]
    : [];
  const classes = Array.isArray(record.classes)
    ? [
        ...new Set(
          record.classes.filter(
            (value): value is string => typeof value === "string" && value.trim().length > 0,
          ),
        ),
      ]
    : [];

  return { users: users.sort((a, b) => a - b), classes };
}

/** 序列化；两个列表都空时存 null，避免留下 `{"users":[],"classes":[]}` 噪声。 */
export function serializeHnrExemptions(exemptions: HnrExemptions): string | null {
  const users = [...new Set(exemptions.users)].sort((a, b) => a - b);
  const classes = [...new Set(exemptions.classes)];
  if (users.length === 0 && classes.length === 0) return null;
  return JSON.stringify({ users, classes });
}

/**
 * 该用户是否豁免 H&R。
 *
 * 三个来源，命中任一即豁免：
 * 1. `classes.exempt_hr`：等级级的全局开关（等级编辑页里勾选）；
 * 2. 策略的 `exempt_classes`：本策略豁免的等级；
 * 3. 策略的 `exempt_users`：本策略豁免的个别用户。
 *
 * 只在「下载量已达门槛、且还没有义务」时调用，不是每次 announce 都查库。
 */
export async function isHnrExempt(
  db: DbLike,
  exemptions: HnrExemptions,
  userId: number,
): Promise<boolean> {
  if (exemptions.users.includes(userId)) return true;

  const user = await db
    .selectFrom("users")
    .leftJoin("classes", "classes.id", "users.class_id")
    .select(["users.class_id as class_id", "classes.slug as class_slug", "classes.exempt_hr as exempt_hr"])
    .where("users.id", "=", userId)
    .executeTakeFirst();

  if (!user) return false;
  if (Number(user.exempt_hr ?? 0) === 1) return true;

  // class_id 为 null 的用户属于默认等级（与登录时 loadClassBySlug(db,"user") 一致）。
  const slug = user.class_slug ?? (user.class_id === null ? "user" : null);
  return slug !== null && exemptions.classes.includes(slug);
}

/**
 * announce 时评估 H&R：
 * - 下载量达到门槛（完成率 与 最小下载量 同时满足）且尚无义务 → 创建 inspecting；
 * - 已有 inspecting → 累加做种时长，达到要求 / 超期时结算。
 */
export async function evaluateHnr(
  db: DbLike,
  input: {
    userId: number;
    torrentId: number;
    sectionId: number | null;
    /** 种子大小，用于按 include_rate 算比例门槛。 */
    torrentSize: number;
    downloaded: number;
    seededSecondsDelta: number;
    isSeeding: boolean;
  },
): Promise<void> {
  const policy = await loadHnrPolicy(db, input.sectionId);
  if (!policy) return;

  const now = Date.now();

  // 豁免只影响「要不要新建义务」；已有义务照常结算，
  // 不因为加了个豁免名单就让历史处罚消失（改配置不追溯）。
  const exemptions = parseHnrExemptions(policy.exempt_json);
  const existing = await db
    .selectFrom("hnr_obligations")
    .selectAll()
    .where("user_id", "=", input.userId)
    .where("torrent_id", "=", input.torrentId)
    .executeTakeFirst();

  if (existing) {
    if (existing.status !== "inspecting") return;

    const seeded = Number(existing.seeded_seconds) + (input.isSeeding ? input.seededSecondsDelta : 0);
    const reached = seeded >= Number(existing.required_seconds);
    const expired = !reached && Number(existing.deadline_at) <= now;
    const status = reached ? "reached" : expired ? "unreached" : "inspecting";

    if (seeded !== Number(existing.seeded_seconds) || status !== existing.status) {
      await db
        .updateTable("hnr_obligations")
        .set({
          seeded_seconds: seeded,
          status,
          resolved_at: status === "inspecting" ? null : now,
        })
        .where("id", "=", existing.id)
        .execute();
    }
    return;
  }

  const threshold = hnrDownloadThreshold(policy, input.torrentSize);
  if (input.downloaded < threshold) return;
  if (await isHnrExempt(db, exemptions, input.userId)) return;

  await db
    .insertInto("hnr_obligations")
    .values({
      user_id: input.userId,
      torrent_id: input.torrentId,
      policy_id: Number(policy.id),
      required_seconds: Number(policy.seed_seconds),
      seeded_seconds: 0,
      deadline_at: now + Number(policy.deadline_days) * 86_400_000,
      status: "inspecting",
      resolved_at: null,
      created_at: now,
    })
    .execute();
}

/** 定时结算：达到做种要求 → reached；超期未达到 → unreached。 */
export async function settleHnr(db: Kysely<Database>): Promise<number> {
  const now = Date.now();
  const rows = await db
    .selectFrom("hnr_obligations")
    .selectAll()
    .where("status", "=", "inspecting")
    .execute();

  let changed = 0;
  for (const row of rows) {
    const reached = Number(row.seeded_seconds) >= Number(row.required_seconds);
    const expired = !reached && Number(row.deadline_at) <= now;
    if (!reached && !expired) continue;

    await db
      .updateTable("hnr_obligations")
      .set({ status: reached ? "reached" : "unreached", resolved_at: now })
      .where("id", "=", row.id)
      .execute();
    changed += 1;
  }

  return changed;
}

/* ============================ 站务运营 ============================ */

/** 读取全部策略（全局 + 各分区），带上分区信息便于展示。 */
export async function listHnrPolicies(
  db: Kysely<Database>,
): Promise<
  {
    id: number;
    section_id: number | null;
    section_slug: string | null;
    section_name: string | null;
    enabled: number;
    include_rate: number;
    min_download: number;
    seed_seconds: number;
    deadline_days: number;
    /** 豁免用户（已解析用户名；用户被删时 username 为 null） */
    exempt_users: { id: number; username: string | null }[];
    /** 豁免等级（已解析等级名；slug 不存在时 name 为 null） */
    exempt_classes: { slug: string; name: string | null }[];
  }[]
> {
  const rows = await db
    .selectFrom("hnr_policies as p")
    .leftJoin("sections as s", "s.id", "p.section_id")
    .select([
      "p.id as id",
      "p.section_id as section_id",
      "s.slug as section_slug",
      "s.name as section_name",
      "p.enabled as enabled",
      "p.include_rate as include_rate",
      "p.min_download as min_download",
      "p.seed_seconds as seed_seconds",
      "p.deadline_days as deadline_days",
      "p.exempt_json as exempt_json",
    ])
    .orderBy("p.section_id", "asc")
    .execute();

  // 一次性把用户名与等级名查出来，避免前端拿一堆裸 id。
  const [users, classes] = await Promise.all([
    db.selectFrom("users").select(["id", "username"]).execute(),
    db.selectFrom("classes").select(["slug", "name"]).execute(),
  ]);
  const usernameOf = new Map(users.map((user) => [Number(user.id), user.username]));
  const classNameOf = new Map(classes.map((row) => [row.slug, row.name]));

  return rows.map((row) => {
    const exemptions = parseHnrExemptions(row.exempt_json ?? null);
    return {
      id: Number(row.id),
      section_id: row.section_id === null ? null : Number(row.section_id),
      section_slug: row.section_slug ?? null,
      section_name: row.section_name ?? null,
      enabled: Number(row.enabled),
      include_rate: Number(row.include_rate),
      min_download: Number(row.min_download),
      seed_seconds: Number(row.seed_seconds),
      deadline_days: Number(row.deadline_days),
      exempt_users: exemptions.users.map((id) => ({ id, username: usernameOf.get(id) ?? null })),
      exempt_classes: exemptions.classes.map((slug) => ({ slug, name: classNameOf.get(slug) ?? null })),
    };
  });
}

/**
 * 保存策略（按分区 upsert）。
 *
 * `sectionSlug` 为 null 表示全局策略。分区不存在时报 404，
 * 不静默创建 —— 分区只能从分区管理里建。
 */
export async function saveHnrPolicy(
  db: Kysely<Database>,
  input: {
    sectionSlug: string | null;
    enabled: boolean;
    includeRate: number;
    minDownload: number;
    seedSeconds: number;
    deadlineDays: number;
    exemptUserIds: number[];
    exemptClassSlugs: string[];
  },
): Promise<{ sectionId: number | null }> {
  let sectionId: number | null = null;
  if (input.sectionSlug !== null) {
    const section = await db
      .selectFrom("sections")
      .select("id")
      .where("slug", "=", input.sectionSlug)
      .executeTakeFirst();
    if (!section) throw new HttpProblem(404, "section_not_found", "分区不存在");
    sectionId = Number(section.id);
  }

  // 豁免名单显式校验：给不存在的 id / slug 就报错，
  // 不静默丢弃 —— 否则运营以为加上了，实际没生效。
  const userIds = [...new Set(input.exemptUserIds)];
  const classSlugs = [...new Set(input.exemptClassSlugs)];

  if (userIds.length > 0) {
    const found = await db
      .selectFrom("users")
      .select("id")
      .where("id", "in", userIds)
      .execute();
    const foundIds = new Set(found.map((row) => Number(row.id)));
    const missing = userIds.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      throw new HttpProblem(400, "exempt_user_not_found", `用户不存在：${missing.join(", ")}`);
    }
  }

  if (classSlugs.length > 0) {
    const found = await db
      .selectFrom("classes")
      .select("slug")
      .where("slug", "in", classSlugs)
      .execute();
    const foundSlugs = new Set(found.map((row) => row.slug));
    const missing = classSlugs.filter((slug) => !foundSlugs.has(slug));
    if (missing.length > 0) {
      throw new HttpProblem(400, "exempt_class_not_found", `等级不存在：${missing.join(", ")}`);
    }
  }

  const values = {
    enabled: input.enabled ? 1 : 0,
    include_rate: Math.min(100, Math.max(0, Math.round(input.includeRate))),
    min_download: input.minDownload,
    seed_seconds: input.seedSeconds,
    deadline_days: input.deadlineDays,
    exempt_json: serializeHnrExemptions({ users: userIds, classes: classSlugs }),
  };

  const existing =
    sectionId === null
      ? await db.selectFrom("hnr_policies").select("id").where("section_id", "is", null).executeTakeFirst()
      : await db.selectFrom("hnr_policies").select("id").where("section_id", "=", sectionId).executeTakeFirst();

  if (existing) {
    await db
      .updateTable("hnr_policies")
      .set(values)
      .where("id", "=", existing.id)
      .execute();
  } else {
    await db
      .insertInto("hnr_policies")
      .values({
        section_id: sectionId,
        enabled: values.enabled,
        include_rate: values.include_rate,
        min_download: values.min_download,
        seed_seconds: values.seed_seconds,
        deadline_days: values.deadline_days,
        exempt_json: values.exempt_json,
        created_at: Date.now(),
      })
      .execute();
  }

  return { sectionId };
}

const OBLIGATION_STATUSES = new Set(["inspecting", "reached", "unreached", "pardoned"]);

export type HnrObligationRow = {
  id: number;
  user_id: number;
  username: string;
  torrent_id: number;
  torrent_name: string;
  section_slug: string | null;
  section_name: string | null;
  required_seconds: number;
  seeded_seconds: number;
  deadline_at: number;
  status: string;
  resolved_at: number | null;
  created_at: number;
  pardon_reason: string | null;
  pardoned_by_name: string | null;
};

/**
 * 站务列表：按状态/用户名/分区筛选，游标分页（id 倒序）。
 *
 * `counts` 不受筛选影响，便于页头显示"待处理 N 条"。
 */
export async function listHnrObligations(
  db: Kysely<Database>,
  filters: {
    status?: string;
    username?: string;
    sectionSlug?: string;
    limit?: number;
    before?: number;
  },
): Promise<{
  items: HnrObligationRow[];
  nextCursor: number | null;
  counts: { inspecting: number; unreached: number; reached: number; pardoned: number };
}> {
  const limit = Math.min(200, Math.max(1, filters.limit ?? 50));

  const base = () =>
    db
      .selectFrom("hnr_obligations as o")
      .innerJoin("users as u", "u.id", "o.user_id")
      .innerJoin("torrents as t", "t.id", "o.torrent_id")
      .leftJoin("sections as s", "s.id", "t.section_id")
      .leftJoin("users as pb", "pb.id", "o.pardoned_by");

  let query = base()
    .select([
      "o.id as id",
      "o.user_id as user_id",
      "u.username as username",
      "o.torrent_id as torrent_id",
      "t.name as torrent_name",
      "s.slug as section_slug",
      "s.name as section_name",
      "o.required_seconds as required_seconds",
      "o.seeded_seconds as seeded_seconds",
      "o.deadline_at as deadline_at",
      "o.status as status",
      "o.resolved_at as resolved_at",
      "o.created_at as created_at",
      "o.pardon_reason as pardon_reason",
      "pb.username as pardoned_by_name",
    ])
    .orderBy("o.id", "desc");

  if (filters.status && OBLIGATION_STATUSES.has(filters.status)) {
    query = query.where("o.status", "=", filters.status);
  }
  if (filters.username) {
    query = query.where("u.username", "=", filters.username.toLowerCase());
  }
  if (filters.sectionSlug) {
    query = query.where("s.slug", "=", filters.sectionSlug);
  }
  if (filters.before !== undefined) {
    query = query.where("o.id", "<", filters.before);
  }

  const rows = await query.limit(limit + 1).execute();
  const page = rows.slice(0, limit);

  const countRows = await db
    .selectFrom("hnr_obligations")
    .select(["status"])
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .groupBy("status")
    .execute();

  const counts = { inspecting: 0, unreached: 0, reached: 0, pardoned: 0 };
  for (const row of countRows) {
    if (row.status in counts) {
      counts[row.status as keyof typeof counts] = Number(row.count);
    }
  }

  return {
    items: page.map((row) => ({
      id: Number(row.id),
      user_id: Number(row.user_id),
      username: row.username,
      torrent_id: Number(row.torrent_id),
      torrent_name: row.torrent_name,
      section_slug: row.section_slug ?? null,
      section_name: row.section_name ?? null,
      required_seconds: Number(row.required_seconds),
      seeded_seconds: Number(row.seeded_seconds),
      deadline_at: Number(row.deadline_at),
      status: row.status,
      resolved_at: row.resolved_at === null ? null : Number(row.resolved_at),
      created_at: Number(row.created_at),
      pardon_reason: row.pardon_reason ?? null,
      pardoned_by_name: row.pardoned_by_name ?? null,
    })),
    nextCursor: rows.length > limit ? Number(page.at(-1)?.id) : null,
    counts,
  };
}
/**
 * 豁免 H&R。
 *
 * 只处理 `inspecting` / `unreached`：`reached` 本来就没处罚，
 * 重复豁免没有意义（返回 skipped，不报错）。
 * 理由必填并写审计 —— 处罚类动作必须可追溯。
 */
export async function pardonHnrObligations(
  db: Kysely<Database>,
  input: { ids: number[]; actorId: number; reason: string; now?: number },
): Promise<{ pardoned: number; skipped: { id: number; reason: string }[] }> {
  const now = input.now ?? Date.now();
  const reason = input.reason.trim();
  if (reason.length < 2) {
    throw new HttpProblem(400, "reason_required", "请填写豁免理由（至少 2 个字）");
  }

  let pardoned = 0;
  const skipped: { id: number; reason: string }[] = [];

  for (const id of input.ids) {
    const row = await db
      .selectFrom("hnr_obligations")
      .select(["id", "status", "user_id", "torrent_id"])
      .where("id", "=", id)
      .executeTakeFirst();

    if (!row) {
      skipped.push({ id, reason: "记录不存在" });
      continue;
    }
    if (row.status === "pardoned") {
      skipped.push({ id, reason: "已豁免" });
      continue;
    }
    if (row.status === "reached") {
      skipped.push({ id, reason: "已达标，无需豁免" });
      continue;
    }

    const changed = await db.transaction().execute(async (trx) => {
      // 条件更新：并发下只有一个请求能把它从旧状态改成 pardoned。
      const updated = await trx
        .updateTable("hnr_obligations")
        .set({
          status: "pardoned",
          resolved_at: now,
          pardoned_by: input.actorId,
          pardon_reason: reason.slice(0, 200),
        })
        .where("id", "=", id)
        .where("status", "in", ["inspecting", "unreached"])
        .executeTakeFirst();

      if (Number(updated?.numUpdatedRows ?? 0) === 0) return false;

      await trx
        .insertInto("audit_logs")
        .values({
          actor_id: input.actorId,
          action: "hnr.pardon",
          target_type: "hnr_obligation",
          target_id: String(id),
          detail_json: JSON.stringify({
            reason,
            user_id: Number(row.user_id),
            torrent_id: Number(row.torrent_id),
          }),
          ip: null,
          created_at: now,
        })
        .execute();

      return true;
    });

    if (changed) pardoned += 1;
    else skipped.push({ id, reason: "状态已变化，未处理" });
  }

  return { pardoned, skipped };
}

/**
 * 撤销豁免：把 `pardoned` 还原成应得的状态。
 *
 * 不需要额外记「豁免前状态」—— 按当前时间重新判定即可，结果唯一且可预测：
 * - 考察期还没过 → 回到 `inspecting`（继续做种仍可达标）；
 * - 已经过考察期 → 直接落 `unreached`（不给"撤销反而重新计时"的机会）。
 *
 * `seeded_seconds` 一直保留，不会因为豁免/撤销而变化，所以判定是准的。
 */
export async function revokeHnrPardon(
  db: Kysely<Database>,
  input: { ids: number[]; actorId: number; reason: string; now?: number },
): Promise<{ revoked: number; skipped: { id: number; reason: string }[] }> {
  const now = input.now ?? Date.now();
  const reason = input.reason.trim();
  if (reason.length < 2) {
    throw new HttpProblem(400, "reason_required", "请填写撤销理由（至少 2 个字）");
  }

  let revoked = 0;
  const skipped: { id: number; reason: string }[] = [];

  for (const id of input.ids) {
    const row = await db
      .selectFrom("hnr_obligations")
      .select(["id", "status", "deadline_at", "user_id", "torrent_id"])
      .where("id", "=", id)
      .executeTakeFirst();

    if (!row) {
      skipped.push({ id, reason: "记录不存在" });
      continue;
    }
    if (row.status !== "pardoned") {
      skipped.push({ id, reason: "该记录未豁免，无需撤销" });
      continue;
    }

    const expired = Number(row.deadline_at) <= now;
    const nextStatus = expired ? "unreached" : "inspecting";

    const changed = await db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable("hnr_obligations")
        .set({
          status: nextStatus,
          resolved_at: expired ? now : null,
          pardoned_by: null,
          pardon_reason: null,
        })
        .where("id", "=", id)
        .where("status", "=", "pardoned")
        .executeTakeFirst();

      if (Number(updated?.numUpdatedRows ?? 0) === 0) return false;

      await trx
        .insertInto("audit_logs")
        .values({
          actor_id: input.actorId,
          action: "hnr.pardon_revoke",
          target_type: "hnr_obligation",
          target_id: String(id),
          detail_json: JSON.stringify({
            reason,
            restored_status: nextStatus,
            user_id: Number(row.user_id),
            torrent_id: Number(row.torrent_id),
          }),
          ip: null,
          created_at: now,
        })
        .execute();

      return true;
    });

    if (changed) revoked += 1;
    else skipped.push({ id, reason: "状态已变化，未处理" });
  }

  return { revoked, skipped };
}

/** 我的 H&R 列表。 */
export async function listMyHnr(
  db: Kysely<Database>,
  userId: number,
): Promise<{
  items: {
    id: number;
    torrent_id: number;
    torrent_name: string;
    required_seconds: number;
    seeded_seconds: number;
    deadline_at: number;
    status: string;
    resolved_at: number | null;
    created_at: number;
  }[];
  activeCount: number;
}> {
  const rows = await db
    .selectFrom("hnr_obligations as o")
    .innerJoin("torrents as t", "t.id", "o.torrent_id")
    .select([
      "o.id as id",
      "o.torrent_id as torrent_id",
      "t.name as torrent_name",
      "o.required_seconds as required_seconds",
      "o.seeded_seconds as seeded_seconds",
      "o.deadline_at as deadline_at",
      "o.status as status",
      "o.resolved_at as resolved_at",
      "o.created_at as created_at",
    ])
    .where("o.user_id", "=", userId)
    .orderBy("o.status", "asc")
    .orderBy("o.deadline_at", "asc")
    .limit(100)
    .execute();

  const items = rows.map((row) => ({
    id: Number(row.id),
    torrent_id: Number(row.torrent_id),
    torrent_name: row.torrent_name,
    required_seconds: Number(row.required_seconds),
    seeded_seconds: Number(row.seeded_seconds),
    deadline_at: Number(row.deadline_at),
    status: row.status,
    resolved_at: row.resolved_at === null ? null : Number(row.resolved_at),
    created_at: Number(row.created_at),
  }));

  return {
    items,
    activeCount: items.filter((item) => item.status === "inspecting" || item.status === "unreached").length,
  };
}
