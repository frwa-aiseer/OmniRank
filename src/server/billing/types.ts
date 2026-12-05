/**
 * Provider-Neutral Billing Engine Contracts (OR-W01 V3.5)
 *
 * Keeps OmniRank's subscription lifecycle, entitlements, and usage accounting
 * strictly decoupled from any single payment provider payload format.
 * Active Alpha external provider: Paddle Billing (Sandbox).
 */

export type BillingProviderCode = "free" | "paddle";
export type PaddleEnvironment = "sandbox" | "live";

export type NormalizedSubscriptionStatus =
  | "active"
  | "trialing"
  | "past_due"
  | "canceled"
  | "incomplete"
  | "paused"
  | "expired";

export type CancellationState = "none" | "scheduled_cancel" | "canceled" | "paused";
export type EntitlementState = "active" | "grace_period" | "suspended" | "free_fallback";

export interface CreateCheckoutInput {
  organizationId: string;
  checkoutSessionId: string;
  planCode: string;
  providerPriceId: string;
  customerEmail?: string;
  providerCustomerId?: string | null;
  successUrl?: string;
}

export interface CreateCheckoutResult {
  providerTransactionId: string;
  checkoutUrl: string | null;
  status: string;
}

export interface ProviderSubscriptionInfo {
  providerSubscriptionId: string;
  providerCustomerId: string | null;
  providerProductId: string | null;
  providerPriceId: string | null;
  status: NormalizedSubscriptionStatus;
  billingInterval: "month" | "year" | "free";
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancellationState: CancellationState;
  entitlementState: EntitlementState;
}

export interface WebhookSignatureCheck {
  valid: boolean;
  timestamp?: number;
  error?: string;
}

export interface NormalizedBillingWebhookEvent {
  billingProvider: "paddle";
  providerEventId: string;
  eventType: string;
  occurredAt: string | null;
  organizationId: string | null;
  checkoutSessionId: string | null;
  planCode: string | null;
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  providerProductId: string | null;
  providerPriceId: string | null;
  providerTransactionId: string | null;
  subscriptionStatus: NormalizedSubscriptionStatus | null;
  billingInterval: "month" | "year" | "free" | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancellationState: CancellationState | null;
  entitlementState: EntitlementState | null;
  isTransactionCompleted: boolean;
  isPaymentFailed: boolean;
}

export interface BillingAdapter {
  readonly provider: "paddle";
  isConfigured(): boolean;
  getEnvironment(): PaddleEnvironment;
  verifyWebhookSignature(
    rawBody: Buffer | string,
    signatureHeader: string | undefined,
    webhookSecret: string,
    toleranceSeconds?: number
  ): WebhookSignatureCheck;
  parseWebhookEvent(payload: Record<string, unknown>): NormalizedBillingWebhookEvent | null;
  createCheckoutSession(input: CreateCheckoutInput): Promise<CreateCheckoutResult>;
  getTransaction(transactionId: string): Promise<Record<string, unknown>>;
  getSubscription(subscriptionId: string): Promise<ProviderSubscriptionInfo>;
  changePlan(subscriptionId: string, newProviderPriceId: string): Promise<ProviderSubscriptionInfo>;
  cancelSubscription(subscriptionId: string, effectiveFrom?: "immediately" | "next_billing_period"): Promise<ProviderSubscriptionInfo>;
  createPortalSession(providerCustomerId: string, subscriptionIds?: string[]): Promise<{ portalUrl: string }>;
}
