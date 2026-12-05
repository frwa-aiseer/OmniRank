# OmniRank Provider-Neutral Billing & Paddle Billing Integration (OR-W01 V3.5)

## Provider Decision & Pakistan Eligibility
- **Stripe is rejected** and all active Stripe SDKs, routes, and UI references have been removed.
- **Paddle Billing** is the sole active external payment provider (`PaddleBillingAdapter` implementing `BillingAdapter` in `src/server/billing/`).
- **Pakistan Eligibility (Verified against official Paddle documentation)**: Pakistan is not on Paddle's unsupported/sanctioned countries list. Paddle operates as Merchant of Record (MoR) globally, supports software/SaaS businesses in Pakistan, provides international payouts (e.g., Wire / Payoneer), and offers a free Developer Sandbox. *Note: General country eligibility is not confirmed merchant approval for ALLIN; formal KYB/domain verification is required before live processing.*
- **Optional Future Adapter**: Safepay may be added later as an optional Pakistani adapter via the provider-neutral `BillingAdapter` interface without altering core entitlement tables.

## Environment Configuration (Sandbox Only in Alpha)
```dotenv
BILLING_PROVIDER=paddle
PADDLE_ENVIRONMENT=sandbox
PADDLE_API_KEY=pdl_sdbx_apikey_...
PADDLE_CLIENT_SIDE_TOKEN=test_...
PADDLE_WEBHOOK_SECRET=pdl_ntfset_...
```
- `assertPaddleAlphaSafety()` strictly rejects live keys (`pdl_live_*`) in sandbox mode and blocks live API execution in Alpha.
- The **Alpha Free** plan (`alpha_free`) requires no Paddle checkout or payment details.

## Endpoints & Security Controls
- `GET /api/ops/billing/:orgId/summary`: Returns normalized plan, subscription, usage ledger (`article_run`), and cumulative OpenRouter spend.
- `POST /api/ops/billing/:orgId/checkout`: Server-validates `planCode` against `public.billing_plans`, rejects forged client `providerPriceId`/`providerCustomerId`/`organizationId`, creates an idempotent `public.billing_checkout_sessions` record, and creates a Paddle Sandbox transaction.
- `POST /api/ops/billing/:orgId/subscription/change`, `/subscription/cancel`, `/portal`: Authenticated org Owner/Admin subscription management and Paddle Customer Portal access.
- `POST /api/ops/billing/paddle/webhook`:
  - Verifies `Paddle-Signature: ts=<unix>;h1=<hmac-sha256>` against exact raw HTTP bytes (`req.rawBody`) with replay tolerance.
  - Durable reservation in `public.billing_webhook_events` (`UNIQUE (billing_provider, provider_event_id)`).
  - Deduplicates processed events, safely recovers failed events on retry, ignores out-of-order older `occurred_at` events (`ignored_out_of_order`), and rejects cross-tenant `provider_customer_id` / `provider_subscription_id` conflicts (`400`/`403`).
  - Entitlements activate **only** after verified provider webhook persistence — never from browser checkout callbacks alone.
