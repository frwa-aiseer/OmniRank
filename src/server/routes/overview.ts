/**
 * OR-W01 V3.0 — Authoritative Overview API Route
 *
 * Returns real, brand-scoped operational pipeline counts from PostgreSQL
 * (never localStorage zeros when active opportunities/articles exist).
 * Enforces strict Supabase Auth + brand membership check.
 */

import { Router, Request, Response } from "express";
import { authenticateRequest } from "../auth/middleware.ts";
import { resolveBrandRouteAuth, createScopedUserSupabaseClient } from "./v3-auth-helper.ts";

export const overviewRouter = Router();
overviewRouter.use(authenticateRequest);

export interface OverviewSummary {
  brandId: string;
  activeOpportunities: number;
  ideasAwaitingReview: number;
  outlinesAwaitingApproval: number;
  inProgressArticles: number;
  awaitingApprovalArticles: number;
  scheduledArticles: number;
  publishedArticles: number;
  publishingFailures: number;
  growthRecommendations: number;
  topOpportunities: Array<{
    id: string;
    title: string;
    priorityScore: number;
    targetKeyword: string | null;
    status: string;
  }>;
  recentArticles: Array<{
    id: string;
    title: string;
    status: string;
    contentType: string;
    updatedAt: string;
  }>;
  source: "database" | "demo";
}

overviewRouter.get("/:brandId", async (req: Request, res: Response) => {
  try {
    const { brandId } = req.params;
    const access = await resolveBrandRouteAuth(req, brandId);
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error || "Forbidden" });
      return;
    }

    if (access.isDemo) {
      res.json({
        summary: {
          brandId,
          activeOpportunities: 0,
          ideasAwaitingReview: 0,
          outlinesAwaitingApproval: 0,
          inProgressArticles: 0,
          awaitingApprovalArticles: 0,
          scheduledArticles: 0,
          publishedArticles: 0,
          publishingFailures: 0,
          growthRecommendations: 0,
          topOpportunities: [],
          recentArticles: [],
          source: "demo",
        } satisfies OverviewSummary,
      });
      return;
    }

    const db = createScopedUserSupabaseClient(access.token);

    const [oppsRes, articlesRes, outlinesRes, jobsRes, recsRes] = await Promise.all([
      db
        .from("opportunities")
        .select("id, title, priority_score, target_keyword, status")
        .eq("brand_id", brandId)
        .in("status", ["new", "accepted", "in_progress"])
        .order("priority_score", { ascending: false })
        .limit(50),
      db
        .from("articles")
        .select("id, title, status, content_type, updated_at")
        .eq("brand_id", brandId)
        .neq("status", "archived")
        .order("updated_at", { ascending: false })
        .limit(100),
      db
        .from("content_outlines")
        .select("id, status")
        .eq("brand_id", brandId)
        .eq("status", "draft"),
      db
        .from("publishing_jobs")
        .select("id, status")
        .eq("brand_id", brandId)
        .in("status", ["failed", "ambiguous"]),
      db
        .from("growth_recommendations")
        .select("id, status")
        .eq("brand_id", brandId)
        .eq("status", "new"),
    ]);

    const dbErrors = [
      oppsRes.error && `opportunities: ${oppsRes.error.message}`,
      articlesRes.error && `articles: ${articlesRes.error.message}`,
      outlinesRes.error && `content_outlines: ${outlinesRes.error.message}`,
      jobsRes.error && `publishing_jobs: ${jobsRes.error.message}`,
      recsRes.error && `growth_recommendations: ${recsRes.error.message}`,
    ].filter(Boolean);

    if (dbErrors.length > 0) {
      res.status(500).json({
        error: `Failed to load authoritative pipeline counts: ${dbErrors.join("; ")}`,
      });
      return;
    }

    const opps = oppsRes.data ?? [];
    const articles = articlesRes.data ?? [];
    const draftOutlines = outlinesRes.data ?? [];
    const failedJobs = jobsRes.data ?? [];
    const newRecs = recsRes.data ?? [];

    const inProgressStatuses = new Set(["researching", "brief", "drafting", "ai_review"]);
    const awaitingApprovalStatuses = new Set(["human_review"]);
    const publishedStatuses = new Set(["published", "monitoring", "refresh_recommended"]);

    const summary: OverviewSummary = {
      brandId,
      activeOpportunities: opps.length,
      ideasAwaitingReview:
        opps.filter((o) => o.status === "new").length +
        articles.filter((a) => a.status === "idea").length,
      outlinesAwaitingApproval: draftOutlines.length,
      inProgressArticles: articles.filter((a) => inProgressStatuses.has(a.status)).length,
      awaitingApprovalArticles: articles.filter((a) => awaitingApprovalStatuses.has(a.status)).length,
      scheduledArticles: articles.filter((a) => a.status === "scheduled").length,
      publishedArticles: articles.filter((a) => publishedStatuses.has(a.status)).length,
      publishingFailures: failedJobs.length,
      growthRecommendations: newRecs.length,
      topOpportunities: opps.slice(0, 5).map((o) => ({
        id: o.id,
        title: o.title,
        priorityScore: o.priority_score ?? 0,
        targetKeyword: o.target_keyword ?? null,
        status: o.status,
      })),
      recentArticles: articles.slice(0, 6).map((a) => ({
        id: a.id,
        title: a.title,
        status: a.status,
        contentType: (a as Record<string, unknown>).content_type as string || "blog_article",
        updatedAt: a.updated_at,
      })),
      source: "database",
    };

    res.json({ summary });
  } catch (err: unknown) {
    res.status(500).json({ error: (err as Error).message || "Failed to load overview summary" });
  }
});
