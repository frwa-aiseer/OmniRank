import { useEffect, useState, useCallback } from "react";
import {
  Compass,
  Sparkles,
  ArrowRight,
  Clock,
  BookOpen,
  FileText,
  Lightbulb,
  CalendarClock,
  AlertTriangle,
  TrendingUp,
  RefreshCw,
} from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { supabase } from "../../lib/supabase/client.ts";
import { PageTutorial } from "../common/PageTutorial.tsx";
import { SystemArchitectureDiagram } from "../common/SystemArchitectureDiagram.tsx";
import type { OverviewSummary } from "../../server/routes/overview.ts";

const EMPTY_ID = "00000000-0000-0000-0000-000000000000";

export function HomeView() {
  const {
    currentOrg,
    currentBrand,
    currentWebsite,
    articles,
    opportunities,
    isLiveSupabase,
    navigate,
  } = useApp();

  const hasOrg = Boolean(currentOrg?.id && currentOrg.id !== EMPTY_ID);
  const hasBrand = Boolean(currentBrand?.id && currentBrand.id !== EMPTY_ID);

  const [summary, setSummary] = useState<OverviewSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    if (!hasBrand) {
      setSummary(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const headers: Record<string, string> = {};
      if (isLiveSupabase) {
        const { data } = await supabase.auth.getSession();
        if (data.session?.access_token) {
          headers.Authorization = `Bearer ${data.session.access_token}`;
        }
      } else {
        headers.Authorization = "Bearer demo-token";
      }
      const res = await fetch(`/api/overview/${currentBrand.id}`, { headers });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to load overview (${res.status})`);
      }
      const data = await res.json();
      setSummary(data.summary ?? null);
    } catch (e: unknown) {
      setError((e as Error).message || "Unable to load pipeline summary");
    } finally {
      setLoading(false);
    }
  }, [hasBrand, currentBrand?.id, isLiveSupabase]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  // Authoritative DB counts when live, or client counts in explicit demo mode
  const oppCount = summary?.source === "database" ? summary.activeOpportunities : opportunities.length;
  const ideasCount = summary?.source === "database" ? summary.ideasAwaitingReview : opportunities.length;
  const outlinesPending = summary?.source === "database" ? summary.outlinesAwaitingApproval : 0;
  const inProgressCount =
    summary?.source === "database"
      ? summary.inProgressArticles
      : articles.filter((a) => a.status === "drafting").length;
  const reviewCount =
    summary?.source === "database"
      ? summary.awaitingApprovalArticles
      : articles.filter((a) => a.status === "review").length;
  const scheduledCount = summary?.source === "database" ? summary.scheduledArticles : 0;
  const publishedCount =
    summary?.source === "database"
      ? summary.publishedArticles
      : articles.filter((a) => a.status === "approved" || a.status === "published").length;
  const failureCount = summary?.source === "database" ? summary.publishingFailures : 0;
  const growthRecsCount = summary?.source === "database" ? summary.growthRecommendations : 0;

  const topOpp = summary?.topOpportunities?.[0];

  return (
    <div id="home-view" className="p-8 max-w-6xl mx-auto space-y-8">
      <PageTutorial
        pageKey="overview"
        title="Overview: Your Daily Command Center"
        subtitle="See what's moving across Ideation, In-Progress, Approval, and Published at a glance."
        steps={[
          {
            title: "Check Pipeline Health",
            description: "Click any stage tile here to jump directly to active ideas, drafts, or scheduled posts.",
            targetSelector: "[data-tour='overview-pipeline-health']",
          },
          {
            title: "Review Top Signal",
            description: "Promote your highest-priority content opportunity straight into Content Studio.",
            targetSelector: "[data-tour='overview-top-signal'], #nav-item-content",
            actionLabel: "Open Pipeline",
            onAction: () => navigate({ view: "content", section: "pipeline" }),
          },
          {
            title: "Create Content in Studio",
            description: "Jump into Content Studio to generate SEO/GEO blogs and see live per-step AI model & cost inline.",
            targetSelector: "#nav-item-content",
            actionLabel: "Open Content Studio",
            onAction: () => navigate({ view: "content", section: "create" }),
          },
        ]}
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-600">
            <Compass className="w-4 h-4" />
            <span>Overview</span>
          </div>
          <h1 className="text-2xl font-bold text-neutral-900 tracking-tight">What should I do today?</h1>
          <p className="text-sm text-neutral-500">
            {hasBrand
              ? `Authoritative brand pipeline for ${currentBrand.name}. Real-time database counts across opportunities, outlines, drafts, schedules, and publishing.`
              : "Select or create an organization and brand to activate OmniRank."}
          </p>
        </div>
        {hasBrand && (
          <button
            onClick={loadSummary}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-300 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh Counts</span>
          </button>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Authoritative Operational Pipeline Counts */}
      <div
        data-tour="overview-pipeline-health"
        className="p-6 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
            <Clock className="w-4 h-4 text-neutral-500" />
            <span>Operational Pipeline State</span>
          </h2>
          <span className="text-[11px] text-neutral-400">
            {summary?.source === "database" ? "Live Workspace Sync" : "Local Workspace"}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-center">
          <button
            onClick={() => navigate({ view: "content", section: "pipeline" })}
            className="p-3 rounded-lg bg-neutral-50 hover:bg-indigo-50/60 border border-neutral-100 transition cursor-pointer"
          >
            <div className="text-xl font-bold text-neutral-900">{oppCount}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">Active Opps</div>
          </button>
          <button
            onClick={() => navigate({ view: "content", section: "pipeline" })}
            className="p-3 rounded-lg bg-neutral-50 hover:bg-indigo-50/60 border border-neutral-100 transition cursor-pointer"
          >
            <div className="text-xl font-bold text-neutral-900">{ideasCount}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">Ideas Review</div>
          </button>
          <button
            onClick={() => navigate({ view: "content", section: "create" })}
            className="p-3 rounded-lg bg-neutral-50 hover:bg-indigo-50/60 border border-neutral-100 transition cursor-pointer"
          >
            <div className="text-xl font-bold text-neutral-900">{outlinesPending}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">Outlines</div>
          </button>
          <button
            onClick={() => navigate({ view: "content", section: "pipeline" })}
            className="p-3 rounded-lg bg-neutral-50 hover:bg-indigo-50/60 border border-neutral-100 transition cursor-pointer"
          >
            <div className="text-xl font-bold text-neutral-900">{inProgressCount}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">In Progress</div>
          </button>
          <button
            onClick={() => navigate({ view: "content", section: "optimize" })}
            className="p-3 rounded-lg bg-neutral-50 hover:bg-indigo-50/60 border border-neutral-100 transition cursor-pointer"
          >
            <div className="text-xl font-bold text-neutral-900">{reviewCount}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">In Review</div>
          </button>
          <button
            onClick={() => navigate({ view: "content", section: "publish" })}
            className="p-3 rounded-lg bg-neutral-50 hover:bg-indigo-50/60 border border-neutral-100 transition cursor-pointer"
          >
            <div className="text-xl font-bold text-indigo-700">{scheduledCount}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">Scheduled</div>
          </button>
          <button
            onClick={() => navigate({ view: "content", section: "publish" })}
            className="p-3 rounded-lg bg-neutral-50 hover:bg-emerald-50/60 border border-neutral-100 transition cursor-pointer"
          >
            <div className="text-xl font-bold text-emerald-700">{publishedCount}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">Published</div>
          </button>
          <button
            onClick={() => navigate({ view: "growth" })}
            className="p-3 rounded-lg bg-neutral-50 hover:bg-amber-50/60 border border-neutral-100 transition cursor-pointer"
          >
            <div className="text-xl font-bold text-amber-700">{growthRecsCount + failureCount}</div>
            <div className="text-[11px] text-neutral-500 mt-0.5">Alerts & Recs</div>
          </button>
        </div>
      </div>

      {/* Onboarding vs Action Cards */}
      {!hasOrg || !hasBrand ? (
        <div className="p-6 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-4">
          <div className="flex items-center gap-2 text-indigo-600 font-semibold text-sm">
            <Sparkles className="w-4 h-4" />
            <span>Getting Started with OmniRank</span>
          </div>
          <p className="text-xs text-neutral-600">
            Create your first organization and brand to activate the full AI Content Growth Operating System.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
            <div className="p-4 rounded-lg border border-neutral-200 bg-neutral-50/50 space-y-3">
              <span className="text-xs font-semibold text-neutral-700 block">1. Setup Hierarchy</span>
              <p className="text-xs text-neutral-500">Create an Organization and Brand in Settings.</p>
              <button
                onClick={() => navigate({ view: "settings" })}
                className="inline-flex items-center gap-1.5 py-1.5 px-3 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 transition cursor-pointer"
              >
                <span>Go to Settings</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
            <div className="p-4 rounded-lg border border-neutral-200 bg-neutral-50/50 space-y-3">
              <span className="text-xs font-semibold text-neutral-700 block">2. Ingest Brand Brain</span>
              <p className="text-xs text-neutral-500">Add products, audiences, voice rules, and website knowledge.</p>
              <button
                onClick={() => navigate({ view: "brand-brain", section: "profile" })}
                className="inline-flex items-center gap-1.5 py-1.5 px-3 rounded-lg bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 transition cursor-pointer"
              >
                <span>Brand Brain</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
            <div className="p-4 rounded-lg border border-neutral-200 bg-neutral-50/50 space-y-3">
              <span className="text-xs font-semibold text-neutral-700 block">3. Launch Content Studio</span>
              <p className="text-xs text-neutral-500">Discover ideas, plan keywords & outlines, draft, optimize, and publish.</p>
              <button
                onClick={() => navigate({ view: "content", section: "pipeline" })}
                className="inline-flex items-center gap-1.5 py-1.5 px-3 rounded-lg bg-white border border-neutral-300 text-neutral-700 text-xs font-medium hover:bg-neutral-50 transition cursor-pointer"
              >
                <span>Open Content Studio</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
          <div
            data-tour="overview-top-signal"
            className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-4"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                Ideas & Pipeline
              </span>
              <Lightbulb className="w-4 h-4 text-emerald-600" />
            </div>
            <div>
              <h2 className="font-semibold text-neutral-900 text-sm">
                {topOpp ? topOpp.title : "Discover & Prioritize Ideas"}
              </h2>
              <p className="text-xs text-neutral-500 mt-1 line-clamp-2">
                {topOpp
                  ? `Priority ${topOpp.priorityScore}/100${topOpp.targetKeyword ? ` · Keyword: ${topOpp.targetKeyword}` : ""}`
                  : "Import URLs, documents, or run daily brand-scoped discovery to populate your Kanban pipeline."}
              </p>
            </div>
            <button
              onClick={() => navigate({ view: "content", section: "pipeline" })}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 transition cursor-pointer"
            >
              <span>Open Pipeline</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                Create & Optimize
              </span>
              <FileText className="w-4 h-4 text-indigo-600" />
            </div>
            <div>
              <h2 className="font-semibold text-neutral-900 text-sm">AI Content Wizard</h2>
              <p className="text-xs text-neutral-500 mt-1">
                {inProgressCount} in progress · {reviewCount} awaiting review. Create blog articles, social posts, or packages.
              </p>
            </div>
            <button
              onClick={() => navigate({ view: "content", section: "create" })}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 transition cursor-pointer"
            >
              <span>Start Creating</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium px-2 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200">
                Publish & Schedule
              </span>
              <CalendarClock className="w-4 h-4 text-purple-600" />
            </div>
            <div>
              <h2 className="font-semibold text-neutral-900 text-sm">Publishing Queue</h2>
              <p className="text-xs text-neutral-500 mt-1">
                {scheduledCount} scheduled · {publishedCount} published{failureCount > 0 ? ` · ${failureCount} failed` : ""}.
              </p>
            </div>
            <button
              onClick={() => navigate({ view: "content", section: "publish" })}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-white border border-neutral-300 text-neutral-800 text-xs font-medium hover:bg-neutral-50 transition cursor-pointer"
            >
              <span>Open Publish</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                Brand & Growth
              </span>
              {growthRecsCount > 0 ? (
                <TrendingUp className="w-4 h-4 text-blue-600" />
              ) : (
                <BookOpen className="w-4 h-4 text-blue-600" />
              )}
            </div>
            <div>
              <h2 className="font-semibold text-neutral-900 text-sm">Brand Brain & Growth</h2>
              <p className="text-xs text-neutral-500 mt-1">
                {currentWebsite?.domain
                  ? `Website: ${currentWebsite.domain}. ${growthRecsCount} growth recommendations ready.`
                  : "Configure Brand Brain knowledge and connect GSC/GA4 in Growth."}
              </p>
            </div>
            <button
              onClick={() => navigate({ view: "brand-brain", section: "profile" })}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-white border border-neutral-300 text-neutral-800 text-xs font-medium hover:bg-neutral-50 transition cursor-pointer"
            >
              <span>Open Brand Brain</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Interactive Closed-Loop System Architecture & Engine Logic Map */}
      <SystemArchitectureDiagram />
    </div>
  );
}
