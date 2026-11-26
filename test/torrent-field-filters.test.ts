import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX, type SectionField } from "@kyokkou/contracts";
import { encodeBencode, parseTorrent } from "../src/lib/bencode.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * C 阶段 · 分区字段筛选契约。
 *
 * 覆盖：文本子串、选项精确、布尔归一化、数字精确与区间、未过滤字段忽略、
 * 未知字段忽略、跨分区字段不生效、RSS 与浏览页结果一致。
 */

let ctx: TestContext;
let user: LoggedIn;
let admin: LoggedIn;
const uploaded: number[] = [];

const BOOLEAN_SECTION = "fieldtest";
const BOOLEAN_CATEGORY = "fieldtest-main";

function makeTorrent(name: string): Buffer {
  return encodeBencode({
    announce: "http://old.example/announce",
    info: {
      name,
      "piece length": 16384,
      pieces: Buffer.alloc(20, 3),
      length: 2 * 1024 * 1024,
    },
  });
}

function multipart(file: Buffer, fields: Record<string, string>): { body: Buffer; contentType: string } {
  const boundary = "----kyokkou-field-boundary";
  const chunks: Buffer[] = [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="f.torrent"\r\nContent-Type: application/x-bittorrent\r\n\r\n`,
    ),
    file,
    Buffer.from("\r\n"),
  ];
  for (const [key, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

function headers(session: LoggedIn, contentType?: string): Record<string, string> {
  return {
    cookie: session.cookieHeader,
    "x-csrf-token": session.csrfToken,
    ...(contentType ? { "content-type": contentType } : {}),
  };
}

const field = (
  key: string,
  label: string,
  type: SectionField["type"],
  options: string[] | undefined,
  filterable: boolean,
  displayOrder: number,
): SectionField => ({
  key,
  label,
  type,
  ...(options ? { options } : {}),
  required: false,
  filterable,
  display_order: displayOrder,
});

async function createFieldSection(): Promise<void> {
  const sectionFields: SectionField[] = [
    field("resolution", "分辨率", "select", ["2160p", "1080p"], true, 0),
    field("year", "年份", "number", undefined, true, 1),
    field("remux", "原盘", "boolean", undefined, true, 2),
    field("group", "发布组", "text", undefined, true, 3),
    field("internal", "内部备注", "text", undefined, false, 4),
  ];

  const created = await ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/staff/sections`,
    headers: headers(admin),
    payload: { slug: BOOLEAN_SECTION, name: "字段测试", review_mode: "post" },
  });
  expect(created.statusCode).toBe(201);

  const sectionRow = await ctx.db
    .selectFrom("sections")
    .select("id")
    .where("slug", "=", BOOLEAN_SECTION)
    .executeTakeFirstOrThrow();

  await ctx.db
    .updateTable("sections")
    .set({ config_json: JSON.stringify({ fields: sectionFields, charter: {} }) })
    .where("id", "=", sectionRow.id)
    .execute();

  await ctx.db
    .insertInto("categories")
    .values({
      section_id: Number(sectionRow.id),
      slug: BOOLEAN_CATEGORY,
      name: "默认",
      display_order: 0,
    })
    .execute();
}

async function uploadTorrent(
  name: string,
  meta: Record<string, string | number | boolean>,
): Promise<number> {
  const torrent = makeTorrent(name);
  const payload = multipart(torrent, {
    section: BOOLEAN_SECTION,
    category: BOOLEAN_CATEGORY,
    name,
    meta: JSON.stringify(meta),
  });
  const res = await ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/torrents`,
    headers: headers(user, payload.contentType),
    payload: payload.body,
  });
  expect(res.statusCode).toBe(201);
  const id = (res.json() as { id: number }).id;
  uploaded.push(id);
  return id;
}

async function approveAll(): Promise<void> {
  // 上传后可能因为审核策略进入 pending，这里用真实审核接口通过，保持状态一致。
  for (const id of uploaded) {
    const row = await ctx.db.selectFrom("torrents").select("status").where("id", "=", id).executeTakeFirstOrThrow();
    if (row.status === "pending") {
      const res = await ctx.app.inject({
        method: "POST",
        url: `${API_PREFIX}/staff/review/${String(id)}/approve`,
        headers: headers(admin),
        payload: {},
      });
      expect(res.statusCode).toBe(200);
    }
  }
  for (const id of uploaded) {
    const row = await ctx.db.selectFrom("torrents").select("status").where("id", "=", id).executeTakeFirstOrThrow();
    expect(row.status).toBe("approved");
  }
}

async function listIds(query: string): Promise<number[]> {
  const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/torrents?${query}` });
  expect(res.statusCode).toBe(200);
  return (res.json() as { items: { id: number }[] }).items.map((item) => item.id);
}

beforeAll(async () => {
  ctx = await createTestContext();
  user = await login(ctx.app, "axue", TEST_PASSWORD);
  admin = await login(ctx.app, "lightbringer");

  // 造一个带四种类型字段的分区，并写入样本种子。
  await createFieldSection();

  // 种子：年份 / 布尔 / 文本组合
  await uploadTorrent("Filter.Alpha.2020.2160p-GROUPX", {
    resolution: "2160p",
    year: 2020,
    remux: true,
    group: "GROUPX",
    internal: "north",
  });
  await uploadTorrent("Filter.Beta.2024.1080p-GROUPY", {
    resolution: "1080p",
    year: 2024,
    remux: false,
    group: "GROUPY",
    internal: "south",
  });
  await uploadTorrent("Filter.Gamma.2022.2160p-groupx", {
    resolution: "2160p",
    year: 2022,
    remux: true,
    group: "groupx",
    internal: "east",
  });

  await approveAll();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("分区字段筛选", () => {
  it("按选项精确匹配", async () => {
    const ids = await listIds(`section=${BOOLEAN_SECTION}&field.resolution=2160p`);
    expect(ids).toHaveLength(2);

    const none = await listIds(`section=${BOOLEAN_SECTION}&field.resolution=720p`);
    expect(none).toHaveLength(0);
  });

  it("按布尔筛选并把 true/false 与 1/0 视为等价", async () => {
    const trueIds = await listIds(`section=${BOOLEAN_SECTION}&field.remux=true`);
    expect(trueIds).toHaveLength(2);

    expect(await listIds(`section=${BOOLEAN_SECTION}&field.remux=1`)).toEqual(trueIds);
    expect(await listIds(`section=${BOOLEAN_SECTION}&field.remux=yes`)).toEqual(trueIds);

    const falseIds = await listIds(`section=${BOOLEAN_SECTION}&field.remux=false`);
    expect(falseIds).toHaveLength(1);
    expect(await listIds(`section=${BOOLEAN_SECTION}&field.remux=0`)).toEqual(falseIds);
  });

  it("按数字筛选支持精确值与闭区间", async () => {
    const exact = await listIds(`section=${BOOLEAN_SECTION}&field.year=2024`);
    expect(exact).toHaveLength(1);

    const range = await listIds(`section=${BOOLEAN_SECTION}&field.year.min=2020&field.year.max=2022`);
    expect(range).toHaveLength(2);

    const from = await listIds(`section=${BOOLEAN_SECTION}&field.year.min=2023`);
    expect(from).toHaveLength(1);
  });

  it("按文本筛选是大小写不敏感的子串匹配", async () => {
    const ids = await listIds(`section=${BOOLEAN_SECTION}&field.group=groupx`);
    expect(ids).toHaveLength(2);

    expect(await listIds(`section=${BOOLEAN_SECTION}&field.group=GROUPY`)).toHaveLength(1);

    // 子串："ROUP" 能同时命中 GROUPX / GROUPY / groupx
    expect(await listIds(`section=${BOOLEAN_SECTION}&field.group=ROUP`)).toHaveLength(3);

    // LIKE 元字符被转义，不应退化成通配符
    expect(await listIds(`section=${BOOLEAN_SECTION}&field.group=%25`)).toHaveLength(0);
  });

  it("忽略未标记 filterable 的字段与未知字段", async () => {
    const notFilterable = await listIds(`section=${BOOLEAN_SECTION}&field.internal=north`);
    expect(notFilterable).toHaveLength(3);

    const unknown = await listIds(`section=${BOOLEAN_SECTION}&field.nope=whatever`);
    expect(unknown).toHaveLength(3);
  });

  it("切到其它分区时不应用该分区的字段", async () => {
    // movie 分区没有 year 字段，条件应被忽略而不是返回空。
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents?section=movie&field.year=2024`,
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { items: unknown[] }).items.length).toBeGreaterThan(0);
  });

  it("多条件组合取交集", async () => {
    const ids = await listIds(`section=${BOOLEAN_SECTION}&field.resolution=2160p&field.remux=true&field.year.min=2021`);
    expect(ids).toHaveLength(1);
  });
});

describe("RSS 与浏览页筛选一致", () => {
  it("相同筛选参数返回相同条目集合", async () => {
    const passkey = (
      await ctx.db.selectFrom("users").select("passkey").where("username", "=", "axue").executeTakeFirstOrThrow()
    ).passkey;

    for (const query of [
      `section=${BOOLEAN_SECTION}&field.resolution=2160p`,
      `section=${BOOLEAN_SECTION}&field.remux=true&field.year.min=2021`,
      `section=${BOOLEAN_SECTION}&field.group=groupx`,
    ]) {
      const browse = await listIds(query);
      const rss = await ctx.app.inject({ method: "GET", url: `/rss?passkey=${passkey}&${query}` });
      expect(rss.statusCode).toBe(200);
      const rssIds = [...rss.body.matchAll(/kyokkou:t(\d+)/g)].map((match) => Number(match[1]));
      expect(new Set(rssIds)).toEqual(new Set(browse));
    }
  });

  it("RSS 使用与浏览页相同的默认排序与 cat 别名", async () => {
    const passkey = (
      await ctx.db.selectFrom("users").select("passkey").where("username", "=", "axue").executeTakeFirstOrThrow()
    ).passkey;

    const res = await ctx.app.inject({
      method: "GET",
      url: `/rss?passkey=${passkey}&section=${BOOLEAN_SECTION}&cat=${BOOLEAN_CATEGORY}`,
    });
    expect(res.statusCode).toBe(200);
    expect([...res.body.matchAll(/kyokkou:t(\d+)/g)]).toHaveLength(3);
  });
});

describe("上传字段规范化", () => {
  it("布尔字段存 1/0，数字字段同时写入数值列", async () => {
    const id = await uploadTorrent("Filter.Delta.2024.1080p-GROUPZ", {
      resolution: "1080p",
      year: 2024,
      remux: false,
      group: "GROUPZ",
    });

    const rows = await ctx.db
      .selectFrom("torrent_field_values")
      .select(["field_key", "value_text", "value_number"])
      .where("torrent_id", "=", id)
      .orderBy("field_key", "asc")
      .execute();

    const byKey = new Map(rows.map((row) => [row.field_key, row]));
    expect(byKey.get("remux")?.value_text).toBe("0");
    expect(byKey.get("remux")?.value_number).toBeNull();
    expect(byKey.get("year")?.value_text).toBe("2024");
    expect(Number(byKey.get("year")?.value_number)).toBe(2024);
  });

  it("不合法字段值被拒绝", async () => {
    const torrent = makeTorrent("Filter.Bad.2024");
    const payload = multipart(torrent, {
      section: BOOLEAN_SECTION,
      category: BOOLEAN_CATEGORY,
      name: "Filter.Bad.2024",
      meta: JSON.stringify({ year: "not-a-number" }),
    });
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/torrents`,
      headers: headers(user, payload.contentType),
      payload: payload.body,
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("field_invalid");
  });
});

describe("分页与筛选一致", () => {
  it("cursor 只在 added_desc 下生效，其它排序忽略 cursor", async () => {
    const first = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents?section=${BOOLEAN_SECTION}&limit=2`,
    });
    const firstBody = first.json() as { items: { id: number }[]; next_cursor: string | null };
    expect(firstBody.items).toHaveLength(2);
    expect(firstBody.next_cursor).toBeTruthy();

    const second = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents?section=${BOOLEAN_SECTION}&limit=2&cursor=${String(firstBody.next_cursor)}`,
    });
    const secondBody = second.json() as { items: { id: number }[] };
    expect(secondBody.items.length).toBeGreaterThan(0);
    const firstIds = firstBody.items.map((item) => item.id);
    expect(secondBody.items.every((item) => !firstIds.includes(item.id))).toBe(true);

    const seeded = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/torrents?section=${BOOLEAN_SECTION}&sort=seeders_desc&cursor=999999`,
    });
    expect(seeded.statusCode).toBe(200);
    expect((seeded.json() as { items: unknown[] }).items.length).toBeGreaterThan(0);
  });
});

describe("字段筛选输入解析", () => {
  it("解析重复参数与区间边界", async () => {
    const { parseFieldFilters } = await import("../src/lib/torrent-fields.js");
    const fields: SectionField[] = [
      field("year", "年份", "number", undefined, true, 0),
      field("remux", "原盘", "boolean", undefined, true, 1),
      field("group", "发布组", "text", undefined, true, 2),
      field("internal", "内部", "text", undefined, false, 3),
    ];

    expect(parseFieldFilters({ "field.year": "2020", "field.year.min": "2019" }, fields)).toEqual([
      { key: "year", kind: "number", value: 2020, min: 2019 },
    ]);
    expect(parseFieldFilters({ "field.remux": "TRUE" }, fields)).toEqual([
      { key: "remux", kind: "equals", value: "1", mode: "exact" },
    ]);
    expect(parseFieldFilters({ "field.group": " X " }, fields)).toEqual([
      { key: "group", kind: "equals", value: "X", mode: "contains" },
    ]);
    expect(parseFieldFilters({ "field.internal": "x" }, fields)).toEqual([]);
    expect(parseFieldFilters({ "field.missing": "x" }, fields)).toEqual([]);
    expect(parseFieldFilters({ "field.year.min": "abc" }, fields)).toEqual([]);
  });
});
