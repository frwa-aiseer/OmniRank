/**
 * OR-P08 — OmniRouter Types
 *
 * Applications request task codes + quality/cost constraints.
 * Never reference model names, provider names, or API keys in app code.
 * Provider-specific logic stays inside OmniRouter only.
 */

export type AiTaskCode =
  | 'brand_extraction'
  | 'classification'
  | 'keyword_clustering'
  | 'research_synthesis'
  | 'content_brief'
  | 'article_draft'
  | 'block_rewrite'
  | 'fact_check'
  | 'seo_audit'
  | 'geo_audit'
  | 'brand_audit'
  | 'evidence_check'
  | 'embedding'
  | 'BRAND_EXTRACTION'
  | 'CLASSIFICATION'
  | 'KEYWORD_CLUSTERING'
  | 'RESEARCH_SYNTHESIS'
  | 'CONTENT_BRIEF_ASSIST'
  | 'ARTICLE_DRAFT'
  | 'BLOCK_REWRITE'
  | 'FACT_CHECK'
  | 'SEO_REVIEW'
  | 'GEO_REVIEW'
  | 'BRAND_REVIEW'
  | 'EVIDENCE_CHECK';

export type QualityTier = 'economy' | 'balanced' | 'quality';

export interface RouterPrivacyPolicy {
  /** Require Zero Data Retention (ZDR) endpoints on OpenRouter (defaults to true in Alpha) */
  requireZdr?: boolean;
  /** OpenRouter data_collection directive ('deny' prevents provider training/logging) */
  dataCollection?: 'deny' | 'allow';
}

export interface RouterRequest {
  /** Task code — the only thing app code specifies */
  taskCode: AiTaskCode;
  /** Cost/quality constraint. Defaults to task default if omitted. */
  quality?: QualityTier;
  /** System prompt. Must NOT contain provider hints or secret keys. */
  systemPrompt: string;
  /** User prompt / request content */
  userPrompt: string;
  /** If true, response is a structured JSON object */
  structuredOutput?: boolean;
  /** JSON schema for structured output validation */
  outputSchema?: Record<string, unknown>;
  /** Explicit opt-in authorization for bounded paid model fallback (defaults to false) */
  allowPaidFallback?: boolean;
  /** Optional validated OpenRouter model ID selected by user or orchestration step */
  preferredModelId?: string;
  /** Explicit cost mode guardrail */
  costMode?: 'free_only' | 'economy_within_budget' | 'quality_within_budget';
  /** Maximum estimated cost USD allowed for this single request when paid fallback is authorized */
  maxCostUsd?: number;
  /** Privacy / ZDR routing enforcement (defaults to strict ZDR in Alpha) */
  privacy?: RouterPrivacyPolicy;
  /** Optional OpenRouter native subagent worker model ID (`openrouter:subagent` tool) */
  subagentModelId?: string;
  /** Optional OpenRouter response_healing plugin toggle for structured JSON resilience */
  enableResponseHealing?: boolean;
  /** Estimated multiplier for parent + worker + server-tool budget bounding */
  expectedToolCallsCount?: number;
  /** Override timeout in ms */
  timeoutMs?: number;
  /** Context references for cost tracking */
  context?: {
    organizationId?: string;
    brandId?: string;
    articleId?: string;
    researchProjectId?: string;
    briefId?: string;
    userId?: string;
  };
}

export interface RouterAttemptRecord {
  attemptNumber: number;
  provider: 'openrouter' | 'gemini' | 'local';
  modelId: string;
  actualModel?: string;
  isFallback: boolean;
  isPaidRoute?: boolean;
  zdrEnforced?: boolean;
  budgetReservationId?: string;
  providerRequestId?: string;
  success: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  latencyMs: number;
  costUsd: number;
  error?: string;
}

export interface RouterResponse {
  success: boolean;
  text?: string;
  structured?: Record<string, unknown>;
  inputTokens: number;
  outputTokens: number;
  cacheTokens?: number;
  latencyMs: number;
  costUsd?: number;
  provider?: 'openrouter' | 'gemini' | 'local';
  modelUsed: string;   // display name only — not an API key
  taskCode: AiTaskCode;
  taskRunId?: string;
  zdrEnforced?: boolean;
  providerRequestId?: string;
  toolCalls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }>;
  subagentDelegated?: boolean;
  attempts?: RouterAttemptRecord[];
  error?: string;
}

export interface AiModel {
  id: string;
  provider: 'openrouter' | 'gemini' | 'openai' | 'anthropic' | 'local';
  modelId: string;
  displayName: string;
  qualityTier: QualityTier;
  contextWindow: number;
  maxOutputTokens: number;
  supportsStructuredOutput: boolean;
  costPer1kInputTokens: number;
  costPer1kOutputTokens: number;
}

export interface RoutingPolicy {
  taskCode: AiTaskCode;
  qualityTier: QualityTier;
  primaryModel: AiModel;
  fallbackModel?: AiModel;
  timeoutMs: number;
  maxRetries: number;
}
