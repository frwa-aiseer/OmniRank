# Hosted Deployment Preflight & External Integration Readiness (OR-W01 V3.5)

This document captures the read-only preflight inspection of the hosted Supabase Alpha project (`dmtmlrzrfztmcdqfixgw`) compared against the verified isolated PostgreSQL 17 + pgvector schema (`omnirank_test`, 25 migration files `00001..00024` applied cleanly), plus operator setup instructions for Google OAuth and Paddle Billing Sandbox.

> **Safety Gate**: Hosted migrations `00013` through `00024` were **not** applied automatically. Apply them only with explicit operator authorization via Supabase CLI (`supabase db push`) or Supabase SQL Editor in the exact order below.

---

## 1. Hosted Database State vs. Isolated `omnirank_test`

- **Hosted Baseline (`dmtmlrzrfztmcdqfixgw`)**: Migrations `00001..00012` deployed (`0` rows in `organizations`, `brands`, `articles`, `article_versions`, `brand_policies`).
- **Isolated `omnirank_test` Verification**:
  - `25` ordered SQL migrations (`00001..00024`) applied cleanly with zero errors.
  - Extensions: `pgcrypto 1.3`, `plpgsql 1.0`, `uuid-ossp 1.1`, `vector 0.8.2`.
  - Row-Level Security: **`74 / 74` `public` tables** have `rowsecurity = true`.
  - Migration `00024` is strictly additive and forward-only: preserves historical `org_subscriptions` and `stripe_webhook_events` rows while adding provider-neutral Paddle columns, `billing_webhook_events`, `billing_checkout_sessions`, PKCE/scope columns on `oauth_state_nonces`/`google_oauth_connections`, `onboarding_sessions`, and the `brands_select_canonical` `INSERT ... RETURNING *` RLS fix.

### Exact Pending Migration Sequence (`00013` → `00024`)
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
12. `supabase/migrations/20261205000024_v35_paddle_google_onboarding.sql`

### Deployment & Recovery Procedure (Once Operator-Authorized)
```bash
# 1. Link & verify migration history alignment
supabase link --project-ref dmtmlrzrfztmcdqfixgw
supabase migration list

# 2. Dry-run and push
supabase db push --dry-run
supabase db push
```
- **Post-Deployment Verification**: Verify `SELECT count(*) FROM pg_tables WHERE schemaname='public' AND NOT rowsecurity;` returns `0`, and verify `billing_plans` contains `alpha_free`, `starter_monthly`, `growth_monthly`, `scale_monthly`.
- **Recovery Plan**: Forward-fix only; never drop or reset `public` tables.

---

## 2. Central Server Environment Variables Required for Hosted Alpha
- **Security**: `CREDENTIAL_ENCRYPTION_KEY` (>= 32-char random hex, strictly server-only)
- **Google OAuth (Central Operator Credentials)**:
  - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_URL`
  - Callback URI: `${APP_URL}/api/growth/oauth/callback`
  - Do **not** set global `GSC_SITE_URL` or `GA4_PROPERTY_ID` — customers select their own authorized properties after OAuth.
- **Paddle Billing Sandbox (Replaces Stripe)**:
  - `BILLING_PROVIDER=paddle`
  - `PADDLE_ENVIRONMENT=sandbox`
  - `PADDLE_API_KEY` (`pdl_sdbx_apikey_...`)
  - `PADDLE_CLIENT_SIDE_TOKEN` (`test_...`)
  - `PADDLE_WEBHOOK_SECRET` (`pdl_ntfset_...`)
  - Webhook destination: `${APP_URL}/api/ops/billing/paddle/webhook`
  - Price mappings (`PADDLE_PRICE_STARTER_MONTHLY`, `PADDLE_PRICE_GROWTH_MONTHLY`, `PADDLE_PRICE_SCALE_MONTHLY` or `billing_plans.provider_price_id`).
