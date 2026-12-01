import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Kysely } from "kysely";
import type { Database } from "../db/types.js";
import { hashPassword } from "../auth/password.js";
import { parseTorrent } from "./bencode.js";
import { randomBytes } from "node:crypto";

/**
 * NexusPHP → KyokkouPT 导入。
 *
 * 三个必须先说清楚的事实：
 *
 * 1. **密码不能转换**。NexusPHP 是 `sha256(secret + sha256(password))`，我们是 scrypt。
 *    所以旧哈希进城 `legacy_passwords`，用户第一次成功登录时自动升级成 scrypt。
 * 2. **`.torrent` 文件必须存在**。NexusPHP 只存 `filename`，文件在 `torrents/` 目录；
 *    没有文件就**无法重建**（info_hash 是文件内容的函数，重建会变 hash，
 *    所有客户端的现有任务会失效）。缺文件的种子会被跳过并写进报告。
 * 3. **id 会变**。所有引用都靠映射表换算，导入后不要拿旧 id 去对。
 *
 * 幂等性：按唯一键判重（用户名 / info_hash / (user_id, torrent_id)），
 * 重复导入只补缺、不覆盖已有数据 —— 这一点很重要，因为迁移往往要跑好几轮。
 */

export type NexusUserRow = {
  id: number;
  username: string;
  email: string;
  passhash: string;
  secret: Buffer | string | null;
  class: number;
  status: string;
  enabled: string;
  uploaded: number;
  downloaded: number;
  seedtime: number;
  added: string | null;
  last_access: string | null;
  ip: string;
};

export type NexusTorrentRow = {
  id: number;
  info_hash: Buffer | string;
  name: string;
  filename: string;
  save_as: string;
  descr: string | null;
  category: number;
  size: number;
  added: string | null;
  owner: number;
  seeders: number;
  leechers: number;
  times_completed: number;
  visible: string;
  banned: string;
  anonymous: string;
};

export type NexusSnatchRow = {
  torrentid: number;
  userid: number;
  uploaded: number;
  downloaded: number;
  seedtime: number;
  completedat: string | null;
};

export type ImportOptions = {
  /** NexusPHP 的 torrents/ 目录；没有就无法导入种子。 */
  torrentsDir: string | null;
  /** 不写库，只出报告。 */
  dryRun: boolean;
  /** 未映射分类的落点（我们这边的 section slug / category slug）。 */
  defaultSectionSlug: string;
  defaultCategorySlug: string;
  /** NexusPHP class 数字 → 我们的等级 slug；未命中用 defaultClassSlug。 */
  classMap: Record<number, string>;
  defaultClassSlug: string;
  /** 分类映射：NexusPHP category id → { section, category }；未命中用 default*。 */
  categoryMap: Record<number, { section: string; category: string }>;
  limit?: number;
};

export type ImportReport = {
  users: { imported: number; skipped: number; legacyPasswords: number };
  torrents: { imported: number; skipped: number; missingFile: number; duplicate: number };
  snatches: { imported: number; skipped: number };
  /** 跳过原因汇总，便于人工核对。 */
  problems: string[];
};

function toHex(value: Buffer | string | null): string {
  if (value === null) return "";
  if (Buffer.isBuffer(value)) return value.toString("hex");
  // mysql2 可能把 BINARY 返回成字符串；能当 hex 用就当 hex。
  return /^[0-9a-fA-F]*$/.test(value) ? value.toLowerCase() : Buffer.from(value, "binary").toString("hex");
}

function infoHashHex(value: Buffer | string | null): string {
  if (value === null) return "";
  if (Buffer.isBuffer(value)) return value.toString("hex");
  // 有些导出把 info_hash 存成 40 位 hex 字符串。
  if (/^[0-9a-fA-F]{40}$/.test(value)) return value.toLowerCase();
  return Buffer.from(value, "binary").toString("hex");
}

function epoch(value: string | null): number {
  if (!value) return Date.now();
  const ms = Date.parse(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  return Number.isFinite(ms) ? ms : Date.now();
}

/** NexusPHP 的 status/enabled 组合 → 我们的状态。 */
function mapStatus(row: NexusUserRow): "active" | "banned" | "pending" {
  if (row.enabled !== "yes") return "banned";
  if (row.status === "pending") return "pending";
  return "active";
}

/**
 * 读 NexusPHP 源库。
 *
 * 直接用裸 SQL 而不是 Kysely 类型：源库结构随版本变化，
 * 强类型只会逼着我们写一堆 `as any`，不如显式列出要读的列。
 */
export async function readNexusUsers(source: Kysely<unknown>, limit?: number): Promise<NexusUserRow[]> {
  const query = source.selectFrom("users" as never).select([
    "id",
    "username",
    "email",
    "passhash",
    "secret",
    "class",
    "status",
    "enabled",
    "uploaded",
    "downloaded",
    "seedtime",
    "added",
    "last_access",
    "ip",
  ] as never);
  const rows = await (limit ? query.limit(limit) : query).execute();
  return rows as unknown as NexusUserRow[];
}

export async function importFromNexusPhp(
  source: Kysely<unknown>,
  target: Kysely<Database>,
  options: ImportOptions,
): Promise<ImportReport> {
  const report: ImportReport = {
    users: { imported: 0, skipped: 0, legacyPasswords: 0 },
    torrents: { imported: 0, skipped: 0, missingFile: 0, duplicate: 0 },
    snatches: { imported: 0, skipped: 0 },
    problems: [],
  };

  const classes = await target.selectFrom("classes").select(["id", "slug"]).execute();
  const classBySlug = new Map(classes.map((row) => [row.slug, Number(row.id)]));
  const sections = await target.selectFrom("sections").select(["id", "slug"]).execute();
  const categories = await target
    .selectFrom("categories")
    .select(["id", "slug", "section_id"])
    .execute();

  const defaultClassId =
    classBySlug.get(options.defaultClassSlug) ?? classBySlug.get("user") ?? Number(classes[0]?.id ?? 1);

  const resolveTarget = (nexusCategory: number): { sectionId: number; categoryId: number } | null => {
    const mapped = options.categoryMap[nexusCategory];
    const sectionSlug = mapped?.section ?? options.defaultSectionSlug;
    const categorySlug = mapped?.category ?? options.defaultCategorySlug;

    const section = sections.find((row) => row.slug === sectionSlug);
    const category = categories.find(
      (row) => row.slug === categorySlug && (section ? Number(row.section_id) === Number(section.id) : true),
    );
    if (!section || !category) return null;
    return { sectionId: Number(section.id), categoryId: Number(category.id) };
  };

  // 先校验兜底分类存在；不存在就直接失败，不要导入一半。
  const fallback = resolveTarget(Number.NaN);
  if (!fallback) {
    throw new Error(
      `兜底分类不存在：section=${options.defaultSectionSlug} category=${options.defaultCategorySlug}。` +
        "请先在后台创建，或用 --default-section/--default-category 指定。",
    );
  }

  /* ---------------- 用户 ---------------- */
  const users = await readNexusUsers(source, options.limit);
  const userIdMap = new Map<number, number>();

  for (const row of users) {
    const username = String(row.username ?? "").trim().toLowerCase();
    if (!username) {
      report.users.skipped += 1;
      report.problems.push(`user id=${String(row.id)} 用户名为空，跳过`);
      continue;
    }

    const existing = await target
      .selectFrom("users")
      .select("id")
      .where("username", "=", username)
      .executeTakeFirst();
    if (existing) {
      userIdMap.set(Number(row.id), Number(existing.id));
      report.users.skipped += 1;
      continue;
    }

    const classSlug = options.classMap[Number(row.class)] ?? options.defaultClassSlug;
    const classId = classBySlug.get(classSlug) ?? defaultClassId;
    const passkey = randomBytes(16).toString("hex");
    // 占位哈希：scrypt 永远匹配不上，登录时由 legacy_passwords 兜底。
    const placeholder = await hashPassword(randomBytes(24).toString("hex"));

    if (options.dryRun) {
      report.users.imported += 1;
      userIdMap.set(Number(row.id), -1);
      continue;
    }

    const inserted = await target
      .insertInto("users")
      .values({
        username,
        email: String(row.email ?? "").trim().toLowerCase() || `${username}@import.invalid`,
        email_verified_at: epoch(row.added),
        password_hash: placeholder,
        passkey,
        role: "user",
        class_key: classSlug,
        class_id: classId,
        status: mapStatus(row),
        uploaded: Number(row.uploaded ?? 0),
        downloaded: Number(row.downloaded ?? 0),
        raw_uploaded: Number(row.uploaded ?? 0),
        raw_downloaded: Number(row.downloaded ?? 0),
        bonus: 0,
        seed_points: 0,
        seedtime: Number(row.seedtime ?? 0),
        invited_by: null,
        created_at: epoch(row.added),
        last_seen_at: row.last_access ? epoch(row.last_access) : null,
        warnings: 0,
        invite_balance: 0,
        max_class_once: 1,
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    const newId = Number(inserted.id);
    userIdMap.set(Number(row.id), newId);
    report.users.imported += 1;

    if (row.passhash && String(row.passhash).trim().length > 0) {
      const secretHex = toHex(row.secret);
      // NexusPHP 现行是 sha256(secret + sha256(pw))，老的 md5 形式长度是 32。
      const scheme = String(row.passhash).length === 64 ? "nexusphp-sha256" : "nexusphp-md5";
      await target
        .insertInto("legacy_passwords")
        .values({
          user_id: newId,
          scheme,
          secret_hex: secretHex,
          passhash: String(row.passhash).trim(),
          created_at: Date.now(),
        })
        .execute();
      report.users.legacyPasswords += 1;
    }
  }

  /* ---------------- 种子 ---------------- */
  const torrentQuery = source.selectFrom("torrents" as never).select([
    "id",
    "info_hash",
    "name",
    "filename",
    "save_as",
    "descr",
    "category",
    "size",
    "added",
    "owner",
    "seeders",
    "leechers",
    "times_completed",
    "visible",
    "banned",
    "anonymous",
  ] as never);
  const torrents = (await (options.limit ? torrentQuery.limit(options.limit) : torrentQuery).execute()) as unknown as NexusTorrentRow[];
  const torrentIdMap = new Map<number, number>();

  for (const row of torrents) {
    const hash = infoHashHex(row.info_hash);
    if (hash.length !== 40) {
      report.torrents.skipped += 1;
      report.problems.push(`torrent id=${String(row.id)} info_hash 非法，跳过`);
      continue;
    }

    const duplicate = await target
      .selectFrom("torrents")
      .select("id")
      .where("info_hash", "=", hash)
      .executeTakeFirst();
    if (duplicate) {
      torrentIdMap.set(Number(row.id), Number(duplicate.id));
      report.torrents.duplicate += 1;
      continue;
    }

    // 没有 .torrent 文件就无法导入：info_hash 是文件内容的函数，不能重建。
    let blob: Buffer | null = null;
    if (options.torrentsDir) {
      const filename = String(row.filename ?? "").trim();
      if (filename) {
        try {
          blob = await readFile(join(options.torrentsDir, filename));
        } catch {
          blob = null;
        }
      }
    }
    if (!blob) {
      report.torrents.skipped += 1;
      report.torrents.missingFile += 1;
      report.problems.push(
        `torrent id=${String(row.id)} 缺少 .torrent 文件（filename=${String(row.filename ?? "")}），跳过`,
      );
      continue;
    }

    // 用文件自身的 info_hash 校验：与库里的不一致说明文件对不上，宁可跳过。
    let parsed;
    try {
      parsed = parseTorrent(blob);
    } catch {
      report.torrents.skipped += 1;
      report.problems.push(`torrent id=${String(row.id)} 文件无法解析，跳过`);
      continue;
    }
    if (parsed.infoHash !== hash) {
      report.torrents.skipped += 1;
      report.problems.push(
        `torrent id=${String(row.id)} 文件 info_hash ${parsed.infoHash.slice(0, 12)}… 与库中 ${hash.slice(0, 12)}… 不一致，跳过`,
      );
      continue;
    }

    const targetRef = resolveTarget(Number(row.category)) ?? fallback;
    const ownerId = userIdMap.get(Number(row.owner)) ?? null;

    if (options.dryRun) {
      report.torrents.imported += 1;
      torrentIdMap.set(Number(row.id), -1);
      continue;
    }

    const inserted = await target
      .insertInto("torrents")
      .values({
        info_hash: hash,
        name: String(row.name ?? "").slice(0, 255) || parsed.name,
        section_id: targetRef.sectionId,
        category_id: targetRef.categoryId,
        uploader_id: ownerId ?? Number((await target.selectFrom("users").select("id").orderBy("id").executeTakeFirstOrThrow()).id),
        size: Number(row.size ?? parsed.totalSize),
        files_count: parsed.files.length,
        status: row.visible === "yes" && row.banned === "no" ? "approved" : "pending",
        promo: "none",
        zero_bonus: 0,
        seeders: Number(row.seeders ?? 0),
        leechers: Number(row.leechers ?? 0),
        completed: Number(row.times_completed ?? 0),
        description: row.descr ?? null,
        meta_json: "{}",
        torrent_blob: blob,
        created_at: epoch(row.added),
        approved_at: epoch(row.added),
        deleted_at: null,
        anonymous: row.anonymous === "yes" ? 1 : 0,
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    torrentIdMap.set(Number(row.id), Number(inserted.id));
    report.torrents.imported += 1;
  }

  /* ---------------- 下载记录 ---------------- */
  const snatchQuery = source.selectFrom("snatched" as never).select([
    "torrentid",
    "userid",
    "uploaded",
    "downloaded",
    "seedtime",
    "completedat",
  ] as never);
  const snatches = (await (options.limit ? snatchQuery.limit(options.limit) : snatchQuery).execute()) as unknown as NexusSnatchRow[];

  for (const row of snatches) {
    const newUser = userIdMap.get(Number(row.userid));
    const newTorrent = torrentIdMap.get(Number(row.torrentid));
    if (newUser === undefined || newTorrent === undefined || newUser < 1 || newTorrent < 1) {
      report.snatches.skipped += 1;
      continue;
    }

    if (options.dryRun) {
      report.snatches.imported += 1;
      continue;
    }

    const exists = await target
      .selectFrom("snatches")
      .select("id")
      .where("user_id", "=", newUser)
      .where("torrent_id", "=", newTorrent)
      .executeTakeFirst();
    if (exists) {
      report.snatches.skipped += 1;
      continue;
    }

    await target
      .insertInto("snatches")
      .values({
        user_id: newUser,
        torrent_id: newTorrent,
        uploaded: Number(row.uploaded ?? 0),
        downloaded: Number(row.downloaded ?? 0),
        seedtime: Number(row.seedtime ?? 0),
        last_announce_at: epoch(row.completedat),
        status: row.completedat ? "seeding" : "leeching",
        completed_at: row.completedat ? epoch(row.completedat) : null,
      })
      .execute();
    report.snatches.imported += 1;
  }

  return report;
}
