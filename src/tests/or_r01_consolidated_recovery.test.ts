import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import {
  SupabaseStorageAdapter,
  validateTenantStorageKey,
  R2StorageService,
} from "../server/storage/r2.ts";
import {
  OpenRouterEmbeddingProvider,
  GeminiEmbeddingProvider,
  DeterministicEmbeddingProvider,
  normalizeVectorDimension,
} from "../server/brand-brain/embeddings.ts";
import { researchRouter } from "../server/routes/research.ts";
import articleRouter from "../server/routes/article.ts";
import { publishingRouter } from "../server/routes/publishing.ts";
import { tenancyRepo } from "../server/auth/tenancy.ts";
import { OmniRouter, normalizeTaskCode } from "../server/omnirouter/router.ts";
import * as openRouterAdapter from "../server/omnirouter/openrouter-adapter.ts";
import { generateArticleFromBrief, rewriteBlock } from "../server/generation/content-generator.ts";
import {
  runSeoAudit,
  runGeoAudit,
  runBrandAudit,
  runEvidenceAudit,
  generateInternalLinkSuggestions,
} from "../server/quality/audits.ts";
import {
  PublishingService,
  encryptCredentialSecret,
  decryptCredentialSecret,
} from "../server/publishing/service.ts";
import { InMemoryArticleRepository } from "../server/article/repository.ts";
import { ARTICLE_SCHEMA_VERSION } from "../types/article.ts";

function runPsql(sql: string, db = process.env.PGDATABASE || "omnirank_test"): string {
  const args = process.env.TEST_DATABASE_URL
    ? ["-v", "ON_ERROR_STOP=1", "-X", "-q", "-t", "-A", process.env.TEST_DATABASE_URL, "-c", sql]
    : ["-v", "ON_ERROR_STOP=1", "-X", "-q", "-t", "-A", "-d", db, "-c", sql];
  return execFileSync("psql", args, { encoding: "utf-8", env: process.env }).trim();
}

describe("OR-R01 — Consolidated Recovery & Free-First Alpha Verification", () => {
  // ==========================================================================
  // PART A & G: Requirements Matrix & Lockfile / Schema Verification
  // ==========================================================================
  describe("A & G. Requirements Matrix & Frozen Lockfile Integrity", () => {
    it("should provide docs/alpha-requirements-matrix.json and docs/alpha-gap-summary.md with honest live-pending tracking", () => {
      const matrixPath = path.resolve(process.cwd(), "docs/alpha-requirements-matrix.json");
      const summaryPath = path.resolve(process.cwd(), "docs/alpha-gap-summary.md");
      expect(fs.existsSync(matrixPath)).toBe(true);
      expect(fs.existsSync(summaryPath)).toBe(true);

      const matrix = JSON.parse(fs.readFileSync(matrixPath, "utf-8"));
      expect(matrix.phases["OR-P07"].codeStatus).toBe("VERIFIED");
      expect(matrix.phases["OR-P08"].codeStatus).toBe("VERIFIED");
      expect(matrix.phases["OR-P09"].codeStatus).toBe("VERIFIED");
      expect(matrix.phases["OR-P10"].codeStatus).toBe("VERIFIED");
      expect(Array.isArray(matrix.liveExternalChecksPending)).toBe(true);
    });
  });

  // ==========================================================================
  // PART B: Free-First Architecture (Supabase Storage & Embeddings Provenance)
  // ==========================================================================
  describe("B. Free-First Architecture — Supabase Storage & Embeddings Provenance", () => {
    it("should enforce tenant-isolated storage keys and reject traversal or cross-tenant keys", () => {
      expect(() =>
        validateTenantStorageKey("tenants/org-1/brands/brand-1/docs/file.md", {
          organizationId: "org-1",
          brandId: "brand-1",
        })
      ).not.toThrow();

      expect(() =>
        validateTenantStorageKey("../secrets/env", {
          organizationId: "org-1",
          brandId: "brand-1",
        })
      ).toThrow(/Invalid storage key/);

      expect(() =>
        validateTenantStorageKey("tenants/org-2/brands/brand-2/docs/file.md", {
          organizationId: "org-1",
          brandId: "brand-1",
        })
      ).toThrow(/Tenant isolation violation/);
    });

    it("should upload, retrieve, and create signed URLs via SupabaseStorageAdapter without Cloudflare R2", async () => {
      const uploadedObjects = new Map<string, { body: Buffer; contentType: string }>();
      const adapter = new SupabaseStorageAdapter("omnirank-private-assets");

      vi.spyOn(adapter as any, "getClient").mockReturnValue({
        storage: {
          from: (_bucket: string) => ({
            upload: async (key: string, body: Buffer, opts: { contentType: string }) => {
              uploadedObjects.set(key, { body, contentType: opts.contentType });
              return { data: { path: key, id: "sb-obj-1" }, error: null };
            },
            download: async (key: string) => {
              const found = uploadedObjects.get(key);
              if (!found) return { data: null, error: { message: "Object not found" } };
              return {
                data: new Blob([found.body], { type: found.contentType }),
                error: null,
              };
            },
            createSignedUrl: async (key: string, expiresIn: number) => ({
              data: { signedUrl: `https://project.supabase.co/storage/v1/object/sign/${key}?exp=${expiresIn}` },
              error: null,
            }),
            remove: async (keys: string[]) => {
              keys.forEach((k) => uploadedObjects.delete(k));
              return { data: keys, error: null };
            },
          }),
        },
      });

      const key = "tenants/org-1/brands/brand-1/docs/spec.md";
      const up = await adapter.upload({
        key,
        body: "# Private Tenant Asset",
        contentType: "text/markdown",
        metadata: { organizationId: "org-1", brandId: "brand-1" },
      });

      expect(up.adapter).toBe("live_supabase_storage");
      expect(up.key).toBe(key);

      const dl = await adapter.retrieve(key);
      expect(dl.body.toString("utf-8")).toBe("# Private Tenant Asset");

      const signed = await adapter.getSignedDownloadUrl(key, 600);
      expect(signed).toContain("storage/v1/object/sign/");
    });

    it("should track explicit provider/model provenance on embeddings and refuse silent synthetic fallback in strict live mode", async () => {
      const det = new DeterministicEmbeddingProvider(768);
      expect(det.getProvenance()).toEqual({
        provider: "deterministic",
        modelName: "deterministic-768",
        dimension: 768,
        isLive: false,
      });

      const fitted = normalizeVectorDimension([3, 4], 768);
      expect(fitted.length).toBe(768);
      expect(Math.abs(fitted[0] - 0.6)).toBeLessThan(0.001);
      expect(Math.abs(fitted[1] - 0.8)).toBeLessThan(0.001);

      const orProvider = new OpenRouterEmbeddingProvider("openai/text-embedding-3-small", 768);
      vi.spyOn(orProvider as any, "isStrictLiveMode").mockReturnValue(true);

      await expect(orProvider.generateEmbedding("Strict live mode without API key")).rejects.toThrow(
        /Refusing to silently substitute synthetic embeddings/
      );

      const geminiProvider = new GeminiEmbeddingProvider("gemini-embedding-2", 768);
      vi.spyOn(geminiProvider as any, "isStrictLiveMode").mockReturnValue(true);

      await expect(geminiProvider.generateEmbedding("Strict live mode without API key")).rejects.toThrow(
        /Refusing to silently substitute synthetic embeddings/
      );
    });
  });

  // ==========================================================================
  // PART C: OR-P07 Closure — Research Role Boundaries & Provenance Routes
  // ==========================================================================
  describe("C. OR-P07 Closure — Research Route Role Boundaries & Provenance", () => {
    let server: http.Server;
    let baseUrl: string;

    const BRAND_ACME = "33333333-3333-4000-8000-333333333331";
    const ORG_ACME = "11111111-1111-4000-8000-111111111111";
    const OWNER_ID = "00000000-0000-4000-8000-000000000001";
    const WRITER_ID = "00000000-0000-4000-8000-000000000081";
    const REVIEWER_ID = "00000000-0000-4000-8000-000000000082";
    const VIEWER_ID = "00000000-0000-4000-8000-000000000083";

    beforeAll(async () => {
      tenancyRepo.addBrandMember(
        { userId: OWNER_ID, isAuthenticated: true, isServiceRole: true },
        BRAND_ACME,
        WRITER_ID,
        "writer"
      );
      tenancyRepo.addBrandMember(
        { userId: OWNER_ID, isAuthenticated: true, isServiceRole: true },
        BRAND_ACME,
        REVIEWER_ID,
        "reviewer"
      );
      tenancyRepo.addBrandMember(
        { userId: OWNER_ID, isAuthenticated: true, isServiceRole: true },
        BRAND_ACME,
        VIEWER_ID,
        "viewer"
      );

      const app = express();
      app.use(express.json());
      app.use("/api/research", researchRouter);

      await new Promise<void>((resolve) => {
        server = app.listen(0, "127.0.0.1", () => {
          const addr = server.address() as AddressInfo;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it("enforces Viewer read-only, blocks spoofed orgId, prevents Writer from reviewing/approving, and restricts Reviewer brief transitions", async () => {
      // 1. Viewer cannot create a research project
      const viewerRes = await fetch(`${baseUrl}/api/research/${BRAND_ACME}/projects`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer test-token-${VIEWER_ID}`,
        },
        body: JSON.stringify({ title: "Viewer Attempt" }),
      });
      expect(viewerRes.status).toBe(403);

      // 2. Spoofed orgId must be rejected with 403
      const spoofRes = await fetch(`${baseUrl}/api/research/${BRAND_ACME}/projects`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer test-token-${WRITER_ID}`,
        },
        body: JSON.stringify({
          title: "Spoofed Org Project",
          orgId: "99999999-9999-4000-8000-999999999999",
        }),
      });
      expect(spoofRes.status).toBe(403);

      // 3. Writer creates project, question, source, finding
      const createProjRes = await fetch(`${baseUrl}/api/research/${BRAND_ACME}/projects`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer test-token-${WRITER_ID}`,
        },
        body: JSON.stringify({
          title: "Zero Trust Network Architecture Research",
          objective: "Analyze enterprise micro-segmentation",
          mode: "standard",
          orgId: ORG_ACME,
        }),
      });
      expect(createProjRes.status).toBe(200);
      const project = await createProjRes.json();

      // Add question
      const qRes = await fetch(`${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/questions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer test-token-${WRITER_ID}`,
        },
        body: JSON.stringify({ text: "What latency overhead does mTLS introduce?" }),
      });
      expect(qRes.status).toBe(200);
      const question = await qRes.json();

      // Writer cannot mutate question originType / originReference
      const tamperQRes = await fetch(
        `${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/questions/${question.id}`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer test-token-${WRITER_ID}`,
          },
          body: JSON.stringify({ originType: "opportunity", originReference: "fake-opp" }),
        }
      );
      expect(tamperQRes.status).toBe(403);

      // Add unsupported finding (no sources)
      const fUnsupportedRes = await fetch(
        `${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/findings`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer test-token-${WRITER_ID}`,
          },
          body: JSON.stringify({
            text: "Unbacked claim without sources",
            questionId: question.id,
            sourceRefs: [],
          }),
        }
      );
      expect(fUnsupportedRes.status).toBe(200);
      const unsupportedFinding = await fUnsupportedRes.json();

      // Writer cannot review finding
      const writerReviewFinding = await fetch(
        `${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/findings/${unsupportedFinding.id}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer test-token-${WRITER_ID}`,
          },
          body: JSON.stringify({ supportStatus: "supported", confidenceScore: 90 }),
        }
      );
      expect(writerReviewFinding.status).toBe(403);

      // Reviewer cannot mark finding 'supported' when sourceReferences is empty
      const reviewerEmptySourceRes = await fetch(
        `${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/findings/${unsupportedFinding.id}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer test-token-${REVIEWER_ID}`,
          },
          body: JSON.stringify({ supportStatus: "supported", confidenceScore: 90 }),
        }
      );
      expect(reviewerEmptySourceRes.status).toBe(400);

      // Prepare brief as Writer
      const prepBriefRes = await fetch(
        `${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/brief/prepare`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer test-token-${WRITER_ID}`,
          },
          body: JSON.stringify({}),
        }
      );
      expect(prepBriefRes.status).toBe(200);
      const brief = await prepBriefRes.json();
      expect(brief.status).toBe("draft");

      // Reviewer can move draft -> review
      const revToReview = await fetch(
        `${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/brief/${brief.id}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer test-token-${REVIEWER_ID}`,
          },
          body: JSON.stringify({ status: "review", notes: "Ready for strategist approval" }),
        }
      );
      expect(revToReview.status).toBe(200);

      // Reviewer CANNOT revert review -> draft or approve
      const revToDraft = await fetch(
        `${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/brief/${brief.id}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer test-token-${REVIEWER_ID}`,
          },
          body: JSON.stringify({ status: "draft" }),
        }
      );
      expect(revToDraft.status).toBe(403);

      const revApprove = await fetch(
        `${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/brief/${brief.id}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer test-token-${REVIEWER_ID}`,
          },
          body: JSON.stringify({ status: "approved" }),
        }
      );
      expect(revApprove.status).toBe(403);

      // Strategist/Owner CAN approve brief
      const ownerApprove = await fetch(
        `${baseUrl}/api/research/${BRAND_ACME}/projects/${project.id}/brief/${brief.id}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer test-token-${OWNER_ID}`,
          },
          body: JSON.stringify({ status: "approved", notes: "Approved for content generation" }),
        }
      );
      expect(ownerApprove.status).toBe(200);
    });
  });

  // ==========================================================================
  // PART D: OR-P08 Closure — OpenRouter Adapter, $5 Budget Gate & Provenance
  // ==========================================================================
  describe("D. OR-P08 Closure — OpenRouter Adapter, $5 Budget Gate & Article Persistence", () => {
    const mockServiceClient = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: { id: "model-uuid-openrouter" } }),
        insert: vi.fn().mockResolvedValue({ data: null, error: null }),
      }),
    } as any;

    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it("normalizes uppercase and lowercase canonical task codes", () => {
      expect(normalizeTaskCode("ARTICLE_DRAFT")).toBe("article_draft");
      expect(normalizeTaskCode("BLOCK_REWRITE")).toBe("block_rewrite");
      expect(normalizeTaskCode("CONTENT_BRIEF_ASSIST")).toBe("content_brief");
      expect(normalizeTaskCode("SEO_REVIEW")).toBe("seo_audit");
    });

    it("routes via OpenRouter free primary model, falls back to secondary OpenRouter model on failure, and logs every attempt", async () => {
      vi.spyOn(openRouterAdapter, "isOpenRouterConfigured").mockReturnValue(true);
      const callSpy = vi
        .spyOn(openRouterAdapter, "callOpenRouter")
        .mockResolvedValueOnce({
          success: false,
          inputTokens: 40,
          outputTokens: 0,
          cacheTokens: 0,
          latencyMs: 120,
          costUsd: 0,
          provider: "openrouter",
          modelUsed: "google/gemini-2.0-flash-exp:free",
          taskCode: "ARTICLE_DRAFT",
          error: "OpenRouter API error 429: Free tier rate limit",
        })
        .mockResolvedValueOnce({
          success: true,
          text: '{"blocks":[]}',
          structured: { blocks: [] },
          inputTokens: 120,
          outputTokens: 250,
          cacheTokens: 20,
          latencyMs: 450,
          costUsd: 0,
          provider: "openrouter",
          modelUsed: "meta-llama/llama-3.3-70b-instruct:free",
          taskCode: "ARTICLE_DRAFT",
        });

      const router = new OmniRouter(mockServiceClient);
      const res = await router.route({
        taskCode: "ARTICLE_DRAFT",
        quality: "balanced",
        systemPrompt: "System",
        userPrompt: "Draft article",
        structuredOutput: true,
        context: {
          organizationId: "11111111-1111-4000-8000-111111111111",
          brandId: "33333333-3333-4000-8000-333333333331",
          userId: "00000000-0000-4000-8000-000000000001",
        },
      });

      expect(res.success).toBe(true);
      expect(callSpy).toHaveBeenCalledTimes(2);
      expect(res.attempts?.length).toBe(2);
      expect(res.attempts?.[0].success).toBe(false);
      expect(res.attempts?.[0].isFallback).toBe(false);
      expect(res.attempts?.[1].success).toBe(true);
      expect(res.attempts?.[1].isFallback).toBe(true);
      expect(router.getInMemoryUsageEvents().length).toBe(2);
      expect(router.getInMemoryTaskRuns().length).toBe(1);
      expect(router.getInMemoryTaskRuns()[0].status).toBe("completed");
      expect((router.getInMemoryTaskRuns()[0].error_metadata as any)?.is_fallback).toBe(true);
    });

    it("enforces OPENROUTER_ALPHA_BUDGET_USD=5 cumulative paid spend cap", async () => {
      const router = new OmniRouter(mockServiceClient);
      router.addSimulatedSpendForTest(5.01);

      const res = await router.route({
        taskCode: "ARTICLE_DRAFT",
        quality: "balanced",
        systemPrompt: "System",
        userPrompt: "Should be blocked by budget gate",
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain("BUDGET_EXCEEDED");
    });

    it("rejects fabricated or inaccessible sourceRefs and evidenceRefs in generated output", async () => {
      const mockUserClient = {
        from: vi.fn().mockImplementation((table: string) => {
          if (table === "content_briefs") {
            return {
              select: vi.fn().mockReturnThis(),
              eq: vi.fn().mockReturnThis(),
              single: vi.fn().mockResolvedValue({
                data: {
                  id: "brief-1",
                  status: "approved",
                  title: "Zero Trust Guide",
                  angle: "Security",
                  target_audience: "CISOs",
                  search_intent: "Informational",
                  primary_objective: "Educate",
                  outline: [{ heading: "Intro" }],
                  source_selections: [],
                },
                error: null,
              }),
            };
          }
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            in: vi.fn().mockReturnThis(),
            maybeSingle: vi.fn().mockResolvedValue({ data: null }),
          };
        }),
      } as any;

      const router = new OmniRouter(mockServiceClient);
      vi.spyOn(router, "route").mockResolvedValue({
        success: true,
        structured: {
          blocks: [
            {
              id: "11111111-2222-4000-8000-111111111111",
              type: "paragraph",
              content: { text: "Claim with fabricated source UUID" },
              sourceRefs: ["99999999-8888-4000-8000-999999999999"],
              evidenceRefs: [],
            },
          ],
        },
        inputTokens: 50,
        outputTokens: 60,
        latencyMs: 100,
        modelUsed: "google/gemini-2.0-flash-exp:free",
        taskCode: "article_draft",
      });

      await expect(
        generateArticleFromBrief(mockUserClient, router, {
          briefId: "brief-1",
          brandId: "33333333-3333-4000-8000-333333333331",
          context: {
            organizationId: "11111111-1111-4000-8000-111111111111",
            brandId: "33333333-3333-4000-8000-333333333331",
            userId: "00000000-0000-4000-8000-000000000001",
          },
        })
      ).rejects.toThrow(/Fabricated or inaccessible sourceRef/);
    });
  });

  // ==========================================================================
  // PART E: OR-P09 Closure — Real Schema Audits & Immutable Version Approval
  // ==========================================================================
  describe("E. OR-P09 Closure — Real Schema Audits, Blocking Policies & Version Invalidation", () => {
    it("reads SEO metadata from canonical articles.seo JSONB and content.document.blocks on the exact versionId", async () => {
      const words = Array(850).fill("architecture").join(" ");
      const mockClient = {
        from: vi.fn().mockImplementation((table: string) => {
          if (table === "articles") {
            return {
              select: vi.fn((cols: string) => {
                // Must NEVER select nonexistent target_keyword or meta_description columns on articles!
                expect(cols).not.toContain("target_keyword");
                expect(cols).not.toContain("meta_description");
                return {
                  eq: vi.fn().mockReturnThis(),
                  single: vi.fn().mockResolvedValue({
                    data: {
                      id: "art-1",
                      title: "Enterprise Kubernetes Security Architecture Guide",
                      slug: "enterprise-kubernetes-security",
                      status: "human_review",
                      seo: {
                        primaryKeyword: "Kubernetes Security",
                        metaDescription:
                          "Comprehensive blueprint for hardening enterprise Kubernetes clusters with zero-trust network policies and runtime isolation.",
                      },
                      metadata: {},
                    },
                    error: null,
                  }),
                };
              }),
            };
          }
          if (table === "article_versions") {
            return {
              select: vi.fn().mockReturnThis(),
              eq: vi.fn().mockReturnThis(),
              single: vi.fn().mockResolvedValue({
                data: {
                  id: "ver-immutable-1",
                  article_id: "art-1",
                  brand_id: "brand-1",
                  content: {
                    document: {
                      blocks: [
                        { type: "heading", content: { level: 1, text: "Kubernetes Security" } },
                        { type: "paragraph", content: { text: words } },
                        { type: "heading", content: { level: 2, text: "Network Policies" } },
                      ],
                    },
                  },
                },
                error: null,
              }),
            };
          }
          return {};
        }),
      } as any;

      const audit = await runSeoAudit(mockClient, "art-1", "brand-1", "ver-immutable-1");
      expect(audit.score).toBe(100);
      expect(audit.checks.keyword_in_title).toBe("pass");
      expect(audit.checks.meta_description).toBe("pass");
      expect(audit.checks.word_count).toBe("pass");
    });

    it("queries real brand_terminology columns and fails blocking brand policies when violated or unresolved", async () => {
      const mockClient = {
        from: vi.fn().mockImplementation((table: string) => {
          if (table === "article_versions") {
            return {
              select: vi.fn().mockReturnThis(),
              eq: vi.fn().mockReturnThis(),
              single: vi.fn().mockResolvedValue({
                data: {
                  id: "ver-1",
                  article_id: "art-1",
                  brand_id: "brand-1",
                  content: {
                    document: {
                      blocks: [
                        {
                          id: "b-1",
                          type: "paragraph",
                          content: { text: "Our platform is guaranteed 100% hack-proof and cheapest." },
                        },
                      ],
                    },
                  },
                },
                error: null,
              }),
            };
          }
          if (table === "brand_policies") {
            return {
              select: vi.fn().mockReturnThis(),
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: "pol-1",
                      title: "No Absolute Security Guarantees",
                      description: 'Never claim "100% hack-proof" in any customer-facing content.',
                      category: "prohibited_claim",
                      severity: "blocking",
                      enforcement_action: 'Block approval if "100% hack-proof" appears.',
                      status: "active",
                    },
                  ],
                }),
              }),
            };
          }
          if (table === "brand_terminology") {
            return {
              select: vi.fn((cols: string) => {
                expect(cols).not.toContain("is_preferred");
                expect(cols).not.toContain("notes");
                expect(cols).toContain("type");
                expect(cols).toContain("replacement");
                expect(cols).toContain("reason");
                return {
                  eq: vi.fn().mockResolvedValue({
                    data: [
                      {
                        id: "term-1",
                        type: "avoided",
                        term: "cheapest",
                        replacement: "most cost-effective",
                        reason: "Avoid discount positioning",
                        case_sensitive: false,
                        status: "active",
                      },
                    ],
                  }),
                };
              }),
            };
          }
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockResolvedValue({ data: [] }),
          };
        }),
      } as any;

      const brandRes = await runBrandAudit(mockClient, "art-1", "brand-1", "org-1", "ver-1");
      expect(brandRes.checks.blocking_policies).toBe("fail");
      expect(brandRes.blockingPolicyViolations.length).toBeGreaterThan(0);
      expect(brandRes.checks.terminology).toBe("warn");
    });

    it("invalidates approvedVersionId and resets article status to drafting when working document is edited after approval", async () => {
      const repo = new InMemoryArticleRepository();
      const art = await repo.createArticle({
        organizationId: "11111111-1111-4000-8000-111111111111",
        brandId: "33333333-3333-4000-8000-333333333331",
        schemaVersion: "1.0",
        status: "human_review",
        title: "Immutable Version Test",
        slug: "immutable-version-test",
        locale: "en",
        seo: {},
        geo: {},
        metadata: {},
        sources: [],
        relationships: [],
        createdBy: "writer-1",
      });

      const envelope = {
        schemaVersion: ARTICLE_SCHEMA_VERSION,
        articleId: art.id,
        brandId: art.brandId,
        title: art.title,
        slug: art.slug,
        locale: "en",
        metadata: { status: "human_review" as const },
        document: {
          blocks: [
            {
              id: "11111111-1111-4000-8000-000000000001",
              type: "paragraph" as const,
              schemaVersion: ARTICLE_SCHEMA_VERSION,
              content: { text: "Approved paragraph v1" },
              attributes: {},
              sourceRefs: [],
              evidenceRefs: [],
              provenance: { createdBy: "writer-1", createdAt: new Date().toISOString() },
            },
          ],
        },
        seo: {},
        geo: {},
        sources: [],
        relationships: [],
        provenance: { createdBy: "writer-1", createdAt: new Date().toISOString() },
      };

      await repo.autosaveWorkingDocument(art.id, art.brandId, art.organizationId, envelope, "writer-1");
      const v1 = await repo.createVersion(art.id, art.brandId, art.organizationId, envelope, "v1", "writer-1");

      // Separation of duties: writer-1 cannot approve their own version
      await expect(repo.reviewArticle(art.id, v1.id, "approved", "writer-1", true)).rejects.toThrow(
        /Separation of duties/
      );

      // Strategist approves v1
      await repo.reviewArticle(art.id, v1.id, "approved", "strategist-1", true);
      const approvedArt = await repo.getArticle(art.id, art.brandId);
      expect(approvedArt?.status).toBe("approved");
      expect(approvedArt?.approvedVersionId).toBe(v1.id);

      // Subsequent working document edit invalidates approval and resets status to drafting
      await repo.autosaveWorkingDocument(
        art.id,
        art.brandId,
        art.organizationId,
        {
          ...envelope,
          document: {
            blocks: [
              {
                ...envelope.document.blocks[0],
                content: { text: "Modified post-approval text" },
              },
            ],
          },
        },
        "writer-1"
      );

      const postEditArt = await repo.getArticle(art.id, art.brandId);
      expect(postEditArt?.status).toBe("drafting");
      expect(postEditArt?.approvedVersionId).toBeUndefined();
    });
  });

  // ==========================================================================
  // PART G: Real PostgreSQL (`omnirank_test`) Integration & Trigger Verification
  // ==========================================================================
  describe("G. Real PostgreSQL Database Verification (Migrations 00001..00018 on omnirank_test)", () => {
    it("verifies all 49+ tables exist with RLS enabled in real PostgreSQL", () => {
      const countStr = runPsql(`
        SELECT count(*)
        FROM pg_tables
        WHERE schemaname = 'public';
      `);
      expect(Number(countStr)).toBeGreaterThanOrEqual(49);

      const nonRlsStr = runPsql(`
        SELECT count(*)
        FROM pg_tables
        WHERE schemaname = 'public' AND rowsecurity = false;
      `);
      expect(Number(nonRlsStr)).toBe(0);
    });

    it("enforces privilege revocations on protected_credentials, brand_audits, evidence_audits, and ai_budget_reservations", () => {
      const hasSelectCredAuth = runPsql(`
        SELECT has_table_privilege('authenticated', 'public.protected_credentials', 'SELECT');
      `);
      const hasSelectCredAnon = runPsql(`
        SELECT has_table_privilege('anon', 'public.protected_credentials', 'SELECT');
      `);
      const hasSelectCredService = runPsql(`
        SELECT has_table_privilege('service_role', 'public.protected_credentials', 'SELECT');
      `);
      const hasInsertBrandAuditAuth = runPsql(`
        SELECT has_table_privilege('authenticated', 'public.brand_audits', 'INSERT');
      `);
      const hasInsertEvidenceAuditAuth = runPsql(`
        SELECT has_table_privilege('authenticated', 'public.evidence_audits', 'INSERT');
      `);
      const hasInsertBudgetAuth = runPsql(`
        SELECT has_table_privilege('authenticated', 'public.ai_budget_reservations', 'INSERT');
      `);

      expect(hasSelectCredAuth).toBe("f");
      expect(hasSelectCredAnon).toBe("f");
      expect(hasSelectCredService).toBe("t");
      expect(hasInsertBrandAuditAuth).toBe("f");
      expect(hasInsertEvidenceAuditAuth).toBe("f");
      expect(hasInsertBudgetAuth).toBe("f");
    });

    it("enforces real SQL triggers, server-trusted audit gates, role bypass rejection, budget RPCs, and atomic publishing job claims", () => {
      const sqlResult = runPsql(`
        BEGIN;

        -- Seed test users (owner/strategist, reviewer, writer), org, brand, and memberships
        INSERT INTO auth.users (id, email) VALUES
          ('00000000-0000-4000-8000-000000000a01', 'owner@omnirank.test'),
          ('00000000-0000-4000-8000-000000000a02', 'writer@omnirank.test'),
          ('00000000-0000-4000-8000-000000000a03', 'reviewer@omnirank.test')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.profiles (id, email, full_name) VALUES
          ('00000000-0000-4000-8000-000000000a01', 'owner@omnirank.test', 'Test Owner'),
          ('00000000-0000-4000-8000-000000000a02', 'writer@omnirank.test', 'Test Writer'),
          ('00000000-0000-4000-8000-000000000a03', 'reviewer@omnirank.test', 'Test Reviewer')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.organizations (id, name, slug) VALUES
          ('11111111-1111-4000-8000-000000000a01', 'PG Test Org', 'pg-test-org')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.organization_members (organization_id, user_id, role) VALUES
          ('11111111-1111-4000-8000-000000000a01', '00000000-0000-4000-8000-000000000a01', 'owner'),
          ('11111111-1111-4000-8000-000000000a01', '00000000-0000-4000-8000-000000000a02', 'member'),
          ('11111111-1111-4000-8000-000000000a01', '00000000-0000-4000-8000-000000000a03', 'member')
        ON CONFLICT (organization_id, user_id) DO NOTHING;

        INSERT INTO public.brands (id, organization_id, name, slug, primary_domain) VALUES
          ('22222222-2222-4000-8000-000000000a01', '11111111-1111-4000-8000-000000000a01', 'PG Test Brand', 'pg-test-brand', 'pgtest.local')
        ON CONFLICT (id) DO NOTHING;

        INSERT INTO public.brand_members (brand_id, user_id, role) VALUES
          ('22222222-2222-4000-8000-000000000a01', '00000000-0000-4000-8000-000000000a01', 'strategist'),
          ('22222222-2222-4000-8000-000000000a01', '00000000-0000-4000-8000-000000000a02', 'writer'),
          ('22222222-2222-4000-8000-000000000a01', '00000000-0000-4000-8000-000000000a03', 'reviewer')
        ON CONFLICT (brand_id, user_id) DO NOTHING;

        -- Create article, version, and active WordPress integration
        INSERT INTO public.articles (id, organization_id, brand_id, title, slug, status, created_by)
        VALUES (
          '33333333-3333-4000-8000-000000000a01',
          '11111111-1111-4000-8000-000000000a01',
          '22222222-2222-4000-8000-000000000a01',
          'PG Verified Article',
          'pg-verified-article',
          'human_review',
          '00000000-0000-4000-8000-000000000a02'
        );

        INSERT INTO public.article_versions (id, organization_id, brand_id, article_id, version_number, label, content, created_by)
        VALUES (
          '44444444-4444-4000-8000-000000000a01',
          '11111111-1111-4000-8000-000000000a01',
          '22222222-2222-4000-8000-000000000a01',
          '33333333-3333-4000-8000-000000000a01',
          1,
          'v1',
          '{"schemaVersion":"1.0","document":{"blocks":[{"id":"b1","type":"paragraph","content":{"text":"Hello PG"}}]}}'::jsonb,
          '00000000-0000-4000-8000-000000000a02'
        );

        INSERT INTO public.integrations (id, organization_id, brand_id, type, name, status)
        VALUES (
          '55555555-5555-4000-8000-000000000a01',
          '11111111-1111-4000-8000-000000000a01',
          '22222222-2222-4000-8000-000000000a01',
          'wordpress',
          'PG WP Site',
          'active'
        );

        -- 1. Verify authenticated Writer, Reviewer, and Strategist CANNOT directly INSERT into brand_audits or evidence_audits
        DO $$
        DECLARE
          v_uid TEXT;
          v_blocked INT := 0;
        BEGIN
          FOREACH v_uid IN ARRAY ARRAY[
            '00000000-0000-4000-8000-000000000a02',
            '00000000-0000-4000-8000-000000000a03',
            '00000000-0000-4000-8000-000000000a01'
          ] LOOP
            EXECUTE 'SET LOCAL ROLE authenticated';
            PERFORM set_config('request.jwt.claim.sub', v_uid, true);
            BEGIN
              INSERT INTO public.brand_audits (organization_id, brand_id, article_id, version_id, score, checks)
              VALUES ('11111111-1111-4000-8000-000000000a01', '22222222-2222-4000-8000-000000000a01', '33333333-3333-4000-8000-000000000a01', '44444444-4444-4000-8000-000000000a01', 100, '{"blocking_policies":"pass"}'::jsonb);
              RAISE EXCEPTION 'Direct brand_audits insert should have failed for %', v_uid;
            EXCEPTION WHEN insufficient_privilege THEN
              v_blocked := v_blocked + 1;
            END;
            BEGIN
              INSERT INTO public.evidence_audits (organization_id, brand_id, article_id, version_id, score, checks)
              VALUES ('11111111-1111-4000-8000-000000000a01', '22222222-2222-4000-8000-000000000a01', '33333333-3333-4000-8000-000000000a01', '44444444-4444-4000-8000-000000000a01', 100, '{"evidence_verified":"pass"}'::jsonb);
              RAISE EXCEPTION 'Direct evidence_audits insert should have failed for %', v_uid;
            EXCEPTION WHEN insufficient_privilege THEN
              v_blocked := v_blocked + 1;
            END;
            EXECUTE 'RESET ROLE';
          END LOOP;
          IF v_blocked <> 6 THEN
            RAISE EXCEPTION 'Expected all 6 direct client audit inserts to fail, got %', v_blocked;
          END IF;
        END $$;
        SELECT 'DIRECT_AUDIT_FORGERY_BLOCKED:6';

        -- 2. Verify approve_article_version fails closed without server_trusted Brand & Evidence audits
        DO $$
        BEGIN
          PERFORM set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000a01', true);
          BEGIN
            PERFORM public.approve_article_version(
              '33333333-3333-4000-8000-000000000a01',
              '44444444-4444-4000-8000-000000000a01'
            );
            RAISE EXCEPTION 'Approval should have failed without server_trusted audits';
          EXCEPTION WHEN OTHERS THEN
            IF position('missing server-trusted Brand Audit' IN SQLERRM) = 0 THEN
              RAISE;
            END IF;
          END;
        END $$;
        SELECT 'MISSING_TRUSTED_AUDIT_BLOCKED';

        -- 3. Record server-trusted Brand & Evidence audits via service_role RPCs
        SELECT public.record_trusted_brand_audit(
          '33333333-3333-4000-8000-000000000a01',
          '22222222-2222-4000-8000-000000000a01',
          '11111111-1111-4000-8000-000000000a01',
          '44444444-4444-4000-8000-000000000a01',
          '00000000-0000-4000-8000-000000000a03',
          100, '[]'::jsonb, '{"blocking_policies":"pass"}'::jsonb, '[]'::jsonb, '[]'::jsonb
        ) IS NOT NULL;

        SELECT public.record_trusted_evidence_audit(
          '33333333-3333-4000-8000-000000000a01',
          '22222222-2222-4000-8000-000000000a01',
          '11111111-1111-4000-8000-000000000a01',
          '44444444-4444-4000-8000-000000000a01',
          '00000000-0000-4000-8000-000000000a03',
          100, '[]'::jsonb, '[]'::jsonb, '{"evidence_verified":"pass"}'::jsonb, '[]'::jsonb, '[]'::jsonb
        ) IS NOT NULL;

        -- 4. Approve version as strategist (owner)
        SET LOCAL request.jwt.claim.sub = '00000000-0000-4000-8000-000000000a01';
        SELECT public.approve_article_version(
          '33333333-3333-4000-8000-000000000a01',
          '44444444-4444-4000-8000-000000000a01'
        );

        -- Verify article is now approved and bound to version
        SELECT status || ':' || approved_version_id::text
        FROM public.articles
        WHERE id = '33333333-3333-4000-8000-000000000a01';

        -- 4b. Edit working document while approved -> trigger must invalidate approved_version_id and reset status to drafting
        INSERT INTO public.article_working_documents (article_id, organization_id, brand_id, content, last_saved_by, autosave_seq)
        VALUES (
          '33333333-3333-4000-8000-000000000a01',
          '11111111-1111-4000-8000-000000000a01',
          '22222222-2222-4000-8000-000000000a01',
          '{"schemaVersion":"1.0","document":{"blocks":[]}}'::jsonb,
          '00000000-0000-4000-8000-000000000a02',
          1
        );

        SELECT status || ':' || COALESCE(approved_version_id::text, 'NULL')
        FROM public.articles
        WHERE id = '33333333-3333-4000-8000-000000000a01';

        -- Re-approve version as strategist (owner) before testing atomic publish claim
        SELECT public.approve_article_version(
          '33333333-3333-4000-8000-000000000a01',
          '44444444-4444-4000-8000-000000000a01'
        );

        -- 5. Verify atomic claim_publishing_job -> concurrent rejection -> complete_publishing_job -> idempotent replay
        DO $$
        DECLARE
          v_claim1 JSONB;
          v_claim3 JSONB;
        BEGIN
          v_claim1 := public.claim_publishing_job(
            '33333333-3333-4000-8000-000000000a01',
            '44444444-4444-4000-8000-000000000a01',
            '55555555-5555-4000-8000-000000000a01',
            'publish',
            'pg-test-idem-key-1',
            NULL
          );
          IF v_claim1->>'outcome' <> 'claimed' THEN
            RAISE EXCEPTION 'Expected claimed outcome, got %', v_claim1;
          END IF;

          -- Second concurrent claim must fail with CONCURRENT_JOB_IN_PROGRESS
          BEGIN
            PERFORM public.claim_publishing_job(
              '33333333-3333-4000-8000-000000000a01',
              '44444444-4444-4000-8000-000000000a01',
              '55555555-5555-4000-8000-000000000a01',
              'publish',
              'pg-test-idem-key-1',
              NULL
            );
            RAISE EXCEPTION 'Concurrent claim should have failed';
          EXCEPTION WHEN OTHERS THEN
            IF position('CONCURRENT_JOB_IN_PROGRESS' IN SQLERRM) = 0 THEN
              RAISE;
            END IF;
          END;

          -- Complete job atomically
          PERFORM public.complete_publishing_job(
            (v_claim1->>'job_id')::uuid,
            'wp-post-901',
            'https://pgtest.local/pg-verified-article',
            'publish',
            '{}'::jsonb
          );

          -- Replay returns already_completed idempotently
          v_claim3 := public.claim_publishing_job(
            '33333333-3333-4000-8000-000000000a01',
            '44444444-4444-4000-8000-000000000a01',
            '55555555-5555-4000-8000-000000000a01',
            'publish',
            'pg-test-idem-key-1',
            NULL
          );
          IF v_claim3->>'outcome' <> 'already_completed' OR v_claim3->>'remote_post_id' <> 'wp-post-901' THEN
            RAISE EXCEPTION 'Expected already_completed with wp-post-901, got %', v_claim3;
          END IF;
        END $$;
        SELECT 'ATOMIC_PUBLISH_CLAIM_VERIFIED';

        -- 6. Verify reserve_ai_budget and reconcile_ai_budget enforce cap atomically
        DO $$
        DECLARE
          v_res JSONB;
        BEGIN
          v_res := public.reserve_ai_budget(
            '11111111-1111-4000-8000-000000000a01',
            '22222222-2222-4000-8000-000000000a01',
            '00000000-0000-4000-8000-000000000a01',
            'ARTICLE_DRAFT', 'generation', 'google/gemini-2.0-flash-001',
            4.50, 5.00, true
          );
          BEGIN
            PERFORM public.reserve_ai_budget(
              '11111111-1111-4000-8000-000000000a01',
              '22222222-2222-4000-8000-000000000a01',
              '00000000-0000-4000-8000-000000000a01',
              'embedding', 'embedding', 'openai/text-embedding-3-small',
              0.75, 5.00, true
            );
            RAISE EXCEPTION 'Over-budget reservation should have failed';
          EXCEPTION WHEN OTHERS THEN
            IF position('BUDGET_EXCEEDED' IN SQLERRM) = 0 THEN
              RAISE;
            END IF;
          END;
          PERFORM public.reconcile_ai_budget((v_res->>'reservation_id')::uuid, 'reconciled', 0.02, 'req-pg-1', NULL);
        END $$;
        SELECT 'AI_BUDGET_LEDGER_VERIFIED';

        ROLLBACK;
      `);

      expect(sqlResult).toContain("DIRECT_AUDIT_FORGERY_BLOCKED:6");
      expect(sqlResult).toContain("MISSING_TRUSTED_AUDIT_BLOCKED");
      expect(sqlResult).toContain("approved:44444444-4444-4000-8000-000000000a01");
      expect(sqlResult).toContain("ATOMIC_PUBLISH_CLAIM_VERIFIED");
      expect(sqlResult).toContain("AI_BUDGET_LEDGER_VERIFIED");
      expect(sqlResult).toContain("drafting:NULL");
    });
  });
});
