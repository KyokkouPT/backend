import { describe, expect, it } from "vitest";
import { createDb } from "../src/db/db.js";
import { runMigrations } from "../src/db/migrate.js";
import { seedDatabase } from "../src/db/seed.js";
import { forceOwner } from "../src/db/force-owner.js";
import type { DatabaseDriver } from "../src/config.js";
import { loadConfig } from "../src/config.js";
import { DEFAULT_SETTINGS } from "@kyokkou/config";
import { issueEmailVerification, verifyEmailToken } from "../src/lib/email-verification.js";
import { setMailer } from "../src/lib/mailer.js";
import { migration031 } from "../src/db/migrations/031_email_verification_purpose.js";
import { migration032 } from "../src/db/migrations/032_registration_controls.js";
import { assertRegistrationCapacity } from "../src/lib/registration-controls.js";
import { randomBytes } from "node:crypto";
import { migration037 } from "../src/db/migrations/037_account_inactivity.js";
import { migration038 } from "../src/db/migrations/038_lifecycle_mail.js";
import { migration039 } from "../src/db/migrations/039_account_anonymization.js";
import { migration040 } from "../src/db/migrations/040_torrent_field_numbers.js";
import { migration041 } from "../src/db/migrations/041_promo_policy.js";
import { migration042 } from "../src/db/migrations/042_torrent_pin_anonymous.js";
import { migration043 } from "../src/db/migrations/043_torrent_hot.js";
import { migration044 } from "../src/db/migrations/044_tracker_observability.js";
import { migration045 } from "../src/db/migrations/045_checkin.js";
import { migration046 } from "../src/db/migrations/046_medals.js";
import { migration047 } from "../src/db/migrations/047_favorites.js";
import { migration048 } from "../src/db/migrations/048_donations.js";
import { migration049 } from "../src/db/migrations/049_friends_blocks.js";
import { migration050 } from "../src/db/migrations/050_hnr_pardon.js";
import { migration051 } from "../src/db/migrations/051_user_rainbow.js";
import { migration052 } from "../src/db/migrations/052_comments.js";
import { migration053 } from "../src/db/migrations/053_private_messages.js";
import { migration054 } from "../src/db/migrations/054_request_votes.js";
import { migration055 } from "../src/db/migrations/055_backfill_request_vote.js";
import { migration056 } from "../src/db/migrations/056_subtitles.js";
import { migration057 } from "../src/db/migrations/057_torrent_blob_longblob.js";
import { migration058 } from "../src/db/migrations/058_custom_pages.js";
import { migration059 } from "../src/db/migrations/059_uploads.js";
import { migration060 } from "../src/db/migrations/060_client_rules.js";
import { migration061 } from "../src/db/migrations/061_speed_tiers.js";
import { migration062 } from "../src/db/migrations/062_claims.js";
import { migration063 } from "../src/db/migrations/063_legacy_passwords.js";
import { migration064 } from "../src/db/migrations/064_hnr_ratio_requirement.js";
import { migration065 } from "../src/db/migrations/065_hnr_void_rearm.js";
import { migration066 } from "../src/db/migrations/066_hnr_torrent_switch.js";
import { getAccountErasureSettings, previewAccountErasure, saveAccountErasureSettings, runAccountErasure } from "../src/lib/account-erasure.js";
import { getInactivityPolicy, saveInactivityPolicy, runAccountInactivity } from "../src/lib/account-inactivity.js";
import { acceptDownloadRules, assertDownloadRulesAccepted, publishDownloadRules, saveDownloadRulesDraft } from "../src/lib/download-rules.js";
import { migration033 } from "../src/db/migrations/033_download_rules.js";
import { migration034 } from "../src/db/migrations/034_login_security.js";
import { guardedLogin, loginIdentifierHash } from "../src/lib/login-security.js";
import { HttpProblem } from "../src/lib/problem.js";
import { migration035 } from "../src/db/migrations/035_account_parking.js";
import { setAccountParking, previewAccountLifecycle } from "../src/lib/account-lifecycle.js";
import { touchAccountActivity } from "../src/lib/account-activity.js";
import { migration036 } from "../src/db/migrations/036_user_warnings.js";
import { cancelWarningExpiries, expireUserWarnings, issueUserWarning } from "../src/lib/user-warnings.js";

const databases: { driver: DatabaseDriver; url: string }[] = [
  { driver: "mysql", url: "mysql://root:kyokkou-isolated-test@mysql-test:3306/kyokkou_test" },
  { driver: "mariadb", url: "mysql://root:kyokkou-isolated-test@mariadb-test:3306/kyokkou_test" },
  { driver: "postgres", url: "postgres://postgres:kyokkou-isolated-test@postgres-test:5432/kyokkou_test" },
];

describe.skipIf(process.env.KP_DATABASE_MATRIX !== "1")("isolated Docker SQL matrix", () => {
  for (const database of databases) {
    it(`${database.driver}: migrate, re-migrate, seed and recover one owner`, async () => {
      const db = createDb(database);
      try {
        await runMigrations(db, database.driver);
        expect(await runMigrations(db, database.driver)).toEqual([]);
        await migration031.up({ db, dialect: database.driver });
        await migration032.up({ db, dialect: database.driver });
        await migration033.up({ db, dialect: database.driver });
        await migration034.up({ db, dialect: database.driver });
        await migration037.up({ db, dialect: database.driver });
        await migration038.up({ db, dialect: database.driver });
        await migration039.up({ db, dialect: database.driver });
        await migration039.up({ db, dialect: database.driver });
        await migration040.up({ db, dialect: database.driver });
        await migration040.up({ db, dialect: database.driver });
        await migration041.up({ db, dialect: database.driver });
        await migration041.up({ db, dialect: database.driver });
        await migration042.up({ db, dialect: database.driver });
        await migration042.up({ db, dialect: database.driver });
        await migration043.up({ db, dialect: database.driver });
        await migration043.up({ db, dialect: database.driver });
        await migration044.up({ db, dialect: database.driver });
        await migration044.up({ db, dialect: database.driver });
        await migration045.up({ db, dialect: database.driver });
        await migration045.up({ db, dialect: database.driver });
        await migration046.up({ db, dialect: database.driver });
        await migration046.up({ db, dialect: database.driver });
        await migration047.up({ db, dialect: database.driver });
        await migration047.up({ db, dialect: database.driver });
        await migration048.up({ db, dialect: database.driver });
        await migration048.up({ db, dialect: database.driver });
        await migration049.up({ db, dialect: database.driver });
        await migration049.up({ db, dialect: database.driver });
        await migration050.up({ db, dialect: database.driver });
        await migration050.up({ db, dialect: database.driver });
        await migration051.up({ db, dialect: database.driver });
        await migration051.up({ db, dialect: database.driver });
        await migration052.up({ db, dialect: database.driver });
        await migration052.up({ db, dialect: database.driver });
        await migration053.up({ db, dialect: database.driver });
        await migration053.up({ db, dialect: database.driver });
        await migration054.up({ db, dialect: database.driver });
        await migration054.up({ db, dialect: database.driver });
        await migration055.up({ db, dialect: database.driver });
        await migration055.up({ db, dialect: database.driver });
        await migration056.up({ db, dialect: database.driver });
        await migration056.up({ db, dialect: database.driver });
        await migration057.up({ db, dialect: database.driver });
        await migration057.up({ db, dialect: database.driver });
        await migration058.up({ db, dialect: database.driver });
        await migration058.up({ db, dialect: database.driver });
        await migration059.up({ db, dialect: database.driver });
        await migration059.up({ db, dialect: database.driver });
        await migration060.up({ db, dialect: database.driver });
        await migration060.up({ db, dialect: database.driver });
        await migration061.up({ db, dialect: database.driver });
        await migration061.up({ db, dialect: database.driver });
        await migration062.up({ db, dialect: database.driver });
        await migration062.up({ db, dialect: database.driver });
        await migration063.up({ db, dialect: database.driver });
        await migration063.up({ db, dialect: database.driver });
        await migration064.up({ db, dialect: database.driver });
        await migration064.up({ db, dialect: database.driver });
        await migration065.up({ db, dialect: database.driver });
        await migration065.up({ db, dialect: database.driver });
        await migration066.up({ db, dialect: database.driver });
        await migration066.up({ db, dialect: database.driver });
        await migration038.up({ db, dialect: database.driver });
        await migration037.up({ db, dialect: database.driver });
        await migration035.up({ db, dialect: database.driver });
        await migration036.up({ db, dialect: database.driver });
        await seedDatabase(db, { password: "matrix-password-123" });
        const settings = await db.selectFrom("site_settings").selectAll().orderBy("key").execute();
        await forceOwner(db, { username: "matrix-owner", password: "matrix-owner-pass", nodeEnv: "test" });
        expect(await db.selectFrom("site_settings").selectAll().orderBy("key").execute()).toEqual(settings);
        expect((await db.selectFrom("users").select("class_key").where("username", "=", "matrix-owner").executeTakeFirstOrThrow()).class_key).toBe("owner");
        const user = await db.selectFrom("users").select(["id", "username", "email"]).where("username", "=", "matrix-owner").executeTakeFirstOrThrow();
        await db.updateTable("users").set({ email_verification_requested_at: null }).where("id", "=", user.id).execute();
        let token = "";
        setMailer({ available: () => true, send: async (mail) => {
          const match = /\/verify-email\?token=([^\s]+)/.exec(mail.text);
          token = decodeURIComponent(match?.[1] ?? "");
          return true;
        } });
        const config = loadConfig({ NODE_ENV: "test", SESSION_SECRET: "isolated-matrix-session-secret-at-least-32" });
        const target = `matrix-${String(Date.now())}@example.invalid`;
        await issueEmailVerification(db, config, DEFAULT_SETTINGS.registration,
          { id: Number(user.id), username: user.username, email: target }, "email_change");
        expect(token).not.toBe("");
        const outcomes = await Promise.allSettled([verifyEmailToken(db, token), verifyEmailToken(db, token)]);
        expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
        expect((await db.selectFrom("users").select("email").where("id", "=", user.id).executeTakeFirstOrThrow()).email).toBe(target);
        // 大二进制回归：MySQL 的 BLOB 只有 64KB，2MB 字幕 / 5MB 种子必须先改成 longblob。
        // 这条用例专门盯住"类型写小了，SQLite/PG 绿、MySQL 红"的情况。
        const bigBytes = randomBytes(1_200_000);
        const seededTorrent = await db.selectFrom("torrents").select("id").limit(1).execute();
        if (seededTorrent.length > 0) {
          const tid = Number(seededTorrent[0]!.id);
          await db.insertInto("subtitles").values({
            torrent_id: tid,
            user_id: Number(user.id),
            lang: "zh",
            title: "matrix big subtitle",
            filename: "big.srt",
            ext: "srt",
            size: bigBytes.length,
            anonymous: 0,
            hits: 0,
            subtitle_blob: bigBytes,
            deleted_at: null,
            deleted_by: null,
            delete_reason: null,
            created_at: Date.now(),
          }).execute();
          const stored = await db.selectFrom("subtitles").select("subtitle_blob").where("title", "=", "matrix big subtitle").executeTakeFirstOrThrow();
          expect(Buffer.from(stored.subtitle_blob as unknown as ArrayBuffer).length).toBe(bigBytes.length);

          // torrents.torrent_blob 同样要用大文件验证（057 迁移只对 MySQL 生效）。
          await db.updateTable("torrents").set({ torrent_blob: bigBytes }).where("id", "=", tid).execute();
          const torrentStored = await db.selectFrom("torrents").select("torrent_blob").where("id", "=", tid).executeTakeFirstOrThrow();
          expect(Buffer.from(torrentStored.torrent_blob as unknown as ArrayBuffer).length).toBe(bigBytes.length);
          await db.updateTable("torrents").set({ torrent_blob: null }).where("id", "=", tid).execute();
        }

        const template = await db.selectFrom("users").selectAll().where("id", "=", user.id).executeTakeFirstOrThrow();
        const { id: _id, ...fields } = template;
        const ipHash = randomBytes(32).toString("hex");
        const quotaAttempts = await Promise.allSettled([0, 1].map((slot) => db.transaction().execute(async (trx) => {
          await assertRegistrationCapacity(trx, { ...DEFAULT_SETTINGS.registration, max_accounts_per_ip: 1 }, ipHash);
          const suffix = randomBytes(8).toString("hex");
          await trx.insertInto("users").values({ ...fields, username: `quota-${suffix}-${String(slot)}`,
            email: `${suffix}@example.invalid`, passkey: randomBytes(16).toString("hex"), registration_ip_hash: ipHash }).execute();
        })));
        expect(quotaAttempts.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
        const rejected = quotaAttempts.find((outcome) => outcome.status === "rejected");
        expect(rejected?.status === "rejected" ? (rejected.reason as { code: string }).code : null).toBe("registration_ip_limit");
        const rules = await db.selectFrom("download_rule_state").select("draft_revision").where("id", "=", 1).executeTakeFirstOrThrow();
        await saveDownloadRulesDraft(db, { markdown: "# Matrix download rules", revision: Number(rules.draft_revision) }, Number(user.id));
        const publications = await Promise.allSettled([publishDownloadRules(db, Number(rules.draft_revision) + 1, Number(user.id)), publishDownloadRules(db, Number(rules.draft_revision) + 1, Number(user.id))]);
        const successful = publications.filter((result) => result.status === "fulfilled");
        expect(successful).toHaveLength(1);
        const version = successful[0]?.status === "fulfilled" ? successful[0].value : 0;
        await expect(assertDownloadRulesAccepted(db, Number(user.id))).rejects.toMatchObject({ code: "download_rules_confirmation_required" });
        await Promise.all([acceptDownloadRules(db, Number(user.id), version), acceptDownloadRules(db, Number(user.id), version)]);
        await expect(assertDownloadRulesAccepted(db, Number(user.id))).resolves.toBeUndefined();
        const loginConfig = { ...config, databaseDriver: database.driver, sessionSecret: `${config.sessionSecret}${randomBytes(8).toString("hex")}` };
        const loginIp = `2001:db8:${randomBytes(2).toString("hex")}:${randomBytes(2).toString("hex")}::1`;
        const attempts = await Promise.all(Array.from({ length: 6 }, () => guardedLogin(db, loginConfig,
          { ...DEFAULT_SETTINGS.login_security, enabled: true, max_failures_per_ip: 2, max_failures_per_account: 2 },
          { userId: Number(user.id), identifierHash: loginIdentifierHash(loginConfig.sessionSecret, user.username, Number(user.id)),
            ip: loginIp, userAgent: "matrix-login-guard", hasTwofaCode: false },
          async () => { throw new HttpProblem(401, "invalid_credentials", "invalid credentials"); })));
        expect(attempts.filter((attempt) => !attempt.ok && attempt.error.status === 401)).toHaveLength(2);
        expect(attempts.filter((attempt) => !attempt.ok && attempt.error.status === 429)).toHaveLength(4);
        await db.updateTable("site_settings").set({ value_json: JSON.stringify({ parking_enabled: true }) }).where("key", "=", "account_lifecycle").execute();
        await setAccountParking(db, loginConfig, Number(user.id), false);
        const parking = await Promise.all(Array.from({ length: 3 }, () => setAccountParking(db, loginConfig, Number(user.id), true)));
        expect(parking.every((state) => state.parked_at !== null)).toBe(true);
        expect(new Set(parking.map((state) => state.parked_at)).size).toBe(1);
        await db.updateTable("site_settings").set({ value_json: JSON.stringify({ parking_enabled: false }) }).where("key", "=", "account_lifecycle").execute();
        expect((await setAccountParking(db, loginConfig, Number(user.id), false)).parked_at).toBeNull();
        const activityTime = Date.now();
        await db.updateTable("users").set({ last_seen_at: activityTime - 86_400_000 }).where("id", "=", user.id).execute();
        await touchAccountActivity(db, Number(user.id), activityTime);
        await touchAccountActivity(db, Number(user.id), activityTime - 1000);
        expect(Number((await db.selectFrom("users").select("last_seen_at").where("id", "=", user.id).executeTakeFirstOrThrow()).last_seen_at)).toBe(activityTime);
        const preview = await previewAccountLifecycle(db, { no_transfer_days: 30, inactive_days: 180, parked_days: 365, notice_days: 7, exempt_rank: 100 });
        expect(preview.items.find((item) => item.user_id === Number(user.id))).toMatchObject({ action: "none", reason: "staff_exempt" });
        const recipient = await db.selectFrom("users").select("id").where("username", "=", "axue").executeTakeFirstOrThrow();
        await db.transaction().execute(async (trx) => {
          await trx.updateTable("users").set({ warnings: 2 }).where("id", "=", recipient.id).execute();
          await cancelWarningExpiries(trx, Number(recipient.id));
        });
        const warningTime = Date.now();
        await Promise.all(Array.from({ length: 3 }, () => issueUserWarning(db, { userId: Number(recipient.id), actorId: Number(user.id), reason: "matrix temporary warning", durationDays: 1, now: warningTime })));
        const expired = await Promise.all([expireUserWarnings(db, { userId: Number(recipient.id), now: warningTime + 86_400_000 }), expireUserWarnings(db, { userId: Number(recipient.id), now: warningTime + 86_400_000 })]);
        expect(expired.reduce((sum, count) => sum + count, 0)).toBe(3);
        expect(Number((await db.selectFrom("users").select("warnings").where("id", "=", recipient.id).executeTakeFirstOrThrow()).warnings)).toBe(2);
        const lifecycleNow = Date.now();
        await db.deleteFrom("inactivity_notices").where("user_id", "=", recipient.id).execute();
        await db.updateTable("users").set({ status: "active", role: "user", created_at: lifecycleNow - 500 * 86_400_000,
          last_seen_at: lifecycleNow - 400 * 86_400_000, raw_uploaded: 0, raw_downloaded: 0 }).where("id", "=", recipient.id).execute();
        await saveInactivityPolicy(db, { ...await getInactivityPolicy(db), enabled: true,
          policy: { no_transfer_days: 30, inactive_days: 180, parked_days: 365, notice_days: 7, exempt_rank: 100 } }, Number(user.id));
        await db.updateTable("inactivity_policy").set({ cursor: 0 }).where("id", "=", 1).execute();
        await Promise.all([runAccountInactivity(db, { now: lifecycleNow }), runAccountInactivity(db, { now: lifecycleNow })]);
        expect(Number((await db.selectFrom("inactivity_notices").select("disable_at").where("user_id", "=", recipient.id).executeTakeFirstOrThrow()).disable_at)).toBe(lifecycleNow + 7 * 86_400_000);
        await Promise.all([runAccountInactivity(db, { now: lifecycleNow + 7 * 86_400_000 }), runAccountInactivity(db, { now: lifecycleNow + 7 * 86_400_000 })]);
        expect((await db.selectFrom("users").select("status").where("id", "=", recipient.id).executeTakeFirstOrThrow()).status).toBe("suspended");
        expect(await db.selectFrom("audit_logs").select("id").where("action", "=", "account.inactivity_suspended").where("target_id", "=", String(recipient.id)).where("created_at", "=", lifecycleNow + 7 * 86_400_000).execute()).toHaveLength(1);
        await saveInactivityPolicy(db, { ...await getInactivityPolicy(db), enabled: false }, Number(user.id));
        await db.updateTable("users").set({ status: "active", last_seen_at: Date.now() }).where("id", "=", recipient.id).execute();
        const suffix = randomBytes(8).toString("hex");
        const basicClass = await db.selectFrom("classes").select("id").where("slug", "=", "user").executeTakeFirstOrThrow();
        await db.insertInto("users").values({ ...fields, username: `erase-${suffix}`, email: `${suffix}@example.invalid`, passkey: randomBytes(16).toString("hex"),
          role: "user", class_key: "user", class_id: Number(basicClass.id), status: "suspended", created_at: lifecycleNow - 600 * 86_400_000, last_seen_at: lifecycleNow - 500 * 86_400_000 }).execute();
        const erasureUser = await db.selectFrom("users").select("id").where("username", "=", `erase-${suffix}`).executeTakeFirstOrThrow();
        await db.insertInto("inactivity_notices").values({ user_id: Number(erasureUser.id), signature: "matrix-erasure", notified_at: lifecycleNow - 410 * 86_400_000,
          disable_at: lifecycleNow - 400 * 86_400_000, disabled_at: lifecycleNow - 400 * 86_400_000 }).execute();
        const erasureSettings = await getAccountErasureSettings(db);
        const erasurePreview = await previewAccountErasure(db, { actorId: Number(user.id) });
        await saveAccountErasureSettings(db, { ...erasureSettings, enabled: true, preview_token: erasurePreview.preview_token }, Number(user.id));
        await db.updateTable("account_erasure_policy").set({ cursor: 0 }).where("id", "=", 1).execute();
        await Promise.all([runAccountErasure(db, { now: lifecycleNow }), runAccountErasure(db, { now: lifecycleNow })]);
        expect(Number((await db.selectFrom("account_erasure_notices").select("erase_at").where("user_id", "=", erasureUser.id).executeTakeFirstOrThrow()).erase_at)).toBe(lifecycleNow + 30 * 86_400_000);
        await Promise.all([runAccountErasure(db, { now: lifecycleNow + 30 * 86_400_000 }), runAccountErasure(db, { now: lifecycleNow + 30 * 86_400_000 })]);
        expect((await db.selectFrom("users").select("username").where("id", "=", erasureUser.id).executeTakeFirstOrThrow()).username).toMatch(/^anon_/);
        expect(await db.selectFrom("anonymized_accounts").select("user_id").where("user_id", "=", erasureUser.id).execute()).toHaveLength(1);
        await saveAccountErasureSettings(db, { ...await getAccountErasureSettings(db), enabled: false }, Number(user.id));
      } finally {
        setMailer(null);
        await db.destroy();
      }
    }, 120_000);
  }
});
