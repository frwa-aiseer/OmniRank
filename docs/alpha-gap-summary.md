# OmniRank Alpha Consolidated Recovery & Acceptance Gap Summary (`OR-R01-ACCEPTANCE`)

## 1. Executive Summary

All code, forward migration (`20261128000018_or_r01_acceptance_hardening.sql`), CI database infrastructure, and automated behavioral/security test requirements for `OR-R01-ACCEPTANCE` have been implemented while preserving all existing working subsystems (BlockNote editor, Content Opportunities Kanban UI, Research Engine, OpenRouter, Quality Audits, and WordPress Publishing).

Because this sandbox environment does not have live external credentials (`OPENROUTER_API_KEY`, hosted Supabase keys, GSC/GA4 OAuth, Stripe Sandbox keys), `psql`, or git remote push configured, **live external checks and GitHub Actions execution remain explicitly marked pending** in `docs/alpha-requirements-matrix.json` until executed in CI and against live credentials.

---

## 2. Hardened Acceptance Pillars

### 1. CI Database Infrastructure (`.github/workflows/ci.yml`, `scripts/ci-bootstrap-postgres.sql`, `scripts/ci-init-test-db.mjs`)
- Provisioned a `pgvector/pgvector:pg17` service container in GitHub Actions with health checks and `postgresql-client`.
- Created reproducible `scripts/ci-bootstrap-postgres.sql` (extensions `uuid-ossp`, `pgcrypto`, `vector`; Supabase-compatible `anon`/`authenticated`/`service_role` roles; `auth` schema/tables/`uid()`/`role()`/`jwt()`; `storage` schema/tables/`foldername()`).
- Created `scripts/ci-init-test-db.mjs` to recreate `omnirank_test`, apply the bootstrap SQL, and replay all ordered migrations (`supabase/migrations/*.sql`) with `ON_ERROR_STOP=1`.
- Preserved all real PostgreSQL SQL tests without skipping or weakening them and expanded them to assert migration `00018` privileges, role bypass rejections, budget RPCs, and atomic publishing job claims.

### 2. OpenRouter Budget, Structured Validation, ZDR Privacy & Embeddings
- Added `public.ai_budget_reservations` and advisory-locked `reserve_ai_budget` / `reconcile_ai_budget` RPCs (`service_role` only) in migration `00018`.
- Added shared `src/server/omnirouter/budget-ledger.ts` used by both `OmniRouter` and `OpenRouterEmbeddingProvider` to enforce concurrency-safe pre-flight reservations, post-call reconciliation against actual provider spend, and fail-closed behavior whenever budget/ledger data is unavailable.
- Configured free OpenRouter routes by default (`openrouter/free` -> `meta-llama/llama-3.3-70b-instruct:free`); bounded paid fallback requires explicit opt-in (`allowPaidFallback: true`).
- Enforced strict ZDR (`provider: { data_collection: "deny", zdr: true }`) on every OpenRouter chat and embedding call without silent bypass (`ZDR_POLICY_UNAVAILABLE`).
- Hardened `openrouter-adapter.ts` to reject malformed or schema-invalid structured outputs (`INVALID_STRUCTURED_OUTPUT`) so OmniRouter logs the failed attempt and triggers controlled fallback.
- Made `OpenRouterEmbeddingProvider` the default Alpha embedding provider and prohibited silent fallback to direct Gemini in live Alpha mode for both chat and embeddings.

### 3. Trusted Quality Audits (`brand_audits`, `evidence_audits`, `approve_article_version`)
- Revoked direct `INSERT` on `brand_audits` and `evidence_audits` from `PUBLIC`, `anon`, and `authenticated` in migration `00018`.
- Added `audit_source` (`server_trusted` | `legacy_client`), `executed_by`, and `evidence_audits.verified_claim_ids`.
- Added narrow role-checked `service_role` RPCs (`record_trusted_brand_audit`, `record_trusted_evidence_audit`) invoked exclusively by Express routes after verifying caller JWT, server-derived `organizationId`, and brand role.
- Tightened `approve_article_version` to fail closed unless exact-version `server_trusted` Brand and Evidence audits exist with zero blocking policy violations and zero unsupported claims.

### 4. WordPress Publishing Integrity & SSRF Protection
- Removed all mock-accommodating `try/catch` and optional-method authorization skips from `PublishingService`; every DB read (`articles`, `article_versions`, `integrations`, `approval_requirements`, `brand_audits`, `evidence_audits`, `protected_credentials`) fails closed on missing rows or DB errors.
- Added atomic DB-authoritative `claim_publishing_job`, `complete_publishing_job`, and `fail_publishing_job` RPCs in migration `00018` with PostgreSQL advisory locking (`pg_advisory_xact_lock(hashtext(p_idempotency_key))`), eliminating cross-process duplicate publication and checking every write result.
- Classified ambiguous remote network/5xx errors as `ambiguous` and enforced strict slug-based remote reconciliation on retry so retries update existing posts instead of creating duplicates.
- Added `src/server/publishing/endpoint-security.ts` enforcing HTTPS for public hosts, blocking private/RFC1918/loopback/metadata/CGNAT/IPv6-ULA ranges and DNS rebinding, using `redirect: "manual"` to reject unsafe/cross-origin redirects, and permitting local WordPress loopback only in explicit test environments (`ALLOW_LOCAL_WORDPRESS_TEST=true` / non-production test mode).

---

## 3. Pending Live External Checks & Next Phases

Before marking `OR-R01` `PASS` and automatically continuing to `OR-P11` (GSC & GA4), `OR-P12` (Supabase Queues/Cron & Stripe Sandbox), and `OR-P13` (Full Alpha Acceptance):
1. Push to GitHub and confirm the `OmniRank CI` workflow passes on `ubuntu-latest` with `pgvector/pgvector:pg17` executing all SQL tests in `omnirank_test`.
2. Provide authorized hosted Supabase access and deploy migrations `00001..00018`, then verify private Supabase Storage isolation live.
3. Provide `OPENROUTER_API_KEY` to verify minimal live OpenRouter spend within the existing $5 credit cap.
4. Execute the authenticated browser journey (Brand Brain -> Opportunity -> Research -> Brief -> OpenRouter -> Quality -> Approval -> WordPress).
