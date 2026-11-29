import type { FastifyPluginAsync } from "fastify";
import {
  API_PREFIX,
  PERMISSIONS,
  cancelDonationBody,
  createDonationBody,
  createDonationResponse,
  donationListResponse,
  grantDonorBody,
  markDonationPaidBody,
  paymentGatewayStatus,
  paymentPolicyResponse,
  paymentWebhookResult,
  staffDonationListResponse,
  updatePaymentPolicyBody,
  type PaymentWebhookEventPayload,
} from "@kyokkou/contracts";
import type { Db } from "../db/db.js";
import { assertCsrf, requireAuth } from "../auth/csrf.js";
import { HttpProblem, notFound } from "../lib/problem.js";
import { parseOrThrow } from "../lib/validate.js";
import {
  PaymentPolicyConflictError,
  cancelDonation,
  createDonationIntent,
  grantDonorBenefit,
  listStaffDonations,
  listUserDonations,
  loadPaymentPolicy,
  markDonationPaid,
  revokeDonorBenefit,
  savePaymentPolicy,
  toDonationItem,
} from "../lib/donations.js";
import { resolvePaymentGateway } from "../lib/payment-gateway.js";

/**
 * 捐赠与支付网关接口。
 *
 * 本项目**没有内置真实网关**。`provider` 默认 `manual`（人工记账），
 * 此时 `/payments/webhook` 返回 501，`createCheckout` 返回 null，
 * 用户看到的是"线下转账/联系运营"，不是错误页。
 *
 * 日后接入网关只需：
 * 1. 写一个类实现 `PaymentGateway`；
 * 2. 在 `resolvePaymentGateway` 加分支；
 * 3. 无需改动本文件其余逻辑。
 */
export function donationRoutes(deps: { db: Db }): FastifyPluginAsync {
  return async (app) => {
    const { db } = deps;

    function requireSettings(request: Parameters<typeof requireAuth>[0]) {
      const auth = requireAuth(request);
      if (!auth.permissions.includes(PERMISSIONS.staffSettings)) {
        throw new HttpProblem(403, "forbidden", "没有权限");
      }
      return auth;
    }

    /** 当前网关状态：configured 与「捐赠功能是否开启」是两件不同的事。 */
    async function gatewayStatus(): Promise<ReturnType<typeof paymentGatewayStatus.parse>> {
      const { policy } = await loadPaymentPolicy(db);
      const gateway = resolvePaymentGateway(policy.provider);
      return paymentGatewayStatus.parse({
        configured: gateway.configured,
        provider: gateway.id,
        message: gateway.configured
          ? "已接入支付网关"
          : "当前为人工记账：用户提交意向后由运营线下收款并手动确认",
      });
    }

    /* ---------------- 用户侧 ---------------- */

    app.get(`${API_PREFIX}/me/donations`, async (request) => {
      const auth = requireAuth(request);
      const [{ policy }, items, gateway] = await Promise.all([
        loadPaymentPolicy(db),
        listUserDonations(db, Number(auth.user.id)),
        gatewayStatus(),
      ]);
      return donationListResponse.parse({ items, policy, gateway });
    });

    app.post(`${API_PREFIX}/me/donations`, async (request) => {
      const auth = requireAuth(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(createDonationBody, request.body ?? {});

      const result = await createDonationIntent(db, {
        userId: Number(auth.user.id),
        amountMinor: body.amount_minor,
        ...(body.currency !== undefined ? { currency: body.currency } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
      });

      return createDonationResponse.parse({
        donation: result.donation,
        checkout_url: result.checkoutUrl,
      });
    });

    /* ---------------- 站务：策略 ---------------- */

    app.get(`${API_PREFIX}/staff/payment-settings`, async (request) => {
      requireSettings(request);
      const { policy, revision } = await loadPaymentPolicy(db);
      return paymentPolicyResponse.parse({ policy, revision });
    });

    app.put(`${API_PREFIX}/staff/payment-settings`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const body = parseOrThrow(updatePaymentPolicyBody, request.body ?? {});
      const { revision, ...patch } = body;

      try {
        const saved = await savePaymentPolicy(db, patch, revision);
        await db
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "payment_policy.update",
            target_type: "payment_settings",
            target_id: "1",
            detail_json: JSON.stringify({ changed: Object.keys(patch), revision: saved.revision }),
            ip: request.ip,
            created_at: Date.now(),
          })
          .execute();
        return paymentPolicyResponse.parse({ policy: saved.policy, revision: saved.revision });
      } catch (error) {
        if (error instanceof PaymentPolicyConflictError) {
          throw new HttpProblem(409, "revision_conflict", "策略已被其他管理员修改，请刷新后重试");
        }
        throw error;
      }
    });

    /* ---------------- 站务：捐赠记录 ---------------- */

    app.get(`${API_PREFIX}/staff/donations`, async (request) => {
      requireSettings(request);
      const query = request.query as Record<string, unknown>;
      const status = typeof query.status === "string" && query.status.length > 0 ? query.status : undefined;
      const limit = Number(query.limit) || 50;

      const [{ policy }, list, gateway] = await Promise.all([
        loadPaymentPolicy(db),
        listStaffDonations(db, { ...(status ? { status } : {}), limit }),
        gatewayStatus(),
      ]);

      return staffDonationListResponse.parse({
        items: list.items,
        total: list.total,
        pending_count: list.pendingCount,
        policy,
        gateway,
      });
    });

    app.post(`${API_PREFIX}/staff/donations/:id/mark-paid`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("donation_not_found", "捐赠记录不存在");

      const body = parseOrThrow(markDonationPaidBody, request.body ?? {});

      const result = await markDonationPaid(db, {
        donationId: id,
        actorId: Number(auth.user.id),
        ...(body.provider_ref !== undefined ? { providerRef: body.provider_ref } : {}),
        ...(body.method !== undefined ? { method: body.method } : {}),
        ...(body.amount_minor !== undefined ? { amountMinor: body.amount_minor } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
        ...(body.grant_donor !== undefined ? { grantDonor: body.grant_donor } : {}),
      });

      if (!result.duplicate) {
        await db
          .insertInto("audit_logs")
          .values({
            actor_id: Number(auth.user.id),
            action: "donation.mark_paid",
            target_type: "donation",
            target_id: String(id),
            detail_json: JSON.stringify({
              provider_ref: body.provider_ref ?? null,
              amount_minor: result.donation.amount_minor,
              donor_granted: result.donorGranted,
            }),
            ip: request.ip,
            created_at: Date.now(),
          })
          .execute();
      }

      return {
        ok: true,
        duplicate: result.duplicate,
        donor_granted: result.donorGranted,
        donation: result.donation,
      };
    });

    app.post(`${API_PREFIX}/staff/donations/:id/cancel`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id) || id <= 0) throw notFound("donation_not_found", "捐赠记录不存在");

      const body = parseOrThrow(cancelDonationBody, request.body ?? {});
      const donation = await cancelDonation(db, {
        donationId: id,
        actorId: Number(auth.user.id),
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
      });

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "donation.cancel",
          target_type: "donation",
          target_id: String(id),
          detail_json: JSON.stringify({ reason: body.reason ?? null }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true, donation };
    });

    app.post(`${API_PREFIX}/staff/donations/:id/grant-donor`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);

      const row = await db
        .selectFrom("donations")
        .select(["id", "user_id", "status"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!row) throw notFound("donation_not_found", "捐赠记录不存在");
      if (row.status !== "paid") {
        throw new HttpProblem(409, "donation_not_paid", "只有已付款的捐赠才能授予权益");
      }

      const body = parseOrThrow(grantDonorBody, request.body ?? {});
      const { policy } = await loadPaymentPolicy(db);
      const days = body.days ?? policy.donor_grant_days;

      const granted = await grantDonorBenefit(db, {
        userId: Number(row.user_id),
        days,
        actorId: Number(auth.user.id),
      });

      await db
        .updateTable("donations")
        .set({ donor_granted_at: Date.now(), donor_expires_at: granted.expiresAt })
        .where("id", "=", id)
        .execute();

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "donation.grant_donor",
          target_type: "donation",
          target_id: String(id),
          detail_json: JSON.stringify({ days, expires_at: granted.expiresAt }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true, expires_at: granted.expiresAt };
    });

    /** 退款/拒付时回收捐赠者权益。 */
    app.post(`${API_PREFIX}/staff/donations/:id/revoke-donor`, async (request) => {
      const auth = requireSettings(request);
      assertCsrf(request, auth.session);
      const id = Number((request.params as { id: string }).id);

      const row = await db
        .selectFrom("donations")
        .select(["id", "user_id"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (!row) throw notFound("donation_not_found", "捐赠记录不存在");

      const removed = await revokeDonorBenefit(db, {
        userId: Number(row.user_id),
        actorId: Number(auth.user.id),
      });

      await db
        .updateTable("donations")
        .set({ donor_granted_at: null, donor_expires_at: null })
        .where("id", "=", id)
        .execute();

      await db
        .insertInto("audit_logs")
        .values({
          actor_id: Number(auth.user.id),
          action: "donation.revoke_donor",
          target_type: "donation",
          target_id: String(id),
          detail_json: JSON.stringify({ removed }),
          ip: request.ip,
          created_at: Date.now(),
        })
        .execute();

      return { ok: true, removed };
    });

    /* ---------------- 支付网关回调（预留，未接入时 501） ---------------- */

    /**
     * 独立封装一个作用域，只为这个路由安装「保留原始请求体」的 JSON 解析器。
     *
     * 签名通常基于**原始字节**，先 JSON.parse 再序列化会导致验签失败，
     * 所以必须留住原文。装在独立作用域里，不会影响站内其它 JSON 路由。
     */
    await app.register(async (instance) => {
      instance.addContentTypeParser(
        "application/json",
        { parseAs: "string" },
        (req, body, done) => {
          (req as unknown as { rawBody?: string }).rawBody = typeof body === "string" ? body : String(body);
          try {
            done(null, JSON.parse(typeof body === "string" ? body : String(body)));
          } catch {
            // 回调体非法时不要 500：交给 handler 统一返回 400。
            done(null, {});
          }
        },
      );

      instance.post(`${API_PREFIX}/payments/webhook`, async (request, reply) => {
        const { policy } = await loadPaymentPolicy(db);
        const gateway = resolvePaymentGateway(policy.provider);

        if (!gateway.configured) {
          // 明确 501：没有可信任的签名来源，不能假装收到回调。
          return reply.status(501).send({
            type: "https://kyokkou.local/problems/payment_not_configured",
            title: "支付网关未接入",
            status: 501,
            code: "payment_not_configured",
          });
        }

        const rawBody =
          (request as unknown as { rawBody?: string }).rawBody ??
          JSON.stringify(request.body ?? {});

        const event = await gateway.verifyWebhook({
          rawBody,
          headers: request.headers as Record<string, string | string[] | undefined>,
        });

        if (!event) {
          return reply.status(400).send({
            type: "https://kyokkou.local/problems/webhook_invalid",
            title: "回调签名校验失败",
            status: 400,
            code: "webhook_invalid",
          });
        }

        const applied = await applyWebhookEvent(db, event);
        return paymentWebhookResult.parse(applied);
      });
    });
  };
}

/**
 * 把网关事件落到捐赠记录上。
 *
 * 与具体网关无关：适配器只负责翻译，入账统一走这里，
 * 避免每个网关各写一套账导致口径不一致。
 */
async function applyWebhookEvent(
  db: Db,
  event: PaymentWebhookEventPayload,
): Promise<{ ok: boolean; duplicate: boolean; donation_id: number | null }> {
  const { markDonationPaid } = await import("../lib/donations.js");

  // 优先按站内单号定位；没有则按外部单号找既有记录。
  let donationId: number | null = event.donation_id ?? null;

  if (donationId === null) {
    const row = await db
      .selectFrom("donations")
      .select("id")
      .where("provider_ref", "=", event.provider_ref)
      .executeTakeFirst();
    donationId = row ? Number(row.id) : null;
  }

  if (donationId === null) {
    // 找不到对应记录：不静默入账，返回未处理让网关重试或告警。
    return { ok: false, duplicate: false, donation_id: null };
  }

  if (event.status !== "paid") {
    // 失败/退款：只更新状态，不动权益（权益回收走人工确认）。
    await db
      .updateTable("donations")
      .set({ status: event.status, provider_ref: event.provider_ref, updated_at: Date.now() })
      .where("id", "=", donationId)
      .where("status", "!=", "paid")
      .execute();
    return { ok: true, duplicate: false, donation_id: donationId };
  }

  const result = await markDonationPaid(db, {
    donationId,
    actorId: null,
    providerRef: event.provider_ref,
    amountMinor: event.amount_minor,
  });

  return { ok: true, duplicate: result.duplicate, donation_id: donationId };
}
