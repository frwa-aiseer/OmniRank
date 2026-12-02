# Hosted Deployment Preflight & External Integration Readiness (OR-W01 V3.3)

This document captures the read-only preflight inspection of the hosted Supabase Alpha project (`dmtmlrzrfztmcdqfixgw`) compared against the verified isolated PostgreSQL 17 + pgvector schema (`omnirank_test`, 24 migration files applied cleanly), plus the operator setup instructions for hosted external integrations.

> **Safety Gate**: Hosted migrations `00013` through `00023` were **not** applied automatically. Apply them only with explicit operator authorization via Supabase CLI (`supabase db push`) or Supabase SQL Editor in the exact order below.

---

## 1. Hosted Database State vs. Isolated `omnirank_test`

Read-only inspection of `dmtmlrzrfztmcdqfixgw` (`VITE_SUPABASE_URL`) on 2026-12-02:

| Table | Hosted Status (`dmtmlrzrfztmcdqfixgw`) | Isolated `omnirank_test` |
| --- | --- | --- |
| `organizations`, `brands`, `articles`, `article_versions`, `brand_policies` | Present (`0` rows) | Present |
| `ai_provider_usage_logs`, `brand_ai_budgets` | Missing (`404` schema cache) | Present (`00014+`) |
| `keyword_sets`, `keyword_items`, `content_outlines`, `content_generation_configs` | Missing (`404` schema cache) | Present (`00019+`) |
| `research_sources` | Missing (`404` schema cache) | Present (`00013+`) |
| `automation_rules`, `workflow_runs`, `publishing_jobs`, `cms_content_mappings` | Missing (`404` schema cache) | Present (`00016+`, `00017+`) |
| `gsc_daily_metrics`, `ga4_daily_metrics` | Missing (`404` schema cache) | Present (`00017+`) |

### Isolated PostgreSQL Verification Summary
- **Extensions**: `pgcrypto 1.3`, `plpgsql 1.0`, `uuid-ossp 1.1`, `vector 0.8.2`
- **Row-Level Security**: `71 / 71` `public` tables have `rowsecurity = true`
- **Security Definer RPCs**: `75` functions across `public` and `authz` (all hardened with `SET search_path = ''`, explicit authorization checks, and `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon`)
- **Data Preservation**: `0` rows currently exist in hosted core tables (`organizations`, `brands`, `articles`, `article_versions`, `brand_policies`). All pending migrations are forward-only (`IF NOT EXISTS` / `CREATE OR REPLACE` / additive `ALTER TABLE`) and safe for existing data.

### Exact Pending Migration Order (`00013` → `00023`)
1. `supabase/migrations/20260929000013_research_engine_schema.sql`
2. `supabase/migrations/20261113000014_omnirouter_schema.sql`
3. `supabase/migrations/20261113000015_quality_review_schema.sql`
4. `supabase/migrations/20261113000016_wordpress_publishing_schema.sql`
5. `supabase/migrations/20261127000017_consolidated_alpha_recovery.sql`
6. `supabase/migrations/20261128000018_or_r01_acceptance_hardening.sql`
7. `supabase/migrations/20261128000019_unified_workflow_v3.sql`
8. `supabase/migrations/20261128000020_v3_security_and_lifecycle_hardening.sql`
9. `supabase/migrations/20261130000021_v31_runtime_closure.sql`
10. `supabase/migrations/20261130000022_v32_release_closure.sql`
11. `supabase/migrations/20261202000023_v33_deployment_readiness.sql`

Recommended deployment command (once operator-approved):
```bash
supabase link --project-ref dmtmlrzrfztmcdqfixgw
supabase db push --dry-run
supabase db push
```

---

## 2. External Integration Readiness

### A. Google OAuth + Search Console (GSC) + Google Analytics 4 (GA4)
Code, token encryption, state-signed OAuth callbacks, and real `googleapis`/`fetch` ingestion pipelines are implemented in `src/server/analytics/` and `src/server/routes/analytics.ts`. Live external acceptance requires operator credentials:

1. In Google Cloud Console, enable:
   - **Google Search Console API** (`webmasters` / `searchconsole`)
   - **Google Analytics Data API** (`analyticsdata`)
   - **Google Analytics Admin API** (`analyticsadmin`, for property discovery)
2. Create an OAuth 2.0 Web Application client and add the authorized redirect URI:
   - Local: `http://127.0.0.1:3000/api/analytics/google/callback`
   - Hosted: `https://<your-hosted-domain>/api/analytics/google/callback`
3. Configure environment variables on the server (never in `VITE_*` browser variables):
   - `GOOGLE_OAUTH_CLIENT_ID`
   - `GOOGLE_OAUTH_CLIENT_SECRET`
   - `GOOGLE_OAUTH_REDIRECT_URI`
4. Non-secret identifiers needed when connecting a brand in the UI:
   - Verified GSC property URL (e.g., `sc-domain:yourdomain.com` or `https://yourdomain.com/`)
   - GA4 numeric Property ID (e.g., `properties/123456789`)

### B. Stripe Test / Sandbox Billing
Checkout session creation, Customer Portal, webhook signature verification (`stripe.webhooks.constructEvent`), and idempotent subscription/plan persistence (`subscriptions`, `billing_events`) are implemented in `src/server/billing/` and `src/server/routes/automation-billing.ts`. Live Sandbox acceptance requires:

1. In Stripe Dashboard (**Test mode** / **Sandbox**):
   - Create recurring Prices for Alpha plans (`starter`, `growth`, `scale`).
   - Create a Webhook endpoint pointing to `https://<your-domain>/api/billing/webhook` (or use `stripe listen --forward-to http://127.0.0.1:3000/api/billing/webhook` locally) subscribed to:
     - `checkout.session.completed`
     - `customer.subscription.updated`
     - `customer.subscription.deleted`
     - `invoice.payment_failed`
2. Configure server environment variables:
   - `STRIPE_SECRET_KEY` (`sk_test_...`)
   - `STRIPE_WEBHOOK_SECRET` (`whsec_...`)
   - `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_SCALE` (`price_...`)
   - `APP_BASE_URL` (e.g., `https://<your-hosted-domain>` or `http://127.0.0.1:3000`)

---

## 3. Non-Secret Operator Checklist Before Hosted Alpha
1. Authorize and run `supabase db push` for migrations `00013`–`00023` on `dmtmlrzrfztmcdqfixgw`.
2. Confirm `OPENROUTER_API_KEY` and `SUPABASE_SECRET_KEY` are set on the hosted runtime.
3. Provide the Google OAuth Redirect URI / GSC site URL / GA4 Property ID (plus server OAuth env vars) to run live GSC+GA4 acceptance.
4. Provide Stripe Test Price IDs (plus server Stripe Test env vars) to run live Stripe Sandbox checkout + webhook acceptance.
