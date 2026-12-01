import { pathToFileURL } from "node:url";
import { Kysely, MysqlDialect, SqliteDialect } from "kysely";
import BetterSqlite3 from "better-sqlite3";
import mysql from "mysql2";
import { ConfigError, loadConfig } from "../config.js";
import { createDb } from "./db.js";
import type { Database } from "./types.js";
import { importFromNexusPhp } from "../lib/import-nexusphp.js";

/**
 * NexusPHP → KyokkouPT 导入 CLI。
 *
 * 用法：
 *   pnpm import:nexusphp --source=mysql://user:pass@host/nexus --torrents-dir=/data/torrents --dry-run
 *   pnpm import:nexusphp --source=file:./nexus.db --torrents-dir=./torrents --apply
 *
 * 默认是 **dry-run**：不加 `--apply` 不会写入任何数据。
 *
 * 分类与等级映射通过参数传（JSON 字符串或 JSON 文件）：
 *   --category-map='{"1":{"section":"movie","category":"movie-film"}}'   # NexusPHP 分类 id → 目标
 *   --class-map='{"1":"user","2":"member","3":"advanced"}'               # NexusPHP class 数字 → 我们的 slug
 */

function arg(name: string, fallback?: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((item) => item.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function parseJsonArg<T>(name: string): T | undefined {
  const value = arg(name);
  if (!value) return undefined;
  try {
    return JSON.parse(value) as T;
  } catch {
    throw new Error(`--${name} 不是合法 JSON`);
  }
}

function openSource(url: string): Kysely<unknown> {
  if (url.startsWith("file:") || url.endsWith(".db")) {
    const file = url.replace(/^file:/, "");
    const sqlite = new BetterSqlite3(file, { readonly: true, fileMustExist: true });
    return new Kysely<unknown>({ dialect: new SqliteDialect({ database: sqlite }) });
  }
  if (/^(mysql|mariadb):\/\//.test(url)) {
    return new Kysely<unknown>({ dialect: new MysqlDialect({ pool: mysql.createPool(url) }) });
  }
  throw new Error("--source 只支持 mysql:// 或 file:*.db");
}

async function main(): Promise<void> {
  const sourceUrl = arg("source");
  if (!sourceUrl) {
    console.log(
      [
        "用法：pnpm import:nexusphp --source=<mysql://…|file:*.db> [选项]",
        "",
        "  --torrents-dir    NexusPHP 的 torrents/ 目录（缺文件会跳过对应种子）",
        "  --apply           真正写库；默认只演练",
        "  --default-section 未映射分类的落点 section slug（默认 movie）",
        "  --default-category 未映射分类的落点 category slug（默认 movie-film）",
        "  --default-class   未映射等级的落点 slug（默认 user）",
        "  --category-map    JSON：{\"<nexus 分类 id>\": {\"section\":\"/\",\"category\":\"/\"}}",
        "  --class-map       JSON：{\"<nexus class 数字>\": \"我们的等级 slug\"}",
        "  --limit           每个实体最多读多少行（演练用）",
      ].join("\n"),
    );
    process.exitCode = 1;
    return;
  }

  const config = loadConfig();
  const target = createDb({ driver: config.databaseDriver, url: config.databaseUrl });
  const source = openSource(sourceUrl);
  const dryRun = !flag("apply");

  try {
    if (dryRun) console.log("== 演练模式（不会写库）。确认无误后加 --apply ==\n");

    const report = await importFromNexusPhp(source, target, {
      torrentsDir: arg("torrents-dir") ?? null,
      dryRun,
      defaultSectionSlug: arg("default-section", "movie")!,
      defaultCategorySlug: arg("default-category", "movie-film")!,
      defaultClassSlug: arg("default-class", "user")!,
      classMap: parseJsonArg<Record<number, string>>("class-map") ?? {},
      categoryMap: parseJsonArg<Record<number, { section: string; category: string }>>("category-map") ?? {},
      ...(arg("limit") ? { limit: Number(arg("limit")) } : {}),
    });

    console.log("用户：");
    console.log(`  新增 ${report.users.imported} · 已存在跳过 ${report.users.skipped} · 旧密码记录 ${report.users.legacyPasswords}`);
    console.log("种子：");
    console.log(
      `  新增 ${report.torrents.imported} · 重复 ${report.torrents.duplicate} · ` +
        `缺文件 ${report.torrents.missingFile} · 其它跳过 ${report.torrents.skipped - report.torrents.missingFile}`,
    );
    console.log(`下载记录：新增 ${report.snatches.imported} · 跳过 ${report.snatches.skipped}`);
    console.log(`评论：新增 ${report.comments.imported} · 跳过 ${report.comments.skipped}`);
    console.log(`求种：新增 ${report.requests.imported} · 跳过 ${report.requests.skipped}`);
    console.log(`邀请：新增 ${report.invites.imported} · 跳过 ${report.invites.skipped}`);
    console.log(`勋章：新增 ${report.medals.imported} · 跳过 ${report.medals.skipped}`);
    console.log(`魔力流水：新增 ${report.bonusLedger.imported} · 跳过 ${report.bonusLedger.skipped}`);

    if (report.problems.length > 0) {
      console.log("\n需要注意的条目：");
      for (const problem of report.problems.slice(0, 50)) console.log(`  - ${problem}`);
      if (report.problems.length > 50) console.log(`  … 另有 ${report.problems.length - 50} 条`);
    }

    console.log("");
    if (dryRun) {
      console.log("演练结束。实际导入请加 --apply；建议先备份：pnpm backup:create");
    } else {
      console.log("导入完成。下一步：");
      console.log("  1) 抽查用户/种子：pnpm db:check");
      console.log("  2) 提醒用户首次登录即可用原密码（会自动升级为 scrypt）");
      console.log("  3) 若仍有客户端挂着旧 passkey，需要在站内重新下发 .torrent");
    }
  } finally {
    await target.destroy();
    await source.destroy();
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
