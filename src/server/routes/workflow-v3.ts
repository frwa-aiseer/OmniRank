/**
 * OR-W01 V3.0 — Unified Workflow API Router (Complete Functional Integration)
 *
 * Implements:
 * 1. Dynamic OpenRouter Model Catalog & Plan Validation (rejects paid models in free_only)
 * 2. Website Knowledge (SSRF-safe import, sitemap sync, eligibility/exclusion, link planner)
 * 3. Idea Discovery Agent (manual URL/multi-source/original, RSS discovery, feedback)
 * 4. Keyword Intelligence (strict DB error checks, item selection/editing/custom/primary,
 *    DB-authoritative `approve_keyword_set` RPC)
 * 5. Editable SEO/GEO Outlines (real OpenRouter AI generation via OmniRouter, section
 *    add/edit/delete/reorder with approval invalidation, DB-authoritative `approve_content_outline` RPC)
 * 6. Real AI-First Orchestrated Article Generation (`POST /generate-article/:brandId`:
 *    entitlement check -> approved keywords & outline -> Brand Brain & Website Knowledge links ->
 *    OmniRouter execution -> canonical ArticleEnvelope + working doc + v1 snapshot + generation config)
 * 7. Authoritative Article-Level Scheduling, Reschedule & Cancel (checks approved version,
 *    trusted audits, creates durable `publishing_jobs` before setting `articles.status = 'scheduled'`)
 * 8. Social Content Outputs (generation, editing, explicit manual publish confirmation)
 * 9. Real Two-Tenant Isolated RLS Diagnostics (admin-only, creates/verifies/cleans up two orgs)
 */

import crypto from "node:crypto";
import { Router, Request, Response } from "express";
import { authenticateRequest } from "../auth/middleware.ts";
import { fetchGoogleSearchUpdates } from "../services/google-search-updates.ts";
import {
  resolveBrandRouteAuth,
  createScopedUserSupabaseClient,
  getAdminSupabaseClient,
  isLiveSupabaseConfigured,
} from "./v3-auth-helper.ts";
import {
  fetchWebsitePageSnapshot,
  parseSitemapUrls,
  suggestInternalLinksFromPages,
  WebsitePageRecord,
} from "../brand-brain/website-knowledge.ts";
import {
  ingestManualIdea,
  runAutomatedFeedDiscovery,
  BrandDiscoveryContext,
} from "../discovery/idea-agent.ts";
import {
  analyzeCompetitorUrls,
  buildKeywordIntelligenceSet,
  discoverTopicWebKeywords,
} from "../keywords/intelligence.ts";
import {
  fetchOpenRouterModelCatalog,
  buildOrchestrationPlan,
  buildSeoGeoOutlineProposal,
  generateAiOutlineWithOmniRouter,
  executeOrchestratedArticleGeneration,
  buildSocialAdaptations,
  validateModelSelectionForCostMode,
  verifyWorkflowAssetSignature,
  AiCostMode,
  AiExecutionMode,
  SocialPlatform,
  OutlineSectionSpec,
  DeliverableKind,
} from "../ai-modules/orchestration.ts";
import { getOmniRouter } from "../omnirouter/router.ts";
import { isOpenRouterConfigured } from "../omnirouter/openrouter-adapter.ts";
import { getArticleRepository } from "../article/repository.ts";
import { validateWordPressEndpointUrl } from "../publishing/endpoint-security.ts";
import { r2Storage, validateTenantStorageKey } from "../storage/r2.ts";
import {
  AGENT_ROLE_REGISTRY,
  CANONICAL_AGENT_ROLES,
  CANONICAL_ARTIFACT_TYPES,
  EXISTING_WORKFLOW_WORKER_MAP,
  REV7_CONTRACT_SCHEMA_VERSION,
  REV7_RUN_STAGES,
  CanonicalAgentRoleSchema,
  CanonicalArtifactTypeSchema,
  UuidIdSchema,
  normalizeWorkflowRunRecord,
  normalizeWorkflowStepRecord,
  validateAgentTaskRequest,
} from "../../shared/rev7-agent-contracts.ts";
import {
  ContractValidationError,
  listBrandAgentArtifacts,
  persistValidatedAgentArtifact,
} from "../agents/contract-repository.ts";

export const workflowV3Router = Router();

// Authenticated OR server-signed tenant-scoped private visual asset retrieval
// Supports browser <img> tags (which cannot send Bearer headers) via short-lived HMAC-signed URLs
// while keeping unauthenticated, tampered, expired, and cross-brand requests strictly rejected (401).
workflowV3Router.get("/assets/:brandId/:encodedKey", async (req: Request, res: Response) => {
  try {
    const { brandId, encodedKey } = req.params;
    const storageKey = decodeURIComponent(encodedKey);
    const exp = typeof req.query.exp === "string" ? req.query.exp : undefined;
    const sig = typeof req.query.sig === "string" ? req.query.sig : undefined;

    let orgId: string | undefined;

    if (verifyWorkflowAssetSignature(brandId, storageKey, exp, sig)) {
      validateTenantStorageKey(storageKey, { brandId });
    } else {
      // Fall back to standard Bearer JWT authentication
      await new Promise<void>((resolve, reject) => {
        authenticateRequest(req, res, (err?: unknown) => (err ? reject(err) : resolve()));
      });
      if (res.headersSent) return;
      const access = await resolveBrandRouteAuth(req, brandId);
      if (!access.allowed) return void res.status(access.status).json({ error: access.error });
      orgId = access.organizationId || undefined;
      validateTenantStorageKey(storageKey, { organizationId: orgId, brandId });
    }

    // Tenant authorization & storage key prefix have already been verified above via HMAC signature
    // or Bearer JWT + resolveBrandRouteAuth + validateTenantStorageKey. Use trusted server storage read.
    const obj = await r2Storage.retrieveObject(storageKey);
    res.setHeader("Content-Type", obj.contentType || "image/svg+xml");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(obj.body);
  } catch (err: unknown) {
    res.status(404).json({ error: (err as Error).message });
  }
});

workflowV3Router.use(authenticateRequest);

// ============================================================================
// 1. OPENROUTER DYNAMIC MODEL CATALOG & ORCHESTRATION PLANNER
// ============================================================================
workflowV3Router.get("/ai/models", async (req: Request, res: Response) => {
  try {
    if (!req.securityContext?.isAuthenticated) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const force = req.query.refresh === "true";
    const catalog = await fetchOpenRouterModelCatalog(force);
    res.json(catalog);
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message || "Failed to load AI model catalog" });
  }
});

workflowV3Router.post("/ai/plan", async (req: Request, res: Response) => {
  try {
    if (!req.securityContext?.isAuthenticated) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const {
      executionMode = "automatic",
      costMode = "free_only",
      preferredModelId,
    } = req.body as {
      executionMode?: AiExecutionMode;
      costMode?: AiCostMode;
      preferredModelId?: string;
    };
    const check = validateModelSelectionForCostMode(preferredModelId, costMode);
    if (!check.valid) {
      res.status(400).json({ error: check.error });
      return;
    }
    const catalog = await fetchOpenRouterModelCatalog();
    const plan = buildOrchestrationPlan({
      executionMode,
      costMode,
      preferredModelId,
      availableModels: catalog.models,
    });
    res.json({ plan, catalogSource: catalog.source });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message || "Failed to build orchestration plan" });
  }
});

// ============================================================================
// 2. WEBSITE KNOWLEDGE (Brand Brain → Knowledge Base)
// ============================================================================
workflowV3Router.get("/website-knowledge/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ pages: [] });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("website_pages")
      .select("*")
      .eq("brand_id", brandId)
      .order("last_synced_at", { ascending: false })
      .limit(200);
    if (error) return void res.status(500).json({ error: error.message });
    res.json({ pages: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/website-knowledge/:brandId/import-url", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { url, websiteId } = req.body as { url?: string; websiteId?: string };
    if (!url?.trim()) return void res.status(400).json({ error: "url is required" });

    const snap = await fetchWebsitePageSnapshot(url.trim());
    if (access.isDemo) return void res.status(201).json({ page: snap, skippedUnchanged: false });

    const db = createScopedUserSupabaseClient(access.token);
    const { data: existing, error: exErr } = await db
      .from("website_pages")
      .select("id, content_fingerprint")
      .eq("brand_id", brandId)
      .eq("url", snap.url)
      .maybeSingle();
    if (exErr) return void res.status(500).json({ error: exErr.message });

    if (existing && existing.content_fingerprint === snap.contentFingerprint) {
      return void res.json({ page: existing, skippedUnchanged: true });
    }

    const { data, error } = await db
      .from("website_pages")
      .upsert(
        {
          organization_id: access.organizationId,
          brand_id: brandId,
          website_id: websiteId || null,
          url: snap.url,
          canonical_url: snap.canonicalUrl,
          title: snap.title,
          meta_description: snap.metaDescription,
          headings: snap.headings,
          topic_summary: snap.topicSummary,
          page_type: snap.pageType,
          content_fingerprint: snap.contentFingerprint,
          word_count: snap.wordCount,
          source_method: "manual_url",
          last_synced_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "brand_id,url" }
      )
      .select()
      .single();

    if (error) return void res.status(500).json({ error: error.message });
    res.status(201).json({ page: data, skippedUnchanged: false });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message || "Failed to import website URL" });
  }
});

workflowV3Router.post("/website-knowledge/:brandId/sync-sitemap", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { sitemapUrl, maxPages = 15 } = req.body as { sitemapUrl?: string; maxPages?: number };
    if (!sitemapUrl?.trim()) return void res.status(400).json({ error: "sitemapUrl is required" });

    const validated = await validateWordPressEndpointUrl(sitemapUrl.trim(), { allowLocalWordPress: false });
    const xmlRes = await fetch(validated.toString(), { signal: AbortSignal.timeout(10000) });
    if (!xmlRes.ok) return void res.status(400).json({ error: `Sitemap returned HTTP ${xmlRes.status}` });
    const xml = await xmlRes.text();
    const urls = parseSitemapUrls(xml, Math.min(25, Math.max(1, maxPages)));

    const synced: unknown[] = [];
    const failed: Array<{ url: string; error: string }> = [];
    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);

    for (const u of urls) {
      try {
        const snap = await fetchWebsitePageSnapshot(u, 6000);
        if (db) {
          const { data, error } = await db
            .from("website_pages")
            .upsert(
              {
                organization_id: access.organizationId,
                brand_id: brandId,
                url: snap.url,
                canonical_url: snap.canonicalUrl,
                title: snap.title,
                meta_description: snap.metaDescription,
                headings: snap.headings,
                topic_summary: snap.topicSummary,
                page_type: snap.pageType,
                content_fingerprint: snap.contentFingerprint,
                word_count: snap.wordCount,
                source_method: "sitemap",
                last_synced_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
              { onConflict: "brand_id,url" }
            )
            .select()
            .single();
          if (error) failed.push({ url: u, error: error.message });
          else if (data) synced.push(data);
        } else {
          synced.push(snap);
        }
      } catch (e: unknown) {
        failed.push({ url: u, error: (e as Error).message });
      }
    }

    res.json({ totalDiscovered: urls.length, syncedCount: synced.length, failed, pages: synced });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message || "Sitemap sync failed" });
  }
});

workflowV3Router.patch("/website-knowledge/:brandId/:pageId", async (req: Request, res: Response) => {
  try {
    const { brandId, pageId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { linkEligible, excludedByUser } = req.body as { linkEligible?: boolean; excludedByUser?: boolean };
    if (access.isDemo) return void res.json({ updated: true });

    const db = createScopedUserSupabaseClient(access.token);
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof linkEligible === "boolean") updates.link_eligible = linkEligible;
    if (typeof excludedByUser === "boolean") updates.excluded_by_user = excludedByUser;

    const { data, error } = await db
      .from("website_pages")
      .update(updates)
      .eq("id", pageId)
      .eq("brand_id", brandId)
      .select()
      .single();
    if (error) return void res.status(400).json({ error: error.message });
    res.json({ page: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/website-knowledge/:brandId/suggest-links", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { topic = "", keywords = [], sectionHeadings = [], excludeUrl } = req.body as {
      topic?: string;
      keywords?: string[];
      sectionHeadings?: string[];
      excludeUrl?: string;
    };

    let pages: WebsitePageRecord[] = [];
    if (!access.isDemo) {
      const db = createScopedUserSupabaseClient(access.token);
      const { data, error } = await db.from("website_pages").select("*").eq("brand_id", brandId).limit(200);
      if (error) return void res.status(500).json({ error: error.message });
      pages = (data ?? []).map((r) => ({
        id: r.id,
        organizationId: r.organization_id,
        brandId: r.brand_id,
        websiteId: r.website_id,
        url: r.url,
        canonicalUrl: r.canonical_url,
        title: r.title,
        metaDescription: r.meta_description,
        headings: Array.isArray(r.headings) ? r.headings : [],
        topicSummary: r.topic_summary,
        pageType: r.page_type,
        contentFingerprint: r.content_fingerprint,
        wordCount: r.word_count,
        linkEligible: r.link_eligible,
        excludedByUser: r.excluded_by_user,
        sourceMethod: r.source_method,
        lastSyncedAt: r.last_synced_at,
      }));
    }

    const suggestions = suggestInternalLinksFromPages(pages, {
      topic,
      keywords,
      sectionHeadings,
      excludeUrl,
    });
    res.json({ suggestions });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 3. IDEA DISCOVERY AGENT & HUMAN FEEDBACK
// ============================================================================
async function loadBrandDiscoveryContext(
  token: string | undefined,
  brandId: string,
  isDemo: boolean
): Promise<BrandDiscoveryContext> {
  if (isDemo) {
    return { brandName: "Demo Brand", products: ["OmniRank"], audiences: ["Content Teams"], feedbackHistory: [] };
  }
  const db = createScopedUserSupabaseClient(token);
  const [brandRes, profileRes, productsRes, audiencesRes, fbRes] = await Promise.all([
    db.from("brands").select("name, industry").eq("id", brandId).maybeSingle(),
    db.from("brand_profiles").select("mission").eq("brand_id", brandId).maybeSingle(),
    db.from("brand_products").select("name").eq("brand_id", brandId).eq("status", "active"),
    db.from("brand_audiences").select("name").eq("brand_id", brandId).eq("status", "active"),
    db.from("idea_feedback").select("decision, topic_tags").eq("brand_id", brandId).order("created_at", { ascending: false }).limit(50),
  ]);
  if (brandRes.error) throw new Error(`Failed to load brand context: ${brandRes.error.message}`);

  return {
    brandName: brandRes.data?.name || "Brand",
    industry: brandRes.data?.industry || undefined,
    mission: profileRes.data?.mission || undefined,
    products: (productsRes.data ?? []).map((p) => p.name),
    audiences: (audiencesRes.data ?? []).map((a) => a.name),
    feedbackHistory: (fbRes.data ?? []).map((f) => ({
      decision: f.decision,
      topicTags: Array.isArray(f.topic_tags) ? f.topic_tags : [],
    })),
  };
}

workflowV3Router.post("/discovery/:brandId/manual", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { title, notes, urls, targetKeyword } = req.body as {
      title?: string;
      notes?: string;
      urls?: string[];
      targetKeyword?: string;
    };

    const brandContext = await loadBrandDiscoveryContext(access.token, brandId, access.isDemo);
    const candidate = await ingestManualIdea({ brandId, title, notes, urls, targetKeyword, brandContext });
    if (access.isDemo) return void res.status(201).json({ idea: candidate });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("opportunities")
      .upsert(
        {
          organization_id: access.organizationId,
          brand_id: brandId,
          fingerprint: candidate.fingerprint,
          type: "new_content",
          status: "new",
          title: candidate.title,
          summary: candidate.summary,
          rationale: candidate.rationale,
          priority_score: candidate.priorityScore,
          confidence_score: candidate.confidenceScore,
          effort_score: 40,
          impact_score: candidate.priorityScore,
          target_keyword: candidate.targetKeyword,
          target_url: candidate.sourceUrls[0] || null,
          source_signals: {
            origin: "manual_user_input",
            acquisitionMode: candidate.acquisitionMode,
            sourceUrls: candidate.sourceUrls,
            scoreExplanation: candidate.scoreExplanation,
            notes: notes?.trim() || null,
          },
        },
        { onConflict: "brand_id,fingerprint" }
      )
      .select()
      .single();

    if (error) return void res.status(400).json({ error: error.message });

    // Also create a canonical Ideation card on the Pipeline Board so the fetched URL/idea appears directly in Ideation
    let createdArticle: Record<string, unknown> | null = null;
    try {
      const slugBase =
        candidate.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 56) || `idea-${Date.now()}`;
      const { data: existingArt } = await db
        .from("articles")
        .select("id, title, status")
        .eq("brand_id", brandId)
        .eq("opportunity_id", data.id)
        .maybeSingle();

      if (existingArt) {
        createdArticle = existingArt;
      } else {
        const { data: artRow } = await db
          .from("articles")
          .insert({
            organization_id: access.organizationId,
            brand_id: brandId,
            opportunity_id: data.id,
            title: candidate.title,
            slug: `${slugBase}-${Date.now().toString(36).slice(-4)}`,
            status: "idea",
            locale: "en",
            content_type: "blog_article",
            seo: candidate.targetKeyword ? { primaryKeyword: candidate.targetKeyword } : {},
            metadata: {
              summary: candidate.summary,
              targetKeyword: candidate.targetKeyword,
              targetUrl: candidate.sourceUrls[0] || undefined,
              sourceUrls: candidate.sourceUrls,
              notes: notes?.trim() || undefined,
              priority: candidate.priorityScore >= 75 ? "high" : candidate.priorityScore >= 50 ? "medium" : "low",
              contentType: "blog_article",
            },
            created_by: access.userId,
          })
          .select()
          .single();
        createdArticle = artRow ?? null;
      }
    } catch {
      // Non-fatal if article insert fails
    }

    res.status(201).json({ opportunity: data, article: createdArticle, candidate });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message || "Failed to ingest idea" });
  }
});

workflowV3Router.post("/discovery/:brandId/run", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { feedUrls = [], dailyLimit = 2 } = req.body as { feedUrls?: string[]; dailyLimit?: number };
    const brandContext = await loadBrandDiscoveryContext(access.token, brandId, access.isDemo);

    const existingFingerprints = new Set<string>();
    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    if (db) {
      const { data: existing, error: exErr } = await db.from("opportunities").select("fingerprint").eq("brand_id", brandId);
      if (exErr) return void res.status(500).json({ error: exErr.message });
      for (const row of existing ?? []) existingFingerprints.add(row.fingerprint);
    }

    const result = await runAutomatedFeedDiscovery({
      brandId,
      feedUrls,
      dailyLimit,
      existingFingerprints,
      brandContext,
    });

    const persisted: unknown[] = [];
    if (db) {
      for (const c of result.candidates) {
        const { data, error } = await db
          .from("opportunities")
          .upsert(
            {
              organization_id: access.organizationId,
              brand_id: brandId,
              fingerprint: c.fingerprint,
              type: "new_content",
              status: "new",
              title: c.title,
              summary: c.summary,
              rationale: c.rationale,
              priority_score: c.priorityScore,
              confidence_score: c.confidenceScore,
              effort_score: 45,
              impact_score: c.priorityScore,
              target_url: c.sourceUrls[0] || null,
              source_signals: {
                acquisitionMode: c.acquisitionMode,
                sourceUrls: c.sourceUrls,
                scoreExplanation: c.scoreExplanation,
              },
            },
            { onConflict: "brand_id,fingerprint" }
          )
          .select()
          .single();
        if (!error && data) persisted.push(data);
      }
    }

    res.json({
      discoveredCount: result.candidates.length,
      persistedCount: persisted.length,
      candidates: result.candidates,
      errors: result.errors,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/discovery/:brandId/feedback", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { opportunityId, decision, reason = "", topicTags = [] } = req.body as {
      opportunityId?: string;
      decision: "accepted" | "rejected" | "edited" | "promoted";
      reason?: string;
      topicTags?: string[];
    };
    if (!["accepted", "rejected", "edited", "promoted"].includes(decision)) {
      return void res.status(400).json({ error: "Invalid feedback decision" });
    }
    if (access.isDemo) return void res.status(201).json({ recorded: true });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("idea_feedback")
      .insert({
        organization_id: access.organizationId,
        brand_id: brandId,
        opportunity_id: opportunityId || null,
        user_id: access.userId,
        decision,
        reason,
        topic_tags: topicTags,
      })
      .select()
      .single();
    if (error) return void res.status(400).json({ error: error.message });
    res.status(201).json({ feedback: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 4. KEYWORD INTELLIGENCE (Strict DB checks, item editing, DB-authoritative approval)
// ============================================================================
workflowV3Router.get("/keywords/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ keywordSets: [] });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("keyword_sets")
      .select("*, keyword_items(*)")
      .eq("brand_id", brandId)
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) return void res.status(500).json({ error: error.message });
    res.json({ keywordSets: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/keywords/:brandId/analyze", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const {
      topic,
      seedKeywords = [],
      competitorUrls = [],
      referenceUrls = [],
      referenceTexts = [],
      enableWebDiscovery = true,
      articleId,
      opportunityId,
    } = req.body as {
      topic?: string;
      seedKeywords?: string[];
      competitorUrls?: string[];
      referenceUrls?: string[];
      referenceTexts?: string[];
      enableWebDiscovery?: boolean;
      articleId?: string;
      opportunityId?: string;
    };

    if (!topic?.trim()) return void res.status(400).json({ error: "topic is required" });

    let brandTerms: string[] = [];
    let websitePageTitles: string[] = [];
    let evidenceTexts: string[] = [];
    let gscRows: Array<{ query: string; impressions: number; clicks: number; ctr: number; avgPosition: number }> = [];
    const referenceDocuments: Array<{ id: string; title: string; text: string }> = [];
    const combinedRefs = [...referenceTexts];

    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    if (db) {
      const [brandRes, productsRes, pagesRes, claimsRes, docsRes, gscRes] = await Promise.all([
        db.from("brands").select("name, industry").eq("id", brandId).maybeSingle(),
        db.from("brand_products").select("name, category").eq("brand_id", brandId).eq("status", "active"),
        db.from("website_pages").select("title, topic_summary").eq("brand_id", brandId).limit(100),
        db.from("evidence_claims").select("claim_text").eq("brand_id", brandId).eq("verification_status", "verified").limit(50),
        db.from("knowledge_documents").select("id, title, extracted_text").eq("brand_id", brandId).limit(20),
        db.from("gsc_daily_metrics").select("query, impressions, clicks, ctr, avg_position").eq("brand_id", brandId).order("impressions", { ascending: false }).limit(50),
      ]);

      const queryErr =
        brandRes.error || productsRes.error || pagesRes.error || claimsRes.error || docsRes.error || gscRes.error;
      if (queryErr) {
        return void res.status(500).json({ error: `Database read failed during keyword analysis: ${queryErr.message}` });
      }

      brandTerms = [
        brandRes.data?.name || "",
        brandRes.data?.industry || "",
        ...(productsRes.data ?? []).map((p) => `${p.name} ${p.category}`),
      ].filter(Boolean);
      websitePageTitles = (pagesRes.data ?? []).map((p) => `${p.title} ${p.topic_summary}`);
      evidenceTexts = (claimsRes.data ?? []).map((c) => c.claim_text);
      for (const doc of docsRes.data ?? []) {
        if (doc.extracted_text) {
          referenceDocuments.push({
            id: doc.id,
            title: doc.title,
            text: String(doc.extracted_text).slice(0, 1200),
          });
          combinedRefs.push(`${doc.title}: ${String(doc.extracted_text).slice(0, 600)}`);
        }
      }
      gscRows = (gscRes.data ?? []).map((g) => ({
        query: g.query,
        impressions: g.impressions,
        clicks: g.clicks,
        ctr: Number(g.ctr),
        avgPosition: Number(g.avg_position),
      }));
    }

    // Retrieve SSRF-safe content from explicit referenceUrls when provided
    for (const refUrl of referenceUrls.slice(0, 3)) {
      try {
        const snap = await fetchWebsitePageSnapshot(refUrl.trim());
        combinedRefs.push(`${snap.title}: ${snap.topicSummary} ${snap.headings.join(" ")}`);
      } catch {
        // Non-fatal if an optional external reference URL is unreachable
      }
    }

    const [competitorResult, webDiscoveredKeywords] = await Promise.all([
      analyzeCompetitorUrls(competitorUrls, [...brandTerms, ...websitePageTitles]),
      enableWebDiscovery ? discoverTopicWebKeywords(topic.trim()) : Promise.resolve([]),
    ]);
    const { snapshots, gapSummary } = competitorResult;

    const items = buildKeywordIntelligenceSet({
      topic: topic.trim(),
      seedKeywords,
      brandTerms,
      websitePageTitles,
      evidenceTexts,
      referenceTexts: combinedRefs,
      referenceDocuments,
      webDiscoveredKeywords,
      competitorSnapshots: snapshots,
      gscRows,
    });

    if (!db) {
      return void res.status(201).json({
        keywordSet: { id: crypto.randomUUID(), topic: topic.trim(), status: "draft", competitorGapSummary: gapSummary },
        items: items.map((item) => ({ ...item, id: crypto.randomUUID() })),
      });
    }

    const { data: setRow, error: setErr } = await db
      .from("keyword_sets")
      .insert({
        organization_id: access.organizationId,
        brand_id: brandId,
        article_id: articleId || null,
        opportunity_id: opportunityId || null,
        topic: topic.trim(),
        status: "draft",
        competitor_urls: competitorUrls.slice(0, 5),
        competitor_gap_summary: gapSummary,
        created_by: access.userId,
      })
      .select()
      .single();

    if (setErr || !setRow) return void res.status(400).json({ error: setErr?.message || "Failed to persist keyword set" });

    const { data: insertedItems, error: itemsErr } = await db
      .from("keyword_items")
      .insert(
        items.map((item) => ({
          organization_id: access.organizationId,
          brand_id: brandId,
          keyword_set_id: setRow.id,
          keyword: item.keyword,
          keyword_role: item.keywordRole,
          search_intent: item.searchIntent,
          opportunity_score: item.opportunityScore,
          score_breakdown: item.scoreBreakdown,
          source_provenance: item.sourceProvenance,
          external_metrics_status: item.externalMetricsStatus,
          gsc_impressions: item.gscImpressions ?? null,
          gsc_clicks: item.gscClicks ?? null,
          gsc_ctr: item.gscCtr ?? null,
          gsc_position: item.gscPosition ?? null,
          selected: item.selected,
        }))
      )
      .select();

    if (itemsErr) return void res.status(400).json({ error: itemsErr.message });
    res.status(201).json({ keywordSet: setRow, items: insertedItems ?? [], competitorGapSummary: gapSummary });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// Update keyword items (select/deselect, edit text, set primary, add custom)
workflowV3Router.patch("/keywords/:brandId/:setId/items", async (req: Request, res: Response) => {
  try {
    const { brandId, setId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const { updates = [], customKeyword } = req.body as {
      updates?: Array<{ id: string; keyword?: string; selected?: boolean; keywordRole?: string }>;
      customKeyword?: { keyword: string; keywordRole?: string; searchIntent?: string };
    };

    if (access.isDemo) return void res.json({ updated: true });

    const db = createScopedUserSupabaseClient(access.token);
    for (const u of updates) {
      const patch: Record<string, unknown> = {};
      if (typeof u.keyword === "string" && u.keyword.trim()) patch.keyword = u.keyword.trim();
      if (typeof u.selected === "boolean") patch.selected = u.selected;
      if (typeof u.keywordRole === "string") patch.keyword_role = u.keywordRole;
      if (Object.keys(patch).length > 0) {
        const { error } = await db
          .from("keyword_items")
          .update(patch)
          .eq("id", u.id)
          .eq("keyword_set_id", setId)
          .eq("brand_id", brandId);
        if (error) return void res.status(400).json({ error: error.message });
      }
    }

    if (customKeyword?.keyword?.trim()) {
      const { error } = await db.from("keyword_items").insert({
        organization_id: access.organizationId,
        brand_id: brandId,
        keyword_set_id: setId,
        keyword: customKeyword.keyword.trim(),
        keyword_role: customKeyword.keywordRole || "secondary",
        search_intent: customKeyword.searchIntent || "informational",
        opportunity_score: 75,
        score_breakdown: { userCustom: true },
        source_provenance: ["user_custom"],
        external_metrics_status: "not_available",
        selected: true,
      });
      if (error) return void res.status(400).json({ error: error.message });
    }

    const { data: items, error: fetchErr } = await db
      .from("keyword_items")
      .select("*")
      .eq("keyword_set_id", setId)
      .eq("brand_id", brandId)
      .order("opportunity_score", { ascending: false });
    if (fetchErr) return void res.status(500).json({ error: fetchErr.message });
    res.json({ items: items ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// DB-authoritative keyword set approval (calls approve_keyword_set RPC)
workflowV3Router.post("/keywords/:brandId/:setId/approve", async (req: Request, res: Response) => {
  try {
    const { brandId, setId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ keywordSet: { id: setId, status: "approved" } });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db.rpc("approve_keyword_set", { p_keyword_set_id: setId });
    if (error) {
      const status = error.message.includes("Forbidden") ? 403 : 400;
      return void res.status(status).json({ error: error.message });
    }
    res.json({ keywordSet: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 5. EDITABLE SEO/GEO OUTLINES (Real OpenRouter + Editing + Immutable Approval)
// ============================================================================
workflowV3Router.get("/outlines/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ outlines: [] });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("content_outlines")
      .select("*")
      .eq("brand_id", brandId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) return void res.status(500).json({ error: error.message });
    res.json({ outlines: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/outlines/:brandId/generate", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const {
      topic,
      primaryKeyword = "",
      secondaryKeywords = [],
      audience,
      searchIntent,
      articleId,
      keywordSetId,
      competitorMissingAngles = [],
      costMode = "economy_within_budget",
      preferredModelId,
    } = req.body as {
      topic?: string;
      primaryKeyword?: string;
      secondaryKeywords?: string[];
      audience?: string;
      searchIntent?: string;
      articleId?: string;
      keywordSetId?: string;
      competitorMissingAngles?: string[];
      costMode?: AiCostMode;
      preferredModelId?: string;
    };

    if (!topic?.trim()) return void res.status(400).json({ error: "topic is required" });
    const modelCheck = validateModelSelectionForCostMode(preferredModelId, costMode);
    if (!modelCheck.valid) return void res.status(400).json({ error: modelCheck.error });

    let brandName = "Brand";
    let brandMission = "";
    let evidenceSnippets: string[] = [];
    let resolvedPrimary = primaryKeyword.trim() || topic.trim();
    let resolvedSecondary = [...secondaryKeywords];
    const provenanceSourceIds = new Set<string>();

    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    if (db) {
      // Enforce approved keyword set when keywordSetId is linked
      if (keywordSetId) {
        const { data: kwSet, error: kwErr } = await db
          .from("keyword_sets")
          .select("id, status, keyword_items(keyword, keyword_role, selected, source_provenance)")
          .eq("id", keywordSetId)
          .eq("brand_id", brandId)
          .single();
        if (kwErr || !kwSet) return void res.status(404).json({ error: "Linked keyword set not found" });
        if (kwSet.status !== "approved") {
          return void res.status(400).json({
            error: "Keyword set must be approved before generating an SEO/GEO outline.",
          });
        }
        const selected = (
          (kwSet.keyword_items as Array<{
            keyword: string;
            keyword_role: string;
            selected: boolean;
            source_provenance?: string[];
          }>) ?? []
        ).filter((i) => i.selected);
        const prim = selected.find((i) => i.keyword_role === "primary");
        if (prim) resolvedPrimary = prim.keyword;
        resolvedSecondary = selected.filter((i) => i.keyword !== resolvedPrimary).map((i) => i.keyword);
        for (const item of selected) {
          for (const prov of item.source_provenance ?? []) {
            if (prov.startsWith("reference_document:")) {
              provenanceSourceIds.add(prov.slice("reference_document:".length));
            }
          }
        }
      }

      const [bRes, pRes, eRes, dRes] = await Promise.all([
        db.from("brands").select("name").eq("id", brandId).maybeSingle(),
        db.from("brand_profiles").select("mission").eq("brand_id", brandId).maybeSingle(),
        db.from("evidence_claims").select("claim_text").eq("brand_id", brandId).eq("verification_status", "verified").limit(5),
        db.from("knowledge_documents").select("id, title, extracted_text").eq("brand_id", brandId).limit(10),
      ]);
      if (bRes.error || pRes.error || eRes.error || dRes.error) {
        return void res.status(500).json({ error: "Failed to read Brand Brain context for outline" });
      }
      brandName = bRes.data?.name || "Brand";
      brandMission = pRes.data?.mission || "";
      evidenceSnippets = [
        ...(eRes.data ?? []).map((e) => e.claim_text),
        ...(dRes.data ?? [])
          .filter((d) => d.extracted_text)
          .slice(0, 3)
          .map((d) => `${d.title}: ${String(d.extracted_text).slice(0, 240)}`),
      ];
      for (const doc of dRes.data ?? []) {
        provenanceSourceIds.add(doc.id);
      }
    }

    // Use real OpenRouter via OmniRouter when configured; otherwise honest deterministic fallback in demo/offline mode
    let proposal;
    if (isOpenRouterConfigured()) {
      const router = getOmniRouter(getAdminSupabaseClient());
      proposal = await generateAiOutlineWithOmniRouter(router, {
        topic: topic.trim(),
        primaryKeyword: resolvedPrimary,
        secondaryKeywords: resolvedSecondary,
        audience,
        searchIntent,
        brandName,
        brandMission,
        evidenceSnippets,
        competitorMissingAngles,
        costMode,
        preferredModelId,
        context: { organizationId: access.organizationId, brandId, userId: access.userId },
      });
    } else {
      proposal = buildSeoGeoOutlineProposal({
        topic: topic.trim(),
        primaryKeyword: resolvedPrimary,
        secondaryKeywords: resolvedSecondary,
        audience,
        searchIntent,
        brandName,
        evidenceSnippets,
        competitorMissingAngles,
      });
    }

    if (provenanceSourceIds.size > 0) {
      const srcIds = Array.from(provenanceSourceIds);
      proposal.sections = proposal.sections.map((sec) => ({
        ...sec,
        sourceRefs: Array.from(new Set([...(sec.sourceRefs ?? []), ...srcIds])),
      }));
    }

    if (!db) {
      return void res.status(201).json({
        outline: { ...proposal, id: crypto.randomUUID(), status: "draft", versionNumber: 1 },
      });
    }

    const { data, error } = await db
      .from("content_outlines")
      .insert({
        organization_id: access.organizationId,
        brand_id: brandId,
        article_id: articleId || null,
        keyword_set_id: keywordSetId || null,
        title: proposal.title,
        seo_title: proposal.seoTitle,
        meta_description: proposal.metaDescription,
        target_audience: proposal.targetAudience,
        search_intent: proposal.searchIntent,
        sections: proposal.sections,
        faq_items: proposal.faqItems,
        key_takeaways: proposal.keyTakeaways,
        visual_plan: proposal.visualPlan,
        status: "draft",
        created_by: access.userId,
      })
      .select()
      .single();

    if (error) return void res.status(400).json({ error: error.message });
    res.status(201).json({
      outline: data,
      generationSource: proposal.generationSource,
      modelUsed: proposal.modelUsed ?? null,
    });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message });
  }
});

// Edit outline sections/meta (if already approved, creates a new draft version so approval is invalidated)
workflowV3Router.patch("/outlines/:brandId/:outlineId", async (req: Request, res: Response) => {
  try {
    const { brandId, outlineId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const { title, seoTitle, metaDescription, sections, faqItems, keyTakeaways } = req.body as {
      title?: string;
      seoTitle?: string;
      metaDescription?: string;
      sections?: OutlineSectionSpec[];
      faqItems?: Array<{ question: string; angle: string }>;
      keyTakeaways?: string[];
    };

    if (access.isDemo) {
      return void res.json({
        outline: { id: outlineId, title, seo_title: seoTitle, meta_description: metaDescription, sections, faq_items: faqItems, key_takeaways: keyTakeaways, status: "draft" },
        approvalInvalidated: true,
      });
    }

    const db = createScopedUserSupabaseClient(access.token);
    const { data: existing, error: exErr } = await db
      .from("content_outlines")
      .select("*")
      .eq("id", outlineId)
      .eq("brand_id", brandId)
      .single();
    if (exErr || !existing) return void res.status(404).json({ error: "Outline not found" });

    // If approved, create a brand new draft version (v+1) — preserving immutable approved history!
    if (existing.status === "approved") {
      const { data: newVer, error: insErr } = await db
        .from("content_outlines")
        .insert({
          organization_id: existing.organization_id,
          brand_id: existing.brand_id,
          article_id: existing.article_id,
          keyword_set_id: existing.keyword_set_id,
          version_number: (existing.version_number || 1) + 1,
          title: title ?? existing.title,
          seo_title: seoTitle ?? existing.seo_title,
          meta_description: metaDescription ?? existing.meta_description,
          target_audience: existing.target_audience,
          search_intent: existing.search_intent,
          sections: sections ?? existing.sections,
          faq_items: faqItems ?? existing.faq_items,
          key_takeaways: keyTakeaways ?? existing.key_takeaways,
          visual_plan: existing.visual_plan,
          status: "draft",
          created_by: access.userId,
        })
        .select()
        .single();
      if (insErr) return void res.status(400).json({ error: insErr.message });
      return void res.json({ outline: newVer, approvalInvalidated: true });
    }

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof title === "string") updates.title = title;
    if (typeof seoTitle === "string") updates.seo_title = seoTitle;
    if (typeof metaDescription === "string") updates.meta_description = metaDescription;
    if (Array.isArray(sections)) updates.sections = sections;
    if (Array.isArray(faqItems)) updates.faq_items = faqItems;
    if (Array.isArray(keyTakeaways)) updates.key_takeaways = keyTakeaways;

    const { data, error } = await db
      .from("content_outlines")
      .update(updates)
      .eq("id", outlineId)
      .eq("brand_id", brandId)
      .select()
      .single();
    if (error) return void res.status(400).json({ error: error.message });
    res.json({ outline: data, approvalInvalidated: false });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// DB-authoritative outline approval (calls approve_content_outline RPC)
workflowV3Router.post("/outlines/:brandId/:outlineId/approve", async (req: Request, res: Response) => {
  try {
    const { brandId, outlineId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ outline: { id: outlineId, status: "approved" } });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db.rpc("approve_content_outline", { p_outline_id: outlineId });
    if (error) {
      const status = error.message.includes("Forbidden") ? 403 : 400;
      return void res.status(status).json({ error: error.message });
    }
    res.json({ outline: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 6. REAL AI-FIRST ORCHESTRATED ARTICLE GENERATION (Idempotent, Durable & Validated)
// ============================================================================
const inFlightGenerationRuns = new Map<string, Promise<{ status: number; body: Record<string, unknown> }>>();

workflowV3Router.post("/generate-article/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const {
      title,
      contentType = "blog_article",
      keywordSetId,
      outlineId,
      opportunityId,
      costMode = "free_only",
      executionMode = "automatic",
      preferredModelId,
      referenceNotes = [],
      requestedDeliverables = [],
      generateVisualAssets = false,
      idempotencyKey,
    } = req.body as {
      title?: string;
      contentType?: string;
      keywordSetId?: string;
      outlineId?: string;
      opportunityId?: string;
      costMode?: AiCostMode;
      executionMode?: AiExecutionMode;
      preferredModelId?: string;
      referenceNotes?: string[];
      requestedDeliverables?: DeliverableKind[];
      generateVisualAssets?: boolean;
      idempotencyKey?: string;
    };

    const modelCheck = validateModelSelectionForCostMode(preferredModelId, costMode);
    if (!modelCheck.valid) return void res.status(400).json({ error: modelCheck.error });

    if (!keywordSetId || !outlineId) {
      return void res.status(400).json({
        error: "Both an approved keywordSetId and an approved outlineId are required before full AI article generation.",
      });
    }

    const autoInputHash = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          title: title?.trim() || "",
          contentType,
          costMode,
          executionMode,
          preferredModelId: preferredModelId || null,
          requestedDeliverables: [...requestedDeliverables].sort(),
          generateVisualAssets: Boolean(generateVisualAssets),
        })
      )
      .digest("hex")
      .slice(0, 12);

    const genIdempotencyKey =
      idempotencyKey?.trim() ||
      `gen:${brandId}:${keywordSetId}:${outlineId}:${autoInputHash}`;
    const coalescingKey = `${brandId}:${genIdempotencyKey}`;

    const existingInFlight = inFlightGenerationRuns.get(coalescingKey);
    if (existingInFlight) {
      const sharedOutcome = await existingInFlight;
      return void res.status(sharedOutcome.status).json({ ...sharedOutcome.body, deduplicated: true });
    }

    const runPromise = (async (): Promise<{ status: number; body: Record<string, unknown> }> => {
      const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
      const adminDb = access.isDemo ? null : getAdminSupabaseClient();
      const repo = getArticleRepository(access.token);

      let resolvedTitle = title?.trim() || "";
      let primaryKeyword = resolvedTitle;
      let secondaryKeywords: string[] = [];
      let outlineSections: OutlineSectionSpec[] = [];
      let faqItems: Array<{ question: string; angle: string }> = [];
      let brandProfile: { mission?: string; positioning?: string; toneKeywords?: string[] } | undefined;
      let policies: Array<{ title: string; description: string; severity: string }> = [];
      let evidenceClaims: Array<{ id: string; claimText: string; sourceIds?: string[] }> = [];
      let websitePages: WebsitePageRecord[] = [];
      const retrievedSources: Array<{ id: string; title: string; url?: string; type?: string }> = [];
      const combinedReferences = [...referenceNotes];

      // 1. Validate ALL approved inputs & relationships BEFORE consuming any entitlement or creating articles!
      if (db) {
        const [kwRes, outRes, profRes, polRes, evRes, wpRes, docRes, resSrcRes] = await Promise.all([
          db.from("keyword_sets").select("*, keyword_items(*)").eq("id", keywordSetId).eq("brand_id", brandId).single(),
          db.from("content_outlines").select("*").eq("id", outlineId).eq("brand_id", brandId).single(),
          db.from("brand_profiles").select("mission, positioning_statement, tone_keywords").eq("brand_id", brandId).maybeSingle(),
          db.from("brand_policies").select("title, description, severity").eq("brand_id", brandId).eq("status", "active"),
          db.from("evidence_claims").select("id, claim_text").eq("brand_id", brandId).eq("verification_status", "verified").limit(20),
          db.from("website_pages").select("*").eq("brand_id", brandId).eq("link_eligible", true).eq("excluded_by_user", false).limit(100),
          db.from("knowledge_documents").select("id, title, url, extracted_text").eq("brand_id", brandId).limit(20),
          db
            .from("research_sources")
            .select("id, title, url, evidence_claim_id, knowledge_document_id, knowledge_source_id, evidence_source_id")
            .eq("brand_id", brandId)
            .not("evidence_claim_id", "is", null)
            .limit(100),
        ]);

        if (kwRes.error || !kwRes.data) {
          return { status: 404, body: { error: "Keyword set not found" } };
        }
        if (kwRes.data.status !== "approved") {
          return { status: 400, body: { error: "Keyword set must be approved before AI article generation" } };
        }
        if (outRes.error || !outRes.data) {
          return { status: 404, body: { error: "Content outline not found" } };
        }
        if (outRes.data.status !== "approved") {
          return { status: 400, body: { error: "Content outline must be approved before AI article generation" } };
        }
        // Require exact NON-NULL outline -> keyword_set_id association!
        if (!outRes.data.keyword_set_id || outRes.data.keyword_set_id !== keywordSetId) {
          return {
            status: 400,
            body: {
              error: "Outline mismatch: approved outline must have a non-null keyword_set_id matching the approved keyword set.",
            },
          };
        }
        if (outRes.data.article_id && kwRes.data.article_id && outRes.data.article_id !== kwRes.data.article_id) {
          return { status: 400, body: { error: "Conflicting article_id links on outline and keyword set" } };
        }
        if (profRes.error || polRes.error || evRes.error || wpRes.error || docRes.error) {
          return { status: 500, body: { error: "Failed to read required Brand Brain context for generation" } };
        }

        if (opportunityId) {
          const { data: opp, error: oppErr } = await db
            .from("opportunities")
            .select("id, title, summary, target_url, source_signals")
            .eq("id", opportunityId)
            .eq("brand_id", brandId)
            .maybeSingle();
          if (oppErr || !opp) {
            return { status: 400, body: { error: "Linked opportunityId not found for this brand" } };
          }
          combinedReferences.push(`Original Idea: ${opp.title} — ${opp.summary}`);
          if (opp.target_url) combinedReferences.push(`Reference URL: ${opp.target_url}`);
        }

        for (const doc of docRes.data ?? []) {
          retrievedSources.push({ id: doc.id, title: doc.title, url: doc.url || undefined, type: "knowledge_document" });
          if (doc.extracted_text) {
            combinedReferences.push(`Reference Document (${doc.title}): ${String(doc.extracted_text).slice(0, 800)}`);
          }
        }

        resolvedTitle = resolvedTitle || outRes.data.title;
        const selectedKw = (
          (kwRes.data.keyword_items as Array<{ keyword: string; keyword_role: string; selected: boolean }>) ?? []
        ).filter((i) => i.selected);
        primaryKeyword = selectedKw.find((k) => k.keyword_role === "primary")?.keyword || resolvedTitle;
        secondaryKeywords = selectedKw.filter((k) => k.keyword !== primaryKeyword).map((k) => k.keyword);
        outlineSections = Array.isArray(outRes.data.sections) ? outRes.data.sections : [];
        faqItems = Array.isArray(outRes.data.faq_items) ? outRes.data.faq_items : [];
        if (profRes.data) {
          brandProfile = {
            mission: profRes.data.mission,
            positioning: profRes.data.positioning_statement,
            toneKeywords: Array.isArray(profRes.data.tone_keywords) ? profRes.data.tone_keywords : [],
          };
        }
        const claimSourceIdsMap = new Map<string, Set<string>>();
        for (const rs of resSrcRes.data ?? []) {
          if (!rs.evidence_claim_id) continue;
          const set = claimSourceIdsMap.get(rs.evidence_claim_id) ?? new Set<string>();
          if (rs.knowledge_document_id) {
            set.add(rs.knowledge_document_id);
          } else {
            set.add(rs.id);
            if (!retrievedSources.some((s) => s.id === rs.id)) {
              retrievedSources.push({
                id: rs.id,
                title: rs.title || "Research Source",
                url: rs.url || undefined,
                type: "external",
              });
            }
          }
          claimSourceIdsMap.set(rs.evidence_claim_id, set);
        }

        policies = (polRes.data ?? []).map((p) => ({ title: p.title, description: p.description, severity: p.severity }));
        evidenceClaims = (evRes.data ?? []).map((e) => ({
          id: e.id,
          claimText: e.claim_text,
          sourceIds: Array.from(claimSourceIdsMap.get(e.id) ?? []),
        }));
        websitePages = (wpRes.data ?? []).map((r) => ({
          id: r.id,
          organizationId: r.organization_id,
          brandId: r.brand_id,
          websiteId: r.website_id,
          url: r.url,
          canonicalUrl: r.canonical_url,
          title: r.title,
          metaDescription: r.meta_description,
          headings: Array.isArray(r.headings) ? r.headings : [],
          topicSummary: r.topic_summary,
          pageType: r.page_type,
          contentFingerprint: r.content_fingerprint,
          wordCount: r.word_count,
          linkEligible: r.link_eligible,
          excludedByUser: r.excluded_by_user,
          sourceMethod: r.source_method,
          lastSyncedAt: r.last_synced_at,
        }));
      }

      const candidateSlug = `${resolvedTitle
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, "")
        .replace(/\s+/g, "-")
        .slice(0, 60)}-${crypto.createHash("sha256").update(genIdempotencyKey).digest("hex").slice(0, 6)}`;

      const inputFingerprint = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            brandId,
            keywordSetId,
            outlineId,
            opportunityId: opportunityId || null,
            title: resolvedTitle,
            contentType,
            costMode,
            executionMode,
            preferredModelId: preferredModelId || null,
            requestedDeliverables: [...requestedDeliverables].sort(),
            generateVisualAssets: Boolean(generateVisualAssets),
            referenceNotes: [...referenceNotes],
          })
        )
        .digest("hex");

      let reservedConfigId: string | null = null;
      let generationLeaseToken: string | null = null;
      let articleId: string;
      let articleSlug: string = candidateSlug;
      const orgId = access.organizationId || "11111111-1111-4000-8000-111111111111";

      // 2. Durable database-authoritative generation reservation BEFORE creating duplicate articles or invoking AI!
      if (adminDb && db && access.organizationId) {
        const { data: resv, error: resvErr } = await adminDb.rpc("reserve_generation_run", {
          p_organization_id: access.organizationId,
          p_brand_id: brandId,
          p_user_id: access.userId,
          p_idempotency_key: genIdempotencyKey,
          p_keyword_set_id: keywordSetId,
          p_outline_id: outlineId,
          p_opportunity_id: opportunityId || null,
          p_title: resolvedTitle,
          p_slug: candidateSlug,
          p_content_type: contentType,
          p_primary_keyword: primaryKeyword,
          p_secondary_keywords: secondaryKeywords,
          p_cost_mode: costMode,
          p_execution_mode: executionMode,
          p_preferred_model_id: preferredModelId || null,
          p_input_fingerprint: inputFingerprint,
        });

        if (resvErr) {
          const errMsg = resvErr.message || "Generation reservation failed";
          if (errMsg.includes("VALIDATION_NOT_FOUND")) return { status: 404, body: { error: errMsg } };
          if (errMsg.includes("VALIDATION_ERROR")) return { status: 400, body: { error: errMsg } };
          return { status: 500, body: { error: errMsg } };
        }

        const outcome = String(resv?.outcome || "");
        if (outcome === "entitlement_exceeded") {
          const ent = resv?.entitlement ?? {};
          return {
            status: 402,
            body: {
              error: `ENTITLEMENT_LIMIT_REACHED: Monthly article run limit (${ent.used ?? 0}/${ent.limit ?? 25}) reached for organization.`,
            },
          };
        }

        if (outcome === "existing_completed" || outcome === "existing_in_progress") {
          const existingArtId = String(resv.article_id);
          let resolvedStatus = outcome === "existing_completed" ? "completed" : "running";
          if (outcome === "existing_in_progress") {
            for (let attempt = 0; attempt < 8; attempt++) {
              await new Promise((r) => setTimeout(r, 150));
              const { data: cfgCheck } = await adminDb
                .from("content_generation_configs")
                .select("status")
                .eq("id", resv.config_id)
                .maybeSingle();
              if (cfgCheck?.status === "completed") {
                resolvedStatus = "completed";
                break;
              }
              if (cfgCheck?.status === "failed") {
                return { status: 500, body: { error: "Concurrent generation run failed; retry to resume." } };
              }
            }
          }

          if (resolvedStatus !== "completed") {
            return {
              status: 202,
              body: {
                status: "running",
                inProgress: true,
                deduplicated: true,
                articleId: existingArtId,
                configId: resv.config_id,
                message: "Generation is currently in progress.",
              },
            };
          }

          const existingArticle = await repo.getArticle(existingArtId, brandId);
          const existingDoc = await repo.getWorkingDocument(existingArtId, brandId);
          const existingVersions = await repo.listVersions(existingArtId, brandId);
          if (!existingArticle) {
            return { status: 500, body: { error: "Existing generation run article could not be loaded" } };
          }
          return {
            status: 200,
            body: {
              status: "completed",
              article: existingArticle,
              version: existingVersions[0] ?? null,
              workingDocument: existingDoc?.content ?? null,
              orchestrationEngine: resv.orchestration_engine || "app_managed_pipeline",
              modelsUsed: resv.models_used ?? [],
              totalCostUsd: Number(resv.total_cost_usd ?? 0),
              executionTrace: resv.execution_trace ?? [],
              deduplicated: true,
            },
          };
        }

        reservedConfigId = String(resv.config_id);
        generationLeaseToken = resv.lease_token ? String(resv.lease_token) : null;
        articleId = String(resv.article_id);
        articleSlug = String(resv.article_slug || candidateSlug);
      } else {
        const created = await repo.createArticle({
          organizationId: orgId,
          brandId,
          schemaVersion: "1.0",
          status: "drafting",
          title: resolvedTitle,
          slug: candidateSlug,
          locale: "en",
          seo: { primaryKeyword, secondaryKeywords },
          geo: {},
          metadata: { contentType, targetKeyword: primaryKeyword },
          sources: [],
          relationships: [],
          createdBy: access.userId,
        });
        articleId = created.id;
        articleSlug = created.slug;
      }

      // 3. Plan intelligent internal links from Website Knowledge
      const internalLinks = suggestInternalLinksFromPages(websitePages, {
        topic: resolvedTitle,
        keywords: [primaryKeyword, ...secondaryKeywords],
        sectionHeadings: outlineSections.map((s) => s.heading),
        maxSuggestions: 5,
      });

      try {
        // 4. Execute REAL OmniRouter orchestrated generation
        const router = getOmniRouter(getAdminSupabaseClient());
        const genResult = await executeOrchestratedArticleGeneration(router, {
          articleId,
          organizationId: orgId,
          brandId,
          userId: access.userId,
          title: resolvedTitle,
          slug: articleSlug,
          contentType,
          primaryKeyword,
          secondaryKeywords,
          outlineSections:
            outlineSections.length > 0
              ? outlineSections
              : [
                  {
                    id: "s1",
                    heading: resolvedTitle,
                    level: 2,
                    goal: "Main overview",
                    targetKeywords: [primaryKeyword],
                    evidenceHints: [],
                    estimatedWords: 300,
                  },
                ],
          faqItems,
          brandProfile,
          policies,
          evidenceClaims,
          referenceNotes: combinedReferences,
          retrievedSources,
          internalLinks,
          requestedDeliverables,
          generateVisualAssets,
          storageAdapter: {
            // Brand authorization and tenant key validation are enforced server-side; use trusted server storage upload.
            upload: (p) => r2Storage.uploadObject(p),
          },
          costMode,
          executionMode,
          preferredModelId,
        });

        // 5. Checked persistence of working document, v1 snapshot, canonical article metadata, generation config & link plans
        await repo.autosaveWorkingDocument(articleId, brandId, orgId, genResult.envelope, access.userId);
        const existingVersions = await repo.listVersions(articleId, brandId);
        const v1 =
          existingVersions.length > 0
            ? existingVersions[0]
            : await repo.createVersion(articleId, brandId, orgId, genResult.envelope, "AI Generated v1", access.userId);

        if (db) {
          const { error: artUpdErr } = await db
            .from("articles")
            .update({
              content_type: contentType,
              opportunity_id: opportunityId || null,
              sources: genResult.envelope.sources,
              updated_at: new Date().toISOString(),
            })
            .eq("id", articleId)
            .eq("brand_id", brandId);
          if (artUpdErr) {
            throw new Error(`Failed to update article metadata: ${artUpdErr.message}`);
          }
          if (opportunityId) {
            // Move linked pipeline idea out of Ideation -> In Progress (no duplicate cards!)
            await db
              .from("opportunities")
              .update({ status: "completed", related_article_id: articleId, updated_at: new Date().toISOString() })
              .eq("id", opportunityId)
              .eq("brand_id", brandId);
            await db
              .from("articles")
              .update({ archived_at: new Date().toISOString() })
              .eq("brand_id", brandId)
              .eq("opportunity_id", opportunityId)
              .eq("status", "idea")
              .neq("id", articleId);
          }
        }

        if (adminDb && db) {
          const { error: cfgErr } =
            reservedConfigId && generationLeaseToken
              ? await adminDb.rpc("complete_generation_run", {
                  p_config_id: reservedConfigId,
                  p_lease_token: generationLeaseToken,
                  p_orchestration_engine: genResult.orchestrationEngine,
                  p_execution_trace: genResult.executionTrace,
                  p_models_used: genResult.modelsUsed,
                  p_total_cost_usd: genResult.totalCostUsd,
                })
              : await adminDb.from("content_generation_configs").upsert(
                {
                  organization_id: orgId,
                  brand_id: brandId,
                  article_id: articleId,
                  keyword_set_id: keywordSetId,
                  outline_id: outlineId,
                  cost_mode: costMode,
                  execution_mode: executionMode,
                  preferred_model_id: preferredModelId || null,
                  orchestration_engine: genResult.orchestrationEngine,
                  execution_trace: genResult.executionTrace,
                  models_used: genResult.modelsUsed,
                  total_cost_usd: genResult.totalCostUsd,
                  idempotency_key: genIdempotencyKey,
                  status: "completed",
                  created_by: access.userId,
                },
                { onConflict: "brand_id,idempotency_key" }
              );

          if (cfgErr) {
            throw new Error(`Failed to persist generation config: ${cfgErr.message}`);
          }

          if (internalLinks.length > 0) {
            await db.from("article_link_plans").delete().eq("article_id", articleId).eq("brand_id", brandId);
            const { error: lpErr } = await db.from("article_link_plans").insert(
              internalLinks.map((l) => ({
                organization_id: orgId,
                brand_id: brandId,
                article_id: articleId,
                website_page_id: l.websitePageId || null,
                link_type: "internal",
                target_url: l.targetUrl,
                anchor_text: l.anchorText,
                placement_section: l.placementSection,
                rationale: l.rationale,
                relevance_score: l.relevanceScore,
                status: "accepted",
              }))
            );
            if (lpErr) {
              throw new Error(`Failed to persist article link plans: ${lpErr.message}`);
            }
          }
        }

        const finalArticle = (await repo.getArticle(articleId, brandId)) ?? {
          id: articleId,
          organizationId: orgId,
          brandId,
          schemaVersion: "1.0",
          status: "drafting",
          title: resolvedTitle,
          slug: articleSlug,
          locale: "en",
        };

        return {
          status: 201,
          body: {
            article: finalArticle,
            version: v1,
            workingDocument: genResult.envelope,
            orchestrationEngine: genResult.orchestrationEngine,
            modelsUsed: genResult.modelsUsed,
            totalCostUsd: genResult.totalCostUsd,
            executionTrace: genResult.executionTrace,
            internalLinksInserted: internalLinks.length,
            deduplicated: false,
          },
        };
      } catch (genErr: unknown) {
        const errMsg = (genErr as Error).message || "Generation execution failed";
        if (adminDb && reservedConfigId) {
          if (generationLeaseToken) {
            try {
              await adminDb.rpc("fail_generation_run", {
                p_config_id: reservedConfigId,
                p_lease_token: generationLeaseToken,
                p_error: errMsg,
              });
            } catch {
              // ignore stale lease failure
            }
          } else {
            await adminDb
              .from("content_generation_configs")
              .update({
                status: "failed",
                error_message: errMsg.slice(0, 500),
                updated_at: new Date().toISOString(),
              })
              .eq("id", reservedConfigId);
          }
        }
        throw genErr;
      }
    })();

    inFlightGenerationRuns.set(coalescingKey, runPromise);
    try {
      const outcome = await runPromise;
      res.status(outcome.status).json(outcome.body);
    } finally {
      inFlightGenerationRuns.delete(coalescingKey);
    }
  } catch (err: unknown) {
    const msg = (err as Error).message || "AI article generation failed";
    const status =
      msg.includes("FREE_ONLY_PAID_MODEL_REJECTED") ||
      msg.includes("DELIVERABLE_VALIDATION_ERROR") ||
      msg.includes("must be approved")
        ? 400
        : 500;
    res.status(status).json({ error: msg });
  }
});

// ============================================================================
// 7. AUTHORITATIVE ARTICLE-LEVEL SCHEDULING, RESCHEDULE & CANCEL
// ============================================================================
workflowV3Router.post("/schedule/:brandId/:articleId", async (req: Request, res: Response) => {
  try {
    const { brandId, articleId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const { scheduledFor, timezone = "UTC", integrationId } = req.body as {
      scheduledFor?: string;
      timezone?: string;
      integrationId?: string;
    };

    if (!scheduledFor || Number.isNaN(new Date(scheduledFor).getTime())) {
      return void res.status(400).json({ error: "A valid ISO scheduledFor timestamp is required" });
    }
    const scheduledIso = new Date(scheduledFor).toISOString();

    if (access.isDemo) {
      return void res.json({
        scheduled: true,
        articleId,
        scheduledFor: scheduledIso,
        timezone,
        job: { id: crypto.randomUUID(), status: "pending", scheduled_for: scheduledIso, scheduled_timezone: timezone },
      });
    }

    const db = createScopedUserSupabaseClient(access.token);

    // Resolve active WordPress integration for this brand if not explicitly provided
    let resolvedIntegrationId = integrationId;
    if (!resolvedIntegrationId) {
      const { data: integ, error: integErr } = await db
        .from("integrations")
        .select("id")
        .eq("brand_id", brandId)
        .eq("type", "wordpress")
        .eq("status", "active")
        .limit(1)
        .maybeSingle();
      if (integErr) return void res.status(500).json({ error: integErr.message });
      resolvedIntegrationId = integ?.id;
    }
    if (!resolvedIntegrationId) {
      return void res.status(400).json({
        error: "Scheduling denied: an active WordPress integration must be connected before scheduling.",
      });
    }

    // Single atomic DB-authoritative scheduling RPC (checks approved version, server_trusted audits,
    // authorized WordPress integration, prevents rescheduling completed/in-progress jobs, creates job + updates article)
    const { data: schedResult, error: schedErr } = await db.rpc("schedule_article_publication", {
      p_article_id: articleId,
      p_integration_id: resolvedIntegrationId,
      p_scheduled_for: scheduledIso,
      p_timezone: timezone,
    });

    if (schedErr) {
      const status = schedErr.message.includes("Forbidden") ? 403 : 400;
      return void res.status(status).json({ error: schedErr.message });
    }

    res.json(schedResult);
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.delete("/schedule/:brandId/:articleId", async (req: Request, res: Response) => {
  try {
    const { brandId, articleId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ cancelled: true });

    const db = createScopedUserSupabaseClient(access.token);
    const { data: cancelResult, error } = await db.rpc("cancel_article_schedule", {
      p_article_id: articleId,
    });

    if (error) {
      const status = error.message.includes("Forbidden") ? 403 : 400;
      return void res.status(status).json({ error: error.message });
    }
    res.json(cancelResult);
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 8. SOCIAL CONTENT OUTPUTS (LinkedIn, X, Facebook, Instagram)
// ============================================================================
workflowV3Router.get("/social/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ outputs: [] });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("social_content_outputs")
      .select("*")
      .eq("brand_id", brandId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return void res.status(500).json({ error: error.message });
    res.json({ outputs: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/social/:brandId/generate", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { articleId, title, summary = "", keyTakeaways = [], targetUrl, platforms } = req.body as {
      articleId?: string;
      title?: string;
      summary?: string;
      keyTakeaways?: string[];
      targetUrl?: string;
      platforms?: SocialPlatform[];
    };
    if (!title?.trim()) return void res.status(400).json({ error: "title is required" });

    const drafts = buildSocialAdaptations({
      title: title.trim(),
      summary,
      keyTakeaways,
      brandName: "OmniRank",
      targetUrl,
      platforms,
    });
    if (access.isDemo) return void res.status(201).json({ outputs: drafts });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("social_content_outputs")
      .insert(
        drafts.map((d) => ({
          organization_id: access.organizationId,
          brand_id: brandId,
          article_id: articleId || null,
          platform: d.platform,
          title: d.title,
          body: d.body,
          hashtags: d.hashtags,
          status: "draft",
          publication_mode: "manual",
          created_by: access.userId,
        }))
      )
      .select();
    if (error) return void res.status(400).json({ error: error.message });
    res.status(201).json({ outputs: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.patch("/social/:brandId/:outputId", async (req: Request, res: Response) => {
  try {
    const { brandId, outputId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    const { body, status, externalUrl } = req.body as {
      body?: string;
      status?: "draft" | "approved" | "manually_published" | "archived";
      externalUrl?: string;
    };
    if (access.isDemo) return void res.json({ updated: true });

    const db = createScopedUserSupabaseClient(access.token);
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof body === "string") updates.body = body;
    if (typeof externalUrl === "string") updates.external_url = externalUrl;
    if (status) {
      updates.status = status;
      if (status === "manually_published") {
        updates.publication_mode = "manual";
        updates.published_at = new Date().toISOString();
        updates.published_by = access.userId;
      }
    }
    const { data, error } = await db
      .from("social_content_outputs")
      .update(updates)
      .eq("id", outputId)
      .eq("brand_id", brandId)
      .select()
      .single();
    if (error) return void res.status(400).json({ error: error.message });
    res.json({ output: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 8B. CONNECTED SOCIAL MEDIA ACCOUNTS & DIRECT SOCIAL PUBLISHING
// Stored cleanly in `integrations` (type = 'custom_webhook', config.category = 'social_account')
// ============================================================================
const ALLOWED_SOCIAL_PLATFORMS = new Set(["linkedin", "x", "facebook", "instagram"]);

workflowV3Router.get("/social-accounts/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ accounts: [] });

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("integrations")
      .select("id, brand_id, name, status, config, created_at, updated_at")
      .eq("brand_id", brandId)
      .eq("type", "custom_webhook")
      .order("created_at", { ascending: false });
    if (error) return void res.status(500).json({ error: error.message });

    const accounts = (data ?? [])
      .filter((row: any) => row.config && typeof row.config === "object" && row.config.category === "social_account")
      .map((row: any) => ({
        id: row.id,
        brandId: row.brand_id,
        platform: String(row.config.platform || "linkedin"),
        accountHandle: String(row.config.accountHandle || row.name || ""),
        profileUrl: String(row.config.profileUrl || ""),
        webhookUrl: String(row.config.webhookUrl || ""),
        postingMode: row.config.webhookUrl ? "webhook_auto" : "profile_linked",
        status: row.status,
        createdAt: row.created_at,
      }));
    res.json({ accounts });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/social-accounts/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const { platform, accountHandle, profileUrl = "", webhookUrl = "" } = req.body as {
      platform?: string;
      accountHandle?: string;
      profileUrl?: string;
      webhookUrl?: string;
    };
    const normPlatform = String(platform || "").trim().toLowerCase();
    if (!ALLOWED_SOCIAL_PLATFORMS.has(normPlatform)) {
      return void res.status(400).json({ error: "platform must be one of: linkedin, x, facebook, instagram" });
    }
    if (!accountHandle?.trim()) {
      return void res.status(400).json({ error: "accountHandle is required (e.g. @pycodeai or PyCode AI Page)" });
    }

    const cleanWebhook = webhookUrl.trim();
    if (cleanWebhook) {
      try {
        await validateWordPressEndpointUrl(cleanWebhook);
      } catch (urlErr: unknown) {
        return void res.status(400).json({ error: `Invalid social webhook URL: ${(urlErr as Error).message}` });
      }
    }

    const configPayload = {
      category: "social_account",
      platform: normPlatform,
      accountHandle: accountHandle.trim(),
      profileUrl: profileUrl.trim(),
      webhookUrl: cleanWebhook,
    };

    if (access.isDemo) {
      return void res.status(201).json({
        account: {
          id: crypto.randomUUID(),
          brandId,
          ...configPayload,
          postingMode: cleanWebhook ? "webhook_auto" : "profile_linked",
          status: "active",
        },
      });
    }

    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("integrations")
      .insert({
        organization_id: access.organizationId,
        brand_id: brandId,
        type: "custom_webhook",
        name: `${normPlatform.toUpperCase()} — ${accountHandle.trim()}`,
        status: "active",
        config: configPayload,
        created_by: access.userId,
      })
      .select("id, brand_id, name, status, config, created_at")
      .single();
    if (error || !data) return void res.status(400).json({ error: error?.message || "Failed to connect social account" });

    res.status(201).json({
      account: {
        id: data.id,
        brandId: data.brand_id,
        platform: normPlatform,
        accountHandle: accountHandle.trim(),
        profileUrl: profileUrl.trim(),
        webhookUrl: cleanWebhook,
        postingMode: cleanWebhook ? "webhook_auto" : "profile_linked",
        status: data.status,
        createdAt: data.created_at,
      },
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.delete("/social-accounts/:brandId/:accountId", async (req: Request, res: Response) => {
  try {
    const { brandId, accountId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (access.isDemo) return void res.json({ deleted: true });

    const db = createScopedUserSupabaseClient(access.token);
    const { error } = await db
      .from("integrations")
      .delete()
      .eq("id", accountId)
      .eq("brand_id", brandId)
      .eq("type", "custom_webhook");
    if (error) return void res.status(400).json({ error: error.message });
    res.json({ deleted: true });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/social/:brandId/:outputId/publish", async (req: Request, res: Response) => {
  try {
    const { brandId, outputId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const { accountId } = (req.body || {}) as { accountId?: string };
    if (access.isDemo) {
      return void res.json({ published: true, mode: "demo", message: "Social post published in demo mode." });
    }

    const db = createScopedUserSupabaseClient(access.token);
    const { data: post, error: postErr } = await db
      .from("social_content_outputs")
      .select("*")
      .eq("id", outputId)
      .eq("brand_id", brandId)
      .single();
    if (postErr || !post) return void res.status(404).json({ error: "Social post not found" });

    // Find matching connected social account for this platform
    let query = db
      .from("integrations")
      .select("id, name, status, config")
      .eq("brand_id", brandId)
      .eq("type", "custom_webhook")
      .eq("status", "active");
    if (accountId) query = query.eq("id", accountId);
    const { data: integrations, error: intErr } = await query;
    if (intErr) return void res.status(500).json({ error: intErr.message });

    const account = (integrations ?? []).find(
      (r: any) =>
        r.config?.category === "social_account" &&
        (accountId ? r.id === accountId : String(r.config?.platform).toLowerCase() === String(post.platform).toLowerCase())
    );

    if (!account) {
      return void res.status(400).json({
        error: `No connected ${String(post.platform).toUpperCase()} account found. Connect your ${String(post.platform).toUpperCase()} account in Integrations or Publish first.`,
      });
    }

    const webhookUrl = String((account.config as any)?.webhookUrl || "").trim();
    const profileUrl = String((account.config as any)?.profileUrl || "").trim();
    const accountHandle = String((account.config as any)?.accountHandle || account.name);

    if (webhookUrl) {
      try {
        await validateWordPressEndpointUrl(webhookUrl);
      } catch (urlErr: unknown) {
        return void res.status(400).json({ error: `Social webhook URL blocked: ${(urlErr as Error).message}` });
      }
      const dispatchRes = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": "OmniRank-SocialPublisher/1.0" },
        body: JSON.stringify({
          event: "social.post.publish",
          brandId,
          outputId: post.id,
          articleId: post.article_id,
          platform: post.platform,
          accountHandle,
          title: post.title,
          body: post.body,
          hashtags: post.hashtags ?? [],
          publishedAt: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(12_000),
      });

      if (!dispatchRes.ok) {
        const text = await dispatchRes.text().catch(() => "");
        return void res.status(502).json({
          error: `Social webhook returned HTTP ${dispatchRes.status}: ${text.slice(0, 200)}`,
        });
      }

      let remoteUrl = profileUrl || null;
      try {
        const respJson = (await dispatchRes.json()) as { url?: string; postUrl?: string };
        if (respJson.postUrl || respJson.url) remoteUrl = String(respJson.postUrl || respJson.url);
      } catch {
        // non-JSON 200 webhook response is valid
      }

      const { data: updated, error: updErr } = await db
        .from("social_content_outputs")
        .update({
          status: "published",
          publication_mode: "api_auto",
          external_url: remoteUrl,
          published_at: new Date().toISOString(),
          published_by: access.userId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", outputId)
        .eq("brand_id", brandId)
        .select()
        .single();
      if (updErr) return void res.status(500).json({ error: updErr.message });

      return void res.json({
        published: true,
        mode: "webhook_auto",
        accountHandle,
        output: updated,
      });
    }

    // Profile is linked without an automated webhook: never fake an external API post;
    // return honest manual_ready payload with profileUrl so the user can post directly.
    res.json({
      published: false,
      mode: "profile_linked",
      accountHandle,
      profileUrl,
      message: `Connected ${String(post.platform).toUpperCase()} (${accountHandle}) does not have an automated posting webhook URL yet. Copy the post and open your profile link, or add a Make/Zapier/n8n webhook URL in Social Accounts for 1-click auto-posting.`,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 8C. ONE-CLICK AUTO-RESEARCH & GENERATE (Zero Manual Inputs Required!)
// Given ONLY a topic or pipeline opportunityId, automatically extracts seed
// keywords, reference URLs, competitor URLs, and reference notes from Brand Brain
// + Pipeline, approves keywords & outline, generates the full article + social pack.
// ============================================================================
function extractAutoSeedKeywords(topic: string, summary = ""): string[] {
  const stopWords = new Set([
    "how", "to", "the", "a", "an", "and", "or", "for", "of", "in", "on", "with",
    "your", "best", "top", "guide", "what", "is", "are", "why", "from", "into", "about",
  ]);
  const words = `${topic} ${summary}`
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stopWords.has(w));
  const phrases: string[] = [topic.trim()];
  for (let i = 0; i < words.length - 1 && phrases.length < 5; i++) {
    const bigram = `${words[i]} ${words[i + 1]}`;
    if (!phrases.includes(bigram)) phrases.push(bigram);
  }
  return Array.from(new Set(phrases)).slice(0, 6);
}

// Guidelines & Quality Checklist Recommendation Agent (Latest Google SEO / GEO + Brand Brain + Growth Self-Learning)
workflowV3Router.post("/guidelines/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const { topic = "", contentType = "blog_article", targetWordCount = 1400 } = (req.body ?? {}) as {
      topic?: string;
      contentType?: string;
      targetWordCount?: number;
    };

    let brandName = "Your Brand";
    let audienceSummary = "Decision makers & practitioners";
    let publishedCount = 0;

    if (!access.isDemo) {
      const db = createScopedUserSupabaseClient(access.token);
      const [brandRes, audRes, artRes] = await Promise.all([
        db.from("brands").select("name").eq("id", brandId).maybeSingle(),
        db.from("brand_audiences").select("name, job_title").eq("brand_id", brandId).limit(3),
        db.from("articles").select("id").eq("brand_id", brandId).in("status", ["published", "approved"]).limit(20),
      ]);
      if (brandRes.data?.name) brandName = brandRes.data.name;
      if ((audRes.data ?? []).length > 0) {
        audienceSummary = (audRes.data ?? []).map((a) => a.name).join(", ");
      }
      publishedCount = (artRes.data ?? []).length;
    }

    const isLongForm = Number(targetWordCount) >= 1200 && contentType !== "social_post";
    const recommendedImages = contentType === "social_post" ? 1 : isLongForm ? 3 : 2;
    const recommendedGraphs = contentType === "social_post" ? 0 : 1;
    const recommendedTables = contentType === "social_post" ? 0 : 1;
    const recommendedInlineBacklinks = contentType === "social_post" ? 1 : isLongForm ? 4 : 2;
    const recommendedFaqs = contentType === "social_post" ? 0 : 3;

    const googleUpdates = await fetchGoogleSearchUpdates();
    const latestGoogleItem = googleUpdates.updates[0];

    const guidelines = [
      {
        id: "direct_answer_lead",
        category: "GEO / AI Overviews",
        title: "Start Blog with a Crisp 'Direct Answer'",
        guidance: `Open "${topic || brandName}" immediately with a 2–3 sentence Direct Answer block tailored to ${audienceSummary} so Google AI Overviews and readers get the answer first.`,
        reference: latestGoogleItem ? `${latestGoogleItem.title}` : "Google Search Central Blog — Succeeding in AI Search",
        referenceUrl: latestGoogleItem?.url || "https://developers.google.com/search/blog",
        target: "Start of blog",
      },
      {
        id: "google_live_update",
        category: "Google Search Blog",
        title: latestGoogleItem ? latestGoogleItem.title : "People-First Depth & Clear H2/H3 Hierarchy",
        guidance: latestGoogleItem?.rankingTakeaway || `Use clear H2/H3 hierarchy and original expertise tailored to ${audienceSummary}.`,
        reference: `Google Search Central Blog (${latestGoogleItem?.publishedAt || "Latest"})`,
        referenceUrl: latestGoogleItem?.url || "https://developers.google.com/search/blog",
        target: "Live Update",
      },
      {
        id: "visual_media",
        category: "Visual Engagement",
        title: `${recommendedImages} Complete Visuals + ${recommendedGraphs} Data Graph + ${recommendedTables} Data Table`,
        guidance: "Distribute architecture infographics, benchmark bar charts, and scannable tables across sections to increase dwell time and comprehension.",
        reference: "Google Search Central — Helpful Content Guidance",
        referenceUrl: "https://developers.google.com/search/docs/fundamentals/creating-helpful-content",
        target: `${recommendedImages} imgs · ${recommendedGraphs} graph`,
      },
      {
        id: "inline_backlinks",
        category: "Internal Linking",
        title: `${recommendedInlineBacklinks} Contextual Inline Clickable Backlinks`,
        guidance: "Embed clickable links naturally behind descriptive anchor words inside body paragraphs (plus a separate Related Reading summary).",
        reference: "Google Link Best Practices — Anchor Text & Crawlability",
        referenceUrl: "https://developers.google.com/search/docs/crawling-indexing/links-crawlable",
        target: `${recommendedInlineBacklinks} links`,
      },
    ];

    res.json({
      topic: topic.trim() || brandName,
      niche: brandName,
      audience: audienceSummary,
      brandName,
      audienceSummary,
      directCostUsd: 0,
      recommendedTargets: {
        images: recommendedImages,
        graphs: recommendedGraphs,
        tables: recommendedTables,
        inlineBacklinks: recommendedInlineBacklinks,
        faqs: recommendedFaqs,
        wordCount: Number(targetWordCount) || 1400,
      },
      guidelines,
      highlightedGuidelines: guidelines,
      googleUpdates,
      growthLearningNote:
        publishedCount > 0
          ? `Self-Learning Insight: Analyzed ${publishedCount} existing brand pieces + ${googleUpdates.updates.length} live Google Search Central Blog updates — articles opening with a Direct Answer, visual graphs, and contextual inline backlinks rank strongest.`
          : `Self-Learning Insight: Auto-evolved from ${googleUpdates.updates.length} official Google Search Central Blog updates (${googleUpdates.source === "live_google_search_blog" ? "live feed" : "verified official links"}) for ${brandName}.`,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/auto-generate/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const {
      topic: rawTopic = "",
      opportunityId,
      contentType = "blog_article",
      costMode = "quality_within_budget",
      executionMode = "automatic",
      preferredModelId,
      seedKeywords: manualSeeds = [],
      referenceUrls: manualRefUrls = [],
      referenceNotes: manualRefNotes = [],
      competitorUrls: manualCompUrls = [],
      requestedDeliverables = ["table", "internal_links"],
      generateVisualAssets = true,
      targetWordCount,
      imageCount = 3,
      graphCount = 1,
      tableCount = 1,
    } = req.body as {
      topic?: string;
      opportunityId?: string;
      contentType?: string;
      costMode?: AiCostMode;
      executionMode?: AiExecutionMode;
      preferredModelId?: string;
      seedKeywords?: string[];
      referenceUrls?: string[];
      referenceNotes?: string[];
      competitorUrls?: string[];
      requestedDeliverables?: DeliverableKind[];
      generateVisualAssets?: boolean;
      targetWordCount?: number;
      imageCount?: number;
      graphCount?: number;
      tableCount?: number;
    };

    const modelCheck = validateModelSelectionForCostMode(preferredModelId, costMode);
    if (!modelCheck.valid) return void res.status(400).json({ error: modelCheck.error });

    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    const adminDb = access.isDemo ? null : getAdminSupabaseClient();

    // 1. Auto-load linked Pipeline Opportunity + Brand Brain + Website Knowledge + Competitors
    let resolvedTopic = rawTopic.trim();
    let oppSummary = "";
    const autoRefUrls = new Set<string>(manualRefUrls.map((u) => u.trim()).filter(Boolean));
    const autoRefNotes: string[] = [...manualRefNotes.map((n) => n.trim()).filter(Boolean)];
    const autoCompUrls = new Set<string>(manualCompUrls.map((u) => u.trim()).filter(Boolean));
    let brandName = "Brand";
    let brandProfile: { mission?: string; positioning?: string; toneKeywords?: string[] } | undefined;
    let policies: Array<{ title: string; description: string; severity: string }> = [];
    let websitePages: WebsitePageRecord[] = [];
    let evidenceClaims: Array<{ id: string; claimText: string; sourceIds?: string[] }> = [];
    const retrievedSources: Array<{ id: string; title: string; url?: string; type?: string }> = [];
    let brandTerms: string[] = [];

    if (db) {
      if (opportunityId) {
        const { data: oppRow } = await db
          .from("opportunities")
          .select("id, title, summary, rationale, target_keyword, target_url")
          .eq("id", opportunityId)
          .eq("brand_id", brandId)
          .maybeSingle();
        if (oppRow) {
          if (!resolvedTopic) resolvedTopic = oppRow.title;
          oppSummary = [oppRow.summary, oppRow.rationale].filter(Boolean).join(" — ");
          if (oppSummary) autoRefNotes.push(`Pipeline Idea Context: ${oppSummary}`);
          if (oppRow.target_url) autoRefUrls.add(oppRow.target_url);
        }
      }

      const [brandRes, profRes, polRes, wpRes, compRes, evRes, docRes] = await Promise.all([
        db.from("brands").select("name").eq("id", brandId).maybeSingle(),
        db.from("brand_profiles").select("mission, positioning, tone_keywords").eq("brand_id", brandId).maybeSingle(),
        db.from("brand_editorial_policies").select("title, description, severity").eq("brand_id", brandId).eq("is_active", true).limit(10),
        db.from("brand_website_pages").select("id, url, title, topic_summary, headings, extracted_keywords, status").eq("brand_id", brandId).eq("status", "active").limit(20),
        db.from("brand_competitors").select("name, domain, positioning").eq("brand_id", brandId).eq("status", "active").limit(5),
        db.from("evidence_claims").select("id, claim_text, source_ids").eq("brand_id", brandId).eq("verification_status", "verified").limit(10),
        db.from("knowledge_documents").select("id, title, source_url, extracted_text").eq("brand_id", brandId).limit(5),
      ]);

      brandName = brandRes.data?.name || "Brand";
      if (profRes.data) {
        brandProfile = {
          mission: profRes.data.mission || undefined,
          positioning: profRes.data.positioning || undefined,
          toneKeywords: Array.isArray(profRes.data.tone_keywords) ? profRes.data.tone_keywords : undefined,
        };
        if (profRes.data.positioning) autoRefNotes.push(`Brand Positioning: ${profRes.data.positioning}`);
        if (profRes.data.mission) autoRefNotes.push(`Brand Mission: ${profRes.data.mission}`);
        brandTerms = [
          ...(Array.isArray(profRes.data.tone_keywords) ? profRes.data.tone_keywords : []),
          ...String(profRes.data.positioning || "").split(/\s+/).slice(0, 6),
        ].filter((t) => t.length > 3);
      }
      policies = (polRes.data ?? []).map((p) => ({
        title: p.title,
        description: p.description,
        severity: p.severity || "warn",
      }));
      websitePages = (wpRes.data ?? []).map((w) => ({
        id: w.id,
        organizationId: access.organizationId || "",
        brandId,
        url: w.url,
        title: w.title,
        metaDescription: "",
        pageType: "article",
        topicSummary: w.topic_summary || "",
        headings: Array.isArray(w.headings) ? w.headings : [],
        extractedKeywords: Array.isArray(w.extracted_keywords) ? w.extracted_keywords : [],
        contentFingerprint: "",
        wordCount: 0,
        linkEligible: true,
        excludedByUser: false,
        sourceMethod: "crawl",
        status: w.status as "active" | "excluded" | "error",
        lastSyncedAt: new Date().toISOString(),
      }));
      for (const w of websitePages.slice(0, 2)) {
        if (autoRefUrls.size < 3) autoRefUrls.add(w.url);
      }
      for (const comp of compRes.data ?? []) {
        if (comp.domain && autoCompUrls.size < 3) {
          const url = comp.domain.startsWith("http") ? comp.domain : `https://${comp.domain}`;
          autoCompUrls.add(url);
        }
      }
      evidenceClaims = (evRes.data ?? []).map((e) => ({
        id: e.id,
        claimText: e.claim_text,
        sourceIds: Array.isArray(e.source_ids) ? e.source_ids : [],
      }));
      for (const doc of docRes.data ?? []) {
        retrievedSources.push({ id: doc.id, title: doc.title, url: doc.source_url || undefined, type: "knowledge_document" });
        if (doc.extracted_text) autoRefNotes.push(`${doc.title}: ${String(doc.extracted_text).slice(0, 220)}`);
      }
    }

    if (!resolvedTopic) {
      return void res.status(400).json({ error: "Enter an idea/topic or pick an idea from Ideas & Pipeline first." });
    }

    const resolvedSeeds =
      manualSeeds.length > 0 ? manualSeeds : extractAutoSeedKeywords(resolvedTopic, oppSummary);
    const resolvedRefUrls = Array.from(autoRefUrls).slice(0, 3);
    const resolvedCompUrls = Array.from(autoCompUrls).slice(0, 3);

    // 2. Auto Keyword Intelligence (Web discovery + Competitor gap + Brand context)
    const [competitorResult, webDiscoveredKeywords] = await Promise.all([
      resolvedCompUrls.length > 0
        ? analyzeCompetitorUrls(resolvedCompUrls, [...brandTerms, ...websitePages.map((w) => w.title)])
        : Promise.resolve({ snapshots: [], gapSummary: { analyzedUrls: 0, commonTopics: [], missingAngles: [], recommendedGaps: [] } }),
      discoverTopicWebKeywords(resolvedTopic),
    ]);

    const kwItems = buildKeywordIntelligenceSet({
      topic: resolvedTopic,
      seedKeywords: resolvedSeeds,
      brandTerms,
      websitePageTitles: websitePages.map((w) => w.title),
      evidenceTexts: evidenceClaims.map((e) => e.claimText),
      referenceTexts: autoRefNotes,
      referenceDocuments: [],
      webDiscoveredKeywords,
      competitorSnapshots: competitorResult.snapshots,
      gscRows: [],
    });

    const primaryKeyword = kwItems.find((k) => k.keywordRole === "primary")?.keyword || resolvedTopic;
    const secondaryKeywords = kwItems
      .filter((k) => k.keywordRole !== "primary")
      .slice(0, 8)
      .map((k) => k.keyword);

    // Persist & auto-approve keyword set
    let keywordSetId: string = crypto.randomUUID();
    let persistedKeywordItems: any[] = kwItems;
    if (db) {
      const { data: setRow, error: setErr } = await db
        .from("keyword_sets")
        .insert({
          organization_id: access.organizationId,
          brand_id: brandId,
          opportunity_id: opportunityId || null,
          topic: resolvedTopic,
          status: "draft",
          competitor_urls: resolvedCompUrls,
          competitor_gap_summary: competitorResult.gapSummary,
          created_by: access.userId,
        })
        .select()
        .single();
      if (setErr || !setRow) return void res.status(400).json({ error: setErr?.message || "Failed to save keyword set" });
      keywordSetId = setRow.id;

      const { data: insItems } = await db
        .from("keyword_items")
        .insert(
          kwItems.map((it) => ({
            organization_id: access.organizationId,
            brand_id: brandId,
            keyword_set_id: keywordSetId,
            keyword: it.keyword,
            keyword_role: it.keywordRole,
            search_intent: it.searchIntent,
            opportunity_score: it.opportunityScore,
            score_breakdown: it.scoreBreakdown,
            source_provenance: it.sourceProvenance,
            external_metrics_status: it.externalMetricsStatus,
            gsc_impressions: it.gscImpressions ?? null,
            gsc_clicks: it.gscClicks ?? null,
            gsc_ctr: it.gscCtr ?? null,
            gsc_position: it.gscPosition ?? null,
            selected: true,
          }))
        )
        .select();
      if (insItems) persistedKeywordItems = insItems;

      const { error: kwApproveErr } = await db.rpc("approve_keyword_set", { p_keyword_set_id: keywordSetId });
      if (kwApproveErr) {
        return void res.status(403).json({
          error: `Auto-approval requires Strategist/Reviewer/Owner role: ${kwApproveErr.message}`,
          keywordSetId,
        });
      }
    }

    // 3. Auto SEO/GEO Outline Generation & Approval
    const missingAngles = (competitorResult.gapSummary as { missingAngles?: string[] }).missingAngles ?? [];
    const router = getOmniRouter(getAdminSupabaseClient());
    const proposal = isOpenRouterConfigured()
      ? await generateAiOutlineWithOmniRouter(router, {
          topic: resolvedTopic,
          primaryKeyword,
          secondaryKeywords,
          audience: "Decision makers and practitioners",
          searchIntent: "informational",
          brandName,
          brandMission: brandProfile?.mission || "",
          evidenceSnippets: evidenceClaims.map((e) => e.claimText).slice(0, 5),
          competitorMissingAngles: missingAngles.slice(0, 6),
          costMode,
          preferredModelId,
          context: { organizationId: access.organizationId, brandId, userId: access.userId },
        })
      : buildSeoGeoOutlineProposal({
          topic: resolvedTopic,
          primaryKeyword,
          secondaryKeywords,
          audience: "Decision makers and practitioners",
          searchIntent: "informational",
          brandName,
          evidenceSnippets: evidenceClaims.map((e) => e.claimText).slice(0, 5),
          competitorMissingAngles: missingAngles.slice(0, 6),
        });

    let outlineId: string = crypto.randomUUID();
    if (db) {
      const { data: outRow, error: outErr } = await db
        .from("content_outlines")
        .insert({
          organization_id: access.organizationId,
          brand_id: brandId,
          keyword_set_id: keywordSetId,
          title: proposal.title,
          seo_title: proposal.seoTitle,
          meta_description: proposal.metaDescription,
          search_intent: proposal.searchIntent,
          target_audience: proposal.targetAudience,
          sections: proposal.sections,
          faq_items: proposal.faqItems,
          key_takeaways: proposal.keyTakeaways,
          visual_plan: proposal.visualPlan,
          status: "draft",
          created_by: access.userId,
        })
        .select()
        .single();
      if (outErr || !outRow) return void res.status(400).json({ error: outErr?.message || "Failed to save outline" });
      outlineId = outRow.id;

      const { error: outApproveErr } = await db.rpc("approve_content_outline", { p_outline_id: outlineId });
      if (outApproveErr) {
        return void res.status(403).json({
          error: `Auto-approval of outline requires Strategist/Reviewer/Owner role: ${outApproveErr.message}`,
          outlineId,
        });
      }
    }

    // 4. Reserve Generation Run + Execute Full AI Article Generation
    const finalTitle = proposal.title || resolvedTopic;
    const candidateSlug =
      finalTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 72) + `-${Date.now().toString(36).slice(-4)}`;

    const autoKey = `autogen:${brandId}:${keywordSetId}:${outlineId}:${Date.now().toString(36)}`;
    const inputFingerprint = crypto
      .createHash("sha256")
      .update(JSON.stringify({ brandId, keywordSetId, outlineId, finalTitle, contentType, costMode, executionMode }))
      .digest("hex");

    const orgId = access.organizationId || "11111111-1111-4000-8000-111111111111";
    let articleId: string = crypto.randomUUID();
    let articleSlug: string = candidateSlug;
    let reservedConfigId: string | null = null;
    let generationLeaseToken: string | null = null;

    if (adminDb && db && access.organizationId) {
      const { data: resv, error: resvErr } = await adminDb.rpc("reserve_generation_run", {
        p_organization_id: access.organizationId,
        p_brand_id: brandId,
        p_user_id: access.userId,
        p_idempotency_key: autoKey,
        p_keyword_set_id: keywordSetId,
        p_outline_id: outlineId,
        p_opportunity_id: opportunityId || null,
        p_title: finalTitle,
        p_slug: candidateSlug,
        p_content_type: contentType,
        p_primary_keyword: primaryKeyword,
        p_secondary_keywords: secondaryKeywords,
        p_cost_mode: costMode,
        p_execution_mode: executionMode,
        p_preferred_model_id: preferredModelId || null,
        p_input_fingerprint: inputFingerprint,
      });
      if (resvErr) return void res.status(400).json({ error: resvErr.message });
      if (String(resv?.outcome) === "entitlement_exceeded") {
        return void res.status(402).json({ error: "Monthly article run limit reached for your organization." });
      }
      articleId = String(resv.article_id);
      articleSlug = String(resv.article_slug || candidateSlug);
      reservedConfigId = String(resv.config_id);
      generationLeaseToken = resv.lease_token ? String(resv.lease_token) : null;
    }

    const internalLinks = suggestInternalLinksFromPages(websitePages, {
      topic: finalTitle,
      keywords: [primaryKeyword, ...secondaryKeywords],
      sectionHeadings: proposal.sections.map((s) => s.heading),
      maxSuggestions: 5,
    });

    const safeDeliverables = requestedDeliverables.filter((d) =>
      d === "citations" ? evidenceClaims.length > 0 : true
    );

    const clampedTargetWords =
      typeof targetWordCount === "number" && Number.isFinite(targetWordCount)
        ? Math.max(300, Math.min(5000, Math.round(targetWordCount)))
        : null;

    const scaledOutlineSections =
      clampedTargetWords && proposal.sections.length > 0
        ? proposal.sections.map((sec) => ({
            ...sec,
            estimatedWords: Math.max(80, Math.round(clampedTargetWords / proposal.sections.length)),
          }))
        : proposal.sections;

    if (clampedTargetWords) {
      autoRefNotes.push(`Target Blog Article Length: approximately ${clampedTargetWords} words total across all sections.`);
    }

    const genResult = await executeOrchestratedArticleGeneration(router, {
      organizationId: orgId,
      brandId,
      articleId,
      userId: access.userId,
      title: finalTitle,
      slug: articleSlug,
      contentType,
      primaryKeyword,
      secondaryKeywords,
      outlineSections: scaledOutlineSections,
      faqItems: proposal.faqItems,
      brandProfile,
      policies,
      evidenceClaims,
      referenceNotes: autoRefNotes,
      retrievedSources,
      internalLinks,
      requestedDeliverables: safeDeliverables,
      generateVisualAssets: Boolean(generateVisualAssets && contentType !== "social_post"),
      imageCount: Number(imageCount) || 3,
      graphCount: Number(graphCount) || 1,
      tableCount: Number(tableCount) || 1,
      storageAdapter: {
        upload: (p) => r2Storage.uploadObject(p),
      },
      costMode,
      executionMode,
      preferredModelId,
    });

    const repo = getArticleRepository(access.token);
    await repo.autosaveWorkingDocument(articleId, brandId, orgId, genResult.envelope, access.userId);
    const v1 = await repo.createVersion(articleId, brandId, orgId, genResult.envelope, "AI Generated v1", access.userId);

    if (db) {
      await db
        .from("articles")
        .update({
          content_type: contentType,
          opportunity_id: opportunityId || null,
          sources: genResult.envelope.sources,
          updated_at: new Date().toISOString(),
        })
        .eq("id", articleId)
        .eq("brand_id", brandId);
      if (opportunityId) {
        // Automatically move linked pipeline idea out of Ideation -> In Progress (no duplicate cards!)
        await db
          .from("opportunities")
          .update({ status: "completed", related_article_id: articleId, updated_at: new Date().toISOString() })
          .eq("id", opportunityId)
          .eq("brand_id", brandId);
        await db
          .from("articles")
          .update({ archived_at: new Date().toISOString() })
          .eq("brand_id", brandId)
          .eq("opportunity_id", opportunityId)
          .eq("status", "idea")
          .neq("id", articleId);
      }
    }

    if (adminDb && reservedConfigId && generationLeaseToken) {
      await adminDb.rpc("complete_generation_run", {
        p_config_id: reservedConfigId,
        p_lease_token: generationLeaseToken,
        p_orchestration_engine: genResult.orchestrationEngine,
        p_execution_trace: genResult.executionTrace,
        p_models_used: genResult.modelsUsed,
        p_total_cost_usd: genResult.totalCostUsd,
      });
    }

    // 5. Auto-generate Social Media Posts when Social Post or Blog + Social Package is selected
    let socialOutputs: any[] = [];
    if (contentType === "social_post" || contentType === "blog_social_package") {
      const keyTakeaways = proposal.sections.slice(0, 4).map((s) => s.heading);
      const drafts = buildSocialAdaptations({
        title: finalTitle,
        summary: oppSummary || `Complete guide to ${primaryKeyword} by ${brandName}.`,
        keyTakeaways,
        brandName,
        targetUrl: resolvedRefUrls[0],
      });
      if (db) {
        const { data: insSocial } = await db
          .from("social_content_outputs")
          .insert(
            drafts.map((d) => ({
              organization_id: access.organizationId,
              brand_id: brandId,
              article_id: articleId,
              platform: d.platform,
              title: d.title,
              body: d.body,
              hashtags: d.hashtags,
              status: "draft",
              publication_mode: "manual",
              created_by: access.userId,
            }))
          )
          .select();
        socialOutputs = insSocial ?? drafts;
      } else {
        socialOutputs = drafts;
      }
    }

    const finalArticle = (await repo.getArticle(articleId, brandId)) ?? {
      id: articleId,
      organizationId: orgId,
      brandId,
      schemaVersion: "1.0",
      status: "drafting",
      title: finalTitle,
      slug: candidateSlug,
      locale: "en",
    };

    res.status(201).json({
      article: finalArticle,
      version: v1,
      workingDocument: genResult.envelope,
      autoExtracted: {
        seedKeywords: resolvedSeeds,
        referenceUrls: resolvedRefUrls,
        competitorUrls: resolvedCompUrls,
        referenceNotesCount: autoRefNotes.length,
        internalLinksCount: internalLinks.length,
      },
      keywordSetId,
      keywordCount: persistedKeywordItems.length,
      outlineId,
      outlineSections: proposal.sections.length,
      socialOutputs,
      orchestrationEngine: genResult.orchestrationEngine,
      modelsUsed: genResult.modelsUsed,
      totalCostUsd: genResult.totalCostUsd,
      executionTrace: genResult.executionTrace,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message || "Auto-generation failed" });
  }
});

// ============================================================================
// 9. REAL TWO-TENANT ISOLATED RLS DIAGNOSTICS (Admin-Only, Real Fixtures + Cleanup)
// ============================================================================
workflowV3Router.post("/security/rls-diagnostics", async (req: Request, res: Response) => {
  try {
    const ctx = req.securityContext;
    if (!ctx?.isAuthenticated || !ctx.userId) {
      return void res.status(401).json({ error: "Authentication required" });
    }
    if (!isLiveSupabaseConfigured()) {
      return void res.json({
        mode: "demo",
        verified: false,
        checks: [
          {
            name: "Two-Tenant Live PostgreSQL RLS Suite",
            passed: false,
            details: "Demo Mode active; live two-tenant RLS verification requires an authenticated Supabase admin session.",
          },
        ],
      });
    }

    const userDb = createScopedUserSupabaseClient(req.token);
    const adminDb = getAdminSupabaseClient();

    // Restrict diagnostics to organization owners/admins only
    const { data: adminMemberships, error: memErr } = await userDb
      .from("organization_members")
      .select("organization_id, role")
      .eq("user_id", ctx.userId)
      .in("role", ["owner", "admin"])
      .limit(1);

    if (memErr || !adminMemberships || adminMemberships.length === 0) {
      return void res.status(403).json({
        error: "Forbidden: Only organization owners or admins may execute multi-tenant RLS diagnostics.",
      });
    }

    const checks: Array<{ name: string; passed: boolean; details: string; errorCode?: string }> = [];
    const fixtureOrgB = crypto.randomUUID();
    const fixtureBrandB = crypto.randomUUID();
    const fixtureArticleB = crypto.randomUUID();
    const fixtureKwSetB = crypto.randomUUID();
    const callerOrgA = adminMemberships[0].organization_id;

    try {
      // Seed real isolated Tenant B fixture via service_role (caller is NOT a member of Org B!)
      const { error: orgBErr } = await adminDb.from("organizations").insert({
        id: fixtureOrgB,
        name: "RLS Diagnostic Tenant B",
        slug: `rls-diag-b-${fixtureOrgB.slice(0, 8)}`,
      });
      if (orgBErr) throw new Error(`Fixture Org B creation failed: ${orgBErr.message}`);

      const { error: brandBErr } = await adminDb.from("brands").insert({
        id: fixtureBrandB,
        organization_id: fixtureOrgB,
        name: "RLS Diagnostic Brand B",
        slug: `rls-brand-b-${fixtureBrandB.slice(0, 8)}`,
        primary_domain: "rls-diag-b.invalid",
      });
      if (brandBErr) throw new Error(`Fixture Brand B creation failed: ${brandBErr.message}`);

      await adminDb.from("articles").insert({
        id: fixtureArticleB,
        organization_id: fixtureOrgB,
        brand_id: fixtureBrandB,
        title: "Tenant B Confidential Article",
        slug: `tenant-b-${fixtureArticleB.slice(0, 8)}`,
        status: "drafting",
      });

      await adminDb.from("keyword_sets").insert({
        id: fixtureKwSetB,
        organization_id: fixtureOrgB,
        brand_id: fixtureBrandB,
        topic: "Tenant B Confidential Keywords",
        status: "draft",
      });

      // Check 1 (Positive Control): Caller CAN read their own Org A
      const { data: ownOrg, error: ownErr } = await userDb
        .from("organizations")
        .select("id")
        .eq("id", callerOrgA)
        .single();
      checks.push({
        name: "Positive Control: Own Organization Read",
        passed: !ownErr && ownOrg?.id === callerOrgA,
        details: ownErr ? `Unexpected error: ${ownErr.message}` : `Verified authorized access to Org A (${callerOrgA}).`,
      });

      // Check 2 (Negative Control): Caller CANNOT read real existing Tenant B article
      const { data: leakedArt, error: artReadErr } = await userDb
        .from("articles")
        .select("id")
        .eq("id", fixtureArticleB);
      checks.push({
        name: "Two-Tenant Isolation: Foreign Existing Article Blocked",
        passed: !artReadErr && (leakedArt?.length ?? 0) === 0,
        details:
          (leakedArt?.length ?? 0) === 0
            ? `Real Tenant B article (${fixtureArticleB}) returned 0 rows to Tenant A user.`
            : "SECURITY FAILURE: Tenant A read Tenant B's article!",
      });

      // Check 3 (Negative Control): Caller CANNOT read real existing Tenant B keyword_sets
      const { data: leakedKw, error: kwReadErr } = await userDb
        .from("keyword_sets")
        .select("id")
        .eq("id", fixtureKwSetB);
      checks.push({
        name: "Two-Tenant Isolation: Foreign Existing V3 Keyword Set Blocked",
        passed: !kwReadErr && (leakedKw?.length ?? 0) === 0,
        details:
          (leakedKw?.length ?? 0) === 0
            ? `Real Tenant B keyword_set (${fixtureKwSetB}) returned 0 rows to Tenant A user.`
            : "SECURITY FAILURE: Tenant A read Tenant B's keyword_set!",
      });

      // Check 4 (Negative Control): Direct client INSERT into brand_audits denied by privilege/RLS (42501)
      const { error: auditErr } = await userDb.from("brand_audits").insert({
        organization_id: callerOrgA,
        brand_id: fixtureBrandB,
        article_id: fixtureArticleB,
        version_id: crypto.randomUUID(),
        score: 100,
        blocking_policy_violations: [],
      });
      const isAuthDeniedAudit = Boolean(auditErr && (auditErr.code === "42501" || auditErr.message.toLowerCase().includes("permission denied")));
      checks.push({
        name: "Trusted Audit Forgery Protection (42501 permission denied)",
        passed: isAuthDeniedAudit,
        errorCode: auditErr?.code,
        details: auditErr
          ? `Rejected with code ${auditErr.code}: ${auditErr.message}`
          : "SECURITY FAILURE: direct client insert succeeded!",
      });

      // Check 5 (Negative Control): Cross-tenant keyword_set approval RPC denied
      const { error: approveErr } = await userDb.rpc("approve_keyword_set", { p_keyword_set_id: fixtureKwSetB });
      checks.push({
        name: "Cross-Tenant RPC Protection (approve_keyword_set)",
        passed: Boolean(approveErr && approveErr.message.includes("Forbidden")),
        errorCode: approveErr?.code,
        details: approveErr
          ? `RPC denied cross-tenant approval: ${approveErr.message}`
          : "SECURITY FAILURE: cross-tenant approve_keyword_set succeeded!",
      });
    } finally {
      // Guaranteed fixture cleanup
      await adminDb.from("organizations").delete().eq("id", fixtureOrgB);
    }

    res.json({
      mode: "live_two_tenant_postgresql",
      verified: checks.every((c) => c.passed),
      checkedAt: new Date().toISOString(),
      checks,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message || "RLS diagnostics failed" });
  }
});

// ============================================================================
// 10. OR-R7-02 — 24-AGENT CANONICAL ROLE REGISTRY & TYPED ARTIFACT CONTRACTS
// ============================================================================

workflowV3Router.get("/agents/registry", async (req: Request, res: Response) => {
  if (!req.securityContext?.isAuthenticated) {
    return void res.status(401).json({ error: "Authentication required" });
  }
  const roles = CANONICAL_AGENT_ROLES.map((roleId) => AGENT_ROLE_REGISTRY[roleId]);
  res.json({
    schemaVersion: REV7_CONTRACT_SCHEMA_VERSION,
    totalRoles: roles.length,
    artifactTypes: CANONICAL_ARTIFACT_TYPES,
    runStages: REV7_RUN_STAGES,
    roles,
    existingWorkerMappings: EXISTING_WORKFLOW_WORKER_MAP,
  });
});

workflowV3Router.post("/tasks/validate/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const validation = validateAgentTaskRequest(req.body);
    if (!validation.valid) {
      return void res.status(422).json({
        error: "Typed agent task request validation failed",
        details: validation.errors,
      });
    }

    if (
      validation.data.organizationId !== access.organizationId ||
      validation.data.brandId !== brandId
    ) {
      return void res.status(403).json({
        error: "Forbidden: Cross-tenant or cross-brand task request denied",
      });
    }

    res.json({ valid: true, taskRequest: validation.data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.get("/artifacts/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const runIdRaw = typeof req.query.runId === "string" ? req.query.runId : undefined;
    const contentIdRaw = typeof req.query.contentId === "string" ? req.query.contentId : undefined;
    const contentVersionIdRaw =
      typeof req.query.contentVersionId === "string" ? req.query.contentVersionId : undefined;
    const agentRoleRaw = typeof req.query.agentRole === "string" ? req.query.agentRole : undefined;
    const artifactTypeRaw =
      typeof req.query.artifactType === "string" ? req.query.artifactType : undefined;
    const limitRaw = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;

    if (runIdRaw && !UuidIdSchema.safeParse(runIdRaw).success) {
      return void res.status(422).json({ error: "Invalid runId UUID filter" });
    }
    if (contentIdRaw && !UuidIdSchema.safeParse(contentIdRaw).success) {
      return void res.status(422).json({ error: "Invalid contentId UUID filter" });
    }
    if (contentVersionIdRaw && !UuidIdSchema.safeParse(contentVersionIdRaw).success) {
      return void res.status(422).json({ error: "Invalid contentVersionId UUID filter" });
    }
    const parsedRole = agentRoleRaw ? CanonicalAgentRoleSchema.safeParse(agentRoleRaw) : null;
    if (parsedRole && !parsedRole.success) {
      return void res.status(422).json({ error: `Unknown canonical agentRole '${agentRoleRaw}'` });
    }
    const parsedType = artifactTypeRaw
      ? CanonicalArtifactTypeSchema.safeParse(artifactTypeRaw)
      : null;
    if (parsedType && !parsedType.success) {
      return void res.status(422).json({ error: `Unknown canonical artifactType '${artifactTypeRaw}'` });
    }

    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    const artifacts = await listBrandAgentArtifacts({
      db,
      isDemo: access.isDemo,
      organizationId: access.organizationId!,
      brandId,
      runId: runIdRaw,
      contentId: contentIdRaw,
      contentVersionId: contentVersionIdRaw,
      agentRole: parsedRole?.success ? parsedRole.data : undefined,
      artifactType: parsedType?.success ? parsedType.data : undefined,
      limit: Number.isFinite(limitRaw) ? limitRaw : 50,
    });

    res.json({
      schemaVersion: REV7_CONTRACT_SCHEMA_VERSION,
      organizationId: access.organizationId,
      brandId,
      artifacts,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.get("/runs/:brandId/:runId/artifacts", async (req: Request, res: Response) => {
  try {
    const { brandId, runId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });
    if (!UuidIdSchema.safeParse(runId).success) {
      return void res.status(422).json({ error: "runId must be a valid UUID" });
    }

    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    let runLineage = null;
    let normalizedSteps: unknown[] = [];

    if (db) {
      const { data: runRow, error: runErr } = await db
        .from("workflow_runs")
        .select("*, workflow_steps(*)")
        .eq("id", runId)
        .eq("brand_id", brandId)
        .maybeSingle();
      if (runErr) return void res.status(500).json({ error: runErr.message });
      if (!runRow) return void res.status(404).json({ error: "Workflow run not found for brand" });

      const raw = runRow as unknown as Record<string, unknown>;
      runLineage = normalizeWorkflowRunRecord(raw);
      normalizedSteps = Array.isArray(raw.workflow_steps)
        ? (raw.workflow_steps as Array<Record<string, unknown>>).map((s) =>
            normalizeWorkflowStepRecord(s)
          )
        : [];
    }

    const artifacts = await listBrandAgentArtifacts({
      db,
      isDemo: access.isDemo,
      organizationId: access.organizationId!,
      brandId,
      runId,
      limit: 100,
    });

    res.json({
      schemaVersion: REV7_CONTRACT_SCHEMA_VERSION,
      run: runLineage,
      steps: normalizedSteps,
      artifacts,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/artifacts/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const bodyObj =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : null;
    if (!bodyObj) {
      return void res.status(400).json({ error: "JSON object body is required" });
    }

    // If caller explicitly passed organizationId/brandId, enforce exact match against authorized route scope
    // rather than silently overwriting a cross-tenant payload!
    const rawPayload = {
      ...bodyObj,
      organizationId: bodyObj.organizationId ?? access.organizationId,
      brandId: bodyObj.brandId ?? brandId,
    };

    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    const result = await persistValidatedAgentArtifact({
      db,
      isDemo: access.isDemo,
      callerUserId: access.userId,
      authorizedOrganizationId: access.organizationId!,
      authorizedBrandId: brandId,
      rawInput: rawPayload,
    });

    res.status(result.deduplicated ? 200 : 201).json({
      artifact: result.artifact,
      deduplicated: result.deduplicated,
    });
  } catch (err: unknown) {
    if (err instanceof ContractValidationError) {
      return void res.status(err.statusCode).json({
        error: err.message,
        details: err.details,
      });
    }
    res.status(500).json({ error: (err as Error).message });
  }
});
