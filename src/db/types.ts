import type { Generated } from "kysely";
import type { Role, UserStatus } from "@kyokkou/contracts";

/**
 * Kysely 的 Database 类型（迁移 001 范围）。
 *
 * 约定：
 * - 计数与毫秒时间戳用 bigint 列，应用层统一为 number（写入 < 2^53），
 *   驱动层在 db.ts 里把 int8 解析成 number；
 * - 布尔用 integer 0/1（SQLite 没有原生 boolean，避免跨驱动返回类型不一致）；
 * - JSON 用 text 存序列化字符串；
 * - 主键是 Generated<number>，迁移按方言生成 integer/bigint autoincrement。
 */

export interface InstanceMetaTable {
  id: Generated<number>;
  instance_id: string;
  schema_version: number;
  install_state: string;
  installed_at: number;
}

export interface SchemaMigrationsTable {
  version: number;
  name: string;
  applied_at: number;
}

export interface SiteSettingsTable {
  key: string;
  value_json: string;
  updated_at: number;
}

export interface AuditLogsTable {
  id: Generated<number>;
  actor_id: number | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  detail_json: string | null;
  ip: string | null;
  created_at: number;
}

export interface UsernameReservationsTable {
  id: Generated<number>;
  username: string;
  user_id: number;
  reserved_until: number;
  released_at: number | null;
  created_at: number;
}

export interface UsernameChangesTable {
  id: Generated<number>;
  user_id: number;
  old_username: string;
  new_username: string;
  price: number;
  refund_amount: number;
  item_id: number | null;
  actor_id: number | null;
  created_at: number;
}

export interface JobLeasesTable {
  key: string;
  owner: string;
  expires_at: number;
  updated_at: number;
}

export interface PeersTable {
  id: Generated<number>;
  torrent_id: number;
  user_id: number;
  peer_id_hex: string;
  ip: string;
  port: number;
  left_bytes: number;
  seeder: number;
  last_seen: number;
  created_at: number;
  /** 从 peer_id 前缀识别的客户端名称，如 qBittorrent 4.6.2。 */
  client_name: string | null;
  /** 客户端家族，如 qbittorrent；用于统计与黑白名单。 */
  client_family: string | null;
}

export interface TrackerSessionsTable {
  id: Generated<number>;
  user_id: number;
  torrent_id: number;
  peer_id_hex: string;
  uploaded: number;
  downloaded: number;
  last_seen: number;
  created_at: number;
}

export interface StaffMessageJobsTable {
  id: Generated<number>;
  token: string;
  actor_id: number;
  payload_json: string;
  status: string;
  recipients: number;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

export interface ClassRecoveryBandsTable {
  id: Generated<number>;
  min_download_bytes: number;
  max_download_bytes: number | null;
  min_ratio: number;
  display_order: number;
  created_at: number;
  updated_at: number;
}

export interface UsersTable {
  id: Generated<number>;
  username: string;
  email: string;
  email_verified_at: number | null;
  email_verification_requested_at: number | null;
  registration_ip_hash: string | null;
  registration_expires_at: number | null;
  password_hash: string;
  passkey: string;
  role: Role;
  class_key: string;
  status: UserStatus;
  suspended_until: number | null;
  uploaded: number;
  downloaded: number;
  /** Tracker 实际上报流量（不打折、不受魔力兑换影响）。 */
  raw_uploaded: number;
  raw_downloaded: number;
  bonus: number;
  seed_points: number;
  seedtime: number;
  invited_by: number | null;
  created_at: number;
  last_seen_at: number | null;
  bonus_frozen_until: number | null;
  last_bonus_at: number | null;
  username_changed_at: number | null;
  twofa_secret: string | null;
  twofa_enabled: number | null;
  /** 等级；迁移 008 回填，应用层保证有值。 */
  class_id: number | null;
  warnings: number;
  invite_balance: number;
  /** 首次达到过的最高固定等级；用于防止反复升降刷邀请奖励。 */
  max_class_once: number;
  class_locked_until: number | null;
  custom_title: string | null;
  demote_due_at: number | null;
  /** 用户自报的上传/下载带宽档位（纯展示，不做限速）。 */
  upload_speed_id: number | null;
  download_speed_id: number | null;
  /** 彩虹 ID：1 表示已购买，用户名用渐变色显示（纯装饰）。有库默认值 0。 */
  rainbow_id: Generated<number>;
}

export interface ClassesTable {
  id: Generated<number>;
  slug: string;
  name: string;
  rank: number;
  badge: string | null;
  color: string | null;
  description: string;
  permissions_json: string;
  invite_quota: number;
  auto_approve_quota: number;
  promote_rule_json: string | null;
  demote_rule_json: string | null;
  demote_target_slug: string | null;
  promote_grace_days: number;
  demote_grace_days: number;
  lock_manual: number;
  manual_grantable: number;
  visible: number;
  exempt_hr: number;
  exempt_ratio_matrix: number;
  created_at: number;
  updated_at: number;
}

export interface UserPermissionOverridesTable {
  id: Generated<number>;
  user_id: number;
  permission: string;
  effect: "grant" | "deny";
  expires_at: number | null;
  actor_id: number | null;
  created_at: number;
}

export interface UserClassHistoryTable {
  id: Generated<number>;
  user_id: number;
  from_class_id: number | null;
  to_class_id: number;
  source: "auto" | "manual" | "system";
  reason: string;
  detail_json: string | null;
  actor_id: number | null;
  created_at: number;
}

export interface ClassRecalcRunsTable {
  id: Generated<number>;
  started_at: number;
  finished_at: number | null;
  scanned: number;
  promoted: number;
  demoted: number;
  error: string | null;
  triggered_by: "cron" | "manual";
  actor_id: number | null;
}

export interface UserClassProgressTable {
  id: Generated<number>;
  user_id: number;
  target_class_id: number;
  first_met_at: number;
  last_checked_at: number;
}

export interface SessionsTable {
  id: Generated<number>;
  user_id: number;
  token_hash: string;
  csrf_hash: string;
  expires_at: number;
  ip: string | null;
  user_agent: string | null;
  created_at: number;
}

export interface SectionsTable {
  id: Generated<number>;
  slug: string;
  name: string;
  display_order: number;
  review_mode: string;
  config_json: string;
}

export interface CategoriesTable {
  id: Generated<number>;
  section_id: number;
  slug: string;
  name: string;
  display_order: number;
}

export interface TorrentsTable {
  id: Generated<number>;
  info_hash: string;
  name: string;
  section_id: number;
  category_id: number;
  uploader_id: number;
  size: number;
  files_count: number;
  status: string;
  promo: string;
  /** 单种促销到期时间；到期后按策略转换，null 表示不过期。 */
  promo_ends_at: number | null;
  /** 促销来源：torrent（手动）/ site（全站）/ auto（自动规则）；DB 默认 torrent。 */
  promo_source: Generated<string>;
  /** 0 不置顶、1 一级、2 二级。 */
  pin_level: Generated<number>;
  /** 置顶说明，展示在列表里。 */
  pin_note: string | null;
  /** 匿名发布：列表与详情不暴露上传者。 */
  anonymous: Generated<number>;
  /** 软删除原因，恢复后仍保留痕迹。 */
  delete_reason: string | null;
  /** 热门标记；自动重算与人工干预都写这里。 */
  hot: Generated<number>;
  /** 热门来源：auto（定时重算）/ manual（人工）。 */
  hot_source: Generated<string>;
  /** 死种标记时间；null 表示正常。 */
  dead_at: number | null;
  /**
   * H&R 种子级覆盖：
   * - `inherit`：跟随分区/全局策略（默认）
   * - `on`：强制开启
   * - `off`：强制关闭
   */
  hr: Generated<string>;
  seeders: number;
  leechers: number;
  completed: number;
  /** 独立于促销的零魔标记：做种魔力权重 0.2。 */
  zero_bonus: number;
  description: string | null;
  meta_json: string | null;
  /** 原始 .torrent 字节；下载时只替换 announce，保留 info 原始字节。 */
  torrent_blob: Buffer | null;
  created_at: number;
  approved_at: number | null;
  deleted_at: number | null;
}

export interface TorrentFilesTable {
  id: Generated<number>;
  torrent_id: number;
  path: string;
  size: number;
}

export interface TorrentFieldValuesTable {
  id: Generated<number>;
  torrent_id: number;
  field_key: string;
  value_text: string;
  /** 仅 number 字段写入；布尔字段用 value_text 的 1/0。 */
  value_number: number | null;
}

export interface PromoPolicyTable {
  id: number;
  revision: number;
  policy_json: string;
}

export interface FriendshipsTable {
  id: Generated<number>;
  requester_id: number;
  addressee_id: number;
  /** pending | accepted */
  status: string;
  created_at: number;
  responded_at: number | null;
}

export interface UserBlocksTable {
  id: Generated<number>;
  blocker_id: number;
  blocked_id: number;
  created_at: number;
}

export interface DonationsTable {
  id: Generated<number>;
  user_id: number;
  status: string;
  provider: string;
  provider_ref: string | null;
  method: string | null;
  currency: string;
  amount_minor: number;
  amount_scale: number;
  note: string | null;
  created_at: number;
  updated_at: number;
  paid_at: number | null;
  reviewed_by: number | null;
  donor_granted_at: number | null;
  donor_expires_at: number | null;
}

export interface PaymentSettingsTable {
  id: number;
  revision: number;
  policy_json: string;
}

export interface FavoritesTable {
  id: Generated<number>;
  user_id: number;
  torrent_id: number;
  created_at: number;
}

export interface MedalsTable {
  id: Generated<number>;
  slug: string;
  name: string;
  description: string | null;
  color: string | null;
  /** 魔力产出乘数；1 表示无加成。 */
  bonus_multiplier: number;
  /** 有效期天数；0 表示永久。 */
  duration_days: number;
  enabled: number;
  display_order: number;
  created_at: number;
}

export interface UserMedalsTable {
  id: Generated<number>;
  user_id: number;
  medal_id: number;
  granted_at: number;
  /** null 表示永久。 */
  expires_at: number | null;
  worn: number;
  source: string;
  note: string | null;
}

export interface MedalPolicyTable {
  id: number;
  revision: number;
  policy_json: string;
}

export interface CheckinPolicyTable {
  id: number;
  revision: number;
  policy_json: string;
}

export interface CheckinRecordsTable {
  id: Generated<number>;
  user_id: number;
  /** 基准时区下的 YYYY-MM-DD。 */
  day: string;
  reward: number;
  streak: number;
  streak_bonus: number;
  /** 1 表示这条记录是补签产生的。 */
  makeup: number;
  created_at: number;
}

export interface TrackerSettingsTable {
  id: number;
  revision: number;
  policy_json: string;
}

export interface AnnounceLogsTable {
  id: Generated<number>;
  user_id: number | null;
  torrent_id: number | null;
  event: string | null;
  ip: string | null;
  uploaded: number;
  downloaded: number;
  left_bytes: number;
  client_name: string | null;
  created_at: number;
}

export interface TrackerUrlsTable {
  id: Generated<number>;
  url: string;
  label: string | null;
  protocol: string;
  display_order: number;
  enabled: number;
  created_at: number;
}

export interface HotPolicyTable {
  id: number;
  revision: number;
  policy_json: string;
}

export interface TagsTable {
  id: Generated<number>;
  slug: string;
  name: string;
}

export interface TorrentTagsTable {
  torrent_id: number;
  tag_id: number;
}

export interface PromoEventsTable {
  id: Generated<number>;
  name: string;
  scope: string;
  promo: string;
  starts_at: number | null;
  ends_at: number | null;
}

export interface AnnouncementsTable {
  id: Generated<number>;
  title: string;
  body: string;
  author_id: number | null;
  pinned: number;
  tone: string;
  created_at: number;
}

export interface SnatchesTable {
  id: Generated<number>;
  user_id: number;
  torrent_id: number;
  uploaded: number;
  downloaded: number;
  seedtime: number;
  last_announce_at: number | null;
  status: string;
  completed_at: number | null;
}

export type HnrRequirement = "seed_time" | "ratio" | "both";

export interface HnrPoliciesTable {
  id: Generated<number>;
  section_id: number | null;
  enabled: number;
  include_rate: number;
  min_download: number;
  seed_seconds: number;
  deadline_days: number;
  exempt_json: string | null;
  /** 达标模式：seed_time / ratio / both。 */
  requirement: string;
  /** 分享率门槛（按该种子的 snatch 累计计算）。 */
  min_ratio: number;
  /** 等级线豁免：rank >= 该值的用户不产生义务；0 = 不启用。 */
  exempt_min_class_rank: number;
  created_at: number;
}

export interface HnrObligationsTable {
  id: Generated<number>;
  user_id: number;
  torrent_id: number;
  policy_id: number | null;
  required_seconds: number;
  seeded_seconds: number;
  deadline_at: number;
  status: string;
  resolved_at: number | null;
  created_at: number;
  /** 执行豁免的站务账号；null 表示未豁免。 */
  pardoned_by: number | null;
  /** 豁免理由（必填）。 */
  pardon_reason: string | null;
  /** 创建义务时的达标模式快照（改策略不追溯）。 */
  requirement: string;
  /** 创建义务时的分享率门槛快照。 */
  min_ratio: number;
  /**
   * 作废时的累计下载量基线（仅 `voided` 有值）。
   * 之后 `downloaded` 超过它且新增量过门槛时，这条义务会被重置为 inspecting。
   */
  reset_downloaded: number | null;
  /** 考核起点（下载完成时间）。历史数据可能为 null。 */
  started_at: number | null;
}

export interface BonusLedgerTable {
  id: Generated<number>;
  user_id: number;
  kind: string;
  delta: number;
  balance_after: number;
  ref_type: string | null;
  ref_id: string | null;
  note: string | null;
  created_at: number;
}

export interface ExchangeItemsTable {
  id: Generated<number>;
  key: string;
  name: string;
  description: string | null;
  price: number;
  inventory: number | null;
  limit_per_user: number | null;
  enabled: number;
  payload_json: string;
  display_order: number;
  direction: string;
  type: string | null;
  amount: number | null;
  params_json: string | null;
  min_class_rank: number | null;
}

export interface RedemptionsTable {
  id: Generated<number>;
  user_id: number;
  item_id: number;
  price: number;
  status: string;
  idempotency_key: string | null;
  created_at: number;
  type: string | null;
  params_json: string | null;
  actor_id: number | null;
  item_key: string | null;
}

export interface UserCreditsTable {
  id: Generated<number>;
  user_id: number;
  kind: string;
  quantity: number;
  expires_at: number | null;
  source_redemption_id: number | null;
  created_at: number;
}

export interface InvitesTable {
  id: Generated<number>;
  code: string;
  inviter_id: number;
  invited_user_id: number | null;
  status: string;
  note: string | null;
  expires_at: number;
  created_at: number;
  used_at: number | null;
  email: string | null;
  username: string | null;
}

export interface RequestsTable {
  id: Generated<number>;
  user_id: number;
  title: string;
  description: string | null;
  category_id: number | null;
  bounty_bonus: number;
  status: string;
  created_at: number;
  resolved_at: number | null;
  fulfilled_by: number | null;
  /** 投票截止时间；null 表示不设期限。 */
  deadline_at: number | null;
  /** 驳回理由（超时未达票或站务驳回）。 */
  reject_reason: string | null;
}

export interface SubtitlesTable {
  id: Generated<number>;
  torrent_id: number;
  user_id: number;
  /** ISO 639-1 小写，允许 "zh-tw" 这类带地区的写法。 */
  lang: string;
  title: string;
  filename: string;
  ext: string;
  size: number;
  anonymous: number;
  hits: number;
  subtitle_blob: Buffer;
  deleted_at: number | null;
  deleted_by: number | null;
  delete_reason: string | null;
  created_at: number;
}

export interface LegacyPasswordsTable {
  id: Generated<number>;
  user_id: number;
  /** nexusphp-sha256 | nexusphp-md5 */
  scheme: string;
  /** 旧系统的 secret（十六进制）。 */
  secret_hex: string;
  passhash: string;
  created_at: number;
}

export interface AutoRulesTable {
  id: Generated<number>;
  name: string;
  /** hnr_ban（已实现）；class_demote / notify / warn 预留。 */
  kind: string;
  /** JSON 参数；可空（text 列在 MySQL 下不能有默认值）。 */
  params_json: string | null;
  enabled: number;
  created_at: number;
  updated_at: number;
}

export interface ClaimsTable {
  id: Generated<number>;
  user_id: number;
  torrent_id: number;
  /** active | reached | unreached | given_up | removed */
  status: string;
  /** 认领当时的基线（用户 seedtime / snatch uploaded）。 */
  seed_time_begin: number;
  uploaded_begin: number;
  expires_at: number;
  resolved_at: number | null;
  created_at: number;
}

export interface SpeedTiersTable {
  id: Generated<number>;
  /** upload | download */
  kind: string;
  name: string;
  sort_order: number;
  enabled: number;
  created_at: number;
}

export interface ClientRulesTable {
  id: Generated<number>;
  name: string;
  /** 对 identifyClient 的家族键与展示名匹配的正则。 */
  pattern: string;
  action: "allow" | "deny";
  priority: number;
  enabled: number;
  comment: string | null;
  created_at: number;
  updated_at: number;
}

export interface UploadsTable {
  id: Generated<number>;
  user_id: number;
  /** 用途：image（后续可扩展 avatar / attachment）。 */
  kind: string;
  mime: string;
  ext: string;
  filename: string;
  size: number;
  sha256: string;
  blob: Buffer;
  created_at: number;
}

export interface CustomPagesTable {
  id: Generated<number>;
  /** URL slug（`/p/<slug>`），全站唯一。 */
  slug: string;
  title: string;
  /** Markdown 原文。 */
  body: string;
  published: number;
  show_in_nav: number;
  nav_order: number;
  /** 0 = 所有人可见；否则要求登录且等级 rank >= 该值。 */
  min_class_rank: number;
  author_id: number | null;
  updated_by: number | null;
  created_at: number;
  updated_at: number;
}

export interface RequestVotesTable {
  id: Generated<number>;
  request_id: number;
  user_id: number;
  /** 1 = 支持，-1 = 反对 */
  vote: number;
  created_at: number;
  updated_at: number;
}

export interface UserPreferencesTable {
  id: Generated<number>;
  user_id: number;
  email_review: number;
  email_hnr: number;
  email_invite: number;
  email_social: number;
  email_weekly: number;
  public_seeding: number;
  public_published: number;
  searchable: number;
  /** 是否接受陌生人的私信（1 默认接受）。 */
  accept_pm: Generated<number>;
  updated_at: number;
}

export interface NotificationsTable {
  id: Generated<number>;
  user_id: number;
  kind: string;
  title: string;
  body: string;
  link_url: string | null;
  read_at: number | null;
  created_at: number;
}

export interface TwofaRecoveryCodesTable {
  id: Generated<number>;
  user_id: number;
  code_hash: string;
  used_at: number | null;
  created_at: number;
}

export interface CommentsTable {
  id: Generated<number>;
  torrent_id: number;
  user_id: number;
  /** 非空表示这是对另一条评论的回复；只允许一层。 */
  parent_id: number | null;
  body: string;
  edited_at: number | null;
  edited_by: number | null;
  /** 站务软删除；null 表示未删除。 */
  deleted_at: number | null;
  deleted_by: number | null;
  delete_reason: string | null;
  created_at: number;
}

export interface PmThreadsTable {
  id: Generated<number>;
  /** 规范化的一对：恒有 user_lo < user_hi，保证两人之间只有一条会话。 */
  user_lo: number;
  user_hi: number;
  last_message_at: number;
  last_message_id: number;
  created_at: number;
}

export interface PmMessagesTable {
  id: Generated<number>;
  thread_id: number;
  sender_id: number;
  body: string;
  created_at: number;
}

export interface PmThreadViewsTable {
  id: Generated<number>;
  thread_id: number;
  user_id: number;
  /** 已读游标：本会话中我读到的最大 message id。 */
  last_read_id: number;
  /** 我这边删除的时间；对方仍然可见。 */
  hidden_at: number | null;
  created_at: number;
}

export interface ReportsTable {
  id: Generated<number>;
  reporter_id: number;
  target_type: string;
  target_id: string;
  target_label: string;
  reason: string;
  detail: string | null;
  status: string;
  resolved_by: number | null;
  resolved_at: number | null;
  created_at: number;
}

export interface AnomaliesTable {
  id: Generated<number>;
  user_id: number;
  kind: string;
  severity: string;
  status: string;
  detail_json: string | null;
  resolved_by: number | null;
  resolved_at: number | null;
  created_at: number;
}

export interface AppealsTable {
  id: Generated<number>;
  user_id: number;
  kind: string;
  target_id: string | null;
  reason: string;
  status: string;
  resolved_by: number | null;
  resolved_at: number | null;
  resolution_note: string | null;
  created_at: number;
}

export interface AppealMessagesTable {
  id: Generated<number>;
  appeal_id: number;
  author_id: number;
  body: string;
  created_at: number;
}

export interface AssessmentsTable {
  id: Generated<number>;
  token: string;
  name: string;
  description_markdown: string | null;
  type: string;
  status: string;
  begin_at: number | null;
  end_at: number | null;
  duration_days: number;
  recurring: string;
  filters_json: string;
  requirements_json: string;
  success_reward_json: string;
  failure_penalty_json: string;
  max_participants: number;
  allow_concurrent: number;
  settle_early: number;
  auto_assign: number;
  priority: number;
  created_by: number;
  created_at: number;
  updated_at: number;
}

export interface AssessmentAssignmentsTable {
  id: Generated<number>;
  token: string;
  assessment_id: number;
  user_id: number;
  period_key: string;
  status: string;
  assigned_by: number | null;
  assigned_at: number;
  begin_at: number;
  end_at: number;
  baseline_json: string;
  progress_json: string;
  result_reason: string | null;
  completed_at: number | null;
  reward_applied: number;
  penalty_applied: number;
  created_at: number;
  updated_at: number;
}

export interface AssessmentProgressTable {
  id: Generated<number>;
  assignment_id: number;
  metric: string;
  baseline_value: number;
  current_value: number;
  target_value: number;
  updated_at: number;
}

export interface EmailVerificationsTable {
  id: Generated<number>;
  user_id: number;
  email: string;
  purpose: Generated<"registration" | "email_change">;
  source_email: string | null;
  token_hash: string;
  expires_at: number;
  used_at: number | null;
  created_at: number;
}

export interface PasswordResetsTable {
  id: Generated<number>;
  user_id: number;
  token_hash: string;
  request_ip_hash: string | null;
  expires_at: number;
  used_at: number | null;
  created_at: number;
}

export interface Database {
  account_erasure_policy: { id: number; revision: number; enabled: number; policy_json: string; cursor: number };
  account_erasure_notices: { user_id: number; signature: string; notified_at: number; erase_at: number };
  anonymized_accounts: { user_id: number; anonymized_at: number };
  account_erasure_previews: { token_hash: string; actor_id: number; revision: number; policy_hash: string; expires_at: number };
  lifecycle_mail_settings: { id: number; enabled: number; revision: number };
  lifecycle_mail: { key: string; user_id: number; kind: string; signature: string; subject: string; body: string;
    status: string; attempts: number; next_attempt_at: number; locked_until: number; claim: string | null;
    sent_at: number | null; last_error: string | null; created_at: number };
  inactivity_policy: { id: number; revision: number; enabled: number; policy_json: string; cursor: number };
  inactivity_notices: { user_id: number; signature: string; notified_at: number; disable_at: number; disabled_at: number | null };
  user_warnings: { id: Generated<number>; user_id: number; actor_id: number | null; reason: string; expires_at: number | null; expired_at: number | null; revoked_at: number | null; created_at: number };
  account_lifecycle: { user_id: number; parked_at: number | null; updated_at: number };
  instance_meta: InstanceMetaTable;
  schema_migrations: SchemaMigrationsTable;
  site_settings: SiteSettingsTable;
  audit_logs: AuditLogsTable;
  users: UsersTable;
  sessions: SessionsTable;
  sections: SectionsTable;
  categories: CategoriesTable;
  torrents: TorrentsTable;
  torrent_files: TorrentFilesTable;
  torrent_field_values: TorrentFieldValuesTable;
  tags: TagsTable;
  torrent_tags: TorrentTagsTable;
  promo_events: PromoEventsTable;
  promo_policy: PromoPolicyTable;
  hot_policy: HotPolicyTable;
  tracker_settings: TrackerSettingsTable;
  announce_logs: AnnounceLogsTable;
  tracker_urls: TrackerUrlsTable;
  checkin_policy: CheckinPolicyTable;
  checkin_records: CheckinRecordsTable;
  medals: MedalsTable;
  user_medals: UserMedalsTable;
  medal_policy: MedalPolicyTable;
  favorites: FavoritesTable;
  donations: DonationsTable;
  payment_settings: PaymentSettingsTable;
  friendships: FriendshipsTable;
  user_blocks: UserBlocksTable;
  announcements: AnnouncementsTable;
  snatches: SnatchesTable;
  notifications: NotificationsTable;
  hnr_policies: HnrPoliciesTable;
  hnr_obligations: HnrObligationsTable;
  bonus_ledger: BonusLedgerTable;
  exchange_items: ExchangeItemsTable;
  redemptions: RedemptionsTable;
  invites: InvitesTable;
  requests: RequestsTable;
  request_votes: RequestVotesTable;
  subtitles: SubtitlesTable;
  custom_pages: CustomPagesTable;
  uploads: UploadsTable;
  client_rules: ClientRulesTable;
  speed_tiers: SpeedTiersTable;
  claims: ClaimsTable;
  auto_rules: AutoRulesTable;
  legacy_passwords: LegacyPasswordsTable;
  user_preferences: UserPreferencesTable;
  twofa_recovery_codes: TwofaRecoveryCodesTable;
  comments: CommentsTable;
  pm_threads: PmThreadsTable;
  pm_messages: PmMessagesTable;
  pm_thread_views: PmThreadViewsTable;
  reports: ReportsTable;
  anomalies: AnomaliesTable;
  appeals: AppealsTable;
  appeal_messages: AppealMessagesTable;
  classes: ClassesTable;
  class_recovery_bands: ClassRecoveryBandsTable;
  user_permission_overrides: UserPermissionOverridesTable;
  user_class_history: UserClassHistoryTable;
  class_recalc_runs: ClassRecalcRunsTable;
  user_class_progress: UserClassProgressTable;
  job_leases: JobLeasesTable;
  peers: PeersTable;
  tracker_sessions: TrackerSessionsTable;
  staff_message_jobs: StaffMessageJobsTable;
  assessments: AssessmentsTable;
  assessment_assignments: AssessmentAssignmentsTable;
  assessment_progress: AssessmentProgressTable;
  username_reservations: UsernameReservationsTable;
  username_changes: UsernameChangesTable;
  user_credits: UserCreditsTable;
  password_resets: PasswordResetsTable;
  email_verifications: EmailVerificationsTable;
  registration_guard: { id: number; revision: number };
  download_rule_state: { id: number; draft_markdown: string; draft_revision: number; lock_revision: number; current_version: number; enabled: number };
  download_rule_versions: { version: number; markdown: string; published_at: number; publisher_id: number };
  download_rule_acceptances: { user_id: number; version: number; accepted_at: number };
  login_events: { id: Generated<number>; user_id: number | null; identifier_hash: string; ip: string; user_agent: string; outcome: string; created_at: number };
  login_attempt_locks: { key: string; revision: number; touched_at: number };
}
