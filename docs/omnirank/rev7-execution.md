# OmniRank V4.3 Rev.7 — Execution Ledger & Baseline Audit (`OR-R7-00`)

**Document Status**: Active Execution Contract & Baseline Audit  
**Specification Target**: OmniRank V4.3 Rev.7 (31 December 2026)  
**Audit Timestamp**: `2027-01-02`  
**Baseline Verified `origin/main` `HEAD`**: `8f8e9f499b43c50bf1c8cfec956091e1478204ea`  
**Authorized Feature Branch**: `omnirank_rev7_audit_docs`  
**Feature Worktree**: `/Users/apple/.gemini/antigravity/worktrees/OmniRank/omnirank_rev7_audit_docs`  
**Current Completed Task**: `OR-R7-00`  
**Next Pending Task**: `OR-R7-01` *(Not started — execution paused after `OR-R7-00` per stop gate)*

---

## 1. Reference Specifications & Blocker Registry

| Reference Document | Location / Identifier | Pages / Scope Audited | Access & Verification Status |
|---|---|---|---|
| **Rev.7 Master Architecture (Vol. 01)** | `/Users/apple/Downloads/OmniRank_Rev7_Master_Architecture.pdf` | All `81` pages read (focus: pp. `2`, `3–12`, `45–56`, `67–73`, `74–81`) | **VERIFIED** (`V4.3 Rev.7`, dated `31 December 2026`) |
| **Rev.7 UI/UX Visual Specification (Vol. 02)** | `/Users/apple/Downloads/OmniRank_Rev7_UI_UX_Visual_Specification.pdf` | All `76` pages read (focus: pp. `2`, `3–26`, `40–54`, `64–70`, `72–76`) | **VERIFIED** (`V4.3 Rev.7`, dated `31 December 2026`) |
| **ALLIN Ecosystem Architecture Integration Standard v1.0** | `https://docs.google.com/document/d/1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7/edit?usp=drivesdk` | File ID `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` checked via authorized `gdrive` CLI (`pycodeai26@gmail.com`) | **`BLOCKED` (Missing Reference Access)** — `gdrive readonly info 1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7 --json` returned `Error 404: File not found` (`notFound`); `gdrive readonly search` for `"ALLIN"` and `"Integration Standard"` returned `[]`. Zero sharing mutations attempted. |

### ALLIN Source-of-Truth Boundaries (Derived from Master Architecture §17, p. 69 & §21, p. 74)
Until direct read access or an exported snapshot of `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` is supplied, all tasks obey the strict boundaries established in Master Architecture p. 69:
1. **OmniRank Owns**: Marketing content, editorial guidelines (`PolicyPack`), Brand Brain graph (`BrandPack`), keyword/SERP/evidence snapshots, workflows/runs, campaigns, audience analytics, and originating marketing lead/source events (`lead.created`, `campaign.source_reference`).
2. **BD Hub / CRM Owns**: Qualified commercial leads, sales opportunities, follow-ups, and `won`/`lost` opportunity lifecycle. OmniRank never builds a second CRM.
3. **ERP Owns**: Contracts, orders, projects, invoices, and authoritative booked financial records. OmniRank never builds an accounting ledger or treats clicks/leads/carts as booked revenue.
4. **External Platforms Own Their Records**: WordPress/CMS owns live post state; Shopify owns merchant catalogue/checkout/orders; affiliate and ad networks own confirmed payouts.
5. **Cross-App Communication Rule**: Asynchronous API/event handoffs only, preserving `organization_id` (`tenant_id`), `brand_id`, `source_id`, and `campaign_id` with idempotency keys. **Zero cross-database writes**. Any task touching live `BD Hub` or `ERP` wire schemas (`OR-R7-12`, `OR-R7-16`) remains gated on resolving the `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` reference blocker.

---

## 2. Execution Governance & Mandatory Per-Task Protocol

### 2.1 Pre-Task ALLIN Impact Log (Mandatory Before Every Task)
Before writing any migration, server code, or UI change for `OR-R7-XX`, log an **ALLIN Impact Block** in Section 5 of this file specifying:
- **System Owner**: Authoritative owner of all mutated entities (`OmniRank` vs `BD Hub / CRM` vs `ERP` vs external provider).
- **Canonical Identifiers**: Exact IDs read/written (`organization_id`, `brand_id`, `article_id`/`content_id`, `version_id`, `run_id`, `policy_pack_id`, `source_id`, `claim_id`, `cms_item_id`, `campaign_id`, `lead_event_id`, etc.).
- **Other ALLIN Apps Impacted**: `None (OmniRank internal)` or explicit event/API touchpoints with `BD Hub` / `ERP` (blocked if spec unverified).
- **Required Approvals**: Schema/staging gate, owner policy/model/publish exact-version approvals, and operator gates.

### 2.2 Non-Negotiable Engineering Rules
1. **Reuse Working Features (`VERIFY-ONLY`)**: Capabilities already implemented and passing regression tests in the baseline repository are marked `VERIFY-ONLY` and extended incrementally—never rebuilt or replaced with parallel engines.
2. **Preserve Routes & BlockNote Canvas**:
   - Keep all 9 canonical UI routes, 8 legacy deep-link redirects (`src/lib/navigation/router.ts`), and 175 Express endpoints backward-compatible.
   - Preserve the 3-column `@blocknote/*` (`^0.55.0`) `ArticleEditorView` (Outline/Blocks/Versions left rail, BlockNote center surface, Studio Tools right rail, inline/floating/fullscreen modes, `ArticleEnvelope` structured JSON).
3. **Additive Forward-Only Migrations & Staging-First RLS**:
   - Never edit or rewrite deployed migrations `00001..00027`; add new migrations sequentially (`00028+`).
   - Apply and verify against isolated local/staging PostgreSQL (`omnirank_test`) only.
   - Every `public` table must have `ENABLE ROW LEVEL SECURITY` (`rowsecurity = true`) scoped to `organization_id` (hard tenant boundary) and `brand_id` (operational boundary).
   - Every `SECURITY DEFINER` function must set `search_path = ''`, explicitly authorize `auth.uid()`, fully qualify schema names, and `REVOKE EXECUTE` from `PUBLIC` and `anon`.
4. **Server-Only Secrets**: Store customer integration secrets encrypted (`AES-256-GCM`, `enc:v1:`) in `protected_credentials` and operator keys in server environment variables. Never expose secrets to browser bundles, logs, prompts, or git commits.
5. **No Fake or Fabricated Data**: Missing provider metrics, unverified claims, or absent connectors must return explicit `unavailable` / `not_available` / `unscored` / `investigate` states—never fake `0`, synthetic keyword difficulty, LLM-generated scorecard numbers, or fabricated citations/revenue.
6. **Zero Production Writes**: Do not commit to `main`, do not trigger Railway production deploys, do not run `supabase db push` against hosted project `dmtmlrzrfztmcdqfixgw`, do not write to live customer CMS/Shopify/ad/billing accounts, and incur zero financial charges.
7. **Status Classification**:
   - `PASS`: Code, schema, RLS, UI, focused tests, `lint`, `test`, `build`, and regression suites all pass with recorded evidence.
   - `VERIFY-ONLY`: Capability already exists in baseline and is confirmed green via regression tests without unnecessary refactoring.
   - `BLOCKED-LIVE`: Implementation and local/contract tests pass, but live external provider credentials, user OAuth sessions, or sandbox accounts are absent/unverified. **Never mark a missing real credential as live `PASS`.**
   - `BLOCKED`: Hard dependency missing (e.g., external ALLIN doc `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` or unapproved prerequisite).
   - `FAIL`: Any build, typecheck, RLS, behavioral, or regression failure (must not be committed).
8. **Per-Task Verification, Stop Gate & Commit Discipline**:
   - Every task must run: (a) focused behavioral tests, (b) `bun run lint` (`tsc --noEmit`), (c) `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun run test`, and (d) `bun run build`.
   - Record exact commands, pass/fail counts, evidence paths, changed files, and commit SHA (`git rev-parse HEAD`).
   - **Stop immediately after each task** and commit/push only green changes to the authorized GitHub `origin` feature branch.

---

## 3. Baseline Audit (`OR-R7-00`)

### 3.1 Repository, Worktrees, Branch & Deployed Revision Audit

| Dimension | Audited Value / State | Verification Evidence |
|---|---|---|
| **GitHub Remote (`origin`)** | `https://github.com/frwa-aiseer/OmniRank.git` | `git remote -v` & `git ls-remote origin HEAD refs/heads/main` |
| **Verified Remote `origin/main` `HEAD`** | `8f8e9f499b43c50bf1c8cfec956091e1478204ea` (`fix(auth): set production emailRedirectTo on signup, handle activation callbacks & add 1-click Resend Activation Email`) | `git rev-parse HEAD` === `origin/main` |
| **Authorized Feature Worktree & Branch** | `/Users/apple/.gemini/antigravity/worktrees/OmniRank/omnirank_rev7_audit_docs` on branch `omnirank_rev7_audit_docs` (branched cleanly from `8f8e9f4`) | `git worktree list` & `git status` (clean) |
| **Other Local Worktrees Preserved** | `/Users/apple/Desktop/OmniRank` (`[main]` at `8f8e9f4`, untracked `supabase/.temp/` and local `.env` untouched); `/Users/apple/OmniRank-daily-agent-20261227` (`[dot/daily-content-agent-20261227]` at `fb5648b`, untouched) | Read-only `git -C /Users/apple/Desktop/OmniRank status --short` |
| **Deployed Application Revision (Railway)** | `https://omnirank-production-91c3281f.up.railway.app` — HTTP `200` on `GET /api/health` (`{"status":"ok","service":"OmniRank Server","nodeEnv":"production","authConfigured":true}`, edge `sin1`). Bundle `/assets/index-yhSy-Fx9.js` contains markers through commit `8f8e9f4` (`Resend Activation Email`, `Closed-Loop System Architecture`, `Google Search Central`, `Spark Free`, `Paddle`, `BlockNote`). | Read-only `GET /api/health`, `GET /`, `GET /api/openapi.json` (`v3.5.0`) |
| **Hosted Supabase Schema Revision (`dmtmlrzrfztmcdqfixgw`)** | `https://dmtmlrzrfztmcdqfixgw.supabase.co` — Read-only PostgREST `GET /rest/v1/<table>?select=*&limit=0` confirmed migrations **`00001..00024` are deployed** (`organizations` through `ai_budget_reservations`, `billing_checkout_sessions`, `onboarding_sessions` -> HTTP `200`), while **`00027` (`workspace_invitations`) is NOT deployed** (`HTTP 404 PGRST205`). *(Note: `docs/HOSTED-DEPLOYMENT-PREFLIGHT.md` was last updated at `00012` and is stale regarding `00013..00024`.)* | Read-only PostgREST table probe (`limit=0`, zero writes) |
| **Isolated Local Staging DB (`omnirank_test`)** | Local PostgreSQL 17 (`/tmp:5432`) contains `omnirank_test` initialized through migration `00024` (`74` `public` tables, **`74 / 74` with `rowsecurity = true`**). Migrations `00025..00027` (`workspace_invitations`, table `#75`) apply cleanly via `scripts/ci-init-test-db.mjs`. | `psql -d omnirank_test` read-only catalog count |

### 3.2 Database Schema, Migrations, Functions & RLS Inventory

- **SQL Migrations (`supabase/migrations/`)**: **28 ordered forward migrations** (`20260916000001_auth_tenancy_rls.sql` through `20261227000027_team_invitations_and_plan_names.sql`; note two `00001` prefixes exist historically: `20260916000001` and `20260919000001`, yielding 28 files up to `00027`).
- **Tables**: **75 `public` tables** defined in SQL migrations; **74 tables** in `src/types/generated/database.types.ts`.
  - **Schema Drift Finding #1**: `public.workspace_invitations` (added in `20261227000027_team_invitations_and_plan_names.sql` with RLS enabled and 4 policies) is missing from `src/types/generated/database.types.ts` and has not yet been loaded into local `omnirank_test` (currently at 74 tables). Re-running `scripts/ci-init-test-db.mjs` + `bun run gen:db-types` in `OR-R7-01` will sync `database.types.ts` to all 75+ tables.
  - **Schema Drift Finding #2**: `scripts/autofix-schema-typos.ts` contains a legacy alias `brand_policies: "brand_editorial_policies"` (inactive because `brand_policies` is in `realTables`, so `tableSet.has("brand_policies")` short-circuits first, but should be kept clean).
- **SQL Functions & RPCs**: **82 functions** (`17` in `authz.*` for tenant/role isolation and audit immutability; `65` in `public.*` covering atomic org creation, approvals, entitlements, AI budget reservations, OAuth nonce consumption, worker lease claiming/heartbeats, publishing jobs, and `match_knowledge_chunks` pgvector similarity).

#### Mapping Current 75 Tables to Rev.7 Technical Foundation (Master p. 67)

| Rev.7 Logical Group (Master p. 67) | Existing Baseline Tables (`VERIFY-ONLY` / Reusable) | Rev.7 Additive Schema Gaps (`00028+` in `OR-R7-01..15`) |
|---|---|---|
| **1. Tenancy, Auth & Governance** | `profiles`, `organizations`, `organization_members`, `brands`, `brand_members`, `websites`, `onboarding_sessions`, `workspace_invitations`, `brand_audit_logs` | Role-scoped automation/spend/outbound permission flags & kill-switch state if beyond `automation_rules` |
| **2. Brand / Asset Graph (`Brand Atlas`)** | `brand_profiles`, `brand_products`, `brand_audiences`, `brand_voice_profiles`, `brand_voice_examples`, `brand_terminology`, `brand_policies`, `brand_competitors`, `website_pages`, `knowledge_sources`, `knowledge_documents`, `knowledge_chunks`, `evidence_sources`, `evidence_claims`, `evidence_claim_sources` | Niche `source_profiles` & claim-class freshness policies (`published_at`, `updated_at`, `effective_period`, `retrieved_at`, `verified_at`, `recheck_due_at`, checksum/retraction status); asset/claim dependency edges (`content ↔ claim ↔ dataset ↔ media`) |
| **3. AI / Policy / Telemetry (`Policy Watch` + `OmniRouter` + `Coach`)** | `ai_models`, `ai_tasks`, `ai_routing_policies`, `ai_task_runs`, `ai_usage_events`, `ai_budget_reservations` | Versioned `policy_packs`, `policy_rules` (rule ID, evidence class, official URL/section, anchors, applicability, weight, fixtures), `policy_change_proposals` (diffs, regression fixture results, owner approval/rollback); model capability/modality benchmark lab & `coach_evaluations` |
| **4. Discovery, Search & Strategy (`Radar` + `Growth` + `Keyword Finder` + `Strategist` + `Source Scout` + `Researcher`)** | `opportunities`, `idea_discovery_configs`, `idea_feedback`, `keyword_sets`, `keyword_items`, `research_projects`, `research_questions`, `research_sources`, `research_findings`, `content_briefs`, `content_outlines`, `google_oauth_connections`, `oauth_state_nonces`, `gsc_daily_metrics`, `ga4_daily_metrics`, `growth_recommendations` | `provider_snapshots` (raw request/response metadata, locale, period, completeness, `generativeAi` GSC scope, Semrush v4, SERP/PAA, scholarly APIs); `signal_events` & separate existing-page vs new-content priority lineage; unified frozen `ContentBrief` version pinning `policy_pack_id` + `brand_pack` + `keyword_set_id` + `source_pack` |
| **5. Autonomous Workflow, Candidates & Media (`Pilot` + `Writer` + `OmniStudio`)** | `articles`, `article_working_documents`, `article_versions`, `content_block_operations`, `content_generation_configs`, `workflow_runs`, `workflow_steps`, `automation_rules`, `in_app_notifications` | `content_runs` / `candidate_sets` (1–3 tournament drafts A/B/C + winner selection, distinct from multi-article batches); `asset_plans`, `asset_jobs`, `asset_manifests` (hero/image, video, deterministic charts/tables, diagram specs, license/rights, block anchors); verified `datasets` |
| **6. Quality Control, Reproducible Scorecard & Publishing (`Inspector` + `Judge` + `Publisher`)** | `seo_audits`, `geo_audits`, `brand_audits`, `evidence_audits`, `approval_requirements`, `content_reviews`, `review_comments`, `article_link_plans`, `internal_link_suggestions`, `integrations`, `protected_credentials`, `publishing_jobs`, `cms_content_mappings`, `social_content_outputs` | Versioned `judge_scorecards` & `rule_results` (5 parent weights: SEO `30%`, AI-Search `25%` [AEO `12.5%` + GEO `12.5%`], Evidence `20%`, Originality `15%`, UX/Commercial `10%`, `0/25/50/75/100` anchor math, N/A renormalization, hard gates, exact-version hash); pre-edit CMS backup snapshots & remote revision conflict checks for same-ID republication |
| **7. Commercial, Monetization & ALLIN Handoff (`Commerce` + `Outreach` + `Revenue`)** | `billing_plans`, `org_subscriptions`, `billing_checkout_sessions`, `billing_webhook_events`, `stripe_webhook_events` *(historical)*, `usage_entitlement_ledger` | `commerce_catalogue` / `approved_offers` (affiliate disclosures, `rel="sponsored"`, Shopify product sync, service CTAs); `outreach_campaigns`; `lead_handoff_events` (idempotent one-way handoff to ALLIN `BD Hub`) & `revenue_observations` |

### 3.3 Frontend Navigation & Express API Route Inventory

#### Frontend Navigation (`src/lib/navigation/router.ts`, `Shell.tsx`, `Sidebar.tsx`)
- **9 Canonical Views** *(all must be preserved)*:
  1. `/content` (`sections`: `pipeline`, `create` [labeled `Canvas` in tab bar], `optimize`, `publish`) — permanently mounted in `Shell.tsx` so the floating BlockNote editor persists across route switches.
  2. `/overview` — Pipeline summary counters, top opportunity card, and interactive `SystemArchitectureDiagram`.
  3. `/brand-brain` (`sections`: `profile`, `knowledge` [website/sources/evidence], `audience` [products/audiences/competitors], `guidelines` [voice/policies/terminology]).
  4. `/growth` (`sections`: `metrics` [GSC/GA4], `renewal` [Existing Content Audit & Automated Renewal Loop]).
  5. `/integrations` (`SettingsView` -> `integrations`).
  6. `/settings` (`SettingsView` -> `tenancy`, `websites`, `automations`, `rls-verify`).
  7. `/team` (`SettingsView` -> `members` & `workspace_invitations`).
  8. `/billing` (`SettingsView` -> `billing` & usage ledger).
  9. `/auth` (`AuthView` + resumable `OnboardingWizard` when `organizations.length === 0`).
- **8 Legacy Deep-Link Redirects** *(preserved in `resolveCanonicalDestination`)*: `/home` -> `/overview`, `/opportunities` -> `/content?section=pipeline`, `/research` -> `/content?section=create`, `/calendar` -> `/content?section=publish`, `/evidence` -> `/brand-brain?section=knowledge`, `/competitors` -> `/brand-brain?section=audience`, `/automations` -> `/settings?section=automations`, `/site-renewal` -> `/growth?section=renewal`.

#### Express Backend API (`server.ts` + 11 Routers = 175 Total Endpoints)
- `server.ts` (`3` root endpoints): `GET /api/health`, `GET /api/openapi.json`, `POST /api/inngest`.
- `/api/tenancy` (`src/server/routes/tenancy.ts` — `27` endpoints): orgs, brands, websites, members, roles, status, RLS verification, resumable onboarding, org/brand invitations.
- `/api/brand-brain` (`src/server/routes/brand-brain.ts` — `29` endpoints): profile, products, audiences, voice & examples, terminology, policies, competitors, file upload, ingestion, vector/keyword search, sources, documents, chunks, evidence status, AI auto-fill.
- `/api/articles` (`src/server/routes/article.ts` — `30` endpoints): CRUD, status, working-document autosave, immutable versions & restore, per-block update & Smart Block Rewrite, brief generation, deterministic `seo`/`geo`/`brand`/`evidence` audits, AI `optimize/seo|geo|brand`, internal-links, exact `approve-version`, reviews/comments, media upload.
- `/api/opportunities` (`src/server/routes/opportunities.ts` — `7` endpoints): list, detail, generate, accept, dismiss, create-article, complete.
- `/api/research` (`src/server/routes/research.ts` — `15` endpoints): projects, opportunity handoff, questions, sources, findings + review, brief prepare/update/review.
- `/api/publishing` (`src/server/routes/publishing.ts` — `6` endpoints): list/save/test/delete WordPress integrations, publish/update article, CMS mappings.
- `/api/overview` (`src/server/routes/overview.ts` — `1` endpoint): authoritative brand pipeline counts.
- `/api/workflow` (`src/server/routes/workflow-v3.ts` — `32` endpoints): signed asset serving, live OpenRouter model catalog & orchestration plan, website knowledge URL/sitemap sync & internal link suggestions, manual/automated feed discovery & feedback, keyword analysis & approval, outline generation & approval, orchestrated article generation & one-click `auto-generate`, publication scheduling, social content & accounts, live Google Search Central guidelines, RLS diagnostics.
- `/api/growth` (`src/server/routes/growth.ts` — `9` endpoints): Google OAuth PKCE start/callback, GSC/GA4 property discovery & binding, daily sync, disconnect, recommendation-to-opportunity conversion, growth learning slot recommendations.
- `/api/ops` (`src/server/routes/automation-billing.ts` — `13` endpoints): worker batch tick, automation rules & runs/cancel, notifications, Paddle billing summary/checkout/change/cancel/portal/webhook, org cost breakdown.
- `/api/site-renewal` (`src/server/routes/site-renewal.ts` — `3` endpoints): connected renewal sources + Google updates, remote WP decay scan, remote post renewal.
- **OpenAPI Coverage Note**: `openapi/omnirank.openapi.json` currently documents `12` typed paths (`src/shared/api-schemas.ts`) out of `175` total Express endpoints.

#### Baseline UI / Demo-Mode Observations Recorded During `OR-R7-00` Browser Audit
1. `GET /api/opportunities/:brandId` returned `HTTP 500` in pure local `DEMO_MODE=true` (when no live Supabase env is set).
2. `GET /api/site-renewal/:brandId/sources` returned `HTTP 401` with `Bearer demo-token` in `DEMO_MODE=true` because `resolveBrandRouteAuth` requires a live/gateway token for that endpoint.
3. Switching to the secondary demo organization (`Nexus Ventures Corp` / `Nexus AI Lab`) returned `HTTP 403` on demo-token calls for `social-accounts`, `publishing/integrations`, and `growth/learning-recommendations`.
4. Clicking `Existing Content Audit & Renewal` inside `/growth` switches the tab cleanly in React state without updating the URL query parameter to `?section=renewal`.
5. In `ArticleEditorView` (`320px` right `STUDIO TOOLS` rail), the 7th tab (`Publish`) wraps onto a second row, and launching `Write Manually` sets the top bar title while keeping the inner editor heading placeholder as `Untitled Article` until edited.

### 3.4 BlockNote Canvas Baseline (`src/components/views/ArticleEditorView.tsx` & `ContentView.tsx`)
- **Packages**: `@blocknote/core@^0.55.0`, `@blocknote/react@^0.55.0`, `@blocknote/mantine@^0.55.0` (`@mantine/core@^9.6.3`).
- **Canonical Document Model**: `ArticleEnvelope` (`ARTICLE_SCHEMA_VERSION`), supporting **16 `V1_BLOCK_TYPES`**: `heading`, `paragraph`, `bulletList`, `numberedList`, `table`, `comparisonTable`, `image`, `youtube`, `quote`, `statistic`, `callout`, `cta`, `faq`, `code`, `citation`, `divider`. HTML is never stored as source of truth; Gutenberg/WordPress HTML is derived at publish time (`src/server/publishing/html-serializer.ts`).
- **Preserved Features (`VERIFY-ONLY`)**:
  - 3-column layout: Left `NAVIGATOR` (`Outline`, `Blocks`, `Versions`), Center `BlockNoteView`, Right `STUDIO TOOLS` (`AI`, `SEO`, `GEO`, `Evidence`, `Brand`, `Links`, `Publish`).
  - Three display modes (`inline`, draggable/resizable `floating` across all sidebar views, `fullscreen`).
  - Working-document autosave (`PUT /api/articles/:brandId/:articleId/autosave`), immutable version snapshots (`POST .../versions`), version restore, exact-version approval (`approve-version`), working-doc edit invalidation trigger (`fn_invalidate_approval_on_working_doc_edit`).
  - Per-block AI rewrite (`Smart Block Rewrite`) with inline `ActionCostBadge` telemetry, direct image upload, and `.docx`/`.pdf`/`.md`/`.html` article import.
- **Rev.7 Target Extensions Needed (Without Replacing Canvas)**:
  - Bind pinned `PolicyPack` rule checks and Judge `RuleResults` directly into the existing right inspector rail.
  - Support 1–3 candidate tournament drafts (`Candidate A/B/C`) feeding winning draft + `AssetPlan` anchors into the same BlockNote document without manual per-asset Create/Insert clicks.
  - Support side-by-side section patch diffing & Judge score delta (`Original v1` vs `Proposed v2`) for `optimize_existing` runs.

### 3.5 Canonical 24-Agent Roster Mapping (Master Architecture pp. 9–11)

Rev.7 standardizes **24 English-only canonical agent names** (logical role contracts orchestrated by `Pilot` and routed by `OmniRouter`, not 24 mandatory LLM calls per run):

| # | Canonical Rev.7 Agent | Current Codebase Mapping | Baseline Status | Rev.7 Target Artifact & Gap Summary |
|---|---|---|---|---|
| 1 | **Pilot** | `src/server/ai-modules/orchestration.ts`, `src/server/routes/workflow-v3.ts`, `src/server/routes/automation-billing.ts`, `src/server/automation/scheduler.ts` | **EXTEND** | Has durable `workflow_runs`/`workflow_steps` lease worker & `auto-generate`; needs canonical stage state machine (`ContentRun`, `CandidateSet`, `AssetJob` DAG, exact-version invalidation, pause/resume on hard blockers). |
| 2 | **OmniRouter** | `src/server/omnirouter/router.ts`, `openrouter-adapter.ts`, `budget-ledger.ts`, `gemini-adapter.ts` | **EXTEND** (`VERIFY-ONLY` core text ZDR/budget) | Has free-first ZDR routing, `ai_budget_reservations`, live `/api/v1/models` catalog; needs multimodal capability discovery (image/video/vision), held-out benchmark lab, and `RouteReceipt` modality fallbacks. |
| 3 | **Brand Atlas** | `src/server/routes/brand-brain.ts`, `src/server/brand-brain/*`, `website-knowledge.ts`, `embeddings.ts` | **EXTEND** (`VERIFY-ONLY` core CRUD/RAG) | Has profile, products, audiences, voice, terminology, policies, competitors, `website_pages`, pgvector chunks, evidence claims; needs asset/claim dependency graph & freshness impact tracing. |
| 4 | **Radar** | `src/server/discovery/idea-agent.ts`, `src/server/opportunity/engine.ts` | **EXTEND** | Has RSS/Atom + manual URL discovery, fingerprint dedupe, feedback scoring; needs multi-origin `SignalEvent` queue,Rev.7 6-factor new-content priority math (Master pp. 21–22), and hard missing-evidence gates (`unscored`/`investigate`). |
| 5 | **Policy Watch** | `src/server/services/google-search-updates.ts` | **EXTEND** | Fetches live Google Search Central Blog Atom/RSS feed; needs persistent source snapshots, text diffing, rule proposal generation, regression fixture testing, and owner-approved immutable `PolicyPack` versioning ( note: retire May 2026 FAQ rich-result bonus per Master p. 80). |
| 6 | **Audience** | `brand_audiences` CRUD (`src/components/brand-brain/AudiencesTab.tsx`, `brand-brain.ts`) | **EXTEND** | Stores static personas; needs `AudiencePack` synthesis combining segments, community question signals, and engagement cohorts. |
| 7 | **Strategist** | `generateAiOutlineWithOmniRouter`, `buildSeoGeoOutlineProposal` (`orchestration.ts`) | **EXTEND** | Generates outlines & FAQs; needs explicit `StrategyPack` with 12 editorial blog format recommendations (Master pp. 27–29), adaptive depth/list counts, and pinned `PolicyPack` rules. |
| 8 | **Keyword Finder** | `src/server/keywords/intelligence.ts` | **EXTEND** (`VERIFY-ONLY` non-fabrication rule) | Extracts n-grams, Wikipedia/DDG suggestions, GSC join, and sets `externalMetricsStatus: "not_available"`; needs BYO API adapters (Semrush v4, DataForSEO SERP, AlsoAsked PAA) with raw `provider_snapshots`. |
| 9 | **Source Scout** | Partial (`research_sources`, `brand-brain/ingest`, `idea-agent.ts`) | **NEW / EXTEND** | Needs niche-adaptive `SourceProfile` discovery, Crossref/Crossmark/OpenAlex/PubMed metadata adapters, canonical URL/DOI screening, and freshness classification (`SourcePack`). |
| 10 | **Researcher** | `src/server/research/engine.ts`, `src/server/research/repository.ts` | **EXTEND** (`VERIFY-ONLY` project/finding/brief base) | Has `research_projects`, questions, sources, findings, `prepareBrief`; needs claim-to-excerpt verification, date integrity (`published_at`/`effective`/`retrieved_at`/`verified_at`), retraction checks, and unified `ResearchPack`. |
| 11 | **Linker** | `src/server/brand-brain/website-knowledge.ts` (`suggest-links`), `article_link_plans`, `internal_link_suggestions` | **EXTEND** | Suggests same-site internal links; needs 5-class `LinkPlan` (internal SEO, owned cross-channel YouTube/social, external editorial citations, affiliate `rel="sponsored"`, incoming older-page link patches) + destination health checks. |
| 12 | **Writer** | `src/server/generation/content-generator.ts`, `executeOrchestratedArticleGeneration` (`orchestration.ts`), block rewrite (`article.ts`) | **EXTEND** | Writes single canonical `ArticleEnvelope` & rewrites blocks; needs 1–3 candidate tournament (`Candidate A/B/C` distinct angles) and section-scoped patches for `optimize_existing`. |
| 13 | **Image Maker** | Deterministic SVG builders in `orchestration.ts` + manual `upload-media` in `article.ts` | **NEW / EXTEND** | Needs `AssetPlan` hero/contextual image routing via OpenRouter image models or owned brand photo reuse, vision QC, rights metadata, responsive dimensions, and natural alt/caption. |
| 14 | **Video Maker** | `youtube` block embed support in `ArticleEditorView.tsx` only | **NEW** | Needs optional `VideoVersion` script/storyboard/async OpenRouter video job polling, transcript/captions, and graceful optional skip when motion adds low value. |
| 15 | **Data Analyst** | Basic `table` / `comparisonTable` / static SVG bar chart in `orchestration.ts` | **NEW / EXTEND** | Needs verified `Dataset` store (real values, units, effective dates, formulas, cell evidence IDs) and deterministic chart/table rendering (no invented numbers; notice baseline `buildPerformanceChartSvg` uses illustrative `[94, 88, 84, 91]` weights that must be replaced by verified dataset values or omitted in Rev.7). |
| 16 | **Diagram Maker** | `buildEditorialWorkflowSvg`, `buildFrameworkMatrixSvg` (`orchestration.ts`) | **EXTEND** | Has deterministic SVG layout helpers; needs validated structured node/edge `DiagramSpec`, semantic topology check, and accessible text alternative. |
| 17 | **Commerce** | `brand_products` table (`brand-brain.ts`) | **NEW / EXTEND** | Needs `Commerce` catalogue (`RevenuePlan` / approved offers, service CTAs, affiliate tracking + mandatory disclosure checks, optional Shopify product availability sync). |
| 18 | **Inspector** | `src/server/quality/audits.ts` (`runSeoAudit`, `runGeoAudit`, `runBrandAudit`, `runEvidenceAudit`) | **EXTEND** | Runs deterministic checks on working doc / `article_versions`; needs full Rev.7 rule check catalogue (`SEO-01..06`, `AEO-01..03`, `GEO-01..04`, `E-01..03`, `Q-01..03`, `U-01..04`), rendered link/schema/asset verification, and `0/25/50/75/100` anchor evidence logging. *(Note: current `runGeoAudit` rewards `faq` presence and `runSeoAudit` requires `>= 800` words—must align with Rev.7 adaptive length & May 2026 FAQ retirement.)* |
| 19 | **Judge** | Partial (`approve_article_version` RPC, `content_reviews`, `approval_requirements`) | **NEW / EXTEND** | Needs independent `Judge` comparative candidate selector (blind A/B/C comparison), deterministic 5-dimension `Scorecard` calculator (Master pp. 47–53), hard-gate blocker enforcement, and before/after score delta. |
| 20 | **Publisher** | `src/server/publishing/service.ts`, `wordpress-client.ts`, `html-serializer.ts` | **EXTEND** (`VERIFY-ONLY` atomic claim & WP publish) | Has `claim_publishing_job`, SSRF guard, AES-256-GCM credentials, slug conflict guard, Gutenberg serializer; needs pre-edit backup snapshot, remote revision conflict check, post-publish live HTML render verification, and rollback support. |
| 21 | **Outreach** | `social_content_outputs` & social accounts (`workflow-v3.ts`) | **EXTEND** | Has social post adaptations; needs permissioned cross-channel distribution, legitimate editorial backlink outreach drafts (off by default), and idempotent ALLIN `BD Hub` lead event handoff. |
| 22 | **Revenue** | SaaS subscription/AI cost tracking only (`automation-billing.ts`, `usage_entitlement_ledger`) | **NEW** | Needs customer content monetization analytics (`RevenuePack`: authorized display ads, affiliate commissions, Shopify orders/refunds, BD Hub lead references, estimated vs confirmed reconciliation). |
| 23 | **Growth** | `src/server/routes/growth.ts`, `src/server/routes/site-renewal.ts` | **EXTEND** (`VERIFY-ONLY` Google OAuth PKCE) | Has GSC/GA4 OAuth & daily sync + WP decay scanner; needs canonical `content_id` GSC+GA4 period-matched cohort join, GSC `scope=generativeAi` visibility (Dec 2026 API, no query/position, no double-count), and 5-cause decline diagnosis before recommending rewrites. |
| 24 | **Coach** | `GET /api/growth/:brandId/learning-recommendations` & `idea_feedback` adjustment | **NEW / EXTEND** | Needs controlled learning loop: evaluate post-publish cohorts, benchmark challenger models & rule changes on held-out fixtures, and issue versioned owner-approved rollout/rollback proposals. |

### 3.6 Connectors & Live Credential Readiness Matrix (`BLOCKED-LIVE` Policy)

Per `OR-R7-00` rules, **every integration lacking verified live credentials or authorization in the execution environment is classified `BLOCKED-LIVE` (never live `PASS`)**, and **no production writes** are executed even where keys exist in `/Users/apple/Desktop/OmniRank/.env`:

| Integration / Connector | Code & Adapter Status | Local / Staging Verification | Live Status | Notes & Required Gates |
|---|---|---|---|---|
| **Supabase Auth / Postgres / RLS / Storage** | Implemented (`src/server/supabase/*`, `src/server/storage/r2.ts`, 28 migrations) | **VERIFIED** in isolated local PG 17 (`omnirank_test`, 30/30 test files) | **`BLOCKED-LIVE` (No Prod Writes)** | Hosted project `dmtmlrzrfztmcdqfixgw` is at `00001..00024` (`00025..00027` unpushed). Zero hosted writes permitted in Rev.7 feature work. |
| **OpenRouter (Text / OmniRouter)** | Implemented (`openrouter-adapter.ts`, ZDR, budget reservations, live model catalog) | **VERIFIED** via contract & deterministic mocks | **`BLOCKED-LIVE`** | Key exists in main worktree `.env` (not copied to feature worktree; zero paid calls authorized). Image/video multimodal endpoints not yet wired. |
| **WordPress REST API (`Publisher` + `Site Renewal`)** | Implemented (`wordpress-client.ts`, `PublishingService`, SSRF guard, AES-256-GCM vault) | **VERIFIED** against real local HTTP WordPress test server (`ALLOW_LOCAL_WORDPRESS_TEST=true`) | **Local Sandbox `PASS` / External CMS `BLOCKED-LIVE`** | Use local WordPress / `@wp-playground/cli` for automated staging acceptance; never write to live customer sites. |
| **Google Search Central Blog Feed (`Policy Watch` seed)** | Implemented (`src/server/services/google-search-updates.ts`) | **VERIFIED** (read-only Atom/RSS parser + official fallback) | **Read-Only Public Feed** | Needs expansion to versioned source snapshot/diff registry (`OR-R7-02`). |
| **Google OAuth + Search Console + GA4 (`Growth`)** | Implemented (`src/server/routes/growth.ts`, PKCE S256, independent scopes, property picker) | **VERIFIED** in PG 17 + HTTP integration suite (`or_w01_v35`) | **`BLOCKED-LIVE`** | Requires interactive `accounts.google.com` owner consent & verified GSC/GA4 properties; GSC Dec 2026 `scope=generativeAi` not yet implemented. |
| **Paddle Billing Sandbox (SaaS Entitlements)** | Implemented (`src/server/billing/paddle-adapter.ts`, HMAC webhook, Stripe removed) | **VERIFIED** in PG 17 + HTTP anti-forgery/dedupe suite (`or_w01_v35`) | **`BLOCKED-LIVE`** | Live Paddle Sandbox account sign-in & live webhook delivery remain owner-gated. |
| **Cloudflare R2 Object Storage** | Optional adapter implemented (`src/server/storage/r2.ts`) | **VERIFIED** (falls back to `SupabaseStorageAdapter` / local storage) | **`BLOCKED-LIVE` (Optional)** | Not required when Supabase Storage is primary. |
| **Semrush SEO API v4 (`Keyword Finder`)** | Not implemented | N/A | **`BLOCKED-LIVE`** | Bring-your-own server-side API key connector planned in `OR-R7-04` / `OR-R7-07`. |
| **DataForSEO SERP & AlsoAsked PAA (`Keyword Finder`)** | Not implemented | N/A | **`BLOCKED-LIVE`** | Licensed SERP & PAA snapshot adapters planned in `OR-R7-04` / `OR-R7-07`. |
| **Scholarly Metadata APIs (Crossref, Crossmark, OpenAlex, PubMed)** | Not implemented | N/A | **`NEW` (Public Read-Only)** | Planned for `Source Scout` (`OR-R7-08`) with strict abstract-vs-full-text distinction. |
| **Shopify Admin GraphQL, Affiliate & Ad Networks (`Commerce` / `Revenue`)** | Not implemented | N/A | **`BLOCKED-LIVE`** | Planned as optional tenant-scoped connectors (`OR-R7-12`); missing accounts must stay `Not connected`. |
| **ALLIN BD Hub / CRM & ERP Event Endpoints** | Not implemented | N/A | **`BLOCKED` + `BLOCKED-LIVE`** | Blocked on ALLIN Integration Standard doc `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` + target staging credentials. |

### 3.7 Baseline Test, Lint/Typecheck & Build Execution Receipt

Executed in clean feature worktree `/Users/apple/.gemini/antigravity/worktrees/OmniRank/omnirank_rev7_audit_docs` at baseline `HEAD` `8f8e9f499b43c50bf1c8cfec956091e1478204ea`:

| Check | Exact Command Executed | Result | Pass / Fail / Skip Counts |
|---|---|---|---|
| **Dependency Lockfile Install** | `bun install --frozen-lockfile` | **PASS** (exit `0`) | `398` packages installed (`799ms`) |
| **TypeScript Typecheck / Lint** | `bun run lint` (`tsc --noEmit`) | **PASS** (exit `0`) | `0` errors |
| **Unit & Contract Test Suite (No PG env)** | `bun run test` (`vitest run`) | **PASS** (exit `0`) | Test Files: **`26 passed \| 0 failed \| 4 skipped` (`30` total)**; Tests: **`348 passed \| 0 failed \| 21 skipped` (`369` total)** (`2.82s`) |
| **Full Suite + Real PostgreSQL 17 RLS + Local WordPress HTTP** | `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun run test` | **PASS** (exit `0`) | Test Files: **`30 passed \| 0 failed \| 0 skipped` (`30` total)**; Tests: **`369 passed \| 0 failed \| 0 skipped` (`369` total)** (`9.87s`) |
| **Production Client + Server Bundle Build** | `bun run build` (`vite build && esbuild server.ts ...`) | **PASS** (exit `0`) | Client: `dist/index.html`, `dist/assets/index-ONM1CSxG.js` (`2,100.62 kB`), `dist/assets/index-DdGvkxmB.css` (`353.34 kB`); Server: `dist/server.js` (`954.6 kB`) |

### 3.8 Baseline UI Screenshots (`1440x900`, Isolated `DEMO_MODE=true` on `http://localhost:3117`)

All 11 baseline screenshots were captured via the built-in webview browser against the unmodified baseline `HEAD` (`8f8e9f4`) with zero external writes and committed under `docs/omnirank/assets/rev7-baseline/`:

| # | Screen / Workspace | Route Audited | Committed Screenshot File | Baseline Verification Notes |
|---|---|---|---|---|
| 01 | **Overview — Operational Pipeline** | `/overview` | [`assets/rev7-baseline/01-overview-pipeline.png`](./assets/rev7-baseline/01-overview-pipeline.png) | Renders 8 pipeline state counters and 4 quick-navigation cards (`VERIFY-ONLY` shell; fix demo `GET /api/opportunities` 500 later). |
| 02 | **Overview — Closed-Loop System Architecture** | `/overview` (below fold) | [`assets/rev7-baseline/02-overview-architecture-diagram.png`](./assets/rev7-baseline/02-overview-architecture-diagram.png) | Interactive 5-engine architecture & DB schema inspector renders cleanly (`VERIFY-ONLY`). |
| 03 | **Content Studio — Ideas & Pipeline** | `/content?section=pipeline` | [`assets/rev7-baseline/03-content-pipeline-kanban.png`](./assets/rev7-baseline/03-content-pipeline-kanban.png) | Idea Discovery URL/title bar + 4-column Kanban board + AI Signals toggle (`VERIFY-ONLY` route). |
| 04 | **Content Studio — Create (`Canvas` tab)** | `/content?section=create` | [`assets/rev7-baseline/04-content-create-wizard.png`](./assets/rev7-baseline/04-content-create-wizard.png) | AI-First Content Creation Wizard with content types, visual/graph/table counts, and one-click `Auto-Research & Generate Complete Content`. |
| 05 | **BlockNote Canvas — 3-Column Editor** | `/content?section=create&articleId=...` | [`assets/rev7-baseline/05-blocknote-canvas-3col.png`](./assets/rev7-baseline/05-blocknote-canvas-3col.png) | Left `NAVIGATOR` (`Outline`/`Blocks`/`Versions`), Center `@blocknote/mantine` editor, Right `STUDIO TOOLS` (`AI`/`SEO`/`GEO`/`Evidence`/`Brand`/`Links`/`Publish`), plus `Float Over Tabs` & `Full Screen` controls (`VERIFY-ONLY` core editor; preserve intact). |
| 06 | **Content Studio — Publish & Calendar** | `/content?section=publish` | [`assets/rev7-baseline/06-content-publish.png`](./assets/rev7-baseline/06-content-publish.png) | Website vs Social channel selector, visual calendar scheduling, and WordPress destination controls. |
| 07 | **Brand Brain — Profile & Auto-Fill** | `/brand-brain?section=profile` | [`assets/rev7-baseline/07-brand-brain-profile.png`](./assets/rev7-baseline/07-brand-brain-profile.png) | `Knowledge Readiness 100%` in demo profile, AI Brand Auto-Fill from website/social/docs, and 4 top tabs (`Profile`, `Knowledge`, `Audience`, `Guidelines`). |
| 08 | **Growth Brain — GSC & GA4 Performance** | `/growth` | [`assets/rev7-baseline/08-growth-metrics.png`](./assets/rev7-baseline/08-growth-metrics.png) | Independent `GSC Only`, `GA4 Only`, and `Connect GSC & GA4` controls + honest unsynced empty state. |
| 09 | **Growth Brain — Existing Content Audit & Renewal** | `/growth` (`Existing Content Audit & Renewal` tab) | [`assets/rev7-baseline/09-growth-existing-content-renewal.png`](./assets/rev7-baseline/09-growth-existing-content-renewal.png) | Integrated website selector, public URL scanner (`$0.0000`), and transparent per-article renewal estimate; URL `?section=renewal` sync gap noted. |
| 10 | **Admin — Integrations** | `/integrations` | [`assets/rev7-baseline/10-settings-integrations.png`](./assets/rev7-baseline/10-settings-integrations.png) | WordPress, Google Search Console/GA4, Social accounts, and AI routing integration cards. |
| 11 | **Admin — Billing & Usage** | `/billing` | [`assets/rev7-baseline/11-settings-billing.png`](./assets/rev7-baseline/11-settings-billing.png) | Provider-neutral Paddle Billing Sandbox plans (`Spark Free`, `Launchpad`, `Velocity Pro`, `Empire Scale`) & usage counters. |

---

## 4. Rev.7 Sequential Roadmap (`OR-R7-00` through `OR-R7-16`)

Aligned with Master Architecture §19 & §19A (pp. 71–72) and UI/UX Handoff §22–§23 (pp. 72–76). Note: `OR-R7-00` satisfies the read-only Baseline Audit & ALLIN Execution Ledger (`Master Prompt 01` baseline inventory + governance contract). Each subsequent `OR-R7-XX` task executes **one at a time**, updates Section 5 with its ALLIN Impact Block and verification evidence, and stops after committing green changes on the authorized feature branch.

| Task ID | Master §19 Ref | Scope Summary | Reuse / `VERIFY-ONLY` Baseline | Planned Status / Live Credential Gate |
|---|---|---|---|---|
| **`OR-R7-00`** | Prompt 01 (Baseline Audit & Governance) | Read Rev.7 Master/UI PDFs + ALLIN standard check; audit repo, branch, deployed revision, schema, routes, BlockNote Canvas, 24 agents, connectors, tests, screenshots; create `docs/omnirank/rev7-execution.md`. | All existing 30 test files (`369` tests) verified green; zero feature edits. | **`PASS`** *(Baseline & Ledger)* / **`BLOCKED`** *(ALLIN Drive doc `404`)* |
| **`OR-R7-01`** | Prompt 02 (Guidelines Schema & Stage-Zero Bootstrap) | Sync local `omnirank_test` (`00025..00027`) + `database.types.ts`; add forward migration `00028` for versioned `PolicyPack`, rule evidence registry (official/observed/editorial/experimental/custom, retiring May 2026 FAQ rich-result bonus), brand/settings Guidelines Library UI (`UI pp. 3, 68, 70`), RLS, and behavioral tests. | Reuse `brand_policies` & `BrandBrainView` / `SettingsView` without adding a new top-level sidebar tab. | **NEXT TASK (`PENDING`)** — Local PG `PASS` target |
| **`OR-R7-02`** | Prompt 03 (Policy Watch + Approval Workflow) | Source monitoring snapshots, dated diffs, proposed rule updates, fixture impact preview (old vs new rubric), owner approve/reject/edit/rollback, pinned `PolicyPack` on in-flight runs (`Master p. 3, 35, 54`; `UI pp. 4, 69`). | Extend `src/server/services/google-search-updates.ts`. | `PENDING` |
| **`OR-R7-03`** | Prompt 04 (API Connector Framework & BYO Credentials) | Unified tenant-scoped connector & `provider_snapshots` store (request receipt, locale, period, completeness, health, revoke, server-only `protected_credentials` encryption, `unavailable != 0`) (`Master pp. 23, 67–68`; `UI pp. 19, 64`). | Reuse `protected_credentials` AES-256-GCM vault & `integrations` table (`VERIFY-ONLY` WP vault). | `PENDING` (`BLOCKED-LIVE` for unconfigured external keys) |
| **`OR-R7-04`** | Prompt 05 (GSC + GA4 + Existing CMS Content Monitor) | Canonical `content_id` website inventory intake (single URL + WP/sitemap bulk, read-only first), period-matched GSC + GA4 landing-page cohort join, GSC Dec 2026 `scope=generativeAi` (no query/position, no double-count), sparse/incomplete date flags (`Master pp. 16, 24, 61`; `UI pp. 16–17, 22–23, 34, 55`). | Extend `growth.ts`, `website-knowledge.ts`, `site-renewal.ts`; preserve PKCE OAuth (`VERIFY-ONLY`). | `PENDING` (`BLOCKED-LIVE` for live Google OAuth) |
| **`OR-R7-05`** | Prompt 06 (Radar & Growth Discovery Routes + Today Queue) | Unified `SignalEvent` & deduplicated `OpportunityRecord` queue (`NEW` vs `OPTIMIZE`), separate existing-page vs new-topic priority formulas with hard missing-data gates (`unscored`/`investigate`), Today contextual evidence drawer (`Why?` without redirect) (`Master pp. 14–22`; `UI pp. 5–8, 76`). | Extend `opportunities.ts`, `idea-agent.ts`, `HomeView.tsx` / `OpportunitiesView.tsx` without removing routes. | `PENDING` |
| **`OR-R7-06`** | Prompt 07 (Keyword Finder + Authorized Search APIs) | `KeywordPack` adapter contract for GSC queries, BYO Semrush v4, DataForSEO live SERP, AlsoAsked PAA & user SME questions; question coverage map; Growth Data Explorer optional views (`Master pp. 20, 23, 25–26`; `UI pp. 21, 24–26, 29–30`). | Extend `src/server/keywords/intelligence.ts` (`VERIFY-ONLY` zero-fabrication contract). | `PENDING` (`BLOCKED-LIVE` without Semrush/SERP/AlsoAsked keys) |
| **`OR-R7-07`** | Prompt 08 (Source Scout, Researcher & Unified ContentBrief) | Niche `SourceProfile` & freshness windows; Crossref/Crossmark/OpenAlex/PubMed discovery; claim-to-excerpt authentication; Strategist 12 blog formats & adaptive depth; frozen versioned `ContentBrief` (`PolicyPack` + `BrandPack` + `KeywordPack` + `SourcePack` + link/media/CTA plan) (`Master pp. 27–35`; `UI pp. 31–33, 37–40`). | Extend `src/server/research/engine.ts` & `content_briefs` / `content_outlines`. | `PENDING` |
| **`OR-R7-08`** | Prompt 09 (OmniRouter Model Registry & Benchmark Lab) | Capability/modality discovery (text, image, video, vision), eligibility filter, held-out task benchmark lab, cost reservation receipts, modality-specific fallbacks & owner-approved routing promotion/rollback (`Master pp. 41, 66`; `UI pp. 43, 65`). | Extend `src/server/omnirouter/*` (`VERIFY-ONLY` ZDR & `AiBudgetLedger`). | `PENDING` (`BLOCKED-LIVE` for paid live model benchmarks) |
| **`OR-R7-09`** | Prompt 10 (Preserve Canvas; Autonomous Writer & 3-Candidate Tournament) | One-start `Pilot` execution (`Quick` 1 draft, `Professional`/`Deep` 3 varied candidates A/B/C, `optimize_existing` targeted patch), blind text comparison -> 1 winner loaded into preserved BlockNote Canvas (`Master pp. 38–39, 44–45`; `UI pp. 10–12, 41, 46, 54`). | Preserve `ArticleEditorView.tsx` (`VERIFY-ONLY` BlockNote blocks, versions, floating mode, per-block rewrite). | `PENDING` |
| **`OR-R7-10`** | Prompt 11 (OmniStudio Multimedia & Evidence-Linked Assembly) | Async `AssetPlan` / `AssetJob` DAG (`Image Maker`, `Video Maker`, `Data Analyst` verified `Dataset` charts/tables, `Diagram Maker` structured specs), rights/alt/transcript QC, automatic insertion at stable BlockNote block anchors without fake numeric chart data (`Master pp. 37, 40, 42`; `UI pp. 42, 44`). | Reuse `SupabaseStorageAdapter` & BlockNote `table`/`comparisonTable`/`image`/`youtube` blocks. | `PENDING` (`BLOCKED-LIVE` for live paid image/video APIs) |
| **`OR-R7-11`** | Prompt 12 (Linker, Commerce & Outreach + ALLIN Lead Event Contract) | 5-class `LinkPlan` + rendered href health; `Commerce` approved product/service/affiliate/Shopify offer catalogue & mandatory disclosures; older-page incoming link patch proposals; permissioned `Outreach` & idempotent ALLIN `BD Hub` lead event handoff (`Master pp. 36, 57–58, 69`; `UI pp. 62–63`). | Extend `website-knowledge.ts`, `brand_products`, `social_content_outputs`. | `PENDING` (**`BLOCKED`** on ALLIN doc `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` for live BD Hub schema; `BLOCKED-LIVE` for Shopify/Affiliate) |
| **`OR-R7-12`** | Prompt 13 (Inspector + Judge & Reproducible 5-Dimension Scorecard) | Deterministic `Scorecard` calculator (`SEO 30%`, `AEO 12.5%`, `GEO 12.5%`, `Evidence 20%`, `Originality 15%`, `UX/Commercial 10%`), `0/25/50/75/100` anchored `RuleResults`, synthetic arithmetic fixture (`89.9375 -> 89.9`), N/A renormalization, hard blockers, auto-repair loop, exact-version hash invalidation, before/after delta (`Master pp. 46–53`; `UI pp. 13, 45, 47–53`). | Extend `src/server/quality/audits.ts` & `approve_article_version` gate. | `PENDING` |
| **`OR-R7-13`** | Prompt 14 (Publisher Same-ID Republication, Rollback & Post-Publish Monitor) | Preflight live fetch, restorable backup snapshot, remote revision conflict block, same-ID WordPress update (preserving slug/date/authorship), post-publish rendered HTML/link/schema verification, rollback, and Growth monitoring binding (`Master pp. 57, 64–65`; `UI pp. 14–15, 73`). | Extend `PublishingService` (`VERIFY-ONLY` local HTTP WP test server & atomic job claim). | `PENDING` (Local WP `PASS` target; live external CMS `BLOCKED-LIVE`) |
| **`OR-R7-14`** | Prompt 15 (Revenue Reconciliation, Freshness Loop & Coach Continuous Learning) | `RevenuePack` attribution (estimated vs confirmed, ERP owns financial truth); source-change / claim dependency impact alerts (`13A`); `Coach` cohort outcome evaluation & gated policy/model/rubric proposals (`Master pp. 56, 58–60, 66`; `UI pp. 56–59`). | Extend `growth.ts`, `automation-billing.ts`. | `PENDING` (`BLOCKED-LIVE` for live ad/affiliate/Shopify/ERP feeds) |
| **`OR-R7-15`** | Prompt 16 (End-to-End Acceptance, Regression & Release Readiness) | Full Rev.7 acceptance matrix (`Master p. 73`; `UI pp. 72–76`), negative/tenancy/hard-gate/idempotency tests, Demo-mode baseline bug cleanup, responsive/accessibility checks, staging readiness report (no unauthorized production deploy). | Full 30+ test file regression suite + browser E2E verification. | `PENDING` |

*(Note: If an operator prompt invokes Master §19 Prompts `02..16` using 1-based numbering `OR-R7-01..15` as above—or `OR-R7-02..16` treating `OR-R7-01` as staging DB `00025..00027` + `database.types.ts` parity + Guidelines bootstrap—always match the exact scope stated in the incoming user prompt and log it in Section 5 before editing.)*

---

## 5. Task Execution Log

### Task `OR-R7-00` — Rev.7 Specification Review, Repository/Deployment/Schema/UI Baseline Audit & Execution Ledger

#### Pre-Task ALLIN Ecosystem Impact Log
- **System Owner**: `OmniRank` (Read-only baseline audit & engineering governance documentation; zero runtime or schema mutations).
- **Canonical Identifiers Audited (Read-Only)**: `organization_id`, `brand_id`, `website_id`, `article_id`, `version_id`, `opportunity_id`, `research_project_id`, `workflow_run_id`, `integration_id`, `credential_ref`, Supabase project ref `dmtmlrzrfztmcdqfixgw`, Google Drive doc ID `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7`.
- **Other ALLIN Apps Impacted**: `None` in `OR-R7-00` (read-only). Documented cross-app source-of-truth boundaries for `BD Hub / CRM` (qualified leads/opportunities) and `ERP` (contracts/orders/invoices/financial truth) from Master Architecture p. 69, and flagged original Drive doc `1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` as `BLOCKED` (`HTTP 404 notFound` under `pycodeai26@gmail.com`).
- **Required Approvals**: User explicitly authorized tested commits and pushes on fresh feature branch `omnirank_rev7_audit_docs` to existing GitHub `origin` (`https://github.com/frwa-aiseer/OmniRank.git`); zero changes to `main`, zero deployments, zero production writes, zero sharing changes.

#### Verification Commands & Exact Results
1. **ALLIN Integration Standard Read-Only Drive Check**:
   - Command: `gdrive readonly info 1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7 --json`
   - Result: Exit `1` — `getting info: googleapi: Error 404: File not found: 1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7., notFound` (logged as reference `BLOCKED`; no `mutate` or sharing commands run).
2. **Read-Only Deployed Environment Probes**:
   - Railway `GET https://omnirank-production-91c3281f.up.railway.app/api/health` -> `HTTP/2 200` (`{"status":"ok","service":"OmniRank Server","nodeEnv":"production","authConfigured":true}`); JS bundle `/assets/index-yhSy-Fx9.js` verified at `HEAD` `8f8e9f4`.
   - Hosted Supabase `GET https://dmtmlrzrfztmcdqfixgw.supabase.co/rest/v1/<table>?select=*&limit=0` -> `00001..00024` tables HTTP `200`; `00027` (`workspace_invitations`) HTTP `404 PGRST205`.
3. **TypeScript Typecheck / Lint**:
   - Command: `bun run lint`
   - Result: **PASS** (`tsc --noEmit`, exit `0`, `0` errors).
4. **Default Vitest Run (Unit / Schema / Contract Tests)**:
   - Command: `bun run test`
   - Result: **PASS** (exit `0`) — **`26` test files passed, `4` skipped (`30` total); `348` tests passed, `0` failed, `21` skipped (`369` total)** in `2.82s`.
5. **Full Vitest + Real PostgreSQL 17 RLS + Local WordPress Integration Suite**:
   - Command: `PGDATABASE=omnirank_test ALLOW_LOCAL_WORDPRESS_TEST=true bun run test`
   - Result: **PASS** (exit `0`) — **`30` test files passed, `0` failed, `0` skipped (`30` total); `369` tests passed, `0` failed, `0` skipped (`369` total)** in `9.87s`.
6. **Production Build**:
   - Command: `bun run build`
   - Result: **PASS** (exit `0`) — Vite client bundle (`2,821` modules transformed) + esbuild server bundle (`dist/server.js` `954.6 kB`).
7. **Browser Baseline UI Audit (`1440x900`)**:
   - Isolated local server: `PORT=3117 DEMO_MODE=true DISABLE_RECURRING_SCHEDULER=true DISABLE_HMR=true bun run dev` (terminated cleanly after capture).
   - `11` baseline screenshots captured and verified in `docs/omnirank/assets/rev7-baseline/01..11`.

#### Changed / Added Files (`OR-R7-00`)
- `docs/omnirank/rev7-execution.md` *(created)*
- `docs/omnirank/assets/rev7-baseline/01-overview-pipeline.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/02-overview-architecture-diagram.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/03-content-pipeline-kanban.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/04-content-create-wizard.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/05-blocknote-canvas-3col.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/06-content-publish.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/07-brand-brain-profile.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/08-growth-metrics.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/09-growth-existing-content-renewal.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/10-settings-integrations.png` *(created)*
- `docs/omnirank/assets/rev7-baseline/11-settings-billing.png` *(created)*

#### Task Status & Commit Baseline
- **Task Verdict**:
  - **`PASS`** — Local baseline audit, 30/30 test files (`369/369` tests), lint, production build, 11 UI screenshots, and `docs/omnirank/rev7-execution.md` contract.
  - **`VERIFY-ONLY`** — Existing tenancy/RLS, Brand Brain core/RAG, 3-column BlockNote Canvas (`ArticleEditorView`), OmniRouter ZDR/budget ledger, local WordPress publishing service, Google OAuth PKCE flow, and Paddle Billing Sandbox adapter/webhook anti-forgery.
  - **`BLOCKED`** — Original ALLIN Integration Standard Google Drive document (`1Jiqdc33hhuYeZ083IdkgeMcv_RHw1jy7` returned `HTTP 404 File not found` for `pycodeai26@gmail.com`; required before finalizing cross-app `BD Hub` / `ERP` wire payloads).
  - **`BLOCKED-LIVE`** — Live external credentials/authorizations (hosted Supabase production writes prohibited; interactive Google OAuth GSC/GA4 user session, Paddle live sandbox webhook session, Semrush v4, DataForSEO SERP, AlsoAsked, Shopify, Affiliate/Ads, multimodal paid OpenRouter routes, and ALLIN BD Hub/ERP endpoints).
- **Parent Baseline Commit (`origin/main`)**: `8f8e9f499b43c50bf1c8cfec956091e1478204ea`
- **Feature Branch**: `omnirank_rev7_audit_docs` *(exact `OR-R7-00` commit SHA recorded in `git log -1` upon commit & logged at the start of `OR-R7-01`)*
- **Next Task ID**: **`OR-R7-01`** *(Guidelines Library Schema & Stage-Zero `PolicyPack` Bootstrap — stopped cleanly per single-task gate; do not start until prompted).*
