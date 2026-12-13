/**
 * OR-P08 / OR-R01 — OmniRouter
 *
 * Provider-neutral AI abstraction layer. Applications request task codes
 * and quality/cost/privacy constraints; OmniRouter selects compatible free
 * OpenRouter routes by default, restricts paid fallback to explicitly authorized
 * bounded calls, enforces concurrency-safe persistent budget reservations via
 * AiBudgetLedger, enforces ZDR privacy without silent bypass, rejects invalid
 * structured outputs with controlled fallback, and NEVER silently switches to
 * direct Gemini in live Alpha mode.
 */

import { SupabaseClient } from "@supabase/supabase-js";
import type {
  RouterRequest,
  RouterResponse,
  RouterAttemptRecord,
  QualityTier,
  AiTaskCode,
} from "../../types/omnirouter.ts";
import {
  callOpenRouter,
  checkOpenRouterCredits,
  isOpenRouterConfigured,
  resolveOpenRouterPrivacyPolicy,
} from "./openrouter-adapter.ts";
import { callGemini } from "./gemini-adapter.ts";
import { AiBudgetError, AiBudgetLedger, BudgetReservationHandle } from "./budget-ledger.ts";
import { getServerEnv } from "../env.ts";
import { isLiveSupabaseConfigured } from "../supabase/client.ts";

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

export type TaskComplexity = "simple" | "complex";

const COMPLEX_TASKS = new Set<string>([
  "research_synthesis",
  "content_brief",
  "article_draft",
  "fact_check",
  "evidence_check",
]);

export function getTaskComplexity(taskCode: AiTaskCode | string): TaskComplexity {
  return COMPLEX_TASKS.has(normalizeTaskCode(taskCode)) ? "complex" : "simple";
}

export interface OpenRouterRouteEntry {
  primary: string;
  freeFallback: string;
  paidFallback: string;
}

const DEFAULT_FREE_ROUTE: OpenRouterRouteEntry = {
  primary: "openrouter/free",
  freeFallback: "google/gemma-4-26b-a4b-it:free",
  paidFallback: "openai/gpt-4.1-nano",
};

const SIMPLE_QUALITY_ROUTE: OpenRouterRouteEntry = {
  primary: "openrouter/free",
  freeFallback: "google/gemma-4-26b-a4b-it:free",
  paidFallback: "openai/gpt-4o-mini",
};

const COMPLEX_ECONOMY_ROUTE: OpenRouterRouteEntry = {
  primary: "openrouter/free",
  freeFallback: "google/gemma-4-31b-it:free",
  paidFallback: "openai/gpt-4o-mini",
};

const COMPLEX_BALANCED_ROUTE: OpenRouterRouteEntry = {
  primary: "openrouter/free",
  freeFallback: "google/gemma-4-31b-it:free",
  paidFallback: "openai/gpt-4o-mini",
};

const COMPLEX_QUALITY_ROUTE: OpenRouterRouteEntry = {
  primary: "openrouter/free",
  freeFallback: "google/gemma-4-31b-it:free",
  paidFallback: "anthropic/claude-haiku-4.5",
};

// ---------------------------------------------------------------------------
// OpenRouter Complexity-Aware Free-First Routing Table
// Primary & default fallback are ALWAYS free routes.
// `paidFallback` is strictly opt-in (requires explicit allowPaidFallback) and
// scales by task complexity & quality tier:
//   - Simple tasks (classification, clustering, audits, block_rewrite):
//       freeFallback -> google/gemma-4-26b-a4b-it:free
//       economy/balanced -> openai/gpt-4o-mini, quality -> google/gemini-2.5-flash
//   - Complex tasks (research_synthesis, content_brief, article_draft, fact_check, evidence_check):
//       freeFallback -> google/gemma-4-31b-it:free
//       economy -> openai/gpt-4o-mini, balanced -> google/gemini-2.5-flash, quality -> anthropic/claude-3.5-haiku
// ---------------------------------------------------------------------------
export const OPENROUTER_ROUTING: Record<string, Record<QualityTier, OpenRouterRouteEntry>> = {
  brand_extraction:   { economy: DEFAULT_FREE_ROUTE,    balanced: DEFAULT_FREE_ROUTE,     quality: SIMPLE_QUALITY_ROUTE },
  classification:     { economy: DEFAULT_FREE_ROUTE,    balanced: DEFAULT_FREE_ROUTE,     quality: SIMPLE_QUALITY_ROUTE },
  keyword_clustering: { economy: DEFAULT_FREE_ROUTE,    balanced: DEFAULT_FREE_ROUTE,     quality: SIMPLE_QUALITY_ROUTE },
  research_synthesis: { economy: COMPLEX_ECONOMY_ROUTE, balanced: COMPLEX_BALANCED_ROUTE, quality: COMPLEX_QUALITY_ROUTE },
  content_brief:      { economy: COMPLEX_ECONOMY_ROUTE, balanced: COMPLEX_BALANCED_ROUTE, quality: COMPLEX_QUALITY_ROUTE },
  article_draft:      { economy: COMPLEX_ECONOMY_ROUTE, balanced: COMPLEX_BALANCED_ROUTE, quality: COMPLEX_QUALITY_ROUTE },
  block_rewrite:      { economy: DEFAULT_FREE_ROUTE,    balanced: DEFAULT_FREE_ROUTE,     quality: SIMPLE_QUALITY_ROUTE },
  fact_check:         { economy: COMPLEX_ECONOMY_ROUTE, balanced: COMPLEX_BALANCED_ROUTE, quality: COMPLEX_QUALITY_ROUTE },
  seo_audit:          { economy: DEFAULT_FREE_ROUTE,    balanced: DEFAULT_FREE_ROUTE,     quality: SIMPLE_QUALITY_ROUTE },
  geo_audit:          { economy: DEFAULT_FREE_ROUTE,    balanced: DEFAULT_FREE_ROUTE,     quality: SIMPLE_QUALITY_ROUTE },
  brand_audit:        { economy: DEFAULT_FREE_ROUTE,    balanced: DEFAULT_FREE_ROUTE,     quality: SIMPLE_QUALITY_ROUTE },
  evidence_check:     { economy: COMPLEX_ECONOMY_ROUTE, balanced: COMPLEX_BALANCED_ROUTE, quality: COMPLEX_QUALITY_ROUTE },
};

export function resolveOpenRouterCandidateChain(params: {
  taskCode: AiTaskCode | string;
  quality: QualityTier;
  costMode: "free_only" | "economy_within_budget" | "quality_within_budget";
  allowPaidFallback: boolean;
  preferredModelId?: string;
}): Array<{ modelId: string; isFallback: boolean; isPaid: boolean }> {
  const normalizedTask = normalizeTaskCode(params.taskCode);
  const routeConfig = OPENROUTER_ROUTING[normalizedTask]?.[params.quality] ?? DEFAULT_FREE_ROUTE;
  const complexity = getTaskComplexity(normalizedTask);
  const preferred = params.preferredModelId?.trim();

  const candidateModels: Array<{ modelId: string; isFallback: boolean; isPaid: boolean }> = [];
  const pushUnique = (modelId: string | undefined, isFallback: boolean) => {
    if (!modelId) return;
    if (candidateModels.some((c) => c.modelId === modelId)) return;
    candidateModels.push({
      modelId,
      isFallback,
      isPaid: !isFreeOpenRouterModel(modelId),
    });
  };

  if (preferred) {
    pushUnique(preferred, false);
  }

  // Complexity-aware specialist promotion:
  // When the user explicitly opts into `quality_within_budget` with paid fallback authorized,
  // complex tasks at `quality` tier route directly to the higher-capability specialist model first
  // (e.g. anthropic/claude-3.5-haiku), while simple tasks and economy stages stay fast/free-first.
  const promoteComplexPaidModel =
    !preferred &&
    params.costMode === "quality_within_budget" &&
    params.allowPaidFallback &&
    complexity === "complex" &&
    params.quality === "quality";

  if (promoteComplexPaidModel && routeConfig.paidFallback) {
    pushUnique(routeConfig.paidFallback, false);
    pushUnique(routeConfig.primary, true);
    pushUnique(routeConfig.freeFallback, true);
  } else {
    pushUnique(routeConfig.primary, candidateModels.length > 0);
    pushUnique(routeConfig.freeFallback, true);
    if (params.allowPaidFallback && routeConfig.paidFallback) {
      pushUnique(routeConfig.paidFallback, true);
    }
  }

  return candidateModels;
}

// Legacy static routing table ONLY for isolated non-live unit tests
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

export function isFreeOpenRouterModel(modelId: string): boolean {
  return modelId === "openrouter/free" || modelId.endsWith(":free");
}

// ---------------------------------------------------------------------------
// OmniRouter class
// ---------------------------------------------------------------------------
export class OmniRouter {
  private budgetLedger: AiBudgetLedger;
  private inMemoryUsageEvents: Array<Record<string, unknown>> = [];
  private inMemoryTaskRuns: Array<Record<string, unknown>> = [];

  constructor(
    /** Service-role client for cost event inserts and budget RPCs. Never used for user data. */
    private serviceClient: SupabaseClient,
    budgetLedger?: AiBudgetLedger
  ) {
    this.budgetLedger = budgetLedger ?? new AiBudgetLedger(serviceClient);
  }

  public getInMemoryUsageEvents(): Array<Record<string, unknown>> {
    return [...this.inMemoryUsageEvents];
  }

  public getInMemoryTaskRuns(): Array<Record<string, unknown>> {
    return [...this.inMemoryTaskRuns];
  }

  public getCumulativePaidSpendUsd(): number {
    return this.budgetLedger.getInMemorySpentUsd();
  }

  public addSimulatedSpendForTest(amountUsd: number): void {
    this.budgetLedger.addSimulatedSpendForTest(amountUsd);
  }

  public resetSpendForTest(): void {
    this.budgetLedger.resetForTest();
    this.inMemoryUsageEvents = [];
    this.inMemoryTaskRuns = [];
  }

  /**
   * Queries cumulative paid spend + active reservations from persistent ledger.
   * Fails closed if budget/ledger data is unavailable.
   */
  public async getRemainingAlphaBudgetUsd(): Promise<{
    budgetUsd: number;
    spentUsd: number;
    reservedUsd: number;
    remainingUsd: number;
    exceeded: boolean;
  }> {
    const status = await this.budgetLedger.getBudgetStatus();
    return {
      budgetUsd: status.budgetUsd,
      spentUsd: status.spentUsd,
      reservedUsd: status.reservedUsd,
      remainingUsd: status.remainingUsd,
      exceeded: status.exceeded,
    };
  }

  public async checkBudgetAndCredits(): Promise<{
    budgetUsd: number;
    spentUsd: number;
    reservedUsd: number;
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
      const totalSpent = Math.max(budget.spentUsd + budget.reservedUsd, credits.usageUsd);
      const remaining = Math.max(0, budget.budgetUsd - totalSpent);
      return {
        budgetUsd: budget.budgetUsd,
        spentUsd: totalSpent,
        reservedUsd: budget.reservedUsd,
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

  public isLiveAlphaMode(): boolean {
    const env = getServerEnv();
    return env.NODE_ENV === "production" || (isLiveSupabaseConfigured() && !env.DEMO_MODE);
  }

  private estimatePreFlightCost(modelId: string, request: RouterRequest): number {
    const approxInputTokens = Math.max(
      250,
      Math.ceil(((request.systemPrompt?.length ?? 0) + (request.userPrompt?.length ?? 0)) / 3.5)
    );
    const approxMaxOutputTokens = 4096;
    const parentCost = isFreeOpenRouterModel(modelId)
      ? 0
      : Math.max(0.0005, this.estimateCost(modelId, approxInputTokens, approxMaxOutputTokens));

    let workerAndToolCost = 0;
    if (request.subagentModelId) {
      const subId = request.subagentModelId.trim();
      const toolLoops = Math.max(1, Number(request.expectedToolCallsCount ?? 2));
      if (!isFreeOpenRouterModel(subId)) {
        workerAndToolCost += Math.max(0.0005, this.estimateCost(subId, approxInputTokens, 2048)) * toolLoops;
      }
      // Account for parent coordinator re-ingestion of worker tool output
      if (!isFreeOpenRouterModel(modelId)) {
        workerAndToolCost += Math.max(0.0003, this.estimateCost(modelId, 2048 * toolLoops, 1024));
      }
    }
    return Number((parentCost + workerAndToolCost).toFixed(6));
  }

  async route(request: RouterRequest): Promise<RouterResponse> {
    const env = getServerEnv();
    const quality: QualityTier = request.quality ?? "balanced";
    const normalizedTask = normalizeTaskCode(request.taskCode);
    const timeoutMs = request.timeoutMs ?? 30000;
    const taskRunId = crypto.randomUUID();
    const privacy = resolveOpenRouterPrivacyPolicy(request);
    const attempts: RouterAttemptRecord[] = [];

    // 0. Never silently switch to direct Gemini in live Alpha mode when OpenRouter is unconfigured
    const useOpenRouter = isOpenRouterConfigured();
    if (!useOpenRouter && this.isLiveAlphaMode()) {
      const noProviderRes: RouterResponse = {
        success: false,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0,
        latencyMs: 0,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "unconfigured",
        taskCode: request.taskCode,
        taskRunId,
        zdrEnforced: privacy.requireZdr,
        attempts: [],
        error: "OPENROUTER_API_KEY is required in live Alpha mode; refusing to silently switch to direct Gemini",
      };
      await this.recordTaskRun(request, taskRunId, "openrouter", "unconfigured", false, "failed", noProviderRes).catch(() => {});
      return noProviderRes;
    }

    // 1. Fail closed if budget ledger itself is unavailable OR already exhausted
    let budgetStatus: Awaited<ReturnType<OmniRouter["getRemainingAlphaBudgetUsd"]>>;
    try {
      budgetStatus = await this.getRemainingAlphaBudgetUsd();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const ledgerFailRes: RouterResponse = {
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
        zdrEnforced: privacy.requireZdr,
        attempts: [],
        error: msg.includes("BUDGET_LEDGER_UNAVAILABLE")
          ? msg
          : `BUDGET_LEDGER_UNAVAILABLE: ${msg}`,
      };
      await this.recordTaskRun(request, taskRunId, "openrouter", "budget-gate", false, "budget_blocked", ledgerFailRes).catch(() => {});
      return ledgerFailRes;
    }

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
        zdrEnforced: privacy.requireZdr,
        attempts: [],
        error: `BUDGET_EXCEEDED: Committed Alpha AI spend ($${(budgetStatus.spentUsd + budgetStatus.reservedUsd).toFixed(4)}) has reached OPENROUTER_ALPHA_BUDGET_USD ($${budgetStatus.budgetUsd.toFixed(2)}).`,
      };
      await this.recordTaskRun(request, taskRunId, "openrouter", "budget-gate", false, "budget_blocked", budgetErr).catch(() => {});
      return budgetErr;
    }

    if (useOpenRouter) {
      const routeConfig = OPENROUTER_ROUTING[normalizedTask]?.[quality] ?? DEFAULT_FREE_ROUTE;
      const effectiveCostMode = request.costMode ?? (request.allowPaidFallback ? "economy_within_budget" : "free_only");
      const allowPaidFallback =
        effectiveCostMode === "free_only"
          ? false
          : request.allowPaidFallback !== undefined
          ? Boolean(request.allowPaidFallback)
          : Boolean(env.OPENROUTER_ALLOW_PAID_FALLBACK);

      const preferred = request.preferredModelId?.trim();
      if (preferred && !isFreeOpenRouterModel(preferred) && !allowPaidFallback) {
        const rejectedRes: RouterResponse = {
          success: false,
          inputTokens: 0,
          outputTokens: 0,
          cacheTokens: 0,
          latencyMs: 0,
          costUsd: 0,
          provider: "openrouter",
          modelUsed: preferred,
          taskCode: request.taskCode,
          taskRunId,
          zdrEnforced: privacy.requireZdr,
          attempts: [],
          error: `FREE_ONLY_PAID_MODEL_REJECTED: Paid model '${preferred}' is not permitted in free_only cost mode.`,
        };
        await this.recordTaskRun(request, taskRunId, "openrouter", preferred, false, "budget_blocked", rejectedRes).catch(() => {});
        return rejectedRes;
      }

      // Build complexity-aware ordered candidate chain via resolveOpenRouterCandidateChain
      const candidateModels = resolveOpenRouterCandidateChain({
        taskCode: normalizedTask,
        quality,
        costMode: effectiveCostMode,
        allowPaidFallback,
        preferredModelId: preferred,
      });

      let lastResponse: RouterResponse | null = null;
      let totalCostUsd = 0;

      for (let i = 0; i < candidateModels.length; i++) {
        const candidate = candidateModels[i];
        const attemptNumber = i + 1;

        if (candidate.isPaid && !allowPaidFallback) {
          continue;
        }

        // Pre-flight persistent concurrency-safe budget reservation BEFORE any potentially paid call
        // (covers paid parent model OR paid subagent worker/tool execution)
        const hasPaidSubagent = Boolean(
          request.subagentModelId && !isFreeOpenRouterModel(request.subagentModelId.trim())
        );
        let reservation: BudgetReservationHandle | null = null;
        if (candidate.isPaid || hasPaidSubagent) {
          const estimatedPreFlight = this.estimatePreFlightCost(candidate.modelId, request);
          try {
            reservation = await this.budgetLedger.reserve({
              organizationId: request.context?.organizationId ?? null,
              brandId: request.context?.brandId ?? null,
              userId: request.context?.userId ?? null,
              taskCode: String(request.taskCode),
              requestType: "generation",
              modelId: candidate.modelId,
              estimatedCostUsd: estimatedPreFlight,
              maxRequestCostUsd: request.maxCostUsd,
              zdrEnforced: privacy.requireZdr,
            });
          } catch (resErr: unknown) {
            const errMsg = resErr instanceof Error ? resErr.message : String(resErr);
            const blockedAttempt: RouterAttemptRecord = {
              attemptNumber,
              provider: "openrouter",
              modelId: candidate.modelId,
              isFallback: candidate.isFallback,
              isPaidRoute: true,
              zdrEnforced: privacy.requireZdr,
              success: false,
              inputTokens: 0,
              outputTokens: 0,
              cacheTokens: 0,
              latencyMs: 0,
              costUsd: 0,
              error: errMsg,
            };
            attempts.push(blockedAttempt);
            await this.recordAttemptUsage(request, taskRunId, blockedAttempt).catch(() => {});

            const blockedRes: RouterResponse = {
              success: false,
              inputTokens: 0,
              outputTokens: 0,
              cacheTokens: 0,
              latencyMs: 0,
              costUsd: totalCostUsd,
              provider: "openrouter",
              modelUsed: candidate.modelId,
              taskCode: request.taskCode,
              taskRunId,
              zdrEnforced: privacy.requireZdr,
              attempts,
              error: errMsg,
            };
            const runStatus =
              resErr instanceof AiBudgetError && resErr.code === "BUDGET_EXCEEDED"
                ? "budget_blocked"
                : "failed";
            await this.recordTaskRun(request, taskRunId, "openrouter", candidate.modelId, candidate.isFallback, runStatus, blockedRes).catch(() => {});
            return blockedRes;
          }
        }

        const attemptRes = await callOpenRouter(candidate.modelId, request, timeoutMs);
        const actualModel = attemptRes.modelUsed || candidate.modelId;
        const reportedCost =
          typeof attemptRes.costUsd === "number"
            ? Math.max(0, attemptRes.costUsd)
            : candidate.isPaid
            ? this.estimateCost(actualModel, attemptRes.inputTokens, attemptRes.outputTokens)
            : 0;

        // Reconcile or release budget reservation against actual provider cost
        if (reservation) {
          const hadProviderBilling = attemptRes.success || reportedCost > 0 || attemptRes.inputTokens > 0 || attemptRes.outputTokens > 0;
          await this.budgetLedger.reconcile(reservation, {
            status: hadProviderBilling ? "reconciled" : "released",
            actualCostUsd: hadProviderBilling ? reportedCost : 0,
            providerRequestId: attemptRes.providerRequestId,
            errorMessage: attemptRes.error,
          });
        } else if (reportedCost > 0) {
          // Even if a supposedly free route reported unexpected non-zero spend, record it honestly
          this.budgetLedger.addSimulatedSpendForTest(reportedCost);
        }

        totalCostUsd += reportedCost;

        const attemptRecord: RouterAttemptRecord = {
          attemptNumber,
          provider: "openrouter",
          modelId: candidate.modelId,
          actualModel,
          isFallback: candidate.isFallback,
          isPaidRoute: candidate.isPaid,
          zdrEnforced: privacy.requireZdr,
          budgetReservationId: reservation?.reservationId,
          providerRequestId: attemptRes.providerRequestId,
          success: attemptRes.success,
          inputTokens: attemptRes.inputTokens,
          outputTokens: attemptRes.outputTokens,
          cacheTokens: attemptRes.cacheTokens ?? 0,
          latencyMs: attemptRes.latencyMs,
          costUsd: reportedCost,
          error: attemptRes.error,
        };
        attempts.push(attemptRecord);
        await this.recordAttemptUsage(request, taskRunId, attemptRecord).catch(() => {});

        lastResponse = attemptRes;

        if (attemptRes.success) {
          const finalRes: RouterResponse = {
            ...attemptRes,
            costUsd: totalCostUsd,
            provider: "openrouter",
            modelUsed: candidate.isFallback ? `${actualModel} (fallback)` : actualModel,
            taskRunId,
            zdrEnforced: privacy.requireZdr,
            attempts,
          };
          await this.recordTaskRun(
            request,
            taskRunId,
            "openrouter",
            actualModel,
            candidate.isFallback,
            "completed",
            finalRes
          ).catch(() => {});
          return finalRes;
        }
      }

      // All permitted routes failed (paid fallback was either not authorized or also failed)
      const failError = !allowPaidFallback && routeConfig.paidFallback
        ? `${lastResponse?.error || "All free OpenRouter routes failed"} (paid fallback disabled; set allowPaidFallback=true to authorize bounded paid fallback)`
        : lastResponse?.error || "All OpenRouter routes failed";

      const failedRes: RouterResponse = {
        success: false,
        text: lastResponse?.text,
        inputTokens: lastResponse?.inputTokens ?? 0,
        outputTokens: lastResponse?.outputTokens ?? 0,
        cacheTokens: lastResponse?.cacheTokens ?? 0,
        latencyMs: lastResponse?.latencyMs ?? 0,
        costUsd: totalCostUsd,
        provider: "openrouter",
        modelUsed: lastResponse?.modelUsed ?? routeConfig.primary,
        providerRequestId: lastResponse?.providerRequestId,
        zdrEnforced: privacy.requireZdr,
        taskCode: request.taskCode,
        taskRunId,
        attempts,
        error: failError,
      };
      await this.recordTaskRun(
        request,
        taskRunId,
        "openrouter",
        failedRes.modelUsed,
        attempts.length > 1,
        "failed",
        failedRes
      ).catch(() => {});
      return failedRes;
    }

    // NEVER silently switch to direct Gemini in live Alpha mode!
    if (this.isLiveAlphaMode()) {
      const noProviderRes: RouterResponse = {
        success: false,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0,
        latencyMs: 0,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: "unconfigured",
        taskCode: request.taskCode,
        taskRunId,
        zdrEnforced: privacy.requireZdr,
        attempts: [],
        error: "OPENROUTER_API_KEY is required in live Alpha mode; refusing to silently switch to direct Gemini",
      };
      await this.recordTaskRun(request, taskRunId, "openrouter", "unconfigured", false, "failed", noProviderRes).catch(() => {});
      return noProviderRes;
    }

    // Isolated non-live unit-test / local demo compatibility path (when OPENROUTER_API_KEY is unset)
    const modelId = STATIC_ROUTING[normalizedTask]?.[quality] ?? "gemini-2.0-flash";
    let response = await callGemini(modelId, request, timeoutMs);
    const primaryCost = this.estimateCost(modelId, response.inputTokens, response.outputTokens);

    const primaryAttempt: RouterAttemptRecord = {
      attemptNumber: 1,
      provider: "gemini",
      modelId,
      actualModel: response.modelUsed || modelId,
      isFallback: false,
      isPaidRoute: primaryCost > 0,
      zdrEnforced: privacy.requireZdr,
      success: response.success,
      inputTokens: response.inputTokens,
      outputTokens: response.outputTokens,
      cacheTokens: 0,
      latencyMs: response.latencyMs,
      costUsd: primaryCost,
      error: response.error,
    };
    attempts.push(primaryAttempt);
    this.budgetLedger.addSimulatedSpendForTest(primaryCost);
    await this.recordAttemptUsage(request, taskRunId, primaryAttempt).catch(() => {});

    if (!response.success && quality !== "economy") {
      const fallbackId = STATIC_ROUTING[normalizedTask]?.economy ?? "gemini-2.0-flash-lite";
      if (fallbackId !== modelId) {
        const fbRes = await callGemini(fallbackId, request, timeoutMs);
        const fbCost = this.estimateCost(fallbackId, fbRes.inputTokens, fbRes.outputTokens);
        const fbAttempt: RouterAttemptRecord = {
          attemptNumber: 2,
          provider: "gemini",
          modelId: fallbackId,
          actualModel: fbRes.modelUsed || fallbackId,
          isFallback: true,
          isPaidRoute: fbCost > 0,
          zdrEnforced: privacy.requireZdr,
          success: fbRes.success,
          inputTokens: fbRes.inputTokens,
          outputTokens: fbRes.outputTokens,
          cacheTokens: 0,
          latencyMs: fbRes.latencyMs,
          costUsd: fbCost,
          error: fbRes.error,
        };
        attempts.push(fbAttempt);
        this.budgetLedger.addSimulatedSpendForTest(fbCost);
        await this.recordAttemptUsage(request, taskRunId, fbAttempt).catch(() => {});

        response = fbRes;
        if (response.success) {
          response.modelUsed = `${fallbackId} (fallback)`;
        }
      }
    }

    response.taskRunId = taskRunId;
    response.attempts = attempts;
    response.zdrEnforced = privacy.requireZdr;
    await this.recordTaskRun(
      request,
      taskRunId,
      "gemini",
      response.modelUsed,
      attempts.length > 1,
      response.success ? "completed" : "failed",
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
      model_name: attempt.actualModel || attempt.modelId,
      attempt_number: attempt.attemptNumber,
      is_fallback: attempt.isFallback,
      zdr_enforced: attempt.zdrEnforced ?? true,
      budget_reservation_id: attempt.budgetReservationId ?? null,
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
      .eq("model_id", attempt.actualModel || attempt.modelId)
      .maybeSingle?.() ?? { data: null };

    await this.serviceClient.from("ai_usage_events").insert({
      organization_id: request.context.organizationId,
      brand_id: request.context.brandId ?? null,
      user_id: request.context.userId ?? null,
      task_code: request.taskCode,
      task_run_id: taskRunId,
      model_id: model?.id ?? null,
      provider: attempt.provider,
      model_name: attempt.actualModel || attempt.modelId,
      attempt_number: attempt.attemptNumber,
      is_fallback: attempt.isFallback,
      zdr_enforced: attempt.zdrEnforced ?? true,
      budget_reservation_id: attempt.budgetReservationId ?? null,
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
    status: "completed" | "failed" | "budget_blocked",
    response: RouterResponse
  ): Promise<void> {
    const privacy = resolveOpenRouterPrivacyPolicy(request);
    const runRecord = {
      id: taskRunId,
      organization_id: request.context?.organizationId ?? null,
      brand_id: request.context?.brandId ?? null,
      user_id: request.context?.userId ?? null,
      task_code: String(request.taskCode),
      quality_tier: request.quality ?? "balanced",
      max_cost_usd: request.maxCostUsd ?? null,
      privacy_mode: privacy.requireZdr ? "zdr_strict" : "standard",
      status,
      attempt_count: response.attempts?.length ?? 0,
      total_cost_usd: response.costUsd ?? 0,
      article_id: request.context?.articleId ?? null,
      research_project_id: request.context?.researchProjectId ?? null,
      brief_id: request.context?.briefId ?? null,
      error_metadata: {
        provider,
        model_name: modelName,
        is_fallback: isFallback,
        error: response.error ?? null,
      },
      completed_at: new Date().toISOString(),
    };
    this.inMemoryTaskRuns.push(runRecord);

    if (!request.context?.organizationId) return;
    try {
      await this.serviceClient.from("ai_task_runs").insert(runRecord);
    } catch {
      // Best-effort DB persistence for task run metadata
    }
  }

  public estimateCost(modelId: string, inputTokens: number, outputTokens: number): number {
    if (isFreeOpenRouterModel(modelId)) return 0;
    const pricing: Record<string, { in: number; out: number }> = {
      "google/gemini-2.0-flash-exp:free":       { in: 0, out: 0 },
      "meta-llama/llama-3.3-70b-instruct:free": { in: 0, out: 0 },
      "qwen/qwen-2.5-72b-instruct:free":        { in: 0, out: 0 },
      "google/gemini-2.0-flash-001":            { in: 0.0001, out: 0.0004 },
      "google/gemini-2.5-flash-lite":           { in: 0.0001, out: 0.0004 },
      "google/gemini-2.5-flash":                { in: 0.00015, out: 0.0006 },
      "openai/gpt-4.1-nano":                    { in: 0.0001, out: 0.0004 },
      "openai/gpt-4o-mini":                     { in: 0.00015, out: 0.0006 },
      "openai/gpt-4.1-mini":                    { in: 0.0004, out: 0.0016 },
      "anthropic/claude-haiku-4.5":             { in: 0.001, out: 0.005 },
      "anthropic/claude-3.5-haiku":             { in: 0.0008, out: 0.004 },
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
let _routerClientRef: SupabaseClient | null = null;

export function getOmniRouter(serviceClient: SupabaseClient): OmniRouter {
  const currentUrl = (serviceClient as unknown as { supabaseUrl?: string })?.supabaseUrl;
  const cachedUrl = (_routerClientRef as unknown as { supabaseUrl?: string } | null)?.supabaseUrl;
  if (!_router || (currentUrl && cachedUrl && currentUrl !== cachedUrl)) {
    _router = new OmniRouter(serviceClient);
    _routerClientRef = serviceClient;
  }
  return _router;
}
