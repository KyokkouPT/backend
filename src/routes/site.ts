import type { FastifyPluginAsync } from "fastify";
import { downloadRulesFor } from "../lib/download-rules.js";
import {
  API_PREFIX,
  announcement as announcementSchema,
  bootstrap,
  homeResponse,
  rulesResponse,
  sectionField as sectionFieldSchema,
  type Announcement,
  type BootstrapCounts,
  type HomeStats,
  type NavGroup,
  type PromoEvent,
  type Section,
  type SiteIdentity,
  type SiteNav,
  type TorrentSummary,
} from "@kyokkou/contracts";
import type { Settings } from "@kyokkou/config";
import { PERMISSIONS } from "@kyokkou/contracts";
import type { AppConfig } from "../config.js";
import { APP_VERSION } from "../version.js";
import type { Db } from "../db/db.js";
import { unreadNotificationCount } from "../lib/notifications.js";
import { unreadPmCount } from "../lib/pm.js";
import { navPages } from "../lib/custom-pages.js";
import { loadSettings } from "../lib/settings.js";
import { numberCount, toTorrentSummary, toUserSummary, type TorrentJoinRow } from "../lib/serialize.js";

/** H&R 策略表在 003 迁移；此阶段返回文档默认策略，后续改读数据库。 */
const DEFAULT_HNR_POLICY = {
  enabled: true,
  seed_seconds: 72 * 3600,
  deadline_days: 14,
};

function toSiteIdentity(settings: Settings, version: string): SiteIdentity {
  const year = new Date().getFullYear();

  return {
    name: settings.site.name,
    tagline: settings.site.tagline,
    locale: settings.site.locale,
    allow_guest_access: settings.site.allow_guest_access,
    version,
    theme: { default: "polar" },
    modules: {
      tracker: true,
      bonus: settings.economy.bonus_enabled,
      exchange: settings.economy.exchange_enabled,
      invites: settings.registration.invite_registration_enabled,
      requests: false,
    },
    registration: settings.registration,
    password_reset: {
      enabled: settings.password_reset.enabled,
      token_ttl_minutes: settings.password_reset.token_ttl_minutes,
    },
    footer: {
      copyright: `© ${year} ${settings.site.name}`,
      icp: null,
      disclaimer: "本站仅索引 BitTorrent 元数据，不存储任何资源文件；资源由用户自愿共享。",
      status: "服务正常",
    },
  };
}

/**
 * 导航由后端按“已实现页面”生成，避免前端出现死链。
 * 图标是字符串 key，前端映射到 lucide 组件。
 */
function buildNav(options: {
  loggedIn: boolean;
  staffPermissions: string[];
  /** 站务自定义的内容页（已按可见性过滤）。 */
  pages: { slug: string; title: string }[];
}): SiteNav {
  const groups: NavGroup[] = [
    {
      items: [
        { key: "home", href: "/", label: "首页", icon: "home", exact: true },
        { key: "browse", href: "/browse", label: "浏览", icon: "compass" },
        { key: "requests", href: "/requests", label: "求种", icon: "inbox" },
        { key: "top", href: "/top", label: "排行", icon: "trophy" },
        { key: "rules", href: "/rules", label: "规则", icon: "book-open" },
      ],
    },
  ];

  if (options.pages.length > 0) {
    groups.push({
      label: "页面",
      items: options.pages.map((page) => ({
        key: `page-${page.slug}`,
        href: `/p/${page.slug}`,
        label: page.title,
        icon: "book-open",
      })),
    });
  }

  if (options.loggedIn) {
    groups.push({
      label: "我的",
      items: [
        { key: "me", href: "/me", label: "概览", icon: "user", exact: true },
        { key: "me-seeding", href: "/me/seeding", label: "做种", icon: "upload" },
        { key: "me-leeching", href: "/me/leeching", label: "下载", icon: "download" },
        { key: "me-bonus", href: "/me/bonus", label: "魔力值", icon: "sparkles" },
        { key: "me-favorites", href: "/me/favorites", label: "收藏", icon: "star" },
        { key: "me-friends", href: "/me/friends", label: "好友", icon: "users" },
        { key: "me-pm", href: "/me/pm", label: "私信", icon: "mail" },
        { key: "me-hnr", href: "/me/hnr", label: "H&R", icon: "alert-triangle" },
        { key: "me-claims", href: "/me/claims", label: "认领", icon: "check-circle" },
        { key: "me-invite", href: "/me/invite", label: "邀请", icon: "users" },
        { key: "assessments", href: "/assessments", label: "考核任务", icon: "clipboard-check" },
        { key: "upload", href: "/upload", label: "发布", icon: "upload" },
        { key: "rss", href: "/me/rss", label: "RSS", icon: "scroll-text" },
      ],
    });
  }

  const staff: NavGroup[] = [];
  if (options.staffPermissions.length > 0) {
    const staffGroups: NavGroup[] = [
      {
        label: "概览",
        items: [{ key: "staff", href: "/staff", label: "概览", icon: "gauge", exact: true }],
      },
      {
        label: "内容审核",
        items: [
          { key: "staff-review", href: "/staff/review", label: "审核台", icon: "clipboard-check" },
          { key: "staff-torrents", href: "/staff/torrents", label: "种子管理", icon: "layers" },
          { key: "staff-review-settings", href: "/staff/review/settings", label: "审核设置", icon: "settings" },
          { key: "staff-reports", href: "/staff/reports", label: "举报", icon: "alert-triangle" },
          { key: "staff-anomalies", href: "/staff/anomalies", label: "反作弊", icon: "shield-alert" },
        ],
      },
      {
        label: "用户与社区",
        items: [
          { key: "staff-users", href: "/staff/users", label: "用户管理", icon: "user-cog" },
          { key: "staff-appeals", href: "/staff/appeals", label: "申诉", icon: "clipboard-check" },
          ...(options.staffPermissions.includes(PERMISSIONS.staffAnnouncement)
            ? [{ key: "staff-messages", href: "/staff/messages", label: "站内信", icon: "mail" }]
            : []),
        ],
      },
      {
        label: "等级与考核",
        items: [
          ...(options.staffPermissions.includes(PERMISSIONS.staffClasses)
            ? [
                { key: "staff-classes", href: "/staff/classes", label: "等级管理", icon: "layers", exact: true },
                { key: "staff-class-rules", href: "/staff/classes/rules", label: "等级设置", icon: "settings", exact: true },
                { key: "staff-assessments", href: "/staff/assessments", label: "考核任务", icon: "clipboard-check", exact: true },
              ]
            : []),
          ...(options.staffPermissions.includes(PERMISSIONS.staffClassSimulate)
            ? [{ key: "staff-class-simulate", href: "/staff/classes/simulate", label: "升降模拟", icon: "activity", exact: true }]
            : []),
          ...(options.staffPermissions.includes(PERMISSIONS.staffClassHistory)
            ? [{ key: "staff-class-history", href: "/staff/classes/history", label: "等级历史", icon: "history", exact: true }]
            : []),
        ],
      },
      {
        label: "运营",
        items: [
          ...(options.staffPermissions.includes(PERMISSIONS.staffOperations)
            ? [{ key: "staff-operations", href: "/staff/operations", label: "运营设置", icon: "activity" }]
            : []),
          ...(options.staffPermissions.includes(PERMISSIONS.staffBonusShop)
            ? [{ key: "staff-bonus", href: "/staff/bonus", label: "魔力值商店", icon: "sparkles" }]
            : []),
          ...(options.staffPermissions.includes(PERMISSIONS.staffUsers)
            ? [{ key: "staff-hnr", href: "/staff/hnr", label: "H&R 管理", icon: "alert-triangle" }]
            : []),
        ],
      },
      {
        label: "系统",
        items: [
          ...(options.staffPermissions.includes(PERMISSIONS.staffIpView)
            ? [{ key: "staff-login-security", href: "/staff/login-security", label: "登录安全", icon: "shield" }] : []),
          ...(options.staffPermissions.includes(PERMISSIONS.staffSettings)
            ? [
                { key: "staff-settings", href: "/staff/settings", label: "站点设置", icon: "settings" },
                { key: "staff-account-lifecycle", href: "/staff/account-lifecycle", label: "账号生命周期", icon: "users" },
                { key: "staff-download-rules", href: "/staff/download-rules", label: "下载规则", icon: "scroll-text" },
                { key: "staff-promo", href: "/staff/promo", label: "促销设置", icon: "sparkles" },
                { key: "staff-hot", href: "/staff/hot", label: "热门设置", icon: "trophy" },
                { key: "staff-tracker", href: "/staff/tracker", label: "Tracker 运营", icon: "activity" },
                { key: "staff-speed-tiers", href: "/staff/speed-tiers", label: "速度档", icon: "gauge" },
                { key: "staff-checkin", href: "/staff/checkin", label: "签到设置", icon: "calendar-check" },
                { key: "staff-pages", href: "/staff/pages", label: "自定义页面", icon: "book-open" },
                { key: "staff-medals", href: "/staff/medals", label: "勋章管理", icon: "award" },
                { key: "staff-donations", href: "/staff/donations", label: "捐赠管理", icon: "heart" },
                { key: "staff-sections", href: "/staff/sections", label: "分区", icon: "layers" },
              ]
            : []),
          { key: "staff-audit", href: "/staff/audit", label: "审计日志", icon: "scroll-text" },
        ],
      },
    ];
    staff.push(...staffGroups.filter((group) => group.items.length > 0));
  }

  return { site: groups, staff };
}

function parseCharter(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

async function loadSections(db: Db): Promise<Section[]> {
  const sectionRows = await db
    .selectFrom("sections")
    .selectAll()
    .orderBy("display_order", "asc")
    .execute();
  const categoryRows = await db
    .selectFrom("categories")
    .selectAll()
    .orderBy("display_order", "asc")
    .execute();

  return sectionRows.map((section) => {
    let config: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(section.config_json);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        config = parsed as Record<string, unknown>;
      }
    } catch {
      // 损坏的 config 视为空配置，不阻塞 bootstrap。
    }

    const fieldsResult = sectionFieldSchema.array().safeParse(config.fields ?? []);

    return {
      slug: section.slug,
      name: section.name,
      display_order: Number(section.display_order),
      review_mode: section.review_mode,
      charter: parseCharter(config.charter),
      fields: fieldsResult.success ? fieldsResult.data : [],
      categories: categoryRows
        .filter((category) => Number(category.section_id) === Number(section.id))
        .map((category) => ({
          id: Number(category.id),
          slug: category.slug,
          name: category.name,
        })),
    };
  });
}

async function loadCounts(db: Db, userId: number | null): Promise<BootstrapCounts> {
  const [pending, openReports, anomalies] = await Promise.all([
    db
      .selectFrom("torrents")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("status", "=", "pending")
      .where("deleted_at", "is", null)
      .executeTakeFirst(),
    db
      .selectFrom("reports")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("status", "=", "open")
      .executeTakeFirst(),
    db
      .selectFrom("anomalies")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("status", "=", "open")
      .executeTakeFirst(),
  ]);

  return {
    pending_review: numberCount(pending),
    open_reports: numberCount(openReports),
    anomalies: numberCount(anomalies),
    unread: userId === null ? 0 : await unreadNotificationCount(db, userId),
    pm_unread: userId === null ? 0 : await unreadPmCount(db, userId),
  };
}

async function loadHomeStats(db: Db): Promise<HomeStats> {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const [users, torrents, sums, newToday] = await Promise.all([
    db
      .selectFrom("users")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("status", "=", "active")
      .executeTakeFirst(),
    db
      .selectFrom("torrents")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .executeTakeFirst(),
    db
      .selectFrom("torrents")
      .select([
        (eb) => eb.fn.sum<number>("seeders").as("seeders"),
        (eb) => eb.fn.sum<number>("leechers").as("leechers"),
      ])
      .where("status", "=", "approved")
      .where("deleted_at", "is", null)
      .executeTakeFirst(),
    db
      .selectFrom("torrents")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("status", "=", "approved")
      .where("created_at", ">=", startOfToday.getTime())
      .executeTakeFirst(),
  ]);

  const seeders = Number(sums?.seeders ?? 0);
  const leechers = Number(sums?.leechers ?? 0);

  return {
    users: numberCount(users),
    torrents: numberCount(torrents),
    seeders,
    leechers,
    peers: seeders + leechers,
    new_today: numberCount(newToday),
  };
}

/** 首页种子行的公共形状（最新/热门共用）。 */
type HomeTorrentRow = {
  id: number;
  name: string;
  size: number;
  files_count: number;
  promo: string;
  zero_bonus: number;
  seeders: number;
  leechers: number;
  completed: number;
  created_at: number;
  meta_json: string | null;
  uploader_id: number | null;
  section_slug: string;
  section_name: string;
  category_slug: string;
  category_name: string;
  uploader_name: string | null;
  pin_level?: number | null;
  pin_note?: string | null;
  anonymous?: number | null;
  hot?: number | null;
  dead_at?: number | null;
};

/**
 * 热门种子。
 *
 * 只取 `hot = 1` 的种子，按做种数倒序；策略关闭时该列为空，
 * 首页据此隐藏整个板块。
 */
async function loadHotTorrents(db: Db, viewerId: number | null): Promise<TorrentSummary[]> {
  const rows = await db
    .selectFrom("torrents as t")
    .innerJoin("sections as s", "s.id", "t.section_id")
    .innerJoin("categories as c", "c.id", "t.category_id")
    .leftJoin("users as u", "u.id", "t.uploader_id")
    .select([
      "t.id as id",
      "t.name as name",
      "t.size as size",
      "t.files_count as files_count",
      "t.promo as promo",
      "t.zero_bonus as zero_bonus",
      "t.seeders as seeders",
      "t.leechers as leechers",
      "t.completed as completed",
      "t.created_at as created_at",
      "t.meta_json as meta_json",
      "t.uploader_id as uploader_id",
      "t.pin_level as pin_level",
      "t.pin_note as pin_note",
      "t.anonymous as anonymous",
      "t.hot as hot",
      "t.dead_at as dead_at",
      "s.slug as section_slug",
      "s.name as section_name",
      "c.slug as category_slug",
      "c.name as category_name",
      "u.username as uploader_name",
    ])
    .where("t.status", "=", "approved")
    .where("t.deleted_at", "is", null)
    .where("t.hot", "=", 1)
    .where("t.dead_at", "is", null)
    .orderBy("t.seeders", "desc")
    .limit(6)
    .execute();

  return hydrateSummaries(db, rows, viewerId);
}

async function loadLatestTorrents(db: Db, viewerId: number | null): Promise<TorrentSummary[]> {
  const rows = await db
    .selectFrom("torrents as t")
    .innerJoin("sections as s", "s.id", "t.section_id")
    .innerJoin("categories as c", "c.id", "t.category_id")
    .leftJoin("users as u", "u.id", "t.uploader_id")
    .select([
      "t.id as id",
      "t.name as name",
      "t.size as size",
      "t.files_count as files_count",
      "t.promo as promo",
      "t.zero_bonus as zero_bonus",
      "t.seeders as seeders",
      "t.leechers as leechers",
      "t.completed as completed",
      "t.created_at as created_at",
      "t.meta_json as meta_json",
      "t.uploader_id as uploader_id",
      "t.pin_level as pin_level",
      "t.pin_note as pin_note",
      "t.anonymous as anonymous",
      "t.hot as hot",
      "t.dead_at as dead_at",
      "s.slug as section_slug",
      "s.name as section_name",
      "c.slug as category_slug",
      "c.name as category_name",
      "u.username as uploader_name",
    ])
    .where("t.status", "=", "approved")
    .where("t.deleted_at", "is", null)
    .orderBy("t.pin_level", "desc")
    .orderBy("t.created_at", "desc")
    .limit(8)
    .execute();

  return hydrateSummaries(db, rows, viewerId);
}

/** 把首页用的种子行补上标签后转成摘要；最新与热门共用。 */
async function hydrateSummaries(
  db: Db,
  rows: HomeTorrentRow[],
  viewerId: number | null,
): Promise<TorrentSummary[]> {
  const ids = rows.map((row) => Number(row.id));
  const tagRows =
    ids.length > 0
      ? await db
          .selectFrom("torrent_tags as tt")
          .innerJoin("tags as tg", "tg.id", "tt.tag_id")
          .select(["tt.torrent_id as torrent_id", "tg.name as name"])
          .where("tt.torrent_id", "in", ids)
          .execute()
      : [];

  const tagsByTorrent = new Map<number, string[]>();
  for (const tag of tagRows) {
    const key = Number(tag.torrent_id);
    const list = tagsByTorrent.get(key) ?? [];
    list.push(tag.name);
    tagsByTorrent.set(key, list);
  }

  return rows.map((row) => {
    const id = Number(row.id);
    return toTorrentSummary(
      {
        id,
        name: row.name,
        size: Number(row.size),
        files_count: Number(row.files_count),
        promo: row.promo,
        zero_bonus: Number(row.zero_bonus),
        seeders: Number(row.seeders),
        leechers: Number(row.leechers),
        completed: Number(row.completed),
        created_at: Number(row.created_at),
        meta_json: row.meta_json,
        section_slug: row.section_slug,
        section_name: row.section_name,
        category_slug: row.category_slug,
        category_name: row.category_name,
        uploader_id: row.uploader_id === null ? null : Number(row.uploader_id),
        uploader_name: row.uploader_name,
        pin_level: Number(row.pin_level ?? 0),
        pin_note: row.pin_note ?? null,
        anonymous: Number(row.anonymous ?? 0),
        hot: Number(row.hot ?? 0),
        dead_at: row.dead_at ?? null,
      } satisfies TorrentJoinRow,
      tagsByTorrent.get(id) ?? [],
      viewerId !== null && Number(row.uploader_id) === viewerId,
    );
  });
}

async function loadAnnouncements(db: Db): Promise<Announcement[]> {
  const rows = await db
    .selectFrom("announcements as a")
    .leftJoin("users as u", "u.id", "a.author_id")
    .select([
      "a.id as id",
      "a.title as title",
      "a.body as body",
      "a.pinned as pinned",
      "a.tone as tone",
      "a.created_at as created_at",
      "u.username as author",
    ])
    .orderBy("a.pinned", "desc")
    .orderBy("a.created_at", "desc")
    .limit(5)
    .execute();

  const output: Announcement[] = [];
  for (const row of rows) {
    const parsed = announcementSchema.safeParse({
      id: Number(row.id),
      title: row.title,
      body: row.body,
      author: row.author,
      pinned: Number(row.pinned) === 1,
      tone: row.tone,
      created_at: Number(row.created_at),
    });
    if (parsed.success) output.push(parsed.data);
  }
  return output;
}

async function loadPromos(db: Db): Promise<PromoEvent[]> {
  const rows = await db
    .selectFrom("promo_events")
    .selectAll()
    .orderBy("id", "desc")
    .limit(5)
    .execute();

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    scope: row.scope,
    promo: row.promo,
    starts_at: row.starts_at === null ? null : Number(row.starts_at),
    ends_at: row.ends_at === null ? null : Number(row.ends_at),
  }));
}

export function siteRoutes(deps: { db: Db; config: AppConfig }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    app.get(`${API_PREFIX}/site`, async () => {
      const settings = await loadSettings(db);
      return toSiteIdentity(settings, APP_VERSION);
    });

    app.get(`${API_PREFIX}/bootstrap`, async (request) => {
      const auth = request.auth;
      const permissions = auth ? auth.permissions : [];
      const viewer = {
        loggedIn: auth !== null,
        classRank: auth?.class ? Number(auth.class.rank) : null,
      };
      const [settings, sections, counts, navItems] = await Promise.all([
        loadSettings(db),
        loadSections(db),
        loadCounts(db, auth ? Number(auth.user.id) : null),
        navPages(db, viewer),
      ]);

      return bootstrap.parse({
        site: toSiteIdentity(settings, APP_VERSION),
        nav: buildNav({
          loggedIn: Boolean(auth),
          staffPermissions: permissions,
          pages: navItems,
        }),
        sections,
        permissions,
        counts,
        me: auth ? toUserSummary(auth.user, auth.class) : null,
        config_version: "1",
        download_rules: await downloadRulesFor(db, auth ? Number(auth.user.id) : null),
        uploads: {
          images_enabled: settings.uploads.images_enabled,
          max_image_bytes: settings.uploads.max_image_bytes,
          daily_image_count: settings.uploads.daily_image_count,
          total_bytes_per_user: settings.uploads.total_bytes_per_user,
        },
      });
    });

    app.get(`${API_PREFIX}/home`, async (request) => {
      const [stats, latest, hot, announcements, promos] = await Promise.all([
        loadHomeStats(db),
        loadLatestTorrents(db, request.auth ? Number(request.auth.user.id) : null),
        loadHotTorrents(db, request.auth ? Number(request.auth.user.id) : null),
        loadAnnouncements(db),
        loadPromos(db),
      ]);

      return homeResponse.parse({
        stats,
        latest,
        hot,
        announcements,
        promos,
        my: request.auth
          ? {
              unread: await unreadNotificationCount(db, Number(request.auth.user.id)),
              hnr_due: 0,
            }
          : null,
      });
    });

    app.get(`${API_PREFIX}/rules`, async () => {
      const [settings, sections] = await Promise.all([loadSettings(db), loadSections(db)]);

      return rulesResponse.parse({
        content: settings.site.rules_markdown,
        registration: settings.registration,
        review: settings.review,
        tracker: {
          announce_interval: settings.tracker.announce_interval,
          min_interval: settings.tracker.min_interval,
        },
        hnr: DEFAULT_HNR_POLICY,
        sections: sections.map((section) => ({
          slug: section.slug,
          name: section.name,
          review_mode: section.review_mode,
          charter: section.charter,
          fields: section.fields,
        })),
      });
    });
  };
}
