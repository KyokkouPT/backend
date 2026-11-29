import type { PaymentWebhookEventPayload } from "@kyokkou/contracts";

/**
 * 支付网关适配器接口。
 *
 * 本项目**不内置任何真实网关**。这里只定义契约与空实现，
 * 日后接入 Stripe / 支付宝 / 微信时，写一个新类实现 `PaymentGateway`，
 * 在 `resolvePaymentGateway` 里按策略返回它即可，其余流程不用改。
 *
 * 设计约束（刻意如此）：
 * 1. `createCheckout` 返回 `null` 而不是抛错 —— 没有网关是**正常状态**
 *    （本项目默认就是人工记账），调用方据此提示"线下转账"。
 * 2. `verifyWebhook` 必须自己做签名校验；返回 `null` 表示校验失败。
 *    调用方拿到 `null` 一律拒绝，绝不"验不过就放行"。
 * 3. 适配器不碰数据库、不写账本。它只负责「翻译外部事件」，
 *    入账逻辑统一在 `lib/donations.ts`，避免每个网关各写一套账。
 */

export type CheckoutInput = {
  donationId: number;
  amountMinor: number;
  currency: string;
  /** 网关回调时原样带回。 */
  returnUrl: string;
  cancelUrl: string;
  note?: string | null;
};

export type CheckoutResult = {
  /** 支付页地址；null 表示无可用网关。 */
  url: string | null;
  /** 网关侧预创建的单号，便于对账。 */
  providerRef?: string;
};

export type WebhookInput = {
  /** 原始请求体（**不要先 JSON.parse**，签名通常基于原始字节）。 */
  rawBody: string;
  headers: Record<string, string | string[] | undefined>;
};

export interface PaymentGateway {
  /** 渠道标识，与 `payment_settings.policy.provider` 对应。 */
  readonly id: string;
  /** 是否可用（配置齐全）。false 时创建意向不返回支付地址。 */
  readonly configured: boolean;
  createCheckout(input: CheckoutInput): Promise<CheckoutResult>;
  /** 校验并翻译回调；签名不通过或格式非法返回 null。 */
  verifyWebhook(input: WebhookInput): Promise<PaymentWebhookEventPayload | null>;
}

/**
 * 空实现：永远"未配置"。
 *
 * 这是当前唯一在用的实现。它让所有支付端点以 501 明确拒绝，
 * 而不是假装成功 —— 假装成功会导致用户以为已付款，账却对不上。
 */
export class DisabledPaymentGateway implements PaymentGateway {
  readonly id: string;
  readonly configured = false;

  constructor(providerId = "manual") {
    this.id = providerId;
  }

  async createCheckout(): Promise<CheckoutResult> {
    return { url: null };
  }

  async verifyWebhook(): Promise<PaymentWebhookEventPayload | null> {
    // 没有网关就没有可信任的签名来源，一律拒绝。
    return null;
  }
}

/**
 * 选择当前生效的网关。
 *
 * 接入真实网关时在这里加分支，例如：
 *   if (policy.provider === "stripe") return new StripeGateway(config);
 * 未识别的 provider 一律回落到空实现，保证不会误放行。
 */
export function resolvePaymentGateway(provider: string): PaymentGateway {
  switch (provider) {
    case "manual":
    case "":
    default:
      return new DisabledPaymentGateway(provider || "manual");
  }
}
