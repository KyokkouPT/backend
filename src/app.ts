import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import type { AppConfig } from "./config.js";
import type { Db } from "./db/db.js";
import { createAuthHook } from "./auth/session.js";
import { HttpProblem } from "./lib/problem.js";
import { createMailer, setMailer } from "./lib/mailer.js";
import { healthRoute } from "./routes/health.js";
import { authRoutes } from "./routes/auth.js";
import { siteRoutes } from "./routes/site.js";
import { meRoutes } from "./routes/me.js";
import { torrentRoutes } from "./routes/torrents.js";
import { staffRoutes } from "./routes/staff.js";
import { notificationRoutes } from "./routes/notifications.js";
import { trackerRoutes } from "./routes/tracker.js";
import { economyRoutes } from "./routes/economy.js";
import { inviteRoutes } from "./routes/invites.js";
import { requestRoutes } from "./routes/requests.js";
import { topRoutes } from "./routes/top.js";
import { userRoutes } from "./routes/users.js";
import { settingsRoutes } from "./routes/settings.js";
import { staffAdminRoutes } from "./routes/staff-admin.js";
import { staffMessageRoutes } from "./routes/staff-messages.js";
import { assessmentRoutes } from "./routes/assessments.js";
import { bonusShopRoutes } from "./routes/bonus-shop.js";
import { classRoutes } from "./routes/classes.js";
import { appealRoutes } from "./routes/appeals.js";
import { reportRoutes } from "./routes/reports.js";
import { staffSettingsRoutes } from "./routes/staff-settings.js";
import { staffTorrentRoutes } from "./routes/staff-torrents.js";
import { promoRoutes } from "./routes/promo.js";
import { hotRoutes } from "./routes/hot.js";
import { trackerOpsRoutes } from "./routes/tracker-ops.js";
import { checkinRoutes } from "./routes/checkin.js";
import { medalRoutes } from "./routes/medals.js";
import { favoriteRoutes } from "./routes/favorites.js";
import { donationRoutes } from "./routes/donations.js";
import { friendRoutes } from "./routes/friends.js";
import { hnrRoutes } from "./routes/hnr.js";
import { commentRoutes } from "./routes/comments.js";
import { pmRoutes } from "./routes/pm.js";
import { subtitleRoutes } from "./routes/subtitles.js";
import { pageRoutes } from "./routes/pages.js";
import { uploadRoutes } from "./routes/uploads.js";
import { speedTierRoutes } from "./routes/speed-tiers.js";
import { claimRoutes } from "./routes/claims.js";
import { setupRoutes } from "./routes/setup.js";
import { downloadRulesRoutes } from "./routes/download-rules.js";
import { loginSecurityRoutes } from "./routes/login-security.js";
import { accountLifecycleRoutes } from "./routes/account-lifecycle.js";
import { userWarningRoutes } from "./routes/user-warnings.js";

export type AppDeps = {
  db: Db;
  config: AppConfig;
  rateLimit?: { max: number; timeWindow: string } | false;
};

function problemBody(status: number, code: string, title: string, requestId: string) {
  return {
    type: `https://kyokkou.local/problems/${code}`,
    title,
    status,
    code,
    request_id: requestId,
  };
}

/**
 * 组装 Fastify 应用。测试用 buildApp() + app.inject()，
 * 生产由 server.ts 负责 listen 与优雅关闭。
 */
export function buildApp(deps: AppDeps, options: FastifyServerOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: false,
    trustProxy: deps.config.trustProxy,
    ...options,
  });

  // 未配置 SMTP 时 setMailer(null)：通知只写站内信，不尝试发邮件。
  setMailer(deps.config.smtp ? createMailer(deps.config.smtp, app.log) : null);

  app.register(cookie);
  app.register(helmet, { contentSecurityPolicy: false });
  if (deps.rateLimit !== false) {
    app.register(rateLimit, {
      global: true,
      ...(deps.rateLimit ?? { max: 600, timeWindow: "1 minute" }),
    });
  }
  app.register(multipart, { limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

  // onRequest：解析 kp_session → request.auth（未登录为 null）。
  app.addHook("onRequest", createAuthHook(deps.db));

  app.setErrorHandler((error, request, reply) => {
    const requestId = request.id;

    if (error instanceof HttpProblem) {
      return reply
        .status(error.status)
        .type("application/problem+json")
        .send(error.toBody(requestId));
    }

    const err = error as { statusCode?: unknown; code?: unknown; message?: string };
    const statusCode = typeof err.statusCode === "number" ? err.statusCode : 500;
    if (statusCode >= 400 && statusCode < 500) {
      const code = typeof err.code === "string" ? err.code : "bad_request";
      return reply
        .status(statusCode)
        .type("application/problem+json")
        .send(problemBody(statusCode, code, err.message ?? "请求错误", requestId));
    }

    request.log.error({ err: error }, "unhandled error");
    return reply
      .status(500)
      .type("application/problem+json")
      .send(problemBody(500, "internal_error", "服务器内部错误", requestId));
  });

  app.setNotFoundHandler((request, reply) =>
    reply
      .status(404)
      .type("application/problem+json")
      .send(problemBody(404, "not_found", "接口不存在", request.id)),
  );

  app.register(healthRoute);
  app.register(authRoutes(deps));
  app.register(siteRoutes(deps));
  app.register(meRoutes(deps));
  app.register(torrentRoutes(deps));
  app.register(staffRoutes(deps));
  app.register(notificationRoutes({ db: deps.db }));
  app.register(trackerRoutes(deps));
  app.register(economyRoutes(deps));
  app.register(inviteRoutes({ db: deps.db }));
  app.register(requestRoutes({ db: deps.db }));
  app.register(topRoutes({ db: deps.db }));
  app.register(userRoutes({ db: deps.db }));
  app.register(settingsRoutes({ db: deps.db, config: deps.config }));
  app.register(staffAdminRoutes({ db: deps.db }));
  app.register(staffMessageRoutes({ db: deps.db }));
  app.register(assessmentRoutes({ db: deps.db }));
  app.register(bonusShopRoutes({ db: deps.db }));
  app.register(classRoutes({ db: deps.db }));
  app.register(appealRoutes({ db: deps.db }));
  app.register(reportRoutes({ db: deps.db }));
  app.register(staffSettingsRoutes({ db: deps.db }));
  app.register(staffTorrentRoutes({ db: deps.db }));
  app.register(promoRoutes({ db: deps.db }));
  app.register(hotRoutes({ db: deps.db }));
  app.register(trackerOpsRoutes({ db: deps.db }));
  app.register(checkinRoutes({ db: deps.db }));
  app.register(medalRoutes({ db: deps.db }));
  app.register(favoriteRoutes({ db: deps.db }));
  app.register(donationRoutes({ db: deps.db }));
  app.register(friendRoutes({ db: deps.db }));
  app.register(hnrRoutes({ db: deps.db }));
  app.register(commentRoutes({ db: deps.db }));
  app.register(pmRoutes({ db: deps.db }));
  app.register(subtitleRoutes({ db: deps.db }));
  app.register(pageRoutes({ db: deps.db }));
  app.register(uploadRoutes({ db: deps.db }));
  app.register(speedTierRoutes({ db: deps.db }));
  app.register(claimRoutes({ db: deps.db }));
  app.register(setupRoutes(deps));
  app.register(downloadRulesRoutes(deps));
  app.register(loginSecurityRoutes(deps));
  app.register(accountLifecycleRoutes(deps));
  app.register(userWarningRoutes(deps));

  return app;
}
