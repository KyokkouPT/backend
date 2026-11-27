import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * D1 · 站务种子管理。
 *
 * 覆盖：列表筛选/分页、内容类改动（含审计）、结构类改动的权限边界、
 * 标签去重、字段值按类型校验、以及分区字段定义的编辑。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function firstTorrentId(): Promise<number> {
  const res = await ctx.app.inject({
    method: "GET",
    url: `${API_PREFIX}/staff/torrents?limit=1`,
    headers: headers(admin),
  });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { items: { id: number }[] };
  return body.items[0]!.id;
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue", TEST_PASSWORD);
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("站务种子列表", () => {
  it("返回分页列表与总数", async () => {
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents?limit=3`,
      headers: headers(admin),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: { id: number; status: string; info_hash: string }[];
      next_cursor: number | null;
      total: number;
    };
    expect(body.items).toHaveLength(3);
    expect(body.items[0]?.info_hash).toHaveLength(40);
    expect(body.next_cursor).toBeGreaterThan(0);
    expect(body.total).toBeGreaterThanOrEqual(8);

    const next = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents?limit=3&cursor=${String(body.next_cursor)}`,
      headers: headers(admin),
    });
    const nextBody = next.json() as { items: { id: number }[] };
    const firstIds = body.items.map((item) => item.id);
    expect(nextBody.items.every((item) => !firstIds.includes(item.id))).toBe(true);
  });

  it("支持分区、状态、促销、标题与上传者筛选", async () => {
    const bySection = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents?section=movie`,
      headers: headers(admin),
    });
    const sectionBody = bySection.json() as { items: { section: { slug: string } }[] };
    expect(sectionBody.items.length).toBeGreaterThan(0);
    expect(sectionBody.items.every((item) => item.section.slug === "movie")).toBe(true);

    const byPromo = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents?promo=free`,
      headers: headers(admin),
    });
    const promoBody = byPromo.json() as { items: { promo: string }[] };
    expect(promoBody.items.length).toBeGreaterThan(0);
    expect(promoBody.items.every((item) => item.promo === "free")).toBe(true);

    const byQuery = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents?q=dune`,
      headers: headers(admin),
    });
    const queryBody = byQuery.json() as { items: { name: string }[] };
    expect(queryBody.items).toHaveLength(1);
    expect(queryBody.items[0]?.name).toContain("Dune");

    const byUploader = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents?uploader=root`,
      headers: headers(admin),
    });
    const uploaderBody = byUploader.json() as { items: { uploader: { name: string } | null }[] };
    expect(uploaderBody.items.length).toBeGreaterThan(0);
    expect(uploaderBody.items.every((item) => item.uploader?.name === "root")).toBe(true);

    // 非法促销值被忽略，不应报错也不应过滤成空。
    const invalidPromo = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents?promo=bogus`,
      headers: headers(admin),
    });
    expect(invalidPromo.statusCode).toBe(200);
    expect((invalidPromo.json() as { items: unknown[] }).items.length).toBeGreaterThan(0);
  });

  it("拒绝非 staff 访问", async () => {
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents`,
      headers: headers(user),
    });
    expect(res.statusCode).toBe(403);

    const [promoOptionsForbidden] = await Promise.all([
      ctx.app.inject({
        method: "GET",
        url: `${API_PREFIX}/staff/torrents/promo-options`,
        headers: headers(user),
      }),
    ]);
    expect(promoOptionsForbidden.statusCode).toBe(403);
  });
});

describe("站务种子详情", () => {
  it("返回标签、meta 与分区字段定义", async () => {
    const id = await firstTorrentId();
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      id: number;
      tags: string[];
      meta: Record<string, unknown>;
      section_fields: { key: string }[];
    };
    expect(body.id).toBe(id);
    expect(Array.isArray(body.tags)).toBe(true);
    expect(typeof body.meta).toBe("object");
    expect(body.section_fields.length).toBeGreaterThan(0);
  });

  it("不存在的种子返回 404", async () => {
    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents/999999`,
      headers: headers(admin),
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("修改种子", () => {
  it("改促销立即生效、写审计，并标记影响流量", async () => {
    const id = await firstTorrentId();
    const before = await ctx.db
      .selectFrom("torrents")
      .select("promo")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { promo: "2x" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { changed: string[]; affects_traffic: boolean };
    expect(body.changed).toContain("promo");
    expect(body.affects_traffic).toBe(true);

    const after = await ctx.db
      .selectFrom("torrents")
      .select("promo")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(after.promo).toBe("2x");
    expect(after.promo).not.toBe(before.promo);

    const audit = await ctx.db
      .selectFrom("audit_logs")
      .select(["action", "detail_json"])
      .where("action", "=", "torrent.update")
      .where("target_id", "=", String(id))
      .executeTakeFirst();
    expect(audit?.detail_json).toContain("promo");
  });

  it("改零魔、标题、描述", async () => {
    const id = await firstTorrentId();
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { zero_bonus: true, name: "D1 改名验证", description: "D1 描述" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { changed: string[] };
    expect(body.changed).toEqual(expect.arrayContaining(["zero_bonus", "name", "description"]));
    expect(body.changed).not.toContain("promo");

    const row = await ctx.db
      .selectFrom("torrents")
      .select(["name", "zero_bonus", "description"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.name).toBe("D1 改名验证");
    expect(Number(row.zero_bonus)).toBe(1);
    expect(row.description).toBe("D1 描述");
  });

  it("重复提交相同值不产生变更与审计", async () => {
    const id = await firstTorrentId();
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { promo: "2x" },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { changed: string[] }).changed).toEqual([]);
  });

  it("标签去重并限制最多 8 个", async () => {
    const id = await firstTorrentId();
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { tags: ["中字", "中字", "HDR", "  中字  "] },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { changed: string[] }).changed).toContain("tags");

    const tags = await ctx.db
      .selectFrom("torrent_tags as tt")
      .innerJoin("tags as tg", "tg.id", "tt.tag_id")
      .select("tg.name as name")
      .where("tt.torrent_id", "=", id)
      .orderBy("tg.name", "asc")
      .execute();
    expect(tags.map((tag) => tag.name)).toEqual(["HDR", "中字"]);

    const tooMany = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { tags: Array.from({ length: 9 }, (_, index) => `tag${String(index)}`) },
    });
    expect(tooMany.statusCode).toBe(400);
  });

  it("普通用户既不能改内容也不能改分区", async () => {
    const id = await firstTorrentId();
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(user),
      payload: { promo: "free" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("有 staff.review 但无 staff.settings 时只能改内容、不能改分区", async () => {
    // 内置等级都带 staff.settings，所以临时造一个只有 staff.review 的等级来验证边界。
    const limitedSlug = `qa-review-only-${String(Date.now())}`;
    await ctx.db
      .insertInto("classes")
      .values({
        slug: limitedSlug,
        name: "QA 仅审核",
        rank: 60,
        badge: null,
        color: null,
        description: "测试用",
        // staff.available 是硬门控：缺它时全部 staff.* 权限都会被忽略。
        permissions_json: JSON.stringify(["staff.available", "staff.access", "staff.review"]),
        invite_quota: 0,
        auto_approve_quota: 0,
        promote_rule_json: null,
        demote_rule_json: null,
        promote_grace_days: 0,
        demote_grace_days: 0,
        lock_manual: 0,
        manual_grantable: 1,
        visible: 0,
        exempt_hr: 0,
        exempt_ratio_matrix: 0,
        created_at: Date.now(),
        updated_at: Date.now(),
      })
      .execute();
    const classRow = await ctx.db
      .selectFrom("classes")
      .select("id")
      .where("slug", "=", limitedSlug)
      .executeTakeFirstOrThrow();
    await ctx.db
      .updateTable("users")
      .set({ class_id: Number(classRow.id), class_key: limitedSlug })
      .where("id", "=", user.userId)
      .execute();

    const limited = await login(ctx.app, "axue", TEST_PASSWORD);
    const id = await firstTorrentId();

    // 内容类改动允许
    const content = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(limited),
      payload: { promo: "30" },
    });
    expect(content.statusCode).toBe(200);

    // 结构类改动被拒
    const structure = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(limited),
      payload: { section: "ebook", category: "ebook-epub" },
    });
    expect(structure.statusCode).toBe(403);
    expect((structure.json() as { code: string }).code).toBe("forbidden");
  });

  it("分类必须属于目标分区", async () => {
    const id = await firstTorrentId();
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { section: "music", category: "movie-film" },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("invalid_category");
  });

  it("改分区会同步分类并按新分区校验字段", async () => {
    const id = await firstTorrentId();
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { section: "music", category: "music-lossless" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { changed: string[] };
    expect(body.changed).toEqual(expect.arrayContaining(["section", "category"]));

    const row = await ctx.db
      .selectFrom("torrents as t")
      .innerJoin("sections as s", "s.id", "t.section_id")
      .innerJoin("categories as c", "c.id", "t.category_id")
      .select(["s.slug as section", "c.slug as category"])
      .where("t.id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.section).toBe("music");
    expect(row.category).toBe("music-lossless");
  });

  it("缺少 CSRF 时拒绝", async () => {
    const id = await firstTorrentId();
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: { cookie: admin.cookieHeader },
      payload: { promo: "free" },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("字段值按类型校验", () => {
  it("非法数字被拒绝，合法值同时写入数值列", async () => {
    const id = await firstTorrentId();
    const detail = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
    });
    const sectionFields = (detail.json() as { section_fields: { key: string; type: string }[] })
      .section_fields;

    // 造一个 number 字段，验证规范化路径。
    const section = await ctx.db
      .selectFrom("torrents as t")
      .innerJoin("sections as s", "s.id", "t.section_id")
      .select(["s.id as id", "s.config_json as config_json"])
      .where("t.id", "=", id)
      .executeTakeFirstOrThrow();
    const config = JSON.parse(section.config_json) as { fields: unknown[] };
    config.fields = [
      ...config.fields,
      {
        key: "qa_year",
        label: "QA 年份",
        type: "number",
        required: false,
        filterable: true,
        display_order: 99,
      },
    ];
    await ctx.db
      .updateTable("sections")
      .set({ config_json: JSON.stringify(config) })
      .where("id", "=", section.id)
      .execute();

    const bad = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { meta: { ...buildMeta(sectionFields), qa_year: "not-a-number" } },
    });
    expect(bad.statusCode).toBe(400);
    expect((bad.json() as { code: string }).code).toBe("field_invalid");

    const good = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { meta: { ...buildMeta(sectionFields), qa_year: 2023 } },
    });
    expect(good.statusCode).toBe(200);

    const stored = await ctx.db
      .selectFrom("torrent_field_values")
      .select(["value_text", "value_number"])
      .where("torrent_id", "=", id)
      .where("field_key", "=", "qa_year")
      .executeTakeFirst();
    expect(stored?.value_text).toBe("2023");
    expect(Number(stored?.value_number)).toBe(2023);
  });

  it("清空字段值会同步删除字段值行", async () => {
    const id = await firstTorrentId();
    const res = await ctx.app.inject({
      method: "PATCH",
      url: `${API_PREFIX}/staff/torrents/${String(id)}`,
      headers: headers(admin),
      payload: { meta: {} },
    });
    // 目标分区若有必填字段会被拒绝；否则应清空。
    if (res.statusCode === 400) {
      expect((res.json() as { code: string }).code).toBe("field_required");
      return;
    }
    expect(res.statusCode).toBe(200);
    const rows = await ctx.db
      .selectFrom("torrent_field_values")
      .select("id")
      .where("torrent_id", "=", id)
      .execute();
    expect(rows).toHaveLength(0);
  });
});

describe("分区字段编辑", () => {
  it("返回字段定义并可整体替换", async () => {
    const list = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/sections`,
      headers: headers(admin),
    });
    expect(list.statusCode).toBe(200);
    const sections = (list.json() as { items: { slug: string; fields: unknown[] }[] }).items;
    const movie = sections.find((item) => item.slug === "movie");
    expect(movie).toBeTruthy();
    expect(Array.isArray(movie?.fields)).toBe(true);

    const res = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/sections/movie`,
      headers: headers(admin),
      payload: {
        fields: [
          {
            key: "resolution",
            label: "分辨率",
            type: "select",
            options: ["2160p", "1080p", "720p", "480p"],
            required: true,
            filterable: true,
          },
          {
            key: "qa_flag",
            label: "QA 标记",
            type: "boolean",
            required: false,
            filterable: true,
          },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; orphaned_fields: string[] };
    expect(body.ok).toBe(true);
    // source / codec 等被删除的字段若已有数据，应出现在孤儿列表里。
    expect(Array.isArray(body.orphaned_fields)).toBe(true);

    const reloaded = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/sections`,
      headers: headers(admin),
    });
    const movieAfter = (reloaded.json() as { items: { slug: string; fields: { key: string }[] }[] }).items.find(
      (item) => item.slug === "movie",
    );
    expect(movieAfter?.fields.map((field) => field.key)).toEqual(["resolution", "qa_flag"]);
  });

  it("选项型字段必须有选项、key 不能重复", async () => {
    const noOptions = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/sections/movie`,
      headers: headers(admin),
      payload: {
        fields: [
          { key: "a", label: "A", type: "select", required: false, filterable: true },
        ],
      },
    });
    expect(noOptions.statusCode).toBe(400);
    expect((noOptions.json() as { code: string }).code).toBe("field_options_required");

    const duplicate = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/sections/movie`,
      headers: headers(admin),
      payload: {
        fields: [
          { key: "a", label: "A", type: "text", required: false, filterable: true },
          { key: "a", label: "A2", type: "text", required: false, filterable: true },
        ],
      },
    });
    expect(duplicate.statusCode).toBe(400);
    expect((duplicate.json() as { code: string }).code).toBe("duplicate_field_key");
  });

  it("非 settings 权限不能改字段", async () => {
    const res = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/sections/movie`,
      headers: headers(user),
      payload: { fields: [] },
    });
    expect(res.statusCode).toBe(403);
  });
});

/** 用详情返回的字段定义拼一份必填字段都填上的 meta。 */
function buildMeta(fields: { key: string; type: string; required?: boolean; options?: string[] }[]) {
  const meta: Record<string, string | number | boolean> = {};
  for (const field of fields) {
    if (field.type === "number") meta[field.key] = 2020;
    else if (field.type === "boolean") meta[field.key] = true;
    else meta[field.key] = field.options?.[0] ?? "x";
  }
  return meta;
}
