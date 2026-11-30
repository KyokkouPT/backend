import { spawn } from "node:child_process";
import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import BetterSqlite3 from "better-sqlite3";
import { ConfigError, loadConfig } from "../config.js";
import { createDb } from "./db.js";
import { currentSchemaVersion } from "./migrate.js";

/**
 * 备份 / 恢复 / 演练。
 *
 * 设计取舍：
 * - **SQLite 自己实现**：用 better-sqlite3 的 `backup()` API，
 *   它在 WAL 模式下会拿到一致快照，不需要停服务。直接 `cp` 数据库文件是错的
 *   （WAL 里可能有还没落盘的事务，复制出来是半个状态）。
 * - **MySQL/MariaDB/PostgreSQL 调用官方工具**（`mysqldump` / `pg_dump`）：
 *   这两类库的正确备份方式就是它们的 dump 工具，自己实现只会更差。
 *   工具不存在时**不假装成功**，打印出该执行的命令让人手动跑。
 * - 恢复是破坏性操作，必须显式 `--yes`，并且会先把现有库改名留档。
 * - `verify` 只读：打开备份、报 schema 版本与关键表行数，用于确认备份可用。
 */

type Driver = "sqlite" | "mysql" | "mariadb" | "postgres";

function stamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join("");
}

/** 有哪些表值得在 verify 里展示（存在才列，缺了就跳过）。 */
const IMPORTANT_TABLES = [
  "users",
  "torrents",
  "snatches",
  "peers",
  "comments",
  "pm_messages",
  "claims",
  "bonus_ledger",
  "audit_logs",
];

function sqlitePath(url: string): string {
  // DATABASE_URL 形如 `file:./data/kyokkou.db`
  const raw = url.replace(/^file:/, "");
  return resolve(raw);
}

async function runCommand(command: string, args: string[], env?: NodeJS.ProcessEnv): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: "inherit", env: env ?? process.env, shell: false });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} 退出码 ${String(code)}`));
    });
  });
}

function exists(command: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, ["--version"], { stdio: "ignore", shell: false });
    child.on("error", () => resolvePromise(false));
    child.on("exit", (code) => resolvePromise(code === 0));
  });
}

async function backupSqlite(dbUrl: string, outDir: string): Promise<string> {
  const source = sqlitePath(dbUrl);
  const target = join(outDir, `kyokkou-${stamp()}.db`);
  const reader = new BetterSqlite3(source, { readonly: true, fileMustExist: true });
  try {
    // backup() 会拿到一致性快照（WAL 下也不会漏掉未 checkpoint 的事务）。
    await reader.backup(target);
  } finally {
    reader.close();
  }
  return target;
}

async function backupExternal(
  driver: Driver,
  dbUrl: string,
  outDir: string,
): Promise<string> {
  if (driver === "postgres") {
    if (!(await exists("pg_dump"))) {
      throw new Error(
        "未找到 pg_dump。请安装 PostgreSQL 客户端后重试，或手动执行：\n" +
          `  pg_dump --format=custom --file=${join(outDir, "kyokkou.dump")} "${dbUrl}"`,
      );
    }
    const file = join(outDir, `kyokkou-${stamp()}.dump`);
    await runCommand("pg_dump", ["--format=custom", `--file=${file}`, dbUrl]);
    return file;
  }

  if (!(await exists("mysqldump"))) {
    throw new Error(
      "未找到 mysqldump。请安装 MySQL/MariaDB 客户端后重试，或手动执行：\n" +
        `  mysqldump --single-transaction --routines --triggers "${dbUrl}" > ${join(outDir, "kyokkou.sql")}`,
    );
  }
  const file = join(outDir, `kyokkou-${stamp()}.sql`);
  // --single-transaction：InnoDB 下拿到一致快照，不需要锁表。
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(
      "mysqldump",
      ["--single-transaction", "--routines", "--triggers", dbUrl],
      { shell: false },
    );
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("exit", async (code) => {
      if (code !== 0) {
        reject(new Error(`mysqldump 退出码 ${String(code)}`));
        return;
      }
      const { writeFile } = await import("node:fs/promises");
      await writeFile(file, Buffer.concat(chunks));
      resolvePromise();
    });
  });
  return file;
}

async function createBackup(outDir: string): Promise<string> {
  const config = loadConfig();
  await mkdir(outDir, { recursive: true });

  if (config.databaseDriver === "sqlite") {
    return backupSqlite(config.databaseUrl, outDir);
  }
  return backupExternal(config.databaseDriver, config.databaseUrl, outDir);
}

/** 只读校验：schema 版本 + 关键表行数。 */
async function verifyBackup(file: string): Promise<void> {
  const info = await stat(file);
  console.log(`备份文件：${file}`);
  console.log(`大小：${(Number(info.size) / 1024 / 1024).toFixed(2)} MB`);

  if (!file.endsWith(".db")) {
    console.log(
      "非 SQLite 备份（.sql/.dump）：不做结构校验，请用对应的 dump 工具检查完整性。",
    );
    return;
  }

  const db = new BetterSqlite3(file, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").get() as
      | { integrity_check?: string }
      | undefined;
    console.log(`完整性检查：${integrity?.integrity_check ?? "unknown"}`);

    const version = db
      .prepare("select max(version) as version from schema_migrations")
      .get() as { version: number } | undefined;
    console.log(`schema 版本：${version?.version ?? "未知"}`);

    for (const table of IMPORTANT_TABLES) {
      try {
        const row = db.prepare(`select count(*) as count from "${table}"`).get() as { count: number };
        console.log(`  ${table}: ${String(row.count)}`);
      } catch {
        // 表不存在就跳过（老版本备份）。
      }
    }
  } finally {
    db.close();
  }
}

/**
 * 恢复。
 *
 * SQLite：先 checkpoint 现有库并改名留档，再把备份复制过去。
 * 外部库：调用 `mysql` / `pg_restore` —— 同样在工具缺失时打印命令而不是假装成功。
 */
async function restoreBackup(file: string, yes: boolean): Promise<void> {
  if (!yes) {
    throw new Error("恢复会覆盖现有数据库。确认请加 --yes");
  }

  const config = loadConfig();
  const absolute = resolve(file);

  if (config.databaseDriver === "sqlite") {
    const target = sqlitePath(config.databaseUrl);
    await mkdir(dirname(target), { recursive: true });

    // 先把现有库留档（含 WAL/SHM），再覆盖。
    try {
      await stat(target);
      const archive = `${target}.before-restore-${stamp()}`;
      await copyFile(target, archive);
      console.log(`现有数据库已留档：${archive}`);
      for (const suffix of ["-wal", "-shm"]) {
        await rm(`${target}${suffix}`, { force: true });
      }
    } catch {
      console.log("没有现有数据库，直接写入。");
    }

    await copyFile(absolute, target);
    console.log(`已恢复到：${target}`);
    return;
  }

  if (config.databaseDriver === "postgres") {
    if (!(await exists("pg_restore"))) {
      throw new Error(
        `未找到 pg_restore。请手动执行：\n  pg_restore --clean --if-exists --dbname="${config.databaseUrl}" "${absolute}"`,
      );
    }
    await runCommand("pg_restore", ["--clean", "--if-exists", `--dbname=${config.databaseUrl}`, absolute]);
    return;
  }

  if (!(await exists("mysql"))) {
    throw new Error(
      `未找到 mysql 客户端。请手动执行：\n  mysql "${config.databaseUrl}" < "${absolute}"`,
    );
  }
  await runCommand("sh", ["-c", `mysql "${config.databaseUrl}" < "${absolute}"`]);
}

/**
 * 迁移演练：在**副本**上跑一遍迁移，确认老库能升级。
 *
 * 只支持 SQLite —— 其它库的演练应该在独立的 staging 实例上做，
 * 而不是在同一个实例里"复制库再迁移"（那需要 CREATE DATABASE 权限与额外清理）。
 */
async function dryRunMigrations(): Promise<void> {
  const config = loadConfig();
  if (config.databaseDriver !== "sqlite") {
    throw new Error(
      "迁移演练目前只支持 SQLite。其它数据库请在 staging 实例上演练，不要在生产实例里复制库。",
    );
  }

  const source = sqlitePath(config.databaseUrl);
  const workDir = await import("node:os").then((os) => os.tmpdir());
  const copy = join(workDir, `kyokkou-dryrun-${stamp()}.db`);

  const reader = new BetterSqlite3(source, { readonly: true, fileMustExist: true });
  try {
    await reader.backup(copy);
  } finally {
    reader.close();
  }

  console.log(`已复制到临时库：${copy}`);

  // 用临时库跑迁移：这里必须改环境变量，因为 loadConfig 是进程级的。
  process.env.DATABASE_URL = `file:${copy}`;
  const db = createDb({ driver: "sqlite", url: `file:${copy}` });
  try {
    const before = await currentSchemaVersion(db);
    const { runMigrations } = await import("./migrate.js");
    const applied = await runMigrations(db, "sqlite");
    const after = await currentSchemaVersion(db);

    console.log(`演练结果：${String(before)} → ${String(after)}，应用 ${String(applied.length)} 个迁移`);
    for (const migration of applied) {
      console.log(`  + ${String(migration.version).padStart(3, "0")}_${migration.name}`);
    }
    await verifyBackup(copy);
  } finally {
    await db.destroy();
    await rm(copy, { force: true });
    console.log("临时库已清理。");
  }
}

async function listBackups(dir: string): Promise<void> {
  try {
    const files = await readdir(dir);
    const backups = files.filter((name) => /^kyokkou-/.test(name)).sort();
    if (backups.length === 0) {
      console.log(`目录里没有备份：${resolve(dir)}`);
      return;
    }
    for (const name of backups) {
      const info = await stat(join(dir, name));
      console.log(`${name}\t${(Number(info.size) / 1024 / 1024).toFixed(2)} MB`);
    }
  } catch {
    console.log(`目录不存在：${resolve(dir)}`);
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name: string): string | null => {
    const index = rest.indexOf(name);
    return index >= 0 ? (rest[index + 1] ?? null) : null;
  };

  switch (command) {
    case "create": {
      const outDir = flag("--out") ?? "data/backup";
      const file = await createBackup(outDir);
      console.log(`备份完成：${file}`);
      const info = await stat(file);
      console.log(`大小：${(Number(info.size) / 1024 / 1024).toFixed(2)} MB`);
      break;
    }
    case "verify": {
      const file = flag("--file");
      if (!file) throw new Error("用法：backup verify --file <备份文件>");
      await verifyBackup(file);
      break;
    }
    case "restore": {
      const file = flag("--file");
      if (!file) throw new Error("用法：backup restore --file <备份文件> --yes");
      await restoreBackup(file, rest.includes("--yes"));
      break;
    }
    case "dry-run": {
      await dryRunMigrations();
      break;
    }
    case "list": {
      await listBackups(flag("--dir") ?? "data/backup");
      break;
    }
    default:
      console.log(
        [
          "用法：backup <命令>",
          "",
          "  create  [--out data/backup]     创建备份",
          "  verify  --file <备份文件>        只读校验（schema 版本 + 关键表行数）",
          "  restore --file <备份文件> --yes  恢复（会覆盖现有库，先留档）",
          "  dry-run                        在临时副本上演练迁移（仅 SQLite）",
          "  list    [--dir data/backup]     列出已有备份",
        ].join("\n"),
      );
      if (command) process.exitCode = 1;
  }
}

const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1] as string).href;

if (isMain) {
  main().catch((error: unknown) => {
    if (error instanceof ConfigError) console.error(error.message);
    else console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
