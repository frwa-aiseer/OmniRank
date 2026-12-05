# OmniRank Alpha Readiness Report (OR-W01 V3.5)

**Date**: 2026-12-05  
**Database Migrations Verified (Isolated PostgreSQL 17 + pgvector)**: `00001..00024` (25 ordered SQL migrations, `74/74` public tables with RLS)  
**Hosted Supabase Project (`dmtmlrzrfztmcdqfixgw`) Deployed Range**: `00001..00012` (pending explicit operator authorization for `00013..00024`)  
**Active Billing Provider**: **Paddle Billing (Sandbox)** — all active Stripe code, routes, and UI references removed  
**Test Suite**: `27/27` test files passed, `351/351` tests passed, `0` failures (`tsc --noEmit` clean, `NODE_ENV=production bun run build` clean)

---

## Verification Summary
- **Multi-Tenant Google Integration**: PKCE S256, independent GSC-only / GA4-only / combined scopes, zero global `GSC_SITE_URL`/`GA4_PROPERTY_ID` defaults, GA4 web-stream discovery, unauthorized property `403` enforcement, dedicated `CREDENTIAL_ENCRYPTION_KEY`, and best-effort token revocation on disconnect.
- **Provider-Neutral Paddle Billing**: `BillingAdapter` + `PaddleBillingAdapter` (`src/server/billing/`), Alpha sandbox safety guard (`assertPaddleAlphaSafety`), anti-forgery checkout session binding (`billing_checkout_sessions`), raw-body `Paddle-Signature` webhook verification (`POST /api/ops/billing/paddle/webhook`), deduplication, failed-event retry recovery, out-of-order `occurred_at` guard, and cross-tenant subscription conflict protection (`403`).
- **First-Time Customer Onboarding & Multi-Tenant Isolation**: Resumable idempotent `GET/POST /api/tenancy/onboarding`, `OnboardingWizard.tsx` (skippable optional integrations; no Paddle setup required), password recovery in `AuthView.tsx`, `brands_select_canonical` `INSERT ... RETURNING *` RLS fix, and verified Customer A vs Customer B isolation across DB, API, Google, and Paddle.
- **Previously Verified Live External Integrations**: Live OpenRouter (`openai/gpt-4o-mini`, strict ZDR) + Real local WordPress 6.x (`@wp-playground/cli` on `127.0.0.1:9400`) + Full Browser E2E (V3.3).
- **Remaining Owner Actions**: Manual sign-in on Google Cloud Console (`accounts.google.com`), Paddle Sandbox (`sandbox-login.paddle.com`), and explicit authorization to run `supabase db push` (`00013..00024`) on `dmtmlrzrfztmcdqfixgw`. See [OR-W01-V35-EXECUTION-REPORT.md](./OR-W01-V35-EXECUTION-REPORT.md).
