/**
 * OR-W01 V3.0 — AI Orchestration, Dynamic OpenRouter Model Catalog & DSPy-Inspired Modules
 *
 * Implements:
 * 1. Live OpenRouter model catalog (`fetchOpenRouterModelCatalog`) with 5-minute TTL cache,
 *    capabilities, pricing, free/paid classification, and ZDR compatibility metadata.
 * 2. 3 Cost Modes: `free_only`, `economy_within_budget`, `quality_within_budget`.
 * 3. 3 Execution Modes: `automatic`, `single_model`, `multi_agent` — supporting
 *    `openrouter:subagent` where supported plus OmniRank application-managed orchestration
 *    fallback (explicitly labeled in trace metadata).
 * 4. DSPy-inspired typed TypeScript modules for SEO/GEO Outline Architecture, Visual Planning,
 *    and Platform-Specific Social Content Adaptation.
 */

import { isOpenRouterConfigured } from "../omnirouter/openrouter-adapter.ts";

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
    id: "google/gemma-3-27b-it:free",
    name: "Gemma 3 27B IT (Free)",
    contextLength: 96000,
    promptPricePerMillion: 0,
    completionPricePerMillion: 0,
    isFree: true,
    supportsStructuredOutputs: true,
    supportsTools: false,
    zdrCompatible: true,
    recommendedFor: ["rewrite", "social"],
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
        const isFree = m.id.endsWith(":free") || (promptPrice === 0 && completionPrice === 0);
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
      // Keep free models + low-cost high-utility models prioritized at top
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
    // Fall back gracefully to curated OpenRouter catalog
  }

  cachedCatalog = { fetchedAt: Date.now(), source: "fallback", models: FALLBACK_OPENROUTER_MODELS };
  return { source: "fallback", openRouterConfigured: configured, models: FALLBACK_OPENROUTER_MODELS };
}

export interface OrchestrationPlan {
  executionMode: AiExecutionMode;
  costMode: AiCostMode;
  orchestrationEngine: "openrouter_subagent" | "app_managed_pipeline";
  selectedModels: string[];
  allowPaidFallback: boolean;
  steps: Array<{ step: string; role: string; model: string }>;
}

export function buildOrchestrationPlan(params: {
  executionMode: AiExecutionMode;
  costMode: AiCostMode;
  preferredModelId?: string;
  availableModels: OpenRouterCatalogModel[];
}): OrchestrationPlan {
  const freeModels = params.availableModels.filter((m) => m.isFree);
  const paidModels = params.availableModels.filter((m) => !m.isFree);

  const allowPaidFallback = params.costMode !== "free_only";
  const primaryModel =
    params.preferredModelId ||
    (params.costMode === "quality_within_budget" && paidModels[0]?.id) ||
    freeModels[0]?.id ||
    "meta-llama/llama-3.3-70b-instruct:free";

  const secondaryModel =
    (allowPaidFallback && paidModels[0]?.id) ||
    freeModels[1]?.id ||
    primaryModel;

  // OpenRouter's `openrouter:subagent` is only used when multi_agent + paid economy/quality is allowed;
  // otherwise OmniRank runs its deterministic application-managed multi-step pipeline.
  const useOpenRouterSubagent =
    params.executionMode === "multi_agent" && allowPaidFallback && isOpenRouterConfigured();

  const steps =
    params.executionMode === "single_model"
      ? [{ step: "generate_content", role: "writer", model: primaryModel }]
      : [
          { step: "research_and_keywords", role: "researcher", model: freeModels[0]?.id || primaryModel },
          { step: "outline_architecture", role: "strategist", model: primaryModel },
          { step: "section_drafting", role: "writer", model: primaryModel },
          { step: "seo_geo_brand_review", role: "reviewer", model: secondaryModel },
        ];

  return {
    executionMode: params.executionMode,
    costMode: params.costMode,
    orchestrationEngine: useOpenRouterSubagent ? "openrouter_subagent" : "app_managed_pipeline",
    selectedModels: Array.from(new Set(steps.map((s) => s.model))),
    allowPaidFallback,
    steps,
  };
}

// ============================================================================
// DSPy-Inspired Typed Modules (Deterministic Schema-Validated Output Builders)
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
  const metaDescription = `Actionable guide to ${kw} for ${params.audience || "teams"} — grounded in verified insights and best practices from ${params.brandName}.`.slice(0, 158);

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

  const faqItems = [
    {
      question: `What is the fastest way to get started with ${kw}?`,
      angle: "Summarize the minimum viable first step in 2-3 clear sentences.",
    },
    {
      question: `How does ${params.brandName} approach ${kw}?`,
      angle: "Connect directly to verified Brand Brain capabilities without unsupported claims.",
    },
    {
      question: `What metrics prove ${kw} is working?`,
      angle: "List measurable operational and organic growth KPIs.",
    },
  ];

  const visualPlan: VisualPlanItem[] = [
    {
      placementSection: sections[0].heading,
      visualType: "hero_image",
      promptOrSpec: `Clean editorial header illustration representing ${kw} for ${params.brandName}.`,
      altText: `${title} overview diagram`,
    },
    {
      placementSection: sections[1].heading,
      visualType: "diagram",
      promptOrSpec: `Step-by-step workflow architecture diagram for ${title}.`,
      altText: `${kw} workflow architecture`,
    },
    {
      placementSection: sections[sections.length - 1].heading,
      visualType: "comparison_table",
      promptOrSpec: `Side-by-side comparison of common pitfalls vs recommended practices for ${kw}.`,
      altText: `${kw} best practices comparison`,
    },
  ];

  return {
    title,
    seoTitle,
    metaDescription,
    targetAudience: params.audience || "Growth & Content Teams",
    searchIntent: params.searchIntent || "informational",
    sections,
    faqItems,
    keyTakeaways: [
      `Direct, verifiable answer for ${kw} structured for both SEO and AI search (GEO).`,
      `Actionable step-by-step framework aligned with ${params.brandName} guidelines.`,
      `Clear internal links and verified evidence citations.`,
    ],
    visualPlan,
  };
}

export type SocialPlatform = "linkedin" | "x" | "facebook" | "instagram";

export interface SocialAdaptationDraft {
  platform: SocialPlatform;
  title: string;
  body: string;
  hashtags: string[];
  publicationMode: "manual";
}

/**
 * Generates platform-native social content drafts from an article/topic.
 * Always defaults to `publicationMode: "manual"` until an explicit platform API confirms publishing.
 */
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
