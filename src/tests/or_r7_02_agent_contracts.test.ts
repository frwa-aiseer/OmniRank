/**
 * OR-R7-02 — Behavioral & PostgreSQL 17 Integration Tests
 *
 * Verifies:
 * 1. Exact 24 canonical English-only agent roles (Master Architecture pp. 9–12)
 *    and mapping onto existing OmniRank workers/modules without duplicate services.
 * 2. Typed artifact validation across all 24 canonical roles, separation-of-duties
 *    role-to-artifact enforcement, and explicit non-fabricated availability states.
 * 3. Missing version rejection (missing/empty `schemaVersion`, invalid `version`,
 *    missing `policyVersion`, missing `contentId` / `contentVersionId` on exact-version
 *    review/approval/publication gates, and envelope-vs-payload version mismatches).
 * 4. Cross-tenant, cross-brand, cross-content, cross-version, unauthorized-role,
 *    and immutability enforcement at both Express HTTP (`401` / `403`) and real
 *    PostgreSQL 17 RLS + lineage trigger (`42501` / `23514`) layers, plus idempotency.
 * 5. Old-record compatibility: pre-OR-R7-02 `workflow_runs`, `workflow_steps`,
 *    `articles`, and `article_versions` rows omitting new columns execute cleanly
 *    through `executeWorkflowWorkerBatch` and normalize cleanly via APIs.
 */

import crypto from "node:crypto";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import {
  startPgSupabaseGateway,
  type PgSupabaseGatewayHandle,
} from "./helpers/pg-supabase-gateway.ts";
import {
  AGENT_ROLE_REGISTRY,
  CANONICAL_AGENT_ROLES,
  EXISTING_WORKFLOW_WORKER_MAP,
  validateAgentArtifactInput,
  validateAgentTaskRequest,
  normalizeWorkflowRunRecord,
  normalizeWorkflowStepRecord,
  normalizeLegacyArticleLineage,
  type CanonicalAgentRole,
} from "../shared/rev7-agent-contracts.ts";
import { buildOrchestrationPlan } from "../server/ai-modules/orchestration.ts";
import { tenancyRouter } from "../server/routes/tenancy.ts";
import articleRouter from "../server/routes/article.ts";
import { workflowV3Router } from "../server/routes/workflow-v3.ts";
import {
  automationBillingRouter,
  executeWorkflowWorkerBatch,
  SUPPORTED_WORKFLOW_TYPES,
} from "../server/routes/automation-billing.ts";
import { ARTICLE_SCHEMA_VERSION, type ArticleEnvelope } from "../types/article.ts";

function buildContractTestApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/tenancy", tenancyRouter);
  app.use("/api/articles", articleRouter);
  app.use("/api/workflow", workflowV3Router);
  app.use("/api/ops", automationBillingRouter);
  return app;
}

describe("OR-R7-02 — 24 Canonical Agent Roles, Existing Worker Mapping & Contract Validation", () => {
  const ORG_ID = "11111111-1111-4000-8000-111111111111";
  const BRAND_ID = "33333333-3333-4000-8000-333333333331";
  const RUN_ID = "44444444-4444-4000-8000-444444444441";
  const CONTENT_ID = "55555555-5555-4000-8000-555555555551";
  const VERSION_ID = "66666666-6666-4000-8000-666666666661";
  const USER_ID = "00000000-0000-4000-8000-000000000001";

  it("defines the exact 24 canonical English-only agent roles from Master pp. 9–11 and maps all existing workers without duplication", () => {
    expect(CANONICAL_AGENT_ROLES).toHaveLength(24);
    expect(Object.keys(AGENT_ROLE_REGISTRY)).toHaveLength(24);

    const expectedDisplayNames: Record<CanonicalAgentRole, string> = {
      pilot: "Pilot",
      omnirouter: "OmniRouter",
      brand_atlas: "Brand Atlas",
      radar: "Radar",
      policy_watch: "Policy Watch",
      audience: "Audience",
      strategist: "Strategist",
      keyword_finder: "Keyword Finder",
      source_scout: "Source Scout",
      researcher: "Researcher",
      linker: "Linker",
      writer: "Writer",
      image_maker: "Image Maker",
      video_maker: "Video Maker",
      data_analyst: "Data Analyst",
      diagram_maker: "Diagram Maker",
      commerce: "Commerce",
      inspector: "Inspector",
      judge: "Judge",
      publisher: "Publisher",
      outreach: "Outreach",
      revenue: "Revenue",
      growth: "Growth",
      coach: "Coach",
    };

    for (const roleId of CANONICAL_AGENT_ROLES) {
      const spec = AGENT_ROLE_REGISTRY[roleId];
      expect(spec.displayName).toBe(expectedDisplayNames[roleId]);
      expect(spec.outputArtifactTypes.length).toBeGreaterThanOrEqual(1);
      expect(spec.existingWorkerBinding.modulePath.length).toBeGreaterThan(5);
    }

    // Every existing background worker in SUPPORTED_WORKFLOW_TYPES maps 1:1 to a canonical role
    for (const wfType of SUPPORTED_WORKFLOW_TYPES) {
      const mapped = EXISTING_WORKFLOW_WORKER_MAP[wfType];
      expect(mapped).toBeDefined();
      expect(CANONICAL_AGENT_ROLES).toContain(mapped.agentRole);
    }
    expect(EXISTING_WORKFLOW_WORKER_MAP.daily_idea_discovery.agentRole).toBe("radar");
    expect(EXISTING_WORKFLOW_WORKER_MAP.scheduled_publish_dispatch.agentRole).toBe("publisher");
    expect(EXISTING_WORKFLOW_WORKER_MAP.growth_metrics_sync.agentRole).toBe("growth");
    expect(EXISTING_WORKFLOW_WORKER_MAP.website_knowledge_sync.agentRole).toBe("brand_atlas");

    // Existing orchestration pipeline steps carry canonicalAgentRole + outputArtifactType
    const plan = buildOrchestrationPlan({
      executionMode: "multi_agent",
      costMode: "free_only",
      availableModels: [
        {
          id: "openrouter/free",
          name: "Free",
          contextLength: 128000,
          promptPricePerMillion: 0,
          completionPricePerMillion: 0,
          isFree: true,
          supportsStructuredOutputs: true,
          supportsTools: true,
          zdrCompatible: true,
          recommendedFor: ["drafting"],
        },
      ],
    });
    expect(plan.steps.map((s) => s.canonicalAgentRole)).toEqual([
      "researcher",
      "writer",
      "inspector",
    ]);
    expect(plan.steps.map((s) => s.outputArtifactType)).toEqual([
      "ResearchPack",
      "DraftVersion",
      "AuditReport",
    ]);
  });

  it("validates typed structured artifact contracts across all 24 canonical agent roles", () => {
    const nowIso = "2027-01-02T12:00:00.000Z";
    const validSamples: Array<{
      agentRole: CanonicalAgentRole;
      artifactType: string;
      contentId?: string;
      contentVersionId?: string;
      policyVersion?: string;
      payload: Record<string, unknown>;
    }> = [
      {
        agentRole: "pilot",
        artifactType: "WorkflowRunEvent",
        payload: { workflowType: "daily_idea_discovery", toStage: "running", assignedRole: "radar", summary: { queued: 1 } },
      },
      {
        agentRole: "omnirouter",
        artifactType: "ModelRouteReceipt",
        payload: { taskCode: "article_draft", selectedModel: "openrouter/free", provider: "openrouter", costMode: "free_only", estimatedCostUsd: 0 },
      },
      {
        agentRole: "brand_atlas",
        artifactType: "BrandPack",
        payload: { brandName: "PyCodeAI", syncedWebsitePages: 12, verifiedClaimsCount: 4, bannedTerms: ["guaranteed #1"], freshnessCheckedAt: nowIso },
      },
      {
        agentRole: "radar",
        artifactType: "OpportunityPack",
        payload: {
          opportunities: [
            {
              topic: "PostgreSQL RLS Multi-Tenant Patterns",
              intent: "informational",
              confidence: "verified_signal",
              signals: ["official_postgres_release_feed"],
              duplicateScreened: true,
            },
          ],
          evaluatedFeedsCount: 3,
        },
      },
      {
        agentRole: "policy_watch",
        artifactType: "PolicyPack",
        policyVersion: "policy-2027.01",
        payload: {
          policyVersion: "policy-2027.01",
          effectiveAt: nowIso,
          officialSources: [{ authority: "Google Search Central", url: "https://developers.google.com/search/docs/fundamentals/creating-helpful-content", checkedAt: nowIso }],
          rulesSummary: ["Cite genuine primary sources; never fabricate claims or KD scores."],
        },
      },
      {
        agentRole: "audience",
        artifactType: "AudiencePack",
        payload: { segments: [{ name: "Platform Engineers", painPoints: ["Tenant data leaks"], channels: ["technical_blog"] }] },
      },
      {
        agentRole: "strategist",
        artifactType: "StrategyPack",
        policyVersion: "policy-2027.01",
        payload: { recommendedAction: "new_article", deliverableFormat: "deep_technical_guide", targetDepthWords: 2200, angleRationale: "Cover row-security integrity triggers." },
      },
      {
        agentRole: "keyword_finder",
        artifactType: "KeywordPack",
        payload: {
          primaryQuery: "postgresql rls multi tenant",
          clusters: [
            {
              query: "postgresql rls multi tenant",
              intent: "informational",
              provenanceSource: "not_configured",
              metricAvailability: "not_configured",
              impressions: null,
              searchVolume: null,
            },
          ],
        },
      },
      {
        agentRole: "source_scout",
        artifactType: "SourcePack",
        payload: {
          sources: [
            {
              url: "https://www.postgresql.org/docs/17/ddl-rowsecurity.html",
              title: "PostgreSQL 17 Row Security Policies",
              sourceTier: "official_docs",
              verifiedAccessible: true,
            },
          ],
        },
      },
      {
        agentRole: "researcher",
        artifactType: "ResearchPack",
        payload: {
          verifiedClaims: [
            {
              claimText: "Row security policies apply per-table to normal queries when ENABLE ROW LEVEL SECURITY is set.",
              sourceUrl: "https://www.postgresql.org/docs/17/ddl-rowsecurity.html",
              supportStatus: "verified",
            },
          ],
          originalAngle: "Combine RLS with composite cross-tenant integrity triggers.",
        },
      },
      {
        agentRole: "linker",
        artifactType: "LinkPlan",
        payload: {
          internalLinks: [{ targetUrl: "https://omnirank.pycodeai.com/guides/supabase-auth", anchorContext: "scoped JWT authentication" }],
        },
      },
      {
        agentRole: "writer",
        artifactType: "DraftVersion",
        contentId: CONTENT_ID,
        contentVersionId: VERSION_ID,
        payload: { articleSchemaVersion: "1.0", title: "PostgreSQL 17 Multi-Tenant RLS Guide", blockCount: 14, wordCount: 1950 },
      },
      {
        agentRole: "image_maker",
        artifactType: "AssetPlan",
        payload: { assets: [{ slotId: "hero-1", mediaType: "infographic", altText: "PostgreSQL RLS policy flow", status: "planned" }] },
      },
      {
        agentRole: "video_maker",
        artifactType: "VideoVersion",
        payload: { title: "RLS Walkthrough", durationSeconds: 95, transcriptText: "How PostgreSQL evaluates row-level security policies.", captionsVerified: true },
      },
      {
        agentRole: "data_analyst",
        artifactType: "Dataset",
        payload: { datasetTitle: "Policy Overhead Benchmark", unitSystem: "ms", columns: ["query", "p95_ms"], rows: [{ query: "indexed_brand_lookup", p95_ms: 1.4 }], sourceProvenance: "pgbench isolated run" },
      },
      {
        agentRole: "diagram_maker",
        artifactType: "DiagramSpec",
        payload: { diagramTitle: "Tenant Boundary Check", diagramKind: "flowchart", nodesCount: 4, accessibleSummary: "JWT -> auth.uid() -> RLS -> rows", definition: "flowchart LR; JWT-->RLS;" },
      },
      {
        agentRole: "commerce",
        artifactType: "RevenuePlan",
        payload: { monetizationMode: "owned_product", disclosureText: null, approvedOffers: [] },
      },
      {
        agentRole: "inspector",
        artifactType: "AuditReport",
        contentId: CONTENT_ID,
        contentVersionId: VERSION_ID,
        policyVersion: "policy-2027.01",
        payload: {
          inspectedContentVersionId: VERSION_ID,
          evidenceIntegrityPassed: true,
          policyCompliancePassed: true,
          naturalKeywordsPassed: true,
          linksAndMediaPassed: true,
        },
      },
      {
        agentRole: "judge",
        artifactType: "JudgeDecision",
        contentId: CONTENT_ID,
        contentVersionId: VERSION_ID,
        policyVersion: "policy-2027.01",
        payload: {
          evaluatedContentVersionId: VERSION_ID,
          decision: "approve_ready",
          winnerCandidateLabel: "primary",
          overallReadinessScore: 91,
        },
      },
      {
        agentRole: "publisher",
        artifactType: "PublicationReceipt",
        contentId: CONTENT_ID,
        contentVersionId: VERSION_ID,
        policyVersion: "policy-2027.01",
        payload: {
          publishedContentVersionId: VERSION_ID,
          publishedPolicyVersion: "policy-2027.01",
          cmsPlatform: "wordpress",
          operation: "create_new",
          remotePostId: "wp-402",
          publishedUrl: "https://omnirank.pycodeai.com/blog/postgresql-rls",
          liveRenderVerified: true,
        },
      },
      {
        agentRole: "outreach",
        artifactType: "CampaignLeadEvent",
        payload: { eventName: "CAMPAIGN_DRAFTED", campaignId: "cmp-2027-01", channel: "linkedin", requiresHumanApprove: true },
      },
      {
        agentRole: "revenue",
        artifactType: "RevenuePack",
        payload: { windowStart: "2026-12-01", windowEnd: "2026-12-31", attributionAvailability: "not_configured", attributedRevenueUsd: null, aiAndOpsCostUsd: 0.12 },
      },
      {
        agentRole: "growth",
        artifactType: "PerformancePack",
        payload: { windowDays: 28, gscConnected: false, ga4Connected: false, metricsAvailability: "not_configured", impressions: null, clicks: null, sessions: null, proposedAction: "connect_analytics" },
      },
      {
        agentRole: "coach",
        artifactType: "CoachEvaluation",
        payload: { evaluationScope: "model_routing", benchmarkSampleSize: 25, recommendation: "hold", requiresHumanApproval: true, rationale: "Maintain current validated baseline." },
      },
    ];

    expect(validSamples).toHaveLength(24);
    for (const sample of validSamples) {
      const res = validateAgentArtifactInput({
        organizationId: ORG_ID,
        brandId: BRAND_ID,
        runId: RUN_ID,
        contentId: sample.contentId,
        contentVersionId: sample.contentVersionId,
        policyVersion: sample.policyVersion,
        agentRole: sample.agentRole,
        artifactType: sample.artifactType,
        version: 1,
        schemaVersion: "1.0",
        payload: sample.payload,
      });
      expect(res.valid, `Expected ${sample.agentRole} -> ${sample.artifactType} to pass`).toBe(true);
    }

    // Separation-of-duties check: Writer must NEVER emit JudgeDecision, ApprovalReceipt, or PublicationReceipt
    const forbiddenWriterJudge = validateAgentArtifactInput({
      organizationId: ORG_ID,
      brandId: BRAND_ID,
      contentId: CONTENT_ID,
      contentVersionId: VERSION_ID,
      policyVersion: "policy-2027.01",
      agentRole: "writer",
      artifactType: "JudgeDecision",
      version: 1,
      schemaVersion: "1.0",
      payload: {
        evaluatedContentVersionId: VERSION_ID,
        decision: "approve_ready",
        winnerCandidateLabel: "primary",
        overallReadinessScore: 99,
      },
    });
    expect(forbiddenWriterJudge.valid).toBe(false);
    if (!forbiddenWriterJudge.valid) {
      expect(forbiddenWriterJudge.errors.join(" ")).toContain("ROLE_ARTIFACT_MISMATCH");
    }

    // ApprovalReceipt requires exact matching contentVersionId & policyVersion
    const validApproval = validateAgentArtifactInput({
      organizationId: ORG_ID,
      brandId: BRAND_ID,
      contentId: CONTENT_ID,
      contentVersionId: VERSION_ID,
      policyVersion: "policy-2027.01",
      agentRole: "pilot",
      artifactType: "ApprovalReceipt",
      actorType: "human",
      version: 1,
      schemaVersion: "1.0",
      payload: {
        approvedContentVersionId: VERSION_ID,
        approvedPolicyVersion: "policy-2027.01",
        approvedByUserId: USER_ID,
        approvalScope: "cms_publish",
        approvedAt: nowIso,
      },
    });
    expect(validApproval.valid).toBe(true);
  });

  it("rejects missing schemaVersion, invalid version, missing policyVersion, missing exact contentVersionId, and envelope/payload version drift", () => {
    // 1. Missing schemaVersion
    const missingSchemaVer = validateAgentArtifactInput({
      organizationId: ORG_ID,
      brandId: BRAND_ID,
      agentRole: "radar",
      artifactType: "OpportunityPack",
      version: 1,
      schemaVersion: "   ",
      payload: { opportunities: [], evaluatedFeedsCount: 1 },
    });
    expect(missingSchemaVer.valid).toBe(false);

    // 2. Invalid artifact version (< 1)
    const zeroVersion = validateAgentArtifactInput({
      organizationId: ORG_ID,
      brandId: BRAND_ID,
      agentRole: "radar",
      artifactType: "OpportunityPack",
      version: 0,
      schemaVersion: "1.0",
      payload: { opportunities: [], evaluatedFeedsCount: 1 },
    });
    expect(zeroVersion.valid).toBe(false);

    // 3. JudgeDecision missing contentVersionId or policyVersion
    const judgeNoVersion = validateAgentArtifactInput({
      organizationId: ORG_ID,
      brandId: BRAND_ID,
      contentId: CONTENT_ID,
      agentRole: "judge",
      artifactType: "JudgeDecision",
      version: 1,
      schemaVersion: "1.0",
      payload: {
        evaluatedContentVersionId: VERSION_ID,
        decision: "approve_ready",
        winnerCandidateLabel: "primary",
        overallReadinessScore: 88,
      },
    });
    expect(judgeNoVersion.valid).toBe(false);
    if (!judgeNoVersion.valid) {
      expect(judgeNoVersion.errors.join(" ")).toContain("MISSING_EXACT_VERSION_BINDING");
      expect(judgeNoVersion.errors.join(" ")).toContain("MISSING_POLICY_VERSION");
    }

    // 4. PublicationReceipt where payload.publishedContentVersionId != envelope.contentVersionId
    const driftedPub = validateAgentArtifactInput({
      organizationId: ORG_ID,
      brandId: BRAND_ID,
      contentId: CONTENT_ID,
      contentVersionId: VERSION_ID,
      policyVersion: "policy-2027.01",
      agentRole: "publisher",
      artifactType: "PublicationReceipt",
      version: 1,
      schemaVersion: "1.0",
      payload: {
        publishedContentVersionId: "77777777-7777-4000-8000-777777777771",
        publishedPolicyVersion: "policy-2027.01",
        cmsPlatform: "wordpress",
        operation: "create_new",
        remotePostId: "wp-9",
        publishedUrl: "https://omnirank.pycodeai.com/blog/test",
        liveRenderVerified: true,
      },
    });
    expect(driftedPub.valid).toBe(false);
    if (!driftedPub.valid) {
      expect(driftedPub.errors.join(" ")).toContain("VERSION_MISMATCH");
    }

    // 5. Task request missing inputArtifacts[0].schemaVersion or missing contentVersionId for AuditReport
    const badTaskReq = validateAgentTaskRequest({
      runId: RUN_ID,
      organizationId: ORG_ID,
      brandId: BRAND_ID,
      stage: "needs_review",
      agentRole: "inspector",
      taskType: "full_quality_inspection",
      inputArtifacts: [{ artifactId: VERSION_ID, artifactType: "DraftVersion", version: 1, schemaVersion: "" }],
      expectedArtifactType: "AuditReport",
      schemaVersion: "1.0",
    });
    expect(badTaskReq.valid).toBe(false);
    if (!badTaskReq.valid) {
      expect(badTaskReq.errors.join(" ")).toContain("MISSING_EXACT_VERSION_BINDING");
      expect(badTaskReq.errors.join(" ")).toContain("MISSING_POLICY_VERSION");
    }
  });

  it("maintains 100% compatibility with pre-OR-R7-02 legacy workflow_runs, workflow_steps, and articles records", () => {
    const legacyRun = normalizeWorkflowRunRecord({
      id: RUN_ID,
      organization_id: ORG_ID,
      brand_id: BRAND_ID,
      workflow_type: "daily_idea_discovery",
      status: "succeeded",
      // pre-OR-R7-02 row: no lifecycle_stage, no content_id, no target_version_id, no policy_version, no schema_version
    });
    expect(legacyRun.isLegacyRecord).toBe(true);
    expect(legacyRun.lifecycleStage).toBe("verified");
    expect(legacyRun.mappedAgentRole).toBe("radar");
    expect(legacyRun.schemaVersion).toBe("1.0");
    expect(legacyRun.contentId).toBeNull();

    const legacyStep = normalizeWorkflowStepRecord({
      id: "88888888-8888-4000-8000-888888888881",
      run_id: RUN_ID,
      organization_id: ORG_ID,
      brand_id: BRAND_ID,
      step_name: "execute_growth_metrics_sync",
      status: "succeeded",
      // pre-OR-R7-02 row: no agent_role, no input_artifact_ids, no output_artifact_id, no schema_version
    });
    expect(legacyStep.isLegacyRecord).toBe(true);
    expect(legacyStep.agentRole).toBe("growth");
    expect(legacyStep.agentDisplayName).toBe("Growth");
    expect(legacyStep.schemaVersion).toBe("1.0");

    const legacyArticle = normalizeLegacyArticleLineage(
      {
        id: CONTENT_ID,
        organization_id: ORG_ID,
        brand_id: BRAND_ID,
        schema_version: "1.0",
        metadata: {},
      },
      {
        id: VERSION_ID,
        schema_version: "1.0",
      }
    );
    expect(legacyArticle.organizationId).toBe(ORG_ID);
    expect(legacyArticle.brandId).toBe(BRAND_ID);
    expect(legacyArticle.contentId).toBe(CONTENT_ID);
    expect(legacyArticle.contentVersionId).toBe(VERSION_ID);
    expect(legacyArticle.policyVersion).toBeNull();
  });
});

const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);

describe.skipIf(!hasPg)("OR-R7-02 — Real PostgreSQL 17 RLS, Cross-Tenant Denial, Missing Version Gates & Legacy Worker Execution", () => {
  let pgGateway: PgSupabaseGatewayHandle;
  let apiServer: Server;
  let apiBaseUrl: string;
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    pgGateway = await startPgSupabaseGateway();
    for (const k of [
      "NODE_ENV",
      "DEMO_MODE",
      "SUPABASE_URL",
      "VITE_SUPABASE_URL",
      "SUPABASE_SECRET_KEY",
      "VITE_SUPABASE_PUBLISHABLE_KEY",
    ]) {
      savedEnv[k] = process.env[k];
    }
    process.env.NODE_ENV = "production";
    process.env.DEMO_MODE = "false";
    process.env.SUPABASE_URL = pgGateway.url;
    process.env.VITE_SUPABASE_URL = pgGateway.url;
    process.env.SUPABASE_SECRET_KEY = pgGateway.serviceKey;
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = pgGateway.anonKey;

    const app = buildContractTestApp();
    await new Promise<void>((resolve) => {
      apiServer = app.listen(0, "127.0.0.1", () => {
        const addr = apiServer.address() as AddressInfo;
        apiBaseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      apiServer.close((err) => (err ? reject(err) : resolve()));
    });
    await pgGateway.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("enforces cross-tenant & cross-brand denial, viewer read-only RBAC, missing-version rejection, artifact immutability, idempotency, and pre-OR-R7-02 worker compatibility", async () => {
    // 1. Unauthenticated requests MUST fail closed with 401
    const anonReg = await fetch(`${apiBaseUrl}/api/workflow/agents/registry`);
    expect(anonReg.status).toBe(401);

    // 2. Create two isolated tenants (User A -> Org A [Brand A1, Brand A2], User B -> Org B [Brand B1]) + Viewer V on Brand A1
    const adminSupa = createClient(pgGateway.url, pgGateway.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const anonSupa = createClient(pgGateway.url, pgGateway.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const uid = crypto.randomUUID().slice(0, 8);
    const emailA = `r702-a-${uid}@staging.local`;
    const emailB = `r702-b-${uid}@staging.local`;
    const emailViewer = `r702-v-${uid}@staging.local`;
    const pw = "StrongPass!R702_99";

    const [signA, signB, signV] = await Promise.all([
      anonSupa.auth.signUp({ email: emailA, password: pw, options: { data: { full_name: "Tenant A Owner" } } }),
      anonSupa.auth.signUp({ email: emailB, password: pw, options: { data: { full_name: "Tenant B Owner" } } }),
      anonSupa.auth.signUp({ email: emailViewer, password: pw, options: { data: { full_name: "Tenant A Viewer" } } }),
    ]);
    expect(signA.error).toBeNull();
    expect(signB.error).toBeNull();
    expect(signV.error).toBeNull();

    const tokenA = signA.data.session!.access_token;
    const userAId = signA.data.user!.id;
    const tokenB = signB.data.session!.access_token;
    const tokenViewer = signV.data.session!.access_token;
    const viewerId = signV.data.user!.id;

    const headersA = { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" };
    const headersB = { Authorization: `Bearer ${tokenB}`, "Content-Type": "application/json" };
    const headersViewer = { Authorization: `Bearer ${tokenViewer}`, "Content-Type": "application/json" };

    // Bootstrap Org A (Brand A1 + Brand A2) and Org B (Brand B1)
    const orgARes = await fetch(`${apiBaseUrl}/api/tenancy/organizations`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ name: "ALLIN Org A", slug: `allin-org-a-${uid}` }),
    });
    expect(orgARes.status).toBe(201);
    const orgAId = (await orgARes.json()).organization.id as string;

    await adminSupa.from("org_subscriptions").upsert(
      { organization_id: orgAId, plan_code: "starter_monthly", status: "active" },
      { onConflict: "organization_id" }
    );

    const brandA1Res = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgAId}/brands`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ name: "PyCodeAI Brand A1", slug: `brand-a1-${uid}`, primaryDomain: "pycodeai.com" }),
    });
    expect(brandA1Res.status).toBe(201);
    const brandA1Id = (await brandA1Res.json()).brand.id as string;

    const brandA2Res = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgAId}/brands`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ name: "Altequal Brand A2", slug: `brand-a2-${uid}`, primaryDomain: "altequal.com" }),
    });
    expect(brandA2Res.status).toBe(201);
    const brandA2Id = (await brandA2Res.json()).brand.id as string;

    // Add Viewer user to Org A as member + Brand A1 as viewer only
    await adminSupa.from("organization_members").insert({
      organization_id: orgAId,
      user_id: viewerId,
      role: "member",
    });
    await adminSupa.from("brand_members").insert({
      brand_id: brandA1Id,
      user_id: viewerId,
      role: "viewer",
    });

    const orgBRes = await fetch(`${apiBaseUrl}/api/tenancy/organizations`, {
      method: "POST",
      headers: headersB,
      body: JSON.stringify({ name: "Foreign Org B", slug: `foreign-org-b-${uid}` }),
    });
    expect(orgBRes.status).toBe(201);
    const orgBId = (await orgBRes.json()).organization.id as string;

    const brandB1Res = await fetch(`${apiBaseUrl}/api/tenancy/organizations/${orgBId}/brands`, {
      method: "POST",
      headers: headersB,
      body: JSON.stringify({ name: "Foreign Brand B1", slug: `brand-b1-${uid}`, primaryDomain: "foreign.example" }),
    });
    expect(brandB1Res.status).toBe(201);
    const brandB1Id = (await brandB1Res.json()).brand.id as string;

    // 3. Authenticated 24-agent registry endpoint returns all 24 canonical English roles
    const regRes = await fetch(`${apiBaseUrl}/api/workflow/agents/registry`, { headers: headersA });
    expect(regRes.status).toBe(200);
    const regJson = await regRes.json();
    expect(regJson.totalRoles).toBe(24);
    expect(regJson.roles.map((r: { displayName: string }) => r.displayName)).toContain("Brand Atlas");
    expect(regJson.roles.map((r: { displayName: string }) => r.displayName)).toContain("Judge");

    // 3b. Task request validation endpoint: valid (200), missing version (422), cross-tenant body (403)
    const validTaskRes = await fetch(`${apiBaseUrl}/api/workflow/tasks/validate/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        runId: crypto.randomUUID(),
        organizationId: orgAId,
        brandId: brandA1Id,
        stage: "running",
        agentRole: "radar",
        taskType: "daily_idea_discovery",
        inputArtifacts: [],
        expectedArtifactType: "OpportunityPack",
        schemaVersion: "1.0",
      }),
    });
    expect(validTaskRes.status).toBe(200);

    const missingVerTaskRes = await fetch(`${apiBaseUrl}/api/workflow/tasks/validate/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        runId: crypto.randomUUID(),
        organizationId: orgAId,
        brandId: brandA1Id,
        stage: "needs_review",
        agentRole: "judge",
        taskType: "judge_candidates",
        expectedArtifactType: "JudgeDecision",
        schemaVersion: "1.0",
        // missing contentId, contentVersionId, and policyVersion!
      }),
    });
    expect(missingVerTaskRes.status).toBe(422);

    const crossTenantTaskRes = await fetch(`${apiBaseUrl}/api/workflow/tasks/validate/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        runId: crypto.randomUUID(),
        organizationId: orgBId, // Foreign Org B ID injected into Brand A1 route!
        brandId: brandA1Id,
        stage: "running",
        agentRole: "radar",
        taskType: "daily_idea_discovery",
        expectedArtifactType: "OpportunityPack",
        schemaVersion: "1.0",
      }),
    });
    expect(crossTenantTaskRes.status).toBe(403);

    // 4. Create real Articles + Versions on Brand A1 (Article 1 + v1, Article 2 + v1) and Brand B1
    const artA1Res = await fetch(`${apiBaseUrl}/api/articles/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ title: "Brand A1 Article 1", slug: `a1-art1-${uid}`, organizationId: orgAId }),
    });
    expect(artA1Res.status).toBe(201);
    const artA1Id = (await artA1Res.json()).article.id as string;

    const envA1: ArticleEnvelope = {
      schemaVersion: ARTICLE_SCHEMA_VERSION,
      articleId: artA1Id,
      brandId: brandA1Id,
      title: "Brand A1 Article 1",
      slug: `a1-art1-${uid}`,
      locale: "en",
      seo: { primaryKeyword: "postgresql rls" },
      geo: {},
      document: {
        blocks: [
          {
            id: crypto.randomUUID(),
            type: "paragraph",
            schemaVersion: ARTICLE_SCHEMA_VERSION,
            content: { text: "Verified paragraph." },
            attributes: {},
            sourceRefs: [],
            evidenceRefs: [],
            provenance: { createdBy: userAId, createdAt: new Date().toISOString() },
          },
        ],
      },
      sources: [],
      relationships: [],
      metadata: { status: "drafting" },
      provenance: { createdBy: userAId, createdAt: new Date().toISOString() },
    };

    const verA1Res = await fetch(`${apiBaseUrl}/api/articles/${brandA1Id}/${artA1Id}/versions`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ content: envA1, label: "v1", organizationId: orgAId }),
    });
    expect(verA1Res.status).toBe(201);
    const verA1Id = (await verA1Res.json()).version.id as string;

    // Second article on Brand A1 to test cross-article version mismatch rejection!
    const artA1SecondRes = await fetch(`${apiBaseUrl}/api/articles/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({ title: "Brand A1 Article 2", slug: `a1-art2-${uid}`, organizationId: orgAId }),
    });
    expect(artA1SecondRes.status).toBe(201);
    const artA1SecondId = (await artA1SecondRes.json()).article.id as string;

    // Foreign article on Brand B1
    const artB1Res = await fetch(`${apiBaseUrl}/api/articles/${brandB1Id}`, {
      method: "POST",
      headers: headersB,
      body: JSON.stringify({ title: "Foreign Brand B1 Article", slug: `b1-art1-${uid}`, organizationId: orgBId }),
    });
    expect(artB1Res.status).toBe(201);
    const artB1Id = (await artB1Res.json()).article.id as string;

    // 5. Persist valid version-bound JudgeDecision artifact on Brand A1 (with idempotency check)
    const idemKey = `judge:${artA1Id}:${verA1Id}:v1`;
    const validJudgeBody = {
      organizationId: orgAId,
      brandId: brandA1Id,
      contentId: artA1Id,
      contentVersionId: verA1Id,
      policyVersion: "policy-2027.01",
      stage: "needs_review",
      agentRole: "judge",
      artifactType: "JudgeDecision",
      status: "completed",
      version: 1,
      schemaVersion: "1.0",
      idempotencyKey: idemKey,
      payload: {
        evaluatedContentVersionId: verA1Id,
        decision: "approve_ready",
        winnerCandidateLabel: "primary",
        overallReadinessScore: 92,
        requiredFixes: [],
      },
    };

    const createArtRes = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify(validJudgeBody),
    });
    expect(createArtRes.status).toBe(201);
    const createdArtifact = (await createArtRes.json()).artifact;
    expect(createdArtifact.agentDisplayName).toBe("Judge");
    expect(createdArtifact.contentId).toBe(artA1Id);
    expect(createdArtifact.contentVersionId).toBe(verA1Id);
    expect(createdArtifact.policyVersion).toBe("policy-2027.01");

    // Duplicate retry with same idempotencyKey returns 200 deduplicated without creating a 2nd row
    const retryArtRes = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify(validJudgeBody),
    });
    expect(retryArtRes.status).toBe(200);
    const retryJson = await retryArtRes.json();
    expect(retryJson.deduplicated).toBe(true);
    expect(retryJson.artifact.id).toBe(createdArtifact.id);

    // 6. Missing version rejection over HTTP (422) AND raw PostgreSQL check constraint (23514)
    const missingVerHttp = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        organizationId: orgAId,
        brandId: brandA1Id,
        contentId: artA1Id,
        // contentVersionId intentionally omitted!
        policyVersion: "policy-2027.01",
        agentRole: "pilot",
        artifactType: "ApprovalReceipt",
        version: 1,
        schemaVersion: "1.0",
        payload: {
          approvedContentVersionId: verA1Id,
          approvedPolicyVersion: "policy-2027.01",
          approvedByUserId: userAId,
          approvalScope: "cms_publish",
          approvedAt: "2027-01-02T12:00:00.000Z",
        },
      }),
    });
    expect(missingVerHttp.status).toBe(422);

    const userASupa = createClient(pgGateway.url, pgGateway.anonKey, {
      global: { headers: { Authorization: `Bearer ${tokenA}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: dbMissingVersionErr } = await userASupa.from("agent_artifacts").insert({
      organization_id: orgAId,
      brand_id: brandA1Id,
      content_id: artA1Id,
      content_version_id: null, // Violates agent_artifacts_exact_version_gate_check!
      policy_version: "policy-2027.01",
      agent_role: "judge",
      artifact_type: "Scorecard",
      version: 1,
      schema_version: "1.0",
      payload: { overallScore: 90 },
    });
    expect(dbMissingVersionErr).not.toBeNull();
    expect(dbMissingVersionErr!.code).toBe("23514");

    // 7. Cross-Tenant, Cross-Brand, Cross-Article Version & Unauthorized-Role Denial
    // 7a. User B (Tenant B) denied GET and POST on Tenant A's Brand A1 (403 + 0 rows via direct RLS)
    const userBReadA1 = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA1Id}`, {
      headers: headersB,
    });
    expect(userBReadA1.status).toBe(403);

    const userBWriteA1 = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA1Id}`, {
      method: "POST",
      headers: headersB,
      body: JSON.stringify({
        agentRole: "radar",
        artifactType: "OpportunityPack",
        version: 1,
        schemaVersion: "1.0",
        payload: { opportunities: [], evaluatedFeedsCount: 0 },
      }),
    });
    expect(userBWriteA1.status).toBe(403);

    const userBSupa = createClient(pgGateway.url, pgGateway.anonKey, {
      global: { headers: { Authorization: `Bearer ${tokenB}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: leakedToB } = await userBSupa
      .from("agent_artifacts")
      .select("id")
      .eq("brand_id", brandA1Id);
    expect(leakedToB ?? []).toHaveLength(0);

    // 7b. User A attempting to write an artifact on Brand A1 referencing Foreign Tenant B's article (403)
    const crossTenantContentRef = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        organizationId: orgAId,
        brandId: brandA1Id,
        contentId: artB1Id, // Belongs to Foreign Org B!
        agentRole: "writer",
        artifactType: "DraftVersion",
        version: 1,
        schemaVersion: "1.0",
        payload: { articleSchemaVersion: "1.0", title: "Cross-tenant probe", blockCount: 1, wordCount: 10 },
      }),
    });
    expect(crossTenantContentRef.status).toBe(403);

    // 7c. User A attempting to pair Article 2 (`artA1SecondId`) with Article 1's version (`verA1Id`) fails closed (403)
    const crossArticleVersionRef = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA1Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        organizationId: orgAId,
        brandId: brandA1Id,
        contentId: artA1SecondId,
        contentVersionId: verA1Id, // Belongs to artA1Id, NOT artA1SecondId!
        policyVersion: "policy-2027.01",
        agentRole: "inspector",
        artifactType: "AuditReport",
        version: 1,
        schemaVersion: "1.0",
        payload: {
          inspectedContentVersionId: verA1Id,
          evidenceIntegrityPassed: true,
          policyCompliancePassed: true,
          naturalKeywordsPassed: true,
          linksAndMediaPassed: true,
        },
      }),
    });
    expect(crossArticleVersionRef.status).toBe(403);

    // 7d. User A attempting to link Brand A1's artifact as parentArtifactId inside Brand A2 fails closed (403)
    const crossBrandParentRef = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA2Id}`, {
      method: "POST",
      headers: headersA,
      body: JSON.stringify({
        organizationId: orgAId,
        brandId: brandA2Id,
        parentArtifactId: createdArtifact.id, // Belongs to brandA1Id!
        agentRole: "radar",
        artifactType: "OpportunityPack",
        version: 1,
        schemaVersion: "1.0",
        payload: { opportunities: [], evaluatedFeedsCount: 0 },
      }),
    });
    expect(crossBrandParentRef.status).toBe(403);

    // 7e. Viewer on Brand A1 CAN read artifacts (200) but CANNOT write artifacts (403)
    const viewerRead = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA1Id}`, {
      headers: headersViewer,
    });
    expect(viewerRead.status).toBe(200);
    expect((await viewerRead.json()).artifacts).toHaveLength(1);

    const viewerWrite = await fetch(`${apiBaseUrl}/api/workflow/artifacts/${brandA1Id}`, {
      method: "POST",
      headers: headersViewer,
      body: JSON.stringify({
        agentRole: "radar",
        artifactType: "OpportunityPack",
        version: 1,
        schemaVersion: "1.0",
        payload: { opportunities: [], evaluatedFeedsCount: 0 },
      }),
    });
    expect(viewerWrite.status).toBe(403);

    // 7f. Artifact immutability: attempting to mutate a persisted artifact's payload fails closed
    const { error: mutateErr } = await adminSupa
      .from("agent_artifacts")
      .update({ payload: { tampered: true } })
      .eq("id", createdArtifact.id);
    expect(mutateErr).not.toBeNull();
    expect(mutateErr!.message).toContain("immutability");

    // 8. Old-Record Compatibility: Pre-OR-R7-02 `workflow_runs` & `workflow_steps` rows without new columns
    // 8a. Historical completed pre-OR-R7-02 run + step (lifecycle_stage = NULL, agent_role = NULL)
    const { data: legacyHistoricalRun, error: legHistErr } = await adminSupa
      .from("workflow_runs")
      .insert({
        organization_id: orgAId,
        brand_id: brandA1Id,
        workflow_type: "daily_idea_discovery",
        idempotency_key: `legacy-hist-${uid}`,
        status: "succeeded",
        lifecycle_stage: null,
        payload: {},
        result_summary: { discovered: 2, persisted: 2, feedErrors: 0 },
      })
      .select("id")
      .single();
    expect(legHistErr).toBeNull();

    const { error: legStepErr } = await adminSupa.from("workflow_steps").insert({
      organization_id: orgAId,
      brand_id: brandA1Id,
      run_id: legacyHistoricalRun!.id,
      step_name: "execute_daily_idea_discovery",
      step_order: 1,
      status: "succeeded",
      agent_role: null,
      output_summary: { discovered: 2 },
    });
    expect(legStepErr).toBeNull();

    const histChainRes = await fetch(
      `${apiBaseUrl}/api/workflow/runs/${brandA1Id}/${legacyHistoricalRun!.id}/artifacts`,
      { headers: headersA }
    );
    expect(histChainRes.status).toBe(200);
    const histChain = await histChainRes.json();
    expect(histChain.run.isLegacyRecord).toBe(true);
    expect(histChain.run.lifecycleStage).toBe("verified");
    expect(histChain.run.mappedAgentRole).toBe("radar");
    expect(histChain.steps[0].isLegacyRecord).toBe(true);
    expect(histChain.steps[0].agentRole).toBe("radar");

    // 8b. Queued pre-OR-R7-02 `website_knowledge_sync` run (omitting all OR-R7-02 columns) executed by existing worker
    const { data: legacyQueuedRun, error: legQueueErr } = await userASupa
      .from("workflow_runs")
      .insert({
        organization_id: orgAId,
        brand_id: brandA1Id,
        workflow_type: "website_knowledge_sync",
        idempotency_key: `legacy-queued-${uid}`,
        status: "queued",
        attempts: 0,
        payload: {},
        triggered_by: userAId,
      })
      .select("id")
      .single();
    expect(legQueueErr).toBeNull();

    const batch = await executeWorkflowWorkerBatch(`r702-worker-${uid}`, 5, brandA1Id);
    expect(batch.succeeded).toBe(1);

    // Verify existing worker mapped `website_knowledge_sync` -> `brand_atlas`, tagged step, and persisted typed `BrandPack`!
    const execChainRes = await fetch(
      `${apiBaseUrl}/api/workflow/runs/${brandA1Id}/${legacyQueuedRun!.id}/artifacts`,
      { headers: headersA }
    );
    expect(execChainRes.status).toBe(200);
    const execChain = await execChainRes.json();
    expect(execChain.run.lifecycleStage).toBe("verified");
    expect(execChain.steps.length).toBeGreaterThanOrEqual(1);
    const brandAtlasStep = execChain.steps.find(
      (s: { agentRole: string }) => s.agentRole === "brand_atlas"
    );
    expect(brandAtlasStep).toBeDefined();
    const brandPackArtifact = execChain.artifacts.find(
      (a: { artifactType: string }) => a.artifactType === "BrandPack"
    );
    expect(brandPackArtifact).toBeDefined();
    expect(brandPackArtifact.agentRole).toBe("brand_atlas");
    expect(brandPackArtifact.agentDisplayName).toBe("Brand Atlas");
    expect(brandAtlasStep.outputArtifactId).toBe(brandPackArtifact.id);
  });
});
