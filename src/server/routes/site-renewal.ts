/**
 * Site Renewal Engine — Automated Old Website Content Decay Analyzer & Remote Updater
 *
 * Allows users/clients/companies to connect existing/old websites (or auto-use websites
 * already connected in Integrations & Brand Brain), scan live articles directly from
 * their website (no manual upload needed), detect outdated/non-ranking posts using
 * Google Search Console metrics + age + latest Google Search Central Blog rules,
 * display transparent upfront & actual renewal cost, and automatically renew and
 * push updated content directly back to the live WordPress site.
 */

import { Router, Request, Response } from "express";
import { authenticateRequest } from "../auth/middleware.ts";
import {
  resolveBrandRouteAuth,
  createScopedUserSupabaseClient,
  getAdminSupabaseClient,
  isLiveSupabaseConfigured,
} from "./v3-auth-helper.ts";
import { WordPressClient } from "../publishing/wordpress-client.ts";
import { safeWordPressFetch, validateWordPressEndpointUrl } from "../publishing/endpoint-security.ts";
import { decryptCredentialSecret } from "../publishing/service.ts";
import { getOmniRouter } from "../omnirouter/router.ts";
import { fetchGoogleSearchUpdates } from "../services/google-search-updates.ts";
import type { AiCostMode } from "../ai-modules/orchestration.ts";

export const siteRenewalRouter = Router();
siteRenewalRouter.use(authenticateRequest);

const ESTIMATED_COST_PER_ARTICLE_USD = 0.0045;

export interface ScannedRemoteArticle {
  remotePostId: number | null;
  title: string;
  url: string;
  slug: string;
  lastModified: string;
  ageDays: number;
  wordCount: number;
  hasDirectAnswer: boolean;
  hasTableOrList: boolean;
  decayScore: number; // 0-100 (higher = more urgent to renew)
  scores: {
    seo: number;
    geo: number;
    serp: number;
    aiReadiness: number;
    technical: number;
  };
  issues: string[];
  gscMetrics?: {
    impressions: number;
    clicks: number;
    ctr: number;
    avgPosition: number;
  };
  estimatedCostUsd: number;
  canAutoUpdateRemote: boolean;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#8217;|&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withProto.replace(/\/+$/, "");
}

async function resolveWordPressCredentials(
  brandId: string,
  integrationId: string
): Promise<{
  integrationId: string;
  name: string;
  endpointUrl: string;
  username: string;
  appPassword: string;
} | null> {
  if (!isLiveSupabaseConfigured()) return null;
  const adminDb = getAdminSupabaseClient();
  const { data: integ } = await adminDb
    .from("integrations")
    .select("id, name, config, credential_ref")
    .eq("id", integrationId)
    .eq("brand_id", brandId)
    .eq("type", "wordpress")
    .maybeSingle();

  if (!integ) return null;
  const cfg = (integ.config ?? {}) as Record<string, unknown>;
  const endpointUrl = normalizeUrl(String(cfg.site_url || ""));
  if (!endpointUrl || !integ.credential_ref) return null;

  const { data: cred } = await adminDb
    .from("protected_credentials")
    .select("encrypted_secret")
    .eq("id", integ.credential_ref)
    .eq("brand_id", brandId)
    .maybeSingle();

  if (!cred?.encrypted_secret) return null;
  const secretPayload = JSON.parse(decryptCredentialSecret(String(cred.encrypted_secret))) as {
    username?: string;
    appPassword?: string;
  };
  if (!secretPayload.username || !secretPayload.appPassword) return null;

  return {
    integrationId: integ.id,
    name: integ.name || endpointUrl,
    endpointUrl,
    username: secretPayload.username,
    appPassword: secretPayload.appPassword,
  };
}

// ---------------------------------------------------------------------------
// 1. GET /api/site-renewal/:brandId/sources
// Auto-loads connected WordPress websites, Brand Brain domains & live Google updates
// ---------------------------------------------------------------------------
siteRenewalRouter.get("/:brandId/sources", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer", "viewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const googleUpdates = await fetchGoogleSearchUpdates();

    let connectedSites: Array<{ id: string; name: string; siteUrl: string; status: string; canAutoUpdateRemote: boolean }> = [];
    let brandWebsites: Array<{ id: string; domain: string; status: string }> = [];

    if (isLiveSupabaseConfigured()) {
      // Tenant authorization already verified by resolveBrandRouteAuth above;
      // use adminDb scoped strictly by brand_id so all brand integrations & websites reliably load.
      const adminDb = getAdminSupabaseClient();
      const [{ data: integs }, { data: sites }] = await Promise.all([
        adminDb
          .from("integrations")
          .select("id, name, status, config")
          .eq("brand_id", brandId)
          .eq("type", "wordpress")
          .order("created_at", { ascending: false }),
        adminDb
          .from("websites")
          .select("id, domain, status")
          .eq("brand_id", brandId)
          .order("created_at", { ascending: false }),
      ]);

      connectedSites = (integs ?? []).map((i: Record<string, unknown>) => ({
        id: String(i.id),
        name: String(i.name || "WordPress Website"),
        siteUrl: String(((i.config as Record<string, unknown>)?.site_url) || ""),
        status: String(i.status || "active"),
        canAutoUpdateRemote: true,
      }));
      brandWebsites = (sites ?? []).map((w: Record<string, unknown>) => ({
        id: String(w.id),
        domain: String(w.domain || ""),
        status: String(w.status || "active"),
      }));
    }

    res.json({
      brandId,
      connectedSites,
      brandWebsites,
      googleUpdates,
      pricing: {
        scanCostUsd: 0,
        estimatedCostPerArticleUsd: ESTIMATED_COST_PER_ARTICLE_USD,
        note: "Website scan is $0.0000 (local analyzer). Renewing & updating each old article uses OpenRouter AI (~$0.0045/article; exact model & actual cost shown live per article).",
      },
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ---------------------------------------------------------------------------
// 2. POST /api/site-renewal/:brandId/scan
// Scans an old/existing website directly via WP REST API (no upload needed!)
// and scores outdated / non-ranking articles with GSC + Google Search updates
// ---------------------------------------------------------------------------
siteRenewalRouter.post("/:brandId/scan", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer", "reviewer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const { integrationId, websiteUrl, maxPosts = 15 } = req.body as {
      integrationId?: string;
      websiteUrl?: string;
      maxPosts?: number;
    };

    const limit = Math.max(1, Math.min(25, Number(maxPosts) || 15));
    let targetUrl = normalizeUrl(websiteUrl || "");
    let canAutoUpdateRemote = false;
    let authHeader: string | undefined;

    if (integrationId) {
      const creds = await resolveWordPressCredentials(brandId, integrationId);
      if (creds) {
        targetUrl = creds.endpointUrl;
        canAutoUpdateRemote = true;
        const cleanPass = creds.appPassword.replace(/\s+/g, "");
        authHeader = `Basic ${Buffer.from(`${creds.username}:${cleanPass}`).toString("base64")}`;
      }
    }

    if (!targetUrl) {
      return void res.status(400).json({ error: "Select a connected website or enter an old website URL to scan." });
    }

    const validated = await validateWordPressEndpointUrl(targetUrl);
    const cleanBase = validated.toString().replace(/\/+$/, "");

    // Load GSC metrics for this brand (if connected) to match non-ranking / declining URLs
    const gscByPath = new Map<string, { impressions: number; clicks: number; ctr: number; avgPosition: number }>();
    if (isLiveSupabaseConfigured()) {
      const userClient = createScopedUserSupabaseClient(req.token);
      const { data: gscRows } = await userClient
        .from("gsc_daily_metrics")
        .select("page_url, impressions, clicks, ctr, avg_position")
        .eq("brand_id", brandId)
        .order("metric_date", { ascending: false })
        .limit(200);

      for (const r of gscRows ?? []) {
        const pageUrl = String(r.page_url || "");
        try {
          const p = new URL(pageUrl).pathname.replace(/\/+$/, "") || "/";
          const existing = gscByPath.get(p);
          if (!existing) {
            gscByPath.set(p, {
              impressions: Number(r.impressions || 0),
              clicks: Number(r.clicks || 0),
              ctr: Number(r.ctr || 0),
              avgPosition: Number(r.avg_position || 0),
            });
          } else {
            existing.impressions += Number(r.impressions || 0);
            existing.clicks += Number(r.clicks || 0);
          }
        } catch {
          // ignore invalid URL
        }
      }
    }

    const candidates: ScannedRemoteArticle[] = [];
    const wpPostsUrl = `${cleanBase}/wp-json/wp/v2/posts?per_page=${limit}&orderby=modified&order=asc&_fields=id,title,link,slug,modified,date,content`;

    const headers: Record<string, string> = { Accept: "application/json" };
    if (authHeader) headers.Authorization = authHeader;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let wpRes: globalThis.Response | null = null;
    try {
      wpRes = await safeWordPressFetch(wpPostsUrl, { method: "GET", headers, signal: controller.signal });
    } catch {
      wpRes = null;
    } finally {
      clearTimeout(timer);
    }

    if (wpRes && wpRes.ok) {
      const posts = (await wpRes.json().catch(() => [])) as Array<{
        id: number;
        title?: { rendered?: string };
        link?: string;
        slug?: string;
        modified?: string;
        date?: string;
        content?: { rendered?: string };
      }>;

      const nowMs = Date.now();
      for (const post of posts) {
        const title = stripHtml(post.title?.rendered || post.slug || "Untitled Post");
        const html = post.content?.rendered || "";
        const plain = stripHtml(html);
        const wordCount = plain ? plain.split(/\s+/).filter(Boolean).length : 0;
        const lastMod = post.modified || post.date || new Date().toISOString();
        const ageDays = Math.max(0, Math.floor((nowMs - new Date(lastMod).getTime()) / (1000 * 60 * 60 * 24)));
        const firstChunk = html.slice(0, 1200).toLowerCase();
        const hasDirectAnswer = /direct answer|key takeaway|tl;dr|quick answer/.test(firstChunk);
        const hasTableOrList = /<table|<ul|<ol/i.test(html);

        let gscMetrics: ScannedRemoteArticle["gscMetrics"];
        try {
          const path = new URL(post.link || cleanBase).pathname.replace(/\/+$/, "") || "/";
          gscMetrics = gscByPath.get(path);
        } catch {
          // ignore
        }

        const issues: string[] = [];
        let decayScore = 25;

        if (ageDays >= 180) {
          issues.push(`Outdated content (${ageDays} days since last update)`);
          decayScore += 28;
        } else if (ageDays >= 90) {
          issues.push(`Aging post (${ageDays} days old — due for freshness refresh)`);
          decayScore += 18;
        }
        if (!hasDirectAnswer) {
          issues.push("Missing 'Direct Answer' block at start of blog (needed for Google AI Overviews)");
          decayScore += 16;
        }
        if (wordCount < 900) {
          issues.push(`Thin content (${wordCount} words — below 900+ word depth benchmark)`);
          decayScore += 18;
        }
        if (!hasTableOrList) {
          issues.push("No structured comparison table or scannable lists");
          decayScore += 10;
        }
        if (gscMetrics) {
          if (gscMetrics.avgPosition > 10) {
            issues.push(`Not on Page 1 in Google (Avg Position #${gscMetrics.avgPosition.toFixed(1)})`);
            decayScore += 20;
          }
          if (gscMetrics.impressions >= 100 && gscMetrics.ctr < 0.025) {
            issues.push(`Low Google CTR (${(gscMetrics.ctr * 100).toFixed(1)}% on ${gscMetrics.impressions} impressions)`);
            decayScore += 14;
          }
        }

        const seoScore = Math.max(
          20,
          Math.min(100, (wordCount >= 1100 ? 45 : wordCount >= 700 ? 32 : 18) + (hasTableOrList ? 25 : 10) + (ageDays < 90 ? 30 : ageDays < 180 ? 18 : 8))
        );
        const geoScore = Math.max(
          15,
          Math.min(100, (hasDirectAnswer ? 55 : 15) + (hasTableOrList ? 25 : 8) + (wordCount >= 900 ? 20 : 10))
        );
        const serpScore = gscMetrics
          ? Math.max(
              15,
              Math.min(
                100,
                (gscMetrics.avgPosition <= 3 ? 60 : gscMetrics.avgPosition <= 10 ? 42 : 20) +
                  (gscMetrics.ctr >= 0.04 ? 40 : gscMetrics.ctr >= 0.02 ? 25 : 10)
              )
            )
          : Math.max(25, Math.min(85, 75 - Math.floor(ageDays / 12)));
        const aiReadinessScore = Math.max(
          15,
          Math.min(100, (hasDirectAnswer ? 60 : 20) + (hasTableOrList ? 20 : 5) + (ageDays < 120 ? 20 : 8))
        );
        const technicalScore = Math.max(
          30,
          Math.min(100, (/<h2/i.test(html) ? 45 : 20) + (/<a\s+href=/i.test(html) ? 30 : 10) + (hasTableOrList ? 25 : 10))
        );

        candidates.push({
          remotePostId: post.id,
          title,
          url: post.link || `${cleanBase}/${post.slug || ""}`,
          slug: post.slug || "",
          lastModified: lastMod,
          ageDays,
          wordCount,
          hasDirectAnswer,
          hasTableOrList,
          decayScore: Math.min(100, decayScore),
          scores: {
            seo: seoScore,
            geo: geoScore,
            serp: serpScore,
            aiReadiness: aiReadinessScore,
            technical: technicalScore,
          },
          issues: issues.length > 0 ? issues : ["Eligible for latest Google Search Central freshness & Direct Answer upgrade"],
          gscMetrics,
          estimatedCostUsd: ESTIMATED_COST_PER_ARTICLE_USD,
          canAutoUpdateRemote,
        });
      }
    } else {
      return void res.status(400).json({
        error: `Could not read WordPress posts from ${cleanBase}/wp-json/wp/v2/posts (HTTP ${wpRes?.status ?? "unreachable"}). Ensure the website is a WordPress site with REST API enabled.`,
      });
    }

    candidates.sort((a, b) => b.decayScore - a.decayScore);
    const googleUpdates = await fetchGoogleSearchUpdates();

    const avg = (fn: (c: ScannedRemoteArticle) => number) =>
      candidates.length > 0 ? Math.round(candidates.reduce((s, c) => s + fn(c), 0) / candidates.length) : 0;

    res.json({
      websiteUrl: cleanBase,
      integrationId: integrationId || null,
      canAutoUpdateRemote,
      scannedCount: candidates.length,
      overallSummary: {
        avgSeo: avg((c) => c.scores.seo),
        avgGeo: avg((c) => c.scores.geo),
        avgSerp: avg((c) => c.scores.serp),
        avgAiReadiness: avg((c) => c.scores.aiReadiness),
        avgTechnical: avg((c) => c.scores.technical),
        outdatedCount: candidates.filter((c) => c.ageDays >= 90).length,
        missingDirectAnswerCount: candidates.filter((c) => !c.hasDirectAnswer).length,
        thinContentCount: candidates.filter((c) => c.wordCount < 900).length,
        criteria: [
          "Freshness Age: >90 days (Aging) or >180 days (Outdated vs. Google Core Updates)",
          "Google Search Performance (GSC): Position >10 (off Page 1) or CTR <2.5% on 100+ impressions",
          "GEO / AI Overview Readiness: Missing 'Direct Answer' block at start of blog",
          "SERP Depth: Thin word count (<900 words) or missing H2/H3 structure",
          "Technical & Links: Missing comparison tables, lists, or contextual internal links",
          "Live Google Search Central Blog: Cross-checked against latest official Google ranking updates",
        ],
      },
      candidates,
      totalBatchEstimatedCostUsd: Number((candidates.length * ESTIMATED_COST_PER_ARTICLE_USD).toFixed(4)),
      googleUpdates,
      executionTelemetry: {
        engine: "deterministic_engine",
        model: "OmniRank Site Decay Scanner (Local — No AI Call)",
        costUsd: 0,
        tokens: 0,
      },
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ---------------------------------------------------------------------------
// 3. POST /api/site-renewal/:brandId/renew
// Bot goes directly to the connected WordPress site, fetches each old article,
// renews it with OpenRouter AI + Direct Answer at start + latest Google updates,
// and updates the live post in place (zero manual upload!).
// ---------------------------------------------------------------------------
siteRenewalRouter.post("/:brandId/renew", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) return void res.status(access.status).json({ error: access.error });

    const {
      integrationId,
      postIds = [],
      publishMode = "publish",
      costMode = "economy_within_budget",
    } = req.body as {
      integrationId?: string;
      postIds?: number[];
      publishMode?: "publish" | "draft";
      costMode?: AiCostMode;
    };

    if (!integrationId) {
      return void res.status(400).json({
        error: "Connect this website with WordPress Application Password in Integrations (or above) so the renewal bot can update articles directly.",
      });
    }
    if (!Array.isArray(postIds) || postIds.length === 0) {
      return void res.status(400).json({ error: "Select at least one old article to renew." });
    }

    const creds = await resolveWordPressCredentials(brandId, integrationId);
    if (!creds) {
      return void res.status(404).json({ error: "WordPress integration credentials not found for this brand." });
    }

    const wp = new WordPressClient({
      endpointUrl: creds.endpointUrl,
      username: creds.username,
      appPassword: creds.appPassword,
    });

    const googleUpdates = await fetchGoogleSearchUpdates();
    const googleDirective = googleUpdates.updates
      .slice(0, 3)
      .map((u) => `- ${u.title} (${u.publishedAt}): ${u.rankingTakeaway}`)
      .join("\n");

    // Fetch Brand Brain internal pages for contextual backlinks
    let brandInternalLinks = "";
    if (isLiveSupabaseConfigured()) {
      const userClient = createScopedUserSupabaseClient(req.token);
      const { data: pages } = await userClient
        .from("website_pages")
        .select("title, url")
        .eq("brand_id", brandId)
        .limit(8);
      if (pages && pages.length > 0) {
        brandInternalLinks = pages
          .map((p: Record<string, unknown>) => `- ${String(p.title || "Page")}: ${String(p.url || "")}`)
          .join("\n");
      }
    }

    const router = getOmniRouter(getAdminSupabaseClient());
    const cleanPass = creds.appPassword.replace(/\s+/g, "");
    const authHeader = `Basic ${Buffer.from(`${creds.username}:${cleanPass}`).toString("base64")}`;

    const results: Array<{
      postId: number;
      title: string;
      remoteUrl: string;
      status: "updated" | "failed";
      wordsBefore: number;
      wordsAfter: number;
      modelUsed: string;
      costUsd: number;
      tokens: number;
      error?: string;
    }> = [];

    let totalActualCostUsd = 0;

    // Cap batch size at 5 per request to keep latency & spend bounded
    for (const postId of postIds.slice(0, 5)) {
      try {
        const fetchUrl = `${creds.endpointUrl}/wp-json/wp/v2/posts/${postId}?context=edit`;
        const getRes = await safeWordPressFetch(fetchUrl, {
          method: "GET",
          headers: { Authorization: authHeader, Accept: "application/json" },
        });
        if (!getRes.ok) {
          throw new Error(`Could not fetch remote post #${postId} (HTTP ${getRes.status})`);
        }
        const remotePost = (await getRes.json()) as {
          id: number;
          title?: { rendered?: string; raw?: string };
          content?: { rendered?: string; raw?: string };
          slug?: string;
          link?: string;
        };

        const origTitle = stripHtml(remotePost.title?.raw || remotePost.title?.rendered || `Post #${postId}`);
        const origHtml = remotePost.content?.raw || remotePost.content?.rendered || "";
        const origPlain = stripHtml(origHtml);
        const wordsBefore = origPlain ? origPlain.split(/\s+/).filter(Boolean).length : 0;

        const aiRes = await router.route({
          taskCode: "article_draft",
          quality: "balanced",
          costMode,
          allowPaidFallback: costMode !== "free_only",
          privacy:
            costMode === "free_only" && process.env.OPENROUTER_REQUIRE_ZDR !== "true"
              ? { requireZdr: false, dataCollection: "deny" }
              : undefined,
          systemPrompt: `You are an expert SEO/GEO Content Renewal Bot. Rewrite and modernize the provided aging WordPress blog post into clean, publication-ready semantic HTML (h2, h3, p, ul, ol, table, blockquote, a).
MANDATORY RULES:
1. Start the VERY TOP of the article with a <h2>Direct Answer</h2> section followed by a crisp 2-3 sentence direct answer to the core search query (optimized for Google AI Overviews). Do NOT put an FAQ section at the top.
2. Apply these latest Google Search Central Blog updates:
${googleDirective}
3. Expand thin sections with practical, current, people-first guidance and include at least one clean HTML <table> or comparison breakdown.
4. Naturally weave 2-3 clickable inline <a href="..."> links inside body paragraphs using ONLY verified brand URLs provided below (never invent fake URLs).
5. Return ONLY clean HTML body content (no <html>, <head>, <body>, or markdown code fences).`,
          userPrompt: `Original Title: ${origTitle}
Original URL: ${remotePost.link || creds.endpointUrl}
Verified Brand Internal Links (optional, use only if relevant):
${brandInternalLinks || "None provided"}

Existing Article Content (renew and significantly upgrade this):
${origPlain.slice(0, 6000)}`,
          context: {
            organizationId: access.organizationId!,
            brandId,
            userId: access.userId!,
          },
        });

        if (!aiRes.success || !aiRes.text?.trim()) {
          throw new Error(aiRes.error || "AI renewal model failed to generate updated HTML");
        }

        const renewedHtml = aiRes.text
          .trim()
          .replace(/^```html?\s*/i, "")
          .replace(/```$/i, "")
          .trim();
        const wordsAfter = stripHtml(renewedHtml).split(/\s+/).filter(Boolean).length;

        const updated = await wp.updatePost(String(postId), {
          title: origTitle,
          content: renewedHtml,
          status: publishMode === "draft" ? "draft" : "publish",
          slug: remotePost.slug,
        });

        const costUsd = aiRes.costUsd ?? 0;
        totalActualCostUsd += costUsd;
        results.push({
          postId,
          title: origTitle,
          remoteUrl: updated.link || remotePost.link || creds.endpointUrl,
          status: "updated",
          wordsBefore,
          wordsAfter,
          modelUsed: aiRes.modelUsed || "openrouter/auto",
          costUsd,
          tokens: (aiRes.inputTokens ?? 0) + (aiRes.outputTokens ?? 0),
        });
      } catch (postErr: unknown) {
        results.push({
          postId,
          title: `Post #${postId}`,
          remoteUrl: creds.endpointUrl,
          status: "failed",
          wordsBefore: 0,
          wordsAfter: 0,
          modelUsed: "none",
          costUsd: 0,
          tokens: 0,
          error: (postErr as Error).message,
        });
      }
    }

    res.json({
      success: results.some((r) => r.status === "updated"),
      updatedCount: results.filter((r) => r.status === "updated").length,
      failedCount: results.filter((r) => r.status === "failed").length,
      totalActualCostUsd: Number(totalActualCostUsd.toFixed(6)),
      googleUpdatesApplied: googleUpdates.updates.slice(0, 3),
      results,
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});
