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
      } finally {
        setMailer(null);
        await db.destroy();
      }
    }, 120_000);
  }
});
