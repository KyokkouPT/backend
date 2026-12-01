import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import BetterSqlite3 from "better-sqlite3";
import { createDb } from "../src/db/db.js";
import { runMigrations } from "../src/db/migrate.js";

/**
 * 备份工具。
 *
 * 这里跑的是**真的 CLI**（子进程），不是 mock：
 * 备份最容易错的地方就是"复制文件"在 WAL 模式下拿到半个状态，
 * 只有真跑一遍才能确认 `backup()` 快照是对的。
 */

let workDir = "";
let sourceDb = "";
const cli = join(process.cwd(), "src", "db", "backup-cli.ts");

/**
 * 这些用例要 fork 子进程、跑完整迁移（60+ 个），单条 0.7–1.7s；
 * 机器负载高时会到 4–5s，正好撞上 vitest 默认 5s 超时。
 * 所以显式放宽到这里，并让每条用例带上同样数值 —— 否则偶发红会掩盖真问题。
 */
const CLI_TIMEOUT = 60_000;

async function runCli(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", cli, ...args],
      {
        env: { ...process.env, DATABASE_URL: `file:${sourceDb}`, ...env },
        shell: false,
      },
    );
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("exit", (code) => resolvePromise({ code: code ?? 1, out }));
  });
}

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), "kyokkou-backup-test-"));
  sourceDb = join(workDir, "source.db");

  const db = createDb({ driver: "sqlite", url: `file:${sourceDb}` });
  try {
    await runMigrations(db, "sqlite");
    // 塞一条可验证的数据
    await db
      .insertInto("custom_pages")
      .values({
        slug: "backup-probe",
        title: "备份探针",
        body: "# 内容",
        published: 1,
        show_in_nav: 0,
        nav_order: 1,
        min_class_rank: 0,
        author_id: null,
        updated_by: null,
        created_at: Date.now(),
        updated_at: Date.now(),
      })
      .execute();
  } finally {
    await db.destroy();
  }
});

afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe("backup create / verify", () => {
  it("创建备份并能校验（含 WAL 未 checkpoint 的数据）", async () => {
    // 在 WAL 模式下写入但不 checkpoint：直接 cp 文件会丢这部分，
    // backup() 应该能拿到。
    const writer = new BetterSqlite3(sourceDb);
    writer.pragma("journal_mode = WAL");
    writer.prepare(
      "insert into custom_pages (slug,title,body,published,show_in_nav,nav_order,min_class_rank,created_at,updated_at) values ('wal-probe','WAL 探针','x',1,0,2,0,?,?)",
    ).run(Date.now(), Date.now());
    writer.close();

    const outDir = join(workDir, "backups");
    const created = await runCli(["create", "--out", outDir]);
    expect(created.code, created.out).toBe(0);

    const files = (await readdir(outDir)).filter((name) => name.endsWith(".db"));
    expect(files).toHaveLength(1);

    const backupFile = join(outDir, files[0]!);
    expect((await stat(backupFile)).size).toBeGreaterThan(0);

    const verified = await runCli(["verify", "--file", backupFile]);
    expect(verified.code, verified.out).toBe(0);
    expect(verified.out).toContain("完整性检查：ok");
    expect(verified.out).toContain("schema 版本");

    // 备份里必须同时有普通写入和 WAL 里未 checkpoint 的那条
    const probe = new BetterSqlite3(backupFile, { readonly: true });
    try {
      const slugs = probe
        .prepare("select slug from custom_pages order by slug")
        .all() as { slug: string }[];
      expect(slugs.map((row) => row.slug)).toEqual(["backup-probe", "wal-probe"]);
    } finally {
      probe.close();
    }
  }, CLI_TIMEOUT);

  it("verify 对损坏文件给出非零退出码", async () => {
    const broken = join(workDir, "broken.db");
    await writeFile(broken, Buffer.from("not a database"));
    const result = await runCli(["verify", "--file", broken]);
    expect(result.code).not.toBe(0);
  }, CLI_TIMEOUT);

  it("list 列出已有备份", async () => {
    const outDir = join(workDir, "backups");
    const result = await runCli(["list", "--dir", outDir]);
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/kyokkou-\d{8}-\d{6}\.db/);
  }, CLI_TIMEOUT);
});

describe("restore", () => {
  it("缺少 --yes 时拒绝执行", async () => {
    const outDir = join(workDir, "backups");
    const file = (await readdir(outDir)).find((name) => name.endsWith(".db"))!;
    const result = await runCli(["restore", "--file", join(outDir, file)]);
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("--yes");
  }, CLI_TIMEOUT);

  it("恢复覆盖目标库并先留档", async () => {
    const outDir = join(workDir, "backups");
    const file = (await readdir(outDir)).find((name) => name.endsWith(".db"))!;

    // 破坏源库：删掉探针数据
    const destroyer = new BetterSqlite3(sourceDb);
    destroyer.prepare("delete from custom_pages").run();
    destroyer.close();

    const result = await runCli(["restore", "--file", join(outDir, file), "--yes"]);
    expect(result.code, result.out).toBe(0);

    const restored = new BetterSqlite3(sourceDb, { readonly: true });
    try {
      const count = restored.prepare("select count(*) as count from custom_pages").get() as { count: number };
      expect(count.count).toBe(2);
    } finally {
      restored.close();
    }

    const archived = (await readdir(workDir)).filter((name) => name.includes("before-restore"));
    expect(archived.length).toBeGreaterThan(0);
  }, CLI_TIMEOUT);
});

describe("dry-run", () => {
  it("在临时副本上演练迁移，不动源库", async () => {
    const before = new BetterSqlite3(sourceDb, { readonly: true });
    const versionBefore = before
      .prepare("select max(version) as version from schema_migrations")
      .get() as { version: number };
    before.close();

    const result = await runCli(["dry-run"]);
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain("演练结果");
    expect(result.out).toContain("临时库已清理");

    // 源库版本不变
    const after = new BetterSqlite3(sourceDb, { readonly: true });
    const versionAfter = after
      .prepare("select max(version) as version from schema_migrations")
      .get() as { version: number };
    after.close();
    expect(versionAfter.version).toBe(versionBefore.version);
  }, CLI_TIMEOUT);
});
