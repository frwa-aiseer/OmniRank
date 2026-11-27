import { GoogleGenAI } from "@google/genai";
import { SupabaseClient } from "@supabase/supabase-js";
import { getServerEnv } from "../env.ts";
import { isLiveSupabaseConfigured, getAdminSupabaseClient } from "../supabase/client.ts";
import { AiBudgetError, AiBudgetLedger, BudgetReservationHandle, getSharedAiBudgetLedger } from "../omnirouter/budget-ledger.ts";
import { resolveOpenRouterPrivacyPolicy } from "../omnirouter/openrouter-adapter.ts";

export interface EmbeddingProvenance {
  provider: "openrouter" | "gemini" | "deterministic";
  modelName: string;
  dimension: number;
  isLive: boolean;
  zdrEnforced?: boolean;
  costUsd?: number;
}

export interface EmbeddingContext {
  organizationId?: string | null;
  brandId?: string | null;
  userId?: string | null;
  requireZdr?: boolean;
}

export interface EmbeddingProvider {
  name: string;
  provider?: "openrouter" | "gemini" | "deterministic";
  modelName?: string;
  dimension: number;
  getProvenance?(): EmbeddingProvenance;
  generateEmbedding(text: string, context?: EmbeddingContext): Promise<number[]>;
  generateBatchEmbeddings(texts: string[], context?: EmbeddingContext): Promise<number[][]>;
}

/**
 * Normalizes and fits an arbitrary vector into the target dimension (default 768)
 * with L2 unit length normalization.
 */
export function normalizeVectorDimension(raw: number[], targetDimension = 768): number[] {
  const vector = new Array<number>(targetDimension).fill(0);
  if (!Array.isArray(raw) || raw.length === 0) return vector;

  for (let i = 0; i < raw.length; i++) {
    const val = Number(raw[i]) || 0;
    vector[i % targetDimension] += val;
  }

  let norm = 0;
  for (let i = 0; i < targetDimension; i++) {
    norm += vector[i] * vector[i];
  }
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < targetDimension; i++) {
      vector[i] = vector[i] / norm;
    }
  }
  return vector;
}

/**
 * Deterministic semantic vector generator:
 * Produces 768-dimensional normalized unit vectors based on character n-grams,
 * word frequencies, and semantic tokens so that related concepts have high cosine similarity
 * in local demo/test environments ONLY.
 */
export class DeterministicEmbeddingProvider implements EmbeddingProvider {
  name = "deterministic-768";
  provider: "deterministic" = "deterministic";
  modelName = "deterministic-768";
  dimension = 768;

  constructor(dimension: number = 768) {
    this.dimension = dimension;
  }

  getProvenance(): EmbeddingProvenance {
    return {
      provider: "deterministic",
      modelName: this.modelName,
      dimension: this.dimension,
      isLive: false,
    };
  }

  async generateEmbedding(text: string): Promise<number[]> {
    return this.computeVector(text);
  }

  async generateBatchEmbeddings(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.computeVector(t));
  }

  private computeVector(text: string): number[] {
    const vector = new Array<number>(this.dimension).fill(0);
    const normalized = text.toLowerCase().trim();
    if (!normalized) return vector;

    const words = normalized.split(/\W+/).filter(Boolean);

    words.forEach((word, wIdx) => {
      let hash = 0;
      for (let i = 0; i < word.length; i++) {
        hash = (hash * 31 + word.charCodeAt(i)) & 0xffffffff;
      }
      const idx1 = Math.abs(hash) % this.dimension;
      const idx2 = Math.abs((hash >> 5) ^ hash) % this.dimension;
      const idx3 = Math.abs((hash * 17) ^ (hash >> 3)) % this.dimension;

      const weight = 1.0 / Math.sqrt(wIdx + 1);
      vector[idx1] += 1.0 * weight;
      vector[idx2] += 0.6 * weight;
      vector[idx3] += 0.3 * weight;
    });

    for (let i = 0; i <= normalized.length - 3; i++) {
      const trigram = normalized.substring(i, i + 3);
      let triHash = 0;
      for (let j = 0; j < 3; j++) {
        triHash = (triHash * 37 + trigram.charCodeAt(j)) & 0xffffffff;
      }
      const idx = Math.abs(triHash) % this.dimension;
      vector[idx] += 0.15;
    }

    let norm = 0;
    for (let i = 0; i < this.dimension; i++) {
      norm += vector[i] * vector[i];
    }
    norm = Math.sqrt(norm);

    if (norm > 0) {
      for (let i = 0; i < this.dimension; i++) {
        vector[i] = vector[i] / norm;
      }
    }

    return vector;
  }
}

/**
 * OpenRouterEmbeddingProvider
 * Primary Alpha embedding provider using OpenRouter's /api/v1/embeddings endpoint.
 *
 * INVARIANTS:
 * - Enforces equivalent persistent concurrency-safe budget reservation &
 *   reconciliation via AiBudgetLedger BEFORE calling OpenRouter embeddings.
 * - Explicitly enforces configured ZDR / data_collection privacy directives.
 * - Records embedding usage events (cost, tokens, model, zdr_enforced).
 * - NEVER silently substitutes synthetic embeddings or direct Gemini in live Alpha mode.
 */
export class OpenRouterEmbeddingProvider implements EmbeddingProvider {
  name = "openrouter-embedding";
  provider: "openrouter" | "deterministic" = "openrouter";
  modelName = "openai/text-embedding-3-small";
  dimension = 768;
  private fallback = new DeterministicEmbeddingProvider(768);
  private lastProvenance: EmbeddingProvenance;
  private budgetLedger?: AiBudgetLedger;
  private serviceClient?: SupabaseClient | null;
  private usageLog: Array<Record<string, unknown>> = [];

  constructor(
    modelName: string = "openai/text-embedding-3-small",
    dimension: number = 768,
    options?: { budgetLedger?: AiBudgetLedger; serviceClient?: SupabaseClient | null }
  ) {
    this.modelName = modelName;
    this.dimension = dimension;
    this.fallback = new DeterministicEmbeddingProvider(dimension);
    this.budgetLedger = options?.budgetLedger;
    this.serviceClient = options?.serviceClient ?? null;
    this.lastProvenance = {
      provider: "openrouter",
      modelName,
      dimension,
      isLive: true,
    };
  }

  public getUsageLog(): Array<Record<string, unknown>> {
    return [...this.usageLog];
  }

  private getLedger(): AiBudgetLedger {
    if (this.budgetLedger) return this.budgetLedger;
    if (isLiveSupabaseConfigured()) {
      return getSharedAiBudgetLedger(this.serviceClient ?? getAdminSupabaseClient());
    }
    return getSharedAiBudgetLedger(this.serviceClient ?? undefined);
  }

  private isStrictLiveMode(): boolean {
    const env = getServerEnv();
    return env.NODE_ENV === "production" || (isLiveSupabaseConfigured() && !env.DEMO_MODE && env.NODE_ENV !== "test");
  }

  private estimateEmbeddingCostUsd(texts: string[]): number {
    // text-embedding-3-small ~$0.00002 per 1k tokens; reserve conservatively with a $0.0001 floor
    const totalChars = texts.reduce((sum, t) => sum + (t?.length ?? 0), 0);
    const estTokens = Math.max(100, Math.ceil(totalChars / 3.5));
    return Math.max(0.0001, (estTokens / 1000) * 0.00004);
  }

  getProvenance(): EmbeddingProvenance {
    const env = getServerEnv();
    const hasOpenRouterKey = Boolean(
      env.OPENROUTER_API_KEY &&
        !env.OPENROUTER_API_KEY.includes("placeholder") &&
        !env.OPENROUTER_API_KEY.includes("your-openrouter")
    );
    if (!hasOpenRouterKey && !this.isStrictLiveMode()) {
      return this.fallback.getProvenance();
    }
    return this.lastProvenance;
  }

  async generateEmbedding(text: string, context?: EmbeddingContext): Promise<number[]> {
    const batch = await this.generateBatchEmbeddings([text], context);
    return batch[0];
  }

  async generateBatchEmbeddings(texts: string[], context?: EmbeddingContext): Promise<number[][]> {
    if (texts.length === 0) return [];
    const env = getServerEnv();
    const apiKey = env.OPENROUTER_API_KEY;
    const hasOpenRouterKey = Boolean(
      apiKey && !apiKey.includes("placeholder") && !apiKey.includes("your-openrouter")
    );

    if (!hasOpenRouterKey) {
      if (this.isStrictLiveMode()) {
        throw new Error(
          "Live embedding generation failed: OPENROUTER_API_KEY is required in live mode. Refusing to silently substitute synthetic embeddings or direct Gemini."
        );
      }
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateBatchEmbeddings(texts);
    }

    const privacy = resolveOpenRouterPrivacyPolicy(
      context?.requireZdr !== undefined ? { privacy: { requireZdr: context.requireZdr } } : undefined
    );
    const ledger = this.getLedger();
    const estimatedCostUsd = this.estimateEmbeddingCostUsd(texts);

    // Pre-flight persistent concurrency-safe budget reservation BEFORE outbound embedding request
    let reservation: BudgetReservationHandle;
    try {
      reservation = await ledger.reserve({
        organizationId: context?.organizationId ?? null,
        brandId: context?.brandId ?? null,
        userId: context?.userId ?? null,
        taskCode: "embedding",
        requestType: "embedding",
        modelId: this.modelName,
        estimatedCostUsd,
        zdrEnforced: privacy.requireZdr,
      });
    } catch (budgetErr: unknown) {
      // NEVER bypass budget/ledger blocks by falling back to synthetic vectors!
      throw budgetErr instanceof Error ? budgetErr : new Error(String(budgetErr));
    }

    const start = Date.now();
    try {
      const response = await fetch("https://openrouter.ai/api/v1/embeddings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          "HTTP-Referer": env.APP_URL || "http://localhost:3000",
          "X-Title": "OmniRank Alpha",
        },
        body: JSON.stringify({
          model: this.modelName,
          input: texts,
          dimensions: this.dimension,
          provider: {
            data_collection: privacy.dataCollection,
            ...(privacy.requireZdr ? { zdr: true } : {}),
          },
        }),
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => "");
        const isPrivacyRejection = /data policy|zdr|zero data retention|data_collection/i.test(errBody);
        const errMsg = isPrivacyRejection
          ? `ZDR_POLICY_UNAVAILABLE (${response.status}): ${errBody}`
          : `OpenRouter embeddings HTTP ${response.status}: ${errBody}`;

        await ledger.reconcile(reservation, {
          status: "released",
          actualCostUsd: 0,
          errorMessage: errMsg,
        });
        this.recordEmbeddingUsage(context, reservation.reservationId, this.modelName, 0, 0, Date.now() - start, false, privacy.requireZdr, errMsg);
        throw new Error(errMsg);
      }

      const json = (await response.json()) as any;
      if (!Array.isArray(json?.data) || json.data.length !== texts.length) {
        const errMsg = "OpenRouter embeddings returned invalid vector array.";
        await ledger.reconcile(reservation, {
          status: "released",
          actualCostUsd: 0,
          errorMessage: errMsg,
        });
        this.recordEmbeddingUsage(context, reservation.reservationId, this.modelName, 0, 0, Date.now() - start, false, privacy.requireZdr, errMsg);
        throw new Error(errMsg);
      }

      const actualModel = json.model || this.modelName;
      const inputTokens = Number(json.usage?.prompt_tokens ?? json.usage?.total_tokens ?? 0);
      const actualCostUsd =
        typeof json.usage?.cost === "number"
          ? Math.max(0, json.usage.cost)
          : inputTokens > 0
          ? (inputTokens / 1000) * 0.00002
          : estimatedCostUsd;

      await ledger.reconcile(reservation, {
        status: "reconciled",
        actualCostUsd,
        providerRequestId: json.id,
      });

      this.recordEmbeddingUsage(
        context,
        reservation.reservationId,
        actualModel,
        inputTokens,
        actualCostUsd,
        Date.now() - start,
        true,
        privacy.requireZdr
      );

      this.lastProvenance = {
        provider: "openrouter",
        modelName: actualModel,
        dimension: this.dimension,
        isLive: true,
        zdrEnforced: privacy.requireZdr,
        costUsd: actualCostUsd,
      };

      return json.data.map((item: any) => normalizeVectorDimension(item.embedding, this.dimension));
    } catch (err: any) {
      if (err instanceof AiBudgetError) {
        throw err;
      }
      // Release reservation if still open (e.g. network exception)
      await ledger
        .reconcile(reservation, {
          status: "released",
          actualCostUsd: 0,
          errorMessage: err?.message ?? String(err),
        })
        .catch(() => {});

      const isPrivacyErr = String(err?.message || "").includes("ZDR_POLICY_UNAVAILABLE");
      if (this.isStrictLiveMode() || isPrivacyErr) {
        throw new Error(
          `Live OpenRouter embedding generation failed (${err.message}). Refusing to silently substitute synthetic embeddings or direct Gemini.`
        );
      }
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateBatchEmbeddings(texts);
    }
  }

  private recordEmbeddingUsage(
    context: EmbeddingContext | undefined,
    reservationId: string,
    modelName: string,
    inputTokens: number,
    costUsd: number,
    latencyMs: number,
    success: boolean,
    zdrEnforced: boolean,
    errorMessage?: string
  ): void {
    const record = {
      organization_id: context?.organizationId ?? null,
      brand_id: context?.brandId ?? null,
      user_id: context?.userId ?? null,
      task_code: "embedding",
      provider: "openrouter",
      model_name: modelName,
      budget_reservation_id: reservationId,
      zdr_enforced: zdrEnforced,
      input_tokens: inputTokens,
      output_tokens: 0,
      cache_tokens: 0,
      latency_ms: latencyMs,
      cost_usd: costUsd,
      success,
      error_message: errorMessage ?? null,
      created_at: new Date().toISOString(),
    };
    this.usageLog.push(record);

    const client = this.serviceClient ?? (isLiveSupabaseConfigured() ? getAdminSupabaseClient() : null);
    if (client && context?.organizationId) {
      void client.from("ai_usage_events").insert(record);
    }
  }
}

/**
 * Google GenAI / Gemini Embedding Provider (legacy optional Beta adapter)
 *
 * In live Alpha mode, NEVER silently switches to direct Gemini; delegates to
 * OpenRouterEmbeddingProvider and fails closed if OPENROUTER_API_KEY is absent.
 */
export class GeminiEmbeddingProvider implements EmbeddingProvider {
  name = "gemini-embedding-2";
  provider: "gemini" | "openrouter" | "deterministic" = "openrouter";
  modelName = "gemini-embedding-2";
  dimension = 768;
  private openRouterProvider = new OpenRouterEmbeddingProvider("openai/text-embedding-3-small", 768);
  private fallback = new DeterministicEmbeddingProvider(768);
  private lastProvenance: EmbeddingProvenance;

  constructor(modelName: string = "gemini-embedding-2", dimension: number = 768) {
    this.modelName = modelName;
    this.dimension = dimension;
    this.openRouterProvider = new OpenRouterEmbeddingProvider("openai/text-embedding-3-small", dimension);
    this.fallback = new DeterministicEmbeddingProvider(dimension);
    this.lastProvenance = {
      provider: "openrouter",
      modelName: "openai/text-embedding-3-small",
      dimension,
      isLive: false,
    };
  }

  private isStrictLiveMode(): boolean {
    const env = getServerEnv();
    return env.NODE_ENV === "production" || (isLiveSupabaseConfigured() && !env.DEMO_MODE && env.NODE_ENV !== "test");
  }

  getProvenance(): EmbeddingProvenance {
    return this.lastProvenance;
  }

  async generateEmbedding(text: string, context?: EmbeddingContext): Promise<number[]> {
    const env = getServerEnv();
    const hasOpenRouter = Boolean(
      env.OPENROUTER_API_KEY &&
        !env.OPENROUTER_API_KEY.includes("placeholder") &&
        !env.OPENROUTER_API_KEY.includes("your-openrouter")
    );

    // Always prefer OpenRouter in Alpha
    if (hasOpenRouter) {
      const vec = await this.openRouterProvider.generateEmbedding(text, context);
      this.lastProvenance = this.openRouterProvider.getProvenance();
      return vec;
    }

    // In live Alpha mode, NEVER silently switch to direct Gemini
    if (this.isStrictLiveMode()) {
      throw new Error(
        "Live embedding generation failed: OPENROUTER_API_KEY is required in live Alpha mode. Refusing to silently substitute synthetic embeddings or direct Gemini."
      );
    }

    if (!env.GEMINI_API_KEY || env.GEMINI_API_KEY.includes("placeholder")) {
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateEmbedding(text);
    }

    try {
      const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
      const response = await ai.models.embedContent({
        model: this.modelName,
        contents: text,
        config: {
          outputDimensionality: this.dimension,
        },
      });

      const resAny = response as any;
      if (resAny.embedding?.values) {
        this.lastProvenance = {
          provider: "gemini",
          modelName: this.modelName,
          dimension: this.dimension,
          isLive: true,
        };
        return resAny.embedding.values;
      }
      if (resAny.embeddings?.[0]?.values) {
        this.lastProvenance = {
          provider: "gemini",
          modelName: this.modelName,
          dimension: this.dimension,
          isLive: true,
        };
        return resAny.embeddings[0].values;
      }
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateEmbedding(text);
    } catch {
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateEmbedding(text);
    }
  }

  async generateBatchEmbeddings(texts: string[], context?: EmbeddingContext): Promise<number[][]> {
    const env = getServerEnv();
    const hasOpenRouter = Boolean(
      env.OPENROUTER_API_KEY &&
        !env.OPENROUTER_API_KEY.includes("placeholder") &&
        !env.OPENROUTER_API_KEY.includes("your-openrouter")
    );
    if (hasOpenRouter) {
      const vecs = await this.openRouterProvider.generateBatchEmbeddings(texts, context);
      this.lastProvenance = this.openRouterProvider.getProvenance();
      return vecs;
    }
    if (this.isStrictLiveMode()) {
      throw new Error(
        "Live embedding generation failed: OPENROUTER_API_KEY is required in live Alpha mode. Refusing to silently substitute synthetic embeddings or direct Gemini."
      );
    }
    return Promise.all(texts.map((t) => this.generateEmbedding(t, context)));
  }
}

/**
 * Calculates cosine similarity between two float vectors
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  if (denominator === 0) return 0;
  return Math.max(-1, Math.min(1, dotProduct / denominator));
}

// Export singleton default embedding service — OpenRouter is the required Alpha provider
export const defaultEmbeddingProvider: EmbeddingProvider = new OpenRouterEmbeddingProvider();
