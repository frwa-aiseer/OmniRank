/**
 * OR-P08 — OpenRouter Provider Adapter
 *
 * Free-first live Alpha AI adapter behind OmniRouter.
 * Calls OpenRouter's /api/v1/chat/completions and /api/v1/auth/key endpoints.
 * API keys are read from server env only; never logged or exposed.
 */

import { getServerEnv } from "../env.ts";
import type { RouterRequest, RouterResponse } from "../../types/omnirouter.ts";

export interface OpenRouterCreditStatus {
  configured: boolean;
  usageUsd: number;
  limitUsd: number | null;
  remainingUsd: number | null;
  isFreeTier: boolean;
  alphaBudgetUsd: number;
}

interface OpenRouterChatResponse {
  id?: string;
  model?: string;
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
    };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: {
      cached_tokens?: number;
    };
    cost?: number;
  };
  error?: {
    message?: string;
    code?: number | string;
  };
}

export function isOpenRouterConfigured(): boolean {
  const env = getServerEnv();
  return Boolean(
    env.OPENROUTER_API_KEY &&
      env.OPENROUTER_API_KEY.trim() !== "" &&
      !env.OPENROUTER_API_KEY.includes("placeholder") &&
      !env.OPENROUTER_API_KEY.includes("your-openrouter")
  );
}

/**
 * Checks OpenRouter key status and remaining credits from /api/v1/auth/key.
 */
export async function checkOpenRouterCredits(timeoutMs = 10000): Promise<OpenRouterCreditStatus> {
  const env = getServerEnv();
  const alphaBudgetUsd = Number(env.OPENROUTER_ALPHA_BUDGET_USD ?? 5);

  if (!isOpenRouterConfigured()) {
    return {
      configured: false,
      usageUsd: 0,
      limitUsd: null,
      remainingUsd: null,
      isFreeTier: true,
      alphaBudgetUsd,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch("https://openrouter.ai/api/v1/auth/key", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      },
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`OpenRouter auth key check HTTP ${res.status}`);
    }

    const json = (await res.json()) as {
      data?: {
        usage?: number;
        limit?: number | null;
        limit_remaining?: number | null;
        is_free_tier?: boolean;
      };
    };

    const usageUsd = Number(json.data?.usage ?? 0);
    const limitUsd = json.data?.limit !== undefined && json.data?.limit !== null ? Number(json.data.limit) : null;
    const remainingUsd =
      json.data?.limit_remaining !== undefined && json.data?.limit_remaining !== null
        ? Number(json.data.limit_remaining)
        : limitUsd !== null
        ? Math.max(0, limitUsd - usageUsd)
        : null;

    return {
      configured: true,
      usageUsd,
      limitUsd,
      remainingUsd,
      isFreeTier: Boolean(json.data?.is_free_tier ?? true),
      alphaBudgetUsd,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function callOpenRouter(
  modelId: string,
  request: RouterRequest,
  timeoutMs: number
): Promise<RouterResponse> {
  const start = Date.now();
  const env = getServerEnv();

  if (!isOpenRouterConfigured()) {
    return {
      success: false,
      inputTokens: 0,
      outputTokens: 0,
      cacheTokens: 0,
      latencyMs: 0,
      costUsd: 0,
      provider: "openrouter",
      modelUsed: modelId,
      taskCode: request.taskCode,
      error: "OPENROUTER_API_KEY not configured",
    };
  }

  const messages: Array<{ role: "system" | "user"; content: string }> = [];
  if (request.systemPrompt && request.systemPrompt.trim()) {
    messages.push({ role: "system", content: request.systemPrompt });
  }
  messages.push({ role: "user", content: request.userPrompt });

  const body: Record<string, unknown> = {
    model: modelId,
    messages,
    temperature: 0.4,
    max_tokens: 4096,
  };

  if (request.structuredOutput && !modelId.endsWith(":free")) {
    body.response_format = { type: "json_object" };
  }

  let responseText = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheTokens = 0;
  let reportedCost: number | undefined;
  let actualModel = modelId;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let raw: Response;
    try {
      raw = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
          "HTTP-Referer": env.APP_URL || "http://localhost:3000",
          "X-Title": "OmniRank Alpha",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const json = (await raw.json().catch(() => ({}))) as OpenRouterChatResponse;

    if (!raw.ok || json.error) {
      const errCode = json.error?.code ?? raw.status;
      const errMsg = json.error?.message || `OpenRouter HTTP ${raw.status}`;
      return {
        success: false,
        inputTokens: 0,
        outputTokens: 0,
        cacheTokens: 0,
        latencyMs: Date.now() - start,
        costUsd: 0,
        provider: "openrouter",
        modelUsed: modelId,
        taskCode: request.taskCode,
        error: `OpenRouter API error ${errCode}: ${errMsg}`,
      };
    }

    responseText = json.choices?.[0]?.message?.content ?? "";
    inputTokens = Number(json.usage?.prompt_tokens ?? 0);
    outputTokens = Number(json.usage?.completion_tokens ?? 0);
    cacheTokens = Number(json.usage?.prompt_tokens_details?.cached_tokens ?? 0);
    if (typeof json.usage?.cost === "number") {
      reportedCost = json.usage.cost;
    }
    if (json.model) {
      actualModel = json.model;
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      inputTokens: 0,
      outputTokens: 0,
      cacheTokens: 0,
      latencyMs: Date.now() - start,
      costUsd: 0,
      provider: "openrouter",
      modelUsed: modelId,
      taskCode: request.taskCode,
      error: msg.includes("abort") ? "Request timed out" : msg,
    };
  }

  let structured: Record<string, unknown> | undefined;
  if (request.structuredOutput && responseText) {
    try {
      const cleaned = responseText
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```\s*$/i, "")
        .trim();
      structured = JSON.parse(cleaned);
    } catch {
      // Attempt to locate outermost JSON object in responseText
      const firstBrace = responseText.indexOf("{");
      const lastBrace = responseText.lastIndexOf("}");
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        try {
          structured = JSON.parse(responseText.slice(firstBrace, lastBrace + 1));
        } catch {
          // Leave structured undefined if parsing fails
        }
      }
    }
  }

  return {
    success: true,
    text: responseText,
    structured,
    inputTokens,
    outputTokens,
    cacheTokens,
    latencyMs: Date.now() - start,
    costUsd: reportedCost,
    provider: "openrouter",
    modelUsed: actualModel,
    taskCode: request.taskCode,
  };
}
