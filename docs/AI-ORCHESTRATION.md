# OmniRank AI Orchestration & OpenRouter Architecture

## Provider-Neutral Routing (OmniRouter)
- Application features request capabilities/task codes, never hard-coded third-party SDK calls.
- **OpenRouter** (`OPENROUTER_API_KEY`) is the single required live Alpha AI provider.
- **Zero Data Retention (ZDR)**: `provider: { data_collection: "deny", zdr: true }` is enforced on OpenRouter requests by default and never silently stripped.
- **Persistent Concurrency-Safe Budget Ledger**: `public.ai_budget_reservations` + `reserve_ai_budget` / `reconcile_ai_budget` RPCs enforce the `$5.00` cumulative Alpha paid budget ceiling (`OPENROUTER_ALPHA_BUDGET_USD=5`) across both text generation and embeddings.

## Dynamic Model Catalog & Cost Modes
- `GET /api/workflow/ai/models` fetches live OpenRouter models (`/api/v1/models`) with 5-minute TTL caching, pricing, context length, structured-output support, and free/paid tagging (with safe curated fallback if offline).
- **Cost Modes**:
  - `free_only`: `$0.00` free OpenRouter models only; paid fallback disabled.
  - `economy_within_budget`: Free-first with bounded low-cost fallback within the `$5` Alpha cap.
  - `quality_within_budget`: Quality-oriented paid routing strictly bounded by the `$5` Alpha cap.

## Execution Modes & DSPy-Inspired Modules
- **Execution Modes**: `automatic`, `single_model`, `multi_agent`.
- `buildOrchestrationPlan()` explicitly distinguishes `openrouter_subagent` (when multi-agent + paid mode + live key) from `app_managed_pipeline` (OmniRank's deterministic 4-step pipeline: researcher → strategist → writer → reviewer).
- Typed deterministic modules in `src/server/ai-modules/orchestration.ts` validate SEO/GEO outlines, visual plans, and platform-native social outputs before persistence.
