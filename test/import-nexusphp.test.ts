import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Kysely, SqliteDialect } from "kysely";
import BetterSqlite3 from "better-sqlite3";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";
import { createDb } from "../src/db/db.js";
import { runMigrations } from "../src/db/migrate.js";
import { encodeBencode } from "../src/lib/bencode.js";
import { importFromNexusPhp, type ImportOptions } from "../src/lib/import-nexusphp.js";
import { computeLegacyPasshash } from "../src/auth/legacy-password.js";

/**
 * NexusPHP → KyokkouPT 导入。
 *
 * 用**NexusPHP 形状的 SQLite**做源（列名与类型照抄 `database/migrations/*`），
 * 这样测试不依赖 MySQL，但读的仍是真实列名。
 *
 * 重点：
 * 1. 用户名 / info_hash / (user, torrent) 三处幂等，重复导入不炸；
 * 2. `.torrent` 文件缺失 → **跳过且不报成功**（info_hash 不能重建）；
 * 3. 文件与库中 info_hash 不一致 → 跳过（防止导入错档）；
 * 4. 旧密码记录写入 legacy_passwords，且能用 NexusPHP 算法验证通过；
 * 5. dry-run 完全不写库。
 */

let ctx: TestContext;
let workDir = "";
let torrentsDir = "";
let source: Kysely<unknown>;
let target: ReturnType<typeof createDb>;
let admin: LoggedIn;

/** 造一个 NexusPHP 最小 schema（只建导入会用到的列）。 */
async function buildNexusSource(file: string): Promise<void> {
  const db = new BetterSqlite3(file);
  db.exec(`
    create table users (
      id integer primary key, username text, email text, passhash text, secret blob,
      class integer default 1, status text default 'confirmed', enabled text default 'yes',
      uploaded integer default 0, downloaded integer default 0, seedtime integer default 0,
      added text, last_access text, ip text
    );
    create table torrents (
      id integer primary key, info_hash blob, name text, filename text, save_as text,
      descr text, category integer, size integer, added text, owner integer,
      seeders integer default 0, leechers integer default 0, times_completed integer default 0,
      visible text default 'yes', banned text default 'no', anonymous text default 'no'
    );
    create table snatched (
      id integer primary key, torrentid integer, userid integer,
      uploaded integer default 0, downloaded integer default 0, seedtime integer default 0,
      completedat text
    );
  `);
  db.close();
}

function makeTorrent(name: string, pieces: Buffer): { blob: Buffer; infoHash: string } {
  const info = {
    name,
    "piece length": 16384,
    pieces,
    length: 1024,
  };
  const blob = encodeBencode({ announce: "http://old.example/announce", info });
  const infoHash = createHash("sha1").update(encodeBencode(info)).digest("hex");
  return { blob, infoHash };
}

function options(patch: Partial<ImportOptions> = {}): ImportOptions {
  return {
    torrentsDir,
    dryRun: false,
    defaultSectionSlug: "movie",
    defaultCategorySlug: "movie-film",
    defaultClassSlug: "user",
    classMap: {},
    categoryMap: {},
    ...patch,
  };
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");

  workDir = await mkdtemp(join(tmpdir(), "kyokkou-nexusimport-"));
  torrentsDir = join(workDir, "torrents");
  const sourceFile = join(workDir, "nexus.db");

  const { mkdir } = await import("node:fs/promises");
  await mkdir(torrentsDir, { recursive: true });
  await buildNexusSource(sourceFile);

  const sqlite = new BetterSqlite3(sourceFile);
  sqlite.pragma("journal_mode = WAL");
  source = new Kysely<unknown>({ dialect: new SqliteDialect({ database: sqlite }) });

  // 目标库：一个全新的 KyokkouPT 库（迁移 + 最小种子数据）。
  const db = createDb({ driver: "sqlite", url: `file:${join(workDir, "target.db")}` });
  await runMigrations(db, "sqlite");
  // 迁移只建表；分区/分类来自 seed。这里手工放一个最小目标，避免引入整套演示数据。
  const section = await db
    .insertInto("sections")
    .values({
      slug: "movie",
      name: "影视",
      display_order: 1,
      review_mode: "manual",
      config_json: "{}",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("categories")
    .values({
      section_id: Number(section.id),
      slug: "movie-film",
      name: "电影",
      display_order: 1,
    })
    .execute();
  target = db;
});

afterAll(async () => {
  await source.destroy();
  await target.destroy();
  await rm(workDir, { recursive: true, force: true });
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("导入用户", () => {
  it("写入用户并保存旧密码记录", async () => {
    const secret = Buffer.from("0123456789abcdef0123", "ascii");
    const passhash = computeLegacyPasshash("nexusphp-sha256", secret.toString("hex"), "old-password-123");

    await (source as unknown as Kysely<Record<string, unknown>>)
      .insertInto("users" as never)
      .values({
        id: 100,
        username: "OldUser",
        email: "old@example.com",
        passhash,
        secret,
        class: 2,
        status: "confirmed",
        enabled: "yes",
        uploaded: 12345,
        downloaded: 678,
        seedtime: 900,
        added: "2024-01-02 03:04:05",
        last_access: "2024-06-01 00:00:00",
        ip: "1.2.3.4",
      } as never)
      .execute();

    const report = await importFromNexusPhp(source, target, options());
    expect(report.users.imported).toBe(1);
    expect(report.users.legacyPasswords).toBe(1);

    const user = await target
      .selectFrom("users")
      .selectAll()
      .where("username", "=", "olduser")
      .executeTakeFirstOrThrow();
    expect(Number(user.uploaded)).toBe(12345);
    expect(Number(user.downloaded)).toBe(678);
    expect(Number(user.seedtime)).toBe(900);
    expect(user.status).toBe("active");

    const legacy = await target
      .selectFrom("legacy_passwords")
      .selectAll()
      .where("user_id", "=", Number(user.id))
      .executeTakeFirstOrThrow();
    expect(legacy.scheme).toBe("nexusphp-sha256");
    expect(legacy.passhash).toBe(passhash);
  });

  it("重复导入不会重复建号（幂等）", async () => {
    const report = await importFromNexusPhp(source, target, options());
    expect(report.users.imported).toBe(0);
    expect(report.users.skipped).toBe(1);
    expect(await target.selectFrom("users").select("id").where("username", "=", "olduser").execute()).toHaveLength(1);
  });

  it("disabled 用户导入为 banned", async () => {
    await (source as unknown as Kysely<Record<string, unknown>>)
      .insertInto("users" as never)
      .values({ id: 101, username: "banneduser", email: "b@example.com", passhash: "", secret: null, enabled: "no" } as never)
      .execute();

    await importFromNexusPhp(source, target, options());
    const row = await target
      .selectFrom("users")
      .select("status")
      .where("username", "=", "banneduser")
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("banned");
  });
});

describe("导入种子", () => {
  it("有 .torrent 文件时导入，info_hash 与原站一致", async () => {
    const pieces = randomBytes(20);
    const { blob, infoHash } = makeTorrent("Movie.2024.1080p.mkv", pieces);
    await writeFile(join(torrentsDir, "movie.torrent"), blob);

    await (source as unknown as Kysely<Record<string, unknown>>)
      .insertInto("torrents" as never)
      .values({
        id: 500,
        info_hash: Buffer.from(infoHash, "hex"),
        name: "Movie.2024.1080p",
        filename: "movie.torrent",
        save_as: "Movie.2024.1080p.mkv",
        descr: "从旧站导入的描述",
        category: 1,
        size: 1024,
        added: "2024-03-04 05:06:07",
        owner: 100,
        seeders: 3,
        leechers: 1,
        times_completed: 9,
      } as never)
      .execute();

    const report = await importFromNexusPhp(source, target, options());
    expect(report.torrents.imported).toBe(1);

    const row = await target
      .selectFrom("torrents")
      .selectAll()
      .where("info_hash", "=", infoHash)
      .executeTakeFirstOrThrow();
    expect(row.name).toBe("Movie.2024.1080p");
    expect(Number(row.seeders)).toBe(3);
    expect(Number(row.completed)).toBe(9);
    expect(row.torrent_blob).not.toBeNull();
    // 上传者应映射到导入进来的用户
    const owner = await target
      .selectFrom("users")
      .select("username")
      .where("id", "=", row.uploader_id)
      .executeTakeFirstOrThrow();
    expect(owner.username).toBe("olduser");
  });

  it("缺 .torrent 文件 → 跳过并记录原因，不假装成功", async () => {
    await (source as unknown as Kysely<Record<string, unknown>>)
      .insertInto("torrents" as never)
      .values({
        id: 501,
        info_hash: Buffer.from("aa".repeat(20), "hex"),
        name: "Missing.File",
        filename: "nope.torrent",
        category: 1,
        size: 1024,
        owner: 100,
      } as never)
      .execute();

    const report = await importFromNexusPhp(source, target, options());
    expect(report.torrents.missingFile).toBe(1);
    expect(report.problems.some((item) => item.includes("缺少 .torrent 文件"))).toBe(true);
    expect(await target.selectFrom("torrents").select("id").where("info_hash", "=", "aa".repeat(20)).execute()).toHaveLength(0);
  });

  it("文件 info_hash 与库中不一致 → 跳过", async () => {
    const { blob } = makeTorrent("Mismatch", randomBytes(20));
    await writeFile(join(torrentsDir, "mismatch.torrent"), blob);

    await (source as unknown as Kysely<Record<string, unknown>>)
      .insertInto("torrents" as never)
      .values({
        id: 502,
        info_hash: Buffer.from("bb".repeat(20), "hex"),
        name: "Mismatch",
        filename: "mismatch.torrent",
        category: 1,
        size: 1024,
        owner: 100,
      } as never)
      .execute();

    const report = await importFromNexusPhp(source, target, options());
    expect(report.problems.some((item) => item.includes("不一致"))).toBe(true);
    expect(await target.selectFrom("torrents").select("id").where("info_hash", "=", "bb".repeat(20)).execute()).toHaveLength(0);
  });

  it("分类映射生效；未映射时落到默认分类", async () => {
    const pieces = randomBytes(20);
    const { blob, infoHash } = makeTorrent("Category Test", pieces);
    await writeFile(join(torrentsDir, "cat.torrent"), blob);

    await (source as unknown as Kysely<Record<string, unknown>>)
      .insertInto("torrents" as never)
      .values({
        id: 503,
        info_hash: Buffer.from(infoHash, "hex"),
        name: "Category Test",
        filename: "cat.torrent",
        category: 99,
        size: 1024,
        owner: 100,
      } as never)
      .execute();

    const report = await importFromNexusPhp(source, target, options());
    expect(report.torrents.imported).toBe(1);

    const row = await target
      .selectFrom("torrents as t")
      .innerJoin("sections as s", "s.id", "t.section_id")
      .innerJoin("categories as c", "c.id", "t.category_id")
      .select(["s.slug as section", "c.slug as category"])
      .where("t.info_hash", "=", infoHash)
      .executeTakeFirstOrThrow();
    expect(row.section).toBe("movie");
    expect(row.category).toBe("movie-film");
  });
});

describe("下载记录", () => {
  it("映射到新的 user/torrent id", async () => {
    const targetUser = await target
      .selectFrom("users")
      .select("id")
      .where("username", "=", "olduser")
      .executeTakeFirstOrThrow();
    const targetTorrent = await target.selectFrom("torrents").select("id").executeTakeFirstOrThrow();

    await (source as unknown as Kysely<Record<string, unknown>>)
      .insertInto("snatched" as never)
      .values({
        id: 1,
        torrentid: 500,
        userid: 100,
        uploaded: 111,
        downloaded: 222,
        seedtime: 333,
        completedat: "2024-05-06 07:08:09",
      } as never)
      .execute();

    const report = await importFromNexusPhp(source, target, options());
    expect(report.snatches.imported).toBe(1);

    const row = await target
      .selectFrom("snatches")
      .selectAll()
      .where("user_id", "=", Number(targetUser.id))
      .where("torrent_id", "=", Number(targetTorrent.id))
      .executeTakeFirstOrThrow();
    expect(Number(row.uploaded)).toBe(111);
    expect(Number(row.downloaded)).toBe(222);
    expect(row.completed_at).not.toBeNull();
  });

  it("重复导入不重复写下载记录", async () => {
    const report = await importFromNexusPhp(source, target, options());
    expect(report.snatches.imported).toBe(0);
    expect(report.snatches.skipped).toBeGreaterThanOrEqual(1);
  });
});

describe("dry-run", () => {
  it("不写任何数据", async () => {
    const before = await target.selectFrom("users").select("id").execute();
    const beforeTorrents = await target.selectFrom("torrents").select("id").execute();

    const report = await importFromNexusPhp(source, target, options({ dryRun: true }));
    // 演练也应当"看到"能导入多少
    expect(report.users.imported + report.users.skipped).toBeGreaterThan(0);

    expect(await target.selectFrom("users").select("id").execute()).toHaveLength(before.length);
    expect(await target.selectFrom("torrents").select("id").execute()).toHaveLength(beforeTorrents.length);
  });
});

describe("旧密码可在登录时升级", () => {
  it("用 NexusPHP 原密码登录成功后自动换成 scrypt 并删除旧记录", async () => {
    // 在测试应用的库里造一个"导入用户"，然后用真实登录接口验证升级链路。
    const secret = Buffer.from("ffffeeddccbbaa998877", "ascii");
    const passhash = computeLegacyPasshash("nexusphp-sha256", secret.toString("hex"), "legacy-pass-123");

    const inserted = await ctx.db
      .insertInto("users")
      .values({
        username: "legacyuser",
        email: "legacy@example.com",
        email_verified_at: Date.now(),
        password_hash: "scrypt$1$16384$8$1$AAAA$BBBB",
        passkey: randomBytes(16).toString("hex"),
        role: "user",
        class_key: "user",
        class_id: null,
        status: "active",
        uploaded: 0,
        downloaded: 0,
        raw_uploaded: 0,
        raw_downloaded: 0,
        bonus: 0,
        seed_points: 0,
        seedtime: 0,
        invited_by: null,
        created_at: Date.now(),
        warnings: 0,
        invite_balance: 0,
        max_class_once: 1,
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    await ctx.db
      .insertInto("legacy_passwords")
      .values({
        user_id: Number(inserted.id),
        scheme: "nexusphp-sha256",
        secret_hex: secret.toString("hex"),
        passhash,
        created_at: Date.now(),
      })
      .execute();

    // 走真实登录接口（helpers 里的 login 会处理 captcha）
    const session = await login(ctx.app, "legacyuser", "legacy-pass-123");
    expect(session.cookieHeader).toContain("kp_session");

    const after = await ctx.db
      .selectFrom("users")
      .select("password_hash")
      .where("id", "=", inserted.id)
      .executeTakeFirstOrThrow();
    expect(after.password_hash.startsWith("scrypt$")).toBe(true);

    // 旧记录已删除：旧密码不再可用
    expect(
      await ctx.db.selectFrom("legacy_passwords").select("id").where("user_id", "=", inserted.id).execute(),
    ).toHaveLength(0);
  });

  it("旧密码错误时不会升级", async () => {
    const secret = Buffer.from("12341234123412341234", "ascii");
    const passhash = computeLegacyPasshash("nexusphp-md5", secret.toString("hex"), "right-pass-123");

    const inserted = await ctx.db
      .insertInto("users")
      .values({
        username: "legacymd5",
        email: "md5@example.com",
        email_verified_at: Date.now(),
        password_hash: "scrypt$1$16384$8$1$AAAA$BBBB",
        passkey: randomBytes(16).toString("hex"),
        role: "user",
        class_key: "user",
        class_id: null,
        status: "active",
        uploaded: 0,
        downloaded: 0,
        raw_uploaded: 0,
        raw_downloaded: 0,
        bonus: 0,
        seed_points: 0,
        seedtime: 0,
        invited_by: null,
        created_at: Date.now(),
        warnings: 0,
        invite_balance: 0,
        max_class_once: 1,
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    await ctx.db
      .insertInto("legacy_passwords")
      .values({
        user_id: Number(inserted.id),
        scheme: "nexusphp-md5",
        secret_hex: secret.toString("hex"),
        passhash,
        created_at: Date.now(),
      })
      .execute();

    await expect(login(ctx.app, "legacymd5", "wrong-pass")).rejects.toThrow();
    expect(
      await ctx.db.selectFrom("legacy_passwords").select("id").where("user_id", "=", inserted.id).execute(),
    ).toHaveLength(1);
  });
});
