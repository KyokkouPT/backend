import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";
import { parseSubtitleFilename } from "../src/lib/subtitles.js";
import { hashPassword } from "../src/auth/password.js";

/**
 * F4 · 字幕。
 *
 * 重点：
 * 1. 文件名/扩展名/语言的白名单（挡路径穿越、挡二进制字幕格式）；
 * 2. 下载计数 hits 递增；
 * 3. 匿名对别人隐藏、对本人和站务可见；
 * 4. 重复（同种子+同语言+同标题）被拒；站务删除要理由并写审计。
 */

let ctx: TestContext;
let axue: LoggedIn;
let root: LoggedIn;
let admin: LoggedIn;
let torrentId = 0;
/** root/lightbringer 是 staff；这里的"普通用户视角"需要一个干净账号。 */
let plain: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

/** 手动拼 multipart 体，避免依赖 form-data 包。 */
function multipart(fields: Record<string, string>, file: { name: string; body: string }) {
  const boundary = "----kptestboundary";
  const chunks: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`);
  }
  chunks.push(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n${file.body}\r\n`,
  );
  chunks.push(`--${boundary}--\r\n`);
  return { body: Buffer.from(chunks.join(""), "utf8"), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function upload(
  session: LoggedIn,
  input: { lang?: string; title?: string; filename?: string; anonymous?: string; body?: string },
) {
  const payload = multipart(
    {
      lang: input.lang ?? "zh",
      title: input.title ?? "简体中文",
      filename: input.filename ?? "movie.chs.srt",
      ...(input.anonymous === undefined ? {} : { anonymous: input.anonymous }),
    },
    { name: input.filename ?? "movie.chs.srt", body: input.body ?? "1\n00:00:01,000 --> 00:00:02,000\n字幕\n" },
  );
  return ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/torrents/${String(torrentId)}/subtitles`,
    headers: { ...headers(session), "content-type": payload.contentType },
    payload: payload.body,
  });
}

async function list(session?: LoggedIn) {
  const res = await ctx.app.inject({
    method: "GET",
    url: `${API_PREFIX}/torrents/${String(torrentId)}/subtitles`,
    ...(session ? { headers: headers(session) } : {}),
  });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    items: {
      id: number;
      lang: string;
      lang_label: string;
      title: string;
      filename: string;
      hits: number;
      uploader_name: string | null;
      anonymous: boolean;
      can_delete: boolean;
    }[];
    can_upload: boolean;
    cannot_reason: string | null;
    max_bytes: number;
  };
}

beforeAll(async () => {
  ctx = await createTestContext();
  axue = await login(ctx.app, "axue", TEST_PASSWORD);
  root = await login(ctx.app, "root", TEST_PASSWORD);
  admin = await login(ctx.app, "lightbringer");
  const torrent = await ctx.db
    .selectFrom("torrents")
    .select("id")
    .where("status", "=", "approved")
    .where("deleted_at", "is", null)
    .executeTakeFirstOrThrow();
  torrentId = Number(torrent.id);

  const now = Date.now();
  const plainClass = await ctx.db
    .selectFrom("classes")
    .select("id")
    .where("slug", "=", "user")
    .executeTakeFirstOrThrow();
  await ctx.db
    .insertInto("users")
    .values({
      username: "plainsub",
      email: "plainsub@example.com",
      password_hash: await hashPassword(TEST_PASSWORD),
      passkey: `plainsub${String(now)}`.slice(0, 32),
      role: "user",
      class_key: "user",
      class_id: Number(plainClass.id),
      status: "active",
      uploaded: 0,
      downloaded: 0,
      raw_uploaded: 0,
      raw_downloaded: 0,
      bonus: 0,
      seed_points: 0,
      seedtime: 0,
      warnings: 0,
      invite_balance: 0,
      max_class_once: 1,
      created_at: now,
    })
    .onConflict((oc) => oc.column("username").doNothing())
    .execute();
  plain = await login(ctx.app, "plainsub", TEST_PASSWORD);
});

beforeEach(async () => {
  await ctx.db.deleteFrom("subtitles").execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("文件名与语言白名单", () => {
  it("剥掉路径，只留文件名", () => {
    expect(parseSubtitleFilename("../../etc/passwd.srt")).toEqual({ filename: "passwd.srt", ext: "srt" });
    // Windows 路径：反斜杠必须写成 String.raw，否则会被当成转义符。
    expect(parseSubtitleFilename(String.raw`C:\temp\a.ass`)).toEqual({
      filename: "a.ass",
      ext: "ass",
    });
  });

  it("拒绝没有扩展名或不在白名单的扩展名", () => {
    expect(() => parseSubtitleFilename("noext")).toThrow();
    expect(() => parseSubtitleFilename("malware.exe")).toThrow();
    expect(() => parseSubtitleFilename("video.mkv")).toThrow();
  });

  it("上传时拒绝不支持的语言与扩展名", async () => {
    expect((await upload(axue, { lang: "xx" })).statusCode).toBe(400);
    expect((await upload(axue, { filename: "a.exe" })).statusCode).toBe(400);
  });
});

describe("上传与列表", () => {
  it("上传成功，列表带语言标签与文件名", async () => {
    const res = await upload(axue, {});
    expect(res.statusCode).toBe(201);

    const data = await list(root);
    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.lang).toBe("zh");
    expect(data.items[0]!.lang_label).toBe("简体中文");
    expect(data.items[0]!.filename).toBe("movie.chs.srt");
    expect(data.items[0]!.hits).toBe(0);
    expect(data.max_bytes).toBeGreaterThan(0);
  });

  it("重复（同语言同标题）被拒", async () => {
    expect((await upload(axue, {})).statusCode).toBe(201);
    const dup = await upload(root, {});
    expect(dup.statusCode).toBe(400);
    expect((dup.json() as { code: string }).code).toBe("subtitle_duplicate");

    // 换个标题就能传
    expect((await upload(root, { title: "繁体中文 v2" })).statusCode).toBe(201);
  });

  it("匿名上传对别人隐藏、对本人与站务可见", async () => {
    await upload(axue, { anonymous: "1" });

    const asPlain = await list(plain);
    expect(asPlain.items[0]!.uploader_name).toBeNull();
    expect(asPlain.items[0]!.anonymous).toBe(true);

    const asSelf = await list(axue);
    expect(asSelf.items[0]!.uploader_name).toBe("axue");

    const asAdmin = await list(admin);
    expect(asAdmin.items[0]!.uploader_name).toBe("axue");
  });

  it("未登录可看列表但不能上传", async () => {
    await upload(axue, {});
    const anon = await list();
    expect(anon.items).toHaveLength(1);
    expect(anon.can_upload).toBe(false);
    expect(anon.cannot_reason).toContain("登录");
  });

  it("缺 CSRF 被拒", async () => {
    const payload = multipart({ lang: "zh", title: "t", filename: "a.srt" }, { name: "a.srt", body: "x" });
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents/${String(torrentId)}/subtitles`,
      headers: { cookie: axue.cookieHeader, "content-type": payload.contentType },
      payload: payload.body,
    });
    expect(res.statusCode).toBe(403);
  });

  it("超大文件被拒", async () => {
    const res = await upload(axue, { body: "x".repeat(3 * 1024 * 1024) });
    expect(res.statusCode).toBe(400);
  });
});

describe("下载", () => {
  it("下载返回文件并累加 hits", async () => {
    await upload(axue, {});
    const item = (await list(root)).items[0]!;

    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/subtitles/${String(item.id)}/download`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(String(res.headers["content-disposition"])).toContain("filename*=UTF-8''");
    expect(res.rawPayload.toString("utf8")).toContain("字幕");

    const after = await list(root);
    expect(after.items[0]!.hits).toBe(1);
  });

  it("不存在的字幕 404", async () => {
    const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/subtitles/999999/download` });
    expect(res.statusCode).toBe(404);
  });
});

describe("删除", () => {
  it("作者自删不需要理由", async () => {
    await upload(axue, {});
    const item = (await list(axue)).items[0]!;
    const res = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/subtitles/${String(item.id)}`,
      headers: headers(axue),
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect((await list(axue)).items).toHaveLength(0);
  });

  it("别人删不了；站务删需要理由并写审计", async () => {
    await upload(axue, {});
    const item = (await list(plain)).items[0]!;

    // 普通用户既不是作者也没有 subtitle.manage
    const denied = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/subtitles/${String(item.id)}`,
      headers: headers(plain),
      payload: {},
    });
    expect(denied.statusCode).toBe(403);

    const noReason = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/subtitles/${String(item.id)}`,
      headers: headers(admin),
      payload: { reason: "x" },
    });
    expect(noReason.statusCode).toBe(400);

    const ok = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/subtitles/${String(item.id)}`,
      headers: headers(admin),
      payload: { reason: "字幕错误" },
    });
    expect(ok.statusCode).toBe(200);

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select("detail_json")
      .where("action", "=", "subtitle.delete")
      .where("target_id", "=", String(item.id))
      .executeTakeFirst();
    expect(audit?.detail_json).toContain("字幕错误");
  });

  it("重复删除 400", async () => {
    await upload(axue, {});
    const item = (await list(axue)).items[0]!;
    await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/subtitles/${String(item.id)}`,
      headers: headers(axue),
      payload: {},
    });
    const again = await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/subtitles/${String(item.id)}`,
      headers: headers(axue),
      payload: {},
    });
    expect(again.statusCode).toBe(400);
  });
});
