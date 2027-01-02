# OmniRank V4.3 Rev.7 — Execution Ledger & Baseline Audit (`OR-R7-00` → `OR-R7-01`)

**Document Status**: Active Execution Contract, Baseline Audit & Sequential Task Ledger  
**Specification Target**: OmniRank V4.3 Rev.7 (31 December 2026) & ALLIN Integration Standard v1.0 (`ALLIN-ECO-ARCH-001`)  
**Audit / Update Timestamp**: `2027-01-02`  
**Baseline Verified `origin/main` `HEAD`**: `8f8e9f499b43c50bf1c8cfec956091e1478204ea`  
**Authorized Feature Branch**: `omnirank_rev7_audit_docs`  
**Feature Worktree**: `/Users/apple/.gemini/antigravity/worktrees/OmniRank/omnirank_rev7_audit_docs`  
**Authoritative Program Size**: `OR-R7-00` + `65`-Task Prompt Sequence (`OR-R7-01`..`OR-R7-65`; tasks are logged verbatim as prompted and never inferred ahead of time)  
**Latest Completed Task**: `OR-R7-01` *(Baseline CI & Regression Checks, Auth/Brand/Editor/Saved-Draft Verification & Confirmed Baseline Regression Fixes)*  
**Next Task ID**: `OR-R7-02` *(Awaiting authoritative prompt — not started)*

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
3. **Additive Forward-Only Migrations & Staging-First RLS**:
   - Never rewrite existing migrations `00001..00027`; add new forward migrations (`00028+`) and validate against isolated local/staging PostgreSQL (`omnirank_test`).
   - 100% of `public` tables must enforce `ENABLE ROW LEVEL SECURITY` (`rowsecurity = true`) scoped to `organization_id` (hard tenant boundary) and `brand_id` (operational boundary).
   - Every `SECURITY DEFINER` function must set `search_path = ''`, explicitly authorize `auth.uid()`, use fully qualified table names, and `REVOKE EXECUTE` from `PUBLIC` and `anon`.
4. **Server-Only Secrets**: Keep integration credentials encrypted (`AES-256-GCM`, `enc:v1:`) in `protected_credentials` and provider keys in server environment variables; never expose secrets in client bundles, logs, prompts, or commits.
5. **No Fake or Fabricated Data**: Unavailable metrics, missing connectors, or unverified claims return explicit `unavailable` / `not_available` / `unscored` / `investigate` states—never fake `0`, synthetic KD, LLM-guessed scores, or fabricated citations/revenue.
6. **Zero Production Writes**: Do not modify `main`, do not trigger Railway deployments, do not push migrations or data to hosted Supabase (`dmtmlrzrfztmcdqfixgw`), do not alter DNS, and incur zero financial charges during feature-branch tasks.
7. **Status Taxonomy**: `PASS`, `FAIL`, `BLOCKED`, `BLOCKED-LIVE` (missing/unverified real external credentials — never marked live `PASS`), and `VERIFY-ONLY`.
8. **Per-Task Verification, Stop Gate & Commit Discipline**:
   - Every task runs focused behavioral tests + `bun run lint` + `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun run test` + `bun run build` + relevant regression tests.
   - Record exact commands, pass/fail counts, evidence, changed files, and commit hash.
   - **Stop after each task** and commit/push only green verified changes to `origin/omnirank_rev7_audit_docs` (never `main`).

---

## 3. Baseline Audit (`OR-R7-00`, Updated with `OR-R7-01` Verification)

### 3.1 Repository, Worktrees, Branch & Environment Baseline

| Dimension | Audited Value / State | Verification Evidence |
|---|---|---|
| **GitHub Remote (`origin`)** | `https://github.com/frwa-aiseer/OmniRank.git` | `git remote -v` |
| **Baseline `origin/main` `HEAD`** | `8f8e9f499b43c50bf1c8cfec956091e1478204ea` (`fix(auth): set production emailRedirectTo on signup, handle activation callbacks & add 1-click Resend Activation Email`) | `git ls-remote origin refs/heads/main` |
| **Authorized Feature Worktree & Branch** | `/Users/apple/.gemini/antigravity/worktrees/OmniRank/omnirank_rev7_audit_docs` on `omnirank_rev7_audit_docs` | `git worktree list` |
| **Other Local Worktrees Preserved** | `/Users/apple/Desktop/OmniRank` (`[main]` at `8f8e9f4`, untouched); `/Users/apple/OmniRank-daily-agent-20261227` (`[dot/daily-content-agent-20261227]` at `fb5648b`, untouched) | Read-only `git status` |
| **Deployed Application Audit (`OR-R7-00` Read-Only)** | `https://omnirank-production-91c3281f.up.railway.app` serving `8f8e9f4` (`GET /api/health` HTTP `200`, OpenAPI `v3.5.0`). *(Zero production/Railway/DNS changes permitted in `OR-R7-01+` feature tasks.)* | `OR-R7-00` read-only probe |
| **Hosted Supabase Audit (`OR-R7-00` Read-Only)** | Project `dmtmlrzrfztmcdqfixgw`: migrations `00001..00024` deployed; `00027` (`workspace_invitations`) not yet pushed. *(Zero hosted Supabase writes permitted in `OR-R7-01+` feature tasks.)* | `OR-R7-00` read-only PostgREST probe |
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
| **`OR-R7-01`** | Read `ALLIN_Ecosystem_Architecture_Integration_Standard_v1.0.docx` (`ALLIN-ECO-ARCH-001`) and update reference ledger & 65-task mapping; run full CI/test, lint, typecheck & build on fresh 28-migration `omnirank_test`; fix only confirmed baseline regressions; test login, brand selection, existing BlockNote editor, and saved draft against isolated local/staging fixtures. | **`PASS`** *(Live external credentials remain `BLOCKED-LIVE`)* | *Recorded in git log for `OR-R7-01` commit* |
| **`OR-R7-02` .. `OR-R7-65`** | *Awaiting authoritative per-task prompt — do not infer or pre-implement.* | `PENDING` | — |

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
- **Branch**: `omnirank_rev7_audit_docs` *(pushed to `origin/omnirank_rev7_audit_docs`; `main`, DNS, Railway, and hosted Supabase untouched)*.
- **Next Task**: **`OR-R7-02`** *(Stopped after `OR-R7-01` per sequential stop gate; awaiting authoritative `OR-R7-02` prompt).*
