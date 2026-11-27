/**
 * OR-P08 — OmniRouter
 *
 * Provider-neutral AI abstraction layer. Applications request task codes
 * and quality/cost constraints; OmniRouter selects the model, calls the
 * provider (OpenRouter as the required live Alpha adapter), enforces the
 * $5 cumulative paid Alpha budget, records every attempt (including
 * primary failures and fallback calls) in ai_task_runs and ai_usage_events,
 * and returns structured or text output.
 *
 * RULES:
 * - App code never imports provider adapters directly.
 * - App code never references model IDs, provider names, or API keys.
 * - Cost tracking uses service-role Supabase client (never user-scoped).
 * - All provider-specific logic stays inside adapters.
 */

import { SupabaseClient } from "@supabase/supabase-js";
import type {
  RouterRequest,
  RouterResponse,
  RouterAttemptRecord,
  QualityTier,
  AiTaskCode,
} from "../../types/omnirouter.ts";
import { callOpenRouter, checkOpenRouterCredits, isOpenRouterConfigured } from "./openrouter-adapter.ts";
import { callGemini } from "./gemini-adapter.ts";
import { getServerEnv } from "../env.ts";

// ---------------------------------------------------------------------------
// Task code normalization (supports both lowercase and uppercase canonical codes)
// ---------------------------------------------------------------------------
export function normalizeTaskCode(taskCode: AiTaskCode | string): string {
  const raw = String(taskCode || "article_draft").trim().toLowerCase();
  const aliasMap: Record<string, string> = {
    content_brief_assist: "content_brief",
    seo_review: "seo_audit",
    geo_review: "geo_audit",
    brand_review: "brand_audit",
  };
  return aliasMap[raw] || raw;
}

// ---------------------------------------------------------------------------
// OpenRouter Free-First Routing Table (primary free model -> secondary OpenRouter fallback)
// ---------------------------------------------------------------------------
export const OPENROUTER_ROUTING: Record<string, Record<QualityTier, { primary: string; fallback: string }>> = {
  brand_extraction: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "google/gemini-2.0-flash-exp:free", fallback: "google/gemini-2.0-flash-001" },
    quality: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  classification: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    quality: { primary: "google/gemini-2.0-flash-exp:free", fallback: "google/gemini-2.0-flash-001" },
  },
  keyword_clustering: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "google/gemini-2.0-flash-exp:free", fallback: "google/gemini-2.0-flash-001" },
    quality: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  research_synthesis: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
    quality: { primary: "qwen/qwen-2.5-72b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  content_brief: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
    quality: { primary: "qwen/qwen-2.5-72b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  article_draft: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    quality: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  block_rewrite: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    quality: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  fact_check: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
    quality: { primary: "qwen/qwen-2.5-72b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  seo_audit: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    quality: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  geo_audit: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    quality: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  brand_audit: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    quality: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
  evidence_check: {
    economy: { primary: "google/gemini-2.0-flash-exp:free", fallback: "meta-llama/llama-3.3-70b-instruct:free" },
    balanced: { primary: "meta-llama/llama-3.3-70b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
    quality: { primary: "qwen/qwen-2.5-72b-instruct:free", fallback: "google/gemini-2.0-flash-001" },
  },
};

// Legacy static routing table kept for Gemini adapter fallback compatibility
const STATIC_ROUTING: Record<string, Record<QualityTier, string>> = {
  brand_extraction:   { economy: "gemini-2.0-flash-lite", balanced: "gemini-2.0-flash", quality: "gemini-2.5-flash" },
  classification:     { economy: "gemini-2.0-flash-lite", balanced: "gemini-2.0-flash-lite", quality: "gemini-2.0-flash" },
  keyword_clustering: { economy: "gemini-2.0-flash-lite", balanced: "gemini-2.0-flash", quality: "gemini-2.0-flash" },
  research_synthesis: { economy: "gemini-2.0-flash",      balanced: "gemini-2.5-flash", quality: "gemini-2.5-pro" },
  content_brief:      { economy: "gemini-2.0-flash",      balanced: "gemini-2.5-flash", quality: "gemini-2.5-pro" },
  article_draft:      { economy: "gemini-2.0-flash",      balanced: "gemini-2.5-flash", quality: "gemini-2.5-pro" },
  block_rewrite:      { economy: "gemini-2.0-flash-lite", balanced: "gemini-2.0-flash", quality: "gemini-2.5-flash" },
  fact_check:         { economy: "gemini-2.0-flash",      balanced: "gemini-2.5-flash", quality: "gemini-2.5-pro" },
  seo_audit:          { economy: "gemini-2.0-flash-lite", balanced: "gemini-2.0-flash", quality: "gemini-2.5-flash" },
  geo_audit:          { economy: "gemini-2.0-flash-lite", balanced: "gemini-2.0-flash", quality: "gemini-2.5-flash" },
  brand_audit:        { economy: "gemini-2.0-flash-lite", balanced: "gemini-2.0-flash", quality: "gemini-2.5-flash" },
  evidence_check:     { economy: "gemini-2.0-flash",      balanced: "gemini-2.5-flash", quality: "gemini-2.5-pro" },
};

// ---------------------------------------------------------------------------
// OmniRouter class
// ---------------------------------------------------------------------------
export class OmniRouter {
  private cumulativePaidSpendUsd = 0;
  private inMemoryUsageEvents: Array<Record<string, unknown>> = [];
  private inMemoryTaskRuns: Array<Record<string, unknown>> = [];

  constructor(
    /** Service-role client for cost event inserts. Never used for user data. */
    private serviceClient: SupabaseClient
  ) {}

  public getInMemoryUsageEvents(): Array<Record<string, unknown>> {
    return [...this.inMemoryUsageEvents];
  }

  public getInMemoryTaskRuns(): Array<Record<string, unknown>> {
    return [...this.inMemoryTaskRuns];
  }

  public getCumulativePaidSpendUsd(): number {
    return this.cumulativePaidSpendUsd;
  }

  public addSimulatedSpendForTest(amountUsd: number): void {
    this.cumulativePaidSpendUsd += Math.max(0, amountUsd);
  }

  public resetSpendForTest(): void {
    this.cumulativePaidSpendUsd = 0;
    this.inMemoryUsageEvents = [];
    this.inMemoryTaskRuns = [];
  }

  /**
   * Queries cumulative paid spend from DB + in-memory tracker and verifies against
   * OPENROUTER_ALPHA_BUDGET_USD (default $5.00).
   */
  public async getRemainingAlphaBudgetUsd(): Promise<{
    budgetUsd: number;
    spentUsd: number;
    remainingUsd: number;
    exceeded: boolean;
  }> {
    const env = getServerEnv();
    const budgetUsd = Number(env.OPENROUTER_ALPHA_BUDGET_USD ?? 5);
    let dbSpent = 0;

    try {
      const fromFn = (this.serviceClient as any)?.from;
      if (typeof fromFn === "function") {
        const query = this.serviceClient.from("ai_usage_events").select("cost_usd");
        if (query && typeof (query as any).then === "function") {
          const { data } = await (query as any);
          if (Array.isArray(data)) {
            dbSpent = data.reduce((sum: number, row: any) => sum + Number(row?.cost_usd ?? 0), 0);
          }
        }
      }
    } catch {
      // Fallback to in-memory spend tracking if DB query is unavailable in unit tests
    }

    const spentUsd = Math.max(this.cumulativePaidSpendUsd, dbSpent);
    const remainingUsd = Math.max(0, budgetUsd - spentUsd);
    return {
      budgetUsd,
      spentUsd,
      remainingUsd,
      exceeded: spentUsd >= budgetUsd,
    };
  }

  public async checkBudgetAndCredits(): Promise<{
    budgetUsd: number;
    spentUsd: number;
    remainingUsd: number;
    exceeded: boolean;
    openRouterCredits?: Awaited<ReturnType<typeof checkOpenRouterCredits>>;
  }> {
    const budget = await this.getRemainingAlphaBudgetUsd();
    if (!isOpenRouterConfigured()) {
      return budget;
    }
    try {
      const credits = await checkOpenRouterCredits();
      const totalSpent = Math.max(budget.spentUsd, credits.usageUsd);
      const remaining = Math.max(0, budget.budgetUsd - totalSpent);
      return {
        budgetUsd: budget.budgetUsd,
        spentUsd: totalSpent,
        remainingUsd: remaining,
        exceeded:
          totalSpent >= budget.budgetUsd ||
          (credits.remainingUsd !== null && credits.remainingUsd <= 0 && !credits.isFreeTier),
        openRouterCredits: credits,
      };
    } catch {
      return budget;
    }
  }

  async route(request: RouterRequest): Promise<RouterResponse> {
    const quality: QualityTier = request.quality ?? "balanced";
    const normalizedTask = normalizeTaskCode(request.taskCode);
    const timeoutMs = request.timeoutMs ?? 30000;
    const taskRunId = crypto.randomUUID();
    const attempts: RouterAttemptRecord[] = [];

    // 1. Check cumulative paid Alpha budget ($5 max) before executing billable calls
    const budgetStatus = await this.getRemainingAlphaBudgetUsd();
    if (budgetStatus.exceeded) {
      const budgetErr: RouterResponse = {
        success: false,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0,
        latencyMs: 0,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "budget-gate",
        taskCode: request.taskCode,
        taskRunId,
        attempts: [],
        error: `BUDGET_EXCEEDED: Cumulative paid Alpha AI spend ($${budgetStatus.spentUsd.toFixed(4)}) has reached OPENROUTER_ALPHA_BUDGET_USD ($${budgetStatus.budgetUsd.toFixed(2)}).`,
      };
      await this.recordTaskRun(request, taskRunId, "openrouter", "budget-gate", false, "failed", budgetErr).catch(() => {});
      return budgetErr;
    }

    const useOpenRouter = isOpenRouterConfigured();

    if (useOpenRouter) {
      const routeConfig = OPENROUTER_ROUTING[normalizedTask]?.[quality] ?? {
        primary: "google/gemini-2.0-flash-exp:free",
        fallback: "meta-llama/llama-3.3-70b-instruct:free",
      };

      // Primary OpenRouter call (prefers compatible free model)
      const primaryModel = routeConfig.primary;
      const primaryRes = await callOpenRouter(primaryModel, request, timeoutMs);
      const primaryCost =
        typeof primaryRes.costUsd === "number"
          ? primaryRes.costUsd
          : this.estimateCost(primaryModel, primaryRes.inputTokens, primaryRes.outputTokens);

      const primaryAttempt: RouterAttemptRecord = {
        attemptNumber: 1,
        provider: "openrouter",
        modelId: primaryModel,
        isFallback: false,
        success: primaryRes.success,
        inputTokens: primaryRes.inputTokens,
        outputTokens: primaryRes.outputTokens,
        cacheTokens: primaryRes.cacheTokens ?? 0,
        latencyMs: primaryRes.latencyMs,
        costUsd: primaryCost,
        error: primaryRes.error,
      };
      attempts.push(primaryAttempt);
      this.cumulativePaidSpendUsd += primaryCost;
      await this.recordAttemptUsage(request, taskRunId, primaryAttempt).catch(() => {});

      if (primaryRes.success) {
        const finalRes: RouterResponse = {
          ...primaryRes,
          costUsd: primaryCost,
          provider: "openrouter",
          taskRunId,
          attempts,
        };
        await this.recordTaskRun(request, taskRunId, "openrouter", primaryModel, false, "completed", finalRes).catch(() => {});
        return finalRes;
      }

      // Fallback OpenRouter call on another OpenRouter model
      const fallbackModel =
        routeConfig.fallback !== primaryModel
          ? routeConfig.fallback
          : "meta-llama/llama-3.3-70b-instruct:free";

      // Check budget before fallback if fallback is a paid model
      const postPrimaryBudget = await this.getRemainingAlphaBudgetUsd();
      const isFallbackFree = fallbackModel.endsWith(":free");
      if (!isFallbackFree && postPrimaryBudget.exceeded) {
        const failRes: RouterResponse = {
          ...primaryRes,
          taskRunId,
          attempts,
          error: `${primaryRes.error || "Primary model failed"}; paid fallback blocked by OPENROUTER_ALPHA_BUDGET_USD`,
        };
        await this.recordTaskRun(request, taskRunId, "openrouter", primaryModel, false, "failed", failRes).catch(() => {});
        return failRes;
      }

      const fallbackRes = await callOpenRouter(fallbackModel, request, timeoutMs);
      const fallbackCost =
        typeof fallbackRes.costUsd === "number"
          ? fallbackRes.costUsd
          : this.estimateCost(fallbackModel, fallbackRes.inputTokens, fallbackRes.outputTokens);

      const fallbackAttempt: RouterAttemptRecord = {
        attemptNumber: 2,
        provider: "openrouter",
        modelId: fallbackModel,
        isFallback: true,
        success: fallbackRes.success,
        inputTokens: fallbackRes.inputTokens,
        outputTokens: fallbackRes.outputTokens,
        cacheTokens: fallbackRes.cacheTokens ?? 0,
        latencyMs: fallbackRes.latencyMs,
        costUsd: fallbackCost,
        error: fallbackRes.error,
      };
      attempts.push(fallbackAttempt);
      this.cumulativePaidSpendUsd += fallbackCost;
      await this.recordAttemptUsage(request, taskRunId, fallbackAttempt).catch(() => {});

      const finalFallbackRes: RouterResponse = {
        ...fallbackRes,
        costUsd: primaryCost + fallbackCost,
        provider: "openrouter",
        modelUsed: fallbackRes.success ? `${fallbackModel} (fallback)` : fallbackModel,
        taskRunId,
        attempts,
      };
      await this.recordTaskRun(
        request,
        taskRunId,
        "openrouter",
        fallbackModel,
        true,
        fallbackRes.success ? "fallback_completed" : "failed",
        finalFallbackRes
      ).catch(() => {});
      return finalFallbackRes;
    }

    // Legacy / Mock Gemini Adapter Path (when OPENROUTER_API_KEY is not set in local/test)
    const modelId = STATIC_ROUTING[normalizedTask]?.[quality] ?? "gemini-2.0-flash";
    let response = await callGemini(modelId, request, timeoutMs);
    const primaryCost = this.estimateCost(modelId, response.inputTokens, response.outputTokens);

    const primaryAttempt: RouterAttemptRecord = {
      attemptNumber: 1,
      provider: "gemini",
      modelId,
      isFallback: false,
      success: response.success,
      inputTokens: response.inputTokens,
      outputTokens: response.outputTokens,
      cacheTokens: 0,
      latencyMs: response.latencyMs,
      costUsd: primaryCost,
      error: response.error,
    };
    attempts.push(primaryAttempt);
    this.cumulativePaidSpendUsd += primaryCost;
    await this.recordAttemptUsage(request, taskRunId, primaryAttempt).catch(() => {});

    // Try fallback if primary failed (use economy model as fallback)
    if (!response.success && quality !== "economy") {
      const fallbackId = STATIC_ROUTING[normalizedTask]?.economy ?? "gemini-2.0-flash-lite";
      if (fallbackId !== modelId) {
        const fbRes = await callGemini(fallbackId, request, timeoutMs);
        const fbCost = this.estimateCost(fallbackId, fbRes.inputTokens, fbRes.outputTokens);
        const fbAttempt: RouterAttemptRecord = {
          attemptNumber: 2,
          provider: "gemini",
          modelId: fallbackId,
          isFallback: true,
          success: fbRes.success,
          inputTokens: fbRes.inputTokens,
          outputTokens: fbRes.outputTokens,
          cacheTokens: 0,
          latencyMs: fbRes.latencyMs,
          costUsd: fbCost,
          error: fbRes.error,
        };
        attempts.push(fbAttempt);
        this.cumulativePaidSpendUsd += fbCost;
        await this.recordAttemptUsage(request, taskRunId, fbAttempt).catch(() => {});

        response = fbRes;
        if (response.success) {
          response.modelUsed = `${fallbackId} (fallback)`;
        }
      }
    }

    response.taskRunId = taskRunId;
    response.attempts = attempts;
    await this.recordTaskRun(
      request,
      taskRunId,
      "gemini",
      response.modelUsed,
      attempts.length > 1,
      response.success ? (attempts.length > 1 ? "fallback_completed" : "completed") : "failed",
      response
    ).catch(() => {});

    return response;
  }

  private async recordAttemptUsage(
    request: RouterRequest,
    taskRunId: string,
    attempt: RouterAttemptRecord
  ): Promise<void> {
    const usageRecord = {
      organization_id: request.context?.organizationId ?? null,
      brand_id: request.context?.brandId ?? null,
      user_id: request.context?.userId ?? null,
      task_code: request.taskCode,
      task_run_id: taskRunId,
      provider: attempt.provider,
      model_name: attempt.modelId,
      attempt_number: attempt.attemptNumber,
      is_fallback: attempt.isFallback,
      article_id: request.context?.articleId ?? null,
      research_project_id: request.context?.researchProjectId ?? null,
      brief_id: request.context?.briefId ?? null,
      input_tokens: attempt.inputTokens,
      output_tokens: attempt.outputTokens,
      cache_tokens: attempt.cacheTokens,
      latency_ms: attempt.latencyMs,
      cost_usd: attempt.costUsd,
      success: attempt.success,
      error_message: attempt.error ?? null,
      created_at: new Date().toISOString(),
    };
    this.inMemoryUsageEvents.push(usageRecord);

    if (!request.context?.organizationId) return;

    const { data: model } = await this.serviceClient
      .from("ai_models")
      .select("id")
      .eq("model_id", attempt.modelId)
      .single();

    await this.serviceClient.from("ai_usage_events").insert({
      organization_id: request.context.organizationId,
      brand_id: request.context.brandId ?? null,
      user_id: request.context.userId ?? null,
      task_code: request.taskCode,
      model_id: model?.id ?? null,
      provider: attempt.provider,
      model_name: attempt.modelId,
      attempt_number: attempt.attemptNumber,
      is_fallback: attempt.isFallback,
      article_id: request.context.articleId ?? null,
      research_project_id: request.context.researchProjectId ?? null,
      brief_id: request.context.briefId ?? null,
      input_tokens: attempt.inputTokens,
      output_tokens: attempt.outputTokens,
      cache_tokens: attempt.cacheTokens,
      latency_ms: attempt.latencyMs,
      cost_usd: attempt.costUsd,
      success: attempt.success,
      error_message: attempt.error ?? null,
    });
  }

  private async recordTaskRun(
    request: RouterRequest,
    taskRunId: string,
    provider: string,
    modelName: string,
    isFallback: boolean,
    status: "completed" | "failed" | "fallback_completed",
    response: RouterResponse
  ): Promise<void> {
    const runRecord = {
      id: taskRunId,
      organization_id: request.context?.organizationId ?? null,
      brand_id: request.context?.brandId ?? null,
      user_id: request.context?.userId ?? null,
      task_code: String(request.taskCode),
      quality_tier: request.quality ?? "balanced",
      provider,
      model_name: modelName,
      is_fallback: isFallback,
      attempt_count: response.attempts?.length ?? 1,
      status,
      article_id: request.context?.articleId ?? null,
      research_project_id: request.context?.researchProjectId ?? null,
      brief_id: request.context?.briefId ?? null,
      input_tokens: response.inputTokens,
      output_tokens: response.outputTokens,
      cache_tokens: response.cacheTokens ?? 0,
      latency_ms: response.latencyMs,
      estimated_cost_usd: response.costUsd ?? 0,
      error_message: response.error ?? null,
      completed_at: new Date().toISOString(),
    };
    this.inMemoryTaskRuns.push(runRecord);

    if (!request.context?.organizationId) return;
    try {
      await this.serviceClient.from("ai_task_runs").insert(runRecord);
    } catch {
      // Best-effort DB persistence
    }
  }

  public estimateCost(modelId: string, inputTokens: number, outputTokens: number): number {
    if (modelId.endsWith(":free")) return 0;
    const pricing: Record<string, { in: number; out: number }> = {
      "google/gemini-2.0-flash-exp:free":       { in: 0, out: 0 },
      "meta-llama/llama-3.3-70b-instruct:free": { in: 0, out: 0 },
      "qwen/qwen-2.5-72b-instruct:free":        { in: 0, out: 0 },
      "google/gemini-2.0-flash-001":            { in: 0.0001, out: 0.0004 },
      "openai/gpt-4o-mini":                     { in: 0.00015, out: 0.0006 },
      "gemini-2.0-flash-lite":                  { in: 0, out: 0 },
      "gemini-2.0-flash":                       { in: 0.000075, out: 0.0003 },
      "gemini-2.5-flash":                       { in: 0.000075, out: 0.0003 },
      "gemini-2.5-pro":                         { in: 0.00125, out: 0.01 },
    };
    const p = pricing[modelId] ?? { in: 0.0001, out: 0.0004 };
    return (inputTokens / 1000) * p.in + (outputTokens / 1000) * p.out;
  }
}

// ---------------------------------------------------------------------------
// Singleton factory (cached per process)
// ---------------------------------------------------------------------------
let _router: OmniRouter | null = null;

export function getOmniRouter(serviceClient: SupabaseClient): OmniRouter {
  if (!_router) {
    _router = new OmniRouter(serviceClient);
  }
  return _router;
}
