/**
 * OR-R7-02 — Canonical Stable Lineage IDs, 24-Agent Role Registry & Typed Artifact Contracts
 *
 * Authoritative References:
 * - OmniRank V4.3 Rev.7 Master Architecture pp. 9–12:
 *   - 02A / Canonical Agent Map (p. 9)
 *   - 03 / Agent Roster (pp. 10–11) — 24 English-only canonical roles & structured outputs
 *   - 04 / Communication (p. 12) — Task request, Task result, Artifact chain, Run state machine
 * - ALLIN Ecosystem Architecture & Cross-Application Integration Standard v1.0 (ALLIN-ECO-ARCH-001):
 *   - §5, §8, §9, §11, §14, §15, Appendix A & B (permanent IDs, commercial lineage references,
 *     schema_version, actor_type, risk classes, and zero fake data).
 */

import { z } from "zod";

// ============================================================================
// 1. STABLE IDENTIFIERS, VERSIONS & RUN STATE MACHINE
// ============================================================================

export const REV7_CONTRACT_SCHEMA_VERSION = "1.0" as const;

export const UuidIdSchema = z
  .string()
  .uuid({ message: "Identifier must be a canonical RFC 4122 UUID" });

export const NonEmptyVersionStringSchema = z
  .string()
  .trim()
  .min(1, { message: "Explicit non-empty version identifier is required" })
  .max(128);

export const REV7_RUN_STAGES = [
  "queued",
  "running",
  "needs_review",
  "approved",
  "publishing",
  "verified",
  "measuring",
  "failed",
  "retrying",
  "cancelled",
] as const;

export type Rev7RunStage = (typeof REV7_RUN_STAGES)[number];
export const Rev7RunStageSchema = z.enum(REV7_RUN_STAGES);

export const AGENT_TASK_RESULT_STATUSES = [
  "completed",
  "needs_review",
  "blocked",
  "failed",
] as const;

export type AgentTaskResultStatus = (typeof AGENT_TASK_RESULT_STATUSES)[number];
export const AgentTaskResultStatusSchema = z.enum(AGENT_TASK_RESULT_STATUSES);

export const ALLIN_ACTOR_TYPES = [
  "human",
  "system_workflow",
  "integration",
  "ai_agent",
] as const;

export type AllinActorType = (typeof ALLIN_ACTOR_TYPES)[number];
export const AllinActorTypeSchema = z.enum(ALLIN_ACTOR_TYPES);

export const ALLIN_RISK_CLASSES = [
  "AUTO",
  "HUMAN-APPROVE",
  "HUMAN-ONLY",
] as const;

export type AllinRiskClass = (typeof ALLIN_RISK_CLASSES)[number];

/**
 * Stable Tenant / Brand / Content / Run / Version lineage envelope.
 * - organizationId (tenant_id) is the hard tenant boundary.
 * - brandId is the operational boundary.
 * - contentId (articles.id) and contentVersionId (article_versions.id) bind exact content snapshots.
 * - runId (workflow_runs.id) tracks end-to-end orchestration lineage.
 * - policyVersion and schemaVersion prevent unversioned or drifted evaluations.
 */
export const StableLineageIdsSchema = z
  .object({
    organizationId: UuidIdSchema,
    tenantId: UuidIdSchema.optional(),
    brandId: UuidIdSchema,
    runId: UuidIdSchema.nullable().optional(),
    contentId: UuidIdSchema.nullable().optional(),
    contentVersionId: UuidIdSchema.nullable().optional(),
    policyVersion: NonEmptyVersionStringSchema.nullable().optional(),
    schemaVersion: NonEmptyVersionStringSchema,
  })
  .superRefine((val, ctx) => {
    if (val.tenantId && val.tenantId !== val.organizationId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["tenantId"],
        message: "TENANT_MISMATCH: tenantId must match organizationId when both are provided",
      });
    }
    if (val.contentVersionId && !val.contentId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["contentId"],
        message: "MISSING_CONTENT_ID: contentId is required whenever contentVersionId is specified",
      });
    }
  });

export type StableLineageIds = z.infer<typeof StableLineageIdsSchema>;

// ============================================================================
// 2. 24 CANONICAL ENGLISH-ONLY AGENT ROLES & EXISTING WORKER MAPPINGS
// ============================================================================

export const CANONICAL_AGENT_ROLES = [
  "pilot",
  "omnirouter",
  "brand_atlas",
  "radar",
  "policy_watch",
  "audience",
  "strategist",
  "keyword_finder",
  "source_scout",
  "researcher",
  "linker",
  "writer",
  "image_maker",
  "video_maker",
  "data_analyst",
  "diagram_maker",
  "commerce",
  "inspector",
  "judge",
  "publisher",
  "outreach",
  "revenue",
  "growth",
  "coach",
] as const;

export type CanonicalAgentRole = (typeof CANONICAL_AGENT_ROLES)[number];
export const CanonicalAgentRoleSchema = z.enum(CANONICAL_AGENT_ROLES);

export const CANONICAL_ARTIFACT_TYPES = [
  "WorkflowRunEvent",
  "ModelRouteReceipt",
  "BrandPack",
  "OpportunityPack",
  "PolicyPack",
  "AudiencePack",
  "StrategyPack",
  "ContentBrief",
  "KeywordPack",
  "SourcePack",
  "ResearchPack",
  "LinkPlan",
  "DraftVersion",
  "AssetPlan",
  "VideoVersion",
  "Dataset",
  "DiagramSpec",
  "RevenuePlan",
  "AuditReport",
  "JudgeDecision",
  "Scorecard",
  "ApprovalReceipt",
  "PublicationReceipt",
  "CampaignLeadEvent",
  "RevenuePack",
  "PerformancePack",
  "CoachEvaluation",
] as const;

export type CanonicalArtifactType = (typeof CANONICAL_ARTIFACT_TYPES)[number];
export const CanonicalArtifactTypeSchema = z.enum(CANONICAL_ARTIFACT_TYPES);

export const EXACT_VERSION_GATED_ARTIFACT_TYPES = new Set<CanonicalArtifactType>([
  "AuditReport",
  "JudgeDecision",
  "Scorecard",
  "ApprovalReceipt",
  "PublicationReceipt",
]);

export const POLICY_VERSION_REQUIRED_ARTIFACT_TYPES = new Set<CanonicalArtifactType>([
  "PolicyPack",
  "StrategyPack",
  "ContentBrief",
  "AuditReport",
  "JudgeDecision",
  "Scorecard",
  "ApprovalReceipt",
  "PublicationReceipt",
]);

export type AgentOperatingGroup =
  | "orchestration"
  | "shared_context"
  | "discover_and_decide"
  | "verify_and_plan"
  | "produce"
  | "review_and_protect"
  | "publish_and_promote"
  | "measure_and_improve"
  | "learning";

export interface ExistingWorkerBinding {
  modulePath: string;
  workflowWorkerTypes: string[];
  orchestrationSteps: string[];
  omniRouterTaskCodes: string[];
  mappingStatus: "mapped_existing_worker" | "mapped_existing_module" | "contract_bound_extensible";
}

export interface CanonicalAgentRoleSpec {
  roleId: CanonicalAgentRole;
  displayName: string;
  roleTitle: string;
  operatingGroup: AgentOperatingGroup;
  responsibilities: string;
  outputArtifactTypes: readonly CanonicalArtifactType[];
  defaultRiskClass: AllinRiskClass;
  existingWorkerBinding: ExistingWorkerBinding;
}

/**
 * Authoritative 24-agent role registry (Master Architecture pp. 9–11).
 * Maps existing OmniRank background workers, orchestration stages, and service modules
 * directly onto canonical roles without introducing duplicate worker services.
 */
export const AGENT_ROLE_REGISTRY: Record<CanonicalAgentRole, CanonicalAgentRoleSpec> = {
  pilot: {
    roleId: "pilot",
    displayName: "Pilot",
    roleTitle: "Workflow manager",
    operatingGroup: "orchestration",
    responsibilities: "Assign jobs, pass structured outputs, retry safely, enforce approvals and budget.",
    outputArtifactTypes: ["WorkflowRunEvent", "ApprovalReceipt"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/routes/automation-billing.ts#executeWorkflowWorkerBatch",
      workflowWorkerTypes: [],
      orchestrationSteps: ["workflow_lifecycle", "approval_gate"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_worker",
    },
  },
  omnirouter: {
    roleId: "omnirouter",
    displayName: "OmniRouter",
    roleTitle: "Model selector",
    operatingGroup: "orchestration",
    responsibilities: "Capability, quality, risk, privacy, cost, latency and fallbacks.",
    outputArtifactTypes: ["ModelRouteReceipt"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/omnirouter/router.ts#OmniRouter",
      workflowWorkerTypes: [],
      orchestrationSteps: ["model_routing"],
      omniRouterTaskCodes: [
        "opportunity_clustering",
        "research_synthesis",
        "content_brief",
        "article_draft",
        "block_rewrite",
        "seo_audit",
        "geo_audit",
        "brand_audit",
        "evidence_check",
        "refresh_diagnosis",
      ],
      mappingStatus: "mapped_existing_module",
    },
  },
  brand_atlas: {
    roleId: "brand_atlas",
    displayName: "Brand Atlas",
    roleTitle: "Brand foundation",
    operatingGroup: "shared_context",
    responsibilities: "Brand identity, assets, claims, permissions, graph and freshness.",
    outputArtifactTypes: ["BrandPack"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/brand-brain/website-knowledge.ts",
      workflowWorkerTypes: ["website_knowledge_sync"],
      orchestrationSteps: ["brand_context_retrieval"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_worker",
    },
  },
  radar: {
    roleId: "radar",
    displayName: "Radar",
    roleTitle: "Opportunity hunter",
    operatingGroup: "discover_and_decide",
    responsibilities: "Current demand/trends, opportunity scoring, duplicates and manual ideas.",
    outputArtifactTypes: ["OpportunityPack"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/discovery/idea-agent.ts",
      workflowWorkerTypes: ["daily_idea_discovery"],
      orchestrationSteps: ["idea_discovery"],
      omniRouterTaskCodes: ["opportunity_clustering"],
      mappingStatus: "mapped_existing_worker",
    },
  },
  policy_watch: {
    roleId: "policy_watch",
    displayName: "Policy Watch",
    roleTitle: "Search watcher",
    operatingGroup: "shared_context",
    responsibilities: "Official policy monitoring, diff, evaluation, versioning.",
    outputArtifactTypes: ["PolicyPack"],
    defaultRiskClass: "HUMAN-APPROVE",
    existingWorkerBinding: {
      modulePath: "src/server/services/google-search-updates.ts",
      workflowWorkerTypes: [],
      orchestrationSteps: ["policy_snapshot"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_module",
    },
  },
  audience: {
    roleId: "audience",
    displayName: "Audience",
    roleTitle: "Community researcher",
    operatingGroup: "discover_and_decide",
    responsibilities: "Audience needs, markets, channels, segments and feedback.",
    outputArtifactTypes: ["AudiencePack"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/routes/brand-brain.ts#brand_audiences",
      workflowWorkerTypes: [],
      orchestrationSteps: ["audience_alignment"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_module",
    },
  },
  strategist: {
    roleId: "strategist",
    displayName: "Strategist",
    roleTitle: "Strategy maker",
    operatingGroup: "discover_and_decide",
    responsibilities:
      "Combine brand, guidelines, keywords, sources and goals into recommended blog format, depth or targeted refresh.",
    outputArtifactTypes: ["StrategyPack", "ContentBrief"],
    defaultRiskClass: "HUMAN-APPROVE",
    existingWorkerBinding: {
      modulePath: "src/server/ai-modules/orchestration.ts#generateAiOutlineWithOmniRouter",
      workflowWorkerTypes: [],
      orchestrationSteps: ["outline_strategy", "content_brief"],
      omniRouterTaskCodes: ["content_brief"],
      mappingStatus: "mapped_existing_module",
    },
  },
  keyword_finder: {
    roleId: "keyword_finder",
    displayName: "Keyword Finder",
    roleTitle: "Keyword research",
    operatingGroup: "discover_and_decide",
    responsibilities:
      "Fetch authorized GSC, Semrush and other API data; cluster queries, questions and intent; expose metric provenance.",
    outputArtifactTypes: ["KeywordPack"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/keywords/intelligence.ts",
      workflowWorkerTypes: [],
      orchestrationSteps: ["keyword_intelligence"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_module",
    },
  },
  source_scout: {
    roleId: "source_scout",
    displayName: "Source Scout",
    roleTitle: "Source discovery",
    operatingGroup: "discover_and_decide",
    responsibilities:
      "Discover most recent relevant genuine primary sources; screen authority, dates and source changes.",
    outputArtifactTypes: ["SourcePack"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/research/source-fetcher.ts",
      workflowWorkerTypes: [],
      orchestrationSteps: ["source_discovery"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_module",
    },
  },
  researcher: {
    roleId: "researcher",
    displayName: "Researcher",
    roleTitle: "Evidence specialist",
    operatingGroup: "verify_and_plan",
    responsibilities:
      "Verify claim support, freshness, conflicts, and evidence; produce original angle and datasets.",
    outputArtifactTypes: ["ResearchPack"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/research/repository.ts",
      workflowWorkerTypes: [],
      orchestrationSteps: ["research_synthesis"],
      omniRouterTaskCodes: ["research_synthesis"],
      mappingStatus: "mapped_existing_module",
    },
  },
  linker: {
    roleId: "linker",
    displayName: "Linker",
    roleTitle: "Connection expert",
    operatingGroup: "verify_and_plan",
    responsibilities: "Internal and external links, owned-channel, incoming proposals.",
    outputArtifactTypes: ["LinkPlan"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/brand-brain/website-knowledge.ts#suggestInternalLinksFromPages",
      workflowWorkerTypes: [],
      orchestrationSteps: ["internal_link_planning"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_module",
    },
  },
  writer: {
    roleId: "writer",
    displayName: "Writer",
    roleTitle: "Writer",
    operatingGroup: "produce",
    responsibilities:
      "Create or revise selected blocks, retain original brand facts and approved references.",
    outputArtifactTypes: ["DraftVersion"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/ai-modules/orchestration.ts#executeOrchestratedArticleGeneration",
      workflowWorkerTypes: [],
      orchestrationSteps: ["article_draft", "block_rewrite"],
      omniRouterTaskCodes: ["article_draft", "block_rewrite"],
      mappingStatus: "mapped_existing_module",
    },
  },
  image_maker: {
    roleId: "image_maker",
    displayName: "Image Maker",
    roleTitle: "Image & media planner",
    operatingGroup: "produce",
    responsibilities: "Original images, brand visuals, infographics, placement.",
    outputArtifactTypes: ["AssetPlan"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/ai-modules/orchestration.ts#visualPlan",
      workflowWorkerTypes: [],
      orchestrationSteps: ["visual_asset_plan"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_module",
    },
  },
  video_maker: {
    roleId: "video_maker",
    displayName: "Video Maker",
    roleTitle: "Video director",
    operatingGroup: "produce",
    responsibilities: "Original/authorized videos, script, narration, captions, QC.",
    outputArtifactTypes: ["VideoVersion"],
    defaultRiskClass: "HUMAN-APPROVE",
    existingWorkerBinding: {
      modulePath: "src/shared/rev7-agent-contracts.ts#VideoVersion",
      workflowWorkerTypes: [],
      orchestrationSteps: ["video_plan"],
      omniRouterTaskCodes: [],
      mappingStatus: "contract_bound_extensible",
    },
  },
  data_analyst: {
    roleId: "data_analyst",
    displayName: "Data Analyst",
    roleTitle: "Data scientist",
    operatingGroup: "produce",
    responsibilities: "Verified values, units, calculations, charts and editable tables.",
    outputArtifactTypes: ["Dataset"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/shared/rev7-agent-contracts.ts#Dataset",
      workflowWorkerTypes: [],
      orchestrationSteps: ["dataset_verification"],
      omniRouterTaskCodes: [],
      mappingStatus: "contract_bound_extensible",
    },
  },
  diagram_maker: {
    roleId: "diagram_maker",
    displayName: "Diagram Maker",
    roleTitle: "Technical illustrator",
    operatingGroup: "produce",
    responsibilities: "Relationship maps, process diagram specs, readable labels.",
    outputArtifactTypes: ["DiagramSpec"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/shared/rev7-agent-contracts.ts#DiagramSpec",
      workflowWorkerTypes: [],
      orchestrationSteps: ["diagram_specification"],
      omniRouterTaskCodes: [],
      mappingStatus: "contract_bound_extensible",
    },
  },
  commerce: {
    roleId: "commerce",
    displayName: "Commerce",
    roleTitle: "Commerce & affiliates",
    operatingGroup: "verify_and_plan",
    responsibilities: "Catalogue, offers, availability, article/product relevance.",
    outputArtifactTypes: ["RevenuePlan"],
    defaultRiskClass: "HUMAN-APPROVE",
    existingWorkerBinding: {
      modulePath: "src/server/routes/brand-brain.ts#brand_products",
      workflowWorkerTypes: [],
      orchestrationSteps: ["commerce_offer_matching"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_module",
    },
  },
  inspector: {
    roleId: "inspector",
    displayName: "Inspector",
    roleTitle: "Quality inspector",
    operatingGroup: "review_and_protect",
    responsibilities:
      "Evidence freshness and integrity, natural keywords, policy, media, links and product checks.",
    outputArtifactTypes: ["AuditReport"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/routes/quality.ts",
      workflowWorkerTypes: [],
      orchestrationSteps: ["seo_audit", "geo_audit", "brand_audit", "evidence_audit"],
      omniRouterTaskCodes: ["seo_audit", "geo_audit", "brand_audit", "evidence_check"],
      mappingStatus: "mapped_existing_module",
    },
  },
  judge: {
    roleId: "judge",
    displayName: "Judge",
    roleTitle: "Independent editor",
    operatingGroup: "review_and_protect",
    responsibilities:
      "Compare candidates; issue evidence-backed subscores, overall readiness, decision and fixes.",
    outputArtifactTypes: ["JudgeDecision", "Scorecard"],
    defaultRiskClass: "HUMAN-APPROVE",
    existingWorkerBinding: {
      modulePath: "src/server/quality/service.ts",
      workflowWorkerTypes: [],
      orchestrationSteps: ["independent_judge_gate"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_module",
    },
  },
  publisher: {
    roleId: "publisher",
    displayName: "Publisher",
    roleTitle: "Publisher",
    operatingGroup: "publish_and_promote",
    responsibilities:
      "Exact version approvals, new or same-ID CMS update, conflict checks, receipts and render verification.",
    outputArtifactTypes: ["PublicationReceipt"],
    defaultRiskClass: "HUMAN-APPROVE",
    existingWorkerBinding: {
      modulePath: "src/server/publishing/service.ts#PublishingService",
      workflowWorkerTypes: ["scheduled_publish_dispatch"],
      orchestrationSteps: ["cms_publication"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_worker",
    },
  },
  outreach: {
    roleId: "outreach",
    displayName: "Outreach",
    roleTitle: "Ambassador",
    operatingGroup: "publish_and_promote",
    responsibilities: "Permissioned campaigns, editorial outreach, BD lead handoff.",
    outputArtifactTypes: ["CampaignLeadEvent"],
    defaultRiskClass: "HUMAN-APPROVE",
    existingWorkerBinding: {
      modulePath: "src/server/ai-modules/orchestration.ts#buildSocialAdaptations",
      workflowWorkerTypes: [],
      orchestrationSteps: ["social_adaptations", "bd_lead_handoff"],
      omniRouterTaskCodes: [],
      mappingStatus: "mapped_existing_module",
    },
  },
  revenue: {
    roleId: "revenue",
    displayName: "Revenue",
    roleTitle: "Revenue analyst",
    operatingGroup: "measure_and_improve",
    responsibilities: "Ads, commissions, orders, leads, cost and reconciliation.",
    outputArtifactTypes: ["RevenuePack"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/shared/rev7-agent-contracts.ts#RevenuePack",
      workflowWorkerTypes: [],
      orchestrationSteps: ["revenue_attribution_reconciliation"],
      omniRouterTaskCodes: [],
      mappingStatus: "contract_bound_extensible",
    },
  },
  growth: {
    roleId: "growth",
    displayName: "Growth",
    roleTitle: "Growth analyst",
    operatingGroup: "measure_and_improve",
    responsibilities:
      "Monitor all owned pages; diagnose decay, demand/CTR/rank shifts and recommend refresh.",
    outputArtifactTypes: ["PerformancePack"],
    defaultRiskClass: "AUTO",
    existingWorkerBinding: {
      modulePath: "src/server/routes/growth.ts",
      workflowWorkerTypes: ["growth_metrics_sync"],
      orchestrationSteps: ["performance_diagnosis", "site_renewal_scan"],
      omniRouterTaskCodes: ["refresh_diagnosis"],
      mappingStatus: "mapped_existing_worker",
    },
  },
  coach: {
    roleId: "coach",
    displayName: "Coach",
    roleTitle: "Learning specialist",
    operatingGroup: "learning",
    responsibilities: "Benchmarks and controlled strategy, policy and model changes.",
    outputArtifactTypes: ["CoachEvaluation"],
    defaultRiskClass: "HUMAN-APPROVE",
    existingWorkerBinding: {
      modulePath: "src/shared/rev7-agent-contracts.ts#CoachEvaluation",
      workflowWorkerTypes: [],
      orchestrationSteps: ["benchmark_evaluation"],
      omniRouterTaskCodes: [],
      mappingStatus: "contract_bound_extensible",
    },
  },
};

export interface MappedWorkflowWorkerSpec {
  workflowType: string;
  agentRole: CanonicalAgentRole;
  primaryArtifactType: CanonicalArtifactType;
  batchSweepArtifactType: CanonicalArtifactType;
  activeStage: Rev7RunStage;
  completedStage: Rev7RunStage;
}

export const EXISTING_WORKFLOW_WORKER_MAP: Record<string, MappedWorkflowWorkerSpec> = {
  daily_idea_discovery: {
    workflowType: "daily_idea_discovery",
    agentRole: "radar",
    primaryArtifactType: "OpportunityPack",
    batchSweepArtifactType: "OpportunityPack",
    activeStage: "running",
    completedStage: "verified",
  },
  scheduled_publish_dispatch: {
    workflowType: "scheduled_publish_dispatch",
    agentRole: "publisher",
    primaryArtifactType: "PublicationReceipt",
    batchSweepArtifactType: "WorkflowRunEvent",
    activeStage: "publishing",
    completedStage: "verified",
  },
  growth_metrics_sync: {
    workflowType: "growth_metrics_sync",
    agentRole: "growth",
    primaryArtifactType: "PerformancePack",
    batchSweepArtifactType: "PerformancePack",
    activeStage: "measuring",
    completedStage: "measuring",
  },
  website_knowledge_sync: {
    workflowType: "website_knowledge_sync",
    agentRole: "brand_atlas",
    primaryArtifactType: "BrandPack",
    batchSweepArtifactType: "BrandPack",
    activeStage: "running",
    completedStage: "verified",
  },
};

export const ORCHESTRATION_STEP_TO_AGENT_ROLE: Record<string, CanonicalAgentRole> = {
  research_synthesis: "researcher",
  outline_strategy: "strategist",
  content_brief: "strategist",
  article_draft: "writer",
  block_rewrite: "writer",
  seo_audit: "inspector",
  geo_audit: "inspector",
  brand_audit: "inspector",
  evidence_audit: "inspector",
  internal_link_planning: "linker",
  visual_asset_plan: "image_maker",
  social_adaptations: "outreach",
};

export function resolveWorkerMappingForWorkflowType(
  workflowType: string
): MappedWorkflowWorkerSpec | null {
  return EXISTING_WORKFLOW_WORKER_MAP[workflowType] ?? null;
}

export function resolveCanonicalRoleForStep(stepName: string): CanonicalAgentRole {
  if (ORCHESTRATION_STEP_TO_AGENT_ROLE[stepName]) {
    return ORCHESTRATION_STEP_TO_AGENT_ROLE[stepName];
  }
  if (stepName.startsWith("execute_")) {
    const wfType = stepName.slice("execute_".length);
    const worker = resolveWorkerMappingForWorkflowType(wfType);
    if (worker) return worker.agentRole;
  }
  return "pilot";
}

export function isArtifactAllowedForRole(
  agentRole: CanonicalAgentRole,
  artifactType: CanonicalArtifactType
): boolean {
  return AGENT_ROLE_REGISTRY[agentRole].outputArtifactTypes.includes(artifactType);
}

// ============================================================================
// 3. TYPED ARTIFACT PAYLOAD SCHEMAS (ALL 27 ARTIFACT TYPES)
// ============================================================================

export const ArtifactInputRefSchema = z.object({
  artifactId: UuidIdSchema,
  artifactType: CanonicalArtifactTypeSchema,
  version: z.number().int().min(1),
  schemaVersion: NonEmptyVersionStringSchema,
});
export type ArtifactInputRef = z.infer<typeof ArtifactInputRefSchema>;

export const ModelReceiptSchema = z.object({
  selectedModel: z.string().trim().min(1),
  modelVersion: z.string().trim().min(1).optional(),
  provider: z.string().trim().min(1),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  costUsd: z.number().min(0),
  durationMs: z.number().int().min(0),
  deterministicToolOnly: z.boolean().optional(),
});
export type ModelReceipt = z.infer<typeof ModelReceiptSchema>;

export const ArtifactProvenanceSchema = z
  .object({
    sourceSystem: z.string().trim().min(1).default("omnirank"),
    sourceChannel: z.string().trim().min(1).optional(),
    sourceRecordId: z.string().trim().min(1).optional(),
    sourceUrl: z.string().url().optional(),
    capturedAt: z.string().datetime({ offset: true }).optional(),
    auditTrace: z.array(z.string().trim().min(1)).default([]),
  })
  .passthrough();
export type ArtifactProvenance = z.infer<typeof ArtifactProvenanceSchema>;

export const WorkflowRunEventPayloadSchema = z.object({
  workflowType: z.string().trim().min(1),
  fromStage: Rev7RunStageSchema.optional(),
  toStage: Rev7RunStageSchema,
  assignedRole: CanonicalAgentRoleSchema.optional(),
  summary: z.record(z.string(), z.unknown()),
});

export const ModelRouteReceiptPayloadSchema = z.object({
  taskCode: z.string().trim().min(1),
  selectedModel: z.string().trim().min(1),
  provider: z.string().trim().min(1),
  fallbackChain: z.array(z.string().trim().min(1)).default([]),
  costMode: z.enum(["free_only", "economy_within_budget", "quality_within_budget"]),
  estimatedCostUsd: z.number().min(0),
  privacyClass: z.enum(["standard", "zdr_required"]).default("standard"),
});

export const BrandPackPayloadSchema = z.object({
  brandName: z.string().trim().min(1),
  syncedWebsitePages: z.number().int().min(0),
  verifiedClaimsCount: z.number().int().min(0).default(0),
  bannedTerms: z.array(z.string().trim().min(1)).default([]),
  freshnessCheckedAt: z.string().datetime({ offset: true }),
});

export const OpportunityPackPayloadSchema = z.object({
  opportunities: z.array(
    z.object({
      topic: z.string().trim().min(1),
      existingPageId: UuidIdSchema.nullable().optional(),
      intent: z.enum(["informational", "commercial", "transactional", "navigational", "refresh"]),
      confidence: z.enum(["verified_signal", "editorial_signal", "manual_submission"]),
      signals: z.array(z.string().trim().min(1)).min(1),
      duplicateScreened: z.boolean(),
    })
  ),
  evaluatedFeedsCount: z.number().int().min(0).default(0),
});

export const PolicyPackPayloadSchema = z.object({
  policyVersion: NonEmptyVersionStringSchema,
  effectiveAt: z.string().datetime({ offset: true }),
  officialSources: z
    .array(
      z.object({
        authority: z.string().trim().min(1),
        url: z.string().url(),
        checkedAt: z.string().datetime({ offset: true }),
      })
    )
    .min(1),
  rulesSummary: z.array(z.string().trim().min(1)).min(1),
  diffFromPrevious: z.array(z.string()).default([]),
});

export const AudiencePackPayloadSchema = z.object({
  segments: z
    .array(
      z.object({
        name: z.string().trim().min(1),
        painPoints: z.array(z.string().trim().min(1)),
        channels: z.array(z.string().trim().min(1)),
      })
    )
    .min(1),
  marketLocale: z.string().trim().min(2).default("en"),
});

export const StrategyPackPayloadSchema = z.object({
  recommendedAction: z.enum(["new_article", "targeted_refresh", "consolidation", "hold"]),
  deliverableFormat: z.string().trim().min(1),
  targetDepthWords: z.number().int().min(200).max(15000),
  angleRationale: z.string().trim().min(1),
  approvedRuleIds: z.array(z.string().trim().min(1)).default([]),
});

export const ContentBriefPayloadSchema = z.object({
  workingTitle: z.string().trim().min(1),
  primaryKeyword: z.string().trim().min(1),
  searchIntent: z.string().trim().min(1),
  outlineSections: z
    .array(
      z.object({
        heading: z.string().trim().min(1),
        keyPoints: z.array(z.string().trim().min(1)).default([]),
      })
    )
    .min(1),
  requiredDisclosures: z.array(z.string().trim().min(1)).default([]),
});

export const KeywordPackPayloadSchema = z.object({
  primaryQuery: z.string().trim().min(1),
  clusters: z
    .array(
      z.object({
        query: z.string().trim().min(1),
        intent: z.string().trim().min(1),
        provenanceSource: z.enum(["gsc", "semrush", "dataforseo", "alsoasked", "manual", "not_configured"]),
        metricAvailability: z.enum(["verified", "unavailable", "not_configured"]),
        impressions: z.number().int().min(0).nullable(),
        searchVolume: z.number().int().min(0).nullable(),
      })
    )
    .min(1),
});

export const SourcePackPayloadSchema = z.object({
  sources: z
    .array(
      z.object({
        url: z.string().url(),
        title: z.string().trim().min(1),
        sourceTier: z.enum(["primary", "official_docs", "industry_benchmark", "secondary"]),
        publishedAt: z.string().nullable().optional(),
        verifiedAccessible: z.boolean(),
      })
    )
    .min(1),
});

export const ResearchPackPayloadSchema = z.object({
  verifiedClaims: z
    .array(
      z.object({
        claimText: z.string().trim().min(1),
        sourceUrl: z.string().url(),
        supportStatus: z.enum(["verified", "needs_update", "conflict", "unsupported"]),
      })
    )
    .min(1),
  originalAngle: z.string().trim().min(1),
  limitations: z.array(z.string().trim().min(1)).default([]),
});

export const LinkPlanPayloadSchema = z.object({
  internalLinks: z.array(
    z.object({
      targetUrl: z.string().url(),
      anchorContext: z.string().trim().min(1),
      targetPageId: UuidIdSchema.nullable().optional(),
    })
  ),
  externalCitations: z
    .array(
      z.object({
        targetUrl: z.string().url(),
        authorityReason: z.string().trim().min(1),
      })
    )
    .default([]),
});

export const DraftVersionPayloadSchema = z.object({
  articleSchemaVersion: NonEmptyVersionStringSchema,
  title: z.string().trim().min(1),
  blockCount: z.number().int().min(1),
  candidateLabel: z.string().trim().min(1).default("primary"),
  mode: z.enum(["full_draft", "selected_block_patch"]).default("full_draft"),
  wordCount: z.number().int().min(1),
});

export const AssetPlanPayloadSchema = z.object({
  assets: z.array(
    z.object({
      slotId: z.string().trim().min(1),
      mediaType: z.enum(["original_image", "infographic", "brand_visual", "screenshot"]),
      altText: z.string().trim().min(1),
      storageKey: z.string().trim().min(1).nullable().optional(),
      status: z.enum(["planned", "generated", "approved", "unavailable"]),
    })
  ),
});

export const VideoVersionPayloadSchema = z.object({
  title: z.string().trim().min(1),
  durationSeconds: z.number().int().min(1),
  transcriptText: z.string().trim().min(1),
  captionsVerified: z.boolean(),
  storageKey: z.string().trim().min(1).nullable().optional(),
});

export const DatasetPayloadSchema = z.object({
  datasetTitle: z.string().trim().min(1),
  unitSystem: z.string().trim().min(1),
  columns: z.array(z.string().trim().min(1)).min(1),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  sourceProvenance: z.string().trim().min(1),
});

export const DiagramSpecPayloadSchema = z.object({
  diagramTitle: z.string().trim().min(1),
  diagramKind: z.enum(["flowchart", "sequence", "architecture", "comparison_map"]),
  nodesCount: z.number().int().min(1),
  accessibleSummary: z.string().trim().min(1),
  definition: z.string().trim().min(1),
});

export const RevenuePlanPayloadSchema = z.object({
  monetizationMode: z.enum(["none", "owned_product", "approved_affiliate", "lead_capture"]),
  disclosureText: z.string().trim().min(1).nullable(),
  approvedOffers: z
    .array(
      z.object({
        offerId: z.string().trim().min(1),
        name: z.string().trim().min(1),
        destinationUrl: z.string().url(),
      })
    )
    .default([]),
});

export const AuditReportPayloadSchema = z.object({
  inspectedContentVersionId: UuidIdSchema,
  evidenceIntegrityPassed: z.boolean(),
  policyCompliancePassed: z.boolean(),
  naturalKeywordsPassed: z.boolean(),
  linksAndMediaPassed: z.boolean(),
  blockingFindings: z.array(z.string().trim().min(1)).default([]),
  advisoryFindings: z.array(z.string().trim().min(1)).default([]),
});

export const JudgeDecisionPayloadSchema = z.object({
  evaluatedContentVersionId: UuidIdSchema,
  decision: z.enum(["approve_ready", "revise_required", "blocked"]),
  winnerCandidateLabel: z.string().trim().min(1),
  overallReadinessScore: z.number().min(0).max(100),
  requiredFixes: z.array(z.string().trim().min(1)).default([]),
});

export const ScorecardPayloadSchema = z.object({
  evaluatedContentVersionId: UuidIdSchema,
  subscores: z.object({
    evidenceSupport: z.number().min(0).max(100),
    originalityAndUtility: z.number().min(0).max(100),
    brandAndPolicyAlignment: z.number().min(0).max(100),
    searchAndAnswerReadiness: z.number().min(0).max(100),
    structureAndClarity: z.number().min(0).max(100),
  }),
  overallScore: z.number().min(0).max(100),
});

export const ApprovalReceiptPayloadSchema = z.object({
  approvedContentVersionId: UuidIdSchema,
  approvedPolicyVersion: NonEmptyVersionStringSchema,
  approvedByUserId: UuidIdSchema,
  approvalScope: z.enum(["cms_publish", "cms_update", "campaign_dispatch", "policy_rollout"]),
  approvedAt: z.string().datetime({ offset: true }),
});

export const PublicationReceiptPayloadSchema = z.object({
  publishedContentVersionId: UuidIdSchema,
  publishedPolicyVersion: NonEmptyVersionStringSchema,
  cmsPlatform: z.enum(["wordpress", "shopify", "webhook", "manual"]),
  operation: z.enum(["create_new", "update_same_id"]),
  remotePostId: z.string().trim().min(1),
  publishedUrl: z.string().url(),
  liveRenderVerified: z.boolean(),
});

/**
 * ALLIN-ECO-ARCH-001 §8, §11 & Appendix B compliant Outreach / BD Hub handoff payload.
 */
export const CampaignLeadEventPayloadSchema = z.object({
  eventName: z.enum(["CAMPAIGN_DRAFTED", "MARKETING_LEAD_CREATED"]),
  campaignId: z.string().trim().min(1),
  leadId: z.string().trim().min(1).nullable().optional(),
  channel: z.string().trim().min(1),
  requiresHumanApprove: z.boolean().default(true),
  sourceSystem: z.string().trim().min(1).default("omnirank"),
  sourceRecordId: z.string().trim().min(1).optional(),
});

/**
 * ALLIN-ECO-ARCH-001 §8, §11 & Appendix B compliant Revenue attribution payload
 * (never fabricates zero revenue when unconfigured — uses availability states).
 */
export const RevenuePackPayloadSchema = z.object({
  windowStart: z.string().trim().min(1),
  windowEnd: z.string().trim().min(1),
  attributionAvailability: z.enum(["verified", "unavailable", "not_configured"]),
  attributedRevenueUsd: z.number().min(0).nullable(),
  aiAndOpsCostUsd: z.number().min(0).nullable(),
  campaignId: z.string().trim().min(1).nullable().optional(),
  opportunityId: z.string().trim().min(1).nullable().optional(),
});

export const PerformancePackPayloadSchema = z.object({
  windowDays: z.number().int().min(1).max(365),
  gscConnected: z.boolean(),
  ga4Connected: z.boolean(),
  metricsAvailability: z.enum(["verified", "partial", "not_configured"]),
  impressions: z.number().int().min(0).nullable(),
  clicks: z.number().int().min(0).nullable(),
  sessions: z.number().int().min(0).nullable(),
  proposedAction: z.enum(["monitor", "targeted_refresh", "title_ctr_test", "consolidate", "connect_analytics"]),
});

export const CoachEvaluationPayloadSchema = z.object({
  evaluationScope: z.enum(["model_routing", "policy_pack", "strategy_template"]),
  benchmarkSampleSize: z.number().int().min(1),
  recommendation: z.enum(["hold", "canary_rollout", "revert"]),
  requiresHumanApproval: z.literal(true),
  rationale: z.string().trim().min(1),
});

export const ARTIFACT_PAYLOAD_SCHEMAS: Record<CanonicalArtifactType, z.ZodTypeAny> = {
  WorkflowRunEvent: WorkflowRunEventPayloadSchema,
  ModelRouteReceipt: ModelRouteReceiptPayloadSchema,
  BrandPack: BrandPackPayloadSchema,
  OpportunityPack: OpportunityPackPayloadSchema,
  PolicyPack: PolicyPackPayloadSchema,
  AudiencePack: AudiencePackPayloadSchema,
  StrategyPack: StrategyPackPayloadSchema,
  ContentBrief: ContentBriefPayloadSchema,
  KeywordPack: KeywordPackPayloadSchema,
  SourcePack: SourcePackPayloadSchema,
  ResearchPack: ResearchPackPayloadSchema,
  LinkPlan: LinkPlanPayloadSchema,
  DraftVersion: DraftVersionPayloadSchema,
  AssetPlan: AssetPlanPayloadSchema,
  VideoVersion: VideoVersionPayloadSchema,
  Dataset: DatasetPayloadSchema,
  DiagramSpec: DiagramSpecPayloadSchema,
  RevenuePlan: RevenuePlanPayloadSchema,
  AuditReport: AuditReportPayloadSchema,
  JudgeDecision: JudgeDecisionPayloadSchema,
  Scorecard: ScorecardPayloadSchema,
  ApprovalReceipt: ApprovalReceiptPayloadSchema,
  PublicationReceipt: PublicationReceiptPayloadSchema,
  CampaignLeadEvent: CampaignLeadEventPayloadSchema,
  RevenuePack: RevenuePackPayloadSchema,
  PerformancePack: PerformancePackPayloadSchema,
  CoachEvaluation: CoachEvaluationPayloadSchema,
};

// ============================================================================
// 4. TASK REQUEST & TYPED ARTIFACT ENVELOPE VALIDATION (Master p. 12)
// ============================================================================

export const AgentTaskRequestSchema = z
  .object({
    runId: UuidIdSchema,
    organizationId: UuidIdSchema,
    tenantId: UuidIdSchema.optional(),
    brandId: UuidIdSchema,
    contentId: UuidIdSchema.nullable().optional(),
    contentVersionId: UuidIdSchema.nullable().optional(),
    stage: Rev7RunStageSchema,
    agentRole: CanonicalAgentRoleSchema,
    taskType: z.string().trim().min(1).max(120),
    inputArtifacts: z.array(ArtifactInputRefSchema).default([]),
    expectedArtifactType: CanonicalArtifactTypeSchema,
    schemaVersion: NonEmptyVersionStringSchema,
    policyVersion: NonEmptyVersionStringSchema.nullable().optional(),
    budgetCapUsd: z.number().min(0).max(1000).default(1),
    deadlineAt: z.string().datetime({ offset: true }).optional(),
    permissions: z.array(z.string().trim().min(1)).default([]),
    idempotencyKey: z.string().trim().min(1).max(255).optional(),
  })
  .superRefine((req, ctx) => {
    if (req.tenantId && req.tenantId !== req.organizationId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["tenantId"],
        message: "TENANT_MISMATCH: tenantId must equal organizationId",
      });
    }
    if (!isArtifactAllowedForRole(req.agentRole, req.expectedArtifactType)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expectedArtifactType"],
        message: `ROLE_ARTIFACT_MISMATCH: Agent role '${req.agentRole}' (${AGENT_ROLE_REGISTRY[req.agentRole].displayName}) is not authorized to produce '${req.expectedArtifactType}'`,
      });
    }
    if (req.contentVersionId && !req.contentId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["contentId"],
        message: "MISSING_CONTENT_ID: contentId is required when contentVersionId is provided",
      });
    }
    if (EXACT_VERSION_GATED_ARTIFACT_TYPES.has(req.expectedArtifactType)) {
      if (!req.contentId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["contentId"],
          message: `MISSING_EXACT_VERSION_BINDING: '${req.expectedArtifactType}' requires an explicit contentId`,
        });
      }
      if (!req.contentVersionId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["contentVersionId"],
          message: `MISSING_EXACT_VERSION_BINDING: '${req.expectedArtifactType}' requires an explicit contentVersionId`,
        });
      }
    }
    if (
      POLICY_VERSION_REQUIRED_ARTIFACT_TYPES.has(req.expectedArtifactType) &&
      !req.policyVersion
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["policyVersion"],
        message: `MISSING_POLICY_VERSION: '${req.expectedArtifactType}' requires an explicit policyVersion`,
      });
    }
  });

export type AgentTaskRequest = z.infer<typeof AgentTaskRequestSchema>;

export const AgentArtifactWriteInputSchema = z
  .object({
    organizationId: UuidIdSchema,
    tenantId: UuidIdSchema.optional(),
    brandId: UuidIdSchema,
    runId: UuidIdSchema.nullable().optional(),
    contentId: UuidIdSchema.nullable().optional(),
    contentVersionId: UuidIdSchema.nullable().optional(),
    parentArtifactId: UuidIdSchema.nullable().optional(),
    stage: Rev7RunStageSchema.default("running"),
    agentRole: CanonicalAgentRoleSchema,
    artifactType: CanonicalArtifactTypeSchema,
    status: AgentTaskResultStatusSchema.default("completed"),
    version: z.number().int().min(1, { message: "MISSING_OR_INVALID_VERSION: version must be an integer >= 1" }),
    schemaVersion: NonEmptyVersionStringSchema,
    policyVersion: NonEmptyVersionStringSchema.nullable().optional(),
    inputArtifacts: z.array(ArtifactInputRefSchema).default([]),
    payload: z.record(z.string(), z.unknown()),
    provenance: ArtifactProvenanceSchema.default({ sourceSystem: "omnirank", auditTrace: [] }),
    modelReceipt: ModelReceiptSchema.nullable().optional(),
    idempotencyKey: z.string().trim().min(1).max(255).nullable().optional(),
    actorType: AllinActorTypeSchema.default("ai_agent"),
  })
  .superRefine((input, ctx) => {
    if (input.tenantId && input.tenantId !== input.organizationId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["tenantId"],
        message: "TENANT_MISMATCH: tenantId must equal organizationId",
      });
    }
    if (!isArtifactAllowedForRole(input.agentRole, input.artifactType)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["artifactType"],
        message: `ROLE_ARTIFACT_MISMATCH: Agent role '${input.agentRole}' (${AGENT_ROLE_REGISTRY[input.agentRole].displayName}) cannot emit '${input.artifactType}'`,
      });
    }
    if (input.contentVersionId && !input.contentId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["contentId"],
        message: "MISSING_CONTENT_ID: contentId is required whenever contentVersionId is supplied",
      });
    }
    if (EXACT_VERSION_GATED_ARTIFACT_TYPES.has(input.artifactType)) {
      if (!input.contentId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["contentId"],
          message: `MISSING_EXACT_VERSION_BINDING: '${input.artifactType}' requires contentId`,
        });
      }
      if (!input.contentVersionId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["contentVersionId"],
          message: `MISSING_EXACT_VERSION_BINDING: '${input.artifactType}' requires contentVersionId`,
        });
      }
    }
    if (POLICY_VERSION_REQUIRED_ARTIFACT_TYPES.has(input.artifactType) && !input.policyVersion) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["policyVersion"],
        message: `MISSING_POLICY_VERSION: '${input.artifactType}' requires an explicit policyVersion`,
      });
    }

    // Validate concrete payload schema for this artifactType
    const payloadSchema = ARTIFACT_PAYLOAD_SCHEMAS[input.artifactType];
    const payloadResult = payloadSchema.safeParse(input.payload);
    if (!payloadResult.success) {
      for (const issue of payloadResult.error.issues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["payload", ...issue.path],
          message: issue.message,
        });
      }
      return;
    }

    // Enforce exact cross-field version equality on version-gated receipts/decisions
    if (
      input.artifactType === "AuditReport" &&
      input.contentVersionId &&
      (input.payload as { inspectedContentVersionId?: string }).inspectedContentVersionId !==
        input.contentVersionId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["payload", "inspectedContentVersionId"],
        message: "VERSION_MISMATCH: AuditReport.inspectedContentVersionId must match envelope contentVersionId",
      });
    }
    if (
      (input.artifactType === "JudgeDecision" || input.artifactType === "Scorecard") &&
      input.contentVersionId &&
      (input.payload as { evaluatedContentVersionId?: string }).evaluatedContentVersionId !==
        input.contentVersionId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["payload", "evaluatedContentVersionId"],
        message: `VERSION_MISMATCH: ${input.artifactType}.evaluatedContentVersionId must match envelope contentVersionId`,
      });
    }
    if (input.artifactType === "ApprovalReceipt") {
      const p = input.payload as {
        approvedContentVersionId?: string;
        approvedPolicyVersion?: string;
      };
      if (input.contentVersionId && p.approvedContentVersionId !== input.contentVersionId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["payload", "approvedContentVersionId"],
          message: "VERSION_MISMATCH: ApprovalReceipt.approvedContentVersionId must match envelope contentVersionId",
        });
      }
      if (input.policyVersion && p.approvedPolicyVersion !== input.policyVersion) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["payload", "approvedPolicyVersion"],
          message: "VERSION_MISMATCH: ApprovalReceipt.approvedPolicyVersion must match envelope policyVersion",
        });
      }
    }
    if (input.artifactType === "PublicationReceipt") {
      const p = input.payload as {
        publishedContentVersionId?: string;
        publishedPolicyVersion?: string;
      };
      if (input.contentVersionId && p.publishedContentVersionId !== input.contentVersionId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["payload", "publishedContentVersionId"],
          message: "VERSION_MISMATCH: PublicationReceipt.publishedContentVersionId must match envelope contentVersionId",
        });
      }
      if (input.policyVersion && p.publishedPolicyVersion !== input.policyVersion) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["payload", "publishedPolicyVersion"],
          message: "VERSION_MISMATCH: PublicationReceipt.publishedPolicyVersion must match envelope policyVersion",
        });
      }
    }
    if (
      input.artifactType === "PolicyPack" &&
      input.policyVersion &&
      (input.payload as { policyVersion?: string }).policyVersion !== input.policyVersion
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["payload", "policyVersion"],
        message: "VERSION_MISMATCH: PolicyPack.policyVersion must match envelope policyVersion",
      });
    }
  });

export type AgentArtifactWriteInput = z.infer<typeof AgentArtifactWriteInputSchema>;

export interface PersistedAgentArtifactRecord {
  id: string;
  organizationId: string;
  brandId: string;
  runId: string | null;
  contentId: string | null;
  contentVersionId: string | null;
  parentArtifactId: string | null;
  stage: Rev7RunStage;
  agentRole: CanonicalAgentRole;
  agentDisplayName: string;
  artifactType: CanonicalArtifactType;
  status: AgentTaskResultStatus;
  version: number;
  schemaVersion: string;
  policyVersion: string | null;
  inputArtifacts: ArtifactInputRef[];
  payload: Record<string, unknown>;
  provenance: ArtifactProvenance;
  modelReceipt: ModelReceipt | null;
  idempotencyKey: string | null;
  actorType: AllinActorType;
  createdBy: string | null;
  createdAt: string;
}

export function validateAgentTaskRequest(
  raw: unknown
):
  | { valid: true; data: AgentTaskRequest; errors: string[] }
  | { valid: false; data?: undefined; errors: string[] } {
  const parsed = AgentTaskRequestSchema.safeParse(raw);
  if (parsed.success) {
    return { valid: true, data: parsed.data, errors: [] };
  }
  return {
    valid: false,
    errors: parsed.error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`),
  };
}

export function validateAgentArtifactInput(
  raw: unknown
):
  | { valid: true; data: AgentArtifactWriteInput; errors: string[] }
  | { valid: false; data?: undefined; errors: string[] } {
  const parsed = AgentArtifactWriteInputSchema.safeParse(raw);
  if (parsed.success) {
    return { valid: true, data: parsed.data, errors: [] };
  }
  return {
    valid: false,
    errors: parsed.error.issues.map((i) => `${i.path.join(".") || "artifact"}: ${i.message}`),
  };
}

// ============================================================================
// 5. DURABLE JOB RUNNER DEPENDENCY STATES, AUDIT EVENTS & LEGACY NORMALIZERS
// ============================================================================

export const WORKFLOW_DEPENDENCY_STATES = [
  "ready",
  "waiting_dependencies",
  "ready_with_optional_skipped",
  "blocked_dependency_failed",
] as const;

export type WorkflowDependencyState = (typeof WORKFLOW_DEPENDENCY_STATES)[number];
export const WorkflowDependencyStateSchema = z.enum(WORKFLOW_DEPENDENCY_STATES);

export const WORKFLOW_AUDIT_EVENT_TYPES = [
  "run_queued",
  "duplicate_trigger_deduplicated",
  "dependency_waiting",
  "dependency_ready",
  "optional_dependency_skipped",
  "dependency_failed_blocked",
  "run_claimed",
  "worker_restarted_lease_reclaimed",
  "step_started",
  "checkpoint_persisted",
  "step_skipped_optional",
  "step_failed",
  "retry_scheduled",
  "manual_retry_queued",
  "run_completed",
  "run_failed",
  "run_cancelled",
] as const;

export type WorkflowAuditEventType = (typeof WORKFLOW_AUDIT_EVENT_TYPES)[number];
export const WorkflowAuditEventTypeSchema = z.enum(WORKFLOW_AUDIT_EVENT_TYPES);

export interface WorkflowAuditEventRecord {
  id: string;
  organizationId: string;
  brandId: string;
  runId: string;
  stepId: string | null;
  artifactId: string | null;
  eventType: WorkflowAuditEventType;
  fromStatus: string | null;
  toStatus: string | null;
  actorType: AllinActorType;
  actorId: string | null;
  attemptNumber: number;
  idempotencyKey: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export function mapDbRowToWorkflowAuditEvent(
  row: Record<string, unknown>
): WorkflowAuditEventRecord {
  return {
    id: String(row.id ?? ""),
    organizationId: String(row.organization_id ?? ""),
    brandId: String(row.brand_id ?? ""),
    runId: String(row.run_id ?? ""),
    stepId: typeof row.step_id === "string" ? row.step_id : null,
    artifactId: typeof row.artifact_id === "string" ? row.artifact_id : null,
    eventType: (row.event_type as WorkflowAuditEventType) ?? "run_queued",
    fromStatus: typeof row.from_status === "string" ? row.from_status : null,
    toStatus: typeof row.to_status === "string" ? row.to_status : null,
    actorType: (row.actor_type as AllinActorType) ?? "system_workflow",
    actorId: typeof row.actor_id === "string" ? row.actor_id : null,
    attemptNumber: typeof row.attempt_number === "number" ? row.attempt_number : 0,
    idempotencyKey: typeof row.idempotency_key === "string" ? row.idempotency_key : null,
    details:
      row.details && typeof row.details === "object" && !Array.isArray(row.details)
        ? (row.details as Record<string, unknown>)
        : {},
    createdAt: String(row.created_at ?? new Date().toISOString()),
  };
}

export interface NormalizedWorkflowRunLineage {
  runId: string;
  organizationId: string;
  brandId: string;
  workflowType: string;
  legacyStatus: string;
  lifecycleStage: Rev7RunStage;
  dependencyState: WorkflowDependencyState;
  dependsOnRunIds: string[];
  optionalDependsOnRunIds: string[];
  checkpointState: Record<string, unknown>;
  checkpointArtifactIds: string[];
  cancelReason: string | null;
  cancelledBy: string | null;
  cancelledAt: string | null;
  mappedAgentRole: CanonicalAgentRole;
  contentId: string | null;
  targetVersionId: string | null;
  policyVersion: string | null;
  schemaVersion: string;
  isLegacyRecord: boolean;
}

/**
 * Safely normalizes both legacy pre-OR-R7-02/03 `workflow_runs` rows (which lack
 * `content_id`, `target_version_id`, `lifecycle_stage`, `dependency_state`,
 * `checkpoint_state`, `policy_version`, or `schema_version`) and Rev.7 rows.
 */
export function normalizeWorkflowRunRecord(
  row: Record<string, unknown>
): NormalizedWorkflowRunLineage {
  const runId = String(row.id ?? "");
  const organizationId = String(row.organization_id ?? "");
  const brandId = String(row.brand_id ?? "");
  const workflowType = String(row.workflow_type ?? "custom");
  const legacyStatus = String(row.status ?? "queued");

  const rawStage = typeof row.lifecycle_stage === "string" ? row.lifecycle_stage : null;
  const parsedStage = rawStage ? Rev7RunStageSchema.safeParse(rawStage) : null;

  let derivedStage: Rev7RunStage = "queued";
  if (parsedStage?.success) {
    derivedStage = parsedStage.data;
  } else if (legacyStatus === "running") {
    derivedStage = EXISTING_WORKFLOW_WORKER_MAP[workflowType]?.activeStage ?? "running";
  } else if (legacyStatus === "succeeded") {
    derivedStage = EXISTING_WORKFLOW_WORKER_MAP[workflowType]?.completedStage ?? "verified";
  } else if (legacyStatus === "failed") {
    derivedStage = "failed";
  } else if (legacyStatus === "cancelled") {
    derivedStage = "cancelled";
  }

  const rawDepState =
    typeof row.dependency_state === "string" ? row.dependency_state : null;
  const parsedDepState = rawDepState
    ? WorkflowDependencyStateSchema.safeParse(rawDepState)
    : null;

  const dependsOnRunIds = Array.isArray(row.depends_on_run_ids)
    ? row.depends_on_run_ids.filter((id): id is string => typeof id === "string")
    : [];
  const optionalDependsOnRunIds = Array.isArray(row.optional_depends_on_run_ids)
    ? row.optional_depends_on_run_ids.filter((id): id is string => typeof id === "string")
    : [];
  const checkpointArtifactIds = Array.isArray(row.checkpoint_artifact_ids)
    ? row.checkpoint_artifact_ids.filter((id): id is string => typeof id === "string")
    : [];
  const checkpointState =
    row.checkpoint_state &&
    typeof row.checkpoint_state === "object" &&
    !Array.isArray(row.checkpoint_state)
      ? (row.checkpoint_state as Record<string, unknown>)
      : {};

  const mappedWorker = resolveWorkerMappingForWorkflowType(workflowType);
  const hasExplicitRev7Fields =
    row.lifecycle_stage !== undefined && row.lifecycle_stage !== null;

  const rawSchemaVersion =
    typeof row.schema_version === "string" && row.schema_version.trim().length > 0
      ? row.schema_version.trim()
      : REV7_CONTRACT_SCHEMA_VERSION;

  return {
    runId,
    organizationId,
    brandId,
    workflowType,
    legacyStatus,
    lifecycleStage: derivedStage,
    dependencyState: parsedDepState?.success ? parsedDepState.data : "ready",
    dependsOnRunIds,
    optionalDependsOnRunIds,
    checkpointState,
    checkpointArtifactIds,
    cancelReason: typeof row.cancel_reason === "string" ? row.cancel_reason : null,
    cancelledBy: typeof row.cancelled_by === "string" ? row.cancelled_by : null,
    cancelledAt: typeof row.cancelled_at === "string" ? row.cancelled_at : null,
    mappedAgentRole: mappedWorker?.agentRole ?? "pilot",
    contentId: typeof row.content_id === "string" ? row.content_id : null,
    targetVersionId: typeof row.target_version_id === "string" ? row.target_version_id : null,
    policyVersion:
      typeof row.policy_version === "string" && row.policy_version.trim().length > 0
        ? row.policy_version.trim()
        : null,
    schemaVersion: rawSchemaVersion,
    isLegacyRecord: !hasExplicitRev7Fields,
  };
}

export interface NormalizedWorkflowStepLineage {
  stepId: string;
  runId: string;
  organizationId: string;
  brandId: string;
  stepKey: string;
  stepName: string;
  attemptNumber: number;
  idempotencyKey: string | null;
  dependsOnStepKeys: string[];
  isRequired: boolean;
  checkpointData: Record<string, unknown>;
  status: string;
  agentRole: CanonicalAgentRole;
  agentDisplayName: string;
  inputArtifactIds: string[];
  outputArtifactId: string | null;
  schemaVersion: string;
  isLegacyRecord: boolean;
}

/**
 * Safely normalizes pre-OR-R7-02/03 `workflow_steps` rows without `agent_role`,
 * `step_key`, `attempt_number`, `checkpoint_data`, or `schema_version`.
 */
export function normalizeWorkflowStepRecord(
  row: Record<string, unknown>
): NormalizedWorkflowStepLineage {
  const stepName = String(row.step_name ?? "step");
  const stepKey =
    typeof row.step_key === "string" && row.step_key.trim().length > 0
      ? row.step_key.trim()
      : stepName;
  const rawRole = typeof row.agent_role === "string" ? row.agent_role : null;
  const parsedRole = rawRole ? CanonicalAgentRoleSchema.safeParse(rawRole) : null;
  const agentRole = parsedRole?.success ? parsedRole.data : resolveCanonicalRoleForStep(stepName);

  const inputArtifactIds = Array.isArray(row.input_artifact_ids)
    ? row.input_artifact_ids.filter((id): id is string => typeof id === "string")
    : [];
  const dependsOnStepKeys = Array.isArray(row.depends_on_step_keys)
    ? row.depends_on_step_keys.filter((k): k is string => typeof k === "string")
    : [];
  const checkpointData =
    row.checkpoint_data &&
    typeof row.checkpoint_data === "object" &&
    !Array.isArray(row.checkpoint_data)
      ? (row.checkpoint_data as Record<string, unknown>)
      : {};

  return {
    stepId: String(row.id ?? ""),
    runId: String(row.run_id ?? ""),
    organizationId: String(row.organization_id ?? ""),
    brandId: String(row.brand_id ?? ""),
    stepKey,
    stepName,
    attemptNumber: typeof row.attempt_number === "number" ? row.attempt_number : 1,
    idempotencyKey: typeof row.idempotency_key === "string" ? row.idempotency_key : null,
    dependsOnStepKeys,
    isRequired: typeof row.is_required === "boolean" ? row.is_required : true,
    checkpointData,
    status: String(row.status ?? "queued"),
    agentRole,
    agentDisplayName: AGENT_ROLE_REGISTRY[agentRole].displayName,
    inputArtifactIds,
    outputArtifactId: typeof row.output_artifact_id === "string" ? row.output_artifact_id : null,
    schemaVersion:
      typeof row.schema_version === "string" && row.schema_version.trim().length > 0
        ? row.schema_version.trim()
        : REV7_CONTRACT_SCHEMA_VERSION,
    isLegacyRecord: !parsedRole?.success,
  };
}

/**
 * Normalizes legacy `articles` + optional `article_versions` rows into
 * canonical `StableLineageIds` without failing when pre-Rev.7 records omit policy_version.
 */
export function normalizeLegacyArticleLineage(
  articleRow: Record<string, unknown>,
  versionRow?: Record<string, unknown> | null
): StableLineageIds {
  const organizationId = String(articleRow.organization_id ?? "");
  const brandId = String(articleRow.brand_id ?? "");
  const contentId = String(articleRow.id ?? "");
  const contentVersionId =
    typeof versionRow?.id === "string"
      ? versionRow.id
      : typeof articleRow.approved_version_id === "string"
      ? articleRow.approved_version_id
      : null;
  const schemaVersion =
    typeof versionRow?.schema_version === "string" && versionRow.schema_version.trim().length > 0
      ? versionRow.schema_version.trim()
      : typeof articleRow.schema_version === "string" && articleRow.schema_version.trim().length > 0
      ? articleRow.schema_version.trim()
      : REV7_CONTRACT_SCHEMA_VERSION;

  const metadata =
    articleRow.metadata && typeof articleRow.metadata === "object"
      ? (articleRow.metadata as Record<string, unknown>)
      : {};
  const policyVersion =
    typeof metadata.policyVersion === "string" && metadata.policyVersion.trim().length > 0
      ? metadata.policyVersion.trim()
      : null;

  return StableLineageIdsSchema.parse({
    organizationId,
    brandId,
    contentId,
    contentVersionId,
    policyVersion,
    schemaVersion,
  });
}
