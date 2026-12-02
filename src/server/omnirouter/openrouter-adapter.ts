/**
 * OR-P08 / OR-R01 — OpenRouter Provider Adapter
 *
 * Free-first live Alpha AI adapter behind OmniRouter.
 * Calls OpenRouter's /api/v1/chat/completions and /api/v1/auth/key endpoints.
 *
 * SECURITY & INTEGRITY RULES:
 * - API keys are read from server env only; never logged or exposed.
 * - Explicitly enforces configured ZDR / data_collection privacy settings on
 *   every request (`provider: { data_collection: "deny", zdr: true }`) and
 *   NEVER silently strips or bypasses them.
 * - Rejects malformed or schema-invalid structured outputs (`success: false`,
 *   `INVALID_STRUCTURED_OUTPUT`) so OmniRouter can trigger controlled fallback
 *   while still returning exact token/cost usage for budget reconciliation.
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
      tool_calls?: Array<{
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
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

export function resolveOpenRouterPrivacyPolicy(request?: Pick<RouterRequest, "privacy">): {
  requireZdr: boolean;
  dataCollection: "deny" | "allow";
} {
  const env = getServerEnv();
  const requireZdr = request?.privacy?.requireZdr ?? env.OPENROUTER_REQUIRE_ZDR ?? true;
  const dataCollection: "deny" | "allow" = requireZdr
    ? "deny"
    : request?.privacy?.dataCollection ?? "deny";
  return { requireZdr, dataCollection };
}

/**
 * Validates parsed structured JSON against an optional JSON-schema-like object
 * (`required` fields and top-level `properties` types).
 */
export function validateStructuredPayload(
  parsed: unknown,
  outputSchema?: Record<string, unknown>
): { valid: boolean; reason?: string; data?: Record<string, unknown> } {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { valid: false, reason: "Structured output must be a JSON object" };
  }

  const obj = parsed as Record<string, unknown>;
  if (outputSchema && typeof outputSchema === "object") {
    const required = Array.isArray(outputSchema.required)
      ? (outputSchema.required as unknown[]).filter((k): k is string => typeof k === "string")
      : [];
    for (const key of required) {
      if (!(key in obj) || obj[key] === undefined || obj[key] === null) {
        return { valid: false, reason: `Missing required structured field '${key}'` };
      }
    }

    const properties =
      outputSchema.properties && typeof outputSchema.properties === "object"
        ? (outputSchema.properties as Record<string, Record<string, unknown>>)
        : null;
    if (properties) {
      for (const [key, propSchema] of Object.entries(properties)) {
        if (!(key in obj) || obj[key] === undefined || obj[key] === null) continue;
        const expectedType = propSchema?.type;
        const val = obj[key];
        if (expectedType === "array" && !Array.isArray(val)) {
          return { valid: false, reason: `Field '${key}' must be an array` };
        }
        if (expectedType === "object" && (typeof val !== "object" || Array.isArray(val))) {
          return { valid: false, reason: `Field '${key}' must be an object` };
        }
        if (expectedType === "string" && typeof val !== "string") {
          return { valid: false, reason: `Field '${key}' must be a string` };
        }
        if (expectedType === "number" && typeof val !== "number") {
          return { valid: false, reason: `Field '${key}' must be a number` };
        }
        if (expectedType === "boolean" && typeof val !== "boolean") {
          return { valid: false, reason: `Field '${key}' must be a boolean` };
        }
      }
    }
  }

  return { valid: true, data: obj };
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
  const privacy = resolveOpenRouterPrivacyPolicy(request);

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
      zdrEnforced: privacy.requireZdr,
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
    provider: {
      data_collection: privacy.dataCollection,
      ...(privacy.requireZdr ? { zdr: true } : {}),
    },
  };

  const requiresStructured = Boolean(request.structuredOutput || request.outputSchema);
  const isFreeRoute = modelId.endsWith(":free") || modelId === "openrouter/free";
  if (requiresStructured && !isFreeRoute) {
    body.response_format = { type: "json_object" };
  }

  if (request.subagentModelId && request.subagentModelId.trim()) {
    body.tools = [
      {
        type: "openrouter:subagent",
        parameters: {
          model: request.subagentModelId.trim(),
        },
      },
    ];
  }

  if ((requiresStructured && !isFreeRoute) || request.enableResponseHealing) {
    body.plugins = [{ id: "response-healing" }];
  }

  let responseText = "";
  let toolCalls: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }> = [];
  let subagentDelegated = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheTokens = 0;
  let reportedCost: number | undefined;
  let actualModel = modelId;
  let providerRequestId: string | undefined;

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
      const isPrivacyRejection = /data policy|zdr|zero data retention|data_collection/i.test(errMsg);
      return {
        success: false,
        inputTokens: Number(json.usage?.prompt_tokens ?? 0),
        outputTokens: Number(json.usage?.completion_tokens ?? 0),
        cacheTokens: Number(json.usage?.prompt_tokens_details?.cached_tokens ?? 0),
        latencyMs: Date.now() - start,
        costUsd: typeof json.usage?.cost === "number" ? json.usage.cost : 0,
        provider: "openrouter",
        modelUsed: json.model || modelId,
        providerRequestId: json.id,
        zdrEnforced: privacy.requireZdr,
        taskCode: request.taskCode,
        error: isPrivacyRejection
          ? `ZDR_POLICY_UNAVAILABLE (${errCode}): ${errMsg}`
          : `OpenRouter API error ${errCode}: ${errMsg}`,
      };
    }

    const firstMsg = json.choices?.[0]?.message;
    responseText = firstMsg?.content ?? "";
    toolCalls = Array.isArray(firstMsg?.tool_calls) ? firstMsg.tool_calls : [];
    subagentDelegated = Boolean(
      request.subagentModelId &&
        toolCalls.some(
          (tc) =>
            tc?.type === "openrouter:subagent" ||
            String(tc?.function?.name || "").toLowerCase().includes("subagent")
        )
    );
    inputTokens = Number(json.usage?.prompt_tokens ?? 0);
    outputTokens = Number(json.usage?.completion_tokens ?? 0);
    cacheTokens = Number(json.usage?.prompt_tokens_details?.cached_tokens ?? 0);
    providerRequestId = json.id;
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
      zdrEnforced: privacy.requireZdr,
      taskCode: request.taskCode,
      error: msg.includes("abort") ? "Request timed out" : msg,
    };
  }

  let structured: Record<string, unknown> | undefined;
  if (requiresStructured) {
    if (!responseText.trim()) {
      return {
        success: false,
        text: responseText,
        inputTokens,
        outputTokens,
        cacheTokens,
        latencyMs: Date.now() - start,
        costUsd: reportedCost,
        provider: "openrouter",
        modelUsed: actualModel,
        providerRequestId,
        zdrEnforced: privacy.requireZdr,
        taskCode: request.taskCode,
        error: "INVALID_STRUCTURED_OUTPUT: Empty response body when structured JSON was required",
      };
    }

    let parsed: unknown;
    let parseFailed = false;
    try {
      const cleaned = responseText
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```\s*$/i, "")
        .trim();
      parsed = JSON.parse(cleaned);
    } catch {
      const firstBrace = responseText.indexOf("{");
      const lastBrace = responseText.lastIndexOf("}");
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        try {
          parsed = JSON.parse(responseText.slice(firstBrace, lastBrace + 1));
        } catch {
          parseFailed = true;
        }
      } else {
        parseFailed = true;
      }
    }

    if (parseFailed) {
      return {
        success: false,
        text: responseText,
        inputTokens,
        outputTokens,
        cacheTokens,
        latencyMs: Date.now() - start,
        costUsd: reportedCost,
        provider: "openrouter",
        modelUsed: actualModel,
        providerRequestId,
        zdrEnforced: privacy.requireZdr,
        taskCode: request.taskCode,
        error: "INVALID_STRUCTURED_OUTPUT: Model response was not valid JSON",
      };
    }

    const validation = validateStructuredPayload(parsed, request.outputSchema);
    if (!validation.valid) {
      return {
        success: false,
        text: responseText,
        inputTokens,
        outputTokens,
        cacheTokens,
        latencyMs: Date.now() - start,
        costUsd: reportedCost,
        provider: "openrouter",
        modelUsed: actualModel,
        providerRequestId,
        zdrEnforced: privacy.requireZdr,
        taskCode: request.taskCode,
        error: `INVALID_STRUCTURED_OUTPUT: ${validation.reason}`,
      };
    }
    structured = validation.data;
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
    providerRequestId,
    toolCalls,
    subagentDelegated,
    zdrEnforced: privacy.requireZdr,
    taskCode: request.taskCode,
  };
}
