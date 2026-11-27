# OmniRank Alpha Consolidated Recovery & Gap Summary (`OR-R01`)

## 1. Executive Summary

All audit items identified in `OR-R01` across CI lockfile synchronization, Free-First Storage & Embeddings, `OR-P07` Research Engine, `OR-P08` OmniRouter & Content Generation, `OR-P09` Quality Audits & Version Approval Gate, and `OR-P10` WordPress Publishing have been resolved and verified against a real PostgreSQL 17 database (`omnirank_test`) with all 18 migrations applied cleanly.

---

## 2. Reconciled Gaps & Closure Matrix

### A. CI & Lockfile Synchronization
- **Defect**: Commit `454d951` modified `bun.lock` without retaining `@blocknote/*` and `@mantine/*` workspace entries required by `package.json` and `ArticleEditorView.tsx`, causing `bun install --frozen-lockfile` to fail in GitHub CI.
- **Resolution**: Reconciled `bun.lock` with `package.json` while preserving all BlockNote dependencies and today's Kanban UI (`OpportunitiesView.tsx`, `CreateDraftModal.tsx`, `DraftCard.tsx`, `DraftDetailDrawer.tsx`, `src/lib/opportunities/kanban.ts`). Verified `bun install --frozen-lockfile` exits `0` with no changes.

### B. Free-First Architecture (Storage & Embeddings)
- **Defect**: `src/server/storage/r2.ts` only supported Cloudflare R2 or local memory; `src/server/brand-brain/embeddings.ts` called `@google/genai` directly and silently substituted deterministic embeddings on failure.
- **Resolution**:
  - Added `SupabaseStorageAdapter` and `validateTenantStorageKey` in `src/server/storage/r2.ts`, making Supabase Storage (`live_supabase_storage`) the primary live Alpha storage adapter when R2 credentials are not configured, with strict `tenants/{orgId}/brands/{brandId}/...` path isolation and signed download URLs.
  - Added `OpenRouterEmbeddingProvider` in `src/server/brand-brain/embeddings.ts` with explicit provider/model provenance (`embeddingProvider`, `embeddingModel`, `embeddingDimension`, `embeddingIsLive` stored on chunk metadata) and fail-closed enforcement in strict live mode so synthetic vectors are never silently substituted.

### C. `OR-P07` Closure (Research Engine)
- **Defect**: `src/server/routes/research.ts` trusted client-supplied `req.body.orgId` without verifying it against the brand's actual organization and lacked role guards on mutation routes; `review_research_finding` allowed marking findings `supported` with empty `source_references`.
- **Resolution**:
  - Enforced organization resolution against `tenancyRepo.resolveBrandOrganizationAsync(brandId)` and rejected cross-tenant `orgId` mismatches with `403`.
  - Enforced role boundaries across all Research mutation endpoints (`viewer` read-only; `writer` cannot review findings, approve/reject briefs, or alter question `originType`/`originReference`; `reviewer` can review findings and transition briefs `draft -> review` or `review -> review`, but cannot revert `review -> draft`, cannot `approve`/`reject`, and cannot modify finalized briefs).
  - Hardened `public.review_research_finding` in migration `00017` to require `jsonb_array_length(source_references) > 0` for `supported` and `partially_supported` findings.

### D. `OR-P08` Closure (OmniRouter & Content Generation)
- **Defect**: OmniRouter only implemented `gemini-adapter.ts` without an OpenRouter adapter, $5 budget enforcement, or failed-attempt logging; `generate-from-brief` did not enforce caller role before billable calls or validate/persist full `ArticleEnvelope` documents.
- **Resolution**:
  - Implemented `src/server/omnirouter/openrouter-adapter.ts` (`callOpenRouter`, `checkOpenRouterCredits`) and updated `src/server/omnirouter/router.ts` to prefer free OpenRouter models, fall back to a secondary OpenRouter model, enforce `OPENROUTER_ALPHA_BUDGET_USD=5`, and record every attempt (including failed primary and fallback attempts) in `ai_task_runs` and `ai_usage_events`.
  - Updated `src/server/generation/content-generator.ts` and `src/server/routes/article.ts` to authorize roles (`writer`, `strategist`, Org Admin) and derive `organizationId` before billable AI calls, validate full canonical `ArticleEnvelope` JSON, reject fabricated or cross-brand `sourceRefs`/`evidenceRefs`, persist generated working documents + milestone versions, and preserve unaffected blocks byte-for-byte during single-block rewrite.

### E. `OR-P09` Closure (Quality Audits & Immutable Version Approval)
- **Defect**: `src/server/quality/audits.ts` queried nonexistent `articles.target_keyword`/`meta_description` and `brand_terminology.is_preferred`/`notes`, read `content.blocks` instead of `content.document.blocks`, audited working documents instead of the exact `version_id`, and automatically passed all `blocking` brand policies.
- **Resolution**:
  - Rewrote `src/server/quality/audits.ts` to query only real schema columns (`articles.seo`, `articles.metadata`, `brand_terminology.type/term/replacement/reason/case_sensitive/status`), read `content.document.blocks`, load the exact immutable `article_versions` snapshot when `versionId` is provided, and deterministically evaluate active `blocking` policies and `evidence_claims` (`runEvidenceAudit`, `generateInternalLinkSuggestions`).
  - Added database triggers and RPC hardening in migration `00017` (`fn_enforce_audit_immutability_and_tenancy`, `fn_check_content_review_invariants`, `fn_invalidate_approval_on_working_doc_edit`, `fn_enforce_article_approval_gate`, and updated `approve_article_version` / `review_article`) so audits are append-only, direct status updates cannot bypass version approval, separation of duties is enforced, and post-approval edits automatically clear `approved_version_id` and reset status to `drafting`.

### F. `OR-P10` Closure (WordPress Publishing)
- **Defect**: `WordPressClient` returned automatic mock success for `mock.local` / `example.com`; `protected_credentials` stored plaintext passwords and granted `SELECT` to `authenticated`; `publishArticle` did not verify `approved_version_id` or reserve `publishing_jobs` before external HTTP calls.
- **Resolution**:
  - Removed automatic fake-domain mock success from `WordPressClient` and added `uploadMedia`, `findPostBySlug`, and `date_gmt` future scheduling.
  - Added AES-256-GCM encryption at rest (`encryptCredentialSecret` / `decryptCredentialSecret`) in `PublishingService`, revoked all direct access on `public.protected_credentials` from `PUBLIC, anon, authenticated` in migration `00017`, and exposed only masked metadata via `get_integration_credential_metadata`.
  - Enforced role authorization, exact `approved_version_id` and blocking quality-gate verification, pre-flight `publishing_jobs` reservation (`status = 'in_progress'`), and slug-based recovery on retry.
  - Wired WordPress connection, connection test, and draft/live/scheduled publishing controls in `ArticleEditorView.tsx`.
