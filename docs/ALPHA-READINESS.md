# OmniRank Alpha Readiness Report (OR-W01 V3.2 Release Closure)

**Date**: 2026-12-01  
**Database Migrations Verified (Isolated PostgreSQL 17 + pgvector)**: `00001..00022` (23 ordered SQL migrations)  
**Hosted Supabase Project (`dmtmlrzrfztmcdqfixgw`) Deployed Range**: `00001..00012` (pending explicit deployment authorization + `DATABASE_URL`/CLI token)  
**Test Suite**: `25/25` test files passed, `342/342` tests passed, `0` failures (`tsc --noEmit` clean, production `bun run build` clean)  
**Live OpenRouter Cumulative Alpha Spend**: `$0.00252455` / `$5.00` (`$4.9975` remaining, strict ZDR verified)

---

## Verification Matrix Summary

| Area | Code Implemented | DB Verified (PG17) | HTTP Integration Verified | Browser Verified | Live External Verified | Credential Blocker |
|---|---|---|---|---|---|---|
| 1. Background Scheduled Publishing (Trusted Worker + Local WP) | YES | YES | YES | YES | YES (Local WP) | None |
| 2. Generation Idempotency, Validation & Failure Recovery | YES | YES | YES | YES | YES (OpenRouter) | None |
| 3. Genuine Recurring Scheduler & Worker Lease Fencing | YES | YES | YES | YES | YES (Local Stack) | None |
| 4. Content Generation (Web Discovery, Continuity, Subagents, SVG, Deliverables) | YES | YES | YES | YES | YES (OpenRouter) | None |
| 5. Growth Brain (Google OAuth, Property Auth Validation, GSC/GA4 Sync) | YES | YES | YES | NO | NO | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GSC_SITE_URL`, `GA4_PROPERTY_ID` |
| 6. Stripe Sandbox Webhook (Recoverable Processing & Retry) | YES | YES | YES | NO | NO | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| 7. Security Regressions (Latest Audits, `workflow_runs` Lock-Down, Race Locks) | YES | YES | YES | YES | YES | None |
| 8. Hosted Supabase DDL Deployment (`00013..00022`) | YES | YES (Isolated PG17) | YES (Isolated PG17) | YES (Isolated PG17) | NO | `DATABASE_URL` / Supabase CLI token & explicit deploy authorization |

---

## Live End-to-End Browser & Runtime Evidence (OR-W01 V3.2)

An authenticated browser journey was executed on `http://127.0.0.1:3000` backed by PostgreSQL 17 (`omnirank_test` with all 23 migrations `00001..00022`), live OpenRouter (`openai/gpt-4o-mini`, strict ZDR enabled), and a real local WordPress REST server:

1. **Reference URL Ingestion**: `POST /api/workflow/discovery/.../manual` (`https://example.com`) -> HTTP `201` (`opportunity.id`: `49954f55-7ad0-455f-a5d3-0c0edac05c62`).
2. **Keyword Research & Approval**: `POST /api/workflow/keywords/.../analyze` -> HTTP `201` (14 source-backed keywords); `POST .../approve` -> HTTP `200` (`APPROVED`).
3. **Live OpenRouter Outline & Approval**: `POST /api/workflow/outlines/.../generate` -> HTTP `201` (`openai/gpt-4o-mini`); `POST .../approve` -> HTTP `200` (`APPROVED`).
4. **Live OpenRouter Article Generation -> Populated BlockNote Editor**: `POST /api/workflow/generate-article/...` -> HTTP `201` (`article.id`: `4ba0b37b-7e44-46ae-be13-1f0f01798da3`, cost `$0.00054570`), opening populated BlockNote editor with 9 canonical blocks.
5. **Exact-Version Audits & Immutable Approval**: Brand Audit (`f9bfbb8c-...`, `server_trusted`, 100/100) + Evidence Audit (`6bbf3199-...`, `server_trusted`, 100/100) bound to version `da36d3f2-7df0-44ce-9c5d-591a5173fa97` -> `POST .../approve-version` -> HTTP `200`.
6. **Scheduled Local WordPress Publication via Automatic Recurring Scheduler**: `POST /api/workflow/schedule/...` -> HTTP `200` (`job.id`: `d5faeb94-a4bd-4d81-9be4-58b3cc6ea0ea`); automatic recurring scheduler (`scheduler-worker-39752`) claimed and dispatched the due job without manual Run Now -> `articles.status = 'published'`, `publishing_jobs.status = 'completed'`, `cms_content_mappings.remote_post_id = '101'`, and verified Gutenberg HTML served by the local WordPress endpoint.

### Real Runtime Bugs Found & Fixed During V3.2 TDD + Browser Verification
- `protected_credentials.encrypted_secret` (`BYTEA` in PostgreSQL) hex-decoding (`\x...`) fixed in `decryptCredentialSecret`.
- OpenRouter plugin discriminator fixed from `response_healing` to `response-healing` (verified live against OpenRouter API).
- `schema-validator.ts` prose-colon false-positive URI rejection fixed while preserving all 43 unsafe HTML/URI security tests.
- `ArticleEditorView.tsx` Brand & Evidence audit handlers updated to pass target `versionId` (`versions[0]?.id`) so exact-version approval succeeds end-to-end.
