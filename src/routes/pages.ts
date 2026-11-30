import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  createPageBody,
  pageDetail,
  pagesResponse,
  staffPagesResponse,
  updatePageBody,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import {
  createPage,
  deletePage,
  getPage,
  listAllPages,
  listVisiblePages,
  updatePage,
} from "../lib/custom-pages.js";

/**
 * 自定义页面接口。
 *
 * 读：登录与否都能读（可见性由 `published` 与 `min_class_rank` 决定）。
 * 写：`staff.pages` + CSRF + 审计。
 *
 * 不可见的页面统一返回 404，而不是 403 —— 403 会泄露"这里有个草稿"。
 */
export function pageRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function viewerOf(request: Parameters<typeof requireAuth>[0]) {
      const auth = request.auth ?? null;
      return {
        loggedIn: auth !== null,
        classRank: auth?.class ? Number(auth.class.rank) : null,
      };
    }

    function requirePages(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffPages)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    app.get(`${API_PREFIX}/pages`, async (request) => {
      return pagesResponse.parse({ items: await listVisiblePages(db, viewerOf(request)) });
    });

    app.get(`${API_PREFIX}/pages/:slug`, async (request) => {
      const slug = (request.params as { slug: string }).slug;
      if (!slug) throw notFound("page_not_found", "页面不存在");
      return pageDetail.parse(await getPage(db, slug, viewerOf(request)));
    });

    /* ---------------- 站务 ---------------- */

    app.get(`${API_PREFIX}/staff/pages`, async (request) => {
      requirePages(request);
      return staffPagesResponse.parse(await listAllPages(db));
    });

    app.post(`${API_PREFIX}/staff/pages`, async (request, reply) => {
      const auth = requirePages(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(createPageBody, request.body ?? {});

      const id = await createPage(db, {
        slug: body.slug,
        title: body.title,
        body: body.body,
        published: body.published,
        showInNav: body.show_in_nav,
        navOrder: body.nav_order,
        minClassRank: body.min_class_rank,
        actorId: Number(auth.user.id),
      });

      return reply.status(201).send({ ok: true, id });
    });

    app.put(`${API_PREFIX}/staff/pages/:id`, async (request) => {
      const auth = requirePages(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("page_not_found", "页面不存在");

      const body = parseOrThrow(updatePageBody, request.body ?? {});

      await updatePage(db, {
        id,
        patch: {
          ...(body.slug === undefined ? {} : { slug: body.slug }),
          ...(body.title === undefined ? {} : { title: body.title }),
          ...(body.body === undefined ? {} : { body: body.body }),
          ...(body.published === undefined ? {} : { published: body.published }),
          ...(body.show_in_nav === undefined ? {} : { showInNav: body.show_in_nav }),
          ...(body.nav_order === undefined ? {} : { navOrder: body.nav_order }),
          ...(body.min_class_rank === undefined ? {} : { minClassRank: body.min_class_rank }),
        },
        actorId: Number(auth.user.id),
      });

      return { ok: true };
    });

    app.delete(`${API_PREFIX}/staff/pages/:id`, async (request) => {
      const auth = requirePages(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("page_not_found", "页面不存在");

      await deletePage(db, { id, actorId: Number(auth.user.id) });
      return { ok: true };
    });
  };
}
