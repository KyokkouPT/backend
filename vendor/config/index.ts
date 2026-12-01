import { z } from "zod";

/**
 * 站点设置 schema 与默认值（docs/18 §8）。
 *
 * 只存在于后端：设置由 Staff 接口写入 site_settings.key，前端通过
 * /api/v1/site 与 /api/v1/bootstrap 读取，不直接复制这个包。
 */

export const siteSettings = z.object({
  name: z.string().min(1).max(64),
  tagline: z.string().max(160),
  locale: z.string().min(2).max(16),
  allow_guest_access: z.boolean().default(true),
  rules_markdown: z.string().max(20000).default(""),
});

export const registrationSettings = z.object({
  open: z.boolean(),
  invite_registration_enabled: z.boolean(),
  closed_message: z.string().max(500),
  closed_registration_mode: z.enum(["auto", "form", "message"]).default("auto"),
  invite_require_email: z.boolean().default(false),
  invite_require_username: z.boolean().default(false),
  invite_ttl_hours: z.number().int().min(1).max(8760).default(720),
  /** NexusPHP 语义：email=邮件验证；admin=待管理员审核；automatic=注册即生效。 */
  verification: z.enum(["email", "admin", "automatic"]).default("automatic"),
  verification_token_ttl_hours: z.number().int().min(1).max(720).default(48),
  verification_cooldown_minutes: z.number().int().min(1).max(1440).default(15),
  max_users: z.number().int().min(0).max(100000000).default(0),
  max_accounts_per_ip: z.number().int().min(0).max(100000).default(0),
  pending_ttl_hours: z.number().int().min(0).max(8760).default(0),
  email_allow_domains: z.array(z.string().min(1).max(253).regex(/^(?:\*\.)?(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/)).max(1000).default([]),
  email_deny_domains: z.array(z.string().min(1).max(253).regex(/^(?:\*\.)?(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/)).max(1000).default([]),
});

export const passwordResetSettings = z.object({
  enabled: z.boolean().default(true),
  token_ttl_minutes: z.number().int().min(5).max(1440).default(60),
  request_cooldown_minutes: z.number().int().min(0).max(1440).default(15),
  max_requests_per_ip_per_hour: z.number().int().min(0).max(1000).default(10),
});

export const loginSecuritySettings = z.object({
  enabled: z.boolean(),
  max_failures_per_ip: z.number().int().min(1).max(10000),
  max_failures_per_account: z.number().int().min(1).max(10000),
  window_minutes: z.number().int().min(1).max(1440),
  retention_days: z.number().int().min(1).max(3650),
});
export const DEFAULT_LOGIN_SECURITY = { enabled: false, max_failures_per_ip: 20, max_failures_per_account: 10, window_minutes: 15, retention_days: 30 };

export const trackerSettings = z.object({
  announce_interval: z.number().int().min(60),
  min_interval: z.number().int().min(30),
  peer_ttl: z.number().int().min(60),
  max_peers: z.number().int().min(1),
  allow_ipv6: z.boolean(),
});

export const economySettings = z.object({
  bonus_enabled: z.boolean(),
  exchange_enabled: z.boolean(),
  request_min_bounty: z.number().int().min(0),
  request_max_bounty: z.number().int().min(0),
  /** 求种投票期（天）；0 表示不设投票期，求种一直有效。 */
  request_vote_days: z.number().int().min(0).max(365),
  /** 投票期结束时至少需要多少支持票才保留；不足则驳回并退款。 */
  request_min_votes: z.number().int().min(0).max(1000),
});

export const reviewSettings = z.object({
  auto_approve_trusted: z.boolean(),
  trusted_min_approved: z.number().int().min(0),
  pending_alert_hours: z.number().int().min(1),
});

export const classesSettings = z.object({
  recalc_enabled: z.boolean(),
  recalc_cron: z.string().min(5).max(64),
});

export const bonusSettings = z.object({
  cron: z.string().min(5).max(64),
  formula: z.string().min(1).max(2000),
});

export const shopSettings = z.object({
  rename_cooldown_days: z.number().int().min(0).max(3650),
  username_reserve_days: z.number().int().min(0).max(3650),
  rename_refund_ratio: z.number().min(0).max(1),
  gift_max_per_transaction: z.number().int().min(-1).default(10000),
  gift_message_max_length: z.number().int().min(0).max(2000).default(200),
  hnr_credit_expire_days: z.number().int().min(-1).max(3650).default(-1),
});

export const DEFAULT_BONUS_FORMULA = `perseeding = 1
maxseeding = 7
tzero = 4
nzero = 7
bzero = 100
l = 300
donor_multiplier = 3
zero_weight = 0.2

A = sum(
  (1 - 10 ^ (-t.age_weeks / tzero))
  * t.size_gb
  * (1 + sqrt(2) * 10 ^ (-(t.seeders - 1) / (nzero - 1)))
  * if(t.is_zero_bonus, zero_weight, 1)
)

result = (bzero * 2 / pi * atan(A / l)) + perseeding * min(seeders, maxseeding)
result = result * if(is_donor, donor_multiplier, 1)`;

/** NexusPHP 的 seed_points 公式：基础做种产出，不叠加捐赠/勋章等魔力倍率。 */
export const DEFAULT_SEED_POINTS_FORMULA = `perseeding = 1
maxseeding = 7
tzero = 4
nzero = 7
bzero = 100
l = 300
zero_weight = 0.2

A = sum(
  (1 - 10 ^ (-t.age_weeks / tzero))
  * t.size_gb
  * (1 + sqrt(2) * 10 ^ (-(t.seeders - 1) / (nzero - 1)))
  * if(t.is_zero_bonus, zero_weight, 1)
)

result = (bzero * 2 / pi * atan(A / l)) + perseeding * min(seeders, maxseeding)`;

export const seedPointsSettings = z.object({
  formula: z.string().min(1).max(2000),
});

export const SETTING_KEYS = [
  "site",
  "registration",
  "password_reset",
  "login_security",
  "account_lifecycle",
  "tracker",
  "economy",
  "review",
  "classes",
  "bonus",
  "seed_points",
  "shop",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/**
 * 统一上传开关。
 *
 * 关闭后**只挡新上传**，已经上传的文件仍然可访问 ——
 * 否则关一下开关就会让历史文章里的图片全部裂开。
 */
export const uploadsSettings = z.object({
  images_enabled: z.boolean().default(true),
  // 上限跟全局 multipart 限制（5MB）对齐，改大了也传不上来，不如早点拒绝。
  max_image_bytes: z.number().int().min(16 * 1024).max(5 * 1024 * 1024).default(2 * 1024 * 1024),
  /** 每人 24 小时内最多上传张数；0 = 不限制。 */
  daily_image_count: z.number().int().min(0).max(10000).default(30),
  /** 每人累计容量上限（字节）；0 = 不限制。 */
  total_bytes_per_user: z.number().int().min(0).default(100 * 1024 * 1024),
});

/**
 * 种子认领（保种任务）。
 *
 * 默认**关闭**：它会扣魔力、产生处罚，属于运营策略，不能在升级时悄悄生效。
 */
export const claimsSettings = z.object({
  enabled: z.boolean().default(false),
  /** 认领有效期（天）。 */
  ttl_days: z.number().int().min(1).max(365).default(30),
  /** 每人同时进行中的认领上限。 */
  max_per_user: z.number().int().min(1).max(10000).default(10),
  /** 每颗种子最多被多少人认领。 */
  max_per_torrent: z.number().int().min(1).max(10000).default(1000),
  /** 达标做种小时数。 */
  standard_seed_hours: z.number().int().min(1).max(8760).default(300),
  /** 达标上传量 = 该倍数 × 种子体积。 */
  standard_uploaded_times: z.number().min(0).max(100).default(2),
  /** 主动放弃扣多少魔力。 */
  give_up_deduct: z.number().int().min(0).max(1_000_000).default(400),
  /** 到期未达标扣多少魔力。 */
  unreached_deduct: z.number().int().min(0).max(1_000_000).default(600),
});

/**
 * H&R 全站总开关。
 *
 * 关闭后**不再产生新义务**，已有义务照常结算（不追溯）。
 * 与「每条策略的 enabled」的区别：那个是分区级的，这个是站点级，
 * 用于紧急止血 —— 例如误配了策略导致大批用户被判未达标。
 */
export const hnrSettings = z.object({
  enabled: z.boolean().default(true),
  /** 是否允许新建策略（防止误操作把兜底策略删光）。 */
  allow_new_policies: z.boolean().default(true),
});

export const settingsSchema = z.object({
  site: siteSettings,
  registration: registrationSettings,
  password_reset: passwordResetSettings,
  login_security: loginSecuritySettings.default(DEFAULT_LOGIN_SECURITY),
  account_lifecycle: z.object({ parking_enabled: z.boolean() }).default({ parking_enabled: false }),
  tracker: trackerSettings,
  economy: economySettings,
  review: reviewSettings,
  classes: classesSettings,
  bonus: bonusSettings,
  seed_points: seedPointsSettings,
  shop: shopSettings,
  claims: claimsSettings.default({
    enabled: false,
    ttl_days: 30,
    max_per_user: 10,
    max_per_torrent: 1000,
    standard_seed_hours: 300,
    standard_uploaded_times: 2,
    give_up_deduct: 400,
    unreached_deduct: 600,
  }),
  hnr: hnrSettings.default({ enabled: true, allow_new_policies: true }),
  uploads: uploadsSettings.default({
    images_enabled: true,
    max_image_bytes: 2 * 1024 * 1024,
    daily_image_count: 30,
    total_bytes_per_user: 100 * 1024 * 1024,
  }),
});

export type SiteSettings = z.infer<typeof siteSettings>;
export type RegistrationSettings = z.infer<typeof registrationSettings>;
export type PasswordResetSettings = z.infer<typeof passwordResetSettings>;
export type LoginSecuritySettings = z.infer<typeof loginSecuritySettings>;
export type TrackerSettings = z.infer<typeof trackerSettings>;
export type EconomySettings = z.infer<typeof economySettings>;
export type ReviewSettings = z.infer<typeof reviewSettings>;
export type ClassesSettings = z.infer<typeof classesSettings>;
export type BonusSettings = z.infer<typeof bonusSettings>;
export type SeedPointsSettings = z.infer<typeof seedPointsSettings>;
export type ShopSettings = z.infer<typeof shopSettings>;
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  login_security: DEFAULT_LOGIN_SECURITY,
  account_lifecycle: { parking_enabled: false },
  site: {
    name: "KyokkouPT",
    tagline: "通用、可配置、可自部署的私有种子站引擎",
    locale: "zh-CN",
    allow_guest_access: true,
    rules_markdown: "",
  },
  registration: {
    open: true,
    invite_registration_enabled: true,
    closed_message: "本站当前关闭注册，请等待开放或联系管理员获取邀请码。",
    closed_registration_mode: "auto",
    invite_require_email: false,
    invite_require_username: false,
    invite_ttl_hours: 720,
    verification: "automatic",
    verification_token_ttl_hours: 48,
    verification_cooldown_minutes: 15,
    max_users: 0,
    max_accounts_per_ip: 0,
    pending_ttl_hours: 0,
    email_allow_domains: [],
    email_deny_domains: [],
  },
  password_reset: {
    enabled: true,
    token_ttl_minutes: 60,
    request_cooldown_minutes: 15,
    max_requests_per_ip_per_hour: 10,
  },
  tracker: {
    announce_interval: 1800,
    min_interval: 900,
    peer_ttl: 3600,
    max_peers: 200,
    allow_ipv6: true,
  },
  claims: {
    enabled: false,
    ttl_days: 30,
    max_per_user: 10,
    max_per_torrent: 1000,
    standard_seed_hours: 300,
    standard_uploaded_times: 2,
    give_up_deduct: 400,
    unreached_deduct: 600,
  },
  hnr: {
    enabled: true,
    allow_new_policies: true,
  },
  uploads: {
    images_enabled: true,
    max_image_bytes: 2 * 1024 * 1024,
    daily_image_count: 30,
    total_bytes_per_user: 100 * 1024 * 1024,
  },
  economy: {
    bonus_enabled: true,
    exchange_enabled: true,
    request_min_bounty: 500,
    request_max_bounty: 50000,
    request_vote_days: 7,
    request_min_votes: 3,
  },
  review: {
    auto_approve_trusted: true,
    trusted_min_approved: 5,
    pending_alert_hours: 24,
  },
  classes: {
    recalc_enabled: true,
    recalc_cron: "*/15 * * * *",
  },
  bonus: {
    cron: "0 * * * *",
    formula: DEFAULT_BONUS_FORMULA,
  },
  seed_points: {
    formula: DEFAULT_SEED_POINTS_FORMULA,
  },
  shop: {
    rename_cooldown_days: 30,
    username_reserve_days: 30,
    rename_refund_ratio: 1,
    gift_max_per_transaction: 10000,
    gift_message_max_length: 200,
    hnr_credit_expire_days: -1,
  },
};
