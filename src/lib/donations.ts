import type { DonationItem, DonationStatus, PaymentPolicy } from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { HttpProblem } from "../lib/problem.js";
import { resolvePaymentGateway, type PaymentGateway } from "./payment-gateway.js";

/**
 * 捐赠记录。
 *
 * 关键设计：
 * 1. **金额不用浮点**：`amount_minor` + `amount_scale`，展示时再拼成字符串。
 * 2. **幂等靠 `(provider, provider_ref)` 唯一索引**：网关回调重试不会重复入账。
 * 3. **权益授予与入账分离**：可以只记账不授权（默认），也可以配置自动，
 *    还可以事后补授 —— 退款时只需回收权益，不必改账。
 * 4. 状态流转只走受控函数，不允许外部直接写 status。
 */

export const DEFAULT_PAYMENT_POLICY: PaymentPolicy = {
  enabled: false,
  provider: "manual",
  currency: "CNY",
  amount_scale: 2,
  min_amount_minor: 1000,
  max_amount_minor: 100_000_000,
  auto_grant_donor: false,
  donor_grant_days: 0,
  public_note: "",
};

const SETTINGS_ID = 1;

function parsePolicy(json: string): PaymentPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ...DEFAULT_PAYMENT_POLICY };
  }
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_PAYMENT_POLICY };
  const record = raw as Record<string, unknown>;

  const num = (value: unknown, fallback: number, min: number, max: number) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(value)));
  };
  const str = (value: unknown, fallback: string) =>
    typeof value === "string" && value.length > 0 ? value : fallback;

  const policy: PaymentPolicy = {
    enabled: record.enabled === true,
    provider: str(record.provider, DEFAULT_PAYMENT_POLICY.provider).slice(0, 32),
    currency: str(record.currency, DEFAULT_PAYMENT_POLICY.currency).slice(0, 8),
    amount_scale: num(record.amount_scale, 2, 0, 4),
    min_amount_minor: num(record.min_amount_minor, 1000, 0, Number.MAX_SAFE_INTEGER),
    max_amount_minor: num(record.max_amount_minor, 100_000_000, 0, Number.MAX_SAFE_INTEGER),
    auto_grant_donor: record.auto_grant_donor === true,
    donor_grant_days: num(record.donor_grant_days, 0, 0, 36500),
    public_note: typeof record.public_note === "string" ? record.public_note.slice(0, 4000) : "",
  };

  // 上下限倒置会让任何金额都无法提交，这里纠正为合法区间。
  if (policy.max_amount_minor < policy.min_amount_minor) {
    policy.max_amount_minor = policy.min_amount_minor;
  }
  return policy;
}

export async function loadPaymentPolicy(
  db: Db,
): Promise<{ policy: PaymentPolicy; revision: number }> {
  const row = await db
    .selectFrom("payment_settings")
    .select(["policy_json", "revision"])
    .where("id", "=", SETTINGS_ID)
    .executeTakeFirst();
  if (!row) return { policy: { ...DEFAULT_PAYMENT_POLICY }, revision: 0 };
  return { policy: parsePolicy(row.policy_json), revision: Number(row.revision) };
}

export class PaymentPolicyConflictError extends Error {
  readonly currentRevision: number;
  constructor(currentRevision: number) {
    super("payment policy revision conflict");
    this.name = "PaymentPolicyConflictError";
    this.currentRevision = currentRevision;
  }
}

export async function savePaymentPolicy(
  db: Db,
  patch: Partial<PaymentPolicy>,
  expectedRevision: number,
): Promise<{ policy: PaymentPolicy; revision: number }> {
  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("payment_settings")
      .select(["policy_json", "revision"])
      .where("id", "=", SETTINGS_ID)
      .executeTakeFirst();

    const current = row
      ? { policy: parsePolicy(row.policy_json), revision: Number(row.revision) }
      : { policy: { ...DEFAULT_PAYMENT_POLICY }, revision: 0 };

    if (current.revision !== expectedRevision) {
      throw new PaymentPolicyConflictError(current.revision);
    }

    // 写入时也收敛越界值，不依赖读取时纠偏。
    const next = parsePolicy(JSON.stringify({ ...current.policy, ...patch }));
    const nextRevision = current.revision + 1;

    if (row) {
      await trx
        .updateTable("payment_settings")
        .set({ policy_json: JSON.stringify(next), revision: nextRevision })
        .where("id", "=", SETTINGS_ID)
        .execute();
    } else {
      await trx
        .insertInto("payment_settings")
        .values({ id: SETTINGS_ID, revision: nextRevision, policy_json: JSON.stringify(next) })
        .execute();
    }

    return { policy: next, revision: nextRevision };
  });
}

/* ============================ 金额格式化 ============================ */

/**
 * 把「最小单位整数 + 小数位数」格式化成十进制字符串。
 *
 * 不用浮点除法：10000 / 10^2 在某些值上会出现 99.99999。
 * 这里用整数拼接，保证任何金额都精确。
 */
export function formatAmount(amountMinor: number, scale: number): string {
  const safeScale = Math.min(4, Math.max(0, Math.trunc(scale)));
  const negative = amountMinor < 0;
  const digits = String(Math.abs(Math.trunc(amountMinor)));

  if (safeScale === 0) return `${negative ? "-" : ""}${digits}`;

  const padded = digits.padStart(safeScale + 1, "0");
  const cut = padded.length - safeScale;
  return `${negative ? "-" : ""}${padded.slice(0, cut)}.${padded.slice(cut)}`;
}

/** 库行 → 对外结构。 */
export function toDonationItem(row: {
  id: number;
  status: string;
  provider: string;
  provider_ref: string | null;
  method: string | null;
  currency: string;
  amount_minor: number;
  amount_scale: number;
  note: string | null;
  created_at: number;
  paid_at: number | null;
  donor_granted_at: number | null;
  donor_expires_at: number | null;
}): DonationItem {
  return {
    id: Number(row.id),
    status: row.status as DonationStatus,
    provider: row.provider,
    provider_ref: row.provider_ref,
    method: row.method,
    currency: row.currency,
    amount_minor: Number(row.amount_minor),
    amount_scale: Number(row.amount_scale),
    amount_display: formatAmount(Number(row.amount_minor), Number(row.amount_scale)),
    note: row.note,
    created_at: Number(row.created_at),
    paid_at: row.paid_at === null ? null : Number(row.paid_at),
    donor_granted_at: row.donor_granted_at === null ? null : Number(row.donor_granted_at),
    donor_expires_at: row.donor_expires_at === null ? null : Number(row.donor_expires_at),
  };
}

/* ============================ 创建意向 ============================ */

export type CreatedDonation = {
  donation: DonationItem;
  checkoutUrl: string | null;
};

export async function createDonationIntent(
  db: Db,
  input: {
    userId: number;
    amountMinor: number;
    currency?: string;
    note?: string;
    now?: number;
  },
): Promise<CreatedDonation> {
  const now = input.now ?? Date.now();
  const { policy } = await loadPaymentPolicy(db);

  if (!policy.enabled) {
    throw new HttpProblem(403, "donation_disabled", "捐赠通道未开启");
  }

  const currency = (input.currency ?? policy.currency).toUpperCase();
  if (currency !== policy.currency.toUpperCase()) {
    throw new HttpProblem(400, "invalid_currency", `当前只接受 ${policy.currency}`);
  }
  if (input.amountMinor < policy.min_amount_minor) {
    throw new HttpProblem(400, "amount_too_small", `金额不能低于 ${formatAmount(policy.min_amount_minor, policy.amount_scale)}`);
  }
  if (input.amountMinor > policy.max_amount_minor) {
    throw new HttpProblem(400, "amount_too_large", `金额不能超过 ${formatAmount(policy.max_amount_minor, policy.amount_scale)}`);
  }

  const gateway: PaymentGateway = resolvePaymentGateway(policy.provider);

  await db
    .insertInto("donations")
    .values({
      user_id: input.userId,
      status: "pending",
      provider: policy.provider,
      provider_ref: null,
      method: null,
      currency: policy.currency,
      amount_minor: input.amountMinor,
      amount_scale: policy.amount_scale,
      note: input.note?.trim() || null,
      created_at: now,
      updated_at: now,
      paid_at: null,
      reviewed_by: null,
      donor_granted_at: null,
      donor_expires_at: null,
    })
    .execute();

  const row = await db
    .selectFrom("donations")
    .selectAll()
    .where("user_id", "=", input.userId)
    .orderBy("id", "desc")
    .executeTakeFirstOrThrow();

  // 网关未接入时 checkout 为 null：前端据此提示"线下转账/联系运营"，
  // 不当作错误，因为人工记账是正常路径。
  const checkout = await gateway.createCheckout({
    donationId: Number(row.id),
    amountMinor: input.amountMinor,
    currency: policy.currency,
    returnUrl: "/me/donations",
    cancelUrl: "/me/donations",
    note: input.note ?? null,
  });

  return { donation: toDonationItem(row), checkoutUrl: checkout.url };
}

/* ============================ 查询 ============================ */

export async function listUserDonations(
  db: Db,
  userId: number,
  limit = 20,
): Promise<DonationItem[]> {
  const rows = await db
    .selectFrom("donations")
    .selectAll()
    .where("user_id", "=", userId)
    .orderBy("id", "desc")
    .limit(Math.min(100, Math.max(1, limit)))
    .execute();
  return rows.map(toDonationItem);
}

export async function listStaffDonations(
  db: Db,
  options: { status?: string; limit?: number } = {},
): Promise<{
  items: (DonationItem & { user_id: number; username: string; reviewed_by_name: string | null })[];
  total: number;
  pendingCount: number;
}> {
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));

  let builder = db
    .selectFrom("donations as d")
    .innerJoin("users as u", "u.id", "d.user_id")
    .leftJoin("users as r", "r.id", "d.reviewed_by")
    .selectAll("d")
    .select(["u.username as username", "r.username as reviewed_by_name"])
    .orderBy("d.id", "desc")
    .limit(limit);

  if (options.status) {
    builder = builder.where("d.status", "=", options.status);
  }

  const rows = await builder.execute();

  const [totalRow, pendingRow] = await Promise.all([
    db.selectFrom("donations").select((eb) => eb.fn.countAll<number>().as("count")).executeTakeFirst(),
    db
      .selectFrom("donations")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("status", "=", "pending")
      .executeTakeFirst(),
  ]);

  return {
    // 字段名必须与契约一致（snake_case）；这里曾是 camelCase 导致
    // zod 校验失败返回 500，而空列表用例掩盖了它 —— 已补带数据的用例。
    items: rows.map((row) => ({
      ...toDonationItem(row),
      user_id: Number(row.user_id),
      username: row.username,
      reviewed_by_name: row.reviewed_by_name ?? null,
    })),
    total: Number(totalRow?.count ?? 0),
    pendingCount: Number(pendingRow?.count ?? 0),
  };
}

/* ============================ 状态流转 ============================ */

/**
 * 授予捐赠者权益。
 *
 * 写 `user_permission_overrides`（grant + 可选 expires_at），
 * 与站内其它权限覆盖同一套机制 —— 不引入第二套"捐赠者"标记，
 * 避免权限计算出现两个来源。
 *
 * 幂等：已有未过期的 grant 时只延长到期时间，不插重复行。
 */
export async function grantDonorBenefit(
  db: Db,
  input: { userId: number; days: number; actorId: number | null; now?: number },
): Promise<{ expiresAt: number | null }> {
  const now = input.now ?? Date.now();
  const expiresAt = input.days > 0 ? now + input.days * 86_400_000 : null;

  const existing = await db
    .selectFrom("user_permission_overrides")
    .select(["id", "expires_at"])
    .where("user_id", "=", input.userId)
    .where("permission", "=", "user.donor")
    .where("effect", "=", "grant")
    .executeTakeFirst();

  if (existing) {
    // 永久（null）优先保留；否则取较晚的到期时间。
    let next: number | null = expiresAt;
    if (existing.expires_at === null) next = null;
    else if (expiresAt !== null) next = Math.max(Number(existing.expires_at), expiresAt);

    await db
      .updateTable("user_permission_overrides")
      .set({ expires_at: next, actor_id: input.actorId })
      .where("id", "=", existing.id)
      .execute();
    return { expiresAt: next };
  }

  await db
    .insertInto("user_permission_overrides")
    .values({
      user_id: input.userId,
      permission: "user.donor",
      effect: "grant",
      expires_at: expiresAt,
      actor_id: input.actorId,
      created_at: now,
    })
    .execute();

  return { expiresAt };
}

/** 回收捐赠者权益（退款/拒付时用）。 */
export async function revokeDonorBenefit(
  db: Db,
  input: { userId: number; actorId: number | null; now?: number },
): Promise<boolean> {
  const result = await db
    .deleteFrom("user_permission_overrides")
    .where("user_id", "=", input.userId)
    .where("permission", "=", "user.donor")
    .where("effect", "=", "grant")
    .executeTakeFirst();
  return Number(result?.numDeletedRows ?? 0) > 0;
}

export type MarkPaidResult = {
  donation: DonationItem;
  duplicate: boolean;
  donorGranted: boolean;
};

/**
 * 把捐赠标记为已付款。
 *
 * 幂等：
 * - 同一条记录已 `paid` → 直接返回，不重复写账、不重复授权。
 * - 外部单号已存在 → 视为重复回调。
 *
 * `grantDonor` 为 undefined 时按策略 `auto_grant_donor` 决定。
 */
export async function markDonationPaid(
  db: Db,
  input: {
    donationId: number;
    actorId: number | null;
    providerRef?: string;
    method?: string;
    amountMinor?: number;
    note?: string;
    grantDonor?: boolean;
    now?: number;
  },
): Promise<MarkPaidResult> {
  const now = input.now ?? Date.now();
  const { policy } = await loadPaymentPolicy(db);

  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("donations")
      .selectAll()
      .where("id", "=", input.donationId)
      .executeTakeFirst();
    if (!row) throw new HttpProblem(404, "donation_not_found", "捐赠记录不存在");

    if (row.status === "paid") {
      // 已付款：幂等返回，绝不重复授权。
      return { donation: toDonationItem(row), duplicate: true, donorGranted: row.donor_granted_at !== null };
    }
    if (row.status === "cancelled") {
      throw new HttpProblem(409, "donation_cancelled", "该记录已取消，不能标记为已付款");
    }

    if (input.providerRef) {
      const clash = await trx
        .selectFrom("donations")
        .select("id")
        .where("provider", "=", row.provider)
        .where("provider_ref", "=", input.providerRef)
        .where("id", "!=", row.id)
        .executeTakeFirst();
      if (clash) {
        throw new HttpProblem(409, "provider_ref_exists", "该支付单号已被其它记录使用");
      }
    }

    const amountMinor = input.amountMinor ?? Number(row.amount_minor);

    await trx
      .updateTable("donations")
      .set({
        status: "paid",
        provider_ref: input.providerRef ?? row.provider_ref,
        method: input.method ?? row.method,
        amount_minor: amountMinor,
        note: input.note !== undefined ? input.note.trim() || null : row.note,
        paid_at: now,
        reviewed_by: input.actorId,
        updated_at: now,
      })
      .where("id", "=", row.id)
      .execute();

    // 权益：显式传参优先，否则按策略。
    const shouldGrant = input.grantDonor ?? policy.auto_grant_donor;
    let donorGranted = false;
    let donorExpiresAt: number | null = null;

    if (shouldGrant) {
      const granted = await grantDonorBenefit(trx as unknown as Db, {
        userId: Number(row.user_id),
        days: policy.donor_grant_days,
        actorId: input.actorId,
        now,
      });
      donorGranted = true;
      donorExpiresAt = granted.expiresAt;

      await trx
        .updateTable("donations")
        .set({ donor_granted_at: now, donor_expires_at: donorExpiresAt })
        .where("id", "=", row.id)
        .execute();
    }

    const updated = await trx
      .selectFrom("donations")
      .selectAll()
      .where("id", "=", row.id)
      .executeTakeFirstOrThrow();

    return { donation: toDonationItem(updated), duplicate: false, donorGranted };
  });
}

export async function cancelDonation(
  db: Db,
  input: { donationId: number; actorId: number | null; reason?: string; now?: number },
): Promise<DonationItem> {
  const now = input.now ?? Date.now();

  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom("donations")
      .selectAll()
      .where("id", "=", input.donationId)
      .executeTakeFirst();
    if (!row) throw new HttpProblem(404, "donation_not_found", "捐赠记录不存在");
    if (row.status === "paid") {
      throw new HttpProblem(409, "donation_paid", "已付款记录不能取消；如需处理请标记退款");
    }
    if (row.status === "cancelled") {
      return toDonationItem(row);
    }

    await trx
      .updateTable("donations")
      .set({
        status: "cancelled",
        note: input.reason ? `${row.note ? `${row.note} / ` : ""}取消原因：${input.reason.trim()}` : row.note,
        reviewed_by: input.actorId,
        updated_at: now,
      })
      .where("id", "=", row.id)
      .execute();

    const updated = await trx
      .selectFrom("donations")
      .selectAll()
      .where("id", "=", row.id)
      .executeTakeFirstOrThrow();
    return toDonationItem(updated);
  });
}
