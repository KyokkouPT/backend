import { z } from "zod";

/**
 * 共享契约（DTO / zod schema）。
 *
 * 这个包在 backend/vendor/contracts 与 frontend/vendor/contracts 各存一份，
 * 内容必须保持一致；改完一边要复制到另一边，并让两边各自 typecheck。
 * 详细同步规则见两个仓库的 README。
 */

/** REST API 前缀；Tracker / RSS / 下载在根路径。 */
export const API_PREFIX = "/api/v1";

/** GET /api/v1/health */
export const healthResponse = z.object({
  ok: z.literal(true),
  service: z.string(),
  version: z.string(),
});
export type HealthResponse = z.infer<typeof healthResponse>;

/** RFC 7807 problem+json 的错误体。 */
export const problemField = z.object({
  path: z.string(),
  message: z.string(),
});
export type ProblemField = z.infer<typeof problemField>;

export const problem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: z.string(),
  request_id: z.string().optional(),
  fields: z.array(problemField).optional(),
});
export type Problem = z.infer<typeof problem>;

/** 用户角色与状态；权限必须在后端校验，前端只用于显示/路由守卫。 */
export const role = z.enum(["user", "moderator", "admin"]);
export type Role = z.infer<typeof role>;

export const userStatus = z.enum([
  "active",
  "suspended",
  "banned",
  /** 等待管理员审核（registration.verification=admin） */
  "pending",
  /** 等待邮箱验证（registration.verification=email） */
  "pending_email",
]);
export type UserStatus = z.infer<typeof userStatus>;

/** 权限 key 常量；后续纵切按需追加，不在前端硬编码字符串。 */
export const PERMISSIONS = {
  staffAvailable: "staff.available",
  staffAccess: "staff.access",
  staffReview: "staff.review",
  staffReports: "staff.reports",
  staffUsers: "staff.users",
  staffBonusShop: "staff.bonus_shop",
  staffUserEditPassword: "staff.user_edit.password",
  staffUserEditUsername: "staff.user_edit.username",
  staffUserEditEmail: "staff.user_edit.email",
  staffUserEditClass: "staff.user_edit.class",
  staffUserEditStatus: "staff.user_edit.status",
  staffUserEditBonus: "staff.user_edit.bonus",
  staffUserEditUploaded: "staff.user_edit.uploaded",
  staffUserEditDownloaded: "staff.user_edit.downloaded",
  staffUserEditInviteBalance: "staff.user_edit.invite_balance",
  staffUserEditWarnings: "staff.user_edit.warnings",
  staffUserEditCustomTitle: "staff.user_edit.custom_title",
  staffAnomalies: "staff.anomalies",
  staffAudit: "staff.audit",
  staffSettings: "staff.settings",
  staffOperations: "staff.operations",
  staffClasses: "staff.classes",
  staffAppeals: "staff.appeals",
  staffAnnouncement: "staff.announcement",
  /** 自定义页面（Markdown + 自定义 slug）的增删改。 */
  staffPages: "staff.pages",
  staffUserWarn: "staff.user_warn",
  staffInviteView: "staff.invite_view",
  staffIpView: "staff.ip_view",
  staffClassSimulate: "staff.class_simulate",
  staffClassHistory: "staff.class_history",
  classAutoPromote: "class.auto_promote",
  classAutoDemote: "class.auto_demote",
  userDonor: "user.donor",
  // 种子级操作权限：这些是「能否做某类动作」的开关，
  // 与 staff.review（能否进审核台）分开，便于只给运营一部分能力。
  torrentUpload: "torrent.upload",
  torrentEdit: "torrent.edit",
  torrentDelete: "torrent.delete",
  torrentPin: "torrent.pin",
  torrentPromote: "torrent.promote",
  torrentAnonymous: "torrent.anonymous",
  torrentAutoApprove: "torrent.auto_approve",
  torrentViewHidden: "torrent.view_hidden",
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/** 列表分页响应的通用外壳；items 由各端点自己定义。 */
export type Page<T> = {
  items: T[];
  next_cursor: string | null;
};

/* ============================ 站点 / 导航 ============================ */

export const siteTheme = z.object({
  default: z.enum(["polar", "aurora"]),
});

export const siteFooter = z.object({
  copyright: z.string(),
  icp: z.string().nullable(),
  disclaimer: z.string(),
  status: z.string(),
});

export const passwordResetStatus = z.object({
  enabled: z.boolean(),
  token_ttl_minutes: z.number().int(),
});

export const registrationVerification = z.enum(["email", "admin", "automatic"]);
export type RegistrationVerification = z.infer<typeof registrationVerification>;

export const siteRegistration = z.object({
  open: z.boolean(),
  invite_registration_enabled: z.boolean(),
  closed_message: z.string(),
  closed_registration_mode: z.enum(["auto", "form", "message"]),
  invite_require_email: z.boolean(),
  invite_require_username: z.boolean(),
  invite_ttl_hours: z.number().int().min(1).max(8760),
  verification: registrationVerification,
});
export type SiteRegistration = z.infer<typeof siteRegistration>;

export const siteIdentity = z.object({
  name: z.string(),
  tagline: z.string(),
  locale: z.string(),
  allow_guest_access: z.boolean(),
  version: z.string(),
  theme: siteTheme,
  modules: z.record(z.string(), z.boolean()),
  registration: siteRegistration,
  password_reset: passwordResetStatus,
  footer: siteFooter,
});
export type SiteIdentity = z.infer<typeof siteIdentity>;

/** 导航项：图标由前端按 key 映射到 lucide，不在契约里放组件。 */
export const navItem = z.object({
  key: z.string(),
  href: z.string(),
  label: z.string(),
  icon: z.string(),
  exact: z.boolean().optional(),
  badge: z.string().nullable().optional(),
});
export type NavItem = z.infer<typeof navItem>;

export const navGroup = z.object({
  label: z.string().optional(),
  items: z.array(navItem),
});
export type NavGroup = z.infer<typeof navGroup>;

export const siteNav = z.object({
  site: z.array(navGroup),
  staff: z.array(navGroup),
});
export type SiteNav = z.infer<typeof siteNav>;

/* ============================ 分区 / 字段 ============================ */

export const sectionFieldType = z.enum(["text", "select", "multiselect", "number", "boolean"]);
export type SectionFieldType = z.infer<typeof sectionFieldType>;

export const sectionField = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  label: z.string(),
  type: sectionFieldType,
  options: z.array(z.string()).optional(),
  required: z.boolean(),
  filterable: z.boolean(),
  display_order: z.number().int(),
  hint: z.string().optional(),
});
export type SectionField = z.infer<typeof sectionField>;

export const category = z.object({
  id: z.number().int(),
  slug: z.string(),
  name: z.string(),
});
export type CategoryRef = z.infer<typeof category>;

export const section = z.object({
  slug: z.string(),
  name: z.string(),
  display_order: z.number().int(),
  review_mode: z.string(),
  charter: z.record(z.string(), z.string()).optional(),
  fields: z.array(sectionField),
  categories: z.array(category),
});
export type Section = z.infer<typeof section>;

/* ============================ 用户 ============================ */

/** 等级的最小展示信息；用于用户摘要、Staff 列表与模拟器。 */
export const classBrief = z.object({
  slug: z.string(),
  name: z.string(),
  rank: z.number().int(),
  badge: z.string().nullable(),
  color: z.string().nullable(),
});
export type ClassBrief = z.infer<typeof classBrief>;

export const userSummary = z.object({
  id: z.number().int(),
  username: z.string(),
  role: role,
  class_key: z.string(),
  class: classBrief,
  status: userStatus,
  uploaded: z.number(),
  downloaded: z.number(),
  /** Tracker 实际累计流量（不打折、不受兑换影响）。 */
  raw_uploaded: z.number(),
  raw_downloaded: z.number(),
  bonus: z.number(),
  /** downloaded 为 0 时无法计算分享率，返回 null（前端展示 ∞ / —）。 */
  ratio: z.number().nullable(),
  seedtime: z.number(),
  created_at: z.number(),
});
export type UserSummary = z.infer<typeof userSummary>;

export const bootstrapCounts = z.object({
  pending_review: z.number().int(),
  open_reports: z.number().int(),
  anomalies: z.number().int(),
  /** 未读站内通知。 */
  unread: z.number().int(),
  /** 未读私信（会话级未读消息总数）。 */
  pm_unread: z.number().int(),
});
export type BootstrapCounts = z.infer<typeof bootstrapCounts>;

export const bootstrap = z.object({
  site: siteIdentity,
  nav: siteNav,
  sections: z.array(section),
  permissions: z.array(z.string()),
  counts: bootstrapCounts,
  me: userSummary.nullable(),
  config_version: z.string(),
  download_rules: z.object({ version: z.number().int(), required: z.boolean() }).optional(),
  /** 统一上传的当前配置：前端据此决定是否显示上传入口。 */
  uploads: z.object({
    images_enabled: z.boolean(),
    max_image_bytes: z.number().int(),
    /** 每人 24 小时内最多张数；0 = 不限制。 */
    daily_image_count: z.number().int(),
    /** 每人累计容量上限；0 = 不限制。 */
    total_bytes_per_user: z.number().int(),
  }),
});
export type Bootstrap = z.infer<typeof bootstrap>;

export const loginSecuritySettings = z.object({
  enabled: z.boolean(), max_failures_per_ip: z.number().int().min(1).max(10000),
  max_failures_per_account: z.number().int().min(1).max(10000),
  window_minutes: z.number().int().min(1).max(1440), retention_days: z.number().int().min(1).max(3650),
});
export type LoginSecuritySettings = z.infer<typeof loginSecuritySettings>;
export const loginSecurityResponse = z.object({ settings: loginSecuritySettings });
export const accountLifecycleSettings = z.object({ parking_enabled: z.boolean() }).strict();
export type AccountLifecycleSettings = z.infer<typeof accountLifecycleSettings>;
export const accountParkingBody = z.object({ parked: z.boolean() }).strict();
export const accountParkingResponse = z.object({ parking_enabled: z.boolean(), parked_at: z.number().int().nonnegative().nullable() });
export type AccountParkingResponse = z.infer<typeof accountParkingResponse>;
export const accountLifecyclePreviewPolicy = z.object({
  no_transfer_days: z.number().int().min(0).max(36500),
  inactive_days: z.number().int().min(0).max(36500),
  parked_days: z.number().int().min(0).max(36500),
  notice_days: z.number().int().min(1).max(3650),
  exempt_rank: z.number().int().min(1).max(1000000),
}).strict().superRefine((value, ctx) => {
  for (const key of ["no_transfer_days", "inactive_days", "parked_days"] as const) {
    if (value[key] > 0 && value[key] <= value.notice_days) ctx.addIssue({ code: "custom", path: [key], message: "停用阈值必须大于通知提前天数，或设为 0 关闭" });
  }
});
export type AccountLifecyclePreviewPolicy = z.infer<typeof accountLifecyclePreviewPolicy>;
export const accountLifecyclePreviewBody = z.object({ policy: accountLifecyclePreviewPolicy,
  after_id: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(50) }).strict();
export const accountLifecyclePreviewResponse = z.object({
  evaluated_at: z.number(), next_cursor: z.number().nullable(),
  items: z.array(z.object({ user_id: z.number(), username: z.string(), status: z.string(), class_name: z.string().nullable(),
    parked_at: z.number().nullable(), last_activity_at: z.number(), inactive_days: z.number(), threshold_days: z.number(),
    action: z.enum(["none", "notify", "disable_candidate"]),
    reason: z.enum(["status_exempt", "staff_exempt", "rank_exempt", "class_unknown", "threshold_disabled", "not_due", "no_transfer", "inactive", "parked"]),
  })),
});
export type AccountLifecyclePreviewResponse = z.infer<typeof accountLifecyclePreviewResponse>;
export const inactivityPolicy = z.object({ enabled: z.boolean(), revision: z.number().int().nonnegative(), policy: accountLifecyclePreviewPolicy }).strict();
export type InactivityPolicy = z.infer<typeof inactivityPolicy>;
export const inactivityPreviewResponse = z.object({ evaluated_at: z.number(), next_cursor: z.number().nullable(), revision: z.number(), enabled: z.boolean(),
  items: z.array(accountLifecyclePreviewResponse.shape.items.element.extend({
    next_action: z.enum(["none", "notify", "wait", "suspend", "suspended"]),
    notified_at: z.number().nullable(), disable_at: z.number().nullable(), disabled_at: z.number().nullable(),
  })),
});
export type InactivityPreviewResponse = z.infer<typeof inactivityPreviewResponse>;
export const lifecycleMailSettingsBody = z.object({ enabled: z.boolean(), revision: z.number().int().nonnegative() }).strict();
export const lifecycleMailStatus = lifecycleMailSettingsBody.extend({ smtp_available: z.boolean(), pending: z.number(), failed: z.number(), sent: z.number() });
export type LifecycleMailStatus = z.infer<typeof lifecycleMailStatus>;
export const accountErasurePolicy = z.object({
  retention_days: z.number().int().min(1).max(36500),
  notice_days: z.number().int().min(1).max(3650),
  exempt_rank: z.number().int().min(1).max(1000000),
}).strict();
export const accountErasureSettings = z.object({ enabled: z.boolean(), revision: z.number().int().nonnegative(), policy: accountErasurePolicy }).strict();
export type AccountErasureSettings = z.infer<typeof accountErasureSettings>;
export const saveAccountErasureBody = accountErasureSettings.extend({ preview_token: z.string().min(32).max(128).optional() });
export const previewAccountErasureBody = z.object({ policy: accountErasurePolicy,
  after_id: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(50) }).strict();
export const accountErasurePreviewResponse = z.object({ evaluated_at: z.number(), revision: z.number(), enabled: z.boolean(),
  next_cursor: z.number().nullable(), preview_token: z.string().optional(),
  items: z.array(z.object({ user_id: z.number(), username: z.string(), status: z.string(),
    disabled_at: z.number().nullable(), retention_until: z.number().nullable(), notified_at: z.number().nullable(),
    erase_at: z.number().nullable(), anonymized_at: z.number().nullable(),
    action: z.enum(["none", "notify", "wait", "anonymize", "blocked", "anonymized"]),
    reason: z.enum(["not_inactivity_suspended", "staff_exempt", "rank_exempt", "class_unknown", "retention", "eligible", "blocked", "anonymized"]),
    blockers: z.array(z.string()),
  })),
});
export type AccountErasurePreviewResponse = z.infer<typeof accountErasurePreviewResponse>;
export const loginEvent = z.object({ id: z.number().int(), user_id: z.number().nullable(), username: z.string().nullable(), ip: z.string(), user_agent: z.string(), outcome: z.string(), created_at: z.number() });
export type LoginEvent = z.infer<typeof loginEvent>;
export const loginEventsResponse = z.object({ items: z.array(loginEvent), next_cursor: z.string().nullable() });
export type LoginEventsResponse = z.infer<typeof loginEventsResponse>;
export const sharedIpsResponse = z.object({ items: z.array(z.object({ ip: z.string(), users: z.number().int(), last_login_at: z.number() })) });
export type SharedIpsResponse = z.infer<typeof sharedIpsResponse>;

export const downloadRulesResponse = z.object({
  version: z.number().int().min(0), markdown: z.string(), published_at: z.number().nullable(),
  enabled: z.boolean(), accepted: z.boolean(), required: z.boolean(),
});
export type DownloadRulesResponse = z.infer<typeof downloadRulesResponse>;
export const staffDownloadRulesResponse = downloadRulesResponse.extend({ draft_markdown: z.string(), draft_revision: z.number().int().min(0) });
export type StaffDownloadRulesResponse = z.infer<typeof staffDownloadRulesResponse>;
export const acceptDownloadRulesBody = z.object({ version: z.number().int().min(1) });
export const saveDownloadRulesBody = z.object({ markdown: z.string().max(20000), revision: z.number().int().min(0), enabled: z.boolean().optional() });
export const publishDownloadRulesBody = z.object({ revision: z.number().int().min(0) });

/* ============================ 种子 / 首页 ============================ */

export const promo = z.enum(["free", "2x", "50", "30", "none"]);
export type Promo = z.infer<typeof promo>;

/* ============================ 促销体系 ============================ */

/**
 * 促销叠加方式。
 *
 * - `best`（默认）：取所有适用促销里对用户最优惠的一个，不叠加；
 * - `stack`：多个促销相乘（免费优先，仍是 0）；
 * - `site_override`：全站促销直接覆盖单种促销。
 */
export const promoStackMode = z.enum(["best", "stack", "site_override"]);
export type PromoStackMode = z.infer<typeof promoStackMode>;

/** 促销来源：单种手动设置 / 全站活动 / 自动规则。 */
export const promoSource = z.enum(["torrent", "site", "auto"]);
export type PromoSource = z.infer<typeof promoSource>;

export const promoPolicy = z.object({
  /** 全站促销：`none` 表示未启用。 */
  site_promo: promo,
  /** 全站促销截止时间；null 表示手动关闭前一直有效。 */
  site_promo_ends_at: z.number().int().nullable(),
  stack_mode: promoStackMode,
  /** 单种促销到期后自动转换；`none` 表示不转换。 */
  expire_promo: promo,
  /** 随机促销权重，0 表示关闭。命中后按 promo 加权抽取。 */
  random_enabled: z.boolean(),
  random_chance_percent: z.number().int().min(0).max(100),
  /** 大种子自动促销：体积阈值（字节），0 表示关闭。 */
  large_torrent_bytes: z.number().int().min(0),
  large_torrent_promo: promo,
});
export type PromoPolicy = z.infer<typeof promoPolicy>;

export const promoPolicyResponse = z.object({
  policy: promoPolicy,
  revision: z.number().int(),
});
export type PromoPolicyResponse = z.infer<typeof promoPolicyResponse>;

export const updatePromoPolicyBody = promoPolicy.partial().extend({
  revision: z.number().int(),
});
export type UpdatePromoPolicyBody = z.infer<typeof updatePromoPolicyBody>;

/* ============================ 自动热门 ============================ */

/**
 * 自动热门策略。
 *
 * 判定口径用「种子活跃度」而不是裸下载量：下载完成多但无人做种的种子
 * 对站点没价值，所以 seeders 权重更高。
 *
 * 默认关闭：热门标记会出现在列表里，属于运营决策。
 */
export const hotPolicy = z.object({
  enabled: z.boolean(),
  /** 参与评选的最小做种数，过滤掉死种。 */
  min_seeders: z.number().int().min(0).max(100000),
  /** 参与评选的最小完成数。 */
  min_completed: z.number().int().min(0).max(10000000),
  /** 最多标记多少个种子。 */
  max_marked: z.number().int().min(1).max(200),
  /** 只看最近多少天内发布的种子；0 表示不限时间。 */
  within_days: z.number().int().min(0).max(3650),
});
export type HotPolicy = z.infer<typeof hotPolicy>;

export const hotPolicyResponse = z.object({
  policy: hotPolicy,
  revision: z.number().int(),
});
export type HotPolicyResponse = z.infer<typeof hotPolicyResponse>;

export const updateHotPolicyBody = hotPolicy.partial().extend({
  revision: z.number().int(),
});
export type UpdateHotPolicyBody = z.infer<typeof updateHotPolicyBody>;

/** 手动改热门标记（自动规则之外的人工干预）。 */
export const setTorrentHotBody = z.object({
  hot: z.boolean(),
});
export type SetTorrentHotBody = z.infer<typeof setTorrentHotBody>;

/* ============================ 每日签到 ============================ */

/**
 * 签到策略。
 *
 * 默认关闭：签到会发魔力值，属于经济策略。
 *
 * 奖励模型：首日 `base_reward`，连续每天递增 `increment`，上限 `max_reward`；
 * 断签重置为 base。另有连续天数阶梯，达到 `streak_days` 当天额外给 `bonus`。
 */
export const checkinPolicy = z.object({
  enabled: z.boolean(),
  /** 首日/断签后第一天的奖励。 */
  base_reward: z.number().min(0).max(100000),
  /** 连续签到每天在基础奖励上递增的数值。 */
  increment: z.number().min(0).max(10000),
  /** 单日奖励上限。 */
  max_reward: z.number().min(0).max(100000),
  /** 签到基准时区偏移（分钟）；默认东八区 480。 */
  timezone_offset_minutes: z.number().int().min(-720).max(840),
  /** 补签卡单价（魔力值）；0 表示不支持补签。 */
  makeup_price: z.number().min(0).max(100000),
  /** 阶梯奖励：连续 N 天额外奖励。 */
  streak_bonuses: z.array(
    z.object({
      days: z.number().int().min(1).max(3650),
      bonus: z.number().min(0).max(1000000),
    }),
  ).max(20),
});
export type CheckinPolicy = z.infer<typeof checkinPolicy>;

export const checkinPolicyResponse = z.object({
  policy: checkinPolicy,
  revision: z.number().int(),
});
export type CheckinPolicyResponse = z.infer<typeof checkinPolicyResponse>;

export const updateCheckinPolicyBody = checkinPolicy.partial().extend({
  revision: z.number().int(),
});
export type UpdateCheckinPolicyBody = z.infer<typeof updateCheckinPolicyBody>;

/** 今日签到状态，供前端渲染按钮与日历。 */
export const checkinStatus = z.object({
  /** 策略是否启用；关闭时前端隐藏入口。 */
  enabled: z.boolean(),
  /** 今天是否已签到。 */
  checked_in_today: z.boolean(),
  /** 当前连续天数（含今天，若已签到）。 */
  streak: z.number().int(),
  /** 今天签到可得（或已得）的奖励。 */
  today_reward: z.number(),
  /** 明天签到可得的奖励，用于「连续会有更多」的提示。 */
  next_reward: z.number(),
  /** 最近 30 天的签到日期，YYYY-MM-DD，按本地基准时区。 */
  recent_days: z.array(z.object({ date: z.string(), reward: z.number() })),
  /** 补签是否可用及价格。 */
  makeup: z.object({ available: z.boolean(), price: z.number() }),
});
export type CheckinStatus = z.infer<typeof checkinStatus>;

export const checkinResponse = z.object({
  ok: z.boolean(),
  reward: z.number(),
  streak: z.number().int(),
  balance: z.number(),
  /** 命中的阶梯奖励，没有则为 0。 */
  streak_bonus: z.number(),
});
export type CheckinResponse = z.infer<typeof checkinResponse>;

export const checkinMakeupBody = z.object({
  /** 要补签的日期 YYYY-MM-DD。 */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type CheckinMakeupBody = z.infer<typeof checkinMakeupBody>;

/* ============================ 勋章 ============================ */

/**
 * 勋章定义。
 *
 * `bonus_multiplier` 是魔力产出的乘数（1 表示无加成）。
 * 只有**佩戴中**的勋章生效，佩戴数量受策略的 `max_wear` 限制。
 */
export const medal = z.object({
  id: z.number().int(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  color: z.string().nullable(),
  /** 魔力产出乘数；1 表示无加成。 */
  bonus_multiplier: z.number(),
  /** 有效期天数；0 表示永久。 */
  duration_days: z.number().int(),
  enabled: z.boolean(),
  display_order: z.number().int(),
});
export type Medal = z.infer<typeof medal>;

export const medalsResponse = z.object({ items: z.array(medal) });
export type MedalsResponse = z.infer<typeof medalsResponse>;

export const createMedalBody = z.object({
  slug: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "只能使用小写字母、数字与连字符"),
  name: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  color: z.string().max(32).optional(),
  bonus_multiplier: z.number().min(1).max(10).default(1),
  duration_days: z.number().int().min(0).max(3650).default(0),
  display_order: z.number().int().min(0).max(999).optional(),
});
export type CreateMedalBody = z.infer<typeof createMedalBody>;

export const updateMedalBody = z.object({
  name: z.string().min(1).max(64).optional(),
  description: z.string().max(500).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  bonus_multiplier: z.number().min(1).max(10).optional(),
  duration_days: z.number().int().min(0).max(3650).optional(),
  enabled: z.boolean().optional(),
  display_order: z.number().int().min(0).max(999).optional(),
});
export type UpdateMedalBody = z.infer<typeof updateMedalBody>;

/** 用户持有的勋章。 */
export const userMedal = z.object({
  medal: medal,
  granted_at: z.number(),
  /** null 表示永久。 */
  expires_at: z.number().nullable(),
  worn: z.boolean(),
  source: z.string(),
});
export type UserMedal = z.infer<typeof userMedal>;

export const userMedalsResponse = z.object({
  items: z.array(userMedal),
  /** 最多可佩戴数量。 */
  max_wear: z.number().int(),
  /** 当前佩戴数量。 */
  worn_count: z.number().int(),
});
export type UserMedalsResponse = z.infer<typeof userMedalsResponse>;

export const grantMedalBody = z.object({
  username: z.string().min(1).max(64),
  medal_slug: z.string().min(1).max(32),
  /** 覆盖勋章默认有效期；不传则用勋章定义的 `duration_days`。 */
  duration_days: z.number().int().min(0).max(3650).optional(),
  note: z.string().max(200).optional(),
});
export type GrantMedalBody = z.infer<typeof grantMedalBody>;

export const revokeMedalBody = z.object({
  username: z.string().min(1).max(64),
  medal_slug: z.string().min(1).max(32),
});
export type RevokeMedalBody = z.infer<typeof revokeMedalBody>;

export const wearMedalBody = z.object({
  medal_slug: z.string().min(1).max(32),
  worn: z.boolean(),
});
export type WearMedalBody = z.infer<typeof wearMedalBody>;

export const medalPolicy = z.object({
  enabled: z.boolean(),
  /** 最多同时佩戴几个；超出时拒绝。 */
  max_wear: z.number().int().min(1).max(20),
});
export type MedalPolicy = z.infer<typeof medalPolicy>;

export const medalPolicyResponse = z.object({
  policy: medalPolicy,
  revision: z.number().int(),
});
export type MedalPolicyResponse = z.infer<typeof medalPolicyResponse>;

export const updateMedalPolicyBody = medalPolicy.partial().extend({
  revision: z.number().int(),
});
export type UpdateMedalPolicyBody = z.infer<typeof updateMedalPolicyBody>;

/* ============================ Tracker 运营 ============================ */

export const trackerPolicy = z.object({
  /**
   * 客户端准入模式：
   * - `off`：不检查（默认）
   * - `blacklist`：命中 deny 规则拒绝，其余放行
   * - `whitelist`：只有命中 allow 规则才放行
   */
  client_mode: z.enum(["off", "blacklist", "whitelist"]),
  /** announce 采样日志；默认关闭（热路径写库开销大）。 */
  announce_log_enabled: z.boolean(),
  announce_log_retention_days: z.number().int().min(1).max(90),
  dead_torrent_enabled: z.boolean(),
  /** 多少天无做种算死种。 */
  dead_after_days: z.number().int().min(1).max(3650),
  /** 允许的滞留下载数上限；0 表示只清理完全没有 peer 的种子。 */
  dead_min_seeders: z.number().int().min(0).max(100000),
  /** 死种处理：只标记还是同时软删除。 */
  dead_action: z.enum(["mark", "delete"]),
});
export type TrackerPolicy = z.infer<typeof trackerPolicy>;

export const trackerPolicyResponse = z.object({
  policy: trackerPolicy,
  revision: z.number().int(),
});
export type TrackerPolicyResponse = z.infer<typeof trackerPolicyResponse>;

export const updateTrackerPolicyBody = trackerPolicy.partial().extend({
  revision: z.number().int(),
});
export type UpdateTrackerPolicyBody = z.infer<typeof updateTrackerPolicyBody>;

/* ============================ 种子认领 ============================ */

export const claimProgress = z.object({
  /** 认领后累计做种秒数（基线差值）。 */
  seeded_seconds: z.number().int(),
  uploaded_bytes: z.number().int(),
  required_seconds: z.number().int(),
  required_bytes: z.number().int(),
  /** 满足其一即达标。 */
  reached: z.boolean(),
});
export type ClaimProgress = z.infer<typeof claimProgress>;

export const claimStatus = z.enum(["active", "reached", "unreached", "given_up", "removed"]);
export type ClaimStatus = z.infer<typeof claimStatus>;

export const claimItem = z.object({
  id: z.number().int(),
  torrent_id: z.number().int(),
  torrent_name: z.string(),
  torrent_size: z.number().int(),
  status: claimStatus,
  expires_at: z.number(),
  resolved_at: z.number().nullable(),
  created_at: z.number(),
  progress: claimProgress,
});
export type ClaimItem = z.infer<typeof claimItem>;

export const claimsResponse = z.object({
  items: z.array(claimItem),
  /** 当前策略，供页面写明规则。 */
  policy: z.object({
    enabled: z.boolean(),
    ttl_days: z.number().int(),
    standard_seed_hours: z.number().int(),
    standard_uploaded_times: z.number(),
    max_per_user: z.number().int(),
    give_up_deduct: z.number().int(),
    unreached_deduct: z.number().int(),
  }),
});
export type ClaimsResponse = z.infer<typeof claimsResponse>;

/** 种子详情页：我是否已认领 + 站点是否开启认领。 */
export const claimState = z.object({
  enabled: z.boolean(),
  claim: z.object({ id: z.number().int(), expires_at: z.number().int() }).nullable(),
  /** 不能认领时的说明（已有做种者 / 人数已满 / 已认领）。 */
  reason: z.string().nullable(),
});
export type ClaimState = z.infer<typeof claimState>;

/* ============================ 自动化规则 ============================ */

export const autoRule = z.object({
  id: z.number().int(),
  name: z.string(),
  /** hnr_ban（已实现）；其它类型尚无执行器。 */
  kind: z.string(),
  params: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
});
export type AutoRule = z.infer<typeof autoRule>;

export const autoRulesResponse = z.object({ items: z.array(autoRule) });
export type AutoRulesResponse = z.infer<typeof autoRulesResponse>;

export const updateAutoRuleBody = z.object({
  name: z.string().min(1).max(120).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateAutoRuleBody = z.infer<typeof updateAutoRuleBody>;

export const createAutoRuleBody = z.object({
  name: z.string().min(1).max(120),
  kind: z.enum(["hnr_ban"]),
  params: z.record(z.string(), z.unknown()).default({}),
  enabled: z.boolean().default(false),
});
export type CreateAutoRuleBody = z.infer<typeof createAutoRuleBody>;

export const autoRuleRunResponse = z.object({
  ok: z.literal(true),
  results: z.array(
    z.object({
      rule: z.string(),
      acted: z.number().int(),
      skipped: z.number().int(),
      dry_run: z.boolean(),
    }),
  ),
});
export type AutoRuleRunResponse = z.infer<typeof autoRuleRunResponse>;

/* ============================ 速度档 ============================ */

/**
 * 上传/下载速度档：**用户自报，只用于展示与统计，不做限速**。
 * Tracker 没有限速能力，别把它当带宽控制用。
 */
export const speedTier = z.object({
  id: z.number().int(),
  kind: z.enum(["upload", "download"]),
  name: z.string(),
  sort_order: z.number().int(),
  enabled: z.boolean(),
});
export type SpeedTier = z.infer<typeof speedTier>;

export const speedTiersResponse = z.object({ items: z.array(speedTier) });
export type SpeedTiersResponse = z.infer<typeof speedTiersResponse>;

export const createSpeedTierBody = z.object({
  kind: z.enum(["upload", "download"]),
  name: z.string().min(1).max(64),
  sort_order: z.number().int().min(0).max(9999).default(100),
  enabled: z.boolean().default(true),
});
export type CreateSpeedTierBody = z.infer<typeof createSpeedTierBody>;

export const updateSpeedTierBody = createSpeedTierBody.partial();
export type UpdateSpeedTierBody = z.infer<typeof updateSpeedTierBody>;

/** 我的速度档（含可选项，便于前端一次性渲染下拉）。 */
export const mySpeedResponse = z.object({
  upload: speedTier.nullable(),
  download: speedTier.nullable(),
  options: z.object({
    upload: z.array(speedTier),
    download: z.array(speedTier),
  }),
});
export type MySpeedResponse = z.infer<typeof mySpeedResponse>;

export const updateMySpeedBody = z.object({
  upload_speed_id: z.number().int().positive().nullable(),
  download_speed_id: z.number().int().positive().nullable(),
});
export type UpdateMySpeedBody = z.infer<typeof updateMySpeedBody>;

/* ============================ 客户端规则 ============================ */

export const clientRule = z.object({
  id: z.number().int(),
  name: z.string(),
  /** 对客户端家族键与展示名匹配的正则（不区分大小写）。 */
  pattern: z.string(),
  action: z.enum(["allow", "deny"]),
  /** 越小越先匹配；第一条命中的生效。 */
  priority: z.number().int(),
  enabled: z.boolean(),
  comment: z.string().nullable(),
});
export type ClientRule = z.infer<typeof clientRule>;

export const clientRulesResponse = z.object({
  items: z.array(clientRule),
  /** 当前模式，便于前端说明"现在到底在拦什么"。 */
  mode: z.enum(["off", "blacklist", "whitelist"]),
});
export type ClientRulesResponse = z.infer<typeof clientRulesResponse>;

export const createClientRuleBody = z.object({
  name: z.string().min(1).max(120),
  pattern: z.string().min(1).max(200),
  action: z.enum(["allow", "deny"]).default("deny"),
  priority: z.number().int().min(0).max(99999).default(100),
  enabled: z.boolean().default(true),
  comment: z.string().max(200).nullable().default(null),
});
export type CreateClientRuleBody = z.infer<typeof createClientRuleBody>;

export const updateClientRuleBody = createClientRuleBody.partial();
export type UpdateClientRuleBody = z.infer<typeof updateClientRuleBody>;

export const trackerUrlItem = z.object({
  id: z.number().int(),
  url: z.string(),
  label: z.string().nullable(),
  protocol: z.enum(["http", "https", "udp"]),
  display_order: z.number().int(),
  enabled: z.boolean(),
});
export type TrackerUrlItem = z.infer<typeof trackerUrlItem>;

export const trackerUrlsResponse = z.object({ items: z.array(trackerUrlItem) });
export type TrackerUrlsResponse = z.infer<typeof trackerUrlsResponse>;

export const createTrackerUrlBody = z.object({
  url: z.string().min(4).max(255),
  label: z.string().max(64).optional(),
  display_order: z.number().int().min(0).max(999).optional(),
});
export type CreateTrackerUrlBody = z.infer<typeof createTrackerUrlBody>;

export const updateTrackerUrlBody = z.object({
  label: z.string().max(64).nullable().optional(),
  display_order: z.number().int().min(0).max(999).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateTrackerUrlBody = z.infer<typeof updateTrackerUrlBody>;

/** 客户端分布统计。 */
export const clientStatItem = z.object({
  family: z.string(),
  label: z.string(),
  peers: z.number().int(),
  seeders: z.number().int(),
  leechers: z.number().int(),
});
export type ClientStatItem = z.infer<typeof clientStatItem>;

export const clientStatsResponse = z.object({
  items: z.array(clientStatItem),
  total: z.number().int(),
});
export type ClientStatsResponse = z.infer<typeof clientStatsResponse>;

/** announce 日志条目（站务查看）。 */
export const announceLogItem = z.object({
  id: z.number().int(),
  username: z.string().nullable(),
  torrent_name: z.string().nullable(),
  event: z.string().nullable(),
  ip: z.string().nullable(),
  uploaded: z.number(),
  downloaded: z.number(),
  left: z.number(),
  client_name: z.string().nullable(),
  created_at: z.number(),
});
export type AnnounceLogItem = z.infer<typeof announceLogItem>;

export const announceLogsResponse = z.object({
  items: z.array(announceLogItem),
  next_cursor: z.number().int().nullable(),
});
export type AnnounceLogsResponse = z.infer<typeof announceLogsResponse>;

/* ============================ 批量移动分区 ============================ */

export const bulkMoveBody = z.object({
  /** 要移动的种子 ID，最多 200 条。 */
  ids: z.array(z.number().int().positive()).min(1).max(200),
  section: z.string().min(1).max(32),
  category: z.string().min(1).max(32),
});
export type BulkMoveBody = z.infer<typeof bulkMoveBody>;

export const bulkMoveResponse = z.object({
  moved: z.number().int(),
  /** 因字段校验失败而跳过的种子。 */
  skipped: z.array(z.object({ id: z.number().int(), reason: z.string() })),
});
export type BulkMoveResponse = z.infer<typeof bulkMoveResponse>;

/** 生效后的促销，供前端展示与测试断言。 */
export const effectivePromo = z.object({
  promo,
  source: promoSource,
  /** 命中的全部来源，按优惠程度排序；第一个即生效值。 */
  candidates: z.array(z.object({ promo, source: promoSource })),
});
export type EffectivePromo = z.infer<typeof effectivePromo>;


export const torrentSectionRef = z.object({ slug: z.string(), name: z.string() });
export const torrentCategoryRef = z.object({ slug: z.string(), name: z.string() });
export const torrentUploader = z.object({
  id: z.number().int(),
  name: z.string(),
  hue: z.number().int(),
});

export const torrentSummary = z.object({
  id: z.number().int(),
  name: z.string(),
  section: torrentSectionRef,
  category: torrentCategoryRef,
  uploader: torrentUploader.nullable(),
  size: z.number(),
  files_count: z.number().int(),
  promo,
  seeders: z.number().int(),
  leechers: z.number().int(),
  completed: z.number().int(),
  created_at: z.number(),
  tags: z.array(z.string()),
  meta: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  zero_bonus: z.boolean(),
  /**
   * 这颗种子是否受 H&R 考核（已把种子级覆盖与分区策略合起来算过）。
   * 前端用它显示 HR 标记，RSS 用它加 `[HR]`。
   */
  hnr: z.boolean(),
  /** 种子级覆盖原值：inherit / on / off。 */
  hnr_mode: z.enum(["inherit", "on", "off"]),
  /** 计入实际生效的促销（含全站活动与自动规则）；`promo` 仍是单种设置值。 */
  effective_promo: effectivePromo,
  /** 0 不置顶、1 一级、2 二级；列表按 2→1→0 排序。 */
  pin_level: z.number().int(),
  /** 置顶说明，未置顶时为 null。 */
  pin_note: z.string().nullable(),
  /** 匿名发布：此时 `uploader` 恒为 null。 */
  anonymous: z.boolean(),
  /** 自动或手动标记的热门。 */
  hot: z.boolean(),
  /** 被死种清理标记过；列表上显示提示，仍可见。 */
  dead: z.boolean(),
  /** 收藏数，作为热度参考。 */
  favorite_count: z.number().int(),
  owned: z.boolean(),
  download_url: z.string(),
});
export type TorrentSummary = z.infer<typeof torrentSummary>;

export const announcement = z.object({
  id: z.number().int(),
  title: z.string(),
  body: z.string(),
  author: z.string().nullable(),
  pinned: z.boolean(),
  tone: z.enum(["info", "warn"]),
  created_at: z.number(),
});
export type Announcement = z.infer<typeof announcement>;

export const promoEvent = z.object({
  id: z.number().int(),
  name: z.string(),
  scope: z.string(),
  promo: z.string(),
  starts_at: z.number().nullable(),
  ends_at: z.number().nullable(),
});
export type PromoEvent = z.infer<typeof promoEvent>;

export const homeStats = z.object({
  users: z.number().int(),
  torrents: z.number().int(),
  seeders: z.number().int(),
  leechers: z.number().int(),
  peers: z.number().int(),
  new_today: z.number().int(),
});
export type HomeStats = z.infer<typeof homeStats>;

export const homeResponse = z.object({
  stats: homeStats,
  latest: z.array(torrentSummary),
  /** 热门种子；策略关闭时为空数组。 */
  hot: z.array(torrentSummary),
  announcements: z.array(announcement),
  promos: z.array(promoEvent),
  my: z
    .object({
      unread: z.number().int(),
      hnr_due: z.number().int(),
    })
    .nullable(),
});
export type HomeResponse = z.infer<typeof homeResponse>;

/* ============================ 认证 / 我的 / 规则 ============================ */

export const csrfResponse = z.object({ csrf_token: z.string() });
export type CsrfResponse = z.infer<typeof csrfResponse>;

export const passwordResetRequest = z.object({
  identifier: z.string().min(1).max(190),
});

export const passwordResetCompleteBody = z.object({
  token: z.string().min(20).max(256),
  password: z.string().min(8).max(200),
  password_confirm: z.string().min(8).max(200),
});


export const passwordResetRequestResponse = z.object({
  ok: z.literal(true),
  message: z.string(),
});
export type PasswordResetRequestResponse = z.infer<typeof passwordResetRequestResponse>;

export const verifyEmailBody = z.object({
  token: z.string().min(20).max(256),
});

export const verifyEmailResponse = z.object({
  ok: z.literal(true),
  username: z.string(),
});

export const resendVerificationBody = z.object({
  identifier: z.string().min(1).max(190),
});

export const resendVerificationResponse = z.object({
  ok: z.literal(true),
  message: z.string(),
});
export type ResendVerificationResponse = z.infer<typeof resendVerificationResponse>;

export const loginRequest = z.object({
  username: z.string().min(1).max(190),
  password: z.string().min(1).max(200),
  captcha_code: z.string().min(1).max(16),
  totp_code: z.string().max(16).optional(),
});
export type LoginRequest = z.infer<typeof loginRequest>;

export const loginResponse = z.object({
  user: userSummary,
  csrf_token: z.string(),
});
export type LoginResponse = z.infer<typeof loginResponse>;

export const authMeResponse = z.object({
  user: userSummary,
  permissions: z.array(z.string()),
  unread_count: z.number().int(),
  todo: z.object({ pending_review: z.number().int() }),
});
export type AuthMeResponse = z.infer<typeof authMeResponse>;

export const hnrItem = z.object({
  id: z.number().int(),
  torrent_id: z.number().int(),
  name: z.string(),
  deadline_at: z.number(),
  required_seconds: z.number().int(),
  seeded_seconds: z.number().int(),
  status: z.string(),
  resolved_at: z.number().nullable(),
});

export const snatchItem = z.object({
  torrent_id: z.number().int(),
  name: z.string(),
  uploaded: z.number(),
  downloaded: z.number(),
  seedtime: z.number(),
  last_announce_at: z.number().nullable(),
  status: z.string(),
});

export const meResponse = z.object({
  user: userSummary,
  stats: z.object({
    seeding: z.number().int(),
    leeching: z.number().int(),
    published: z.number().int(),
  }),
  hnr: z.array(hnrItem),
  hnr_credits: z.number().int(),
  snatches: z.array(snatchItem),
  rss_url: z.string(),
  bonus_yield_per_hour: z.number(),
  bonus_frozen_until: z.number().nullable(),
});
export type MeResponse = z.infer<typeof meResponse>;

export const rulesSection = z.object({
  slug: z.string(),
  name: z.string(),
  review_mode: z.string(),
  charter: z.record(z.string(), z.string()).optional(),
  fields: z.array(sectionField),
});

export const rulesResponse = z.object({
  content: z.string(),
  registration: siteRegistration,
  review: z.object({
    auto_approve_trusted: z.boolean(),
    trusted_min_approved: z.number().int(),
    pending_alert_hours: z.number().int(),
  }),
  tracker: z.object({
    announce_interval: z.number().int(),
    min_interval: z.number().int(),
  }),
  hnr: z.object({
    enabled: z.boolean(),
    seed_seconds: z.number().int(),
    deadline_days: z.number().int(),
  }),
  sections: z.array(rulesSection),
});
export type RulesResponse = z.infer<typeof rulesResponse>;

/* ============================ 目录 / 上传 / 审核 / 通知 ============================ */

export const torrentListResponse = z.object({
  items: z.array(torrentSummary),
  next_cursor: z.string().nullable(),
});
export type TorrentListResponse = z.infer<typeof torrentListResponse>;

export const torrentFile = z.object({ path: z.string(), size: z.number() });
export type TorrentFile = z.infer<typeof torrentFile>;

export const torrentDetail = torrentSummary.extend({
  info_hash: z.string(),
  description: z.string().nullable(),
  files: z.array(torrentFile),
  related: z.array(torrentSummary),
});
export type TorrentDetail = z.infer<typeof torrentDetail>;

/* ============================ 统一上传 ============================ */

/** 当前用户的上传用量与限额，供编辑器显示"还剩多少"。 */
export const uploadQuotaResponse = z.object({
  enabled: z.boolean(),
  /** 最近 24 小时已上传张数。 */
  used_today: z.number().int(),
  daily_limit: z.number().int(),
  /** 累计占用字节。 */
  used_bytes: z.number().int(),
  total_limit: z.number().int(),
});
export type UploadQuotaResponse = z.infer<typeof uploadQuotaResponse>;

export const uploadImageResponse = z.object({
  ok: z.literal(true),
  id: z.number().int(),
  /** 站内相对地址，直接塞进 Markdown/HTML 即可。 */
  url: z.string(),
  mime: z.string(),
  size: z.number().int(),
});
export type UploadImageResponse = z.infer<typeof uploadImageResponse>;

/* ============================ 自定义页面 ============================ */

/**
 * 页面 slug 规则：`/p/<slug>`。
 *
 * 只允许小写字母、数字与连字符，首尾不能是连字符，2–64 位。
 * 因为页面挂在 `/p/` 前缀下，**不需要与站内路由抢路径**，也就不需要保留字黑名单。
 */
export const PAGE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/;

/** 列表项（不含正文，避免导航/列表把整篇 Markdown 拉下来）。 */
export const pageSummary = z.object({
  slug: z.string(),
  title: z.string(),
  updated_at: z.number(),
});
export type PageSummary = z.infer<typeof pageSummary>;

export const pagesResponse = z.object({ items: z.array(pageSummary) });
export type PagesResponse = z.infer<typeof pagesResponse>;

/** 单页正文。 */
export const pageDetail = pageSummary.extend({
  body: z.string(),
});
export type PageDetail = z.infer<typeof pageDetail>;

/** 站务列表项：含草稿与状态字段。 */
export const staffPageItem = z.object({
  id: z.number().int(),
  slug: z.string(),
  title: z.string(),
  body: z.string(),
  published: z.boolean(),
  show_in_nav: z.boolean(),
  nav_order: z.number().int(),
  /** 0 表示人人可见（含游客）。 */
  min_class_rank: z.number().int(),
  created_at: z.number(),
  updated_at: z.number(),
  updated_by_name: z.string().nullable(),
});
export type StaffPageItem = z.infer<typeof staffPageItem>;

export const staffPagesResponse = z.object({
  items: z.array(staffPageItem),
  /** 可选的可见性门槛，来自等级表（rank 升序）。 */
  ranks: z.array(z.object({ rank: z.number().int(), name: z.string(), slug: z.string() })),
});
export type StaffPagesResponse = z.infer<typeof staffPagesResponse>;

export const createPageBody = z.object({
  slug: z.string().min(2).max(64),
  title: z.string().min(1).max(190),
  body: z.string().min(1).max(200_000),
  published: z.boolean().default(false),
  show_in_nav: z.boolean().default(false),
  nav_order: z.number().int().min(0).max(9999).default(100),
  min_class_rank: z.number().int().min(0).max(10_000).default(0),
});
export type CreatePageBody = z.infer<typeof createPageBody>;

export const updatePageBody = createPageBody.partial();
export type UpdatePageBody = z.infer<typeof updatePageBody>;

/* ============================ 字幕 ============================ */

/** 字幕语言白名单；新增语种改这里即可（后端校验同一份列表）。 */
export const SUBTITLE_LANGS = [
  "zh",
  "zh-tw",
  "en",
  "ja",
  "ko",
  "fr",
  "de",
  "es",
  "ru",
  "pt",
  "it",
  "th",
  "vi",
  "id",
] as const;
export type SubtitleLang = (typeof SUBTITLE_LANGS)[number];

export const SUBTITLE_LANG_LABEL: Record<string, string> = {
  zh: "简体中文",
  "zh-tw": "繁體中文",
  en: "English",
  ja: "日本語",
  ko: "한국어",
  fr: "Français",
  de: "Deutsch",
  es: "Español",
  ru: "Русский",
  pt: "Português",
  it: "Italiano",
  th: "ไทย",
  vi: "Tiếng Việt",
  id: "Bahasa Indonesia",
};

/** 字幕扩展名白名单：只收纯文本字幕格式，拒收二进制字幕（解析成本高）。 */
export const SUBTITLE_EXTS = ["srt", "ass", "ssa", "vtt", "sub", "idx", "sup"] as const;

export const subtitleItem = z.object({
  id: z.number().int(),
  torrent_id: z.number().int(),
  lang: z.string(),
  lang_label: z.string(),
  title: z.string(),
  filename: z.string(),
  ext: z.string(),
  size: z.number().int(),
  hits: z.number().int(),
  /** 匿名字幕返回 null，前端显示「匿名」。 */
  uploader_name: z.string().nullable(),
  anonymous: z.boolean(),
  created_at: z.number(),
  /** 是不是我上传的（决定删除要不要填理由）。 */
  is_mine: z.boolean(),
  can_delete: z.boolean(),
});
export type SubtitleItem = z.infer<typeof subtitleItem>;

export const subtitlesResponse = z.object({
  items: z.array(subtitleItem),
  /** 当前用户能否给这颗种子传字幕。 */
  can_upload: z.boolean(),
  /** 当前用户是否有字幕管理权（`subtitle.manage`）。 */
  can_manage: z.boolean(),
  cannot_reason: z.string().nullable(),
  /** 单文件上限（字节），前端据此提示。 */
  max_bytes: z.number().int(),
});
export type SubtitlesResponse = z.infer<typeof subtitlesResponse>;

export const deleteSubtitleBody = z.object({
  /** 作者自删可不填；站务删除必填（≥2 字）。 */
  reason: z.string().max(200).optional(),
});
export type DeleteSubtitleBody = z.infer<typeof deleteSubtitleBody>;

/* ============================ 私信 ============================ */

/** 会话列表项。 */
export const pmThread = z.object({
  id: z.number().int(),
  peer_id: z.number().int(),
  peer_name: z.string(),
  peer_class: classBrief,
  last_message_at: z.number(),
  /** 最后一条消息的摘要（截断，用于列表预览）。 */
  preview: z.string(),
  /** 最后一条是不是我自己发的（列表里显示"我："）。 */
  last_from_me: z.boolean(),
  unread: z.number().int(),
});
export type PmThread = z.infer<typeof pmThread>;

export const pmThreadsResponse = z.object({
  items: z.array(pmThread),
  unread_total: z.number().int(),
});
export type PmThreadsResponse = z.infer<typeof pmThreadsResponse>;

export const pmMessage = z.object({
  id: z.number().int(),
  sender_id: z.number().int(),
  sender_name: z.string(),
  body: z.string(),
  created_at: z.number(),
  from_me: z.boolean(),
});
export type PmMessage = z.infer<typeof pmMessage>;

export const pmConversationResponse = z.object({
  thread: z.object({
    id: z.number().int(),
    peer_id: z.number().int(),
    peer_name: z.string(),
    peer_class: classBrief,
    /** 对方是否接受私信：关掉后本会话只能读、不能再发。 */
    peer_accepts: z.boolean(),
    blocked: z.boolean(),
  }),
  items: z.array(pmMessage),
  /** 更早的消息游标；null 表示到头了。 */
  next_before: z.number().int().nullable(),
});
export type PmConversationResponse = z.infer<typeof pmConversationResponse>;

/** 发私信：按用户 id 或用户名二选一定位收件人。 */
export const sendPmBody = z.object({
  to: z.string().min(1).max(64),
  body: z.string().min(1).max(4000),
});
export type SendPmBody = z.infer<typeof sendPmBody>;

export const replyPmBody = z.object({
  body: z.string().min(1).max(4000),
});
export type ReplyPmBody = z.infer<typeof replyPmBody>;

export const sendPmResponse = z.object({
  ok: z.literal(true),
  thread_id: z.number().int(),
  message_id: z.number().int(),
});
export type SendPmResponse = z.infer<typeof sendPmResponse>;

/* ============================ 评论 ============================ */

/** 单条评论。`replies` 只在一层回复里出现（回复的回复不允许）。 */
export const commentItem = z.object({
  id: z.number().int(),
  torrent_id: z.number().int(),
  torrent_name: z.string(),
  author_id: z.number().int(),
  author_name: z.string(),
  author_class: classBrief,
  body: z.string(),
  /** 回复的目标；null 表示顶层评论。 */
  parent_id: z.number().int().nullable(),
  /** 被回复者的名字，仅用于「回复 @xxx」展示。 */
  reply_to: z.string().nullable(),
  created_at: z.number(),
  edited_at: z.number().nullable(),
  /** 站务删除后仍返回，body 已被替换为占位文案。 */
  deleted: z.boolean(),
  delete_reason: z.string().nullable(),
  /** 我的权限决定的可用操作。 */
  can_edit: z.boolean(),
  can_delete: z.boolean(),
  replies: z.array(
    z.object({
      id: z.number().int(),
      author_id: z.number().int(),
      author_name: z.string(),
      author_class: classBrief,
      body: z.string(),
      reply_to: z.string().nullable(),
      created_at: z.number(),
      edited_at: z.number().nullable(),
      deleted: z.boolean(),
      delete_reason: z.string().nullable(),
      can_edit: z.boolean(),
      can_delete: z.boolean(),
    }),
  ),
});
export type CommentItem = z.infer<typeof commentItem>;

export const commentsResponse = z.object({
  items: z.array(commentItem),
  total: z.number().int(),
  next_cursor: z.number().int().nullable(),
  /** 当前用户能否在本帖评论（等级/封禁/锁定决定）。 */
  can_comment: z.boolean(),
  /** 不能评论时的原因，供前端直接展示。 */
  cannot_reason: z.string().nullable(),
  /** 当前用户是否可站务删除任意评论（`comment.moderate`）。 */
  can_moderate: z.boolean(),
});
export type CommentsResponse = z.infer<typeof commentsResponse>;

export const createCommentBody = z.object({
  body: z.string().min(1).max(4000),
  /** 回复某条评论；必须是顶层评论的 id。 */
  parent_id: z.number().int().positive().nullable().default(null),
});
export type CreateCommentBody = z.infer<typeof createCommentBody>;

export const updateCommentBody = z.object({
  body: z.string().min(1).max(4000),
});
export type UpdateCommentBody = z.infer<typeof updateCommentBody>;

/** 站务删除评论：理由必填，与其它处罚一致。 */
export const deleteCommentBody = z.object({
  reason: z.string().min(2).max(200),
});
export type DeleteCommentBody = z.infer<typeof deleteCommentBody>;

/* ============================ 公式预设 ============================ */

/**
 * 预设公式模板（只读）。
 *
 * 套用后仍要正常保存 → 校验 → 重算，不存在"点一下就生效"的捷径。
 */
export const formulaPreset = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  formula: z.string(),
});
export type FormulaPreset = z.infer<typeof formulaPreset>;

export const formulaPresetsResponse = z.object({ items: z.array(formulaPreset) });
export type FormulaPresetsResponse = z.infer<typeof formulaPresetsResponse>;

/* ============================ H&R 运营 ============================ */

/**
 * H&R 策略。
 *
 * 触发门槛由两个条件**共同**决定（都要满足，等价于取较大值）：
 * - `include_rate`：完成率百分比，按种子自身大小算（100 = 下完整颗种子才产生义务）；
 * - `min_download`：绝对字节下限，小于这个量的种子不追究。
 *
 * 两个都给成 0 时，任何一点下载都会产生义务。
 *
 * `exempt_users` / `exempt_classes` 是豁免名单：命中任一即不产生新义务，
 * 已在处理中的义务不受影响（改配置不追溯历史）。
 */
export const hnrPolicy = z.object({
  id: z.number().int(),
  /** null 表示全局策略；有分区策略时优先用分区的。 */
  section_id: z.number().int().nullable(),
  section_slug: z.string().nullable(),
  section_name: z.string().nullable(),
  enabled: z.boolean(),
  /** 完成率百分比（0–100），按种子自身大小算触发阈值。 */
  include_rate: z.number().int(),
  /** 触发 H&R 的最小下载字节数。 */
  min_download: z.number().int(),
  /** 需要做种的秒数。 */
  seed_seconds: z.number().int(),
  /** 考察期天数；超期未达标即 unreached。 */
  deadline_days: z.number().int(),
  /**
   * 达标模式：
   * - `seed_time`：做种够时长即可（默认，历史行为）
   * - `ratio`：该种子分享率达标即可
   * - `either`：任一满足即可
   * - `both`：两个都要满足
   */
  requirement: z.enum(["seed_time", "ratio", "either", "both"]),
  /** 分享率门槛；按该种子的 snatch 累计上传/下载计算。 */
  min_ratio: z.number(),
  /** 等级线豁免：rank >= 该值的用户不产生义务；0 = 不启用。 */
  exempt_min_class_rank: z.number().int(),
  /** 豁免用户（已解析用户名；用户已删除时为 null）。 */
  exempt_users: z.array(z.object({ id: z.number().int(), username: z.string().nullable() })),
  /** 豁免等级（已解析等级名；等级已不存在时为 null）。 */
  exempt_classes: z.array(z.object({ slug: z.string(), name: z.string().nullable() })),
});
export type HnrPolicy = z.infer<typeof hnrPolicy>;

export const hnrPoliciesResponse = z.object({
  items: z.array(hnrPolicy),
  /** 全站总开关；关闭时不再产生新义务（已有义务照常结算）。 */
  global_enabled: z.boolean(),
  /** 是否允许新建/修改策略。 */
  allow_new_policies: z.boolean(),
});
export type HnrPoliciesResponse = z.infer<typeof hnrPoliciesResponse>;

/** 保存策略：按分区 upsert，`section_slug` 为 null 表示全局。 */
export const updateHnrPolicyBody = z.object({
  section_slug: z.string().min(1).max(32).nullable().default(null),
  enabled: z.boolean(),
  include_rate: z.number().int().min(0).max(100),
  min_download: z.number().int().min(0),
  seed_seconds: z.number().int().min(0),
  deadline_days: z.number().int().min(1).max(3650),
  requirement: z.enum(["seed_time", "ratio", "either", "both"]).default("seed_time"),
  min_ratio: z.number().min(0).max(1000).default(1),
  /** 等级线豁免：rank >= 该值的用户不产生义务；0 = 不启用。 */
  exempt_min_class_rank: z.number().int().min(0).max(10000).default(0),
  /** 豁免用户 id；不存在的 id 会被后端拒绝（不静默丢弃）。 */
  exempt_user_ids: z.array(z.number().int().positive()).max(500).default([]),
  /** 豁免等级 slug；不存在的 slug 会被后端拒绝。 */
  exempt_class_slugs: z.array(z.string().min(1).max(32)).max(50).default([]),
});
export type UpdateHnrPolicyBody = z.infer<typeof updateHnrPolicyBody>;

/** H&R 义务（站务视角，带用户与种子信息）。 */
export const hnrObligationItem = z.object({
  id: z.number().int(),
  user_id: z.number().int(),
  username: z.string(),
  torrent_id: z.number().int(),
  torrent_name: z.string(),
  section_slug: z.string().nullable(),
  section_name: z.string().nullable(),
  required_seconds: z.number().int(),
  seeded_seconds: z.number().int(),
  deadline_at: z.number(),
  status: z.enum(["inspecting", "reached", "unreached", "pardoned", "voided"]),
  resolved_at: z.number().nullable(),
  created_at: z.number(),
  pardon_reason: z.string().nullable(),
  pardoned_by_name: z.string().nullable(),
});
export type HnrObligationItem = z.infer<typeof hnrObligationItem>;

export const hnrObligationsResponse = z.object({
  items: z.array(hnrObligationItem),
  next_cursor: z.number().int().nullable(),
  /** 各状态总数，供页头显示；不受 status 筛选影响。 */
  counts: z.object({
    inspecting: z.number().int(),
    unreached: z.number().int(),
    reached: z.number().int(),
    pardoned: z.number().int(),
    /** 因全站关闭 H&R 而自动作废（不扣分、不计入待处理）。 */
    voided: z.number().int(),
  }),
});
export type HnrObligationsResponse = z.infer<typeof hnrObligationsResponse>;

/** 豁免理由必填：处罚类动作必须可追溯。 */
export const hnrPardonBody = z.object({
  reason: z.string().min(2).max(200),
});
export type HnrPardonBody = z.infer<typeof hnrPardonBody>;

export const hnrPardonBulkBody = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(200),
  reason: z.string().min(2).max(200),
});
export type HnrPardonBulkBody = z.infer<typeof hnrPardonBulkBody>;

export const hnrPardonBulkResponse = z.object({
  pardoned: z.number().int(),
  skipped: z.array(
    z.object({ id: z.number().int(), reason: z.string() }),
  ),
});
export type HnrPardonBulkResponse = z.infer<typeof hnrPardonBulkResponse>;

/**
 * 撤销豁免。
 *
 * 恢复成哪个状态由**当前时间**决定，不由"豁免前是什么"决定：
 * 考察期没过 → `inspecting`，已过 → `unreached`。
 * 因此历史遗留的 `pardoned` 记录也能撤销，不需要额外存旧状态。
 */
export const hnrRevokeBulkBody = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(200),
  reason: z.string().min(2).max(200),
});
export type HnrRevokeBulkBody = z.infer<typeof hnrRevokeBulkBody>;

export const hnrRevokeBulkResponse = z.object({
  revoked: z.number().int(),
  skipped: z.array(
    z.object({ id: z.number().int(), reason: z.string() }),
  ),
});
export type HnrRevokeBulkResponse = z.infer<typeof hnrRevokeBulkResponse>;

/** 我的 H&R（用户视角）。 */
export const myHnrResponse = z.object({
  items: z.array(
    z.object({
      id: z.number().int(),
      torrent_id: z.number().int(),
      torrent_name: z.string(),
      required_seconds: z.number().int(),
      seeded_seconds: z.number().int(),
      deadline_at: z.number(),
      status: z.enum(["inspecting", "reached", "unreached", "pardoned", "voided"]),
      resolved_at: z.number().nullable(),
      created_at: z.number(),
    }),
  ),
  /** 需要处理的条数（inspecting + unreached），用于导航提示。 */
  active_count: z.number().int(),
});
export type MyHnrResponse = z.infer<typeof myHnrResponse>;

/* ============================ 好友 / 屏蔽 ============================ */

/**
 * 我与某个用户的关系状态。前端据此决定显示「加好友 / 待确认 / 已是好友 / 已屏蔽」。
 *
 * - `none`：无关系
 * - `pending_out`：我发出的申请在等对方确认
 * - `pending_in`：对方发来的申请等我确认
 * - `friends`：已是好友
 * - `blocked_by_me`：我屏蔽了对方
 * - `blocked_me`：对方屏蔽了我（对我表现为"不存在"）
 */
export const friendshipStatus = z.enum([
  "none",
  "pending_out",
  "pending_in",
  "friends",
  "blocked_by_me",
  "blocked_me",
]);
export type FriendshipStatus = z.infer<typeof friendshipStatus>;

/** 好友/申请列表里的一行。 */
export const friendEntry = z.object({
  id: z.number().int(),
  name: z.string(),
  class_key: z.string(),
  class: classBrief,
  /** 申请发出/成为好友的时间。 */
  created_at: z.number(),
  /** 成为好友的时间；pending 时为 null。 */
  accepted_at: z.number().nullable(),
});
export type FriendEntry = z.infer<typeof friendEntry>;

export const blockedEntry = z.object({
  id: z.number().int(),
  name: z.string(),
  blocked_at: z.number(),
});
export type BlockedEntry = z.infer<typeof blockedEntry>;

export const friendsResponse = z.object({
  friends: z.array(friendEntry),
  incoming: z.array(friendEntry),
  outgoing: z.array(friendEntry),
  blocked: z.array(blockedEntry),
});
export type FriendsResponse = z.infer<typeof friendsResponse>;

/** 单人关系状态查询结果。 */
export const friendshipState = z.object({
  status: friendshipStatus,
  /** 对方是否把自己的发布/做种设为公开。 */
  other_published_visible: z.boolean().optional(),
});
export type FriendshipState = z.infer<typeof friendshipState>;

/* ============================ 捐赠 / 支付网关 ============================ */

/**
 * 捐赠状态。
 *
 * `pending` 表示意向已创建但未付款；人工记账时由运营改成 `paid`。
 * 网关回调只会写入 `paid` / `failed` / `refunded`，不会写 `cancelled`（那是运营动作）。
 */
export const donationStatus = z.enum(["pending", "paid", "failed", "refunded", "cancelled"]);
export type DonationStatus = z.infer<typeof donationStatus>;

/**
 * 支付策略。
 *
 * 默认关闭。金额一律用「最小单位整数 + 小数位数」表达，
 * 不用浮点，避免 0.1 + 0.2 这类误差在账目上累积。
 */
export const paymentPolicy = z.object({
  enabled: z.boolean(),
  /** 当前渠道：manual 表示纯人工记账；其它值预留给网关。 */
  provider: z.string().min(1).max(32),
  currency: z.string().min(3).max(8),
  /** 该币种最小单位的小数位数：CNY=2、JPY=0、KWD=3。 */
  amount_scale: z.number().int().min(0).max(4),
  min_amount_minor: z.number().int().min(0),
  max_amount_minor: z.number().int().min(0),
  /** 付款成功后是否自动授予捐赠者权益；默认关闭，人工确认更安全。 */
  auto_grant_donor: z.boolean(),
  /** 自动授予的时长（天）；0 表示永久。 */
  donor_grant_days: z.number().int().min(0).max(36500),
  /** 展示给用户的说明（Markdown）。 */
  public_note: z.string().max(4000),
});
export type PaymentPolicy = z.infer<typeof paymentPolicy>;

export const paymentPolicyResponse = z.object({
  policy: paymentPolicy,
  revision: z.number().int(),
});
export type PaymentPolicyResponse = z.infer<typeof paymentPolicyResponse>;

export const updatePaymentPolicyBody = paymentPolicy.partial().extend({
  revision: z.number().int(),
});
export type UpdatePaymentPolicyBody = z.infer<typeof updatePaymentPolicyBody>;

/** 网关接入状态；`configured=false` 时所有支付端点返回 501。 */
export const paymentGatewayStatus = z.object({
  /** 是否真的接入了可用网关（不是"捐赠功能是否开启"）。 */
  configured: z.boolean(),
  provider: z.string(),
  /** 未接入时的说明，便于前端提示"当前为人工记账"。 */
  message: z.string(),
});
export type PaymentGatewayStatus = z.infer<typeof paymentGatewayStatus>;

export const donationItem = z.object({
  id: z.number().int(),
  status: donationStatus,
  provider: z.string(),
  provider_ref: z.string().nullable(),
  method: z.string().nullable(),
  currency: z.string(),
  amount_minor: z.number().int(),
  amount_scale: z.number().int(),
  /** 便于展示的十进制字符串，如 "100.00"。 */
  amount_display: z.string(),
  note: z.string().nullable(),
  created_at: z.number(),
  paid_at: z.number().nullable(),
  donor_granted_at: z.number().nullable(),
  donor_expires_at: z.number().nullable(),
});
export type DonationItem = z.infer<typeof donationItem>;

export const donationListResponse = z.object({
  items: z.array(donationItem),
  policy: paymentPolicy,
  gateway: paymentGatewayStatus,
});
export type DonationListResponse = z.infer<typeof donationListResponse>;

export const createDonationBody = z.object({
  amount_minor: z.number().int().positive(),
  /** 不传则用策略里的币种。 */
  currency: z.string().min(3).max(8).optional(),
  note: z.string().max(500).optional(),
});
export type CreateDonationBody = z.infer<typeof createDonationBody>;

export const createDonationResponse = z.object({
  donation: donationItem,
  /**
   * 网关支付页地址；`null` 表示当前没有可用网关，
   * 需要用户线下转账或联系运营。
   */
  checkout_url: z.string().nullable(),
});
export type CreateDonationResponse = z.infer<typeof createDonationResponse>;

/** 站务列表项：带用户信息，便于对账。 */
export const staffDonationItem = donationItem.extend({
  user_id: z.number().int(),
  username: z.string(),
  reviewed_by_name: z.string().nullable(),
});
export type StaffDonationItem = z.infer<typeof staffDonationItem>;

export const staffDonationListResponse = z.object({
  items: z.array(staffDonationItem),
  total: z.number().int(),
  pending_count: z.number().int(),
  policy: paymentPolicy,
  gateway: paymentGatewayStatus,
});
export type StaffDonationListResponse = z.infer<typeof staffDonationListResponse>;

/** 人工确认收款；可同时修正金额/单号/支付方式。 */
export const markDonationPaidBody = z.object({
  provider_ref: z.string().max(128).optional(),
  method: z.string().max(64).optional(),
  /** 实际到账金额，未传表示与意向一致。 */
  amount_minor: z.number().int().positive().optional(),
  note: z.string().max(500).optional(),
  /** 是否顺便授予捐赠者权益；不传则按策略 auto_grant_donor 决定。 */
  grant_donor: z.boolean().optional(),
});
export type MarkDonationPaidBody = z.infer<typeof markDonationPaidBody>;

export const cancelDonationBody = z.object({
  reason: z.string().max(500).optional(),
});
export type CancelDonationBody = z.infer<typeof cancelDonationBody>;

export const grantDonorBody = z.object({
  /** 覆盖策略的授予时长（天）；0 表示永久。 */
  days: z.number().int().min(0).max(36500).optional(),
});
export type GrantDonorBody = z.infer<typeof grantDonorBody>;

/**
 * 支付网关回调载荷（预留）。
 *
 * 这是一份**与具体网关无关**的中立结构：真正接入时需要写一个适配器
 * 把网关回调翻译成它，再由统一流程入账。
 */
export const paymentWebhookEvent = z.object({
  /** 网关侧唯一单号，用于幂等。 */
  provider_ref: z.string().min(1).max(128),
  status: z.enum(["paid", "failed", "refunded"]),
  amount_minor: z.number().int().positive(),
  currency: z.string().min(3).max(8),
  /** 站内捐赠记录 ID（创建意向时带给网关）。 */
  donation_id: z.number().int().positive().optional(),
});
export type PaymentWebhookEventPayload = z.infer<typeof paymentWebhookEvent>;

export const paymentWebhookResult = z.object({
  ok: z.boolean(),
  /** 幂等命中：该外部单号已处理过，本次未重复入账。 */
  duplicate: z.boolean(),
  donation_id: z.number().int().nullable(),
});
export type PaymentWebhookResult = z.infer<typeof paymentWebhookResult>;

/* ============================ 收藏 ============================ */

/**
 * 收藏。
 *
 * 只允许收藏「已通过且未删除」的种子；种子被删除后收藏记录保留，
 * 但列表里标为不可用 —— 直接删记录会让用户不知道发生了什么。
 */
export const favoriteState = z.object({
  /** 是否已收藏；未登录时恒为 false。 */
  favorited: z.boolean(),
  /** 该种子被收藏总数（公开可见，作为热度参考）。 */
  count: z.number().int(),
});
export type FavoriteState = z.infer<typeof favoriteState>;

export const favoriteToggleBody = z.object({
  favorited: z.boolean(),
});
export type FavoriteToggleBody = z.infer<typeof favoriteToggleBody>;

export const favoriteItem = z.object({
  torrent: torrentSummary,
  /** 收藏时间。 */
  created_at: z.number(),
  /** 种子已被删除或下架；仍显示但不可下载。 */
  unavailable: z.boolean(),
});
export type FavoriteItem = z.infer<typeof favoriteItem>;

export const favoritesResponse = z.object({
  items: z.array(favoriteItem),
  next_cursor: z.number().int().nullable(),
  total: z.number().int(),
});
export type FavoritesResponse = z.infer<typeof favoritesResponse>;


export const uploadResponse = z.object({
  id: z.number().int(),
  status: z.enum(["pending", "approved", "rejected"]),
  message: z.string(),
});
export type UploadResponse = z.infer<typeof uploadResponse>;

export const zeroBonusBody = z.object({ zero_bonus: z.boolean() });
export type ZeroBonusBody = z.infer<typeof zeroBonusBody>;

export const zeroBonusResponse = z.object({ ok: z.boolean(), zero_bonus: z.boolean() });
export type ZeroBonusResponse = z.infer<typeof zeroBonusResponse>;

export const bonusFormulaTorrentTerm = z.object({
  id: z.number().int(),
  size_gb: z.number(),
  age_weeks: z.number(),
  seeders: z.number().int(),
  weight: z.number(),
  term: z.number(),
});
export type BonusFormulaTorrentTerm = z.infer<typeof bonusFormulaTorrentTerm>;

export const bonusFormulaSample = z.object({
  label: z.string(),
  seeders: z.number().int(),
  total_gb: z.number(),
  result: z.number(),
});
export type BonusFormulaSample = z.infer<typeof bonusFormulaSample>;

export const bonusFormulaPreviewBody = z.object({
  formula: z.string().min(1).max(2000),
});
export type BonusFormulaPreviewBody = z.infer<typeof bonusFormulaPreviewBody>;

export const bonusFormulaPreviewResponse = z.object({
  result: z.number(),
  variables: z.record(z.string(), z.number()),
  samples: z.array(bonusFormulaSample),
  torrents: z.array(bonusFormulaTorrentTerm),
  warnings: z.array(z.string()),
});
export type BonusFormulaPreviewResponse = z.infer<typeof bonusFormulaPreviewResponse>;

export const bonusFormulaSimulateBody = z.object({
  formula: z.string().min(1).max(2000),
  user_id: z.number().int().positive(),
});
export type BonusFormulaSimulateBody = z.infer<typeof bonusFormulaSimulateBody>;

export const bonusFormulaSimulateResponse = z.object({
  user_id: z.number().int(),
  username: z.string(),
  result: z.number(),
  variables: z.record(z.string(), z.number()),
  torrents: z.array(bonusFormulaTorrentTerm),
  warnings: z.array(z.string()),
});
export type BonusFormulaSimulateResponse = z.infer<typeof bonusFormulaSimulateResponse>;

export const reviewReason = z.object({
  key: z.string(),
  label: z.string(),
  detail: z.string(),
});
export type ReviewReason = z.infer<typeof reviewReason>;

export const reviewReasonsResponse = z.object({ reasons: z.array(reviewReason) });
export type ReviewReasonsResponse = z.infer<typeof reviewReasonsResponse>;

export const reviewQueueResponse = z.object({ items: z.array(torrentDetail) });
export type ReviewQueueResponse = z.infer<typeof reviewQueueResponse>;

export const reviewActionResponse = z.object({ ok: z.boolean(), status: z.string() });
export type ReviewActionResponse = z.infer<typeof reviewActionResponse>;

export const notificationItem = z.object({
  id: z.number().int(),
  kind: z.string(),
  title: z.string(),
  body: z.string(),
  link_url: z.string().nullable(),
  read_at: z.number().nullable(),
  created_at: z.number(),
});
export type NotificationItem = z.infer<typeof notificationItem>;

export const notificationsResponse = z.object({
  items: z.array(notificationItem),
  unread: z.number().int(),
});
export type NotificationsResponse = z.infer<typeof notificationsResponse>;

/* ============================ 经济 / RSS ============================ */

export const ledgerEntry = z.object({
  id: z.number().int(),
  kind: z.string(),
  delta: z.number(),
  balance_after: z.number(),
  note: z.string().nullable(),
  created_at: z.number(),
});
export type LedgerEntry = z.infer<typeof ledgerEntry>;

export const exchangeDirection = z.enum(["buy", "sell"]);
export type ExchangeDirection = z.infer<typeof exchangeDirection>;

export const exchangeType = z.enum([
  "upload_add",
  "download_add",
  "download_reduce",
  "invite_add",
  "title_set",
  "gift_bonus",
  "username_change",
  "hnr_clear",
  "rainbow_id",
  "invite_sell",
  "upload_sell",
]);
export type ExchangeType = z.infer<typeof exchangeType>;

export const exchangeRequirement = z.enum(["title", "recipient", "message", "username"]);
export type ExchangeRequirement = z.infer<typeof exchangeRequirement>;

export const exchangeItem = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  direction: exchangeDirection,
  type: exchangeType,
  amount: z.number().nullable(),
  params: z.record(z.string(), z.unknown()),
  requires: z.array(exchangeRequirement),
  price: z.number(),
  inventory: z.number().nullable(),
  limit_per_user: z.number().nullable(),
  remaining: z.number().int().nullable(),
  user_remaining: z.number().int().nullable(),
  affordable: z.boolean(),
  enabled: z.boolean(),
  display_order: z.number().int(),
  min_class_rank: z.number().int().nullable(),
});
export type ExchangeItem = z.infer<typeof exchangeItem>;

export const bonusResponse = z.object({
  balance: z.number(),
  yield_per_hour: z.number(),
  frozen_until: z.number().nullable(),
  ledger: z.array(ledgerEntry),
  items: z.array(exchangeItem),
});
export type BonusResponse = z.infer<typeof bonusResponse>;

export const exchangeBody = z.object({
  params: z.record(z.string(), z.unknown()).optional(),
  idempotency_key: z.string().max(64).optional(),
});
export type ExchangeBody = z.infer<typeof exchangeBody>;

export const exchangeResponse = z.object({
  ok: z.boolean(),
  balance: z.number(),
  item_key: z.string(),
  redemption_id: z.number().int(),
  status: z.enum(["completed"]),
  message: z.string(),
});
export type ExchangeResponse = z.infer<typeof exchangeResponse>;

export const redemptionItem = z.object({
  id: z.number().int(),
  item_id: z.number().int(),
  item_key: z.string().nullable(),
  type: z.string(),
  status: z.enum(["completed", "failed"]),
  price: z.number(),
  params: z.record(z.string(), z.unknown()),
  actor: z.string().nullable(),
  created_at: z.number(),
});
export type RedemptionItem = z.infer<typeof redemptionItem>;

export const redemptionsResponse = z.object({ items: z.array(redemptionItem) });
export type RedemptionsResponse = z.infer<typeof redemptionsResponse>;

export const hnrCreditsResponse = z.object({
  credits: z.number().int(),
  next_expires_at: z.number().nullable(),
});
export type HnrCreditsResponse = z.infer<typeof hnrCreditsResponse>;

export const clearHnrResponse = z.object({
  ok: z.literal(true),
  credits: z.number().int(),
  message: z.string(),
});
export type ClearHnrResponse = z.infer<typeof clearHnrResponse>;

export const staffExchangeItem = z.object({
  id: z.number().int(),
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  direction: exchangeDirection,
  type: z.string(),
  amount: z.number().nullable(),
  params: z.record(z.string(), z.unknown()),
  price: z.number(),
  inventory: z.number().nullable(),
  limit_per_user: z.number().nullable(),
  enabled: z.boolean(),
  display_order: z.number().int(),
  min_class_rank: z.number().int().nullable(),
  used: z.number().int(),
  remaining: z.number().int().nullable(),
});
export type StaffExchangeItem = z.infer<typeof staffExchangeItem>;

export const staffExchangeItemsResponse = z.object({ items: z.array(staffExchangeItem) });
export type StaffExchangeItemsResponse = z.infer<typeof staffExchangeItemsResponse>;

const staffExchangeBaseBody = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(500).nullable().optional(),
  direction: exchangeDirection,
  type: exchangeType,
  amount: z.number().int().positive().nullable().optional(),
  price: z.number().min(0),
  params: z.record(z.string(), z.unknown()).optional(),
  inventory: z.number().int().positive().nullable().optional(),
  limit_per_user: z.number().int().positive().nullable().optional(),
  enabled: z.boolean().optional(),
  display_order: z.number().int().optional(),
  min_class_rank: z.number().int().min(0).nullable().optional(),
});

export const staffExchangeItemCreateBody = staffExchangeBaseBody.extend({
  key: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z0-9_]+$/, "key 只能包含字母、数字和下划线"),
});
export type StaffExchangeItemCreateBody = z.infer<typeof staffExchangeItemCreateBody>;

export const staffExchangeItemUpdateBody = staffExchangeBaseBody;
export type StaffExchangeItemUpdateBody = z.infer<typeof staffExchangeItemUpdateBody>;

export const ledgerResponse = z.object({ items: z.array(ledgerEntry) });
export type LedgerResponse = z.infer<typeof ledgerResponse>;

export const rssResponse = z.object({ url: z.string() });
export type RssResponse = z.infer<typeof rssResponse>;

/* ============================ 社区 ============================ */

export const inviteItem = z.object({
  code: z.string(),
  status: z.string(),
  created_at: z.number(),
  expires_at: z.number(),
  used_at: z.number().nullable(),
  invited_user: z.string().nullable(),
  email: z.string().nullable(),
  username: z.string().nullable(),
});
export type InviteItem = z.infer<typeof inviteItem>;

export const inviteCreateBody = z.object({
  email: z.string().email().max(190).optional(),
  username: z.string().min(3).max(32).optional(),
});
export type InviteCreateBody = z.infer<typeof inviteCreateBody>;

export const invitesResponse = z.object({
  items: z.array(inviteItem),
  quota_used: z.number().int(),
  quota_total: z.number().int(),
});
export type InvitesResponse = z.infer<typeof invitesResponse>;

export const invitePreview = z.object({
  valid: z.boolean(),
  reason: z.string().nullable(),
  inviter: z.string().nullable(),
  expires_at: z.number().nullable(),
  email: z.string().nullable(),
  username: z.string().nullable(),
});
export type InvitePreview = z.infer<typeof invitePreview>;

export const signupResponse = z.object({
  user: userSummary,
  csrf_token: z.string().optional(),
  /** 注册后的验证状态：active 可立即登录；pending_* 需要等待验证/审核。 */
  verification: registrationVerification,
  message: z.string(),
});
export type SignupResponse = z.infer<typeof signupResponse>;

export const signupRequest = z.object({
  username: z.string().min(2).max(64),
  email: z.string().email().max(190),
  password: z.string().min(8).max(200),
  password_confirm: z.string().min(8).max(200),
  rules_accepted: z.literal(true),
  invite_code: z.string().max(32).optional(),
});
export type SignupRequest = z.infer<typeof signupRequest>;

export const requestItem = z.object({
  id: z.number().int(),
  user: z.object({ name: z.string(), hue: z.number().int() }),
  title: z.string(),
  description: z.string().nullable(),
  category: z.object({ slug: z.string(), name: z.string() }).nullable(),
  bounty: z.number(),
  status: z.string(),
  created_at: z.number(),
  resolved_at: z.number().nullable(),
  fulfilled_by: z.string().nullable(),
  /** 投票截止时间；null 表示不设投票期或已通过。 */
  deadline_at: z.number().nullable(),
  /** 驳回理由（超时未达票或站务驳回）。 */
  reject_reason: z.string().nullable(),
  votes: z.object({ up: z.number().int(), down: z.number().int() }),
  /** 我的票：1 支持 / -1 反对 / 0 未投。 */
  my_vote: z.number().int(),
  /** 我能否投票（登录 + 有权限 + 未截止 + 不是自己的求种）。 */
  can_vote: z.boolean(),
});
export type RequestItem = z.infer<typeof requestItem>;

export const requestsResponse = z.object({
  items: z.array(requestItem),
  /** 当前投票策略，供前端写明规则。 */
  policy: z.object({ vote_days: z.number().int(), min_votes: z.number().int() }),
});
export type RequestsResponse = z.infer<typeof requestsResponse>;

/** 投票：1 支持，-1 反对，0 撤销。 */
export const voteRequestBody = z.object({
  vote: z.union([z.literal(1), z.literal(-1), z.literal(0)]),
});
export type VoteRequestBody = z.infer<typeof voteRequestBody>;

export const voteRequestResponse = z.object({
  ok: z.literal(true),
  votes: z.object({ up: z.number().int(), down: z.number().int() }),
  my_vote: z.number().int(),
});
export type VoteRequestResponse = z.infer<typeof voteRequestResponse>;

export const createRequestBody = z.object({
  title: z.string().min(4).max(190),
  description: z.string().max(2000).optional(),
  category_id: z.number().int().positive().optional(),
  bounty: z.number().int().min(0),
});
export type CreateRequestBody = z.infer<typeof createRequestBody>;

export const fulfillRequestBody = z.object({ username: z.string().min(1).max(64) });
export type FulfillRequestBody = z.infer<typeof fulfillRequestBody>;

export const requestActionResponse = z.object({
  ok: z.boolean(),
  status: z.string(),
  message: z.string(),
});
export type RequestActionResponse = z.infer<typeof requestActionResponse>;

export const topUser = z.object({
  rank: z.number().int(),
  username: z.string(),
  uploaded: z.number(),
  downloaded: z.number(),
  ratio: z.number().nullable(),
  bonus: z.number(),
  seedtime: z.number(),
});
export type TopUser = z.infer<typeof topUser>;

export const topTorrent = z.object({
  rank: z.number().int(),
  id: z.number().int(),
  name: z.string(),
  category: z.string(),
  seeders: z.number().int(),
  completed: z.number().int(),
  size: z.number(),
});
export type TopTorrent = z.infer<typeof topTorrent>;

export const topResponse = z.object({
  users: z.object({
    uploaded: z.array(topUser),
    bonus: z.array(topUser),
    seedtime: z.array(topUser),
  }),
  torrents: z.object({
    seeders: z.array(topTorrent),
    completed: z.array(topTorrent),
  }),
});
export type TopResponse = z.infer<typeof topResponse>;

export const userProfile = z.object({
  name: z.string(),
  role: role,
  class_key: z.string(),
  class: classBrief,
  joined_at: z.number(),
  uploaded: z.number(),
  downloaded: z.number(),
  raw_uploaded: z.number(),
  raw_downloaded: z.number(),
  ratio: z.number().nullable(),
  seedtime: z.number(),
  bonus: z.number(),
  published_count: z.number().int(),
  seeding_count: z.number().int().nullable(),
  published_visible: z.boolean(),
  custom_title: z.string().nullable(),
  /** 彩虹 ID：购买后用户名用渐变色显示（纯装饰）。 */
  rainbow_id: z.boolean(),
  /** 自报带宽档位（未申报为 null）；仅展示，不代表实际限速。 */
  upload_speed: z.string().nullable(),
  download_speed: z.string().nullable(),
  published: z.array(torrentSummary),
});
export type UserProfile = z.infer<typeof userProfile>;

export const btClientItem = z.object({
  client_code: z.string().nullable(),
  ipv4: z.string().nullable(),
  ipv6: z.string().nullable(),
  reverse_dns: z.string().nullable(),
  features: z.enum(["4", "6", "4&6"]),
  seeding: z.number().int(),
  leeching: z.number().int(),
  started_at: z.number(),
  last_seen_at: z.number(),
});
export type BtClientItem = z.infer<typeof btClientItem>;

export const btClientsResponse = z.object({
  items: z.array(btClientItem),
  hidden: z.boolean(),
});
export type BtClientsResponse = z.infer<typeof btClientsResponse>;

/* ============================ 设置 / 2FA ============================ */

export const meSettingsResponse = z.object({
  username: z.string(),
  email: z.string(),
  pending_email: z.string().nullable().default(null),
  passkey: z.string(),
  role,
  class_key: z.string(),
  class: classBrief,
  twofa_enabled: z.boolean(),
});
export type MeSettingsResponse = z.infer<typeof meSettingsResponse>;

export const updateMeSettingsBody = z.object({
  email: z.string().email().max(190).optional(),
  password: z.string().min(8).max(200).optional(),
  current_password: z.string().max(200).optional(),
});
export type UpdateMeSettingsBody = z.infer<typeof updateMeSettingsBody>;

export const twofaSetupResponse = z.object({
  secret: z.string(),
  otpauth_url: z.string(),
});
export type TwofaSetupResponse = z.infer<typeof twofaSetupResponse>;

export const twofaCodeBody = z.object({ code: z.string().min(6).max(6) });
export const twofaPasswordBody = z.object({ password: z.string().min(1) });
export const twofaEnableResponse = z.object({ recovery_codes: z.array(z.string()) });
export type TwofaEnableResponse = z.infer<typeof twofaEnableResponse>;

export const preferencesResponse = z.object({
  email_review: z.boolean(),
  email_hnr: z.boolean(),
  email_invite: z.boolean(),
  email_social: z.boolean(),
  email_weekly: z.boolean(),
  public_seeding: z.boolean(),
  public_published: z.boolean(),
  searchable: z.boolean(),
  /** 是否接受私信；关掉后别人发不进来，但已有会话仍可读。 */
  accept_pm: z.boolean(),
});
export type PreferencesResponse = z.infer<typeof preferencesResponse>;

export const updatePreferencesBody = preferencesResponse.partial();
export type UpdatePreferencesBody = z.infer<typeof updatePreferencesBody>;

/* ============================ Staff ============================ */

export const staffSummaryResponse = z.object({
  pending_review: z.number().int(),
  open_reports: z.number().int(),
  anomalies: z.number().int(),
  users: z.number().int(),
  torrents: z.number().int(),
  schema_version: z.number().int(),
});
export type StaffSummaryResponse = z.infer<typeof staffSummaryResponse>;

export const staffUserItem = z.object({
  id: z.number().int(),
  username: z.string(),
  email: z.string(),
  role,
  class_key: z.string(),
  class: classBrief,
  warnings: z.number().int(),
  invite_balance: z.number().int(),
  custom_title: z.string().nullable(),
  status: userStatus,
  uploaded: z.number(),
  downloaded: z.number(),
  raw_uploaded: z.number(),
  raw_downloaded: z.number(),
  ratio: z.number().nullable(),
  bonus: z.number(),
  created_at: z.number(),
  last_seen_at: z.number().nullable(),
});
export type StaffUserItem = z.infer<typeof staffUserItem>;

export const staffUsersResponse = z.object({ items: z.array(staffUserItem) });
export type StaffUsersResponse = z.infer<typeof staffUsersResponse>;

export const staffActionBody = z.object({ reason: z.string().max(500).optional() });
export const staffActionResponse = z.object({
  ok: z.boolean(),
  status: z.string(),
  message: z.string(),
});
export type StaffActionResponse = z.infer<typeof staffActionResponse>;

export const reportItem = z.object({
  id: z.number().int(),
  reporter: z.string().nullable(),
  target_type: z.string(),
  target_id: z.string(),
  target_label: z.string(),
  reason: z.string(),
  detail: z.string().nullable(),
  status: z.string(),
  created_at: z.number(),
  resolved_at: z.number().nullable(),
});
export type ReportItem = z.infer<typeof reportItem>;

export const reportsResponse = z.object({ items: z.array(reportItem) });
export type ReportsResponse = z.infer<typeof reportsResponse>;

export const resolveReportBody = z.object({
  action: z.enum(["resolve", "dismiss"]),
  reason: z.string().max(500).optional(),
});

export const anomalyItem = z.object({
  id: z.number().int(),
  user: z.object({ name: z.string(), hue: z.number().int() }),
  kind: z.string(),
  severity: z.string(),
  status: z.string(),
  detail: z.string().nullable(),
  created_at: z.number(),
  resolved_at: z.number().nullable(),
});
export type AnomalyItem = z.infer<typeof anomalyItem>;

export const anomaliesResponse = z.object({ items: z.array(anomalyItem) });
export type AnomaliesResponse = z.infer<typeof anomaliesResponse>;

export const resolveAnomalyBody = z.object({
  action: z.enum(["resolve", "dismiss", "freeze", "ban"]),
  days: z.number().int().min(1).max(365).optional(),
  reason: z.string().max(500).optional(),
});

export const auditItem = z.object({
  id: z.number().int(),
  actor: z.string().nullable(),
  action: z.string(),
  target_type: z.string().nullable(),
  target_id: z.string().nullable(),
  detail: z.string().nullable(),
  ip: z.string().nullable(),
  created_at: z.number(),
});
export type AuditItem = z.infer<typeof auditItem>;

export const auditResponse = z.object({ items: z.array(auditItem) });
export type AuditResponse = z.infer<typeof auditResponse>;

export const createReportBody = z.object({
  target_type: z.enum(["torrent", "user"]),
  target_id: z.string().min(1).max(64),
  reason: z.string().min(2).max(64),
  detail: z.string().max(1000).optional(),
});

/* ============================ 申诉 ============================ */

export const appealMessage = z.object({
  author: z.string().nullable(),
  body: z.string(),
  created_at: z.number(),
});

export const appealItem = z.object({
  id: z.number().int(),
  user: z.object({ name: z.string() }),
  kind: z.string(),
  target_id: z.string().nullable(),
  reason: z.string(),
  status: z.string(),
  created_at: z.number(),
  resolved_at: z.number().nullable(),
  resolution_note: z.string().nullable(),
  messages: z.array(appealMessage),
});
export type AppealItem = z.infer<typeof appealItem>;

export const appealsResponse = z.object({ items: z.array(appealItem) });
export type AppealsResponse = z.infer<typeof appealsResponse>;

export const createAppealBody = z.object({
  kind: z.enum(["bonus_freeze", "other"]),
  reason: z.string().min(10).max(2000),
});
export type CreateAppealBody = z.infer<typeof createAppealBody>;

export const publicAppealBody = z.object({
  username: z.string().min(1).max(64),
  email: z.string().email().max(190),
  password: z.string().min(1).max(200),
  reason: z.string().min(10).max(2000),
});
export type PublicAppealBody = z.infer<typeof publicAppealBody>;

export const appealMessageBody = z.object({ body: z.string().min(1).max(2000) });

export const appealResolveBody = z.object({
  action: z.enum(["accept", "reject"]),
  note: z.string().max(1000).optional(),
});

/* ============================ Staff 设置 / 分区 ============================ */

export const staffSettings = z.object({
  site: z.object({
    name: z.string().min(1).max(64),
    tagline: z.string().max(160),
    locale: z.string().min(2).max(16),
    allow_guest_access: z.boolean(),
    rules_markdown: z.string().max(20000),
  }),
  registration: z.object({
    open: z.boolean(),
    invite_registration_enabled: z.boolean(),
    closed_message: z.string().max(500),
    closed_registration_mode: z.enum(["auto", "form", "message"]),
    invite_require_email: z.boolean(),
    invite_require_username: z.boolean(),
    invite_ttl_hours: z.number().int().min(1).max(8760),
    verification: registrationVerification,
    verification_token_ttl_hours: z.number().int().min(1).max(720),
    verification_cooldown_minutes: z.number().int().min(1).max(1440).default(15),
    max_users: z.number().int().min(0).max(100000000).default(0),
    max_accounts_per_ip: z.number().int().min(0).max(100000).default(0),
    pending_ttl_hours: z.number().int().min(0).max(8760).default(0),
    email_allow_domains: z.array(z.string().min(1).max(253).regex(/^(?:\*\.)?(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/)).max(1000).default([]),
    email_deny_domains: z.array(z.string().min(1).max(253).regex(/^(?:\*\.)?(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/)).max(1000).default([]),
  }),
  password_reset: z.object({
    enabled: z.boolean(),
    token_ttl_minutes: z.number().int().min(5).max(1440),
    request_cooldown_minutes: z.number().int().min(0).max(1440),
    max_requests_per_ip_per_hour: z.number().int().min(0).max(1000),
  }),
  tracker: z.object({
    announce_interval: z.number().int().min(60),
    min_interval: z.number().int().min(30),
    peer_ttl: z.number().int().min(60),
    max_peers: z.number().int().min(1),
    allow_ipv6: z.boolean(),
  }),
  claims: z.object({
    enabled: z.boolean(),
    ttl_days: z.number().int(),
    max_per_user: z.number().int(),
    max_per_torrent: z.number().int(),
    standard_seed_hours: z.number().int(),
    standard_uploaded_times: z.number(),
    give_up_deduct: z.number().int(),
    unreached_deduct: z.number().int(),
  }),
  hnr: z.object({
    /** 全站总开关：关闭后不再产生新义务，已有义务照常结算。 */
    enabled: z.boolean(),
    /** 是否允许新建/修改策略。 */
    allow_new_policies: z.boolean(),
  }),
  uploads: z.object({
    /** 关闭后只挡新上传，已有图片仍可访问。 */
    images_enabled: z.boolean(),
    max_image_bytes: z.number().int(),
    /** 每人 24 小时内最多张数；0 = 不限制。 */
    daily_image_count: z.number().int(),
    /** 每人累计容量上限；0 = 不限制。 */
    total_bytes_per_user: z.number().int(),
  }),
});
export type StaffSettings = z.infer<typeof staffSettings>;

export const staffReviewSettings = z.object({
  auto_approve_trusted: z.boolean(),
  trusted_min_approved: z.number().int().min(0),
  pending_alert_hours: z.number().int().min(0),
});
export type StaffReviewSettings = z.infer<typeof staffReviewSettings>;

export const staffReviewSettingsResponse = z.object({ settings: staffReviewSettings });
export type StaffReviewSettingsResponse = z.infer<typeof staffReviewSettingsResponse>;

/* ============================ 站务 · 种子管理 ============================ */

/** 种子状态（站务可见的全部取值）。 */
export const torrentStatus = z.enum(["pending", "approved", "rejected"]);
export type TorrentStatus = z.infer<typeof torrentStatus>;

export const staffTorrentItem = z.object({
  id: z.number().int(),
  name: z.string(),
  info_hash: z.string(),
  section: torrentSectionRef,
  category: torrentCategoryRef,
  uploader: torrentUploader.nullable(),
  size: z.number(),
  files_count: z.number().int(),
  status: torrentStatus,
  promo,
  zero_bonus: z.boolean(),
  seeders: z.number().int(),
  leechers: z.number().int(),
  completed: z.number().int(),
  created_at: z.number(),
  /** 促销到期时间；null 表示不过期。 */
  promo_ends_at: z.number().int().nullable(),
  pin_level: z.number().int(),
  pin_note: z.string().nullable(),
  anonymous: z.boolean(),
  hot: z.boolean(),
  dead: z.boolean(),
  /** 已软删除时的时间与原因；null 表示未删除。 */
  deleted_at: z.number().int().nullable(),
  delete_reason: z.string().nullable(),
});
export type StaffTorrentItem = z.infer<typeof staffTorrentItem>;

/** 生效促销，与列表展示保持一致，便于站务核对「页面写免费、结算是否也免」。 */
export const staffTorrentEffective = effectivePromo;

export const staffTorrentListResponse = z.object({
  items: z.array(staffTorrentItem),
  next_cursor: z.number().int().nullable(),
  total: z.number().int(),
});
export type StaffTorrentListResponse = z.infer<typeof staffTorrentListResponse>;

export const staffTorrentDetail = staffTorrentItem.extend({
  description: z.string().nullable(),
  tags: z.array(z.string()),
  meta: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  /** 当前分区可用的字段定义，供编辑页渲染。 */
  section_fields: z.array(sectionField),
});
export type StaffTorrentDetail = z.infer<typeof staffTorrentDetail>;

/**
 * 修改种子。
 *
 * 分两类字段：
 * - 内容类（name/description/tags/meta/promo/zero_bonus）：需 `staff.review`；
 * - 结构类（section/category）：需 `staff.settings`，因为会影响分区列表与筛选。
 */
export const updateStaffTorrentBody = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(20000).nullable().optional(),
  promo: promo.optional(),
  /** 促销到期时间；到时按策略的 `expire_promo` 自动转换。null 表示不过期。 */
  promo_ends_at: z.number().int().nullable().optional(),
  zero_bonus: z.boolean().optional(),
  tags: z.array(z.string().min(1).max(64)).max(8).optional(),
  /** 只保留该分区定义里的字段；值按字段类型校验。 */
  meta: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  section: z.string().min(1).max(32).optional(),
  category: z.string().min(1).max(32).optional(),
  /** 0 取消置顶、1 一级、2 二级。 */
  pin_level: z.number().int().min(0).max(2).optional(),
  /** 置顶说明；null 或空串表示清除。 */
  pin_note: z.string().max(120).nullable().optional(),
  anonymous: z.boolean().optional(),
});
export type UpdateStaffTorrentBody = z.infer<typeof updateStaffTorrentBody>;

export const deleteStaffTorrentBody = z.object({
  /** 删除原因，至少 2 个字，会通知发布者。 */
  reason: z.string().min(2).max(500),
});
export type DeleteStaffTorrentBody = z.infer<typeof deleteStaffTorrentBody>;

export const restoreStaffTorrentBody = z.object({
  reason: z.string().max(500).optional(),
});
export type RestoreStaffTorrentBody = z.infer<typeof restoreStaffTorrentBody>;

export const updateStaffTorrentResponse = z.object({
  ok: z.boolean(),
  /** 实际变更的字段名，空数组表示无变更。 */
  changed: z.array(z.string()),
  /** 促销改动会立即影响后续 announce 的流量计算，前端据此提示。 */
  affects_traffic: z.boolean(),
});
export type UpdateStaffTorrentResponse = z.infer<typeof updateStaffTorrentResponse>;

export const updateStaffReviewSettingsBody = staffReviewSettings.partial();
export type UpdateStaffReviewSettingsBody = z.infer<typeof updateStaffReviewSettingsBody>;

export const staffSettingsResponse = z.object({ settings: staffSettings });
export type StaffSettingsResponse = z.infer<typeof staffSettingsResponse>;

export const updateStaffSettingsBody = z.object({
  site: staffSettings.shape.site.partial().optional(),
  registration: staffSettings.shape.registration.extend({
    verification_cooldown_minutes: staffSettings.shape.registration.shape.verification_cooldown_minutes.unwrap(),
    max_users: staffSettings.shape.registration.shape.max_users.unwrap(),
    max_accounts_per_ip: staffSettings.shape.registration.shape.max_accounts_per_ip.unwrap(),
    pending_ttl_hours: staffSettings.shape.registration.shape.pending_ttl_hours.unwrap(),
    email_allow_domains: staffSettings.shape.registration.shape.email_allow_domains.unwrap(),
    email_deny_domains: staffSettings.shape.registration.shape.email_deny_domains.unwrap(),
  }).partial().optional(),
  password_reset: staffSettings.shape.password_reset.partial().optional(),
  tracker: staffSettings.shape.tracker.partial().optional(),
  hnr: staffSettings.shape.hnr.partial().optional(),
  uploads: staffSettings.shape.uploads.partial().optional(),
  claims: staffSettings.shape.claims.partial().optional(),
});
export type UpdateStaffSettingsBody = z.infer<typeof updateStaffSettingsBody>;

export const staffOperationsSettings = z.object({
  economy: z.object({
    bonus_enabled: z.boolean(),
    exchange_enabled: z.boolean(),
    request_min_bounty: z.number().int().min(0),
    request_max_bounty: z.number().int().min(0),
    /** 求种投票期（天）；0 = 不设投票期。 */
    request_vote_days: z.number().int().min(0).max(365),
    /** 投票期结束所需最低支持票。 */
    request_min_votes: z.number().int().min(0).max(1000),
  }),
  shop: z.object({
    rename_cooldown_days: z.number().int().min(0).max(3650),
    username_reserve_days: z.number().int().min(0).max(3650),
    rename_refund_ratio: z.number().min(0).max(1),
    gift_max_per_transaction: z.number().int().min(-1),
    gift_message_max_length: z.number().int().min(0).max(2000),
    hnr_credit_expire_days: z.number().int().min(-1).max(3650),
  }),
  bonus: z.object({
    cron: z.string().min(5).max(64),
    formula: z.string().min(1).max(2000),
    next_run_at: z.number().nullable().optional(),
    default_formula: z.string().optional(),
  }),
  seed_points: z.object({
    formula: z.string().min(1).max(2000),
    default_formula: z.string().optional(),
  }),
});
export type StaffOperationsSettings = z.infer<typeof staffOperationsSettings>;

export const staffOperationsResponse = z.object({ settings: staffOperationsSettings });
export type StaffOperationsResponse = z.infer<typeof staffOperationsResponse>;

export const updateStaffOperationsBody = z.object({
  economy: staffOperationsSettings.shape.economy.partial().optional(),
  shop: staffOperationsSettings.shape.shop.partial().optional(),
  bonus: staffOperationsSettings.shape.bonus
    .omit({ next_run_at: true, default_formula: true })
    .partial()
    .optional(),
  seed_points: staffOperationsSettings.shape.seed_points
    .omit({ default_formula: true })
    .partial()
    .optional(),
});
export type UpdateStaffOperationsBody = z.infer<typeof updateStaffOperationsBody>;

export const staffCategoryItem = z.object({
  id: z.number().int(),
  slug: z.string(),
  name: z.string(),
  display_order: z.number().int(),
});

export const staffSectionItem = z.object({
  id: z.number().int(),
  slug: z.string(),
  name: z.string(),
  display_order: z.number().int(),
  review_mode: z.string(),
  charter: z.string(),
  /** 分区字段定义；C 阶段起的筛选能力由它驱动。 */
  fields: z.array(sectionField),
  categories: z.array(staffCategoryItem),
});
export type StaffSectionItem = z.infer<typeof staffSectionItem>;

export const staffSectionsResponse = z.object({ items: z.array(staffSectionItem) });
export type StaffSectionsResponse = z.infer<typeof staffSectionsResponse>;

/**
 * 分区字段定义的可编辑部分。
 *
 * `key` 是筛选参数名（`field.<key>`），一旦有种子用过就不应该改；
 * 这里允许改，但改 key 等同于新建字段，旧值会变成孤儿数据。
 */
export const sectionFieldInput = sectionField.omit({ display_order: true }).extend({
  display_order: z.number().int().min(0).max(999).optional(),
});
export type SectionFieldInput = z.infer<typeof sectionFieldInput>;

export const updateSectionBody = z.object({
  name: z.string().min(1).max(64).optional(),
  display_order: z.number().int().min(0).optional(),
  review_mode: z.string().min(1).max(16).optional(),
  charter: z.string().max(2000).optional(),
  /** 整体替换字段定义；不传表示不改。 */
  fields: z.array(sectionFieldInput).max(40).optional(),
});
export type UpdateSectionBody = z.infer<typeof updateSectionBody>;

export const updateSectionResponse = z.object({
  ok: z.boolean(),
  /** 已有种子用过、但新定义里已删除的字段 key；数据保留，仅不再可筛选。 */
  orphaned_fields: z.array(z.string()),
});
export type UpdateSectionResponse = z.infer<typeof updateSectionResponse>;

export const updateCategoryBody = z.object({
  name: z.string().min(1).max(64).optional(),
  display_order: z.number().int().min(0).optional(),
});

export const createSectionBody = z.object({
  slug: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "只能使用小写字母、数字与连字符"),
  name: z.string().min(1).max(64),
  review_mode: z.string().min(1).max(16).default("pre"),
  display_order: z.number().int().min(0).optional(),
  charter: z.string().max(2000).optional(),
});
export type CreateSectionBody = z.infer<typeof createSectionBody>;

export const createCategoryBody = z.object({
  section_slug: z.string().min(1).max(32),
  slug: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "只能使用小写字母、数字与连字符"),
  name: z.string().min(1).max(64),
  display_order: z.number().int().min(0).optional(),
});
export type CreateCategoryBody = z.infer<typeof createCategoryBody>;

/* ============================ 首次安装向导 ============================ */

export const setupStatus = z.object({
  requires_setup: z.boolean(),
  user_count: z.number().int(),
  schema_version: z.number().int(),
});
export type SetupStatus = z.infer<typeof setupStatus>;

export const setupRequest = z.object({
  site_name: z.string().min(1).max(64),
  site_tagline: z.string().max(160).optional(),
  locale: z.string().min(2).max(16).default("zh-CN"),
  admin_username: z.string().min(2).max(64),
  admin_email: z.string().email().max(190),
  admin_password: z.string().min(8).max(200),
  base_sections: z.boolean().default(true),
  registration_open: z.boolean().default(true),
});
export type SetupRequest = z.infer<typeof setupRequest>;

export const setupResponse = z.object({
  ok: z.literal(true),
  user: userSummary,
  csrf_token: z.string(),
});
export type SetupResponse = z.infer<typeof setupResponse>;

/* ============================ Staff 用户管理 ============================ */

export const staffCreateUserBody = z.object({
  username: z.string().min(2).max(64),
  email: z.string().email().max(190),
  password: z.string().min(8).max(200),
  class_slug: z.string().min(1).max(32).default("user"),
  /** @deprecated 兼容旧客户端；优先使用 class_slug。 */
  role: role.optional(),
  /** @deprecated 兼容旧客户端；优先使用 class_slug。 */
  class_key: z.string().min(1).max(32).optional(),
});
export type StaffCreateUserBody = z.infer<typeof staffCreateUserBody>;

export const staffUpdateUserBody = z.object({
  username: z.string().min(1).max(64).optional(),
  email: z.string().email().max(190).optional(),
  class_slug: z.string().min(1).max(32).optional(),
  status: userStatus.optional(),
  password: z.string().min(8).max(200).optional(),
  /** 计入上传量（不改变实际上传 raw_uploaded）。 */
  uploaded: z.number().int().min(0).optional(),
  /** 计入下载量（不改变实际下载 raw_downloaded）。 */
  downloaded: z.number().int().min(0).optional(),
  /** 魔力值余额。 */
  bonus: z.number().min(0).optional(),
  invite_balance: z.number().int().min(0).optional(),
  warnings: z.number().int().min(0).optional(),
  custom_title: z.string().max(64).nullable().optional(),
  /** @deprecated 兼容旧客户端；优先使用 class_slug。 */
  role: role.optional(),
  /** @deprecated 兼容旧客户端；优先使用 class_slug。 */
  class_key: z.string().min(1).max(32).optional(),
});
export type StaffUpdateUserBody = z.infer<typeof staffUpdateUserBody>;
export const issueWarningBody = z.object({ reason: z.string().trim().min(2).max(1000).default("请遵守站点规则"), duration_days: z.number().int().min(0).max(3650).default(0) }).strict();
export const userWarningsResponse = z.object({
  total_warnings: z.number().int().nonnegative(), next_cursor: z.number().nullable(),
  items: z.array(z.object({ id: z.number(), actor_id: z.number().nullable(), reason: z.string(), expires_at: z.number().nullable(),
    expired_at: z.number().nullable(), revoked_at: z.number().nullable(), created_at: z.number() })),
});
export type UserWarningsResponse = z.infer<typeof userWarningsResponse>;
export const issueWarningResponse = z.object({ ok: z.literal(true), status: userStatus, expires_at: z.number().nullable() });
export const settleWarningsResponse = z.object({ ok: z.literal(true), expired: z.number().int().nonnegative() });
export type SettleWarningsResponse = z.infer<typeof settleWarningsResponse>;


/* ============================ 等级 / 权限节点 ============================ */

export const classCondition = z.object({
  metric: z.string().min(1).max(32),
  op: z.enum([">=", ">", "<=", "<", "==", "!="]),
  value: z.number(),
  unit: z.enum(["B", "KB", "MB", "GB", "TB"]).optional(),
});
export type ClassCondition = z.infer<typeof classCondition>;

export const classRule = z.object({
  logic: z.enum(["all", "any"]),
  conditions: z.array(classCondition).max(30),
});
export type ClassRule = z.infer<typeof classRule>;

/* ============================ 考核 / 任务 ============================ */

export const assessmentType = z.enum(["exam", "task"]);
export const assessmentStatus = z.enum(["draft", "active", "paused", "archived"]);
export const assessmentAssignmentStatus = z.enum([
  "assigned",
  "claimed",
  "in_progress",
  "passed",
  "failed",
  "expired",
  "cancelled",
]);
export const assessmentMetric = z.enum([
  "uploaded_delta",
  "downloaded_delta",
  "seedtime_delta",
  "average_seedtime",
  "bonus_delta",
  "seed_points_delta",
  "published_delta",
  "ratio",
  "last_active_days",
  "warnings",
  "hnr_unfinished",
]);
export const assessmentOperator = z.enum([">=", ">", "<=", "<", "==", "!="]);

export const assessmentRequirementItem = z.object({
  metric: assessmentMetric,
  op: assessmentOperator,
  value: z.number().min(0),
  unit: z.literal("GB").optional(),
});
export type AssessmentRequirementItem = z.infer<typeof assessmentRequirementItem>;

export const assessmentRequirements = z.object({
  logic: z.enum(["all", "any"]),
  items: z.array(assessmentRequirementItem).min(1).max(30),
});
export type AssessmentRequirements = z.infer<typeof assessmentRequirements>;

export const assessmentFilters = z.object({
  class_slugs: z.array(z.string().min(1).max(32)).max(100).optional(),
  register_days: z
    .object({ min: z.number().int().min(0).optional(), max: z.number().int().min(0).optional() })
    .optional(),
  donor: z.boolean().optional(),
  user_ids: z.array(z.number().int().positive()).max(5000).optional(),
  last_active_days: z.number().int().min(0).optional(),
});
export type AssessmentFilters = z.infer<typeof assessmentFilters>;

export const assessmentReward = z.object({
  bonus: z.number().min(0).default(0),
  invite: z.number().int().min(0).default(0),
  class_slug: z.string().min(1).max(32).nullable().optional(),
  custom_title: z.string().min(1).max(64).nullable().optional(),
});
export type AssessmentReward = z.infer<typeof assessmentReward>;

export const assessmentPenalty = z.object({
  bonus: z.number().min(0).default(0),
  invite: z.number().int().min(0).default(0),
  warn: z.number().int().min(0).default(0),
  class_slug: z.string().min(1).max(32).nullable().optional(),
  suspend_days: z.number().int().min(0).max(3650).default(0),
  ban: z.boolean().default(false),
});
export type AssessmentPenalty = z.infer<typeof assessmentPenalty>;

export const assessmentProgressItem = z.object({
  metric: assessmentMetric,
  label: z.string(),
  current: z.number(),
  target: z.number(),
  unit: z.literal("GB").nullable(),
});
export type AssessmentProgressItem = z.infer<typeof assessmentProgressItem>;

export const assessmentAssignmentItem = z.object({
  id: z.number().int(),
  token: z.string(),
  assessment_id: z.number().int(),
  name: z.string(),
  type: assessmentType,
  description_markdown: z.string().nullable(),
  status: assessmentAssignmentStatus,
  begin_at: z.number(),
  end_at: z.number(),
  progress: z.array(assessmentProgressItem),
  reward: assessmentReward,
  penalty: assessmentPenalty,
  result_reason: z.string().nullable(),
  completed_at: z.number().nullable(),
});
export type AssessmentAssignmentItem = z.infer<typeof assessmentAssignmentItem>;

export const assessmentOfferItem = z.object({
  id: z.number().int(),
  name: z.string(),
  type: assessmentType,
  description_markdown: z.string().nullable(),
  begin_at: z.number().nullable(),
  end_at: z.number().nullable(),
  requirements: assessmentRequirements,
  reward: assessmentReward,
  penalty: assessmentPenalty,
  max_participants: z.number().int(),
  allow_concurrent: z.boolean(),
});
export type AssessmentOfferItem = z.infer<typeof assessmentOfferItem>;

export const myAssessmentsResponse = z.object({
  items: z.array(assessmentAssignmentItem),
  available: z.array(assessmentOfferItem),
});
export type MyAssessmentsResponse = z.infer<typeof myAssessmentsResponse>;

export const staffAssessmentBody = z.object({
  name: z.string().trim().min(1).max(190),
  description_markdown: z.string().max(20000).nullable().optional(),
  type: assessmentType,
  status: assessmentStatus.default("draft"),
  begin_at: z.number().int().nullable().optional(),
  end_at: z.number().int().nullable().optional(),
  duration_days: z.number().int().min(0).max(3650).default(0),
  recurring: z.enum(["none", "daily", "weekly", "monthly"]).default("none"),
  filters: assessmentFilters.default({}),
  requirements: assessmentRequirements,
  reward: assessmentReward.default({ bonus: 0, invite: 0 }),
  penalty: assessmentPenalty.default({ bonus: 0, invite: 0, warn: 0, suspend_days: 0, ban: false }),
  max_participants: z.number().int().min(0).default(0),
  allow_concurrent: z.boolean().default(false),
  settle_early: z.boolean().default(true),
  auto_assign: z.boolean().default(false),
  priority: z.number().int().min(0).max(10000).default(0),
});
export type StaffAssessmentBody = z.infer<typeof staffAssessmentBody>;

export const staffAssessmentUpdateBody = staffAssessmentBody.partial();
export type StaffAssessmentUpdateBody = z.infer<typeof staffAssessmentUpdateBody>;

export const staffAssessmentItem = staffAssessmentBody.extend({
  id: z.number().int(),
  created_by: z.number().int(),
  created_at: z.number(),
  updated_at: z.number(),
  participants: z.number().int(),
  active_participants: z.number().int(),
  passed: z.number().int(),
  failed: z.number().int(),
});
export type StaffAssessmentItem = z.infer<typeof staffAssessmentItem>;

export const staffAssessmentListResponse = z.object({ items: z.array(staffAssessmentItem) });
export type StaffAssessmentListResponse = z.infer<typeof staffAssessmentListResponse>;

export const staffAssessmentPreviewResponse = z.object({ matched: z.number().int() });
export type StaffAssessmentPreviewResponse = z.infer<typeof staffAssessmentPreviewResponse>;

export const staffAssessmentAssignBody = z.object({
  user_ids: z.array(z.number().int().positive()).min(1).max(5000),
});
export type StaffAssessmentAssignBody = z.infer<typeof staffAssessmentAssignBody>;

export const staffAssessmentAssignResponse = z.object({
  assigned: z.number().int(),
  skipped: z.number().int(),
});
export type StaffAssessmentAssignResponse = z.infer<typeof staffAssessmentAssignResponse>;

export const staffAssessmentParticipant = z.object({
  assignment_id: z.number().int(),
  user_id: z.number().int(),
  username: z.string(),
  status: assessmentAssignmentStatus,
  begin_at: z.number(),
  end_at: z.number(),
  progress: z.array(assessmentProgressItem),
  result_reason: z.string().nullable(),
  completed_at: z.number().nullable(),
});
export type StaffAssessmentParticipant = z.infer<typeof staffAssessmentParticipant>;

export const staffAssessmentParticipantsResponse = z.object({
  items: z.array(staffAssessmentParticipant),
});
export type StaffAssessmentParticipantsResponse = z.infer<typeof staffAssessmentParticipantsResponse>;

/* ============================ Staff 站内信 ============================ */

export const staffMessageBody = z.object({
  title: z.string().trim().min(1).max(190),
  body: z.string().trim().min(1).max(5000),
  link_url: z.string().trim().max(500).nullable().optional(),
  conditions: classRule.nullable().optional(),
  class_slugs: z.array(z.string().min(1).max(32)).max(100).optional(),
  user_ids: z.array(z.number().int().positive()).max(5000).optional(),
});
export type StaffMessageBody = z.infer<typeof staffMessageBody>;

export const staffMessageOptions = z.object({
  classes: z.array(
    z.object({
      slug: z.string(),
      name: z.string(),
      rank: z.number().int(),
    }),
  ),
});
export type StaffMessageOptions = z.infer<typeof staffMessageOptions>;

export const staffMessagePreviewResponse = z.object({
  recipients: z.number().int(),
  sample: z.array(z.string()),
});
export type StaffMessagePreviewResponse = z.infer<typeof staffMessagePreviewResponse>;

export const staffMessageSendResponse = z.object({
  job_token: z.string(),
  status: z.enum(["queued", "running", "completed", "failed"]),
});
export type StaffMessageSendResponse = z.infer<typeof staffMessageSendResponse>;

export const staffMessageJob = z.object({
  token: z.string(),
  status: z.enum(["queued", "running", "completed", "failed"]),
  recipients: z.number().int(),
  error: z.string().nullable(),
  created_at: z.number(),
  started_at: z.number().nullable(),
  finished_at: z.number().nullable(),
});
export type StaffMessageJob = z.infer<typeof staffMessageJob>;

export const classItem = z.object({
  id: z.number().int(),
  slug: z.string(),
  name: z.string(),
  rank: z.number().int(),
  badge: z.string().nullable(),
  color: z.string().nullable(),
  description: z.string(),
  permissions: z.array(z.string()),
  invite_quota: z.number().int(),
  auto_approve_quota: z.number().int(),
  promote_rule: classRule.nullable(),
  demote_rule: classRule.nullable(),
  promote_grace_days: z.number().int(),
  demote_grace_days: z.number().int(),
  lock_manual: z.boolean(),
  manual_grantable: z.boolean(),
  visible: z.boolean(),
  exempt_hr: z.boolean(),
  exempt_ratio_matrix: z.boolean(),
  member_count: z.number().int().optional(),
});
export type ClassItem = z.infer<typeof classItem>;

export const classesResponse = z.object({ items: z.array(classItem) });
export type ClassesResponse = z.infer<typeof classesResponse>;

export const createClassBody = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(32),
  name: z.string().min(1).max(64),
  rank: z.number().int().optional(),
  badge: z.string().max(32).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  description: z.string().max(500).default(""),
  permissions: z.array(z.string().max(64)).default([]),
  invite_quota: z.number().int().min(0).max(100).default(0),
  auto_approve_quota: z.number().int().min(0).max(100).default(0),
  promote_rule: classRule.nullable().default(null),
  demote_rule: classRule.nullable().default(null),
  promote_grace_days: z.number().int().min(0).max(365).default(0),
  demote_grace_days: z.number().int().min(0).max(365).default(0),
  lock_manual: z.boolean().default(false),
  manual_grantable: z.boolean().default(true),
  visible: z.boolean().default(true),
  exempt_hr: z.boolean().default(false),
  exempt_ratio_matrix: z.boolean().default(false),
});
export type CreateClassBody = z.infer<typeof createClassBody>;

export const updateClassBody = createClassBody.omit({ slug: true }).partial();
export type UpdateClassBody = z.infer<typeof updateClassBody>;

export const classOrderBody = z.object({ slugs: z.array(z.string()).min(1) });

export const ratioMatrixRow = z.object({ download_gb: z.number().min(0), min_ratio: z.number().min(0) });
export const classRulesSettings = z.object({
  matrix_enabled: z.boolean(),
  ratio_matrix: z.array(ratioMatrixRow).max(20),
  matrix_target_slug: z.string().min(1).max(32),
});
export type ClassRulesSettings = z.infer<typeof classRulesSettings>;

export const classSchedulerSettings = z.object({
  recalc_enabled: z.boolean(),
  recalc_cron: z.string(),
  next_run_at: z.number().nullable().optional(),
});
export type ClassSchedulerSettings = z.infer<typeof classSchedulerSettings>;

export const classSchedulerResponse = z.object({ settings: classSchedulerSettings });
export type ClassSchedulerResponse = z.infer<typeof classSchedulerResponse>;

export const updateClassSchedulerBody = z.object({
  recalc_enabled: z.boolean().optional(),
  recalc_cron: z.string().min(5).max(64).optional(),
});
export type UpdateClassSchedulerBody = z.infer<typeof updateClassSchedulerBody>;

export const classRecoveryBand = z.object({
  id: z.number().int().optional(),
  min_download_bytes: z.number().min(0),
  max_download_bytes: z.number().min(0).nullable(),
  min_ratio: z.number().min(0).max(10),
  display_order: z.number().int().min(0),
});
export type ClassRecoveryBand = z.infer<typeof classRecoveryBand>;

export const classRecoveryBandsResponse = z.object({ items: z.array(classRecoveryBand) });
export type ClassRecoveryBandsResponse = z.infer<typeof classRecoveryBandsResponse>;

export const updateClassRecoveryBandsBody = z.object({
  items: z.array(classRecoveryBand.omit({ id: true })).max(30),
});
export type UpdateClassRecoveryBandsBody = z.infer<typeof updateClassRecoveryBandsBody>;

export const classNotificationTemplates = z.object({
  promote: z.string().max(500),
  demote: z.string().max(500),
  demote_warning: z.string().max(500),
});
export type ClassNotificationTemplates = z.infer<typeof classNotificationTemplates>;

export const classSimulationRequest = z.object({ user_id: z.number().int() });

export const classMetricsSnapshot = z.object({
  age_days: z.number(),
  uploaded: z.number(),
  downloaded: z.number(),
  raw_uploaded: z.number(),
  raw_downloaded: z.number(),
  ratio: z.number().nullable(),
  seedtime_hours: z.number(),
  bonus: z.number(),
  seed_points: z.number(),
  torrents_published: z.number().int(),
  invites_used: z.number().int(),
  warnings: z.number().int(),
  hnr_unfinished: z.number().int(),
  last_active_days: z.number(),
});
export type ClassMetricsSnapshot = z.infer<typeof classMetricsSnapshot>;

export const classSimulationResponse = z.object({
  user_id: z.number().int(),
  username: z.string(),
  current: classBrief,
  target: classBrief.nullable(),
  action: z.enum(["promote", "demote", "keep"]),
  path: z.array(classBrief),
  missing: z.array(z.string()),
  demote_reason: z.string().nullable(),
  blocked_reason: z.string().nullable(),
  locked_until: z.number().nullable(),
  demote_due_at: z.number().nullable(),
  metrics: classMetricsSnapshot,
});
export type ClassSimulationResponse = z.infer<typeof classSimulationResponse>;

export const classSimulationSearchResponse = z.object({
  items: z.array(
    z.object({
      id: z.number().int(),
      username: z.string(),
      class: classBrief,
    }),
  ),
});
export type ClassSimulationSearchResponse = z.infer<typeof classSimulationSearchResponse>;

export const classHistoryItem = z.object({
  id: z.number().int(),
  user_id: z.number().int(),
  username: z.string().nullable(),
  from_class: z.string().nullable(),
  to_class: z.string(),
  source: z.string(),
  reason: z.string(),
  actor: z.string().nullable(),
  created_at: z.number(),
});
export type ClassHistoryItem = z.infer<typeof classHistoryItem>;

export const classHistoryResponse = z.object({
  items: z.array(classHistoryItem),
  next_cursor: z.number().int().nullable(),
});
export type ClassHistoryResponse = z.infer<typeof classHistoryResponse>;

export const classRecalcResponse = z.object({
  ok: z.boolean(),
  scanned: z.number().int(),
  promoted: z.number().int(),
  demoted: z.number().int(),
});
export type ClassRecalcResponse = z.infer<typeof classRecalcResponse>;

export const classRunItem = z.object({
  id: z.number().int(),
  started_at: z.number(),
  finished_at: z.number().nullable(),
  scanned: z.number().int(),
  promoted: z.number().int(),
  demoted: z.number().int(),
  error: z.string().nullable(),
  triggered_by: z.string(),
});
export const classRunsResponse = z.object({ items: z.array(classRunItem) });
export type ClassRunsResponse = z.infer<typeof classRunsResponse>;

export const classGrantBody = z.object({
  class_slug: z.string().min(1).max(32),
  expires_at: z.number().int().optional(),
  lock: z.boolean().optional(),
});
export type ClassGrantBody = z.infer<typeof classGrantBody>;

export const userPermissionOverridesBody = z.object({
  extra: z.array(z.string().max(64)).max(100).default([]),
  denied: z.array(z.string().max(64)).max(100).default([]),
  expires_at: z.number().int().optional(),
});
export type UserPermissionOverridesBody = z.infer<typeof userPermissionOverridesBody>;

export const userPermissionOverridesResponse = z.object({
  extra: z.array(z.string()),
  denied: z.array(z.string()),
  expires_at: z.number().nullable(),
});
export type UserPermissionOverridesResponse = z.infer<typeof userPermissionOverridesResponse>;

export const schedulerConfig = z.object({
  recalc_enabled: z.boolean(),
  recalc_cron: z.string().min(5).max(64),
  next_run_at: z.number().nullable(),
});
export type SchedulerConfig = z.infer<typeof schedulerConfig>;
