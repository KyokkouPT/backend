import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  favoriteState,
  favoriteToggleBody,
  favoritesResponse,
  type TorrentSummary,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import { addFavorite, favoriteStateOf, removeFavorite } from "../lib/favorites.js";
import { loadPromoPolicy } from "../lib/promo-policy.js";
import { promoResolverFrom } from "../lib/torrent-query.js";
import { toTorrentSummary } from "../lib/serialize.js";

/**
 * 收藏。
 *
 * - `GET /torrents/:id/favorite`：状态 + 总数（未登录也返回总数）；
 * - `PUT /torrents/:id/favorite`：收藏 / 取消收藏（幂等）；
 * - `GET /me/favorites`：我的收藏（游标分页，含不可用条目）。
 */
export function favoriteRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    app.get(`${API_PREFIX}/torrents/:id/favorite`, async (request) => {
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");

      const userId = request.auth ? Number(request.auth.user.id) : null;
      return favoriteState.parse(await favoriteStateOf(db, id, userId));
    });

    app.put(`${API_PREFIX}/torrents/:id/favorite`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);

      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("torrent_not_found", "种子不存在");

      const body = parseOrThrow(favoriteToggleBody, request.body ?? {});

      const result = body.favorited
        ? await addFavorite(db, Number(auth.user.id), id)
        : await removeFavorite(db, Number(auth.user.id), id);

      return favoriteState.parse({ favorited: body.favorited, count: result.count });
    });

    app.get(`${API_PREFIX}/me/favorites`, async (request) => {
      const auth = requireAuth(request);
      const userId = Number(auth.user.id);
      const query = request.query as Record<string, unknown>;
      const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
      const before = Number(query.before);

      let builder = db
        .selectFrom("favorites as f")
        .leftJoin("torrents as t", "t.id", "f.torrent_id")
        .leftJoin("sections as s", "s.id", "t.section_id")
        .leftJoin("categories as c", "c.id", "t.category_id")
        .leftJoin("users as u", "u.id", "t.uploader_id")
        .select([
          "f.id as favorite_id",
          "f.torrent_id as torrent_id",
          "f.created_at as favorite_created_at",
          "t.id as id",
          "t.name as name",
          "t.size as size",
          "t.files_count as files_count",
          "t.promo as promo",
          "t.zero_bonus as zero_bonus",
          "t.seeders as seeders",
          "t.leechers as leechers",
          "t.completed as completed",
          "t.created_at as torrent_created_at",
          "t.meta_json as meta_json",
          "t.pin_level as pin_level",
          "t.pin_note as pin_note",
          "t.anonymous as anonymous",
          "t.hot as hot",
          "t.dead_at as dead_at",
          "t.status as status",
          "t.deleted_at as deleted_at",
          "t.uploader_id as uploader_id",
          "s.slug as section_slug",
          "s.name as section_name",
          "c.slug as category_slug",
          "c.name as category_name",
          "u.username as uploader_name",
        ])
        .where("f.user_id", "=", userId)
        .orderBy("f.id", "desc");

      if (Number.isFinite(before) && before > 0) builder = builder.where("f.id", "<", before);

      const rows = await builder.limit(limit + 1).execute();
      const page = rows.slice(0, limit);

      const totalRow = await db
        .selectFrom("favorites")
        .select((eb) => eb.fn.countAll<number>().as("count"))
        .where("user_id", "=", userId)
        .executeTakeFirst();

      // 收藏数与标签一次批量取，避免逐行查询。
      const torrentIds = page
        .map((row) => Number(row.torrent_id))
        .filter((value) => Number.isFinite(value) && value > 0);

      const [countRows, tagRows, { policy }] = await Promise.all([
        torrentIds.length > 0
          ? db
              .selectFrom("favorites")
              .select(["torrent_id"])
              .select((eb) => eb.fn.countAll<number>().as("count"))
              .where(
                "torrent_id",
                "in",
                torrentIds,
              )
              .groupBy("torrent_id")
              .execute()
          : Promise.resolve([]),
        torrentIds.length > 0
          ? db
              .selectFrom("torrent_tags as tt")
              .innerJoin("tags as tg", "tg.id", "tt.tag_id")
              .select(["tt.torrent_id as torrent_id", "tg.name as name"])
              .where(
                "tt.torrent_id",
                "in",
                torrentIds,
              )
              .execute()
          : Promise.resolve([]),
        loadPromoPolicy(db),
      ]);

      const countByTorrent = new Map(
        countRows.map((row) => [Number(row.torrent_id), Number(row.count)]),
      );
      const tagsByTorrent = new Map<number, string[]>();
      for (const tag of tagRows) {
        const key = Number(tag.torrent_id);
        const list = tagsByTorrent.get(key) ?? [];
        list.push(tag.name);
        tagsByTorrent.set(key, list);
      }

      const promoFor = promoResolverFrom(policy);

      const items = page.map((row) => {
        const torrentId = Number(row.torrent_id);
        const unavailable =
          row.id === null ||
          row.status !== "approved" ||
          row.deleted_at !== null;

        // 不可用的种子仍要返回（让用户知道收藏还在），用占位摘要表达。
        const torrent: TorrentSummary = unavailable
          ? placeholderSummary(row)
          : toTorrentSummary(
              {
                id: torrentId,
                name: row.name ?? "(已下架)",
                size: Number(row.size ?? 0),
                files_count: Number(row.files_count ?? 0),
                promo: row.promo ?? "none",
                zero_bonus: Number(row.zero_bonus ?? 0),
                seeders: Number(row.seeders ?? 0),
                leechers: Number(row.leechers ?? 0),
                completed: Number(row.completed ?? 0),
                created_at: Number(row.torrent_created_at ?? 0),
                meta_json: row.meta_json ?? null,
                section_slug: row.section_slug ?? "unknown",
                section_name: row.section_name ?? "未知分区",
                category_slug: row.category_slug ?? "unknown",
                category_name: row.category_name ?? "未知分类",
                uploader_id: row.uploader_id === null ? null : Number(row.uploader_id),
                uploader_name: row.uploader_name ?? null,
                pin_level: Number(row.pin_level ?? 0),
                pin_note: row.pin_note ?? null,
                anonymous: Number(row.anonymous ?? 0),
                hot: Number(row.hot ?? 0),
                dead_at: row.dead_at === null ? null : Number(row.dead_at),
              },
              tagsByTorrent.get(torrentId) ?? [],
              false,
              promoFor(row.promo ?? "none", Number(row.size ?? 0)),
              countByTorrent.get(torrentId) ?? 0,
            );

        return {
          torrent,
          created_at: Number(row.favorite_created_at),
          unavailable,
        };
      });

      return favoritesResponse.parse({
        items,
        next_cursor: rows.length > limit ? Number(page.at(-1)?.favorite_id) : null,
        total: Number(totalRow?.count ?? 0),
      });
    });
  };
}

/** 种子已下架时的占位摘要：保留 id 与时间，便于前端显示「已下架」而不是空白。 */
function placeholderSummary(row: {
  torrent_id: number;
  favorite_created_at: number;
  name: string | null;
}): TorrentSummary {
  return {
    id: Number(row.torrent_id),
    name: row.name ?? "(已下架)",
    section: { slug: "unknown", name: "未知分区" },
    category: { slug: "unknown", name: "未知分类" },
    uploader: null,
    size: 0,
    files_count: 0,
    promo: "none",
    effective_promo: { promo: "none", source: "torrent", candidates: [] },
    seeders: 0,
    leechers: 0,
    completed: 0,
    created_at: Number(row.favorite_created_at),
    tags: [],
    meta: {},
    zero_bonus: false,
    // 已下架的种子不参与任何考核，标记为不考核。
    hnr: false,
    hnr_mode: "inherit",
    pin_level: 0,
    pin_note: null,
    anonymous: false,
    hot: false,
    dead: false,
    favorite_count: 0,
    owned: false,
    download_url: `/t/${String(row.torrent_id)}/download`,
  };
}
