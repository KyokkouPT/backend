import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { createDb } from "../src/db/db.js";
import { runMigrations } from "../src/db/migrate.js";
import { seedDatabase } from "../src/db/seed.js";

describe("migrations", () => {
  it("applies once and is idempotent", async () => {
    const db = createDb({ driver: "sqlite", url: ":memory:" });
    try {
      const first = await runMigrations(db, "sqlite");
      expect(first.length).toBeGreaterThan(0);
      expect(first[0]?.version).toBe(1);

      const second = await runMigrations(db, "sqlite");
      expect(second).toEqual([]);
    } finally {
      await db.destroy();
    }
  });

  it("creates the expected baseline tables", async () => {
    const db = createDb({ driver: "sqlite", url: ":memory:" });
    try {
      await runMigrations(db, "sqlite");
      const rows = await db
        .selectFrom("schema_migrations")
        .select(["version", "name"])
        .execute();
      expect(rows).toEqual([
        { version: 1, name: "init" },
        { version: 2, name: "notifications" },
        { version: 3, name: "tracker" },
        { version: 4, name: "economy" },
        { version: 5, name: "community" },
        { version: 6, name: "twofa" },
        { version: 7, name: "moderation" },
        { version: 8, name: "classes" },
        { version: 9, name: "class_simulator" },
        { version: 10, name: "raw_traffic" },
        { version: 11, name: "bonus_formula" },
        { version: 12, name: "scheduler_leases" },
        { version: 13, name: "tracker_peers" },
        { version: 14, name: "username_rules" },
        { version: 15, name: "username_permission_cleanup" },
        { version: 16, name: "bonus_shop" },
        { version: 17, name: "invite_email" },
        { version: 18, name: "invite_username" },
        { version: 19, name: "invite_code_case" },
        { version: 20, name: "tracker_sessions" },
        { version: 21, name: "staff_message_jobs" },
        { version: 22, name: "assessments" },
        { version: 23, name: "assessment_auto" },
        { version: 24, name: "seed_points" },
        { version: 25, name: "staff_operations" },
        { version: 26, name: "leechwarn_recovery" },
        { version: 27, name: "class_reward_once" },
        { version: 28, name: "class_recovery_bands" },
        { version: 29, name: "password_resets" },
        { version: 30, name: "email_verification" },
        { version: 31, name: "email_verification_purpose" },
        { version: 32, name: "registration_controls" },
        { version: 33, name: "download_rules" },
        { version: 34, name: "login_security" },
        { version: 35, name: "account_parking" },
        { version: 36, name: "user_warnings" },
        { version: 37, name: "account_inactivity" },
        { version: 38, name: "lifecycle_mail" },
        { version: 39, name: "account_anonymization" },
        { version: 40, name: "torrent_field_numbers" },
        { version: 41, name: "promo_policy" },
        { version: 42, name: "torrent_pin_anonymous" },
        { version: 43, name: "torrent_hot" },
        { version: 44, name: "tracker_observability" },
        { version: 45, name: "checkin" },
        { version: 46, name: "medals" },
        { version: 47, name: "favorites" },
        { version: 48, name: "donations" },
        { version: 49, name: "friends_blocks" },
        { version: 50, name: "hnr_pardon" },
        { version: 51, name: "user_rainbow" },
        { version: 52, name: "comments" },
        { version: 53, name: "private_messages" },
        { version: 54, name: "request_votes" },
        { version: 55, name: "backfill_request_vote" },
        { version: 56, name: "subtitles" },
        { version: 57, name: "torrent_blob_longblob" },
        { version: 58, name: "custom_pages" },
        { version: 59, name: "uploads" },
        { version: 60, name: "client_rules" },
        { version: 61, name: "speed_tiers" },
        { version: 62, name: "claims" },
        { version: 63, name: "legacy_passwords" },
        { version: 64, name: "hnr_ratio_requirement" },
        { version: 65, name: "hnr_void_rearm" },
        { version: 66, name: "hnr_torrent_switch" },
      ]);

      const users = await db.selectFrom("users").selectAll().execute();
      expect(users).toEqual([]);
    } finally {
      await db.destroy();
    }
  });
});

describe("seed", () => {
  it("seeds demo data and is idempotent", async () => {
    const db = createDb({ driver: "sqlite", url: ":memory:" });
    try {
      await runMigrations(db, "sqlite");

      const first = await seedDatabase(db, { password: "test-password-123" });
      expect(first.users).toBe(3);
      expect(first.sections).toBe(6);
      expect(first.categories).toBe(23);
      expect(first.torrents).toBe(8);

      const second = await seedDatabase(db, { password: "test-password-123" });
      expect(second.users).toBe(0);
      expect(second.sections).toBe(0);
      expect(second.categories).toBe(0);
      expect(second.torrents).toBe(0);

      const userCount = await db
        .selectFrom("users")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .executeTakeFirst();
      expect(Number(userCount?.count)).toBe(3);

      const torrentCount = await db
        .selectFrom("torrents")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .where("status", "=", "approved")
        .executeTakeFirst();
      expect(Number(torrentCount?.count)).toBe(8);
    } finally {
      await db.destroy();
    }
  });
});

describe("password hashing", () => {
  it("stores scrypt and verifies without accepting wrong input", async () => {
    const hash = await hashPassword("correct horse battery staple");

    expect(hash.startsWith("scrypt$1$")).toBe(true);
    expect(hash).not.toContain("correct horse battery staple");
    expect(await verifyPassword(hash, "correct horse battery staple")).toBe(true);
    expect(await verifyPassword(hash, "wrong password")).toBe(false);
    expect(await verifyPassword("not-a-hash", "whatever")).toBe(false);
  });
});
