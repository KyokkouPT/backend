import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { ConfigError, loadConfig } from "../config.js";
import { createDb } from "./db.js";
import { runMigrations } from "./migrate.js";
import { seedDatabase } from "./seed.js";

export function resolveSeedPassword(configured: string | null): {
  password: string;
  generated: boolean;
} {
  if (configured !== null) return { password: configured, generated: false };
  return { password: randomBytes(18).toString("base64url"), generated: true };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const db = createDb({ driver: config.databaseDriver, url: config.databaseUrl });

  try {
    await runMigrations(db, config.databaseDriver);
    const { password, generated } = resolveSeedPassword(config.seedPassword);
    const summary = await seedDatabase(db, { password });
    console.log("seed complete:", summary);
    console.log("开发账号：lightbringer / root（admin）、axue（user）");
    if (summary.users === 0) {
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
