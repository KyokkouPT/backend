import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";
import { cleanFilename, detectImageType } from "../src/lib/uploads.js";

/**
 * 统一上传。
 *
 * 重点：
 * 1. 类型判定看 **magic bytes**，不看扩展名/Content-Type；
 * 2. SVG 明确拒绝（可携带脚本）；
 * 3. 关闭开关后**新上传被拒，但老图仍能访问**（这是需求的原话）；
 * 4. 直出响应有 nosniff + 固定 Content-Type + immutable 缓存。
 */

let ctx: TestContext;
let axue: LoggedIn;
let admin: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

/** 1x1 PNG */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
/** 1x1 GIF */
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

function multipart(file: { name: string; bytes: Buffer; type?: string }) {
  const boundary = "----kpupload";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
      `Content-Type: ${file.type ?? "application/octet-stream"}\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    body: Buffer.concat([head, file.bytes, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function upload(
  session: LoggedIn,
  file: { name: string; bytes: Buffer; type?: string },
) {
  const payload = multipart(file);
  return ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/uploads/image`,
    headers: { ...headers(session), "content-type": payload.contentType },
    payload: payload.body,
  });
}

async function setUploadsEnabled(enabled: boolean): Promise<void> {
  const row = await ctx.db
    .selectFrom("site_settings")
    .select("value_json")
    .where("key", "=", "uploads")
    .executeTakeFirst();
  const current = row ? (JSON.parse(row.value_json) as Record<string, unknown>) : {};
  const value = JSON.stringify({ ...current, images_enabled: enabled });
  await ctx.db
    .insertInto("site_settings")
    .values({ key: "uploads", value_json: value, updated_at: Date.now() })
    .onConflict((oc) => oc.column("key").doUpdateSet({ value_json: value, updated_at: Date.now() }))
    .execute();
}

beforeAll(async () => {
  ctx = await createTestContext();
  axue = await login(ctx.app, "axue", TEST_PASSWORD);
  admin = await login(ctx.app, "lightbringer");
});

beforeEach(async () => {
  await ctx.db.deleteFrom("uploads").execute();
  await setUploadsEnabled(true);
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("类型判定", () => {
  it("按 magic bytes 识别 PNG/GIF", () => {
    expect(detectImageType(PNG)).toEqual({ mime: "image/png", ext: "png" });
    expect(detectImageType(GIF)).toEqual({ mime: "image/gif", ext: "gif" });
  });

  it("拒绝 SVG / HTML / 纯文本 / 空文件", () => {
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
    expect(detectImageType(Buffer.from("<html><body>hi</body></html>"))).toBeNull();
    expect(detectImageType(Buffer.from("hello"))).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
  });

  it("文件名清洗：去掉路径与控制字符", () => {
    expect(cleanFilename("../../etc/passwd.png")).toBe("passwd.png");
    expect(cleanFilename("a<b>c.png")).toBe("abc.png");
    expect(cleanFilename("")).toBe("image");
  });
});

describe("上传与直出", () => {
  it("上传成功并返回站内 URL", async () => {
    const res = await upload(axue, { name: "pic.png", bytes: PNG });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { id: number; url: string; mime: string; size: number };
    expect(body.url).toBe(`/api/v1/uploads/${String(body.id)}`);
    expect(body.mime).toBe("image/png");
    expect(body.size).toBe(PNG.length);
  });

  it("伪造扩展名也会被拒（改名的 HTML）", async () => {
    const res = await upload(axue, {
      name: "evil.png",
      bytes: Buffer.from("<html><script>alert(1)</script></html>"),
      type: "image/png",
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("unsupported_image");
  });

  it("直出带 nosniff、immutable 缓存与 ETag，且游客可访问", async () => {
    const created = await upload(axue, { name: "pic.gif", bytes: GIF });
    const id = (created.json() as { id: number }).id;

    const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/uploads/${String(id)}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/gif");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(res.headers["cache-control"])).toContain("immutable");
    expect(res.rawPayload.equals(GIF)).toBe(true);

    const etag = String(res.headers.etag);
    const cached = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/uploads/${String(id)}`,
      headers: { "if-none-match": etag },
    });
    expect(cached.statusCode).toBe(304);
  });

  it("不存在的图片 404；缺 CSRF 403；未登录 401", async () => {
    expect((await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/uploads/999999` })).statusCode).toBe(404);

    const payload = multipart({ name: "a.png", bytes: PNG });
    const noCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/uploads/image`,
      headers: { cookie: axue.cookieHeader, "content-type": payload.contentType },
      payload: payload.body,
    });
    expect(noCsrf.statusCode).toBe(403);

    const anon = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/uploads/image`,
      headers: { "content-type": payload.contentType },
      payload: payload.body,
    });
    expect(anon.statusCode).toBe(401);
  });

  it("超过大小上限被拒", async () => {
    // 默认上限 2MB；造一个 2MB+1 的 PNG 头 + 填充
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]);
    const res = await upload(axue, { name: "big.png", bytes: big });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("file_too_large");
  });
});

describe("开关：只挡新上传，不影响存量", () => {
  it("关闭后新上传 403，但已上传的图片仍可访问", async () => {
    const created = await upload(axue, { name: "old.png", bytes: PNG });
    const id = (created.json() as { id: number }).id;

    await setUploadsEnabled(false);

    const blocked = await upload(axue, { name: "new.png", bytes: PNG });
    expect(blocked.statusCode).toBe(403);
    expect((blocked.json() as { code: string }).code).toBe("uploads_disabled");

    // 存量图仍然能直出 —— 否则关一下开关历史文章全裂
    const still = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/uploads/${String(id)}` });
    expect(still.statusCode).toBe(200);
  });

  it("bootstrap 暴露开关状态供前端隐藏入口", async () => {
    await setUploadsEnabled(false);
    const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/bootstrap`, headers: headers(axue) });
    const body = res.json() as { uploads: { images_enabled: boolean; max_image_bytes: number } };
    expect(body.uploads.images_enabled).toBe(false);
    expect(body.uploads.max_image_bytes).toBeGreaterThan(0);
  });

  it("站务设置能读写 uploads 组", async () => {
    const put = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/settings`,
      headers: headers(admin),
      payload: { uploads: { images_enabled: false } },
    });
    expect(put.statusCode).toBe(200);

    const get = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/settings`,
      headers: headers(admin),
    });
    const body = get.json() as { settings: { uploads: { images_enabled: boolean; max_image_bytes: number } } };
    expect(body.settings.uploads.images_enabled).toBe(false);
    // 未提供的字段保持原值
    expect(body.settings.uploads.max_image_bytes).toBe(2 * 1024 * 1024);
  });
});

describe("删除", () => {
  it("本人可删；站务可删他人的图", async () => {
    const mine = await upload(axue, { name: "mine.png", bytes: PNG });
    const id = (mine.json() as { id: number }).id;

    const asAdmin = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/uploads/${String(id)}`,
      headers: headers(admin),
    });
    // admin 有 staff.pages，可以清理他人的图
    expect(asAdmin.statusCode).toBe(200);
    expect((await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/uploads/${String(id)}` })).statusCode).toBe(404);

    const again = await upload(axue, { name: "mine2.png", bytes: PNG });
    const id2 = (again.json() as { id: number }).id;
    const self = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/uploads/${String(id2)}`,
      headers: headers(axue),
    });
    expect(self.statusCode).toBe(200);
  });
});

describe("配额", () => {
  /** 直接把设置写库，避免每步都走 PUT。 */
  async function setQuota(patch: { daily_image_count?: number; total_bytes_per_user?: number }) {
    const row = await ctx.db
      .selectFrom("site_settings")
      .select("value_json")
      .where("key", "=", "uploads")
      .executeTakeFirst();
    const current = row ? (JSON.parse(row.value_json) as Record<string, unknown>) : {};
    const value = JSON.stringify({ ...current, ...patch });
    await ctx.db
      .insertInto("site_settings")
      .values({ key: "uploads", value_json: value, updated_at: Date.now() })
      .onConflict((oc) => oc.column("key").doUpdateSet({ value_json: value, updated_at: Date.now() }))
      .execute();
  }

  it("超过 24 小时张数上限返回 429", async () => {
    await setQuota({ daily_image_count: 2, total_bytes_per_user: 0 });
    expect((await upload(axue, { name: "a.png", bytes: PNG })).statusCode).toBe(201);
    expect((await upload(axue, { name: "b.png", bytes: PNG })).statusCode).toBe(201);

    const third = await upload(axue, { name: "c.png", bytes: PNG });
    expect(third.statusCode).toBe(429);
    expect((third.json() as { code: string }).code).toBe("upload_daily_limit");
  });

  it("张数上限只算最近 24 小时", async () => {
    await setQuota({ daily_image_count: 1, total_bytes_per_user: 0 });
    // 塞一条 25 小时前的记录，不该占今天的额度
    await ctx.db.insertInto("uploads").values({
      user_id: axue.userId,
      kind: "image",
      mime: "image/png",
      ext: "png",
      filename: "old.png",
      size: PNG.length,
      sha256: "old",
      blob: PNG,
      created_at: Date.now() - 25 * 60 * 60 * 1000,
    }).execute();

    expect((await upload(axue, { name: "today.png", bytes: PNG })).statusCode).toBe(201);
  });

  it("累计容量上限返回 403；0 表示不限制", async () => {
    // 上限设为「两张图的大小」，第三张必然超
    await setQuota({ daily_image_count: 0, total_bytes_per_user: PNG.length * 2 });
    expect((await upload(axue, { name: "1.png", bytes: PNG })).statusCode).toBe(201);
    expect((await upload(axue, { name: "2.png", bytes: PNG })).statusCode).toBe(201);

    const third = await upload(axue, { name: "3.png", bytes: PNG });
    expect(third.statusCode).toBe(403);
    expect((third.json() as { code: string }).code).toBe("upload_storage_limit");

    await setQuota({ daily_image_count: 0, total_bytes_per_user: 0 });
    expect((await upload(axue, { name: "4.png", bytes: PNG })).statusCode).toBe(201);
  });

  it("配额按用户隔离", async () => {
    await setQuota({ daily_image_count: 1, total_bytes_per_user: 0 });
    expect((await upload(axue, { name: "a.png", bytes: PNG })).statusCode).toBe(201);
    // axue 用满了，admin 仍可上传
    expect((await upload(admin, { name: "b.png", bytes: PNG })).statusCode).toBe(201);
  });

  it("quota 接口返回用量与限额", async () => {
    await setQuota({ daily_image_count: 5, total_bytes_per_user: 1024 });
    await upload(axue, { name: "a.png", bytes: PNG });

    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/uploads/quota`,
      headers: headers(axue),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      enabled: boolean;
      used_today: number;
      daily_limit: number;
      used_bytes: number;
      total_limit: number;
    };
    expect(body.enabled).toBe(true);
    expect(body.used_today).toBe(1);
    expect(body.daily_limit).toBe(5);
    expect(body.used_bytes).toBe(PNG.length);
    expect(body.total_limit).toBe(1024);
  });
});
