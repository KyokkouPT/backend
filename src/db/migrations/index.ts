import type { Migration } from "./types.js";
import { migration001 } from "./001_init.js";
import { migration002 } from "./002_notifications.js";
import { migration003 } from "./003_tracker.js";
import { migration004 } from "./004_economy.js";
import { migration005 } from "./005_community.js";
import { migration006 } from "./006_twofa.js";
import { migration007 } from "./007_moderation.js";
import { migration008 } from "./008_classes.js";
import { migration009 } from "./009_class_simulator.js";
import { migration010 } from "./010_raw_traffic.js";
import { migration011 } from "./011_bonus_formula.js";
import { migration012 } from "./012_scheduler_leases.js";
import { migration013 } from "./013_tracker_peers.js";
import { migration014 } from "./014_username_rules.js";
import { migration015 } from "./015_username_permission_cleanup.js";
import { migration016 } from "./016_bonus_shop.js";
import { migration017 } from "./017_invite_email.js";
import { migration018 } from "./018_invite_username.js";
import { migration019 } from "./019_invite_code_case.js";
import { migration020 } from "./020_tracker_sessions.js";
import { migration021 } from "./021_staff_message_jobs.js";
import { migration022 } from "./022_assessments.js";
import { migration023 } from "./023_assessment_auto.js";
import { migration024 } from "./024_seed_points.js";
import { migration025 } from "./025_staff_operations.js";
import { migration026 } from "./026_leechwarn_recovery.js";
import { migration027 } from "./027_class_reward_once.js";
import { migration028 } from "./028_class_recovery_bands.js";
import { migration029 } from "./029_password_resets.js";
import { migration030 } from "./030_email_verification.js";
import { migration031 } from "./031_email_verification_purpose.js";
import { migration032 } from "./032_registration_controls.js";
import { migration033 } from "./033_download_rules.js";
import { migration034 } from "./034_login_security.js";
import { migration035 } from "./035_account_parking.js";
import { migration036 } from "./036_user_warnings.js";
import { migration037 } from "./037_account_inactivity.js";
import { migration038 } from "./038_lifecycle_mail.js";
import { migration039 } from "./039_account_anonymization.js";
import { migration040 } from "./040_torrent_field_numbers.js";
import { migration041 } from "./041_promo_policy.js";
import { migration042 } from "./042_torrent_pin_anonymous.js";
import { migration043 } from "./043_torrent_hot.js";
import { migration044 } from "./044_tracker_observability.js";
import { migration045 } from "./045_checkin.js";
import { migration046 } from "./046_medals.js";
import { migration047 } from "./047_favorites.js";
import { migration048 } from "./048_donations.js";
import { migration049 } from "./049_friends_blocks.js";
import { migration050 } from "./050_hnr_pardon.js";
import { migration051 } from "./051_user_rainbow.js";
import { migration052 } from "./052_comments.js";
import { migration053 } from "./053_private_messages.js";
import { migration054 } from "./054_request_votes.js";
import { migration055 } from "./055_backfill_request_vote.js";
import { migration056 } from "./056_subtitles.js";
import { migration057 } from "./057_torrent_blob_longblob.js";
import { migration058 } from "./058_custom_pages.js";
import { migration059 } from "./059_uploads.js";
import { migration060 } from "./060_client_rules.js";
import { migration061 } from "./061_speed_tiers.js";
import { migration062 } from "./062_claims.js";
import { migration063 } from "./063_legacy_passwords.js";
import { migration064 } from "./064_hnr_ratio_requirement.js";
import { migration065 } from "./065_hnr_void_rearm.js";
import { migration066 } from "./066_hnr_torrent_switch.js";

/** 有序迁移清单；新增迁移只追加，不改历史版本。 */
export const migrations: Migration[] = [
  migration001,
  migration002,
  migration003,
  migration004,
  migration005,
  migration006,
  migration007,
  migration008,
  migration009,
  migration010,
  migration011,
  migration012,
  migration013,
  migration014,
  migration015,
  migration016,
  migration017,
  migration018,
  migration019,
  migration020,
  migration021,
  migration022,
  migration023,
  migration024,
  migration025,
  migration026,
  migration027,
  migration028,
  migration029,
  migration030,
  migration031,
  migration032,
  migration033,
  migration034,
  migration035,
  migration036,
  migration037,
  migration038,
  migration039,
  migration040,
  migration041,
  migration042,
  migration043,
  migration044,
  migration045,
  migration046,
  migration047,
  migration048,
  migration049,
  migration050,
  migration051,
  migration052,
  migration053,
  migration054,
  migration055,
  migration056,
  migration057,
  migration058,
  migration059,
  migration060,
  migration061,
  migration062,
  migration063,
  migration064,
  migration065,
  migration066,
];

export const LATEST_SCHEMA_VERSION = migrations.reduce(
  (max, migration) => Math.max(max, migration.version),
  0,
);
