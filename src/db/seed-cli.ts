import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { ConfigError, loadConfig } from "../config.js";
import { createDb } from "./db.js";
import { runMigrations } from "./migrate.js";
import { seedDatabase } from "./seed.js";
import { forceOwner as recoverOwner } from "./force-owner.js";

export function resolveSeedPassword(configured: string | null): {
  password: string;
  generated: boolean;
} {
  if (configured !== null) return { password: configured, generated: false };
  return { password: randomBytes(18).toString("base64url"), generated: true };
}

/**
 * seed 会创建 lightbringer/root 演示账号，并把 instance_meta 置为 ready，
 * 从而让 setup 向导永远不再出现。生产环境必须走 setup，这里直接拒绝。
 */
/** 解析 --force-owner <username> / --force-owner=<username>。 */
export function parseForceOwner(argv: string[]): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--force-owner") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) throw new Error("--force-owner 需要一个用户名");
      return next.trim().toLowerCase();
    }
    if (arg.startsWith("--force-owner=")) {
      const value = arg.slice("--force-owner=".length).trim();
      if (!value) throw new Error("--force-owner 需要一个用户名");
      return value.toLowerCase();
    }
  }
  return null;
}

export function assertSeedAllowed(nodeEnv: string): void {
  if (nodeEnv === "production") {
    throw new Error(
      [
        "生产环境禁止执行 pnpm seed。",
        "seed 会创建 lightbringer/root 演示管理员并把实例标记为已安装，导致 setup 向导无法再创建正式管理员。",
        "请改为启动服务后访问 /setup，由安装向导创建站点与管理员账号。",
      ].join("\n"),
    );
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  assertSeedAllowed(config.nodeEnv);
  const forceOwner = parseForceOwner(process.argv.slice(2));
  const db = createDb({ driver: config.databaseDriver, url: config.databaseUrl });

  try {
    await runMigrations(db, config.databaseDriver);

    if (forceOwner !== null) {
      const { password, generated } = resolveSeedPassword(config.seedPassword);
      const result = await recoverOwner(db, { username: forceOwner, password, nodeEnv: config.nodeEnv });
      console.log("owner recovery complete:", result);
      console.log(`已恢复管理员 ${forceOwner}，并撤销其全部会话；站点设置和演示数据未更改。`);
      if (generated) console.log(`随机密码（只显示一次）：${password}`);
      else console.log("密码来自 SEED_PASSWORD");
      return;
    }

    // 已由 setup 安装过的实例不允许再 seed，避免覆盖/混入演示管理员；
    // 但开发环境显式 --force-owner 时允许强制重置该管理员密码。
    const installed = await db
      .selectFrom("instance_meta")
      .select(["install_state"])
      .executeTakeFirst();
    const userCount = await db
      .selectFrom("users")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .executeTakeFirst();
    if (
      installed?.install_state === "ready" &&
      Number(userCount?.count ?? 0) > 0 &&
      forceOwner === null
    ) {
      throw new Error(
        [
          "该数据库已完成安装（instance_meta=ready 且已有用户），禁止执行 pnpm seed。",
          "管理员账号请通过 setup 向导创建，或在 Staff → 用户管理 中维护。",
          "开发环境如需强制重置最高权限管理员，请使用：pnpm seed --force-owner <用户名>",
        ].join("\n"),
      );
    }
    const { password, generated } = resolveSeedPassword(config.seedPassword);
    const summary = await seedDatabase(db, {
      password,
    });
    console.log("seed complete:", summary);
    console.log("开发账号：lightbringer / root（admin）、axue（user）");
    if (summary.users === 0 && forceOwner === null) {
      console.log("没有新建 seed 账号；已存在账号的密码不会被 seed 覆盖。");
    } else if (generated) {
      console.log(`随机 seed 密码（只显示一次，请立即保存）：${password}`);
    } else {
      console.log(`密码来自 SEED_PASSWORD（长度 ${String(password.length)}）`);
    }
  } finally {
    await db.destroy();
  }
}

const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1] as string).href;

if (isMain) {
  main().catch((error: unknown) => {
    if (error instanceof ConfigError) console.error(error.message);
    else console.error(error);
    process.exit(1);
  });
}
