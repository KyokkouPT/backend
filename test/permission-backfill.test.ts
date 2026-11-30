import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./helpers.js";
import { migration055 } from "../src/db/migrations/055_backfill_request_vote.js";

/**
 * 新权限点的回填。
 *
 * 加权限点只改 `BASE_PERMISSIONS` 是不够的：老库的 `classes.permissions`
 * 是历史快照，不回填就会出现「功能上线了但没人能用，且不报错」。
 */
let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

async function setPermissions(slug: string, permissions: string[]): Promise<void> {
  await ctx.db
    .updateTable("classes")
    .set({ permissions_json: JSON.stringify(permissions) })
    .where("slug", "=", slug)
    .execute();
}

async function permissionsOf(slug: string): Promise<string[]> {
  const row = await ctx.db
    .selectFrom("classes")
    .select("permissions_json")
    .where("slug", "=", slug)
    .executeTakeFirstOrThrow();
  return JSON.parse(row.permissions_json) as string[];
}

describe("migration055", () => {
  it("给能发求种的等级补上 request.vote", async () => {
    await setPermissions("user", ["request.create", "comment.post"]);
    await migration055.up({ db: ctx.db, dialect: "sqlite" });
    expect(await permissionsOf("user")).toContain("request.vote");
  });

  it("不能发求种的等级不补（避免凭空放权）", async () => {
    await setPermissions("leechwarn", ["comment.post"]);
    await migration055.up({ db: ctx.db, dialect: "sqlite" });
    expect(await permissionsOf("leechwarn")).not.toContain("request.vote");
  });

  it("可重入：已有该权限时不重复添加", async () => {
    await setPermissions("member", ["request.create", "request.vote"]);
    await migration055.up({ db: ctx.db, dialect: "sqlite" });
    const list = await permissionsOf("member");
    expect(list.filter((item) => item === "request.vote")).toHaveLength(1);
  });

  it("权限 JSON 损坏时跳过，不抛错", async () => {
    await ctx.db.updateTable("classes").set({ permissions_json: "{broken" }).where("slug", "=", "vip").execute();
    await expect(migration055.up({ db: ctx.db, dialect: "sqlite" })).resolves.toBeUndefined();
    const row = await ctx.db
      .selectFrom("classes")
      .select("permissions_json")
      .where("slug", "=", "vip")
      .executeTakeFirstOrThrow();
    expect(row.permissions_json).toBe("{broken");
  });
});
