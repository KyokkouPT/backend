import type { Migration } from "./types.js";

/**
 * 058_custom_pages · 自定义 Markdown 页面。
 *
 * 站点经常需要「规则补充」「新人指引」「捐赠说明」这类静态页，
 * 但每加一页都改前端路由不现实。这里给站务一个自建页面的入口。
 *
 * 关键设计：
 * - 页面统一挂在 `/p/<slug>` 下，**不需要保留字黑名单**：
 *   它们不会和 `/browse`、`/t/:id`、`/u/:name` 这些既有路由抢路径。
 *   如果哪天要改成 `/<slug>` 顶层，就得反过来维护黑名单了。
 * - `published = 0` 是草稿：只有有 `staff.pages` 权限的人能看到；
 *   草稿不会出现在导航里。
 * - `show_in_nav` + `nav_order` 控制是否出现在站内导航，草稿强制不出现。
 * - `min_class_rank` 做可见性门槛（0 = 连游客都可见）。
 *   用**等级 rank** 而不是等级 id：等级表可重建，rank 才是稳定语义。
 * - `body` 是 Markdown 原文；渲染在前端用既有的 `Markdown` 组件
 *   （它已经同时兼容 BBCode，并默认不渲染原始 HTML）。
 */
export const migration058: Migration = {
  version: 58,
  name: "custom_pages",
  async up({ db, dialect }) {
    const idType = dialect === "sqlite" ? "integer" : dialect === "postgres" ? "bigserial" : "bigint";

    await db.schema
      .createTable("custom_pages")
      .ifNotExists()
      .addColumn("id", idType, (col) =>
        dialect === "postgres" ? col.primaryKey() : col.primaryKey().autoIncrement(),
      )
      .addColumn("slug", "varchar(64)", (col) => col.notNull().unique())
      .addColumn("title", "varchar(190)", (col) => col.notNull())
      .addColumn("body", "text", (col) => col.notNull())
      .addColumn("published", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("show_in_nav", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("nav_order", "integer", (col) => col.notNull().defaultTo(100))
      // 0 = 所有人（含游客）；否则要求登录且等级 rank >= 该值。
      .addColumn("min_class_rank", "integer", (col) => col.notNull().defaultTo(0))
      .addColumn("author_id", "bigint")
      .addColumn("updated_by", "bigint")
      .addColumn("created_at", "bigint", (col) => col.notNull())
      .addColumn("updated_at", "bigint", (col) => col.notNull())
      .execute();

    // 新权限点必须回填给已有等级：`classes.permissions_json` 是历史快照，
    // 只改 `BASE_PERMISSIONS` 不会让老站的管理员拿到权限（踩过两次）。
    const classes = await db.selectFrom("classes").select(["id", "permissions_json"]).execute();
    for (const row of classes) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.permissions_json);
      } catch {
        continue;
      }
      if (!Array.isArray(parsed)) continue;
      const permissions = parsed.filter((item): item is string => typeof item === "string");
      if (permissions.includes("staff.pages")) continue;
      // 能改站点设置的人，就能管内容页。
      if (!permissions.includes("staff.settings")) continue;
      await db
        .updateTable("classes")
        .set({ permissions_json: JSON.stringify([...permissions, "staff.pages"]) })
        .where("id", "=", row.id)
        .execute();
    }
  },
};
