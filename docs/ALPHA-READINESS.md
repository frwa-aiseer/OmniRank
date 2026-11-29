# OmniRank Alpha Readiness Report (OR-W01 V3.0 — Final Integration)

## Honest Readiness Classification
- **Code & Isolated PostgreSQL + HTTP Integration**: **INTEGRATION_VERIFIED** (21 ordered migrations `00001`–`00020`, full TypeScript build, and automated integration test suite passing).
- **Live External Production/Sandbox Gates**: **LIVE_EXTERNAL_BLOCKED** on three external credentials/access prerequisites listed below. `OR-P11`, `OR-P12`, `W01-K`, and `OR-P13` are **NOT** marked fully complete until those live external checks are executed.

## Verified Connected Workflows (`INTEGRATION_VERIFIED`)
1. **AI-First Content Creation Wizard**: Topic & references → Keyword extraction & interactive selection/editing/custom add → DB-authoritative `approve_keyword_set` RPC → OpenRouter-assisted SEO/GEO outline → section add/edit/delete/reorder with approval invalidation → DB-authoritative `approve_content_outline` RPC → `POST /api/workflow/generate-article/:brandId` (entitlement check + OmniRouter multi-stage orchestration + Website Knowledge internal link insertion + canonical `ArticleEnvelope` persistence + `content_generation_configs` trace) → populated BlockNote Editor. Separate explicit Manual Writing option retained.
2. **OmniRouter Free-Only & Budget Guardrails**: Paid `preferredModelId` is strictly rejected in `free_only` mode (`FREE_ONLY_PAID_MODEL_REJECTED`); ZDR privacy and `$5` persistent budget ledger remain enforced across all calls.
3. **Canonical Lifecycle & Durable Scheduling**: Direct article creation persists authoritative `content_type` and links/creates a canonical `opportunities` record. Overview fails closed on DB errors. `POST/DELETE /api/workflow/schedule/:brandId/:articleId` verifies exact approved version, exact-version `server_trusted` Brand & Evidence audits, and active WordPress integration, reserving a durable `publishing_jobs` row with timezone before setting `articles.status = 'scheduled'`.
4. **Migration `00020` Security Hardening & Two-Tenant RLS**: Cross-tenant org/brand/entity integrity triggers enforced across all 16 V3 tenant tables; direct client writes revoked on OAuth/analytics/workflow_steps/generation_configs; Writers blocked from self-approving; approved keyword sets, keyword items, and outlines are immutable and non-deletable; two-tenant RLS verified with real isolated fixtures.
5. **Growth Brain, Workflow Worker & Stripe Raw-Body Webhooks**: Full Google OAuth CSRF nonce/callback/token-refresh/GSC+GA4 sync lifecycle, atomic `claim_next_workflow_run` worker (`POST /api/ops/worker/tick`), and exact raw-body Stripe HMAC-SHA256 webhook verification with atomic deduplication and `org_subscriptions` updates implemented and integration-tested.

## Remaining Genuine Blockers (`LIVE_EXTERNAL_BLOCKED`)
1. **Hosted Supabase DDL Push (`00013`–`00020`)**: Hosted project `dmtmlrzrfztmcdqfixgw` is currently at migration `00012`. Pushing `00013`–`00020` requires `DATABASE_URL` or a Supabase CLI access token.
2. **Live Google OAuth / GSC / GA4 Verification (`OR-P11`)**: Requires `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GSC_SITE_URL`, and `GA4_PROPERTY_ID`.
3. **Live Stripe Sandbox Checkout / Webhook Verification (`OR-P12`)**: Requires `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
