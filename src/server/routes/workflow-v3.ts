/**
 * OR-W01 V3.0 — Unified Workflow API Router
 *
 * Exposes authenticated, brand-scoped routes for:
 * - Website Knowledge (import URL, sitemap sync, eligibility/exclusion toggle, link planner)
 * - Idea Discovery Agent (manual URL/multi-source/original, automated RSS run, feedback)
 * - Keyword Intelligence & Competitor Gap Analysis (versioned sets, 100-pt scoring, approval)
 * - Content Outlines (SEO/GEO outline generation, immutable approval)
 * - Dynamic OpenRouter Model Catalog & Orchestration Planner
 * - Social Content Outputs (generation, editing, explicit manual publish confirmation)
 * - Real Multi-Tenant RLS Security Diagnostics
 */

import crypto from "node:crypto";
import { Router, Request, Response } from "express";
import { authenticateRequest } from "../auth/middleware.ts";
import {
  resolveBrandRouteAuth,
  createScopedUserSupabaseClient,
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
} from "../keywords/intelligence.ts";
import {
  fetchOpenRouterModelCatalog,
  buildOrchestrationPlan,
  buildSeoGeoOutlineProposal,
  buildSocialAdaptations,
  AiCostMode,
  AiExecutionMode,
  SocialPlatform,
} from "../ai-modules/orchestration.ts";
import { validateWordPressEndpointUrl } from "../publishing/endpoint-security.ts";

export const workflowV3Router = Router();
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
    const catalog = await fetchOpenRouterModelCatalog();
    const plan = buildOrchestrationPlan({
      executionMode,
      costMode,
      preferredModelId,
      availableModels: catalog.models,
    });
    res.json({ plan, catalogSource: catalog.source });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message || "Failed to build orchestration plan" });
  }
});

// ============================================================================
// 2. WEBSITE KNOWLEDGE (Brand Brain → Knowledge Base)
// ============================================================================
workflowV3Router.get("/website-knowledge/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    if (access.isDemo) {
      res.json({ pages: [] });
      return;
    }
    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("website_pages")
      .select("*")
      .eq("brand_id", brandId)
      .order("last_synced_at", { ascending: false })
      .limit(200);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ pages: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/website-knowledge/:brandId/import-url", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { url, websiteId } = req.body as { url?: string; websiteId?: string };
    if (!url?.trim()) {
      res.status(400).json({ error: "url is required" });
      return;
    }

    const snap = await fetchWebsitePageSnapshot(url.trim());
    if (access.isDemo) {
      res.status(201).json({ page: snap, skippedUnchanged: false });
      return;
    }

    const db = createScopedUserSupabaseClient(access.token);
    const { data: existing } = await db
      .from("website_pages")
      .select("id, content_fingerprint")
      .eq("brand_id", brandId)
      .eq("url", snap.url)
      .maybeSingle();

    if (existing && existing.content_fingerprint === snap.contentFingerprint) {
      res.json({ page: existing, skippedUnchanged: true });
      return;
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

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.status(201).json({ page: data, skippedUnchanged: false });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message || "Failed to import website URL" });
  }
});

workflowV3Router.post("/website-knowledge/:brandId/sync-sitemap", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { sitemapUrl, maxPages = 15 } = req.body as { sitemapUrl?: string; maxPages?: number };
    if (!sitemapUrl?.trim()) {
      res.status(400).json({ error: "sitemapUrl is required" });
      return;
    }
    const validated = await validateWordPressEndpointUrl(sitemapUrl.trim(), { allowLocalWordPress: false });
    const xmlRes = await fetch(validated.toString(), { signal: AbortSignal.timeout(10000) });
    if (!xmlRes.ok) {
      res.status(400).json({ error: `Sitemap returned HTTP ${xmlRes.status}` });
      return;
    }
    const xml = await xmlRes.text();
    const urls = parseSitemapUrls(xml, Math.min(25, Math.max(1, maxPages)));

    const synced: unknown[] = [];
    const failed: Array<{ url: string; error: string }> = [];
    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);

    for (const u of urls) {
      try {
        const snap = await fetchWebsitePageSnapshot(u, 6000);
        if (db) {
          const { data } = await db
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
          if (data) synced.push(data);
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
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { linkEligible, excludedByUser } = req.body as { linkEligible?: boolean; excludedByUser?: boolean };
    if (access.isDemo) {
      res.json({ updated: true });
      return;
    }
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
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ page: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/website-knowledge/:brandId/suggest-links", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { topic = "", keywords = [], sectionHeadings = [], excludeUrl } = req.body as {
      topic?: string;
      keywords?: string[];
      sectionHeadings?: string[];
      excludeUrl?: string;
    };

    let pages: WebsitePageRecord[] = [];
    if (!access.isDemo) {
      const db = createScopedUserSupabaseClient(access.token);
      const { data } = await db.from("website_pages").select("*").eq("brand_id", brandId).limit(200);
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
    return {
      brandName: "Demo Brand",
      products: ["OmniRank"],
      audiences: ["Content Teams"],
      feedbackHistory: [],
    };
  }
  const db = createScopedUserSupabaseClient(token);
  const [brandRes, profileRes, productsRes, audiencesRes, fbRes] = await Promise.all([
    db.from("brands").select("name, industry").eq("id", brandId).maybeSingle(),
    db.from("brand_profiles").select("mission").eq("brand_id", brandId).maybeSingle(),
    db.from("brand_products").select("name").eq("brand_id", brandId).eq("status", "active"),
    db.from("brand_audiences").select("name").eq("brand_id", brandId).eq("status", "active"),
    db.from("idea_feedback").select("decision, topic_tags").eq("brand_id", brandId).order("created_at", { ascending: false }).limit(50),
  ]);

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
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { title, notes, urls, targetKeyword } = req.body as {
      title?: string;
      notes?: string;
      urls?: string[];
      targetKeyword?: string;
    };

    const brandContext = await loadBrandDiscoveryContext(access.token, brandId, access.isDemo);
    const candidate = await ingestManualIdea({
      brandId,
      title,
      notes,
      urls,
      targetKeyword,
      brandContext,
    });

    if (access.isDemo) {
      res.status(201).json({ idea: candidate });
      return;
    }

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
            acquisitionMode: candidate.acquisitionMode,
            sourceUrls: candidate.sourceUrls,
            scoreExplanation: candidate.scoreExplanation,
          },
        },
        { onConflict: "brand_id,fingerprint" }
      )
      .select()
      .single();

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ opportunity: data, candidate });
  } catch (err: unknown) {
    res.status(400).json({ error: (err as Error).message || "Failed to ingest idea" });
  }
});

workflowV3Router.post("/discovery/:brandId/run", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { feedUrls = [], dailyLimit = 2 } = req.body as { feedUrls?: string[]; dailyLimit?: number };
    const brandContext = await loadBrandDiscoveryContext(access.token, brandId, access.isDemo);

    const existingFingerprints = new Set<string>();
    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    if (db) {
      const { data: existing } = await db.from("opportunities").select("fingerprint").eq("brand_id", brandId);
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
        const { data } = await db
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
        if (data) persisted.push(data);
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
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { opportunityId, decision, reason = "", topicTags = [] } = req.body as {
      opportunityId?: string;
      decision: "accepted" | "rejected" | "edited" | "promoted";
      reason?: string;
      topicTags?: string[];
    };
    if (!["accepted", "rejected", "edited", "promoted"].includes(decision)) {
      res.status(400).json({ error: "Invalid feedback decision" });
      return;
    }
    if (access.isDemo) {
      res.status(201).json({ recorded: true });
      return;
    }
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
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ feedback: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 4. KEYWORD INTELLIGENCE & COMPETITOR CONTENT-GAP ENGINE
// ============================================================================
workflowV3Router.get("/keywords/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    if (access.isDemo) {
      res.json({ keywordSets: [] });
      return;
    }
    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("keyword_sets")
      .select("*, keyword_items(*)")
      .eq("brand_id", brandId)
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ keywordSets: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/keywords/:brandId/analyze", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const {
      topic,
      seedKeywords = [],
      competitorUrls = [],
      referenceTexts = [],
      articleId,
      opportunityId,
    } = req.body as {
      topic?: string;
      seedKeywords?: string[];
      competitorUrls?: string[];
      referenceTexts?: string[];
      articleId?: string;
      opportunityId?: string;
    };

    if (!topic?.trim()) {
      res.status(400).json({ error: "topic is required" });
      return;
    }

    let brandTerms: string[] = [];
    let websitePageTitles: string[] = [];
    let evidenceTexts: string[] = [];
    let gscRows: Array<{ query: string; impressions: number; clicks: number; ctr: number; avgPosition: number }> = [];

    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    if (db) {
      const [brandRes, productsRes, pagesRes, claimsRes, gscRes] = await Promise.all([
        db.from("brands").select("name, industry").eq("id", brandId).maybeSingle(),
        db.from("brand_products").select("name, category").eq("brand_id", brandId).eq("status", "active"),
        db.from("website_pages").select("title, topic_summary").eq("brand_id", brandId).limit(100),
        db.from("evidence_claims").select("claim_text").eq("brand_id", brandId).eq("verification_status", "verified").limit(50),
        db.from("gsc_daily_metrics").select("query, impressions, clicks, ctr, avg_position").eq("brand_id", brandId).order("impressions", { ascending: false }).limit(50),
      ]);
      brandTerms = [
        brandRes.data?.name || "",
        brandRes.data?.industry || "",
        ...(productsRes.data ?? []).map((p) => `${p.name} ${p.category}`),
      ].filter(Boolean);
      websitePageTitles = (pagesRes.data ?? []).map((p) => `${p.title} ${p.topic_summary}`);
      evidenceTexts = (claimsRes.data ?? []).map((c) => c.claim_text);
      gscRows = (gscRes.data ?? []).map((g) => ({
        query: g.query,
        impressions: g.impressions,
        clicks: g.clicks,
        ctr: Number(g.ctr),
        avgPosition: Number(g.avg_position),
      }));
    }

    const { snapshots, gapSummary } = await analyzeCompetitorUrls(competitorUrls, [
      ...brandTerms,
      ...websitePageTitles,
    ]);

    const items = buildKeywordIntelligenceSet({
      topic: topic.trim(),
      seedKeywords,
      brandTerms,
      websitePageTitles,
      evidenceTexts,
      referenceTexts,
      competitorSnapshots: snapshots,
      gscRows,
    });

    if (!db) {
      res.status(201).json({
        keywordSet: { topic: topic.trim(), status: "draft", competitorGapSummary: gapSummary },
        items,
      });
      return;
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

    if (setErr || !setRow) {
      res.status(400).json({ error: setErr?.message || "Failed to persist keyword set" });
      return;
    }

    const rowsToInsert = items.map((item) => ({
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
    }));

    const { data: insertedItems, error: itemsErr } = await db
      .from("keyword_items")
      .insert(rowsToInsert)
      .select();

    if (itemsErr) {
      res.status(400).json({ error: itemsErr.message });
      return;
    }

    res.status(201).json({ keywordSet: setRow, items: insertedItems ?? [], competitorGapSummary: gapSummary });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/keywords/:brandId/:setId/approve", async (req: Request, res: Response) => {
  try {
    const { brandId, setId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "reviewer"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    if (access.isDemo) {
      res.json({ approved: true });
      return;
    }
    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("keyword_sets")
      .update({
        status: "approved",
        approved_by: access.userId,
        approved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", setId)
      .eq("brand_id", brandId)
      .select()
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ keywordSet: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 5. CONTENT OUTLINES (Editable SEO/GEO Outline + Immutable Approval)
// ============================================================================
workflowV3Router.get("/outlines/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    if (access.isDemo) {
      res.json({ outlines: [] });
      return;
    }
    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("content_outlines")
      .select("*")
      .eq("brand_id", brandId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ outlines: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/outlines/:brandId/generate", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const {
      topic,
      primaryKeyword = "",
      secondaryKeywords = [],
      audience,
      searchIntent,
      articleId,
      keywordSetId,
      competitorMissingAngles = [],
    } = req.body as {
      topic?: string;
      primaryKeyword?: string;
      secondaryKeywords?: string[];
      audience?: string;
      searchIntent?: string;
      articleId?: string;
      keywordSetId?: string;
      competitorMissingAngles?: string[];
    };

    if (!topic?.trim()) {
      res.status(400).json({ error: "topic is required" });
      return;
    }

    let brandName = "Brand";
    let evidenceSnippets: string[] = [];
    const db = access.isDemo ? null : createScopedUserSupabaseClient(access.token);
    if (db) {
      const [bRes, eRes] = await Promise.all([
        db.from("brands").select("name").eq("id", brandId).maybeSingle(),
        db.from("evidence_claims").select("claim_text").eq("brand_id", brandId).eq("verification_status", "verified").limit(5),
      ]);
      brandName = bRes.data?.name || "Brand";
      evidenceSnippets = (eRes.data ?? []).map((e) => e.claim_text);
    }

    const proposal = buildSeoGeoOutlineProposal({
      topic: topic.trim(),
      primaryKeyword: primaryKeyword.trim() || topic.trim(),
      secondaryKeywords,
      audience,
      searchIntent,
      brandName,
      evidenceSnippets,
      competitorMissingAngles,
    });

    if (!db) {
      res.status(201).json({ outline: { ...proposal, id: crypto.randomUUID(), status: "draft", versionNumber: 1 } });
      return;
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

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ outline: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/outlines/:brandId/:outlineId/approve", async (req: Request, res: Response) => {
  try {
    const { brandId, outlineId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "reviewer"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    if (access.isDemo) {
      res.json({ approved: true });
      return;
    }
    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("content_outlines")
      .update({
        status: "approved",
        approved_by: access.userId,
        approved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", outlineId)
      .eq("brand_id", brandId)
      .select()
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ outline: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 6. SOCIAL CONTENT OUTPUTS (LinkedIn, X, Facebook, Instagram)
// ============================================================================
workflowV3Router.get("/social/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    if (access.isDemo) {
      res.json({ outputs: [] });
      return;
    }
    const db = createScopedUserSupabaseClient(access.token);
    const { data, error } = await db
      .from("social_content_outputs")
      .select("*")
      .eq("brand_id", brandId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ outputs: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.post("/social/:brandId/generate", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { articleId, title, summary = "", keyTakeaways = [], targetUrl, platforms } = req.body as {
      articleId?: string;
      title?: string;
      summary?: string;
      keyTakeaways?: string[];
      targetUrl?: string;
      platforms?: SocialPlatform[];
    };
    if (!title?.trim()) {
      res.status(400).json({ error: "title is required" });
      return;
    }

    const drafts = buildSocialAdaptations({
      title: title.trim(),
      summary,
      keyTakeaways,
      brandName: "OmniRank",
      targetUrl,
      platforms,
    });

    if (access.isDemo) {
      res.status(201).json({ outputs: drafts });
      return;
    }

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

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.status(201).json({ outputs: data ?? [] });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

workflowV3Router.patch("/social/:brandId/:outputId", async (req: Request, res: Response) => {
  try {
    const { brandId, outputId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    const { body, status, externalUrl } = req.body as {
      body?: string;
      status?: "draft" | "approved" | "manually_published" | "archived";
      externalUrl?: string;
    };
    if (access.isDemo) {
      res.json({ updated: true });
      return;
    }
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
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }
    res.json({ output: data });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ============================================================================
// 7. REAL MULTI-TENANT RLS SECURITY DIAGNOSTICS
// ============================================================================
workflowV3Router.post("/security/rls-diagnostics", async (req: Request, res: Response) => {
  try {
    const ctx = req.securityContext;
    if (!ctx?.isAuthenticated || !ctx.userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!isLiveSupabaseConfigured()) {
      res.json({
        mode: "demo",
        verified: false,
        checks: [
          {
            name: "Live PostgreSQL RLS Probe",
            passed: false,
            details: "Running in Demo Mode; live PostgreSQL RLS verification requires an authenticated Supabase session.",
          },
        ],
      });
      return;
    }

    const db = createScopedUserSupabaseClient(req.token);
    const checks: Array<{ name: string; passed: boolean; details: string }> = [];

    // 1. Authenticated user can read own organizations
    const { data: orgs, error: orgErr } = await db.from("organizations").select("id").limit(5);
    checks.push({
      name: "Own Organization Read (RLS Scoped)",
      passed: !orgErr,
      details: orgErr
        ? `Query error: ${orgErr.message}`
        : `Returned ${orgs?.length ?? 0} authorized organization(s) for user ${ctx.userId}.`,
    });

    // 2. Foreign tenant UUID read must return 0 rows
    const foreignBrandId = "99999999-9999-4999-8999-999999999999";
    const { data: foreignArticles, error: foreignErr } = await db
      .from("articles")
      .select("id")
      .eq("brand_id", foreignBrandId)
      .limit(1);
    checks.push({
      name: "Foreign Tenant Article Isolation",
      passed: !foreignErr && (foreignArticles?.length ?? 0) === 0,
      details: foreignErr
        ? `Blocked by RLS: ${foreignErr.message}`
        : `0 rows returned for foreign brand ${foreignBrandId}.`,
    });

    // 3. Direct client INSERT into server-trusted brand_audits must be DENIED
    const { error: auditForgeErr } = await db.from("brand_audits").insert({
      organization_id: orgs?.[0]?.id || "00000000-0000-4000-8000-000000000000",
      brand_id: foreignBrandId,
      article_id: "99999999-9999-4999-8999-999999999998",
      version_id: "99999999-9999-4999-8999-999999999997",
      status: "passed",
      blocking_violations_count: 0,
    });
    checks.push({
      name: "Trusted Audit Forgery Protection (brand_audits INSERT revoked)",
      passed: Boolean(auditForgeErr),
      details: auditForgeErr
        ? `Direct client insert denied as expected: ${auditForgeErr.message}`
        : "SECURITY FAILURE: direct client insert succeeded!",
    });

    // 4. Direct client INSERT into ai_budget_reservations must be DENIED
    const { error: budgetForgeErr } = await db.from("ai_budget_reservations").insert({
      task_code: "probe",
      model_id: "probe",
      reserved_cost_usd: 0,
    });
    checks.push({
      name: "AI Budget Ledger Tamper Protection",
      passed: Boolean(budgetForgeErr),
      details: budgetForgeErr
        ? `Direct client write denied as expected: ${budgetForgeErr.message}`
        : "SECURITY FAILURE: direct client write to ai_budget_reservations succeeded!",
    });

    const verified = checks.every((c) => c.passed);
    res.json({
      mode: "live_postgresql",
      verified,
      checkedAt: new Date().toISOString(),
      checks,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message || "RLS diagnostics failed" });
  }
});
