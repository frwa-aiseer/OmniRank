import { GoogleGenAI } from "@google/genai";
import { getServerEnv } from "../env.ts";
import { isLiveSupabaseConfigured } from "../supabase/client.ts";

export interface EmbeddingProvenance {
  provider: "openrouter" | "gemini" | "deterministic";
  modelName: string;
  dimension: number;
  isLive: boolean;
}

export interface EmbeddingProvider {
  name: string;
  provider?: "openrouter" | "gemini" | "deterministic";
  modelName?: string;
  dimension: number;
  getProvenance?(): EmbeddingProvenance;
  generateEmbedding(text: string): Promise<number[]>;
  generateBatchEmbeddings(texts: string[]): Promise<number[][]>;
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
 * in local demo/test environments.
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

    // 1. Word hash projection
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

    // 2. Character 3-gram projection for morphological similarity
    for (let i = 0; i <= normalized.length - 3; i++) {
      const trigram = normalized.substring(i, i + 3);
      let triHash = 0;
      for (let j = 0; j < 3; j++) {
        triHash = (triHash * 37 + trigram.charCodeAt(j)) & 0xffffffff;
      }
      const idx = Math.abs(triHash) % this.dimension;
      vector[idx] += 0.15;
    }

    // 3. Normalize vector to unit length (L2 norm)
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
 * Free-first Alpha embedding provider using OpenRouter's /api/v1/embeddings endpoint.
 * Tracks explicit provider/model provenance and NEVER silently substitutes synthetic
 * embeddings when running in live mode.
 */
export class OpenRouterEmbeddingProvider implements EmbeddingProvider {
  name = "openrouter-embedding";
  provider: "openrouter" | "deterministic" = "openrouter";
  modelName = "openai/text-embedding-3-small";
  dimension = 768;
  private fallback = new DeterministicEmbeddingProvider(768);
  private lastProvenance: EmbeddingProvenance;

  constructor(modelName: string = "openai/text-embedding-3-small", dimension: number = 768) {
    this.modelName = modelName;
    this.dimension = dimension;
    this.fallback = new DeterministicEmbeddingProvider(dimension);
    this.lastProvenance = {
      provider: "openrouter",
      modelName,
      dimension,
      isLive: true,
    };
  }

  private isStrictLiveMode(): boolean {
    const env = getServerEnv();
    return isLiveSupabaseConfigured() && !env.DEMO_MODE && env.NODE_ENV !== "test";
  }

  getProvenance(): EmbeddingProvenance {
    const env = getServerEnv();
    const hasOpenRouterKey = Boolean(env.OPENROUTER_API_KEY && !env.OPENROUTER_API_KEY.includes("placeholder"));
    if (!hasOpenRouterKey && !this.isStrictLiveMode()) {
      return this.fallback.getProvenance();
    }
    return this.lastProvenance;
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const batch = await this.generateBatchEmbeddings([text]);
    return batch[0];
  }

  async generateBatchEmbeddings(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const env = getServerEnv();
    const apiKey = env.OPENROUTER_API_KEY;
    const hasOpenRouterKey = Boolean(apiKey && !apiKey.includes("placeholder"));

    if (!hasOpenRouterKey) {
      if (this.isStrictLiveMode()) {
        throw new Error(
          "Live embedding generation failed: OPENROUTER_API_KEY is required in live mode. Refusing to silently substitute synthetic embeddings."
        );
      }
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateBatchEmbeddings(texts);
    }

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
        }),
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => "");
        throw new Error(`OpenRouter embeddings HTTP ${response.status}: ${errBody}`);
      }

      const json = (await response.json()) as any;
      if (!Array.isArray(json?.data) || json.data.length !== texts.length) {
        throw new Error("OpenRouter embeddings returned invalid vector array.");
      }

      this.lastProvenance = {
        provider: "openrouter",
        modelName: json.model || this.modelName,
        dimension: this.dimension,
        isLive: true,
      };

      return json.data.map((item: any) => normalizeVectorDimension(item.embedding, this.dimension));
    } catch (err: any) {
      if (this.isStrictLiveMode()) {
        throw new Error(
          `Live OpenRouter embedding generation failed (${err.message}). Refusing to silently substitute synthetic embeddings in live mode.`
        );
      }
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateBatchEmbeddings(texts);
    }
  }
}

/**
 * Google GenAI / Gemini Embedding Provider (gemini-embedding-2)
 * Centralized model configuration with configurable 768 output dimensionality.
 * Fails closed in live mode if neither OpenRouter nor Gemini is configured.
 */
export class GeminiEmbeddingProvider implements EmbeddingProvider {
  name = "gemini-embedding-2";
  provider: "gemini" | "openrouter" | "deterministic" = "gemini";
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
      provider: "gemini",
      modelName,
      dimension,
      isLive: false,
    };
  }

  private isStrictLiveMode(): boolean {
    const env = getServerEnv();
    return isLiveSupabaseConfigured() && !env.DEMO_MODE && env.NODE_ENV !== "test";
  }

  getProvenance(): EmbeddingProvenance {
    return this.lastProvenance;
  }

  async generateEmbedding(text: string): Promise<number[]> {
    const env = getServerEnv();
    // Prefer OpenRouter in Alpha when OPENROUTER_API_KEY is configured and GEMINI_API_KEY is absent
    if (env.OPENROUTER_API_KEY && !env.OPENROUTER_API_KEY.includes("placeholder") && !env.GEMINI_API_KEY) {
      const vec = await this.openRouterProvider.generateEmbedding(text);
      this.lastProvenance = this.openRouterProvider.getProvenance();
      return vec;
    }

    if (!env.GEMINI_API_KEY || env.GEMINI_API_KEY.includes("placeholder")) {
      if (this.isStrictLiveMode()) {
        throw new Error(
          "Live embedding generation failed: No live embedding provider (OPENROUTER_API_KEY) configured. Refusing to silently substitute synthetic embeddings."
        );
      }
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateEmbedding(text);
    }

    try {
      const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
      const response = await ai.models.embedContent({
        model: this.modelName,
        contents: text,
        config: {
          outputDimensionality: this.dimension
        }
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
      if (this.isStrictLiveMode()) {
        throw new Error("Live embedding response did not contain vector values.");
      }
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateEmbedding(text);
    } catch (err: any) {
      if (this.isStrictLiveMode()) {
        throw new Error(
          `Live embedding generation failed (${err.message}). Refusing to silently substitute synthetic embeddings in live mode.`
        );
      }
      this.lastProvenance = this.fallback.getProvenance();
      return this.fallback.generateEmbedding(text);
    }
  }

  async generateBatchEmbeddings(texts: string[]): Promise<number[][]> {
    const env = getServerEnv();
    if (env.OPENROUTER_API_KEY && !env.OPENROUTER_API_KEY.includes("placeholder") && !env.GEMINI_API_KEY) {
      const vecs = await this.openRouterProvider.generateBatchEmbeddings(texts);
      this.lastProvenance = this.openRouterProvider.getProvenance();
      return vecs;
    }
    return Promise.all(texts.map((t) => this.generateEmbedding(t)));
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

// Export singleton default embedding service
export const defaultEmbeddingProvider: EmbeddingProvider = new GeminiEmbeddingProvider();
