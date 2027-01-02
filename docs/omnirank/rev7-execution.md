# OmniRank V4.3 Rev.7 — Execution Ledger & Baseline Audit (`OR-R7-00` → `OR-R7-03`)

**Document Status**: Active Execution Contract, Baseline Audit & Sequential Task Ledger  
**Specification Target**: OmniRank V4.3 Rev.7 (31 December 2026) & ALLIN Integration Standard v1.0 (`ALLIN-ECO-ARCH-001`)  
**Audit / Update Timestamp**: `2027-01-02`  
**Current Promoted `origin/main` Baseline `HEAD`**: `f8c671a7aeda2832556d43d325d62452f036cd6b` *(implementation `OR-R7-02`: `cc7453bd471807573bbbc1ae9f3f0cb5c1cfab16`; `OR-R7-01`: `44f0592952f69fb0c6b5ca7435ab4faa86753af3`; `OR-R7-00`: `8f8e9f499b43c50bf1c8cfec956091e1478204ea`)*  
**Production Live Domain**: `https://omnirank.pycodeai.com` *(Railway auto-deploy from `origin/main` + Hosted Supabase `dmtmlrzrfztmcdqfixgw`)*  
**Working Branch / Worktree**: `omnirank_rev7_audit_docs` (`/Users/apple/.gemini/antigravity/worktrees/OmniRank/omnirank_rev7_audit_docs`), integrated cleanly into `main` (`/Users/apple/Desktop/OmniRank` → `origin/main`) without force-push  
**Authoritative Program Size**: `OR-R7-00` + `65`-Task Prompt Sequence (`OR-R7-01`..`OR-R7-65`; tasks are logged verbatim as prompted and never inferred ahead of time)  
**Active Task**: `OR-R7-03` *(Durable Job Runner Extensions: Dependency States, Idempotency Keys, Checkpointed Artifacts, Retries, Cancellation & Append-Only Audit Events)*  
**Next Task ID After `OR-R7-03`**: `OR-R7-04` *(Awaiting authoritative prompt — stop after `OR-R7-03`)*

---

## 1. Reference Specifications & Blocker Registry

| Reference Document | Location / Identifier | Pages / Scope Audited | Access & Verification Status |
|---|---|---|---|
| **Rev.7 Master Architecture (Vol. 01)** | `/Users/apple/Downloads/OmniRank_Rev7_Master_Architecture.pdf` | All `81` pages read (focus: pp. `2`, `3–12`, `45–56`, `67–73`, `74–81`) | **VERIFIED** (`V4.3 Rev.7`, dated `31 December 2026`) |
| **Rev.7 UI/UX Visual Specification (Vol. 02)** | `/Users/apple/Downloads/OmniRank_Rev7_UI_UX_Visual_Specification.pdf` | All `76` pages read (focus: pp. `2`, `3–26`, `40–54`, `64–70`, `72–76`) | **VERIFIED** (`V4.3 Rev.7`, dated `31 December 2026`) |
| **ALLIN Digital Business Ecosystem — Architecture & Cross-Application Integration Standard v1.0** | `/Users/apple/Downloads/ALLIN_Ecosystem_Architecture_Integration_Standard_v1.0.docx` *(Doc ID: `ALLIN-ECO-ARCH-001`; replaces Drive link `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` which returned `404` in `OR-R7-00`)* | All `19` pages read (§1–§26 + Appendices A, B, C, D) | **VERIFIED in `OR-R7-01`** *(Missing-reference blocker from `OR-R7-00` **RESOLVED**; `Controlled Baseline v1.0`, dated `07 October 2026`, Owner: `ALLIN Integrated Solutions`)* |

### Authoritative ALLIN Integration Standard Rules (`ALLIN-ECO-ARCH-001` v1.0)
1. **Three-Application Ecosystem (§1, §3, §23, §24)**:
   - **OmniRank / Digital Marketing**: Demand generation, Brand Brain, marketing evidence/content policy, SEO/GEO, content, campaigns, marketing opportunity intelligence, and publishing/growth analytics. *Must never become a sales CRM, accounting ledger, or project-delivery ERP.*
   - **ALLIN Business Development Hub / CRM**: Lead acceptance, commercial qualification, freelance/employment/B2B opportunity pipeline, proposals/CVs/quotes, and `CONTRACT_WON` handoff.
   - **ERP 4.0**: Activated client master, operational delivery/projects/inventory, invoices, payments, accounting journals, and authoritative enterprise financial truth.
   - Do not merge the three applications into one codebase and do not split a 4th user-facing app unless §24 split signals are materially proven.
2. **Shared Enterprise Identity & Extensibility (§4, §5, §6, Appendix A)**:
   - Parent organization: `ALLIN Integrated Solutions`; current operating brands include `DEENELSO`, `PyCodeAi.com`, and `Altequal.com`, plus unlimited future digital/physical brands and configurable business models (`business_model_id`). **Never hard-code current brands or a single revenue/pipeline model into business logic.**
   - Permanent relational keys (`organization_id`, `brand_id`, `person_id`, `user_id`) must be preserved; display names are never used as primary/foreign keys. Shared identity pairs with separate least-privilege application roles.
3. **End-to-End Lineage & External References (§8, §9, Appendix A)**:
   - Commercial lineage chain: `campaign_id` → `lead_id` → `opportunity_id` → `contract_id` / `order_id` → `project_id` → `invoice_id` → `payment_id`.
   - External platform identifiers are stored separately (`source_system`, `source_channel`, `source_record_id`, `source_url`) and never replace ALLIN internal primary keys.
   - Important records use controlled status enums, explicit version identifiers, `schema_version` on cross-system payloads, `actor_type` (`human` / `system_workflow` / `integration` / `ai_agent`) + `actor_id` audit fields (§15), and soft archive/deactivation rather than destructive deletes.
4. **Cross-App Event Catalogue & Sync Rules (§11, §12, Appendix B)**:
   - **Zero direct cross-database writes**. Communicate exclusively via versioned APIs, webhooks, and idempotent events with retry/dead-letter visibility, `sync_status` / `last_sync_at`, and server-side revocable credentials.
   - Canonical cross-app events touching OmniRank: `MARKETING_LEAD_CREATED` (OmniRank → BD Hub), `LEAD_ACCEPTED` & `LEAD_QUALIFIED` & `OPPORTUNITY_CREATED` (BD Hub → OmniRank attribution), and `PAYMENT_RECEIVED` & `REVENUE_ATTRIBUTED` (ERP → BD Hub / OmniRank).
5. **Automation Modes, Risk Classes & Release Discipline (§13, §14, §16, §17, §19)**:
   - Progression: `Manual` → `Copilot` (default for committing/external actions) → `Autopilot` (only after proven reliability, auditability, and kill switches).
   - Risk classes: `AUTO` (low-risk internal ops), `HUMAN-APPROVE` (publishing, external messaging, proposals, pricing recommendations), `HUMAN-ONLY` (legal/financial commitments, contract signatures, sensitive permissions).
   - Release path: `Development` → `Feature Branch / Preview` → `Staging / Test` → `Approval + Backup + Migration Check` → `Production` → `Monitor / Verify / Rollback`. Never wipe legitimate production data.

---

## 2. Execution Governance & Mandatory Per-Task Protocol

### 2.1 Pre-Task Cross-Application Impact Check (`ALLIN-ECO-ARCH-001` §26.2 — Mandatory Before Every Task)
Before editing code or schema for any `OR-R7-XX` task, record the 13-field **Cross-Application Impact Check** in Section 5:
1. **Primary application**: `OmniRank`
2. **Feature / module**: Exact scope changing
3. **Authoritative data owner**: `OmniRank` / `BD Hub` / `ERP 4.0` / external platform
4. **Shared IDs affected**: `organization_id`, `brand_id`, `user_id`, `campaign_id`, `lead_id`, `opportunity_id`, `source_system`, `source_record_id`, etc.
5. **Other apps affected**: `No` or explicit `BD Hub` / `ERP 4.0` impact
6. **Events/APIs affected**: Endpoints / `ALLIN-ECO-ARCH-001` Appendix B events and `schema_version`
7. **Backward compatibility**: `Compatible` / `Migration required` / `Breaking`
8. **Database migration**: `None` / `Additive` (`00028+`) / `Transformative` *(destructive prohibited without explicit approval)*
9. **Historical-data impact**: `None` / `Backfill` / `Version change`
10. **Security/permission impact**: RLS, org/brand roles, server-only secrets, external scopes
11. **Automation/approval impact**: `Manual` / `Copilot` / `Autopilot` and `AUTO` / `HUMAN-APPROVE` / `HUMAN-ONLY` gates
12. **Testing required**: Focused behavioral, unit, PostgreSQL 17 RLS integration, UI/regression, build
13. **Rollback plan**: Forward-fix / branch revert / snapshot restore path

### 2.2 Non-Negotiable Engineering Rules
1. **Reuse Working Features (`VERIFY-ONLY`)**: Capabilities already working and passing regression tests remain `VERIFY-ONLY` and are extended rather than duplicated or rebuilt.
2. **Preserve Routes & BlockNote Canvas**:
   - Preserve all 9 canonical UI routes, 8 legacy deep-link redirects (`src/lib/navigation/router.ts`), and 175 Express endpoints.
   - Preserve the 3-column `@blocknote/*` (`^0.55.0`) `ArticleEditorView` (`Outline/Blocks/Versions` left rail, BlockNote center surface, `Studio Tools` right rail, `inline`/`floating`/`fullscreen` modes, `ArticleEnvelope` structured JSON).
3. **Additive Forward-Only Migrations & RLS Preservation**:
   - Never rewrite existing migrations `00001..00027`; add only reviewed, necessary, additive forward migrations (`00028+`) with explicit backup/rollback notes, validate first against isolated local PostgreSQL (`omnirank_test`), and apply additively to hosted Supabase (`dmtmlrzrfztmcdqfixgw`) before/alongside production verification.
   - 100% of `public` tables must enforce `ENABLE ROW LEVEL SECURITY` (`rowsecurity = true`) scoped to `organization_id` (hard tenant boundary) and `brand_id` (operational boundary).
   - Every `SECURITY DEFINER` function must set `search_path = ''`, explicitly authorize `auth.uid()`, use fully qualified table names, and `REVOKE EXECUTE` from `PUBLIC` and `anon`.
4. **Server-Only Secrets**: Keep integration credentials encrypted (`AES-256-GCM`, `enc:v1:`) in `protected_credentials` and provider keys in server environment variables; never expose secrets in client bundles, logs, prompts, or commits.
5. **No Fake or Fabricated Data**: Unavailable metrics, missing connectors, or unverified claims return explicit `unavailable` / `not_available` / `unscored` / `investigate` states—never fake `0`, synthetic KD, LLM-guessed scores, or fabricated citations/revenue.
6. **Authoritative Release & Live Deployment Policy (`OR-R7-02` Through `OR-R7-65`)**:
   - Replaces earlier `OR-R7-00/01` audit-only feature-branch isolation wording for all remaining Rev.7 micro-prompts:
   - **Step A**: Start from the current verified `main` baseline and log the 13-field `ALLIN-ECO-ARCH-001` §26.2 Cross-Application Impact Check in Section 5.
   - **Step B**: Implement cleanly, test locally (focused behavioral tests + `bun run lint` + `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun run test` + `bun run build`), and stop immediately if any test, lint, build, or security check fails.
   - **Step C**: Commit verified green changes and integrate into `origin/main` **without force-push** (`git merge --ff-only` / clean fast-forward).
   - **Step D**: Apply only reviewed, necessary, additive migration changes (`00028+`) to hosted Supabase (`dmtmlrzrfztmcdqfixgw`) with documented rollback SQL and `100%` RLS preserved; use isolated test data only and **never overwrite or wipe live customer data**.
   - **Step E**: Allow Railway auto-deployment from `origin/main` to reach `ACTIVE`, then live-verify `https://omnirank.pycodeai.com` (health, auth/RLS gates, UI/API behavior).
7. **Status Taxonomy**: `PASS`, `FAIL`, `BLOCKED`, `BLOCKED-LIVE` (missing/unverified real external third-party credentials — never marked live `PASS`), and `VERIFY-ONLY`.
8. **Per-Task Evidence Ledger & Stop Gate**:
   - Record exact commands, pass/fail counts, changed files, commit hash, migration status, Railway deployment status, and `https://omnirank.pycodeai.com` live verification evidence in Section 5.
   - **Stop after each micro-prompt** is live-verified and recorded; never start the next `OR-R7-XX` task ahead of its prompt.

### 2.3 Canonical Micro-Prompt Execution Template (`OR-R7-02` .. `OR-R7-65`)
Every remaining `OR-R7-XX` micro-prompt follows this exact execution template:
1. Verify `origin/main` baseline `HEAD` and `https://omnirank.pycodeai.com/api/health` (`HTTP 200`).
2. Record the 13-field `ALLIN-ECO-ARCH-001` §26.2 Cross-Application Impact Check in `docs/omnirank/rev7-execution.md`.
3. Reuse/extend working modules and preserve canonical routes + 3-column BlockNote Canvas (`ArticleEditorView`).
4. If schema changes are required: write additive forward migration `supabase/migrations/202612280000XX_<slug>.sql` with `ENABLE ROW LEVEL SECURITY`, tenant/brand integrity checks, and documented non-destructive rollback SQL; verify on `omnirank_test` and regenerate `src/types/generated/database.types.ts`.
5. Run focused behavioral tests + `bun run lint` + `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun run test` + `bun run build`.
6. Commit green work, integrate into `origin/main` without force-push, apply additive migration (if any) to hosted Supabase preserving all customer data and RLS, wait for Railway auto-deployment (`ACTIVE`), and live-verify `https://omnirank.pycodeai.com` using isolated checks.
7. Record commit SHA, test counts, and live verification evidence in `docs/omnirank/rev7-execution.md`, report exact evidence, and **stop**.

---

## 3. Baseline Audit (`OR-R7-00`, Updated with `OR-R7-01` Verification)

### 3.1 Repository, Worktrees, Branch & Environment Baseline

| Dimension | Audited Value / State | Verification Evidence |
|---|---|---|
| **GitHub Remote (`origin`)** | `https://github.com/frwa-aiseer/OmniRank.git` | `git remote -v` |
| **Promoted `origin/main` Baseline (`OR-R7-00/01`)** | `44f0592952f69fb0c6b5ca7435ab4faa86753af3` *(initial pre-Rev.7 baseline: `8f8e9f499b43c50bf1c8cfec956091e1478204ea`)* | `git rev-parse origin/main` |
| **Feature & Main Worktrees** | `/Users/apple/.gemini/antigravity/worktrees/OmniRank/omnirank_rev7_audit_docs` (`omnirank_rev7_audit_docs`) & `/Users/apple/Desktop/OmniRank` (`main`); `/Users/apple/OmniRank-daily-agent-20261227` preserved untouched | `git worktree list` |
| **Production Live Application (`https://omnirank.pycodeai.com`)** | Custom domain `https://omnirank.pycodeai.com` (Hostinger `CNAME` → Railway `7zb8mye7.up.railway.app`, Port `8080`, `APP_URL=https://omnirank.pycodeai.com`), auto-deploying from `origin/main` (`GET /api/health` HTTP `200`, `nodeEnv: "production"`, `authConfigured: true`). | Verified pre-`OR-R7-02` at `2027-01-02T11:11:09Z` |
| **Hosted Supabase (`dmtmlrzrfztmcdqfixgw`)** | `https://dmtmlrzrfztmcdqfixgw.supabase.co` migrated through `00027` (`75` tables + Auth `Site URL` / `Redirect URLs` set to `https://omnirank.pycodeai.com`). Additive migrations `00028+` applied per Section 2.2 Rule 6. | PostgREST `workspace_invitations` HTTP `200` + Auth URL check |
| **Isolated Local Staging DB (`omnirank_test`)** | Local PostgreSQL 17 (`/tmp:5432`) initialized reproducibly via `node scripts/ci-init-test-db.mjs` with all **28 migrations (`00001..00027`)**, extensions `pgcrypto 1.3`, `uuid-ossp 1.1`, `vector 0.8.2`, and **`75 / 75` `public` tables with `rowsecurity = true`**. | Verified in `OR-R7-01` via `ci-init-test-db.mjs` + `pg_tables` query |

### 3.2 Database Schema, Migrations, Functions & RLS Baseline
- **Migrations**: 28 forward SQL files in `supabase/migrations/` (`20260916000001_auth_tenancy_rls.sql` through `20261227000027_team_invitations_and_plan_names.sql`) — preserved intact with zero history edits.
- **Tables & Types**: **75 `public` tables** (`75 / 75` RLS enabled); `src/types/generated/database.types.ts` synchronized to all **75 tables** in `OR-R7-01` (resolving the missing `workspace_invitations` generated-type drift found in `OR-R7-00`).
- **Functions**: **82 SQL functions** (`17` in `authz.*`, `65` in `public.*`).

### 3.3 Routes, BlockNote Canvas, 24-Agent Map & Connectors Summary
- **Frontend Navigation (`src/lib/navigation/router.ts`, `Shell.tsx`)**: 9 canonical views (`content`, `overview`, `brand-brain`, `growth`, `integrations`, `settings`, `team`, `billing`, `auth`) + 8 legacy redirects preserved (`VERIFY-ONLY`).
- **Express API (`server.ts` + 11 routers)**: 175 total endpoints (`172` router handlers + `3` root routes). All 11 routers now enforce `authenticateRequest` after `OR-R7-01` fixed `site-renewal.ts`.
- **BlockNote Canvas (`src/components/views/ArticleEditorView.tsx`, `ContentView.tsx`)**: `@blocknote/core`, `@blocknote/react`, `@blocknote/mantine` `^0.55.0`; 16 `V1_BLOCK_TYPES`; 3-column layout (`Navigator` / `BlockNoteView` / `Studio Tools`); `inline`, `floating`, and `fullscreen` modes; canonical `ArticleEnvelope` JSON autosave & immutable `article_versions` (`VERIFY-ONLY`, with initial-title and saved-draft reload regressions fixed in `OR-R7-01`).
- **24 Canonical Rev.7 Agents & Connectors**: Complete baseline mapping and `BLOCKED-LIVE` external credential matrix recorded in `OR-R7-00` remain in force (`OpenRouter` paid/multimodal, live customer `WordPress`, interactive `Google OAuth GSC/GA4`, live `Paddle Sandbox` webhooks, `Semrush v4`, `DataForSEO SERP`, `AlsoAsked`, `Shopify`, `Affiliate/Ads`, and live `ALLIN BD Hub / ERP` endpoints are `BLOCKED-LIVE` until real staging credentials are supplied).
- **Baseline Screenshots (`OR-R7-00`)**: 11 committed desktop (`1440x900`) screenshots preserved in `docs/omnirank/assets/rev7-baseline/01..11`.

---

## 4. Authoritative Sequential Task Ledger (`OR-R7-00` + 65-Task Sequence)

> **Ledger Mapping Rule (Corrected in `OR-R7-01`)**: The authoritative Rev.7 implementation follows a **65-task prompt sequence** (`OR-R7-01` through `OR-R7-65`) preceded by baseline audit `OR-R7-00`. Earlier 15-task placeholder rows inferred from Master Architecture §19 summary tables have been removed. Only tasks explicitly issued by the operator are recorded below; later tasks (`OR-R7-02..65`) must **never** be inferred or implemented ahead of their prompt.

| Task ID | Authoritative Task Scope | Status | Commit Hash |
|---|---|---|---|
| **`OR-R7-00`** | Read Rev.7 Master/UI PDFs; audit current repo, branch, deployed revision, schema, routes, BlockNote Canvas, 24 agents, connectors, tests, and UI screenshots; establish `docs/omnirank/rev7-execution.md`. | **`PASS`** *(ALLIN doc reference resolved in `OR-R7-01`)* | `0204cbd95cdf8089039d7d058455c14b27bcc1cf` |
| **`OR-R7-01`** | Read `ALLIN_Ecosystem_Architecture_Integration_Standard_v1.0.docx` (`ALLIN-ECO-ARCH-001`) and update reference ledger & 65-task mapping; run full CI/test, lint, typecheck & build on fresh 28-migration `omnirank_test`; fix only confirmed baseline regressions; test login, brand selection, existing BlockNote editor, and saved draft; promoted to `origin/main` & `https://omnirank.pycodeai.com`. | **`PASS`** *(Promoted to `main` & live)* | `44f0592952f69fb0c6b5ca7435ab4faa86753af3` |
| **`OR-R7-02`** | Update release policy in execution guide; establish stable `tenant`/`organization`, `brand`, `content`, `run`, and `version` IDs plus typed artifact contracts for all 24 canonical English agent roles (Master pp. 9–12); map existing workers without duplicate services; test cross-tenant denial, artifact validation, missing version rejection, and old-record compatibility; deploy to `origin/main`, migrate hosted Supabase (`00028`), and live-verify `https://omnirank.pycodeai.com`. | **`PASS`** *(Promoted to `main` & live)* | `cc7453bd471807573bbbc1ae9f3f0cb5c1cfab16` |
| **`OR-R7-03`** | Extend existing durable job runner (`workflow_runs`, `workflow_steps`, `executeWorkflowWorkerBatch`, PostgreSQL RPCs) with required/optional dependency states, idempotency keys, persisted multi-step checkpointed artifacts (no simulated timers), worker-restart lease recovery & retries, history-preserving cancellation, and append-only `workflow_audit_events`; deploy to `origin/main`, migrate hosted Supabase (`00029`), and live-verify `https://omnirank.pycodeai.com`. | **`IN_PROGRESS`** | — |
| **`OR-R7-04` .. `OR-R7-65`** | *Awaiting authoritative per-task prompt — do not infer or pre-implement.* | `PENDING` | — |

---

## 5. Task Execution Log

### Task `OR-R7-00` — Rev.7 Specification Review, Baseline Audit & Execution Ledger
- **Summary**: Audited 81-page Master PDF & 76-page UI PDF, repository at `origin/main` `8f8e9f499b43c50bf1c8cfec956091e1478204ea`, 28 SQL migrations, 175 Express routes, 3-column BlockNote Canvas, 24 agent mappings, connector `BLOCKED-LIVE` gates, 30 test files (`369/369` tests), and captured 11 baseline screenshots under `docs/omnirank/assets/rev7-baseline/`.
- **Status**: **`PASS`** (with Drive link `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` logged `BLOCKED` pending local `.docx` delivery, subsequently resolved in `OR-R7-01`).
- **Commit Hash**: `0204cbd95cdf8089039d7d058455c14b27bcc1cf` on `origin/omnirank_rev7_audit_docs`.

---

### Task `OR-R7-01` — ALLIN Standard v1.0 Ingestion, CI Baseline Suite & Confirmed Baseline Regression Fixes

#### Pre-Task Cross-Application Impact Check (`ALLIN-ECO-ARCH-001` §26.2)
| Field | `OR-R7-01` Declaration |
|---|---|
| **Primary application** | `OmniRank / Digital Marketing` |
| **Feature / module** | Reference ledger update (`ALLIN-ECO-ARCH-001` v1.0), 65-task ledger correction, CI test/lint/typecheck/build baseline verification, and surgical fixes for confirmed baseline regressions across authentication middleware, multi-brand selection, local/demo opportunities & articles contract, BlockNote editor initial title, and saved-draft reload persistence. |
| **Authoritative data owner** | `OmniRank` (`organizations`, `brands`, `websites`, `articles`, `article_working_documents`, `article_versions`, `opportunities`, `seo_audits`). |
| **Shared IDs affected** | `organization_id`, `brand_id`, `user_id` (preserved unchanged across all queries, URL state, and RLS boundaries). |
| **Other apps affected** | `No` — strictly internal OmniRank baseline regression fixes; zero changes to `BD Hub / CRM` or `ERP 4.0`. |
| **Events/APIs affected** | Existing internal Express routes `/api/site-renewal/:brandId/*` (added missing `authenticateRequest`), `/api/opportunities/:brandId/*` (added non-live in-memory fallback), and client consumption of `/api/articles/:brandId/*` and `/api/tenancy/*`. Zero breaking contract changes. |
| **Backward compatibility** | `Compatible` — preserves all routes, payloads, UI layouts, and BlockNote `ArticleEnvelope` schema `1.0`. |
| **Database migration** | `None` — existing 28 SQL migrations (`00001..00027`) preserved untouched; regenerated `src/types/generated/database.types.ts` to match all `75` migrated tables (`workspace_invitations`). |
| **Historical-data impact** | `None` — zero production, DNS, Railway, or hosted Supabase writes. |
| **Security/permission impact** | Closes auth middleware omission on `siteRenewalRouter` (`401` when unauthenticated, `403` on foreign brand, `200` on authorized brand); removes unauthorized foreign demo tenant (`Nexus Ventures Corp`) from `Alex Rivera`'s client org dropdown while keeping foreign-tenant `403` fixture intact in `demoData.ts` / `tenancy.ts`. |
| **Automation/approval impact** | `None` — existing `HUMAN-APPROVE` exact-version publication gates (`approve_article_version`) untouched (`VERIFY-ONLY`). |
| **Testing required** | Fresh 28-migration `ci-init-test-db.mjs` bootstrap + `75/75` RLS SQL check + focused behavioral Vitest suite (`src/tests/or_r7_01_baseline_regressions.test.ts`) + full 31-file Vitest regression suite + `tsc --noEmit` + production `vite`/`esbuild` build + interactive browser E2E verification of Login, Brand Selection, Existing Editor, and Saved Draft on isolated local PostgreSQL-backed server (`localhost:3118`). |
| **Rollback plan** | Single self-contained commit on feature branch `omnirank_rev7_audit_docs` (revertable via `git revert` with zero DB migration side effects). |

#### Confirmed Baseline Failures Identified & Fixed (Preserving All UI, Routes & Migration History)
1. **`siteRenewalRouter` Missing `authenticateRequest` (`HTTP 401` on all `/api/site-renewal/:brandId/*` requests)**:
   - *Baseline Defect*: `src/server/routes/site-renewal.ts` was the only router among all 11 Express route modules without `router.use(authenticateRequest)`, leaving `req.securityContext` undefined and causing `GET /api/site-renewal/:brandId/sources`, `scan`, and `renew` to fail with `401 Authentication required` in both live and demo modes.
   - *Fix*: Registered `siteRenewalRouter.use(authenticateRequest)` in `src/server/routes/site-renewal.ts`.
2. **Local/Demo `GET /api/opportunities/:brandId` `HTTP 500` Failure**:
   - *Baseline Defect*: When `!isLiveSupabaseConfigured()`, `src/server/routes/opportunities.ts` queried `https://placeholder.supabase.co/rest/v1/opportunities`, throwing `HTTP 500` on Overview and Content Studio.
   - *Fix*: Added an isolated non-live in-memory opportunity repository fallback in `src/server/routes/opportunities.ts` when `!isLiveSupabaseConfigured()`, leaving live PostgreSQL / RLS queries untouched.
3. **Brand Selection & Multi-Org Context Regressions (`src/context/AppContext.tsx` & `src/components/views/ContentView.tsx`)**:
   - *Baseline Defects*: (a) In Demo Mode, `AppContext.tsx` exposed foreign org `Nexus Ventures Corp` (`222...222` / `Nexus AI Lab` `333...333`) in `Alex Rivera`'s switcher even though `DEMO_ORG_MEMBERS` intentionally excludes `Alex` from `Nexus` for cross-tenant `403` RLS tests, triggering `403` errors when selected; (b) in Live Supabase mode, switching `currentOrg` or `currentBrand` did not dynamically fetch that org's brands or that brand's websites, did not sync `brandId`/`orgId` into URL/saved navigation state across reloads, and left open drafts from the previous brand mounted in `ContentView`.
   - *Fix*: Scoped `AppContext.tsx` `initialOrgs`/`initialBrands` to `Alex`'s authorized `Acme Growth Media` brands (`Acme Cloud` & `Acme Security`, keeping `demoData.ts` untouched for RLS tests), added live brand/website fetch hooks + URL/`localStorage` persistence on org/brand switch, and closed stale cross-brand editor state in `ContentView.tsx`.
4. **Existing BlockNote Editor Initial Title & Saved-Draft Reload Regressions (`ContentView.tsx` & `ArticleEditorView.tsx`)**:
   - *Baseline Defects*: (a) `ContentView.tsx` bypassed `/api/articles/:brandId/*` when `!isLiveSupabase` in favor of volatile browser-memory `Map`s, breaking Kanban/Editor parity and losing all saved drafts on page reload; (b) opening a newly created article without a prior `article_working_documents` row initialized the BlockNote toolbar title to `"Untitled Article"` instead of `article.title`; (c) clicking `Save version` saved `article_versions` without flushing `article_working_documents`, so reloading within the `1.5s` autosave debounce lost the working draft; (d) `ArticleEditorView.getAuthToken()` sent `Bearer undefined` instead of `Bearer demo-token` on non-live audit endpoints.
   - *Fix*: Unified `ContentView.tsx` draft/working-doc/version calls through `/api/articles/:brandId/*` (with offline fallback), passed `key={editingArticle.id}` and `initialTitle={editingArticle.title}` to `ArticleEditorView`, persisted the working document inside `handleSaveVersion` and on dirty unmount, fell back to `versionList[0]?.content` when `workingDoc` is absent, and added non-live `"demo-token"` fallback in `ArticleEditorView.getAuthToken()`.
5. **Growth Tab URL Sync (`src/components/views/GrowthView.tsx`)**:
   - *Baseline Defect*: Clicking `Existing Content Audit & Renewal` did not update `?section=renewal` in the URL.
   - *Fix*: Wired `navigate({ view: "growth", section: "renewal" | undefined })` on Growth tab switch.
6. **Generated Database Types Drift (`src/types/generated/database.types.ts`)**:
   - *Baseline Defect*: `database.types.ts` had `74` tables and omitted `public.workspace_invitations` from migration `00027`.
   - *Fix*: Regenerated `src/types/generated/database.types.ts` via `PGDATABASE=omnirank_test bun run gen:db-types` (`75` tables, `38` public RPCs).

#### Login, Brand Selection, Existing Editor & Saved Draft Verification Evidence
- **Automated Behavioral Tests (`src/tests/or_r7_01_baseline_regressions.test.ts` — `3 / 3` passed)**:
  1. Local/demo contract: `GET /api/opportunities/:brandId` (`200`), `GET /api/site-renewal/:brandId/sources` (`200` on `Acme Cloud` & `Acme Security`, `403` on foreign `Nexus AI Lab`).
  2. Local/demo draft persistence: `POST /api/articles/:brandId` (`201`) → `PUT .../autosave` (`200`) → `POST .../versions` (`201`) → `GET .../working-document` (`200`, blocks & title intact) + cross-brand isolation.
  3. Real PostgreSQL 17 (`omnirank_test` via `PgSupabaseGateway`, `NODE_ENV=production`, `DEMO_MODE=false`): unauthenticated `401` gate → real `supabase.auth.signUp` & `signInWithPassword` login → multi-brand creation & listing (`Brand One`, `Brand Two`) → `/api/site-renewal/:brandId/sources` (`401` anon, `403` User B, `200` User A) → BlockNote `ArticleEnvelope` draft creation, autosave v1, milestone v1, edited autosave v2, reload verification, version v1 restore, and deterministic SEO audit.
- **Interactive Local Staging Browser E2E (`http://localhost:3118` backed by `PgSupabaseGateway` + `omnirank_test`, zero external calls)**:
  1. **Login**: Signed in via `/auth` as `staging-r701@omnirank.local` → landed in `ALLIN Staging Org` / `PyCodeAI Staging` (`Workspace Secure`, all tenancy/article calls `HTTP 200`).
  2. **Brand Selection**: Switched `#brand-switcher-btn` from `PyCodeAI Staging` (`bbbb1111-...`) to `Altequal Staging` (`bbbb2222-...`), reloaded browser, confirmed `Altequal Staging` stayed active, opened `/growth?section=renewal` and confirmed `GET /api/site-renewal/bbbb2222-.../sources` returned `HTTP 200` and rendered live Google Search Central Blog rules.
  3. **Existing Editor & Saved Draft**: Switched back to `PyCodeAI Staging`, created `OR-R7-01 Staging Draft Persistence Check` via `Write Manually` (`POST /api/articles/...` `201`), verified toolbar title initialized to `OR-R7-01 Staging Draft Persistence Check` (not `Untitled Article`), inserted Heading block & typed `Saved draft body verified across reload`, clicked `Save version` (`PUT .../autosave` `200` + `POST .../versions` `201`), reloaded the browser page, and verified the title, BlockNote heading content, and `v1 — Milestone 1` reloaded intact with zero console or network errors.

#### Exact CI / Test / Lint / Build Commands & Results (`OR-R7-01`)
1. **Fresh 28-Migration Staging DB Bootstrap & RLS Check**:
   - Command: `PGDATABASE=omnirank_test node scripts/ci-init-test-db.mjs`
   - SQL Check: `SELECT COUNT(*) AS total_public_tables, COUNT(*) FILTER (WHERE rowsecurity = true) AS public_tables_with_rls FROM pg_tables WHERE schemaname = 'public';`
   - Result: **PASS** — `28` migrations applied cleanly; extensions `pgcrypto 1.3`, `uuid-ossp 1.1`, `vector 0.8.2`; **`75 / 75` `public` tables have `rowsecurity = true`**.
2. **Focused `OR-R7-01` Behavioral Regression Suite**:
   - Command: `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun x vitest run src/tests/or_r7_01_baseline_regressions.test.ts`
   - Result: **PASS** — **`1` test file passed (`1` total); `3` tests passed, `0` failed**.
3. **TypeScript Typecheck / Lint**:
   - Command: `bun run lint` (`tsc --noEmit`)
   - Result: **PASS** (`0` errors).
4. **Full Repository Unit, Tenancy, RLS, WordPress & PostgreSQL 17 Integration Suite**:
   - Command: `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun run test`
   - Result: **PASS** — **`31` test files passed (`31` total); `372` tests passed, `0` failed, `0` skipped** *(verified again pre-commit below)*.
5. **Core DB Integration Workflow Subset (`.github/workflows/db-integration.yml`)**:
   - Covered in full `31/31` PostgreSQL 17 run (`11/11` DB integration files + `or_r7_01_baseline_regressions.test.ts` green).
6. **Production Client & Server Build**:
   - Command: `bun run build`
   - Result: **PASS** (`0` errors; `dist/index.html`, client assets, and `dist/server.js` built cleanly).

#### Changed Files (`OR-R7-01`)
- `docs/omnirank/rev7-execution.md` *(updated reference ledger for `ALLIN-ECO-ARCH-001` v1.0, corrected 65-task mapping, logged `OR-R7-01` impact & verification)*
- `src/server/routes/site-renewal.ts` *(added missing `authenticateRequest` middleware)*
- `src/server/routes/opportunities.ts` *(added non-live in-memory repository fallback when `!isLiveSupabaseConfigured()`)*
- `src/context/AppContext.tsx` *(scoped demo orgs to authorized `Acme Growth Media` brands; added live multi-org brand fetch, multi-brand website fetch, and URL/session `brandId` persistence)*
- `src/components/views/ContentView.tsx` *(unified `/api/articles` draft persistence across reloads, cross-brand editor reset, `initialTitle` & `key` binding, version-content fallback)*
- `src/components/views/ArticleEditorView.tsx` *(initialized title from `initialTitle`, persisted working document on `handleSaveVersion` and dirty unmount, added non-live `"demo-token"` fallback in `getAuthToken`)*
- `src/components/views/GrowthView.tsx` *(synced `?section=renewal` URL state on Growth tab switch)*
- `src/types/generated/database.types.ts` *(regenerated from 28-migration `omnirank_test` to include all `75` tables including `workspace_invitations`)*
- `src/tests/or_r7_01_baseline_regressions.test.ts` *(created focused behavioral regression suite covering local/demo + real PostgreSQL 17 login, brand selection, editor, saved draft, and site-renewal auth)*

#### Task Verdict & Next Step
- **Verdict**: **`PASS`** *(existing non-regressed subsystems remain `VERIFY-ONLY`; external unconfigured live provider credentials remain `BLOCKED-LIVE`)*.
- **Commit & Live Promotion**: `44f0592952f69fb0c6b5ca7435ab4faa86753af3` — fast-forward promoted to `origin/main`, additive migrations `00025..00027` applied to hosted Supabase `dmtmlrzrfztmcdqfixgw`, Railway deployment `de374802-6444-49c8-a8a5-3151fe3c651e` verified `ACTIVE`, and live-verified on `https://omnirank.pycodeai.com`.

---

### Task `OR-R7-02` — Release Policy Update, Stable Tenant/Brand/Content/Run/Version IDs, 24-Agent Typed Artifact Contracts & Worker Mapping

#### Pre-Task Baseline Check (`main` & `https://omnirank.pycodeai.com`)
- **`origin/main` & Local `main` `HEAD`**: `44f0592952f69fb0c6b5ca7435ab4faa86753af3` (verified identical across `origin/main`, `/Users/apple/Desktop/OmniRank`, and `omnirank_rev7_audit_docs` before starting `OR-R7-02`).
- **Live Production Baseline (`https://omnirank.pycodeai.com/api/health`)**: `HTTP 200` — `{"status":"ok","service":"OmniRank Server","timestamp":"2027-01-02T11:11:09.173Z","nodeEnv":"production","authConfigured":true}`.

#### Pre-Task Cross-Application Impact Check (`ALLIN-ECO-ARCH-001` §26.2)
| Field | `OR-R7-02` Declaration |
|---|---|
| **Primary application** | `OmniRank / Digital Marketing` |
| **Feature / module** | Rev.7 release policy update (`docs/omnirank/rev7-execution.md`), canonical stable ID lineage envelope (`organization_id`/`tenantId`, `brand_id`/`brandId`, `content_id`/`contentId`, `content_version_id`/`contentVersionId`, `run_id`/`runId`, `policy_version`/`policyVersion`, `schema_version`/`schemaVersion`), 24 canonical English-only agent role registry & typed Zod artifact contracts (Master pp. 9–12), additive `public.agent_artifacts` persistence + `workflow_runs`/`workflow_steps` lineage extensions, and mapping of existing background workers & orchestration stages without duplicating services. |
| **Authoritative data owner** | `OmniRank` (`workflow_runs`, `workflow_steps`, `agent_artifacts`, `articles`, `article_versions`). External/cross-app lineage fields (`campaign_id`, `lead_id`, `opportunity_id`, `source_system`, `source_record_id`) are typed in `Outreach` (`CampaignLeadEvent`) & `Revenue` (`RevenuePack`) artifact contracts per `ALLIN-ECO-ARCH-001` §8–§9 without taking ownership of CRM/ERP records. |
| **Shared IDs affected** | `organization_id` (hard tenant boundary), `brand_id` (operational boundary), `user_id` (`created_by`), `content_id` (`articles.id`), `content_version_id` (`article_versions.id`), `run_id` (`workflow_runs.id`), `policy_version`, `schema_version`, plus optional cross-app reference keys (`campaign_id`, `lead_id`, `opportunity_id`, `source_system`, `source_record_id`) inside typed `CampaignLeadEvent` / `RevenuePack` payloads. |
| **Other apps affected** | `No` immediate runtime cross-app calls — prepares typed `schema_version`-stamped `CampaignLeadEvent` (`Outreach`) and `RevenuePack` (`Revenue`) contracts aligned with `ALLIN-ECO-ARCH-001` Appendix B (`MARKETING_LEAD_CREATED`, `REVENUE_ATTRIBUTED`) while modifying zero `BD Hub` or `ERP 4.0` systems. |
| **Events/APIs affected** | Additive authenticated endpoints on `/api/workflow`: `GET /api/workflow/agents/registry`, `GET /api/workflow/artifacts/:brandId`, `GET /api/workflow/runs/:brandId/:runId/artifacts`, and `POST /api/workflow/artifacts/:brandId`. All 175 existing Express endpoints and responses remain intact. |
| **Backward compatibility** | `Compatible` — all new `workflow_runs` and `workflow_steps` columns are nullable or defaulted (`schema_version = '1.0'`, `input_artifact_ids = '{}'`), preserving existing `workflow_runs_insert_queued` RLS `WITH CHECK` and `claim_next_workflow_run` RPCs; legacy normalization adapters handle pre-`OR-R7-02` records seamlessly. |
| **Database migration** | `Additive` (`supabase/migrations/20261228000028_rev7_agent_contracts_and_artifacts.sql`) — creates `public.agent_artifacts` (`ENABLE ROW LEVEL SECURITY`) and adds optional lineage columns to `public.workflow_runs` and `public.workflow_steps` with cross-tenant/brand/run/content/version integrity triggers. |
| **Historical-data impact** | `None` — zero destructive edits or overwrites; pre-existing `workflow_runs`, `workflow_steps`, `articles`, `article_versions`, and `opportunities` rows continue to load, normalize, and execute unchanged. |
| **Security/permission impact** | `public.agent_artifacts` enforces `ENABLE ROW LEVEL SECURITY` (`76 / 76` `public` tables with `rowsecurity = true`), `SELECT` via `authz.can_view_brand(brand_id)`, `INSERT` via `authz.has_brand_role(brand_id, ARRAY['strategist','writer','reviewer']) OR authz.is_org_admin(organization_id)`, DB trigger rejection of cross-org/cross-brand `run_id`, `content_id`, `content_version_id`, and `parent_artifact_id` references, and immutability of persisted artifact identity/version/payload on `UPDATE`. Normal API paths use user-scoped Supabase clients (`createScopedUserSupabaseClient`). |
| **Automation/approval impact** | Preserves `Copilot` / `HUMAN-APPROVE` exact-version gates: version-bound artifacts (`AuditReport`, `JudgeDecision`, `Scorecard`, `ApprovalReceipt`, `PublicationReceipt`) reject missing `contentVersionId` or missing `policyVersion` (`422` + DB check constraint). |
| **Testing required** | Fresh 29-migration `omnirank_test` bootstrap (`76/76` RLS check) + focused behavioral suite (`src/tests/or_r7_02_agent_contracts.test.ts`: 24-role registry & worker mapping, cross-tenant denial at API & Postgres RLS/trigger layers, typed artifact validation, missing version rejection, idempotency, and old-record compatibility) + `bun run lint` + full 32-file Vitest suite + `bun run build` + live verification on `https://omnirank.pycodeai.com`. |
| **Rollback plan** | Non-destructive SQL rollback (`DROP TABLE IF EXISTS public.agent_artifacts; ALTER TABLE public.workflow_steps DROP COLUMN IF EXISTS ...; ALTER TABLE public.workflow_runs DROP COLUMN IF EXISTS ...;` documented in migration header) + `git revert` commit on `main` triggering automatic Railway redeploy; zero live customer data touched. |

#### Implementation & Existing Worker Mapping Summary (`OR-R7-02`)
1. **Stable Lineage Envelope (`StableLineageIds`)**: Canonical UUID enforcement for `organizationId` (`tenantId` hard tenant boundary), `brandId` (operational boundary), `runId` (`workflow_runs.id`), `contentId` (`articles.id`), and `contentVersionId` (`article_versions.id`), paired with mandatory non-empty `schemaVersion` (`"1.0"`) and explicit `policyVersion` on policy/review/approval/publication artifacts.
2. **24 Canonical English-Only Agent Roles (`AGENT_ROLE_REGISTRY`, Master pp. 9–12)**:
   - `pilot` (*Pilot*), `omnirouter` (*OmniRouter*), `brand_atlas` (*Brand Atlas*), `radar` (*Radar*), `policy_watch` (*Policy Watch*), `audience` (*Audience*), `strategist` (*Strategist*), `keyword_finder` (*Keyword Finder*), `source_scout` (*Source Scout*), `researcher` (*Researcher*), `linker` (*Linker*), `writer` (*Writer*), `image_maker` (*Image Maker*), `video_maker` (*Video Maker*), `data_analyst` (*Data Analyst*), `diagram_maker` (*Diagram Maker*), `commerce` (*Commerce*), `inspector` (*Inspector*), `judge` (*Judge*), `publisher` (*Publisher*), `outreach` (*Outreach*), `revenue` (*Revenue*), `growth` (*Growth*), `coach` (*Coach*).
3. **Existing Worker Mapping (Zero Duplicate Services)**:
   - Background workers (`executeWorkflowWorkerBatch` in `src/server/routes/automation-billing.ts`): `daily_idea_discovery` → `radar` (`OpportunityPack`), `scheduled_publish_dispatch` → `publisher` (`PublicationReceipt` / `Pilot` `WorkflowRunEvent` sweep), `growth_metrics_sync` → `growth` (`PerformancePack`), `website_knowledge_sync` → `brand_atlas` (`BrandPack`).
   - Orchestration pipeline (`src/server/ai-modules/orchestration.ts`): `research_synthesis` → `researcher` (`ResearchPack`), `article_draft` → `writer` (`DraftVersion`), `seo_audit` → `inspector` (`AuditReport`).
4. **Additive Migration `00028` & RLS / Trigger Enforcement**:
   - `public.agent_artifacts` with `ENABLE ROW LEVEL SECURITY` (`76 / 76` `public` tables enforcing RLS), `SELECT` via `authz.can_view_brand(brand_id)`, `INSERT` via `authz.has_brand_role(brand_id, ARRAY['strategist','writer','reviewer']) OR authz.is_org_admin(organization_id)`, append-only immutability on `UPDATE`, exact-version DB check constraints (`agent_artifacts_exact_version_gate_check`, `agent_artifacts_policy_version_required_check`), and `public.fn_enforce_rev7_lineage_integrity()` rejecting cross-org, cross-brand, cross-run, cross-content, and cross-article-version references.

#### Exact Local CI / Test / Lint / Build Commands & Results (`OR-R7-02`)
1. **Fresh 29-Migration Staging DB Bootstrap, Types Sync & RLS Check**:
   - Command: `PGDATABASE=omnirank_test node scripts/ci-init-test-db.mjs && PGDATABASE=omnirank_test bun run gen:db-types`
   - SQL Check: `SELECT COUNT(*) AS total_public_tables, COUNT(*) FILTER (WHERE rowsecurity = true) AS public_tables_with_rls FROM pg_tables WHERE schemaname = 'public';`
   - Result: **PASS** — `29` migrations applied cleanly; **`76 / 76` `public` tables have `rowsecurity = true`**; `database.types.ts` regenerated (`76` tables, `38` RPC functions).
2. **Focused `OR-R7-02` Behavioral & PostgreSQL 17 RLS Suite**:
   - Command: `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun x vitest run src/tests/or_r7_02_agent_contracts.test.ts`
   - Result: **PASS** — **`1` test file passed (`1` total); `5` tests passed, `0` failed** (covering 24-role registry, worker mappings, 24-role typed artifact validation, separation of duties, missing-version rejection at API & DB layers, cross-tenant/cross-brand/cross-article-version `403` denial, viewer read-only RBAC, artifact immutability, idempotency, and pre-`OR-R7-02` legacy worker/record compatibility).
3. **TypeScript Typecheck / Lint**:
   - Command: `bun run lint` (`tsc --noEmit`)
   - Result: **PASS** (`0` errors).
4. **Full Repository Unit, Tenancy, RLS, WordPress & PostgreSQL 17 Regression Suite**:
   - Command: `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun run test`
   - Result: **PASS** — **`32` test files passed (`32` total); `377` tests passed, `0` failed, `0` skipped**.
5. **Production Client & Server Build**:
   - Command: `bun run build`
   - Result: **PASS** (`0` errors; `dist/index.html`, client assets, and `dist/server.js` built cleanly).

#### Changed Files (`OR-R7-02`)
- `docs/omnirank/rev7-execution.md` *(updated release policy & template, logged `OR-R7-02` ALLIN impact check, verification & deployment evidence)*
- `supabase/migrations/20261228000028_rev7_agent_contracts_and_artifacts.sql` *(additive `public.agent_artifacts` + `workflow_runs`/`workflow_steps` lineage columns, RLS policies, exact-version checks, and `fn_enforce_rev7_lineage_integrity` trigger)*
- `src/types/generated/database.types.ts` *(regenerated for all `76` PostgreSQL tables)*
- `src/shared/rev7-agent-contracts.ts` *(stable lineage IDs, 24 canonical English agent roles, existing worker mappings, 27 typed Zod artifact schemas, task/artifact validators, and legacy record normalizers)*
- `src/types/index.ts` *(re-exported `rev7-agent-contracts.ts`)*
- `src/server/agents/contract-repository.ts` *(user-scoped Supabase artifact persistence, idempotency, cross-tenant guard, and non-live demo store)*
- `src/server/ai-modules/orchestration.ts` *(annotated orchestration steps with `canonicalAgentRole` and `outputArtifactType`)*
- `src/server/routes/automation-billing.ts` *(wired existing `executeWorkflowWorkerBatch` workers to canonical `agent_role`, `lifecycle_stage`, typed artifact persistence, and normalized legacy run reads)*
- `src/server/routes/workflow-v3.ts` *(added authenticated `/api/workflow/agents/registry`, `/api/workflow/tasks/validate/:brandId`, `/api/workflow/artifacts/:brandId`, and `/api/workflow/runs/:brandId/:runId/artifacts`)*
- `src/tests/or_r7_02_agent_contracts.test.ts` *(focused behavioral & PostgreSQL 17 RLS test suite)*

#### Production Promotion, Additive Hosted Supabase Migration & Live Verification Evidence (`OR-R7-02`)
1. **Git Promotion (`origin/main`, No Force-Push)**:
   - Implementation Commit: `cc7453bd471807573bbbc1ae9f3f0cb5c1cfab16` (`feat(rev7): OR-R7-02 stable lineage IDs, 24-agent artifact contracts & worker mapping`), fast-forward merged (`44f0592..cc7453b`) and pushed cleanly to `origin/main`.
2. **Hosted Supabase (`dmtmlrzrfztmcdqfixgw`) Additive Migration `00028` & RLS Verification**:
   - Applied `supabase/migrations/20261228000028_rev7_agent_contracts_and_artifacts.sql` additively via Supabase SQL Editor (`HTTP 201`, zero customer rows overwritten or deleted; non-destructive rollback SQL preserved in migration header).
   - Live Hosted SQL Check: `[{"total_public_tables":76,"public_tables_with_rls":76,"agent_artifacts_rls_enabled":true}]` (**`76 / 76` `public` tables enforce `rowsecurity = true`**).
   - Live PostgREST Anonymous Access Check: `GET https://dmtmlrzrfztmcdqfixgw.supabase.co/rest/v1/agent_artifacts?select=id&limit=1` with publishable `anon` key returned `HTTP 401` (`code: "42501"`, `"permission denied for table agent_artifacts"`), confirming `REVOKE ALL ... FROM PUBLIC, anon` + RLS are active in production.
3. **Railway Auto-Deployment Verification**:
   - Railway Deployment `80dae18f-0ff4-4bd9-80d2-b84b06b22115` for commit `cc7453bd471807573bbbc1ae9f3f0cb5c1cfab16` on `frwa-aiseer/OmniRank` (`main`) reached **`ACTIVE`** (`Online` on `omnirank.pycodeai.com`).
4. **Live `https://omnirank.pycodeai.com` Verification**:
   - `GET https://omnirank.pycodeai.com` rendered the OmniRank UI (`HTTP 200`) with zero uncaught console errors.
   - `GET https://omnirank.pycodeai.com/api/health` → `HTTP 200`: `{"status":"ok","service":"OmniRank Server","timestamp":"2027-01-02T11:36:27.669Z","nodeEnv":"production","authConfigured":true}`.
   - `GET https://omnirank.pycodeai.com/api/workflow/agents/registry` (unauthenticated) → `HTTP 401` (`Authentication required`).
   - `POST https://omnirank.pycodeai.com/api/workflow/artifacts/00000000-0000-4000-8000-000000000001` (unauthenticated) → `HTTP 401` (`Authentication required`).

#### Task Verdict & Next Step
- **Verdict**: **`PASS`** *(existing non-regressed subsystems remain `VERIFY-ONLY`; external unconfigured third-party provider credentials remain `BLOCKED-LIVE`)*.
- **Next Task**: **`OR-R7-03`** *(Completed `OR-R7-02`; proceeding to `OR-R7-03` per operator prompt).*

---

### Task `OR-R7-03` — Durable Job Runner Extensions: Dependency States, Idempotency Keys, Checkpointed Artifacts, Retries, Cancellation & Audit Events

#### Pre-Task Baseline Check (`main` & `https://omnirank.pycodeai.com`)
- **`origin/main` & Local `main` `HEAD`**: `f8c671a7aeda2832556d43d325d62452f036cd6b` (`OR-R7-02` implementation `cc7453bd471807573bbbc1ae9f3f0cb5c1cfab16` + ledger record `f8c671a`).
- **Live Production Baseline (`https://omnirank.pycodeai.com/api/health`)**: `HTTP 200` — `{"status":"ok","service":"OmniRank Server","timestamp":"2027-01-02T11:39:04.317Z","nodeEnv":"production","authConfigured":true}`.

#### Pre-Task Cross-Application Impact Check (`ALLIN-ECO-ARCH-001` §26.2)
| Field | `OR-R7-03` Declaration |
|---|---|
| **Primary application** | `OmniRank / Digital Marketing` |
| **Feature / module** | Extension of the existing durable job runner (`executeWorkflowWorkerBatch` in `src/server/routes/automation-billing.ts`, `public.workflow_runs`, `public.workflow_steps`, `public.agent_artifacts`, and `public.workflow_audit_events`) with required & optional dependency DAG states (`ready`, `waiting_dependencies`, `ready_with_optional_skipped`, `blocked_dependency_failed`), run/step/artifact idempotency keys, real DB-persisted multi-step checkpointed artifacts (zero simulated timers), worker-restart lease reclaim & bounded/manual retries, history-preserving cancellation, and immutable append-only audit events. |
| **Authoritative data owner** | `OmniRank` (`workflow_runs`, `workflow_steps`, `agent_artifacts`, `workflow_audit_events`). |
| **Shared IDs affected** | `organization_id` (hard tenant boundary), `brand_id` (operational boundary), `user_id` (`triggered_by`, `cancelled_by`, `actor_id`), `run_id`, `step_id`, `artifact_id`, `content_id`, `target_version_id`. |
| **Other apps affected** | `No` — internal OmniRank durable orchestration engine only; zero changes to `BD Hub / CRM` or `ERP 4.0`, and zero external content publication. |
| **Events/APIs affected** | Extends existing `/api/ops/automations/:brandId/runs` (`dependsOnRunIds`, `optionalDependsOnRunIds`, atomic `enqueue_durable_workflow_run` idempotency + audit trail), `/api/ops/automations/:brandId/runs/:runId/cancel` (`reason`, preserves full step/checkpoint/artifact history), adds `POST /api/ops/automations/:brandId/runs/:runId/retry` and `GET /api/ops/automations/:brandId/runs/:runId/history` (returning durable run state, checkpointed artifacts, multi-attempt step history, and append-only `workflow_audit_events`). |
| **Backward compatibility** | `Compatible` — all new `workflow_runs` and `workflow_steps` columns are nullable or defaulted (`depends_on_run_ids = '{}'`, `dependency_state = 'ready'`, `checkpoint_state = '{}'`, `attempt_number = 1`); existing `claim_next_workflow_run`, `complete_workflow_run`, `fail_workflow_run`, and `cancel_workflow_run` RPC call signatures remain backward-compatible. |
| **Database migration** | `Additive` (`supabase/migrations/20261229000029_rev7_durable_runner_dependencies_checkpoints_audit.sql`) — adds dependency/checkpoint/cancellation columns to `workflow_runs` & `workflow_steps`, creates `public.workflow_audit_events` (`ENABLE ROW LEVEL SECURITY` + append-only immutability trigger), and upgrades durable runner RPCs. |
| **Historical-data impact** | `None` — zero destructive edits or overwrites; existing runs, steps, and artifacts remain 100% intact and history-preserving across retries and cancellations. |
| **Security/permission impact** | `public.workflow_audit_events` enforces `ENABLE ROW LEVEL SECURITY` (`77 / 77` `public` tables with `rowsecurity = true`), `SELECT` via `authz.can_view_brand(brand_id)`, append-only immutability (`BEFORE UPDATE OR DELETE` trigger), `REVOKE ALL FROM PUBLIC, anon`, and strict cross-tenant/cross-brand dependency validation in `fn_enforce_rev7_lineage_integrity()`. Every `SECURITY DEFINER` RPC sets `search_path = ''`, explicitly authorizes `auth.uid()` on user-callable RPCs, uses fully-qualified `public.*` tables, and revokes `PUBLIC`/`anon` execution. |
| **Automation/approval impact** | Enforces safe `Copilot` / `HUMAN-APPROVE` boundaries: failed required dependencies block downstream execution (`blocked_dependency_failed`), cancellation acts as an immediate checkpoint-safe kill switch preserving full audit history, and zero content is published during tests or live verification. |
| **Testing required** | Fresh 30-migration `omnirank_test` bootstrap (`77/77` RLS check) + focused behavioral suite (`src/tests/or_r7_03_durable_job_runner.test.ts`: worker restart resuming from checkpointed artifact without re-executing completed step 1, duplicate trigger deduplication + audit event, required dependency failure blocking vs optional dependency skip, in-flight & queued cancellation without losing step/checkpoint/artifact/audit history, manual retry from checkpoint, cross-tenant denial, and audit event immutability; zero simulated timers) + `bun run lint` + full 33-file Vitest suite + `bun run build` + live verification on `https://omnirank.pycodeai.com`. |
| **Rollback plan** | Documented non-destructive SQL rollback in migration `00029` header (restoring prior RPC definitions, dropping `public.workflow_audit_events`, and dropping additive `00029` columns if unused) + `git revert` on `main` triggering Railway auto-redeploy; zero live customer data touched. |

#### Implementation Summary (`OR-R7-03`)
1. **Dependency States & Topological Gating (`reconcile_workflow_dependencies`)**:
   - Added `depends_on_run_ids`, `optional_depends_on_run_ids`, and `dependency_state` (`ready`, `waiting_dependencies`, `ready_with_optional_skipped`, `blocked_dependency_failed`) on `public.workflow_runs`, enforced at the DB trigger layer against cross-tenant, cross-brand, self-referential, and cyclic dependencies.
   - Required upstream failure or cancellation cascades `blocked_dependency_failed` + `dependency_failed_blocked` audit event; optional upstream failure transitions downstream runs to `ready_with_optional_skipped` + `optional_dependency_skipped` audit event.
2. **Atomic Idempotency Keys (`enqueue_durable_workflow_run` & Step/Artifact Keys)**:
   - Atomic `(brand_id, idempotency_key)` deduplication across sequential and concurrent triggers, logging `duplicate_trigger_deduplicated` in `public.workflow_audit_events` without duplicating runs.
   - Step-attempt keys (`run:<runId>:step:<stepKey>:attempt:<attempt>`) and checkpoint artifact keys (`run:<runId>:checkpoint:<stepKey>`) guarantee idempotent artifact persistence across worker restarts and retries.
3. **Real DB-Persisted Multi-Step Checkpointed Artifacts & Worker Restart Resume (Zero Simulated Timers)**:
   - Extended `executeWorkflowWorkerBatch` (`src/server/routes/automation-billing.ts`) to execute multi-step checkpointed stages (`prepare_context` → optional enrichment step → `execute_<workflow_type>`), persisting `workflow_runs.checkpoint_state`, `checkpoint_artifact_ids`, `workflow_steps.checkpoint_data`, and `output_artifact_id` to PostgreSQL after each step.
   - On worker crash/restart (`claim_next_workflow_run` stale-lease reclaim logging `worker_restarted_lease_reclaimed`) or retry, already-succeeded checkpointed steps are detected from PostgreSQL and skipped without re-execution while linking their checkpointed artifacts into downstream steps.
4. **Retries, Cancellation Without Losing History & Append-Only Audit Events**:
   - Automatic bounded retries (`fail_workflow_run` → `retry_scheduled`) and manual retries (`retry_workflow_run` / `POST /api/ops/automations/:brandId/runs/:runId/retry`) preserve all prior `workflow_steps` attempts, `checkpoint_artifact_ids`, and audit events.
   - `cancel_workflow_run(p_run_id, p_reason)` + mid-flight lease checks stop active workers at step checkpoint boundaries without overwriting `'cancelled'` or losing completed steps/artifacts, and cascade `blocked_dependency_failed` to required downstream runs.
   - `public.workflow_audit_events` enforces `ENABLE ROW LEVEL SECURITY` (`77 / 77` `public` tables enforcing RLS) and `trg_workflow_audit_events_immutable` blocking `UPDATE` and `DELETE` (`42501`).

#### Exact Local CI / Test / Lint / Build Commands & Results (`OR-R7-03`)
1. **Fresh 30-Migration Staging DB Bootstrap, Types Sync & RLS Check**:
   - Command: `PGDATABASE=omnirank_test node scripts/ci-init-test-db.mjs && PGDATABASE=omnirank_test bun run gen:db-types`
   - SQL Check: `SELECT COUNT(*) AS total_public_tables, COUNT(*) FILTER (WHERE rowsecurity = true) AS public_tables_with_rls FROM pg_tables WHERE schemaname = 'public';`
   - Result: **PASS** — `30` migrations applied cleanly; **`77 / 77` `public` tables have `rowsecurity = true`**; `database.types.ts` regenerated (`77` tables, `41` RPC functions).
2. **Focused `OR-R7-03` Durable Job Runner Behavioral & PostgreSQL 17 Suite**:
   - Command: `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun x vitest run src/tests/or_r7_03_durable_job_runner.test.ts`
   - Result: **PASS** — **`1` test file passed (`1` total); `5` tests passed, `0` failed** (covering sequential + concurrent duplicate triggers, worker crash/restart checkpoint resume without re-executing Step 1, required dependency failure blocking vs optional dependency/step skip, bounded + manual retries, mid-flight cancellation without losing history, cross-tenant denial, viewer RBAC, and `workflow_audit_events` append-only immutability; zero simulated timers).
3. **TypeScript Typecheck / Lint**:
   - Command: `bun run lint` (`tsc --noEmit`)
   - Result: **PASS** (`0` errors).
4. **Full Repository Unit, Tenancy, RLS, WordPress & PostgreSQL 17 Regression Suite**:
   - Command: `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun run test`
   - Result: **PASS** — **`33` test files passed (`33` total); `382` tests passed, `0` failed, `0` skipped**.
5. **Production Client & Server Build**:
   - Command: `bun run build`
   - Result: **PASS** (`0` errors; `dist/index.html`, client assets, and `dist/server.js` built cleanly).

#### Changed Files (`OR-R7-03`)
- `docs/omnirank/rev7-execution.md` *(logged `OR-R7-03` ALLIN impact check, verification & deployment evidence)*
- `supabase/migrations/20261229000029_rev7_durable_runner_dependencies_checkpoints_audit.sql` *(additive dependency/checkpoint/cancel columns, `public.workflow_audit_events` with RLS + immutability trigger, and upgraded durable runner RPCs)*
- `src/types/generated/database.types.ts` *(regenerated for all `77` PostgreSQL tables & `41` RPC functions)*
- `src/shared/rev7-agent-contracts.ts` *(added `WORKFLOW_DEPENDENCY_STATES`, `WORKFLOW_AUDIT_EVENT_TYPES`, `mapDbRowToWorkflowAuditEvent`, and extended run/step normalizers)*
- `src/server/routes/automation-billing.ts` *(extended `executeWorkflowWorkerBatch` with multi-step checkpointed artifact persistence, worker-restart checkpoint resume, mid-flight cancellation checks, and `/runs`, `/cancel`, `/retry`, `/history` routes)*
- `src/tests/helpers/pg-supabase-gateway.ts` *(added PostgreSQL typed array RPC argument serialization and multi-column `order` query parameter parity)*
- `src/tests/or_r7_02_agent_contracts.test.ts` *(aligned worker step assertion with multi-step checkpointed runner output)*
- `src/tests/or_r7_03_durable_job_runner.test.ts` *(focused behavioral & PostgreSQL 17 durable job runner test suite)*




