/**
 * OR-P11 / OR-W01 V3.0 — Growth Brain API Router (GSC + GA4 + Recommendations)
 *
 * Honesty & Security Rules:
 * - Never fakes a live Google OAuth connection or fabricates impressions/clicks/rankings.
 * - Explicitly reports credential status (`googleOAuthConfigured`) when GOOGLE_CLIENT_ID
 *   or GOOGLE_CLIENT_SECRET are not set in the server environment.
 * - Persists real GSC & GA4 daily metrics and derives data-backed recommendations
 *   that feed directly back into Content → Ideas & Pipeline (`opportunities`).
 */

import { Router, Request, Response } from "express";
import { authenticateRequest } from "../auth/middleware.ts";
import { resolveBrandRouteAuth, createScopedUserSupabaseClient } from "./v3-auth-helper.ts";
import { buildIdeaFingerprint } from "../discovery/idea-agent.ts";

export const growthRouter = Router();
growthRouter.use(authenticateRequest);

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID &&
      process.env.GOOGLE_CLIENT_SECRET &&
      !process.env.GOOGLE_CLIENT_ID.includes("placeholder")
  );
}

export interface GrowthRecommendationCandidate {
  recommendationType: "ctr_optimization" | "content_refresh" | "striking_distance" | "decay_alert";
  title: string;
  rationale: string;
  priorityScore: number;
  evidenceMetrics: Record<string, unknown>;
}

/**
 * Derives deterministic, data-backed growth recommendations from real persisted GSC rows.
 */
export function deriveGrowthRecommendationsFromMetrics(
  gscRows: Array<{
    query: string;
    page_url: string;
    impressions: number;
    clicks: number;
    ctr: number;
    avg_position: number;
  }>
): GrowthRecommendationCandidate[] {
  const recs: GrowthRecommendationCandidate[] = [];

  for (const row of gscRows) {
    // 1. Striking distance (positions 4..15 with meaningful impressions)
    if (row.avg_position >= 4 && row.avg_position <= 15 && row.impressions >= 100) {
      recs.push({
        recommendationType: "striking_distance",
        title: `Push "${row.query}" into Top 3`,
        rationale: `Ranking at avg position ${row.avg_position.toFixed(1)} with ${row.impressions} impressions and ${row.clicks} clicks. Deepening topical coverage and internal links can unlock significant traffic.`,
        priorityScore: Math.min(95, 65 + Math.round(Math.min(row.impressions / 100, 30))),
        evidenceMetrics: {
          query: row.query,
          pageUrl: row.page_url,
          impressions: row.impressions,
          clicks: row.clicks,
          ctr: row.ctr,
          avgPosition: row.avg_position,
        },
      });
    }

    // 2. High impressions + low CTR (< 2%)
    if (row.impressions >= 250 && row.ctr < 0.02) {
      recs.push({
        recommendationType: "ctr_optimization",
        title: `Improve Title & Meta CTR for "${row.query}"`,
        rationale: `${row.impressions} impressions generated only ${(row.ctr * 100).toFixed(2)}% CTR. Refreshing SEO title, meta description, and opening answer can lift clicks.`,
        priorityScore: 78,
        evidenceMetrics: {
          query: row.query,
          pageUrl: row.page_url,
          impressions: row.impressions,
          clicks: row.clicks,
          ctr: row.ctr,
          avgPosition: row.avg_position,
        },
      });
    }
  }

  return recs.sort((a, b) => b.priorityScore - a.priorityScore).slice(0, 15);
}

growthRouter.get("/:brandId/summary", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }

    const googleOAuthConfigured = isGoogleOAuthConfigured();
    if (access.isDemo) {
      res.json({
        googleOAuthConfigured,
        connection: null,
        totals: { impressions: 0, clicks: 0, avgCtr: 0, sessions: 0, conversions: 0 },
        topQueries: [],
        recommendations: [],
      });
      return;
    }

    const db = createScopedUserSupabaseClient(access.token);
    const [connRes, gscRes, ga4Res, recRes] = await Promise.all([
      db.from("google_oauth_connections").select("*").eq("brand_id", brandId).maybeSingle(),
      db.from("gsc_daily_metrics").select("*").eq("brand_id", brandId).order("impressions", { ascending: false }).limit(50),
      db.from("ga4_daily_metrics").select("*").eq("brand_id", brandId).order("sessions", { ascending: false }).limit(50),
      db.from("growth_recommendations").select("*").eq("brand_id", brandId).neq("status", "dismissed").order("priority_score", { ascending: false }).limit(20),
    ]);

    const gsc = gscRes.data ?? [];
    const ga4 = ga4Res.data ?? [];
    const totalImpressions = gsc.reduce((acc, r) => acc + (r.impressions || 0), 0);
    const totalClicks = gsc.reduce((acc, r) => acc + (r.clicks || 0), 0);
    const avgCtr = totalImpressions > 0 ? Number(((totalClicks / totalImpressions) * 100).toFixed(2)) : 0;
    const totalSessions = ga4.reduce((acc, r) => acc + (r.sessions || 0), 0);
    const totalConversions = ga4.reduce((acc, r) => acc + (r.conversions || 0), 0);

    res.json({
      googleOAuthConfigured,
      connection: connRes.data ?? null,
      totals: {
        impressions: totalImpressions,
        clicks: totalClicks,
        avgCtr,
        sessions: totalSessions,
        conversions: totalConversions,
      },
      topQueries: gsc.slice(0, 15),
      recommendations: recRes.data ?? [],
    });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});

growthRouter.post("/:brandId/oauth/start", async (req: Request, res: Response) => {
  const { brandId } = req.params;
  const access = await resolveBrandRouteAuth(req, brandId, ["strategist"]);
  if (!access.allowed) {
    res.status(access.status).json({ error: access.error || "Forbidden" });
    return;
  }

  if (!isGoogleOAuthConfigured()) {
    res.status(503).json({
      error: "Google OAuth credentials (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET) are not configured on the server.",
      credentialRequired: true,
      requiredEnv: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GSC_SITE_URL", "GA4_PROPERTY_ID"],
    });
    return;
  }

  const redirectUri = `${process.env.APP_URL || "http://localhost:3000"}/api/growth/oauth/callback`;
  const scope = [
    "https://www.googleapis.com/auth/webmasters.readonly",
    "https://www.googleapis.com/auth/analytics.readonly",
  ].join(" ");

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", process.env.GOOGLE_CLIENT_ID!);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");
  authUrl.searchParams.set("scope", scope);
  authUrl.searchParams.set("state", brandId);

  res.json({ authUrl: authUrl.toString() });
});

growthRouter.post("/:brandId/recommendations/:recId/convert", async (req: Request, res: Response) => {
  try {
    const { brandId, recId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId, ["strategist", "writer"]);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }
    if (access.isDemo) {
      res.status(201).json({ converted: true });
      return;
    }

    const db = createScopedUserSupabaseClient(access.token);
    const { data: rec, error: recErr } = await db
      .from("growth_recommendations")
      .select("*")
      .eq("id", recId)
      .eq("brand_id", brandId)
      .single();

    if (recErr || !rec) {
      res.status(404).json({ error: "Recommendation not found" });
      return;
    }

    const fp = buildIdeaFingerprint(brandId, `growth:${rec.id}`);
    const { data: opp, error: oppErr } = await db
      .from("opportunities")
      .upsert(
        {
          organization_id: access.organizationId,
          brand_id: brandId,
          fingerprint: fp,
          type: "refresh_content",
          status: "new",
          title: rec.title,
          summary: rec.rationale,
          rationale: `Converted from Growth Brain recommendation (${rec.recommendation_type}).`,
          priority_score: rec.priority_score,
          confidence_score: 85,
          effort_score: 35,
          impact_score: rec.priority_score,
          target_keyword: (rec.evidence_metrics as Record<string, string>)?.query || null,
          target_url: (rec.evidence_metrics as Record<string, string>)?.pageUrl || null,
          source_signals: {
            source: "growth_brain",
            recommendationId: rec.id,
            evidenceMetrics: rec.evidence_metrics,
          },
        },
        { onConflict: "brand_id,fingerprint" }
      )
      .select()
      .single();

    if (oppErr || !opp) {
      res.status(400).json({ error: oppErr?.message || "Failed to create opportunity" });
      return;
    }

    await db
      .from("growth_recommendations")
      .update({
        status: "converted_to_idea",
        linked_opportunity_id: opp.id,
        updated_at: new Date().toISOString(),
      })
      .eq("id", rec.id)
      .eq("brand_id", brandId);

    res.status(201).json({ opportunity: opp });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message });
  }
});
