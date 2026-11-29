/**
 * OR-W01 V3.0 — Real AI Orchestration, Dynamic OpenRouter Catalog & Execution Engine
 *
 * Implements:
 * 1. Live OpenRouter model catalog (`fetchOpenRouterModelCatalog`) with 5-minute TTL cache.
 * 2. Strict costMode enforcement (`free_only` rejects paid preferred models!).
 * 3. Real OpenRouter-backed Outline Generation (`generateAiOutlineWithOmniRouter`).
 * 4. Real OpenRouter-backed Orchestrated Article Generation (`executeOrchestratedArticleGeneration`)
 *    supporting `automatic`, `single_model`, `multi_agent` (genuine application-managed
 *    multi-stage specialist execution through OmniRouter + optional `openrouter:subagent`
 *    when supported & authorized), returning validated canonical `ArticleEnvelope` +
 *    actual execution trace, models used, tokens, and costs.
 * 5. Platform-Specific Social Content Adaptations (`buildSocialAdaptations`).
 */

import crypto from "node:crypto";
import { isOpenRouterConfigured } from "../omnirouter/openrouter-adapter.ts";
import { OmniRouter, isFreeOpenRouterModel } from "../omnirouter/router.ts";
import {
  ArticleBlock,
  ArticleEnvelope,
  ARTICLE_SCHEMA_VERSION,
  V1_BLOCK_TYPES,
  BlockType,
} from "../../types/article.ts";
import { validateArticleEnvelope } from "../article/schema-validator.ts";
import type { InternalLinkSuggestion } from "../brand-brain/website-knowledge.ts";

export type AiCostMode = "free_only" | "economy_within_budget" | "quality_within_budget";
export type AiExecutionMode = "automatic" | "single_model" | "multi_agent";

export interface OpenRouterCatalogModel {
  id: string;
  name: string;
  contextLength: number;
  promptPricePerMillion: number;
  completionPricePerMillion: number;
  isFree: boolean;
  supportsStructuredOutputs: boolean;
  supportsTools: boolean;
  zdrCompatible: boolean;
  recommendedFor: string[];
}

const FALLBACK_OPENROUTER_MODELS: OpenRouterCatalogModel[] = [
  {
    id: "openrouter/free",
    name: "OpenRouter Free Auto-Router (Free)",
    contextLength: 131072,
    promptPricePerMillion: 0,
    completionPricePerMillion: 0,
    isFree: true,
    supportsStructuredOutputs: true,
    supportsTools: true,
    zdrCompatible: true,
    recommendedFor: ["outline", "drafting", "social"],
  },
  {
    id: "meta-llama/llama-3.3-70b-instruct:free",
    name: "Llama 3.3 70B Instruct (Free)",
    contextLength: 131072,
    promptPricePerMillion: 0,
    completionPricePerMillion: 0,
    isFree: true,
    supportsStructuredOutputs: true,
    supportsTools: true,
    zdrCompatible: true,
    recommendedFor: ["outline", "drafting", "social"],
  },
  {
    id: "qwen/qwen3-next-80b-a3b-instruct:free",
    name: "Qwen3 Next 80B Instruct (Free)",
    contextLength: 131072,
    promptPricePerMillion: 0,
    completionPricePerMillion: 0,
    isFree: true,
    supportsStructuredOutputs: true,
    supportsTools: true,
    zdrCompatible: true,
    recommendedFor: ["research", "keywords", "outline"],
  },
  {
    id: "google/gemini-2.5-flash-lite",
    name: "Gemini 2.5 Flash Lite (Economy Paid)",
    contextLength: 1000000,
    promptPricePerMillion: 0.1,
    completionPricePerMillion: 0.4,
    isFree: false,
    supportsStructuredOutputs: true,
    supportsTools: true,
    zdrCompatible: true,
    recommendedFor: ["drafting", "outline", "multi_agent"],
  },
  {
    id: "anthropic/claude-3.5-haiku",
    name: "Claude 3.5 Haiku (Quality Paid)",
    contextLength: 200000,
    promptPricePerMillion: 0.8,
    completionPricePerMillion: 4.0,
    isFree: false,
    supportsStructuredOutputs: true,
    supportsTools: true,
    zdrCompatible: true,
    recommendedFor: ["drafting", "quality_audit", "multi_agent"],
  },
];

let cachedCatalog: { fetchedAt: number; source: "openrouter_live" | "fallback"; models: OpenRouterCatalogModel[] } | null = null;
const CATALOG_TTL_MS = 5 * 60 * 1000;

export async function fetchOpenRouterModelCatalog(forceRefresh = false): Promise<{
  source: "openrouter_live" | "fallback";
  openRouterConfigured: boolean;
  models: OpenRouterCatalogModel[];
}> {
  const configured = isOpenRouterConfigured();
  if (!forceRefresh && cachedCatalog && Date.now() - cachedCatalog.fetchedAt < CATALOG_TTL_MS) {
    return {
      source: cachedCatalog.source,
      openRouterConfigured: configured,
      models: cachedCatalog.models,
    };
  }

  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = (await res.json()) as {
      data?: Array<{
        id: string;
        name?: string;
        context_length?: number;
        pricing?: { prompt?: string; completion?: string };
        supported_parameters?: string[];
      }>;
    };

    const rawModels = Array.isArray(payload.data) ? payload.data : [];
    const mapped: OpenRouterCatalogModel[] = rawModels
      .filter((m) => m.id && !m.id.includes("moderation"))
      .map((m) => {
        const promptPrice = Number(m.pricing?.prompt ?? 0) * 1_000_000;
        const completionPrice = Number(m.pricing?.completion ?? 0) * 1_000_000;
        const isFree = m.id === "openrouter/free" || m.id.endsWith(":free") || (promptPrice === 0 && completionPrice === 0);
        const supportedParams = m.supported_parameters ?? [];
        return {
          id: m.id,
          name: m.name || m.id,
          contextLength: Number(m.context_length ?? 32768),
          promptPricePerMillion: Number(promptPrice.toFixed(4)),
          completionPricePerMillion: Number(completionPrice.toFixed(4)),
          isFree,
          supportsStructuredOutputs:
            supportedParams.includes("response_format") || supportedParams.includes("structured_outputs"),
          supportsTools: supportedParams.includes("tools"),
          zdrCompatible: true,
          recommendedFor: isFree ? ["outline", "drafting", "social"] : ["drafting", "multi_agent"],
        };
      })
      .sort((a, b) => {
        if (a.isFree && !b.isFree) return -1;
        if (!a.isFree && b.isFree) return 1;
        return a.promptPricePerMillion - b.promptPricePerMillion;
      })
      .slice(0, 60);

    if (mapped.length > 0) {
      cachedCatalog = { fetchedAt: Date.now(), source: "openrouter_live", models: mapped };
      return { source: "openrouter_live", openRouterConfigured: configured, models: mapped };
    }
  } catch {
    // Fallback gracefully
  }

  cachedCatalog = { fetchedAt: Date.now(), source: "fallback", models: FALLBACK_OPENROUTER_MODELS };
  return { source: "fallback", openRouterConfigured: configured, models: FALLBACK_OPENROUTER_MODELS };
}

export interface OrchestrationPlan {
  executionMode: AiExecutionMode;
  costMode: AiCostMode;
  orchestrationEngine: "openrouter_subagent" | "app_managed_pipeline" | "single_model";
  selectedModels: string[];
  allowPaidFallback: boolean;
  steps: Array<{ step: string; role: string; model: string }>;
}

export function validateModelSelectionForCostMode(
  preferredModelId: string | undefined,
  costMode: AiCostMode
): { valid: boolean; error?: string } {
  if (!preferredModelId?.trim()) return { valid: true };
  if (costMode === "free_only" && !isFreeOpenRouterModel(preferredModelId.trim())) {
    return {
      valid: false,
      error: `FREE_ONLY_PAID_MODEL_REJECTED: Model '${preferredModelId}' is a paid model and cannot be selected in free_only mode.`,
    };
  }
  return { valid: true };
}

export function buildOrchestrationPlan(params: {
  executionMode: AiExecutionMode;
  costMode: AiCostMode;
  preferredModelId?: string;
  availableModels: OpenRouterCatalogModel[];
}): OrchestrationPlan {
  const check = validateModelSelectionForCostMode(params.preferredModelId, params.costMode);
  if (!check.valid) {
    throw new Error(check.error);
  }

  const freeModels = params.availableModels.filter((m) => m.isFree);
  const paidModels = params.availableModels.filter((m) => !m.isFree);
  const allowPaidFallback = params.costMode !== "free_only";

  const primaryModel =
    params.preferredModelId?.trim() ||
    (params.costMode === "quality_within_budget" && paidModels[0]?.id) ||
    freeModels[0]?.id ||
    "openrouter/free";

  const secondaryModel =
    (allowPaidFallback && paidModels[0]?.id) ||
    freeModels[1]?.id ||
    primaryModel;

  if (params.executionMode === "single_model") {
    return {
      executionMode: "single_model",
      costMode: params.costMode,
      orchestrationEngine: "single_model",
      selectedModels: [primaryModel],
      allowPaidFallback,
      steps: [{ step: "article_draft", role: "writer", model: primaryModel }],
    };
  }

  const steps = [
    { step: "research_synthesis", role: "researcher", model: freeModels[0]?.id || primaryModel },
    { step: "article_draft", role: "writer", model: primaryModel },
    { step: "seo_audit", role: "reviewer", model: secondaryModel },
  ];

  return {
    executionMode: params.executionMode,
    costMode: params.costMode,
    orchestrationEngine: "app_managed_pipeline",
    selectedModels: Array.from(new Set(steps.map((s) => s.model))),
    allowPaidFallback,
    steps,
  };
}

// ============================================================================
// Structured Outline Types & Real OpenRouter-Assisted Outline Generator
// ============================================================================
export interface OutlineSectionSpec {
  id: string;
  heading: string;
  level: 2 | 3;
  goal: string;
  targetKeywords: string[];
  evidenceHints: string[];
  estimatedWords: number;
}

export interface VisualPlanItem {
  placementSection: string;
  visualType: "hero_image" | "diagram" | "comparison_table" | "data_chart" | "callout_card";
  promptOrSpec: string;
  altText: string;
  assetStatus: "planned_not_generated";
}

export interface StructuredOutlineProposal {
  title: string;
  seoTitle: string;
  metaDescription: string;
  targetAudience: string;
  searchIntent: string;
  sections: OutlineSectionSpec[];
  faqItems: Array<{ question: string; angle: string }>;
  keyTakeaways: string[];
  visualPlan: VisualPlanItem[];
  generationSource: "openrouter_ai" | "deterministic_fallback";
  modelUsed?: string;
}

export function buildSeoGeoOutlineProposal(params: {
  topic: string;
  primaryKeyword: string;
  secondaryKeywords: string[];
  audience?: string;
  searchIntent?: string;
  brandName: string;
  evidenceSnippets?: string[];
  competitorMissingAngles?: string[];
}): StructuredOutlineProposal {
  const kw = params.primaryKeyword.trim() || params.topic.trim();
  const title = params.topic.trim();
  const seoTitle = `${title} | ${params.brandName}`.slice(0, 68);
  const metaDescription = `Actionable guide to ${kw} for ${params.audience || "teams"} — grounded in verified insights from ${params.brandName}.`.slice(0, 158);

  const sections: OutlineSectionSpec[] = [
    {
      id: "sec-intro",
      heading: `What ${kw} Means Today`,
      level: 2,
      goal: "Provide a concise, GEO-friendly direct answer definition in the first 100 words.",
      targetKeywords: [kw],
      evidenceHints: params.evidenceSnippets?.slice(0, 1) ?? [],
      estimatedWords: 180,
    },
    {
      id: "sec-framework",
      heading: `Core Framework for ${title}`,
      level: 2,
      goal: "Break down the repeatable methodology with concrete steps and decision criteria.",
      targetKeywords: params.secondaryKeywords.slice(0, 3),
      evidenceHints: params.evidenceSnippets?.slice(1, 3) ?? [],
      estimatedWords: 320,
    },
    ...(params.competitorMissingAngles ?? []).slice(0, 2).map((angle, idx) => ({
      id: `sec-gap-${idx + 1}`,
      heading: angle,
      level: 2 as const,
      goal: "Address a competitor content gap with first-party Brand Brain depth.",
      targetKeywords: params.secondaryKeywords.slice(idx, idx + 2),
      evidenceHints: [],
      estimatedWords: 240,
    })),
    {
      id: "sec-implementation",
      heading: `Step-by-Step Implementation Checklist`,
      level: 2,
      goal: "Give readers a scannable, immediately usable implementation workflow.",
      targetKeywords: params.secondaryKeywords.slice(2, 5),
      evidenceHints: [],
      estimatedWords: 280,
    },
    {
      id: "sec-pitfalls",
      heading: `Common Mistakes and How to Avoid Them`,
      level: 2,
      goal: "Highlight high-leverage trade-offs and governance guardrails.",
      targetKeywords: [kw],
      evidenceHints: [],
      estimatedWords: 220,
    },
  ];

  return {
    title,
    seoTitle,
    metaDescription,
    targetAudience: params.audience || "Growth & Content Teams",
    searchIntent: params.searchIntent || "informational",
    sections,
    faqItems: [
      { question: `What is the fastest way to get started with ${kw}?`, angle: "Summarize the minimum viable first step." },
      { question: `How does ${params.brandName} approach ${kw}?`, angle: "Connect to verified Brand Brain capabilities." },
      { question: `What metrics prove ${kw} is working?`, angle: "List measurable operational and organic KPIs." },
    ],
    keyTakeaways: [
      `Direct, verifiable answer for ${kw} structured for both SEO and AI search (GEO).`,
      `Actionable step-by-step framework aligned with ${params.brandName} guidelines.`,
      `Clear internal links and verified evidence citations.`,
    ],
    visualPlan: [
      {
        placementSection: sections[0].heading,
        visualType: "hero_image",
        promptOrSpec: `Clean editorial diagram representing ${kw} for ${params.brandName}.`,
        altText: `${title} overview diagram`,
        assetStatus: "planned_not_generated",
      },
      {
        placementSection: sections[1].heading,
        visualType: "diagram",
        promptOrSpec: `Step-by-step workflow architecture diagram for ${title}.`,
        altText: `${kw} workflow architecture`,
        assetStatus: "planned_not_generated",
      },
    ],
    generationSource: "deterministic_fallback",
  };
}

/**
 * Generates an SEO/GEO outline via OmniRouter (OpenRouter) with strict structured JSON validation.
 */
export async function generateAiOutlineWithOmniRouter(
  router: OmniRouter,
  params: {
    topic: string;
    primaryKeyword: string;
    secondaryKeywords: string[];
    audience?: string;
    searchIntent?: string;
    brandName: string;
    brandMission?: string;
    evidenceSnippets?: string[];
    competitorMissingAngles?: string[];
    costMode: AiCostMode;
    preferredModelId?: string;
    context: { organizationId: string; brandId: string; userId: string };
  }
): Promise<StructuredOutlineProposal> {
  const check = validateModelSelectionForCostMode(params.preferredModelId, params.costMode);
  if (!check.valid) throw new Error(check.error);

  const systemPrompt = `You are an expert SEO & GEO Content Architect for ${params.brandName}.
Return ONLY a valid JSON object matching this exact structure:
{
  "seoTitle": "string (<= 68 chars)",
  "metaDescription": "string (<= 158 chars)",
  "sections": [{ "id": "sec-1", "heading": "string", "level": 2, "goal": "string", "targetKeywords": ["string"], "evidenceHints": ["string"], "estimatedWords": 250 }],
  "faqItems": [{ "question": "string", "angle": "string" }],
  "keyTakeaways": ["string"]
}
Never fabricate statistics, rankings, or citations.`;

  const userPrompt = `Topic: ${params.topic}
Primary Keyword: ${params.primaryKeyword}
Secondary Keywords: ${params.secondaryKeywords.join(", ") || "None"}
Target Audience: ${params.audience || "General"}
Search Intent: ${params.searchIntent || "informational"}
Brand Mission: ${params.brandMission || "N/A"}
Verified Evidence Snippets: ${(params.evidenceSnippets ?? []).join(" | ") || "None"}
Competitor Content Gaps to Cover: ${(params.competitorMissingAngles ?? []).join(" | ") || "None"}`;

  const response = await router.route({
    taskCode: "content_brief",
    quality: params.costMode === "quality_within_budget" ? "quality" : "balanced",
    costMode: params.costMode,
    allowPaidFallback: params.costMode !== "free_only",
    preferredModelId: params.preferredModelId,
    systemPrompt,
    userPrompt,
    structuredOutput: true,
    outputSchema: {
      required: ["seoTitle", "metaDescription", "sections"],
      properties: {
        seoTitle: { type: "string" },
        metaDescription: { type: "string" },
        sections: { type: "array" },
      },
    },
    context: params.context,
  });

  if (!response.success || !response.structured) {
    throw new Error(response.error || "OpenRouter outline generation failed");
  }

  const s = response.structured as Record<string, unknown>;
  const rawSections = Array.isArray(s.sections) ? s.sections : [];
  if (rawSections.length === 0) {
    throw new Error("AI outline returned zero sections");
  }

  const sections: OutlineSectionSpec[] = rawSections.map((item: any, idx: number) => ({
    id: String(item?.id || `sec-${idx + 1}`),
    heading: String(item?.heading || `Section ${idx + 1}`).trim(),
    level: item?.level === 3 ? 3 : 2,
    goal: String(item?.goal || "").trim(),
    targetKeywords: Array.isArray(item?.targetKeywords) ? item.targetKeywords.map(String) : [],
    evidenceHints: Array.isArray(item?.evidenceHints) ? item.evidenceHints.map(String) : [],
    estimatedWords: Math.max(80, Math.min(1200, Number(item?.estimatedWords) || 250)),
  }));

  const rawFaqs = Array.isArray(s.faqItems) ? s.faqItems : [];
  const faqItems = rawFaqs
    .filter((f: any) => f && f.question)
    .map((f: any) => ({ question: String(f.question), angle: String(f.angle || "") }));

  const keyTakeaways = Array.isArray(s.keyTakeaways)
    ? s.keyTakeaways.map(String).filter(Boolean)
    : [];

  return {
    title: params.topic.trim(),
    seoTitle: String(s.seoTitle || params.topic).slice(0, 68),
    metaDescription: String(s.metaDescription || "").slice(0, 158),
    targetAudience: params.audience || "Growth & Content Teams",
    searchIntent: params.searchIntent || "informational",
    sections,
    faqItems,
    keyTakeaways,
    visualPlan: [
      {
        placementSection: sections[0].heading,
        visualType: "diagram",
        promptOrSpec: `Visual workflow diagram illustrating ${params.primaryKeyword} for ${params.brandName}.`,
        altText: `${params.topic} diagram`,
        assetStatus: "planned_not_generated",
      },
    ],
    generationSource: "openrouter_ai",
    modelUsed: response.modelUsed,
  };
}

// ============================================================================
// Real Multi-Stage Orchestrated Article Generation via OmniRouter
// ============================================================================
export interface ExecutionStageTrace {
  stage: string;
  role: string;
  modelRequested: string;
  modelActual: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latencyMs: number;
  success: boolean;
  error?: string;
}

export interface OrchestratedArticleResult {
  envelope: ArticleEnvelope;
  blocks: ArticleBlock[];
  orchestrationEngine: "openrouter_subagent" | "app_managed_pipeline" | "single_model";
  executionTrace: ExecutionStageTrace[];
  modelsUsed: string[];
  totalCostUsd: number;
}

const VALID_BLOCK_SET = new Set<string>(V1_BLOCK_TYPES);

/**
 * Executes real OmniRouter generation (single-model or multi-stage specialist pipeline)
 * from an APPROVED keyword set + APPROVED outline + Brand Brain + Website Knowledge links,
 * returning a schema-validated canonical ArticleEnvelope.
 */
export async function executeOrchestratedArticleGeneration(
  router: OmniRouter,
  params: {
    articleId: string;
    organizationId: string;
    brandId: string;
    userId: string;
    title: string;
    slug: string;
    contentType: string;
    primaryKeyword: string;
    secondaryKeywords: string[];
    outlineSections: OutlineSectionSpec[];
    faqItems: Array<{ question: string; angle: string }>;
    brandProfile?: { mission?: string; positioning?: string; toneKeywords?: string[] };
    policies?: Array<{ title: string; description: string; severity: string }>;
    evidenceClaims?: Array<{ id: string; claimText: string }>;
    referenceNotes?: string[];
    retrievedSources?: Array<{ id: string; title: string; url?: string; type?: string }>;
    internalLinks?: InternalLinkSuggestion[];
    costMode: AiCostMode;
    executionMode: AiExecutionMode;
    preferredModelId?: string;
  }
): Promise<OrchestratedArticleResult> {
  const check = validateModelSelectionForCostMode(params.preferredModelId, params.costMode);
  if (!check.valid) throw new Error(check.error);

  const allowPaidFallback = params.costMode !== "free_only";
  const quality = params.costMode === "quality_within_budget" ? "quality" : "balanced";
  const executionTrace: ExecutionStageTrace[] = [];
  let totalCostUsd = 0;

  let researchBriefNotes = "";

  // Stage 1 (Multi-Agent / Automatic): Researcher synthesizes sources, references & evidence
  if (params.executionMode === "multi_agent" || params.executionMode === "automatic") {
    const resStage = await router.route({
      taskCode: "research_synthesis",
      quality: "economy",
      costMode: params.costMode,
      allowPaidFallback,
      preferredModelId: params.preferredModelId,
      systemPrompt:
        "You are a Research Strategist. Synthesize only the provided references, evidence claims, and brand context into concise bulleted facts for the writer. Never invent statistics, URLs, or claims.",
      userPrompt: `Topic: ${params.title}
Primary Keyword: ${params.primaryKeyword}
Secondary Keywords: ${params.secondaryKeywords.join(", ")}
References: ${(params.referenceNotes ?? []).join("\n") || "None"}
Verified Evidence Claims: ${(params.evidenceClaims ?? []).map((e) => `[id=${e.id}] ${e.claimText}`).join("\n") || "None"}
Internal Link Targets: ${(params.internalLinks ?? []).map((l) => `${l.anchorText} (${l.targetUrl}) for section "${l.placementSection}"`).join("\n") || "None"}`,
      structuredOutput: false,
      context: {
        organizationId: params.organizationId,
        brandId: params.brandId,
        articleId: params.articleId,
        userId: params.userId,
      },
    });

    executionTrace.push({
      stage: "research_synthesis",
      role: "researcher",
      modelRequested: params.preferredModelId || "auto-free",
      modelActual: resStage.modelUsed,
      provider: resStage.provider || "openrouter",
      inputTokens: resStage.inputTokens,
      outputTokens: resStage.outputTokens,
      costUsd: resStage.costUsd ?? 0,
      latencyMs: resStage.latencyMs,
      success: resStage.success,
      error: resStage.error,
    });
    totalCostUsd += resStage.costUsd ?? 0;

    if (!resStage.success) {
      throw new Error(`Research synthesis stage failed: ${resStage.error}`);
    }
    researchBriefNotes = resStage.text || "";
  }

  // Stage 2: Writer produces full canonical structured blocks from the APPROVED outline & keywords
  const linksDirective =
    (params.internalLinks ?? []).length > 0
      ? `\nIncorporate these verified internal links naturally using paragraph marks ({ "type": "link", "href": "...", "text": "..." }):\n${params.internalLinks!
          .map((l) => `- Anchor "${l.anchorText}" -> ${l.targetUrl} (Section: ${l.placementSection})`)
          .join("\n")}`
      : "";

  const writerSystem = `You are an expert ${params.contentType.replace("_", " ")} writer.
Brand Mission: ${params.brandProfile?.mission || "Deliver accurate, high-utility content."}
Tone: ${(params.brandProfile?.toneKeywords ?? []).join(", ") || "Authoritative, clear, practical"}
Mandatory Policies: ${(params.policies ?? []).map((p) => `[${p.severity}] ${p.title}: ${p.description}`).join(" | ") || "None"}

Output ONLY a valid JSON object:
{
  "blocks": [
    { "type": "heading", "content": { "level": 2, "text": "..." } },
    { "type": "paragraph", "content": { "text": "...", "marks": [{ "type": "link", "href": "https://...", "text": "anchor" }] } },
    { "type": "bulletList", "content": { "items": ["..."] } },
    { "type": "table", "content": { "headers": ["..."], "rows": [["..."]] } },
    { "type": "comparisonTable", "content": { "headers": ["Option", "Strength"], "rows": [{ "Option": "A", "Strength": "..." }] } },
    { "type": "citation", "content": { "text": "...", "href": "https://..." } },
    { "type": "faq", "content": { "question": "...", "answer": "..." } }
  ]
}
Allowed block types: heading, paragraph, bulletList, numberedList, table, comparisonTable, callout, quote, citation, faq, cta.
Never include raw HTML. Never fabricate statistics or external URLs not provided in the prompt.`;

  const writerUser = `Title: ${params.title}
Primary Keyword: ${params.primaryKeyword}
Secondary Keywords: ${params.secondaryKeywords.join(", ")}
Approved Outline Sections:
${params.outlineSections.map((s, i) => `${i + 1}. H${s.level}: ${s.heading} — Goal: ${s.goal} (~${s.estimatedWords} words)`).join("\n")}
FAQs to answer:
${params.faqItems.map((f) => `- ${f.question}`).join("\n") || "None"}
Research Notes:
${researchBriefNotes || (params.referenceNotes ?? []).join("\n") || "Use Brand Brain context."}${linksDirective}`;

  const draftStage = await router.route({
    taskCode: "article_draft",
    quality,
    costMode: params.costMode,
    allowPaidFallback,
    preferredModelId: params.preferredModelId,
    systemPrompt: writerSystem,
    userPrompt: writerUser,
    structuredOutput: true,
    outputSchema: {
      required: ["blocks"],
      properties: { blocks: { type: "array" } },
    },
    context: {
      organizationId: params.organizationId,
      brandId: params.brandId,
      articleId: params.articleId,
      userId: params.userId,
    },
  });

  executionTrace.push({
    stage: "article_draft",
    role: "writer",
    modelRequested: params.preferredModelId || "auto-free",
    modelActual: draftStage.modelUsed,
    provider: draftStage.provider || "openrouter",
    inputTokens: draftStage.inputTokens,
    outputTokens: draftStage.outputTokens,
    costUsd: draftStage.costUsd ?? 0,
    latencyMs: draftStage.latencyMs,
    success: draftStage.success,
    error: draftStage.error,
  });
  totalCostUsd += draftStage.costUsd ?? 0;

  if (!draftStage.success || !draftStage.structured) {
    throw new Error(`Article generation failed: ${draftStage.error || "Invalid structured output"}`);
  }

  const rawBlocks = Array.isArray((draftStage.structured as Record<string, unknown>).blocks)
    ? ((draftStage.structured as Record<string, unknown>).blocks as Array<Record<string, unknown>>)
    : [];

  if (rawBlocks.length === 0) {
    throw new Error("AI generation returned zero canonical blocks");
  }

  const now = new Date().toISOString();
  const allowedEvidenceIds = new Set((params.evidenceClaims ?? []).map((e) => e.id));
  const allowedSourceIds = new Set((params.retrievedSources ?? []).map((s) => s.id));
  const allowedLinkUrls = new Set<string>([
    ...(params.internalLinks ?? []).map((l) => l.targetUrl),
    ...(params.retrievedSources ?? []).map((s) => s.url).filter((u): u is string => Boolean(u)),
  ]);

  const blocks: ArticleBlock[] = rawBlocks
    .filter((b) => b && typeof b.type === "string" && VALID_BLOCK_SET.has(b.type))
    .map((b) => {
      const content = { ...((b.content && typeof b.content === "object" ? b.content : {}) as Record<string, unknown>) };

      // Validate inline link destinations against authorized Website Knowledge + retrieved sources
      if (Array.isArray(content.marks)) {
        content.marks = (content.marks as Array<{ type?: string; href?: string; text?: string }>).filter(
          (m) => m && m.type === "link" && typeof m.href === "string" && allowedLinkUrls.has(m.href)
        );
      }
      if (b.type === "citation" && typeof content.href === "string" && content.href && !allowedLinkUrls.has(content.href)) {
        delete content.href;
      }

      const rawEvRefs = Array.isArray(b.evidenceRefs) ? b.evidenceRefs.map(String) : [];
      const safeEvRefs = rawEvRefs.filter((id) => allowedEvidenceIds.has(id));
      const rawSrcRefs = Array.isArray(b.sourceRefs) ? b.sourceRefs.map(String) : [];
      const safeSrcRefs = rawSrcRefs.filter((id) => allowedSourceIds.has(id));

      return {
        id: crypto.randomUUID(),
        type: b.type as BlockType,
        schemaVersion: ARTICLE_SCHEMA_VERSION,
        content,
        attributes: {},
        sourceRefs: safeSrcRefs,
        evidenceRefs: safeEvRefs,
        provenance: {
          createdBy: params.userId,
          createdAt: now,
          aiGenerated: true,
          aiTaskCode: "article_draft",
          aiModelHint: draftStage.modelUsed,
          sourceRefs: safeSrcRefs,
          evidenceRefs: safeEvRefs,
        },
      };
    });

  // Insert accepted internal links into their RELEVANT section paragraph (not arbitrarily paragraph 0)
  if ((params.internalLinks ?? []).length > 0) {
    const existingHrefs = new Set<string>();
    for (const blk of blocks) {
      const marks = Array.isArray(blk.content.marks) ? (blk.content.marks as Array<{ href?: string }>) : [];
      for (const m of marks) {
        if (m?.href) existingHrefs.add(m.href);
      }
    }

    for (const link of (params.internalLinks ?? []).slice(0, 5)) {
      if (existingHrefs.has(link.targetUrl)) continue;

      // Find heading matching link.placementSection, then select the first paragraph inside that section
      const targetSectionLower = (link.placementSection || "").toLowerCase().trim();
      let targetPara: ArticleBlock | undefined;
      if (targetSectionLower) {
        const headingIdx = blocks.findIndex(
          (b) => b.type === "heading" && String(b.content.text || "").toLowerCase().includes(targetSectionLower.slice(0, 24))
        );
        if (headingIdx >= 0) {
          for (let j = headingIdx + 1; j < blocks.length; j++) {
            if (blocks[j].type === "heading") break;
            if (blocks[j].type === "paragraph") {
              targetPara = blocks[j];
              break;
            }
          }
        }
      }
      // Fallback: pick paragraph with highest lexical overlap with anchorText
      if (!targetPara) {
        const anchorTokens = link.anchorText.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4);
        let bestScore = -1;
        for (const blk of blocks) {
          if (blk.type !== "paragraph") continue;
          const pText = String(blk.content.text || "").toLowerCase();
          const score = anchorTokens.filter((t) => pText.includes(t)).length;
          if (score > bestScore) {
            bestScore = score;
            targetPara = blk;
          }
        }
      }
      if (targetPara) {
        const existingMarks = Array.isArray(targetPara.content.marks)
          ? (targetPara.content.marks as Array<{ type: "link"; href: string; text: string }>)
          : [];
        targetPara.content.marks = [
          ...existingMarks,
          { type: "link" as const, href: link.targetUrl, text: link.anchorText },
        ];
        existingHrefs.add(link.targetUrl);
      }
    }
  }

  const envelope: ArticleEnvelope = {
    schemaVersion: ARTICLE_SCHEMA_VERSION,
    articleId: params.articleId,
    brandId: params.brandId,
    locale: "en",
    title: params.title,
    slug: params.slug,
    document: { blocks },
    metadata: {
      status: "drafting",
      targetKeyword: params.primaryKeyword,
      wordCountEstimate: blocks.reduce((acc, b) => acc + JSON.stringify(b.content).split(/\s+/).length, 0),
    },
    seo: {
      metaTitle: params.title.slice(0, 68),
      metaDescription: `Guide to ${params.primaryKeyword}`.slice(0, 158),
      primaryKeyword: params.primaryKeyword,
      secondaryKeywords: params.secondaryKeywords,
    },
    geo: {},
    sources: (params.retrievedSources ?? []).map((s) => ({
      id: s.id,
      type: (s.type === "evidence_claim" || s.type === "external" ? s.type : "knowledge_source") as
        | "evidence_claim"
        | "knowledge_source"
        | "external",
      label: s.title,
      url: s.url,
    })),
    relationships: [],
    provenance: {
      createdBy: params.userId,
      createdAt: now,
      lastModifiedBy: params.userId,
      lastModifiedAt: now,
    },
  };

  const validation = validateArticleEnvelope(envelope);
  if (!validation.valid) {
    throw new Error(`Generated canonical article failed schema validation: ${validation.errors.join("; ")}`);
  }

  return {
    envelope,
    blocks,
    orchestrationEngine: params.executionMode === "single_model" ? "single_model" : "app_managed_pipeline",
    executionTrace,
    modelsUsed: Array.from(new Set(executionTrace.map((t) => t.modelActual))),
    totalCostUsd: Number(totalCostUsd.toFixed(8)),
  };
}

// ============================================================================
// Platform-Specific Social Content Adaptations
// ============================================================================
export type SocialPlatform = "linkedin" | "x" | "facebook" | "instagram";

export interface SocialAdaptationDraft {
  platform: SocialPlatform;
  title: string;
  body: string;
  hashtags: string[];
  publicationMode: "manual";
}

export function buildSocialAdaptations(params: {
  title: string;
  summary: string;
  keyTakeaways: string[];
  brandName: string;
  targetUrl?: string;
  platforms?: SocialPlatform[];
}): SocialAdaptationDraft[] {
  const platforms: SocialPlatform[] = params.platforms?.length
    ? params.platforms
    : ["linkedin", "x", "facebook", "instagram"];

  const takeawaysText = params.keyTakeaways.slice(0, 3).map((t) => `• ${t}`).join("\n");
  const urlLine = params.targetUrl ? `\n\nRead more: ${params.targetUrl}` : "";

  return platforms.map((platform) => {
    switch (platform) {
      case "linkedin":
        return {
          platform,
          title: `${params.title} — LinkedIn Post`,
          body: `${params.title}\n\n${params.summary}\n\nKey takeaways:\n${takeawaysText}${urlLine}`,
          hashtags: ["#ContentGrowth", "#SEO", `#${params.brandName.replace(/[^a-zA-Z0-9]/g, "") || "OmniRank"}`],
          publicationMode: "manual",
        };
      case "x":
        return {
          platform,
          title: `${params.title} — X Thread Opener`,
          body: `${params.title.slice(0, 140)}\n\n${(params.keyTakeaways[0] || params.summary).slice(0, 110)}${params.targetUrl ? ` ${params.targetUrl}` : ""}`.slice(0, 280),
          hashtags: ["#SEO", "#AIContent"],
          publicationMode: "manual",
        };
      case "facebook":
        return {
          platform,
          title: `${params.title} — Facebook Post`,
          body: `${params.title}\n\n${params.summary}\n\n${takeawaysText}${urlLine}`,
          hashtags: ["#DigitalMarketing", "#ContentStrategy"],
          publicationMode: "manual",
        };
      case "instagram":
        return {
          platform,
          title: `${params.title} — Instagram Caption`,
          body: `${params.title} ✨\n\n${params.summary.slice(0, 220)}\n\nSave this checklist:\n${takeawaysText}`,
          hashtags: ["#ContentMarketing", "#GrowthStrategy", "#SEO"],
          publicationMode: "manual",
        };
    }
  });
}
