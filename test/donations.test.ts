import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_PREFIX } from "@kyokkou/contracts";
import {
  DEFAULT_PAYMENT_POLICY,
  PaymentPolicyConflictError,
  cancelDonation,
  createDonationIntent,
  formatAmount,
  grantDonorBenefit,
  loadPaymentPolicy,
  markDonationPaid,
  revokeDonorBenefit,
  savePaymentPolicy,
} from "../src/lib/donations.js";
import { DisabledPaymentGateway, resolvePaymentGateway } from "../src/lib/payment-gateway.js";
import { createTestContext, login, TEST_PASSWORD, type LoggedIn, type TestContext } from "./helpers.js";

/**
 * E5-a · 捐赠记录与支付网关接口（骨架）。
 *
 * 重点：
 * 1. 金额用整数 + 小数位，格式化不失精度；
 * 2. 网关未接入时一切支付端点明确拒绝（501），不假装成功；
 * 3. 入账幂等：同一记录/同一外部单号不会重复入账、重复授权；
 * 4. 权益授予走 user_permission_overrides，与站内权限同一套机制。
 */

let ctx: TestContext;
let admin: LoggedIn;
let user: LoggedIn;

function headers(session: LoggedIn): Record<string, string> {
  return { cookie: session.cookieHeader, "x-csrf-token": session.csrfToken };
}

async function enableDonations(patch: Record<string, unknown> = {}): Promise<void> {
  const current = await loadPaymentPolicy(ctx.db);
  await savePaymentPolicy(
    ctx.db,
    { enabled: true, ...patch } as never,
    current.revision,
  );
}

async function disableDonations(): Promise<void> {
  const current = await loadPaymentPolicy(ctx.db);
  await savePaymentPolicy(ctx.db, { enabled: false }, current.revision);
}

/**
 * 把策略整体重置为默认值。
 *
 * 只关 enabled 不够：前面的用例可能改过 amount_scale / 上下限，
 * 残留会污染后面的金额断言（已踩过：期望 100.00 得到 1.0000）。
 */
async function resetPaymentPolicy(): Promise<void> {
  const current = await loadPaymentPolicy(ctx.db);
  await savePaymentPolicy(ctx.db, { ...DEFAULT_PAYMENT_POLICY }, current.revision);
}

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await login(ctx.app, "lightbringer");
  user = await login(ctx.app, "axue", TEST_PASSWORD);
});

beforeEach(async () => {
  await ctx.db.deleteFrom("donations").execute();
  await ctx.db
    .deleteFrom("user_permission_overrides")
    .where("user_id", "=", user.userId)
    .where("permission", "=", "user.donor")
    .execute();
  await resetPaymentPolicy();
});

afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});

describe("金额格式化", () => {
  it("按小数位精确拼接，不经过浮点", () => {
    expect(formatAmount(10000, 2)).toBe("100.00");
    expect(formatAmount(1, 2)).toBe("0.01");
    expect(formatAmount(0, 2)).toBe("0.00");
    expect(formatAmount(1000, 0)).toBe("1000");
    expect(formatAmount(123456, 3)).toBe("123.456");
    // 典型浮点误差案例：0.1 + 0.2
    expect(formatAmount(10, 2)).toBe("0.10");
    expect(formatAmount(20, 2)).toBe("0.20");
    expect(formatAmount(-10000, 2)).toBe("-100.00");
  });
});

describe("网关适配器", () => {
  it("未接入时 configured=false、不下发支付地址、拒绝一切回调", async () => {
    const gateway = resolvePaymentGateway("manual");
    expect(gateway).toBeInstanceOf(DisabledPaymentGateway);
    expect(gateway.configured).toBe(false);

    const checkout = await gateway.createCheckout({
      donationId: 1,
      amountMinor: 1000,
      currency: "CNY",
      returnUrl: "/a",
      cancelUrl: "/b",
    });
    expect(checkout.url).toBeNull();

    // 没有可信任签名来源时必须返回 null（调用方据此拒绝）
    expect(
      await gateway.verifyWebhook({ rawBody: "{}", headers: { "x-signature": "forged" } }),
    ).toBeNull();
  });

  it("未知 provider 回落到空实现，不会误放行", () => {
    const gateway = resolvePaymentGateway("some-unknown-gateway");
    expect(gateway.configured).toBe(false);
  });
});

describe("支付策略", () => {
  it("默认关闭，金额上下限合法", async () => {
    const loaded = await loadPaymentPolicy(ctx.db);
    expect(loaded.policy.enabled).toBe(false);
    expect(loaded.policy.provider).toBe("manual");
    expect(loaded.policy.auto_grant_donor).toBe(false);
    expect(loaded.policy.max_amount_minor).toBeGreaterThanOrEqual(loaded.policy.min_amount_minor);
  });

  it("递增 revision、旧 revision 冲突、越界收敛", async () => {
    const before = await loadPaymentPolicy(ctx.db);
    const saved = await savePaymentPolicy(ctx.db, { amount_scale: 9 }, before.revision);
    expect(saved.policy.amount_scale).toBe(4);

    await expect(
      savePaymentPolicy(ctx.db, { currency: "USD" }, before.revision),
    ).rejects.toBeInstanceOf(PaymentPolicyConflictError);
  });

  it("上下限倒置时纠正为合法区间", async () => {
    const before = await loadPaymentPolicy(ctx.db);
    const saved = await savePaymentPolicy(
      ctx.db,
      { min_amount_minor: 50000, max_amount_minor: 100 },
      before.revision,
    );
    expect(saved.policy.max_amount_minor).toBeGreaterThanOrEqual(saved.policy.min_amount_minor);
  });
});

describe("创建捐赠意向", () => {
  it("捐赠关闭时拒绝", async () => {
    await expect(
      createDonationIntent(ctx.db, { userId: user.userId, amountMinor: 10000 }),
    ).rejects.toMatchObject({ code: "donation_disabled" });
  });

  it("金额低于下限 / 高于上限 / 币种不符都被拒", async () => {
    await enableDonations({ min_amount_minor: 1000, max_amount_minor: 100000 });

    await expect(
      createDonationIntent(ctx.db, { userId: user.userId, amountMinor: 100 }),
    ).rejects.toMatchObject({ code: "amount_too_small" });

    await expect(
      createDonationIntent(ctx.db, { userId: user.userId, amountMinor: 200000 }),
    ).rejects.toMatchObject({ code: "amount_too_large" });

    await expect(
      createDonationIntent(ctx.db, { userId: user.userId, amountMinor: 5000, currency: "USD" }),
    ).rejects.toMatchObject({ code: "invalid_currency" });
  });

  it("正常创建为 pending，未接入网关时 checkout 为 null", async () => {
    await enableDonations();
    const result = await createDonationIntent(ctx.db, {
      userId: user.userId,
      amountMinor: 10000,
      note: "希望支持一下",
    });

    expect(result.donation.status).toBe("pending");
    expect(result.donation.amount_minor).toBe(10000);
    expect(result.donation.amount_display).toBe("100.00");
    expect(result.donation.currency).toBe("CNY");
    expect(result.checkoutUrl).toBeNull();
  });
});

describe("入账与幂等", () => {
  it("标记已付写 paid_at/reviewed_by，二次调用幂等不重复授权", async () => {
    await enableDonations();
    const { donation } = await createDonationIntent(ctx.db, {
      userId: user.userId,
      amountMinor: 10000,
    });

    const first = await markDonationPaid(ctx.db, {
      donationId: donation.id,
      actorId: admin.userId,
      method: "银行转账",
      grantDonor: true,
    });
    expect(first.duplicate).toBe(false);
    expect(first.donorGranted).toBe(true);
    expect(first.donation.status).toBe("paid");
    expect(first.donation.paid_at).not.toBeNull();

    const row = await ctx.db
      .selectFrom("donations")
      .select(["reviewed_by", "method"])
      .where("id", "=", donation.id)
      .executeTakeFirstOrThrow();
    expect(Number(row.reviewed_by)).toBe(admin.userId);
    expect(row.method).toBe("银行转账");

    // 二次调用：幂等，不重复写授权
    const second = await markDonationPaid(ctx.db, {
      donationId: donation.id,
      actorId: admin.userId,
      grantDonor: true,
    });
    expect(second.duplicate).toBe(true);

    const overrides = await ctx.db
      .selectFrom("user_permission_overrides")
      .select("id")
      .where("user_id", "=", user.userId)
      .where("permission", "=", "user.donor")
      .execute();
    expect(overrides).toHaveLength(1);
  });

  it("同一外部单号重复入账被拒", async () => {
    await enableDonations();
    const a = await createDonationIntent(ctx.db, { userId: user.userId, amountMinor: 10000 });
    const b = await createDonationIntent(ctx.db, { userId: user.userId, amountMinor: 20000 });

    await markDonationPaid(ctx.db, { donationId: a.donation.id, actorId: admin.userId, providerRef: "TX-1" });

    await expect(
      markDonationPaid(ctx.db, { donationId: b.donation.id, actorId: admin.userId, providerRef: "TX-1" }),
    ).rejects.toMatchObject({ code: "provider_ref_exists" });
  });

  it("已取消的记录不能标记已付；已付不能取消", async () => {
    await enableDonations();
    const { donation } = await createDonationIntent(ctx.db, { userId: user.userId, amountMinor: 10000 });

    await cancelDonation(ctx.db, { donationId: donation.id, actorId: admin.userId, reason: "用户撤回" });
    await expect(
      markDonationPaid(ctx.db, { donationId: donation.id, actorId: admin.userId }),
    ).rejects.toMatchObject({ code: "donation_cancelled" });

    const second = await createDonationIntent(ctx.db, { userId: user.userId, amountMinor: 10000 });
    await markDonationPaid(ctx.db, { donationId: second.donation.id, actorId: admin.userId });
    await expect(
      cancelDonation(ctx.db, { donationId: second.donation.id, actorId: admin.userId }),
    ).rejects.toMatchObject({ code: "donation_paid" });
  });
});

describe("捐赠者权益", () => {
  it("永久授予后重复授予保持永久", async () => {
    const first = await grantDonorBenefit(ctx.db, { userId: user.userId, days: 0, actorId: admin.userId });
    expect(first.expiresAt).toBeNull();

    const second = await grantDonorBenefit(ctx.db, { userId: user.userId, days: 30, actorId: admin.userId });
    // 永久不会被限期覆盖
    expect(second.expiresAt).toBeNull();
  });

  it("限期授予取较晚到期时间", async () => {
    const now = Date.now();
    const first = await grantDonorBenefit(ctx.db, {
      userId: user.userId,
      days: 30,
      actorId: admin.userId,
      now,
    });
    const second = await grantDonorBenefit(ctx.db, {
      userId: user.userId,
      days: 60,
      actorId: admin.userId,
      now,
    });
    expect(Number(second.expiresAt)).toBeGreaterThan(Number(first.expiresAt));
  });

  it("撤销后权限覆盖被删除", async () => {
    await grantDonorBenefit(ctx.db, { userId: user.userId, days: 0, actorId: admin.userId });
    expect(await revokeDonorBenefit(ctx.db, { userId: user.userId, actorId: admin.userId })).toBe(true);
    // 再撤一次返回 false，不报错
    expect(await revokeDonorBenefit(ctx.db, { userId: user.userId, actorId: admin.userId })).toBe(false);
  });
});

describe("接口", () => {
  it("用户侧创建意向、列表；未登录 401", async () => {
    await enableDonations();

    const anon = await ctx.app.inject({ method: "GET", url: `${API_PREFIX}/me/donations` });
    expect(anon.statusCode).toBe(401);

    const created = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/donations`,
      headers: headers(user),
      payload: { amount_minor: 10000, note: "试试" },
    });
    expect(created.statusCode).toBe(200);
    const body = created.json() as { checkout_url: string | null; donation: { status: string } };
    expect(body.checkout_url).toBeNull();
    expect(body.donation.status).toBe("pending");

    const list = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/me/donations`,
      headers: headers(user),
    });
    expect(list.statusCode).toBe(200);
    const listBody = list.json() as {
      items: unknown[];
      policy: { enabled: boolean };
      gateway: { configured: boolean; message: string };
    };
    expect(listBody.items).toHaveLength(1);
    expect(listBody.policy.enabled).toBe(true);
    expect(listBody.gateway.configured).toBe(false);
    expect(listBody.gateway.message).toContain("人工记账");
  });

  it("缺 CSRF 被拒", async () => {
    await enableDonations();
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/me/donations`,
      headers: { cookie: user.cookieHeader },
      payload: { amount_minor: 10000 },
    });
    expect(res.statusCode).toBe(403);
  });

  it("站务端点需要 settings 权限", async () => {
    const forbidden = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/donations`,
      headers: headers(user),
    });
    expect(forbidden.statusCode).toBe(403);

    const ok = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/donations`,
      headers: headers(admin),
    });
    expect(ok.statusCode).toBe(200);
  });

  it("站务标记已付 + 授予权益 + 撤销权益", async () => {
    await enableDonations();
    const { donation } = await createDonationIntent(ctx.db, {
      userId: user.userId,
      amountMinor: 10000,
    });

    const paid = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/donations/${String(donation.id)}/mark-paid`,
      headers: headers(admin),
      payload: { method: "支付宝", provider_ref: "TX-API-1", grant_donor: false },
    });
    expect(paid.statusCode).toBe(200);
    const paidBody = paid.json() as { donor_granted: boolean; duplicate: boolean };
    expect(paidBody.donor_granted).toBe(false);
    expect(paidBody.duplicate).toBe(false);

    const granted = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/donations/${String(donation.id)}/grant-donor`,
      headers: headers(admin),
      payload: { days: 30 },
    });
    expect(granted.statusCode).toBe(200);

    const override = await ctx.db
      .selectFrom("user_permission_overrides")
      .select(["effect", "expires_at"])
      .where("user_id", "=", user.userId)
      .where("permission", "=", "user.donor")
      .executeTakeFirstOrThrow();
    expect(override.effect).toBe("grant");
    expect(override.expires_at).not.toBeNull();

    const revoked = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/donations/${String(donation.id)}/revoke-donor`,
      headers: headers(admin),
      payload: {},
    });
    expect(revoked.statusCode).toBe(200);

    const gone = await ctx.db
      .selectFrom("user_permission_overrides")
      .select("id")
      .where("user_id", "=", user.userId)
      .where("permission", "=", "user.donor")
      .execute();
    expect(gone).toHaveLength(0);
  });

  it("站务列表带出用户信息（snake_case 与契约一致）", async () => {
    await enableDonations();
    await createDonationIntent(ctx.db, { userId: user.userId, amountMinor: 10000, note: "列表校验" });

    const res = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/donations`,
      headers: headers(admin),
    });
    // 这条用例是为了防止「字段名与契约不一致」这类只在有数据时才暴露的问题
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: {
        id: number;
        user_id: number;
        username: string;
        reviewed_by_name: string | null;
        amount_display: string;
        note: string | null;
      }[];
      total: number;
      pending_count: number;
    };
    expect(body.items).toHaveLength(1);
    expect(body.items[0]!.user_id).toBe(user.userId);
    expect(body.items[0]!.username).toBe("axue");
    expect(body.items[0]!.amount_display).toBe("100.00");
    expect(body.items[0]!.note).toBe("列表校验");
    expect(body.items[0]!.reviewed_by_name).toBeNull();
    expect(body.pending_count).toBe(1);

    // 按状态筛选
    const filtered = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/donations?status=paid`,
      headers: headers(admin),
    });
    expect((filtered.json() as { items: unknown[] }).items).toHaveLength(0);
  });

  it("未付款的捐赠不能授予权益", async () => {
    await enableDonations();
    const { donation } = await createDonationIntent(ctx.db, {
      userId: user.userId,
      amountMinor: 10000,
    });

    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/staff/donations/${String(donation.id)}/grant-donor`,
      headers: headers(admin),
      payload: {},
    });
    expect(res.statusCode).toBe(409);
    expect((res.json() as { code: string }).code).toBe("donation_not_paid");
  });

  it("支付回调在未接入网关时返回 501，不假装成功", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `${API_PREFIX}/payments/webhook`,
      payload: { provider_ref: "TX-X", status: "paid", amount_minor: 10000, currency: "CNY" },
    });
    expect(res.statusCode).toBe(501);
    expect((res.json() as { code: string }).code).toBe("payment_not_configured");
  });

  it("策略接口带乐观锁", async () => {
    const read = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/payment-settings`,
      headers: headers(admin),
    });
    expect(read.statusCode).toBe(200);
    const body = read.json() as { revision: number };

    const saved = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/payment-settings`,
      headers: headers(admin),
      payload: { min_amount_minor: 2000, revision: body.revision },
    });
    expect(saved.statusCode).toBe(200);
    const savedBody = saved.json() as { policy: { min_amount_minor: number }; revision: number };
    expect(savedBody.policy.min_amount_minor).toBe(2000);

    const stale = await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/payment-settings`,
      headers: headers(admin),
      payload: { min_amount_minor: 3000, revision: body.revision },
    });
    expect(stale.statusCode).toBe(409);

    // 复位
    const current = await ctx.app.inject({
      method: "GET",
      url: `${API_PREFIX}/staff/payment-settings`,
      headers: headers(admin),
    });
    const currentBody = current.json() as { revision: number };
    await ctx.app.inject({
      method: "PUT",
      url: `${API_PREFIX}/staff/payment-settings`,
      headers: headers(admin),
      payload: { min_amount_minor: 1000, revision: currentBody.revision },
    });
  });
});

describe("默认策略常量", () => {
  it("默认不开自动授予，避免退款后权益难回收", () => {
    expect(DEFAULT_PAYMENT_POLICY.auto_grant_donor).toBe(false);
    expect(DEFAULT_PAYMENT_POLICY.enabled).toBe(false);
    expect(DEFAULT_PAYMENT_POLICY.provider).toBe("manual");
  });
});
