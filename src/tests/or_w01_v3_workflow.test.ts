import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { describe, it, expect } from "vitest";
import {
  DEFAULT_AUTHENTICATED_NAV,
  resolveCanonicalDestination,
  parseUrlToNavState,
  serializeNavStateToUrl,
} from "../lib/navigation/router.ts";
import {
  classifyWebsitePage,
  parseHtmlPageSnapshot,
  parseSitemapUrls,
  suggestInternalLinksFromPages,
  WebsitePageRecord,
} from "../server/brand-brain/website-knowledge.ts";
import {
  buildIdeaFingerprint,
  scoreIdeaAgainstBrand,
  ingestManualIdea,
  parseRssOrAtomFeed,
} from "../server/discovery/idea-agent.ts";
import {
  classifySearchIntent,
  buildKeywordIntelligenceSet,
} from "../server/keywords/intelligence.ts";
import {
  buildOrchestrationPlan,
  buildSeoGeoOutlineProposal,
  buildSocialAdaptations,
  OpenRouterCatalogModel,
} from "../server/ai-modules/orchestration.ts";
import { deriveGrowthRecommendationsFromMetrics } from "../server/routes/growth.ts";
import { verifyPaddleWebhookSignature } from "../server/routes/automation-billing.ts";

describe("OR-W01 V3.0 — Navigation Continuity & Legacy Deep-Link Redirects", () => {
  it("defaults new authenticated sessions to Content (Ideas & Pipeline)", () => {
    expect(DEFAULT_AUTHENTICATED_NAV).toEqual({ view: "content", section: "pipeline" });
  });

  it("redirects all legacy routes to canonical V3.0 workspaces without dead ends", () => {
    expect(resolveCanonicalDestination("home")).toEqual({ view: "overview" });
    expect(resolveCanonicalDestination("opportunities")).toEqual({ view: "content", section: "pipeline" });
    expect(resolveCanonicalDestination("research")).toEqual({ view: "content", section: "create" });
    expect(resolveCanonicalDestination("calendar")).toEqual({ view: "content", section: "publish" });
    expect(resolveCanonicalDestination("evidence")).toEqual({ view: "brand-brain", section: "knowledge" });
    expect(resolveCanonicalDestination("competitors")).toEqual({ view: "brand-brain", section: "audience" });
    expect(resolveCanonicalDestination("automations")).toEqual({ view: "settings", section: "automations" });
  });

  it("round-trips URL state including section, articleId, and brandId", () => {
    const state = {
      view: "content" as const,
      section: "optimize",
      articleId: "art-123",
      brandId: "brand-456",
    };
    const url = serializeNavStateToUrl(state);
    expect(url).toBe("/content?section=optimize&articleId=art-123&brandId=brand-456");

    const [pathname, search] = url.split("?");
    expect(parseUrlToNavState(pathname, `?${search}`)).toEqual(state);
    expect(parseUrlToNavState("/", "")).toBeNull();
  });
});

describe("OR-W01 V3.0 — Website Knowledge Engine & Intelligent Internal Linking", () => {
  it("parses HTML pages, classifies page types, and computes deterministic fingerprints", () => {
    const html = `
      <html>
        <head>
          <title>Acme Cloud Kubernetes Platform</title>
          <meta name="description" content="Enterprise Kubernetes deployment automation." />
          <link rel="canonical" href="https://acmecloud.io/products/kubernetes" />
        </head>
        <body>
          <h1>Kubernetes Deployment Automation</h1>
          <h2>Zero-Downtime Rollouts</h2>
          <p>Deploy clusters safely with automated rollbacks and policy checks.</p>
        </body>
      </html>
    `;
    const snap1 = parseHtmlPageSnapshot("https://acmecloud.io/products/kubernetes", html);
    const snap2 = parseHtmlPageSnapshot("https://acmecloud.io/products/kubernetes", html);

    expect(snap1.title).toBe("Acme Cloud Kubernetes Platform");
    expect(snap1.pageType).toBe("product");
    expect(snap1.headings).toEqual(["Kubernetes Deployment Automation", "Zero-Downtime Rollouts"]);
    expect(snap1.contentFingerprint).toBe(snap2.contentFingerprint);
    expect(classifyWebsitePage("https://acmecloud.io/pricing", "Pricing", [])).toBe("pricing");
    expect(classifyWebsitePage("https://acmecloud.io/docs/api", "API Docs", [])).toBe("docs");
  });

  it("parses XML sitemaps and deduplicates URLs", () => {
    const xml = `
      <urlset>
        <url><loc>https://acmecloud.io/</loc></url>
        <url><loc>https://acmecloud.io/blog/k8s</loc></url>
        <url><loc>https://acmecloud.io/blog/k8s</loc></url>
      </urlset>
    `;
    expect(parseSitemapUrls(xml, 10)).toEqual([
      "https://acmecloud.io/",
      "https://acmecloud.io/blog/k8s",
    ]);
  });

  it("suggests internal links only from eligible, non-excluded pages", () => {
    const pages: WebsitePageRecord[] = [
      {
        id: "p1",
        organizationId: "org1",
        brandId: "b1",
        url: "https://acmecloud.io/products/k8s-rollouts",
        title: "Kubernetes Zero-Downtime Rollouts Platform",
        metaDescription: "Automated rollout governance",
        headings: ["Zero-Downtime Rollouts"],
        topicSummary: "Kubernetes rollout automation",
        pageType: "product",
        contentFingerprint: "fp1",
        wordCount: 800,
        linkEligible: true,
        excludedByUser: false,
        sourceMethod: "sitemap",
        lastSyncedAt: "2026-11-28T00:00:00Z",
      },
      {
        id: "p2",
        organizationId: "org1",
        brandId: "b1",
        url: "https://acmecloud.io/internal-excluded",
        title: "Kubernetes Zero-Downtime Rollouts Excluded",
        metaDescription: "Should never be suggested",
        headings: [],
        topicSummary: "Kubernetes rollout",
        pageType: "product",
        contentFingerprint: "fp2",
        wordCount: 500,
        linkEligible: true,
        excludedByUser: true,
        sourceMethod: "manual_url",
        lastSyncedAt: "2026-11-28T00:00:00Z",
      },
    ];

    const links = suggestInternalLinksFromPages(pages, {
      topic: "Kubernetes Zero-Downtime Rollouts Guide",
      keywords: ["kubernetes", "rollouts"],
      sectionHeadings: ["Zero-Downtime Rollouts"],
    });

    expect(links.length).toBe(1);
    expect(links[0].targetUrl).toBe("https://acmecloud.io/products/k8s-rollouts");
  });
});

describe("OR-W01 V3.0 — Idea Discovery Agent & Human Feedback Learning", () => {
  it("adjusts priority scores using brand-specific accepted/rejected feedback", () => {
    const baseCtx = {
      brandName: "Acme Cloud",
      industry: "DevOps",
      products: ["Kubernetes Platform"],
      audiences: ["Platform Engineers"],
    };
    const accepted = scoreIdeaAgainstBrand(
      "Kubernetes Cost Governance",
      "Guide for Platform Engineers",
      { ...baseCtx, feedbackHistory: [{ decision: "accepted", topicTags: ["kubernetes"] }] },
      1
    );
    const rejected = scoreIdeaAgainstBrand(
      "Kubernetes Cost Governance",
      "Guide for Platform Engineers",
      { ...baseCtx, feedbackHistory: [{ decision: "rejected", topicTags: ["kubernetes"] }] },
      1
    );
    expect(accepted.priorityScore).toBeGreaterThan(rejected.priorityScore);
    expect(accepted.explanation.feedbackAdjustment).toBeGreaterThan(0);
    expect(rejected.explanation.feedbackAdjustment).toBeLessThan(0);
  });

  it("rejects unsafe SSRF private-IP URLs honestly without fabricating titles", async () => {
    await expect(
      ingestManualIdea({
        brandId: "b1",
        urls: ["http://169.254.169.254/latest/meta-data/"],
        brandContext: { brandName: "Acme", products: [], audiences: [] },
      })
    ).rejects.toThrow();

    const fp1 = buildIdeaFingerprint("b1", "Zero-Downtime Migrations");
    const fp2 = buildIdeaFingerprint("b1", "  zero-downtime migrations ");
    expect(fp1).toBe(fp2);
  });

  it("parses both RSS 2.0 and Atom XML feeds", () => {
    const rss = `<rss><channel><item><title>Release 2.0</title><link>https://example.com/r2</link><description>Major update</description></item></channel></rss>`;
    const parsed = parseRssOrAtomFeed(rss);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].title).toBe("Release 2.0");
    expect(parsed[0].link).toBe("https://example.com/r2");
  });
});

describe("OR-W01 V3.0 — Keyword Intelligence, Orchestration, Outlines & Social Outputs", () => {
  it("scores keywords transparently out of 100 and never fabricates external SEO volume/CPC", () => {
    expect(classifySearchIntent("postgres vs mysql comparison")).toBe("comparison");
    expect(classifySearchIntent("enterprise cloud pricing")).toBe("transactional");

    const items = buildKeywordIntelligenceSet({
      topic: "zero downtime postgres migrations",
      seedKeywords: ["postgres schema migration"],
      brandTerms: ["Acme Cloud", "PostgreSQL", "DevOps"],
      websitePageTitles: ["PostgreSQL High Availability Guide"],
      evidenceTexts: ["Zero downtime migrations reduce outage risk by 99%"],
    });

    expect(items.length).toBeGreaterThan(0);
    expect(items[0].keywordRole).toBe("primary");
    expect(items[0].externalMetricsStatus).toBe("not_available");
    expect(items[0].gscImpressions).toBeNull();

    const b = items[0].scoreBreakdown;
    const sum =
      b.brandRelevance +
      b.searchIntentMatch +
      b.contentGapOpportunity +
      b.evidenceStrength +
      b.internalLinking +
      b.realGscSignal;
    expect(items[0].opportunityScore).toBe(Math.min(100, sum));

    // When real GSC rows exist, marks externalMetricsStatus as gsc_live
    const withGsc = buildKeywordIntelligenceSet({
      topic: "zero downtime postgres migrations",
      brandTerms: ["Acme Cloud"],
      websitePageTitles: [],
      evidenceTexts: [],
      gscRows: [
        {
          query: "zero downtime postgres migrations",
          impressions: 420,
          clicks: 38,
          ctr: 0.09,
          avgPosition: 5.4,
        },
      ],
    });
    expect(withGsc[0].externalMetricsStatus).toBe("gsc_live");
    expect(withGsc[0].gscImpressions).toBe(420);
  });

  it("builds OpenRouter orchestration plans, SEO/GEO outlines, and manual social drafts", () => {
    const models: OpenRouterCatalogModel[] = [
      {
        id: "meta-llama/llama-3.3-70b-instruct:free",
        name: "Llama 3.3 Free",
        contextLength: 131072,
        promptPricePerMillion: 0,
        completionPricePerMillion: 0,
        isFree: true,
        supportsStructuredOutputs: true,
        supportsTools: true,
        zdrCompatible: true,
        recommendedFor: ["drafting"],
      },
    ];

    const plan = buildOrchestrationPlan({
      executionMode: "multi_agent",
      costMode: "free_only",
      availableModels: models,
    });
    expect(plan.allowPaidFallback).toBe(false);
    expect(plan.orchestrationEngine).toBe("app_managed_pipeline");
    expect(plan.steps).toHaveLength(3);

    const outline = buildSeoGeoOutlineProposal({
      topic: "Zero-Downtime PostgreSQL Migrations",
      primaryKeyword: "zero downtime postgres migrations",
      secondaryKeywords: ["schema migration", "expand contract pattern"],
      brandName: "Acme Cloud",
    });
    expect(outline.sections.length).toBeGreaterThanOrEqual(4);
    expect(outline.visualPlan.length).toBeGreaterThanOrEqual(2);
    expect(outline.faqItems.length).toBeGreaterThanOrEqual(3);

    const socials = buildSocialAdaptations({
      title: "Zero-Downtime PostgreSQL Migrations",
      summary: "Ship schema changes without taking production offline.",
      keyTakeaways: ["Use expand-contract", "Backfill asynchronously"],
      brandName: "Acme Cloud",
    });
    expect(socials.map((s) => s.platform)).toEqual(["linkedin", "x", "facebook", "instagram"]);
    expect(socials.find((s) => s.platform === "x")!.body.length).toBeLessThanOrEqual(280);
    expect(socials.every((s) => s.publicationMode === "manual")).toBe(true);
  });
});

describe("OR-W01 V3.0 — Growth Brain & Paddle Webhook Security", () => {
  it("derives real striking-distance and low-CTR recommendations from GSC metrics", () => {
    const recs = deriveGrowthRecommendationsFromMetrics([
      {
        query: "kubernetes zero downtime deploy",
        page_url: "https://acmecloud.io/blog/k8s",
        impressions: 600,
        clicks: 6,
        ctr: 0.01,
        avg_position: 7.2,
      },
    ]);
    expect(recs.some((r) => r.recommendationType === "striking_distance")).toBe(true);
    expect(recs.some((r) => r.recommendationType === "ctr_optimization")).toBe(true);
  });

  it("verifies Paddle HMAC-SHA256 webhook signatures and rejects tampering/replays", () => {
    const secret = "pdl_ntfset_test_secret_12345";
    const body = JSON.stringify({ event_id: "evt_123", event_type: "transaction.completed" });
    const ts = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac("sha256", secret).update(`${ts}:${body}`, "utf8").digest("hex");

    expect(verifyPaddleWebhookSignature(body, `ts=${ts};h1=${sig}`, secret).valid).toBe(true);
    expect(verifyPaddleWebhookSignature(body + "x", `ts=${ts};h1=${sig}`, secret).valid).toBe(false);
    expect(verifyPaddleWebhookSignature(body, `ts=${ts - 600};h1=${sig}`, secret).valid).toBe(false);
  });
});

describe("OR-W01 V3.0 — PostgreSQL Migration 00019 RLS & Immutable Outline Trigger", () => {
  const hasPg = Boolean(process.env.TEST_DATABASE_URL || process.env.PGDATABASE);
  const runSql = (sql: string) => {
    const args = process.env.TEST_DATABASE_URL
      ? [process.env.TEST_DATABASE_URL, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql]
      : ["-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql];
    return execFileSync("psql", args, { encoding: "utf8" }).trim();
  };

  it("enforces RLS on all V3.0 tables and seeds billing plans in PostgreSQL", () => {
    if (!hasPg) return;
    const rlsDisabled = runSql(`
      SELECT COUNT(*) FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname IN (
          'website_pages', 'idea_discovery_configs', 'idea_feedback',
          'keyword_sets', 'keyword_items', 'content_outlines',
          'article_link_plans', 'social_content_outputs',
          'google_oauth_connections', 'gsc_daily_metrics', 'ga4_daily_metrics',
          'growth_recommendations', 'automation_rules', 'workflow_runs',
          'workflow_steps', 'in_app_notifications', 'billing_plans',
          'org_subscriptions', 'usage_entitlement_ledger', 'stripe_webhook_events'
        )
        AND NOT c.relrowsecurity;
    `);
    expect(Number(rlsDisabled)).toBe(0);

    const planCount = runSql(`SELECT COUNT(*) FROM public.billing_plans WHERE code IN ('alpha_free', 'growth_sandbox', 'scale_sandbox');`);
    expect(Number(planCount)).toBe(3);
  });
});
