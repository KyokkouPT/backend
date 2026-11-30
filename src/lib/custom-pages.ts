import { PAGE_SLUG_PATTERN, type PageDetail, type PageSummary } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { badRequest, conflict, notFound } from "./problem.js";

/**
 * 自定义 Markdown 页面。
 *
 * 可见性有两道闸：
 * 1. `published`：草稿只有 `staff.pages` 能看到；
 * 2. `min_class_rank`：0 = 连游客都能看；>0 时要求登录且等级 rank 足够。
 *
 * 页面挂在 `/p/<slug>` 前缀下，所以 slug 不需要和站内路由抢路径，
 * 也就没有保留字黑名单 —— 这比维护一份"不能用的 slug"清单可靠得多。
 */

const MAX_BODY = 200_000;

export function normalizeSlug(raw: string): string {
  const slug = raw.trim().toLowerCase();
  if (!PAGE_SLUG_PATTERN.test(slug)) {
    throw badRequest(
      "invalid_slug",
      "slug 只能是 2–64 位小写字母/数字/连字符，且首尾不能是连字符",
    );
  }
  return slug;
}

function normalizeBody(raw: string): string {
  const body = raw.replace(/\r\n/g, "\n");
  if (body.trim().length === 0) throw badRequest("page_body_required", "正文不能为空");
  if (body.length > MAX_BODY) {
    throw badRequest("page_body_too_long", `正文最多 ${String(MAX_BODY)} 个字符`);
  }
  return body;
}

export type PageVisibility = { loggedIn: boolean; classRank: number | null };

/** 该页面在这个视角下是否可见。 */
export function isPageVisible(
  page: { published: number; min_class_rank: number },
  viewer: PageVisibility,
): boolean {
  if (Number(page.published) !== 1) return false;
  const minRank = Number(page.min_class_rank);
  if (minRank <= 0) return true;
  if (!viewer.loggedIn || viewer.classRank === null) return false;
  return viewer.classRank >= minRank;
}

/** 站内可见页面列表（不含正文），按导航顺序。 */
export async function listVisiblePages(
  db: Db,
  viewer: PageVisibility,
): Promise<PageSummary[]> {
  const rows = await db
    .selectFrom("custom_pages")
    .select(["slug", "title", "updated_at", "published", "min_class_rank"])
    .where("published", "=", 1)
    .orderBy("nav_order", "asc")
    .orderBy("id", "asc")
    .execute();

  return rows
    .filter((row) => isPageVisible(row, viewer))
    .map((row) => ({
      slug: row.slug,
      title: row.title,
      updated_at: Number(row.updated_at),
    }));
}

/** 导航里要展示的页面：已发布 + 勾了进导航 + 当前视角可见。 */
export async function navPages(
  db: Db,
  viewer: PageVisibility,
): Promise<{ slug: string; title: string }[]> {
  const rows = await db
    .selectFrom("custom_pages")
    .select(["slug", "title", "published", "min_class_rank", "show_in_nav", "nav_order"])
    .where("published", "=", 1)
    .where("show_in_nav", "=", 1)
    .orderBy("nav_order", "asc")
    .orderBy("id", "asc")
    .execute();

  return rows
    .filter((row) => isPageVisible(row, viewer))
    .map((row) => ({ slug: row.slug, title: row.title }));
}

/** 读取单页；不可见时按"不存在"处理（不泄露草稿的存在）。 */
export async function getPage(
  db: Db,
  slug: string,
  viewer: PageVisibility,
): Promise<PageDetail> {
  const row = await db
    .selectFrom("custom_pages")
    .selectAll()
    .where("slug", "=", slug.trim().toLowerCase())
    .executeTakeFirst();
  if (!row || !isPageVisible(row, viewer)) throw notFound("page_not_found", "页面不存在");

  return {
    slug: row.slug,
    title: row.title,
    body: row.body,
    updated_at: Number(row.updated_at),
  };
}

/** 站务：全部页面（含草稿），附带等级门槛候选。 */
export async function listAllPages(db: Db): Promise<{
  items: {
    id: number;
    slug: string;
    title: string;
    body: string;
    published: boolean;
    show_in_nav: boolean;
    nav_order: number;
    min_class_rank: number;
    created_at: number;
    updated_at: number;
    updated_by_name: string | null;
  }[];
  ranks: { rank: number; name: string; slug: string }[];
}> {
  const [rows, classes] = await Promise.all([
    db
      .selectFrom("custom_pages as p")
      .leftJoin("users as u", "u.id", "p.updated_by")
      .select([
        "p.id as id",
        "p.slug as slug",
        "p.title as title",
        "p.body as body",
        "p.published as published",
        "p.show_in_nav as show_in_nav",
        "p.nav_order as nav_order",
        "p.min_class_rank as min_class_rank",
        "p.created_at as created_at",
        "p.updated_at as updated_at",
        "u.username as updated_by_name",
      ])
      .orderBy("p.nav_order", "asc")
      .orderBy("p.id", "asc")
      .execute(),
    db.selectFrom("classes").select(["rank", "name", "slug"]).orderBy("rank", "asc").execute(),
  ]);

  return {
    items: rows.map((row) => ({
      id: Number(row.id),
      slug: row.slug,
      title: row.title,
      body: row.body,
      published: Number(row.published) === 1,
      show_in_nav: Number(row.show_in_nav) === 1,
      nav_order: Number(row.nav_order),
      min_class_rank: Number(row.min_class_rank),
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
      updated_by_name: row.updated_by_name ?? null,
    })),
    ranks: classes.map((row) => ({
      rank: Number(row.rank),
      name: row.name,
      slug: row.slug,
    })),
  };
}

/** 站务：新建。 */
export async function createPage(
  db: Db,
  input: {
    slug: string;
    title: string;
    body: string;
    published: boolean;
    showInNav: boolean;
    navOrder: number;
    minClassRank: number;
    actorId: number;
    now?: number;
  },
): Promise<number> {
  const now = input.now ?? Date.now();
  const slug = normalizeSlug(input.slug);
  const body = normalizeBody(input.body);
  const title = input.title.trim().slice(0, 190);
  if (title.length === 0) throw badRequest("page_title_required", "标题不能为空");

  const existing = await db
    .selectFrom("custom_pages")
    .select("id")
    .where("slug", "=", slug)
    .executeTakeFirst();
  if (existing) throw conflict("page_slug_taken", `slug「${slug}」已被占用`);

  const inserted = await db
    .insertInto("custom_pages")
    .values({
      slug,
      title,
      body,
      published: input.published ? 1 : 0,
      show_in_nav: input.showInNav ? 1 : 0,
      nav_order: input.navOrder,
      min_class_rank: input.minClassRank,
      author_id: input.actorId,
      updated_by: input.actorId,
      created_at: now,
      updated_at: now,
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  await db
    .insertInto("audit_logs")
    .values({
      actor_id: input.actorId,
      action: "page.create",
      target_type: "custom_page",
      target_id: String(inserted.id),
      detail_json: JSON.stringify({ slug, title, published: input.published }),
      ip: null,
      created_at: now,
    })
    .execute();

  return Number(inserted.id);
}

/** 站务：更新（未提供的字段保持原值）。 */
export async function updatePage(
  db: Db,
  input: {
    id: number;
    patch: {
      slug?: string;
      title?: string;
      body?: string;
      published?: boolean;
      showInNav?: boolean;
      navOrder?: number;
      minClassRank?: number;
    };
    actorId: number;
    now?: number;
  },
): Promise<void> {
  const now = input.now ?? Date.now();
  const current = await db
    .selectFrom("custom_pages")
    .selectAll()
    .where("id", "=", input.id)
    .executeTakeFirst();
  if (!current) throw notFound("page_not_found", "页面不存在");

  const values: Record<string, unknown> = { updated_by: input.actorId, updated_at: now };

  if (input.patch.slug !== undefined) {
    const slug = normalizeSlug(input.patch.slug);
    if (slug !== current.slug) {
      const dup = await db
        .selectFrom("custom_pages")
        .select("id")
        .where("slug", "=", slug)
        .where("id", "!=", input.id)
        .executeTakeFirst();
      if (dup) throw conflict("page_slug_taken", `slug「${slug}」已被占用`);
    }
    values.slug = slug;
  }
  if (input.patch.title !== undefined) {
    const title = input.patch.title.trim().slice(0, 190);
    if (title.length === 0) throw badRequest("page_title_required", "标题不能为空");
    values.title = title;
  }
  if (input.patch.body !== undefined) values.body = normalizeBody(input.patch.body);
  if (input.patch.published !== undefined) values.published = input.patch.published ? 1 : 0;
  if (input.patch.showInNav !== undefined) values.show_in_nav = input.patch.showInNav ? 1 : 0;
  if (input.patch.navOrder !== undefined) values.nav_order = input.patch.navOrder;
  if (input.patch.minClassRank !== undefined) values.min_class_rank = input.patch.minClassRank;

  await db.updateTable("custom_pages").set(values).where("id", "=", input.id).execute();

  await db
    .insertInto("audit_logs")
    .values({
      actor_id: input.actorId,
      action: "page.update",
      target_type: "custom_page",
      target_id: String(input.id),
      detail_json: JSON.stringify({
        slug: values.slug ?? current.slug,
        changed: Object.keys(values).filter(
          (key) => key !== "updated_by" && key !== "updated_at",
        ),
      }),
      ip: null,
      created_at: now,
    })
    .execute();
}

/** 站务：删除（真删；页面没有外键引用，不需要软删）。 */
export async function deletePage(
  db: Db,
  input: { id: number; actorId: number; now?: number },
): Promise<void> {
  const now = input.now ?? Date.now();
  const row = await db
    .selectFrom("custom_pages")
    .select(["id", "slug", "title"])
    .where("id", "=", input.id)
    .executeTakeFirst();
  if (!row) throw notFound("page_not_found", "页面不存在");

  await db.deleteFrom("custom_pages").where("id", "=", input.id).execute();

  await db
    .insertInto("audit_logs")
    .values({
      actor_id: input.actorId,
      action: "page.delete",
      target_type: "custom_page",
      target_id: String(input.id),
      detail_json: JSON.stringify({ slug: row.slug, title: row.title }),
      ip: null,
      created_at: now,
    })
    .execute();
}
