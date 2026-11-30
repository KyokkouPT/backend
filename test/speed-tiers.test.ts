import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";
import { getUserSpeed, listSpeedTiers, setUserSpeed } from "../src/lib/speed-tiers.js";

/**
 * 速度档：用户自报，只用于展示。
 *
 * 重点：
 * 1. 迁移预置了常见档位；
 * 2. 上传/下载档位不能混用；
 * 3. 删档位时把引用它的用户字段置空（不建外键，就要自己维护一致性）；
 * 4. 用户主页能显示出档位名称。
 */

let ctx: TestContext;
let admin: LoggedIn;
let axue: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  axue = await login(ctx.app, "axue", TEST_PASSWORD);
});

beforeEach(async () => {
  await ctx.db
    .updateTable("users")
    .set({ upload_speed_id: null, download_speed_id: null })
    .execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("档位字典", () => {
  it("迁移预置了上传与下载档位", async () => {
    const tiers = await listSpeedTiers(ctx.db);
    expect(tiers.filter((tier) => tier.kind === "upload").length).toBeGreaterThan(0);
    expect(tiers.filter((tier) => tier.kind === "download").length).toBeGreaterThan(0);
  });

  it("站务可新增/停用/删除，且写审计", async () => {
    const created = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/speed-tiers`,
      headers: headers(admin),
      payload: { kind: "upload", name: "测试档位", sort_order: 5 },
    });
    expect(created.statusCode).toBe(201);
    const id = (created.json() as { id: number }).id;

    const list = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/speed-tiers`,
      headers: headers(admin),
    });
    expect((list.json() as { items: { id: number }[] }).items.some((item) => item.id === id)).toBe(true);

    const disabled = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/speed-tiers/${String(id)}`,
      headers: headers(admin),
      payload: { enabled: false },
    });
    expect(disabled.statusCode).toBe(200);

    const removed = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/speed-tiers/${String(id)}`,
      headers: headers(admin),
    });
    expect(removed.statusCode).toBe(200);

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("action")
      .where("action", "=", "speed_tier.create")
      .where("target_id", "=", String(id))
      .executeTakeFirst();
    expect(audit).toBeTruthy();
  });

  it("普通用户不能维护档位", async () => {
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/speed-tiers`,
      headers: headers(axue),
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("用户申报", () => {
  it("保存后能读回，主页也显示名称", async () => {
    const tiers = await listSpeedTiers(ctx.db);
    const upload = tiers.find((tier) => tier.kind === "upload")!;
    const download = tiers.find((tier) => tier.kind === "download")!;

    const put = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/me/speed`,
      headers: headers(axue),
      payload: { upload_speed_id: upload.id, download_speed_id: download.id },
    });
    expect(put.statusCode).toBe(200);

    const mine = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/speed`,
      headers: headers(axue),
    });
    const body = mine.json() as {
      upload: { name: string } | null;
      download: { name: string } | null;
      options: { upload: unknown[]; download: unknown[] };
    };
    expect(body.upload?.name).toBe(upload.name);
    expect(body.download?.name).toBe(download.name);
    expect(body.options.upload.length).toBeGreaterThan(0);

    const profile = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/users/axue`,
      headers: headers(axue),
    });
    const p = profile.json() as { upload_speed: string | null; download_speed: string | null };
    expect(p.upload_speed).toBe(upload.name);
    expect(p.download_speed).toBe(download.name);
  });

  it("上传档位不能填到下载字段（类型混用被拒）", async () => {
    const tiers = await listSpeedTiers(ctx.db);
    const upload = tiers.find((tier) => tier.kind === "upload")!;

    await expect(
      setUserSpeed(ctx.db, { userId: axue.userId, uploadSpeedId: null, downloadSpeedId: upload.id }),
    ).rejects.toMatchObject({ code: "tier_kind_mismatch" });
  });

  it("不存在的档位报错；null 表示清除", async () => {
    await expect(
      setUserSpeed(ctx.db, { userId: axue.userId, uploadSpeedId: 999999, downloadSpeedId: null }),
    ).rejects.toMatchObject({ code: "tier_not_found" });

    const tiers = await listSpeedTiers(ctx.db);
    const upload = tiers.find((tier) => tier.kind === "upload")!;
    await setUserSpeed(ctx.db, { userId: axue.userId, uploadSpeedId: upload.id, downloadSpeedId: null });
    await setUserSpeed(ctx.db, { userId: axue.userId, uploadSpeedId: null, downloadSpeedId: null });

    const current = await getUserSpeed(ctx.db, axue.userId);
    expect(current.upload).toBeNull();
  });

  it("删档位会把引用它的用户置空", async () => {
    const tiers = await listSpeedTiers(ctx.db);
    const upload = tiers.find((tier) => tier.kind === "upload")!;
    await setUserSpeed(ctx.db, { userId: axue.userId, uploadSpeedId: upload.id, downloadSpeedId: null });

    const removed = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/speed-tiers/${String(upload.id)}`,
      headers: headers(admin),
    });
    expect(removed.statusCode).toBe(200);

    const row = await ctx.db
      .selectFrom("users")
      .select("upload_speed_id")
      .where("id", "=", axue.userId)
      .executeTakeFirstOrThrow();
    expect(row.upload_speed_id).toBeNull();
  });

  it("缺 CSRF 被拒", async () => {
    const tiers = await listSpeedTiers(ctx.db);
    const res = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/me/speed`,
      headers: { cookie: axue.cookieHeader },
      payload: { upload_speed_id: tiers[0]!.id, download_speed_id: null },
    });
    expect(res.statusCode).toBe(403);
  });
});
