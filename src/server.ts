import { buildApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { createDb } from "./db/db.js";
import { currentSchemaVersion, resolveDatabaseDialect, runMigrations } from "./db/migrate.js";
import { settleHnr } from "./lib/hnr.js";
import { initSchedulers, stopSchedulers } from "./lib/scheduler.js";
import { processQueuedStaffMessageJobs } from "./routes/staff-messages.js";
import {
  autoAssignAssessments,
  checkoutDueAssessments,
  restoreSuspendedUsers,
  updateActiveAssessments,
} from "./lib/assessments.js";
import { prunePeers } from "./tracker/peer-store.js";
import { pruneLoginEvents } from "./lib/login-security.js";
import { loadSettings } from "./lib/settings.js";

const PEER_TTL_MS = 60 * 60 * 1000;
const MAINTENANCE_INTERVAL_MS = 10 * 60 * 1000;

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }

  const db = createDb({ driver: config.databaseDriver, url: config.databaseUrl });

  try {
    const dialect = await resolveDatabaseDialect(db, config.databaseDriver);
    console.log(
      `database dialect: ${dialect}${dialect !== config.databaseDriver ? ` (auto-detected from ${config.databaseDriver})` : ""}`,
    );
    const applied = await runMigrations(db, dialect);
    if (applied.length > 0) {
      console.log(
        `applied ${String(applied.length)} migration(s), schema version ${String(await currentSchemaVersion(db))}`,
      );
    }
  } catch (error) {
    console.error("migration failed:", error instanceof Error ? error.message : error);
    await db.destroy();
    process.exit(1);
  }

  const app = buildApp(
    {
      db,
      config,
      // 0 表示显式关闭限流（压测/自建反代后集中入口时用），否则按配置的窗口与上限。
      ...(config.rateLimitMax === 0
        ? { rateLimit: false as const }
        : { rateLimit: { max: config.rateLimitMax, timeWindow: config.rateLimitWindow } }),
    },
    { logger: { level: config.logLevel } },
  );

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, "shutting down");
    stopSchedulers();
    await app.close();
    await db.destroy();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ host: config.host, port: config.port });
    app.log.info(
      {
        host: config.host,
        port: config.port,
        env: config.nodeEnv,
        driver: config.databaseDriver,
      },
      "kyokkoupt-backend listening",
    );
  } catch (error) {
    app.log.error(error, "failed to start");
    await db.destroy();
    process.exit(1);
  }

  // 维护任务：H&R 义务结算 + 过期 peer 清理。unref 不阻塞退出。
  const hnrTimer = setInterval(() => {
    void settleHnr(db)
      .then((changed) => {
        if (changed > 0) app.log.info({ changed }, "hnr obligations settled");
      })
      .catch((error: unknown) => app.log.error(error, "hnr settlement failed"));
  }, MAINTENANCE_INTERVAL_MS);
  hnrTimer.unref();

  const peerTimer = setInterval(() => {
    void loadSettings(db).then((settings) => pruneLoginEvents(db, settings.login_security.retention_days))
      .catch((error: unknown) => app.log.error(error, "login event prune failed"));
    void prunePeers(db, PEER_TTL_MS)
      .then((removed) => {
        if (removed > 0) app.log.debug({ removed }, "pruned stale peers");
      })
      .catch((error: unknown) => app.log.error(error, "peer prune failed"));
  }, MAINTENANCE_INTERVAL_MS);
  peerTimer.unref();

  const messageTimer = setInterval(() => {
    void processQueuedStaffMessageJobs(db)
      .then((processed) => {
        if (processed > 0) app.log.info({ processed }, "staff message jobs processed");
      })
      .catch((error: unknown) => app.log.error(error, "staff message job worker failed"));
  }, 2_000);
  messageTimer.unref();

  const assessmentProgressTimer = setInterval(() => {
    void updateActiveAssessments(db)
      .then((updated) => {
        if (updated > 0) app.log.info({ updated }, "assessment progress updated");
      })
      .catch((error: unknown) => app.log.error(error, "assessment progress failed"));
  }, 10 * 60 * 1000);
  assessmentProgressTimer.unref();

  const assessmentCheckoutTimer = setInterval(() => {
    void checkoutDueAssessments(db)
      .then((settled) => {
        if (settled > 0) app.log.info({ settled }, "assessments settled");
      })
      .catch((error: unknown) => app.log.error(error, "assessment checkout failed"));
  }, 5 * 60 * 1000);
  assessmentCheckoutTimer.unref();

  const suspendedRestoreTimer = setInterval(() => {
    void restoreSuspendedUsers(db)
      .then((restored) => {
        if (restored > 0) app.log.info({ restored }, "suspended users restored");
      })
      .catch((error: unknown) => app.log.error(error, "suspended restore failed"));
  }, 60 * 1000);
  suspendedRestoreTimer.unref();

  const assessmentAutoAssignTimer = setInterval(() => {
    void autoAssignAssessments(db)
      .then((assigned) => {
        if (assigned > 0) app.log.info({ assigned }, "assessments auto-assigned");
      })
      .catch((error: unknown) => app.log.error(error, "assessment auto-assign failed"));
  }, 60 * 1000);
  assessmentAutoAssignTimer.unref();

  // 魔力值与等级重算调度：两条 cron 独立，共用一个调度器进程。
  initSchedulers(db, app.log, config.instanceId, config.baseUrl);
}

void main();
