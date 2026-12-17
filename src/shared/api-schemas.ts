/**
 * Single source of truth for OmniRank HTTP API schemas (Zod v4).
 * Consumed by `scripts/generate-openapi.ts` to emit `openapi/omnirank.openapi.json`,
 * which in turn generates `src/types/generated/api.types.ts` for `openapi-fetch`.
 */

import { z } from "zod";

export const ErrorResponseSchema = z.object({
  error: z.string(),
  details: z.unknown().optional(),
});

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------
export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.string(),
  timestamp: z.string(),
  nodeEnv: z.string(),
  authConfigured: z.boolean(),
});

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
export const OverviewResponseSchema = z.object({
  brandId: z.string(),
  counts: z.object({
    activeOpportunities: z.number(),
    inProgress: z.number(),
    scheduled: z.number(),
    published: z.number(),
    alertsAndRecommendations: z.number(),
  }),
  recentArticles: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: z.string(),
      updatedAt: z.string().nullable().optional(),
    })
  ).optional(),
});

// ---------------------------------------------------------------------------
// Growth Brain (GSC + GA4 + OAuth + Recommendations)
// ---------------------------------------------------------------------------
export const GoogleConnectionSchema = z.object({
  id: z.string(),
  brand_id: z.string(),
  gsc_site_url: z.string().nullable(),
  ga4_property_id: z.string().nullable(),
  account_email: z.string().nullable(),
  status: z.string(),
  last_synced_at: z.string().nullable(),
  last_error: z.string().nullable(),
});

export const GrowthSummaryResponseSchema = z.object({
  googleOAuthConfigured: z.boolean(),
  connectionState: z.string().optional(),
  windowDays: z.number(),
  connection: GoogleConnectionSchema.nullable(),
  totals: z.object({
    impressions: z.number(),
    clicks: z.number(),
    avgCtr: z.number(),
    sessions: z.number(),
    conversions: z.number(),
  }),
  topQueries: z.array(
    z.object({
      id: z.string(),
      query: z.string().nullable(),
      page_url: z.string().nullable(),
      impressions: z.number(),
      clicks: z.number(),
      ctr: z.number(),
      avg_position: z.number(),
    })
  ),
  recommendations: z.array(
    z.object({
      id: z.string(),
      recommendation_type: z.string(),
      title: z.string(),
      rationale: z.string(),
      priority_score: z.number(),
      status: z.string(),
      suggested_action: z.record(z.string(), z.unknown()).optional(),
    })
  ),
});

export const GrowthOAuthStartRequestSchema = z.object({
  services: z.array(z.enum(["gsc", "ga4"])).optional(),
});

export const GrowthOAuthStartResponseSchema = z.object({
  authUrl: z.string(),
  state: z.string().optional(),
  services: z.array(z.enum(["gsc", "ga4"])).optional(),
});

export const GrowthPropertiesUpdateRequestSchema = z.object({
  gscSiteUrl: z.string().nullable().optional(),
  ga4PropertyId: z.string().nullable().optional(),
});

export const GrowthPropertiesUpdateResponseSchema = z.object({
  connection: GoogleConnectionSchema,
  message: z.string().optional(),
});

export const GrowthSyncResponseSchema = z.object({
  synced: z.boolean(),
  gscRows: z.number().optional(),
  ga4Rows: z.number().optional(),
  recommendationsGenerated: z.number().optional(),
  lastSyncedAt: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Workflow V3 (AI Catalog, Keywords, Outlines, Generation)
// ---------------------------------------------------------------------------
export const OpenRouterCatalogModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  contextLength: z.number(),
  promptPricePerMillion: z.number(),
  completionPricePerMillion: z.number(),
  isFree: z.boolean(),
  supportsStructuredOutputs: z.boolean(),
  supportsTools: z.boolean(),
  zdrCompatible: z.boolean(),
  recommendedFor: z.array(z.string()),
});

export const AiModelsResponseSchema = z.object({
  source: z.enum(["openrouter_live", "fallback"]),
  openRouterConfigured: z.boolean(),
  models: z.array(OpenRouterCatalogModelSchema),
});

export const GenerateArticleRequestSchema = z.object({
  title: z.string().optional(),
  contentType: z.string().optional(),
  keywordSetId: z.string(),
  outlineId: z.string(),
  opportunityId: z.string().optional(),
  costMode: z.enum(["free_only", "economy_within_budget", "quality_within_budget"]).optional(),
  executionMode: z.enum(["automatic", "single_model", "multi_agent"]).optional(),
  preferredModelId: z.string().optional(),
  referenceNotes: z.array(z.string()).optional(),
  requestedDeliverables: z
    .array(z.enum(["table", "comparison_table", "citations", "visual_diagram", "internal_links"]))
    .optional(),
  generateVisualAssets: z.boolean().optional(),
  idempotencyKey: z.string().optional(),
});

export const GenerateArticleResponseSchema = z.object({
  article: z.object({
    id: z.string(),
    title: z.string(),
    slug: z.string().optional(),
    status: z.string(),
  }),
  version: z.object({
    id: z.string(),
    versionNumber: z.number().optional(),
  }).optional(),
  orchestrationEngine: z.string(),
  modelsUsed: z.array(z.string()),
  totalCostUsd: z.number(),
  executionTrace: z.array(z.record(z.string(), z.unknown())),
  internalLinksInserted: z.number().optional(),
  deduplicated: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Billing & Entitlements (Paddle Billing Sandbox)
// ---------------------------------------------------------------------------
export const BillingStatusResponseSchema = z.object({
  provider: z.string(),
  environment: z.string(),
  configured: z.boolean(),
  subscription: z.record(z.string(), z.unknown()).nullable(),
  plans: z.array(z.record(z.string(), z.unknown())),
  entitlements: z.record(z.string(), z.unknown()).optional(),
  alphaAiSpendUsd: z.number().optional(),
  alphaAiBudgetUsd: z.number().optional(),
});

export const BillingCheckoutRequestSchema = z.object({
  planCode: z.string(),
  idempotencyKey: z.string().optional(),
});

export const BillingCheckoutResponseSchema = z.object({
  checkoutRequired: z.boolean(),
  reused: z.boolean().optional(),
  checkoutSessionId: z.string().optional(),
  providerTransactionId: z.string().optional(),
  checkoutUrl: z.string().nullable().optional(),
  environment: z.string().optional(),
  clientToken: z.string().nullable().optional(),
  planCode: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Articles & Opportunities
// ---------------------------------------------------------------------------
export const ArticleListResponseSchema = z.object({
  articles: z.array(
    z.object({
      id: z.string(),
      brandId: z.string().optional(),
      title: z.string(),
      slug: z.string().optional(),
      status: z.string(),
      contentType: z.string().optional(),
      updatedAt: z.string().optional(),
    })
  ),
});

export const OpportunityListResponseSchema = z.object({
  opportunities: z.array(
    z.object({
      id: z.string(),
      brandId: z.string().optional(),
      title: z.string(),
      status: z.string(),
      priorityScore: z.number().optional(),
    })
  ),
});
