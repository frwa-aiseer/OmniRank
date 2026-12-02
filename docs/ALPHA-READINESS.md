# OmniRank Alpha Readiness Report (OR-W01 V3.3 Deployment Readiness & Real User Acceptance)

**Date**: 2026-12-02  
**Database Migrations Verified (Isolated PostgreSQL 17 + pgvector)**: `00001..00023` (24 ordered SQL migrations, `71/71` public tables with RLS)  
**Hosted Supabase Project (`dmtmlrzrfztmcdqfixgw`) Deployed Range**: `00001..00012` (pending explicit operator authorization for `00013..00023`; see [HOSTED-DEPLOYMENT-PREFLIGHT.md](./HOSTED-DEPLOYMENT-PREFLIGHT.md))  
**Test Suite**: `26/26` test files passed, `347/347` tests passed, `0` failures (`tsc --noEmit` clean, `NODE_ENV=production bun run build` clean)

---

## Verification Matrix Summary

| Area | Code Implemented | PostgreSQL Verified | HTTP Contract Verified | Emulator Verified | Browser Verified | Actual External Integration Verified | Credential-Dependent Blocker |
|---|---|---|---|---|---|---|---|
| 1. 5-Field Cron & Brand Timezone Scheduling | YES | YES | YES | NO | NO | NO | None |
| 2. Generation Deliverables, Claim-Source Citations, Cost & HTTP 202 Lease Fencing | YES | YES | YES | NO | YES | YES (Live OpenRouter) | None |
| 3. Real WordPress Publishing (`@wp-playground/cli`), Worker Recovery & Slug Guard | YES | YES | YES | YES | YES | YES (Real WordPress 6.x on `127.0.0.1:9400`) | None |
| 4. BlockNote Editor, Reload Recovery, Brand/Evidence Audits & Approval | YES | YES | YES | NO | YES | YES (Live OpenRouter) | None |
| 5. Growth Brain (Google OAuth, GSC + GA4 Sync) | YES | YES | YES | NO | NO | NO | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GSC_SITE_URL`, `GA4_PROPERTY_ID` |
| 6. Stripe Sandbox Billing & Webhooks | YES | YES | YES | NO | NO | NO | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, Stripe Price IDs |
| 7. Hosted Supabase DDL Deployment (`00013..00023`) | YES | YES (Isolated PG17) | NO | NO | NO | NO | Operator deployment authorization for `dmtmlrzrfztmcdqfixgw` |

---

## Live End-to-End Browser & Real WordPress Evidence (OR-W01 V3.3)

1. **Real WordPress Playground (`@wp-playground/cli` on `http://127.0.0.1:9400`)**:
   - Verified App Password authentication (`admin`), media upload (`id=4`), draft create & update (`id=5`), future scheduled post (`id=7`, `status='future'`), worker scheduled publish + idempotent retry (`remotePostId='8'`), and public HTML retrieval (HTTP `200`, `70936` bytes).
2. **Authenticated Browser E2E Journey (`http://127.0.0.1:3000` -> `http://127.0.0.1:9400`)**:
   - Signed in as `e2e@omnirank.local` (`Acme Cloud Alpha / Acme Cloud`).
   - Ingested `https://www.finops.org/introduction/what-is-finops/` (`HTTP 201`, Opportunity `4d1fd69b-1f4f-48a9-8eba-0fae026adab9`).
   - Generated & approved 25 source-backed keywords, generated & approved OpenRouter SEO/GEO outline, selected all 4 deliverables, and generated article `3d8d8220-fa40-4866-8710-38b32277aa53` (`cloud-finops-tagging-and-unit-economics-governance-2ad5ed`).
   - Verified BlockNote editor population (headings, paragraphs, 3-row Summary Table, citation block), edited paragraph + reloaded page (`F5`) confirming `[E2E persistence check]` persisted across reload.
   - Executed Evidence Audit (`Verified`) and Brand Audit (`100/100`), approved `v2` (`4a207f5d-7d80-4277-b7b2-f0928b52f238`).
   - Scheduled publication (`c96c0add-3b78-40d0-b9fe-f03215b7e7e2`) -> automatic background scheduler (`scheduler-worker-14178`) dispatched to real WordPress Playground -> `PUBLISHED` (`Post #4`, `http://127.0.0.1:9400/cloud-finops-tagging-and-unit-economics-governance-2ad5ed/`, HTTP `200`).
3. **Bugs Discovered & Fixed During V3.3 Browser Testing**:
   - `SupabaseArticleRepository.validateBrandRefs` now accepts `sourceRefs` from `knowledge_chunks`, `knowledge_documents`, and `research_sources` (fixing `HTTP 500 "Missing, inaccessible, or foreign reference"` during live article generation).
   - `DEFAULT_FREE_ROUTE.paidFallback` updated from deprecated `google/gemini-2.0-flash-001` to `openai/gpt-4o-mini`.
   - `ArticleEditorView.tsx` citation block renderer no longer prepends duplicate `[Citation]: ` prefixes on reload.
