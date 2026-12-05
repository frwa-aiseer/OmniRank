/**
 * Paddle Billing Adapter (OR-W01 V3.5)
 *
 * Official Paddle Billing REST API + Paddle-Signature HMAC-SHA256 verification.
 * Strictly enforces Sandbox-only execution in Alpha unless explicitly overridden.
 */

import crypto from "node:crypto";
import type {
  BillingAdapter,
  CancellationState,
  CreateCheckoutInput,
  CreateCheckoutResult,
  EntitlementState,
  NormalizedBillingWebhookEvent,
  NormalizedSubscriptionStatus,
  PaddleEnvironment,
  ProviderSubscriptionInfo,
  WebhookSignatureCheck,
} from "./types.ts";

const PADDLE_SANDBOX_API_BASE = "https://sandbox-api.paddle.com";
const PADDLE_LIVE_API_BASE = "https://api.paddle.com";

export function getPaddleEnvironment(): PaddleEnvironment {
  const raw = (process.env.PADDLE_ENVIRONMENT || "sandbox").trim().toLowerCase();
  return raw === "live" ? "live" : "sandbox";
}

export function isPaddleConfigured(): boolean {
  const apiKey = process.env.PADDLE_API_KEY?.trim() || "";
  if (!apiKey || apiKey.includes("placeholder")) return false;
  // Guardrail: reject live keys when running in sandbox mode
  if (getPaddleEnvironment() === "sandbox" && apiKey.startsWith("pdl_live_")) {
    return false;
  }
  return true;
}

export function isPaddleWebhookConfigured(): boolean {
  const secret = process.env.PADDLE_WEBHOOK_SECRET?.trim() || "";
  return Boolean(secret && !secret.includes("placeholder"));
}

export function assertPaddleAlphaSafety(apiKey: string, env: PaddleEnvironment): void {
  if (env === "live" && process.env.PADDLE_ALLOW_LIVE !== "true") {
    throw new Error("Paddle live environment is disabled in Alpha. Set PADDLE_ENVIRONMENT=sandbox.");
  }
  if (env === "sandbox" && apiKey.startsWith("pdl_live_")) {
    throw new Error("Refusing to use a live Paddle API key (pdl_live_*) in sandbox mode.");
  }
  if (env === "live" && apiKey.startsWith("pdl_sdbx_")) {
    throw new Error("Refusing to use a sandbox Paddle API key (pdl_sdbx_*) in live mode.");
  }
}

/**
 * Verifies official Paddle Billing `Paddle-Signature: ts=<unix>;h1=<hex>` header
 * against the exact raw HTTP request body bytes.
 */
export function verifyPaddleWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  webhookSecret: string,
  toleranceSeconds = 300
): WebhookSignatureCheck {
  if (!signatureHeader || !webhookSecret) {
    return { valid: false, error: "Missing Paddle-Signature header or PADDLE_WEBHOOK_SECRET" };
  }

  const parts = signatureHeader.split(";").map((p) => p.trim()).filter(Boolean);
  let tsStr = "";
  const h1Signatures: string[] = [];

  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === "ts") tsStr = val;
    if (key === "h1" && val) h1Signatures.push(val);
  }

  const tsNum = Number(tsStr);
  if (!tsStr || !Number.isFinite(tsNum) || h1Signatures.length === 0) {
    return { valid: false, error: "Malformed Paddle-Signature header (expected ts=...;h1=...)" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > toleranceSeconds) {
    return { valid: false, error: "Paddle webhook timestamp outside permitted tolerance window" };
  }

  const rawText = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody;
  const signedPayload = `${tsStr}:${rawText}`;
  const expectedHex = crypto.createHmac("sha256", webhookSecret).update(signedPayload, "utf8").digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  for (const candidate of h1Signatures) {
    if (!/^[0-9a-fA-F]+$/.test(candidate) || candidate.length !== expectedHex.length) continue;
    const candBuf = Buffer.from(candidate, "hex");
    if (candBuf.length === expectedBuf.length && crypto.timingSafeEqual(candBuf, expectedBuf)) {
      return { valid: true, timestamp: tsNum };
    }
  }

  return { valid: false, error: "Invalid Paddle webhook signature" };
}

function mapPaddleStatus(rawStatus: string | undefined, eventType: string): {
  status: NormalizedSubscriptionStatus;
  cancellationState: CancellationState;
  entitlementState: EntitlementState;
} {
  const s = (rawStatus || "").toLowerCase();
  if (eventType === "subscription.canceled" || s === "canceled") {
    return { status: "canceled", cancellationState: "canceled", entitlementState: "free_fallback" };
  }
  if (eventType === "subscription.paused" || s === "paused") {
    return { status: "paused", cancellationState: "paused", entitlementState: "suspended" };
  }
  if (eventType === "subscription.past_due" || eventType === "transaction.payment_failed" || s === "past_due") {
    return { status: "past_due", cancellationState: "none", entitlementState: "grace_period" };
  }
  if (s === "trialing") {
    return { status: "trialing", cancellationState: "none", entitlementState: "active" };
  }
  if (s === "active" || eventType === "subscription.activated" || eventType === "subscription.resumed" || eventType === "transaction.completed") {
    return { status: "active", cancellationState: "none", entitlementState: "active" };
  }
  return { status: "incomplete", cancellationState: "none", entitlementState: "free_fallback" };
}

function mapBillingInterval(interval: string | undefined): "month" | "year" | "free" {
  const i = (interval || "").toLowerCase();
  if (i === "year") return "year";
  if (i === "month") return "month";
  return "month";
}

export class PaddleBillingAdapter implements BillingAdapter {
  readonly provider = "paddle" as const;

  getEnvironment(): PaddleEnvironment {
    return getPaddleEnvironment();
  }

  isConfigured(): boolean {
    return isPaddleConfigured();
  }

  private getApiBaseAndKey(): { baseUrl: string; apiKey: string } {
    const env = this.getEnvironment();
    const apiKey = process.env.PADDLE_API_KEY?.trim() || "";
    if (!apiKey || apiKey.includes("placeholder")) {
      throw new Error("PADDLE_API_KEY is not configured on the server.");
    }
    assertPaddleAlphaSafety(apiKey, env);
    return {
      baseUrl: env === "live" ? PADDLE_LIVE_API_BASE : PADDLE_SANDBOX_API_BASE,
      apiKey,
    };
  }

  private async request<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
    const { baseUrl, apiKey } = this.getApiBaseAndKey();
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { detail?: string; code?: string } };
    if (!res.ok) {
      throw new Error(
        `Paddle API ${method} ${path} failed (HTTP ${res.status}): ${json.error?.detail || json.error?.code || "Unknown error"}`
      );
    }
    return (json.data ?? json) as T;
  }

  verifyWebhookSignature(
    rawBody: Buffer | string,
    signatureHeader: string | undefined,
    webhookSecret: string,
    toleranceSeconds = 300
  ): WebhookSignatureCheck {
    return verifyPaddleWebhookSignature(rawBody, signatureHeader, webhookSecret, toleranceSeconds);
  }

  parseWebhookEvent(payload: Record<string, unknown>): NormalizedBillingWebhookEvent | null {
    const eventId = typeof payload.event_id === "string" ? payload.event_id : null;
    const eventType = typeof payload.event_type === "string" ? payload.event_type : null;
    if (!eventId || !eventType) return null;

    const occurredAt = typeof payload.occurred_at === "string" ? payload.occurred_at : null;
    const data = (payload.data && typeof payload.data === "object" ? payload.data : {}) as Record<string, unknown>;
    const customData = (data.custom_data && typeof data.custom_data === "object" ? data.custom_data : {}) as Record<string, unknown>;

    const items = Array.isArray(data.items) ? (data.items as Array<Record<string, unknown>>) : [];
    const firstItem = items[0] || {};
    const priceObj = (firstItem.price && typeof firstItem.price === "object" ? firstItem.price : {}) as Record<string, unknown>;
    const billingCycle = (priceObj.billing_cycle && typeof priceObj.billing_cycle === "object" ? priceObj.billing_cycle : data.billing_cycle) as
      | Record<string, unknown>
      | undefined;
    const currentBillingPeriod = (data.current_billing_period && typeof data.current_billing_period === "object"
      ? data.current_billing_period
      : {}) as Record<string, unknown>;
    const scheduledChange = (data.scheduled_change && typeof data.scheduled_change === "object"
      ? data.scheduled_change
      : null) as Record<string, unknown> | null;

    const isSubEvent = eventType.startsWith("subscription.");
    const isTxnEvent = eventType.startsWith("transaction.");
    const mapped = mapPaddleStatus(typeof data.status === "string" ? data.status : undefined, eventType);

    const cancellationState: CancellationState =
      scheduledChange?.action === "cancel" ? "scheduled_cancel" : mapped.cancellationState;

    return {
      billingProvider: "paddle",
      providerEventId: eventId,
      eventType,
      occurredAt,
      organizationId: typeof customData.organization_id === "string" ? customData.organization_id : null,
      checkoutSessionId: typeof customData.checkout_session_id === "string" ? customData.checkout_session_id : null,
      planCode: typeof customData.plan_code === "string" ? customData.plan_code : null,
      providerCustomerId: typeof data.customer_id === "string" ? data.customer_id : null,
      providerSubscriptionId: isSubEvent
        ? (typeof data.id === "string" ? data.id : null)
        : (typeof data.subscription_id === "string" ? data.subscription_id : null),
      providerProductId:
        (typeof priceObj.product_id === "string" ? priceObj.product_id : null) ||
        (typeof firstItem.product_id === "string" ? firstItem.product_id : null),
      providerPriceId:
        (typeof priceObj.id === "string" ? priceObj.id : null) ||
        (typeof firstItem.price_id === "string" ? firstItem.price_id : null),
      providerTransactionId: isTxnEvent ? (typeof data.id === "string" ? data.id : null) : null,
      subscriptionStatus: isSubEvent || isTxnEvent ? mapped.status : null,
      billingInterval: billingCycle ? mapBillingInterval(String(billingCycle.interval || "")) : null,
      currentPeriodStart: typeof currentBillingPeriod.starts_at === "string" ? currentBillingPeriod.starts_at : null,
      currentPeriodEnd: typeof currentBillingPeriod.ends_at === "string" ? currentBillingPeriod.ends_at : null,
      cancellationState: isSubEvent || isTxnEvent ? cancellationState : null,
      entitlementState: isSubEvent || isTxnEvent ? mapped.entitlementState : null,
      isTransactionCompleted: eventType === "transaction.completed",
      isPaymentFailed: eventType === "transaction.payment_failed" || eventType === "subscription.past_due",
    };
  }

  async createCheckoutSession(input: CreateCheckoutInput): Promise<CreateCheckoutResult> {
    const body: Record<string, unknown> = {
      items: [{ price_id: input.providerPriceId, quantity: 1 }],
      custom_data: {
        organization_id: input.organizationId,
        checkout_session_id: input.checkoutSessionId,
        plan_code: input.planCode,
      },
    };
    if (input.providerCustomerId) {
      body.customer_id = input.providerCustomerId;
    }
    if (input.successUrl) {
      body.checkout = { url: input.successUrl };
    }
    const data = await this.request<{ id: string; status: string; checkout?: { url?: string } }>(
      "POST",
      "/transactions",
      body
    );
    return {
      providerTransactionId: data.id,
      checkoutUrl: data.checkout?.url ?? null,
      status: data.status || "ready",
    };
  }

  async getTransaction(transactionId: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("GET", `/transactions/${encodeURIComponent(transactionId)}`);
  }

  async getSubscription(subscriptionId: string): Promise<ProviderSubscriptionInfo> {
    const data = await this.request<Record<string, unknown>>("GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
    return this.mapSubscriptionResponse(data);
  }

  async changePlan(subscriptionId: string, newProviderPriceId: string): Promise<ProviderSubscriptionInfo> {
    const data = await this.request<Record<string, unknown>>("PATCH", `/subscriptions/${encodeURIComponent(subscriptionId)}`, {
      proration_billing_mode: "prorated_immediately",
      items: [{ price_id: newProviderPriceId, quantity: 1 }],
    });
    return this.mapSubscriptionResponse(data);
  }

  async cancelSubscription(
    subscriptionId: string,
    effectiveFrom: "immediately" | "next_billing_period" = "next_billing_period"
  ): Promise<ProviderSubscriptionInfo> {
    const data = await this.request<Record<string, unknown>>(
      "POST",
      `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
      { effective_from: effectiveFrom }
    );
    return this.mapSubscriptionResponse(data);
  }

  async createPortalSession(providerCustomerId: string, subscriptionIds?: string[]): Promise<{ portalUrl: string }> {
    const body: Record<string, unknown> = {};
    if (subscriptionIds && subscriptionIds.length > 0) {
      body.subscription_ids = subscriptionIds;
    }
    const data = await this.request<{ urls?: { general?: { overview?: string } } }>(
      "POST",
      `/customers/${encodeURIComponent(providerCustomerId)}/portal-sessions`,
      body
    );
    const portalUrl = data.urls?.general?.overview;
    if (!portalUrl) {
      throw new Error("Paddle portal session did not return a customer portal URL.");
    }
    return { portalUrl };
  }

  private mapSubscriptionResponse(data: Record<string, unknown>): ProviderSubscriptionInfo {
    const items = Array.isArray(data.items) ? (data.items as Array<Record<string, unknown>>) : [];
    const firstItem = items[0] || {};
    const priceObj = (firstItem.price && typeof firstItem.price === "object" ? firstItem.price : {}) as Record<string, unknown>;
    const billingCycle = (priceObj.billing_cycle && typeof priceObj.billing_cycle === "object"
      ? priceObj.billing_cycle
      : data.billing_cycle) as Record<string, unknown> | undefined;
    const currentBillingPeriod = (data.current_billing_period && typeof data.current_billing_period === "object"
      ? data.current_billing_period
      : {}) as Record<string, unknown>;
    const scheduledChange = (data.scheduled_change && typeof data.scheduled_change === "object"
      ? data.scheduled_change
      : null) as Record<string, unknown> | null;
    const mapped = mapPaddleStatus(typeof data.status === "string" ? data.status : undefined, "subscription.updated");
    return {
      providerSubscriptionId: String(data.id || ""),
      providerCustomerId: typeof data.customer_id === "string" ? data.customer_id : null,
      providerProductId: typeof priceObj.product_id === "string" ? priceObj.product_id : null,
      providerPriceId: typeof priceObj.id === "string" ? priceObj.id : null,
      status: mapped.status,
      billingInterval: mapBillingInterval(billingCycle ? String(billingCycle.interval || "") : undefined),
      currentPeriodStart: typeof currentBillingPeriod.starts_at === "string" ? currentBillingPeriod.starts_at : null,
      currentPeriodEnd: typeof currentBillingPeriod.ends_at === "string" ? currentBillingPeriod.ends_at : null,
      cancellationState: scheduledChange?.action === "cancel" ? "scheduled_cancel" : mapped.cancellationState,
      entitlementState: mapped.entitlementState,
    };
  }
}

export const paddleBillingAdapter = new PaddleBillingAdapter();
