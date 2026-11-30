import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";
import { isPageVisible, normalizeSlug } from "../src/lib/custom-pages.js";

/**
 * 自定义 Markdown 页面。
 *
 * 重点：
 * 1. slug 规则（小写字母/数字/连字符）与唯一性；
 * 2. 草稿对普通用户**不可见**（404，不是 403 —— 403 会泄露草稿存在）；
 * 3. `min_class_rank` 门槛：0 = 游客可见，>0 = 必须登录且 rank 够；
 * 4. 只有 published + show_in_nav 的页面进导航；
 * 5. 写操作要权限 + CSRF + 审计。
 */

let ctx: TestContext;
let admin: LoggedIn;
let axue: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function createPage(
  payload: Partial<{
    slug: string;
    title: string;
    body: string;
    published: boolean;
    show_in_nav: boolean;
    nav_order: number;
    min_class_rank: number;
  }> = {},
) {
  return ctx.app.inject({
    method: "POST",
    url: `${API_PREFIX}/staff/pages`,
    headers: headers(admin),
    payload: {
      slug: payload.slug ?? "guide",
      title: payload.title ?? "新人指引",
      body: payload.body ?? "# 标题\n\n正文",
      published: payload.published ?? true,
      show_in_nav: payload.show_in_nav ?? false,
      nav_order: payload.nav_order ?? 100,
      min_class_rank: payload.min_class_rank ?? 0,
    },
  });
}

async function fetchPage(slug: string, session?: LoggedIn) {
  return ctx.app.inject({
    method: "GET",
    url: `${API_PREFIX}/pages/${slug}`,
    ...(session ? { headers: headers(session) } : {}),
  });
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  axue = await login(ctx.app, "axue", TEST_PASSWORD);
});

beforeEach(async () => {
  await ctx.db.deleteFrom("custom_pages").execute();
  await ctx.db.deleteFrom("audit_logs").where("action", "like", "page.%").execute();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("slug 规则", () => {
  it("接受小写字母/数字/连字符", () => {
    expect(normalizeSlug("guide")).toBe("guide");
    expect(normalizeSlug("new-user-guide")).toBe("new-user-guide");
    expect(normalizeSlug("  FAQ2024  ")).toBe("faq2024");
  });

  it("拒绝非法 slug", () => {
    for (const bad of ["", "a", "-abc", "abc-", "ab c", "ab_c", "ab/cd", "中文"]) {
      expect(() => normalizeSlug(bad), bad).toThrow();
    }
  });

  it("创建时校验并规范化", async () => {
    const bad = await createPage({ slug: "Bad_Slug" });
    expect(bad.statusCode).toBe(400);
    expect((bad.json() as { code: string }).code).toBe("invalid_slug");

    const ok = await createPage({ slug: "GUIDE" });
    expect(ok.statusCode).toBe(201);
    const row = await ctx.db.selectFrom("custom_pages").select("slug").executeTakeFirstOrThrow();
    expect(row.slug).toBe("guide");
  });

  it("slug 重复返回 409", async () => {
    expect((await createPage({ slug: "dup" })).statusCode).toBe(201);
    const again = await createPage({ slug: "dup", title: "另一个" });
    expect(again.statusCode).toBe(409);
    expect((again.json() as { code: string }).code).toBe("page_slug_taken");
  });
});

describe("可见性", () => {
  it("已发布且无门槛：游客可读", async () => {
    await createPage({ slug: "public-page" });
    const res = await fetchPage("public-page");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { title: string; body: string };
    expect(body.title).toBe("新人指引");
    expect(body.body).toContain("# 标题");
  });

  it("草稿对普通用户 404，对站务可见于管理列表", async () => {
    await createPage({ slug: "draft-page", published: false });

    expect((await fetchPage("draft-page")).statusCode).toBe(404);
    expect((await fetchPage("draft-page", axue)).statusCode).toBe(404);

    const staffList = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/pages`,
      headers: headers(admin),
    });
    expect(staffList.statusCode).toBe(200);
    const items = (staffList.json() as { items: { slug: string; published: boolean }[] }).items;
    expect(items.find((item) => item.slug === "draft-page")?.published).toBe(false);

    // 普通用户连管理接口都没有
    const denied = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/pages`,
      headers: headers(axue),
    });
    expect(denied.statusCode).toBe(403);
  });

  it("min_class_rank 门槛挡游客与低等级", async () => {
    const guideRank = await ctx.db
      .selectFrom("classes")
      .select("rank")
      .where("slug", "=", "user")
      .executeTakeFirstOrThrow();
    // 门槛设为「新用户之上 1 级」，确保 axue（新用户）过不去
    await createPage({ slug: "vip-only", min_class_rank: Number(guideRank.rank) + 1 });

    expect((await fetchPage("vip-only")).statusCode).toBe(404);
    expect((await fetchPage("vip-only", axue)).statusCode).toBe(404);
    // 站务等级高，能看
    expect((await fetchPage("vip-only", admin)).statusCode).toBe(200);
  });

  it("isPageVisible 是纯函数，便于将来复用", () => {
    expect(isPageVisible({ published: 0, min_class_rank: 0 }, { loggedIn: true, classRank: 999 })).toBe(false);
    expect(isPageVisible({ published: 1, min_class_rank: 0 }, { loggedIn: false, classRank: null })).toBe(true);
    expect(isPageVisible({ published: 1, min_class_rank: 10 }, { loggedIn: false, classRank: null })).toBe(false);
    expect(isPageVisible({ published: 1, min_class_rank: 10 }, { loggedIn: true, classRank: 10 })).toBe(true);
    expect(isPageVisible({ published: 1, min_class_rank: 10 }, { loggedIn: true, classRank: 9 })).toBe(false);
  });
});

describe("列表与导航", () => {
  it("列表只返回可见页面，按 nav_order 排序", async () => {
    await createPage({ slug: "b-page", title: "B", nav_order: 20 });
    await createPage({ slug: "a-page", title: "A", nav_order: 10 });
    await createPage({ slug: "hidden", title: "草稿", published: false });

    const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/pages` });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { items: { slug: string }[] }).items;
    expect(items.map((item) => item.slug)).toEqual(["a-page", "b-page"]);
  });

  it("只有已发布 + 勾选进导航的页面出现在 bootstrap.nav", async () => {
    await createPage({ slug: "in-nav", title: "导航页", show_in_nav: true, nav_order: 5 });
    await createPage({ slug: "not-in-nav", title: "不显示", show_in_nav: false });
    await createPage({ slug: "draft-nav", title: "草稿导航", show_in_nav: true, published: false });

    const res = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/bootstrap` });
    expect(res.statusCode).toBe(200);
    const nav = (res.json() as {
      nav: { site: { label?: string; items: { href: string; label: string }[] }[] };
    }).nav;

    const pageGroup = nav.site.find((group) => group.label === "页面");
    expect(pageGroup).toBeTruthy();
    expect(pageGroup!.items.map((item) => item.href)).toEqual(["/p/in-nav"]);
    expect(pageGroup!.items[0]!.label).toBe("导航页");
  });
});

describe("管理与审计", () => {
  it("更新可以只改一部分字段", async () => {
    const created = await createPage({ slug: "edit-me", title: "旧标题", published: false });
    const id = (created.json() as { id: number }).id;

    const res = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/pages/${String(id)}`,
      headers: headers(admin),
      payload: { title: "新标题", published: true },
    });
    expect(res.statusCode).toBe(200);

    const row = await ctx.db
      .selectFrom("custom_pages")
      .select(["title", "published", "slug", "body"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(row.title).toBe("新标题");
    expect(Number(row.published)).toBe(1);
    // 未提供的字段保持原值
    expect(row.slug).toBe("edit-me");
    expect(row.body).toContain("# 标题");
  });

  it("改 slug 也会校验唯一性", async () => {
    await createPage({ slug: "first" });
    const second = await createPage({ slug: "second" });
    const id = (second.json() as { id: number }).id;

    const dup = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/pages/${String(id)}`,
      headers: headers(admin),
      payload: { slug: "first" },
    });
    expect(dup.statusCode).toBe(409);
  });

  it("创建/更新/删除都写审计", async () => {
    const created = await createPage({ slug: "audit-me" });
    const id = (created.json() as { id: number }).id;
    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/pages/${String(id)}`,
      headers: headers(admin),
      payload: { body: "改过的正文" },
    });
    await ctx.app.inject({
      method: "DELETE",
      url: `${API_PREFIX}/staff/pages/${String(id)}`,
      headers: headers(admin),
    });

    const actions = await ctx.db
      .selectFrom("audit_logs")
      .select("action")
      .where("target_type", "=", "custom_page")
      .where("target_id", "=", String(id))
      .orderBy("id", "asc")
      .execute();
    expect(actions.map((row) => row.action)).toEqual(["page.create", "page.update", "page.delete"]);
    expect(await ctx.db.selectFrom("custom_pages").select("id").where("id", "=", id).execute()).toHaveLength(0);
  });

  it("普通用户不能写；缺 CSRF 403", async () => {
    const denied = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/pages`,
      headers: headers(axue),
      payload: { slug: "x-page", title: "x", body: "x" },
    });
    expect(denied.statusCode).toBe(403);

    const noCsrf = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/pages`,
      headers: { cookie: admin.cookieHeader },
      payload: { slug: "y-page", title: "y", body: "y" },
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it("正文为空被拒", async () => {
    const res = await createPage({ slug: "empty-body", body: "   " });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { code: string }).code).toBe("page_body_required");
  });
});
