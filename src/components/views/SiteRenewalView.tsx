import { useState, useEffect, useCallback } from "react";
import {
  RefreshCw,
  Globe,
  Sparkles,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Plus,
  Lock,
  Loader2,
  TrendingDown,
  DollarSign,
  BookOpen,
} from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { supabase } from "../../lib/supabase/client.ts";
import { ActionCostBadge, ExecutionTelemetry } from "../common/ActionCostBadge.tsx";
import { PageTutorial } from "../common/PageTutorial.tsx";

interface ConnectedSite {
  id: string;
  name: string;
  siteUrl: string;
  status: string;
  canAutoUpdateRemote: boolean;
}

interface GoogleUpdateItem {
  title: string;
  url: string;
  publishedAt: string;
  summary: string;
  rankingTakeaway: string;
}

interface ScannedArticle {
  remotePostId: number | null;
  title: string;
  url: string;
  slug: string;
  lastModified: string;
  ageDays: number;
  wordCount: number;
  hasDirectAnswer: boolean;
  hasTableOrList: boolean;
  decayScore: number;
  scores?: {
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

interface OverallSiteSummary {
  avgSeo: number;
  avgGeo: number;
  avgSerp: number;
  avgAiReadiness: number;
  avgTechnical: number;
  outdatedCount: number;
  missingDirectAnswerCount: number;
  thinContentCount: number;
  criteria: string[];
}

interface RenewalResultRow {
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
}

async function getAuthHeaders(isLiveSupabase: boolean): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (isLiveSupabase) {
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) {
      headers.Authorization = `Bearer ${data.session.access_token}`;
    }
  } else {
    headers.Authorization = "Bearer demo-token";
  }
  return headers;
}

export function SiteRenewalView({ embedded = false }: { embedded?: boolean } = {}) {
  const { currentBrand, currentOrg, isLiveSupabase, navigate } = useApp();
  const brandId = currentBrand?.id || "";

  const [connectedSites, setConnectedSites] = useState<ConnectedSite[]>([]);
  const [brandWebsites, setBrandWebsites] = useState<Array<{ id: string; domain: string; status: string }>>([]);
  const [googleUpdates, setGoogleUpdates] = useState<GoogleUpdateItem[]>([]);
  const [googleSource, setGoogleSource] = useState<string>("");
  const [estimatedPerArticle, setEstimatedPerArticle] = useState<number>(0.0045);
  const [overallSummary, setOverallSummary] = useState<OverallSiteSummary | null>(null);
  const [sendingToStudioUrl, setSendingToStudioUrl] = useState<string | null>(null);

  // Target selection / quick add old website
  const [selectedIntegrationId, setSelectedIntegrationId] = useState<string>("");
  const [manualWebsiteUrl, setManualWebsiteUrl] = useState<string>("");
  const [showAddOldSite, setShowAddOldSite] = useState(false);
  const [newWpName, setNewWpName] = useState("");
  const [newWpUrl, setNewWpUrl] = useState("");
  const [newWpUser, setNewWpUser] = useState("");
  const [newWpPass, setNewWpPass] = useState("");
  const [savingWp, setSavingWp] = useState(false);

  // Scan state
  const [scanning, setScanning] = useState(false);
  const [candidates, setCandidates] = useState<ScannedArticle[]>([]);
  const [canAutoUpdateRemote, setCanAutoUpdateRemote] = useState(false);
  const [scanTelemetry, setScanTelemetry] = useState<ExecutionTelemetry | null>(null);
  const [selectedPostIds, setSelectedPostIds] = useState<number[]>([]);
  const [publishMode, setPublishMode] = useState<"publish" | "draft">("publish");

  // Renewal bot state
  const [renewing, setRenewing] = useState(false);
  const [renewalResults, setRenewalResults] = useState<RenewalResultRow[]>([]);
  const [lastBatchCostUsd, setLastBatchCostUsd] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const loadSources = useCallback(async () => {
    if (!brandId) return;
    try {
      const headers = await getAuthHeaders(isLiveSupabase);
      const res = await fetch(`/api/site-renewal/${brandId}/sources`, { headers });
      if (res.ok) {
        const data = await res.json();
        const sites: ConnectedSite[] = Array.isArray(data.connectedSites) ? data.connectedSites : [];
        setConnectedSites(sites);
        setBrandWebsites(Array.isArray(data.brandWebsites) ? data.brandWebsites : []);
        if (sites.length > 0 && !selectedIntegrationId) {
          setSelectedIntegrationId(sites[0].id);
        } else if (sites.length === 0 && data.brandWebsites?.[0]?.domain && !manualWebsiteUrl) {
          setManualWebsiteUrl(data.brandWebsites[0].domain);
        }
        if (data.googleUpdates?.updates) {
          setGoogleUpdates(data.googleUpdates.updates);
          setGoogleSource(data.googleUpdates.source || "");
        }
        if (typeof data.pricing?.estimatedCostPerArticleUsd === "number") {
          setEstimatedPerArticle(data.pricing.estimatedCostPerArticleUsd);
        }
      }
    } catch {
      // non-fatal
    }
  }, [brandId, isLiveSupabase, selectedIntegrationId, manualWebsiteUrl]);

  useEffect(() => {
    loadSources();
  }, [loadSources]);

  const handleConnectOldWebsite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brandId || !newWpUrl.trim() || !newWpUser.trim() || !newWpPass.trim()) return;
    setSavingWp(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders(isLiveSupabase);
      const res = await fetch(`/api/publishing/${brandId}/integrations/wordpress`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: newWpName.trim() || newWpUrl.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, ""),
          endpointUrl: newWpUrl.trim(),
          username: newWpUser.trim(),
          appPassword: newWpPass.trim(),
          organizationId: currentOrg?.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to connect website");
      setNewWpName("");
      setNewWpUrl("");
      setNewWpUser("");
      setNewWpPass("");
      setShowAddOldSite(false);
      if (data.integration?.id) setSelectedIntegrationId(data.integration.id);
      setFeedback({ type: "success", text: `Connected "${data.integration?.name || "Website"}" for automated bot renewal.` });
      await loadSources();
    } catch (err: unknown) {
      setFeedback({ type: "error", text: (err as Error).message });
    } finally {
      setSavingWp(false);
    }
  };

  const handleScanWebsite = async () => {
    if (!brandId) return;
    if (!selectedIntegrationId && !manualWebsiteUrl.trim()) {
      setFeedback({ type: "error", text: "Select a connected website or enter an old website URL to scan." });
      return;
    }
    setScanning(true);
    setFeedback(null);
    setRenewalResults([]);
    setLastBatchCostUsd(null);
    try {
      const headers = await getAuthHeaders(isLiveSupabase);
      const res = await fetch(`/api/site-renewal/${brandId}/scan`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          integrationId: selectedIntegrationId || undefined,
          websiteUrl: selectedIntegrationId ? undefined : manualWebsiteUrl.trim(),
          maxPosts: 15,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Website scan failed");
      const list: ScannedArticle[] = Array.isArray(data.candidates) ? data.candidates : [];
      setCandidates(list);
      setOverallSummary(data.overallSummary ?? null);
      setCanAutoUpdateRemote(Boolean(data.canAutoUpdateRemote));
      setSelectedPostIds(
        list
          .filter((c) => c.remotePostId !== null && c.decayScore >= 50)
          .slice(0, 5)
          .map((c) => c.remotePostId as number)
      );
      if (data.executionTelemetry) setScanTelemetry(data.executionTelemetry);
      setFeedback({
        type: "success",
        text: `Scanned ${list.length} existing articles directly from ${data.websiteUrl}. Select posts below to auto-renew directly on your website.`,
      });
    } catch (err: unknown) {
      setFeedback({ type: "error", text: (err as Error).message });
    } finally {
      setScanning(false);
    }
  };

  const handleRenewPosts = async (postIdsToRenew: number[]) => {
    if (!brandId || !selectedIntegrationId || postIdsToRenew.length === 0) {
      setFeedback({
        type: "error",
        text: "Connect this website with WordPress credentials so the bot can log in and update articles directly.",
      });
      return;
    }
    setRenewing(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders(isLiveSupabase);
      const res = await fetch(`/api/site-renewal/${brandId}/renew`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          integrationId: selectedIntegrationId,
          postIds: postIdsToRenew,
          publishMode,
          costMode: "economy_within_budget",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Automated renewal failed");
      const rows: RenewalResultRow[] = Array.isArray(data.results) ? data.results : [];
      setRenewalResults(rows);
      setLastBatchCostUsd(typeof data.totalActualCostUsd === "number" ? data.totalActualCostUsd : 0);
      setFeedback({
        type: data.updatedCount > 0 ? "success" : "error",
        text:
          data.updatedCount > 0
            ? `Bot renewed & updated ${data.updatedCount} article(s) directly on your live website! Total actual AI cost: $${Number(data.totalActualCostUsd || 0).toFixed(5)}.`
            : `Renewal encountered errors (${rows[0]?.error || "Check WordPress credentials"}).`,
      });
    } catch (err: unknown) {
      setFeedback({ type: "error", text: (err as Error).message });
    } finally {
      setRenewing(false);
    }
  };

  const togglePostSelection = (postId: number) => {
    setSelectedPostIds((prev) =>
      prev.includes(postId) ? prev.filter((id) => id !== postId) : [...prev, postId]
    );
  };

  const handleSendToContentStudio = async (art: ScannedArticle) => {
    if (!brandId) return;
    setSendingToStudioUrl(art.url);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders(isLiveSupabase);
      const checklistSummary = `Growth Renewal Checklist for "${art.title}" (${art.url}): ${art.issues.join(" | ")}. Apply Direct Answer at start + latest Google Search Central Blog updates.`;
      const res = await fetch(`/api/workflow/discovery/${brandId}/manual`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sourceUrl: art.url,
          title: `Refresh: ${art.title}`,
          notes: checklistSummary,
          contentType: "blog_article",
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Could not send checklist to Content Studio");
      }
      setFeedback({
        type: "success",
        text: `Sent "${art.title}" + its SEO/GEO/SERP renewal checklist straight into Content Studio → Ideas & Pipeline!`,
      });
    } catch (err: unknown) {
      setFeedback({ type: "error", text: (err as Error).message });
    } finally {
      setSendingToStudioUrl(null);
    }
  };

  const selectedEstimatedCost = Number((selectedPostIds.length * estimatedPerArticle).toFixed(4));

  return (
    <div id="site-renewal-view" className={embedded ? "space-y-5" : "p-4 sm:p-8 max-w-6xl mx-auto space-y-6"}>
      {!embedded && (
        <PageTutorial
          pageKey="site-renewal"
          title="Site Renewal: Auto-Detect & Update Outdated Website Content"
          subtitle="Connect your existing website — our bot scans old non-ranking posts and updates them directly in place."
          steps={[
            {
              title: "Select or Connect Your Old Website",
              description: "Pick any website already connected in Integrations / Brand Brain, or connect an existing WordPress site here.",
              targetSelector: "[data-tour='renewal-site-selector']",
            },
            {
              title: "Scan for Outdated & Non-Ranking Posts",
              description: "OmniRank fetches live articles directly from your site (no uploads needed) and checks age, Google Search metrics, and Direct Answer readiness.",
              targetSelector: "[data-tour='renewal-scan-btn']",
            },
            {
              title: "Auto-Renew Directly on Your Website",
              description: "Review the upfront per-article cost, then let the bot rewrite & push updated posts live with latest Google Search Central Blog rules.",
              targetSelector: "[data-tour='renewal-google-updates']",
            },
          ]}
        />
      )}

      {/* Header + Transparent Pricing Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          {!embedded && (
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-700">
              <RefreshCw className="w-4 h-4" />
              <span>Site Renewal Bot</span>
            </div>
          )}
          <h2 className={embedded ? "text-base sm:text-lg font-bold text-stone-900" : "text-xl sm:text-2xl font-bold text-stone-900 tracking-tight"}>
            Existing Website Content Audit &amp; Automated Renewal Loop
          </h2>
          <p className="text-xs text-stone-500">
            Select your already-integrated website below. Growth fetches your published articles live (no uploads), audits every post across <b>SEO, GEO, SERP, AI Overview &amp; Technical</b> criteria against the latest Google Search Central Blog updates, and lets you <b>Auto-Renew in Bulk/1-by-1</b> or <b>Send Checklists back to Content Studio</b>.
          </p>
        </div>
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs shrink-0 space-y-0.5">
          <div className="font-bold text-emerald-900 flex items-center gap-1.5">
            <DollarSign className="w-3.5 h-3.5 text-emerald-600" />
            <span>Transparent Renewal Cost</span>
          </div>
          <div className="text-[11px] text-emerald-800">
            Site Scan: <b>$0.0000</b> · Renewal Bot: <b>~${estimatedPerArticle.toFixed(4)} / article</b>
          </div>
        </div>
      </div>

      {/* Live Google Search Central Blog Updates Strip */}
      {googleUpdates.length > 0 && (
        <div
          data-tour="renewal-google-updates"
          className="p-4 rounded-2xl bg-gradient-to-r from-indigo-50/80 via-white to-sky-50/70 border border-indigo-200/80 space-y-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-indigo-950">
              <BookOpen className="w-4 h-4 text-indigo-600" />
              <span>Auto-Evolving Google Search Central Blog Rules ({googleSource === "live_google_search_blog" ? "Live Feed" : "Official Links"})</span>
            </div>
            <a
              href="https://developers.google.com/search/blog"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 hover:underline"
            >
              <span>Open Google Search Central Blog</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {googleUpdates.slice(0, 3).map((u, idx) => (
              <a
                key={idx}
                href={u.url}
                target="_blank"
                rel="noopener noreferrer"
                className="p-2.5 rounded-xl bg-white border border-indigo-100 hover:border-indigo-300 transition space-y-1 block"
              >
                <div className="flex items-center justify-between gap-1 text-[10px] text-indigo-600 font-semibold">
                  <span>{u.publishedAt}</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </div>
                <div className="font-semibold text-stone-900 line-clamp-1">{u.title}</div>
                <p className="text-[11px] text-stone-500 line-clamp-2">{u.rankingTakeaway}</p>
              </a>
            ))}
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs font-medium flex items-start gap-2 ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
          )}
          <span className="break-words">{feedback.text}</span>
        </div>
      )}

      {/* Website Selector + Quick Connect Old Website */}
      <div
        data-tour="renewal-site-selector"
        className="p-5 rounded-2xl bg-white border border-stone-200 shadow-xs space-y-4 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-stone-900 flex items-center gap-2">
              <Globe className="w-4 h-4 text-indigo-600" />
              <span>Select Existing Website to Audit &amp; Renew</span>
            </h2>
            <p className="text-[11px] text-stone-500">
              Automatically pulls websites added in Integrations &amp; Brand Brain, or connect another old WordPress website right here.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAddOldSite((v) => !v)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 font-semibold hover:bg-indigo-100 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{showAddOldSite ? "Close Form" : "Connect Old Website"}</span>
            </button>
            <button
              type="button"
              onClick={() => navigate({ view: "integrations" })}
              className="text-indigo-700 hover:underline font-semibold cursor-pointer"
            >
              Integrations →
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <div className="space-y-1 min-w-0">
            <label className="font-semibold text-stone-700 block">
              Integrated Websites ({connectedSites.length + brandWebsites.length})
            </label>
            <select
              value={selectedIntegrationId ? `wp:${selectedIntegrationId}` : manualWebsiteUrl ? `url:${manualWebsiteUrl}` : ""}
              onChange={(e) => {
                const val = e.target.value;
                if (val.startsWith("wp:")) {
                  setSelectedIntegrationId(val.slice(3));
                  setManualWebsiteUrl("");
                } else if (val.startsWith("url:")) {
                  setSelectedIntegrationId("");
                  setManualWebsiteUrl(val.slice(4));
                } else {
                  setSelectedIntegrationId("");
                }
              }}
              className="w-full px-3 py-2 border border-stone-300 rounded-xl bg-white text-stone-800 font-medium"
            >
              <option value="">-- Select integrated website or type URL --</option>
              {connectedSites.map((s) => (
                <option key={s.id} value={`wp:${s.id}`}>
                  [WordPress Auto-Update] {s.name} ({s.siteUrl})
                </option>
              ))}
              {brandWebsites.map((w) => (
                <option key={w.id} value={`url:${w.domain}`}>
                  [Brand Website Scan] {w.domain}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1 min-w-0">
            <label className="font-semibold text-stone-700 block">Or Enter Any Old Website URL to Scan</label>
            <input
              type="text"
              value={manualWebsiteUrl}
              onChange={(e) => {
                setManualWebsiteUrl(e.target.value);
                if (e.target.value.trim()) setSelectedIntegrationId("");
              }}
              placeholder={brandWebsites[0]?.domain ? `https://${brandWebsites[0].domain}` : "https://old-website.com"}
              className="w-full px-3 py-2 border border-stone-300 rounded-xl"
            />
          </div>

          <div>
            <button
              type="button"
              data-tour="renewal-scan-btn"
              onClick={handleScanWebsite}
              disabled={scanning || (!selectedIntegrationId && !manualWebsiteUrl.trim())}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
              <span>{scanning ? "Scanning Live Website…" : "Scan Website for Old Content ($0.00)"}</span>
            </button>
          </div>
        </div>

        <ActionCostBadge telemetry={scanTelemetry} label="Last Scan" />

        {showAddOldSite && (
          <form
            onSubmit={handleConnectOldWebsite}
            className="p-4 rounded-xl bg-stone-50 border border-stone-200 space-y-3"
          >
            <div className="font-semibold text-stone-900 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-indigo-600" />
              <span>Connect Old WordPress Website for Automated Bot Renewal</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2.5">
              <input
                type="text"
                value={newWpName}
                onChange={(e) => setNewWpName(e.target.value)}
                placeholder="Label (e.g. Old Company Blog)"
                className="px-3 py-2 border border-stone-300 rounded-lg bg-white"
              />
              <input
                type="text"
                value={newWpUrl}
                onChange={(e) => setNewWpUrl(e.target.value)}
                placeholder="https://your-old-site.com"
                required
                className="px-3 py-2 border border-stone-300 rounded-lg bg-white"
              />
              <input
                type="text"
                value={newWpUser}
                onChange={(e) => setNewWpUser(e.target.value)}
                placeholder="WordPress Username"
                required
                className="px-3 py-2 border border-stone-300 rounded-lg bg-white"
              />
              <input
                type="password"
                value={newWpPass}
                onChange={(e) => setNewWpPass(e.target.value)}
                placeholder="Application Password"
                required
                className="px-3 py-2 border border-stone-300 rounded-lg bg-white"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingWp}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                {savingWp ? "Saving Encrypted Connection…" : "Save & Enable Auto-Renewal Bot"}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Overall Website Health Summary + Explicit 6-Point Detection Criteria */}
      {overallSummary && (
        <div className="p-4 rounded-2xl bg-white border border-indigo-200/80 shadow-xs space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-stone-900">
              Overall Website Content Health Summary ({candidates.length} Published Articles Analyzed)
            </h3>
            <span className="text-[11px] text-stone-500">
              Outdated (&gt;90d): <b>{overallSummary.outdatedCount}</b> · Missing Direct Answer: <b>{overallSummary.missingDirectAnswerCount}</b> · Thin (&lt;900w): <b>{overallSummary.thinContentCount}</b>
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-center">
            {[
              { label: "Avg SEO", score: overallSummary.avgSeo },
              { label: "Avg GEO", score: overallSummary.avgGeo },
              { label: "Avg SERP", score: overallSummary.avgSerp },
              { label: "AI Overview", score: overallSummary.avgAiReadiness },
              { label: "Technical", score: overallSummary.avgTechnical },
            ].map((m) => (
              <div key={m.label} className="p-2.5 rounded-xl bg-stone-50 border border-stone-200">
                <div className="text-[10px] font-semibold text-stone-500">{m.label}</div>
                <div className="text-lg font-bold text-stone-900 tabular-nums mt-0.5">{m.score}/100</div>
              </div>
            ))}
          </div>
          <div className="p-3 rounded-xl bg-indigo-50/50 border border-indigo-100 space-y-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-800">
              How OmniRank Classifies Content as Old or Decaying (Transparent Criteria):
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-1 text-[11px] text-stone-700">
              {overallSummary.criteria.map((c, idx) => (
                <div key={idx}>• {c}</div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Detected Old & Non-Ranking Articles List */}
      {candidates.length > 0 && (
        <div className="p-5 rounded-2xl bg-white border border-stone-200 shadow-xs space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-stone-100">
            <div>
              <h3 className="text-sm font-bold text-stone-900 flex items-center gap-2">
                <TrendingDown className="w-4 h-4 text-amber-600" />
                <span>Detected Outdated &amp; Low-Ranking Articles ({candidates.length})</span>
              </h3>
              <p className="text-[11px] text-stone-500">
                Selected: <b>{selectedPostIds.length}</b> article(s) · Estimated Renewal Cost: <b>~${selectedEstimatedCost.toFixed(4)}</b> (max 5 per batch)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={publishMode}
                onChange={(e) => setPublishMode(e.target.value as "publish" | "draft")}
                className="px-2.5 py-1.5 border border-stone-300 rounded-lg bg-white font-medium"
              >
                <option value="publish">Update Live Post Directly</option>
                <option value="draft">Save Renewed Post as WP Draft</option>
              </select>
              <button
                type="button"
                onClick={() => handleRenewPosts(selectedPostIds)}
                disabled={renewing || !canAutoUpdateRemote || selectedPostIds.length === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                {renewing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>
                  {renewing
                    ? "Bot Renewing Live Articles…"
                    : `Auto-Renew Selected (${selectedPostIds.length}) · ~$${selectedEstimatedCost.toFixed(4)}`}
                </span>
              </button>
            </div>
          </div>

          {!canAutoUpdateRemote && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
              You scanned a public URL without credentials. To let the bot automatically open and update these articles directly on your site, click <b>Connect Old Website</b> above with your WordPress Application Password.
            </div>
          )}

          <div className="space-y-2.5">
            {candidates.map((art) => {
              const isChecked = art.remotePostId !== null && selectedPostIds.includes(art.remotePostId);
              const badgeColor =
                art.decayScore >= 70
                  ? "bg-rose-100 text-rose-800 border-rose-200"
                  : art.decayScore >= 45
                    ? "bg-amber-100 text-amber-800 border-amber-200"
                    : "bg-sky-100 text-sky-800 border-sky-200";
              return (
                <div
                  key={`${art.remotePostId ?? art.url}`}
                  className={`p-3.5 rounded-xl border transition flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    isChecked ? "bg-indigo-50/40 border-indigo-300" : "bg-stone-50/60 border-stone-200"
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    {art.remotePostId !== null && (
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => togglePostSelection(art.remotePostId as number)}
                        className="mt-1 cursor-pointer"
                      />
                    )}
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={art.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-bold text-stone-900 hover:text-indigo-700 inline-flex items-center gap-1"
                        >
                          <span>{art.title}</span>
                          <ExternalLink className="w-3 h-3 shrink-0 text-stone-400" />
                        </a>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${badgeColor}`}>
                          Renewal Urgency: {art.decayScore}/100
                        </span>
                      </div>
                      <div className="text-[11px] text-stone-500 flex flex-wrap gap-x-3 gap-y-0.5">
                        <span>Last updated: {new Date(art.lastModified).toLocaleDateString()} ({art.ageDays}d ago)</span>
                        <span>{art.wordCount} words</span>
                        <span>Est. Renewal Cost: <b>~${art.estimatedCostUsd.toFixed(4)}</b></span>
                        {art.gscMetrics && (
                          <span>
                            GSC: {art.gscMetrics.impressions} impr · {art.gscMetrics.clicks} clicks · Pos #{art.gscMetrics.avgPosition.toFixed(1)}
                          </span>
                        )}
                      </div>
                      {art.scores && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5 text-[10px] font-semibold">
                          <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200">SEO {art.scores.seo}</span>
                          <span className="px-1.5 py-0.5 rounded bg-purple-50 text-purple-800 border border-purple-200">GEO {art.scores.geo}</span>
                          <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200">SERP {art.scores.serp}</span>
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">AI {art.scores.aiReadiness}</span>
                          <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 border border-stone-200">Tech {art.scores.technical}</span>
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {art.issues.map((iss, idx) => (
                          <span
                            key={idx}
                            className="px-2 py-0.5 rounded-md bg-white border border-stone-200 text-[10px] text-stone-700"
                          >
                            • {iss}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap sm:flex-col gap-1.5 shrink-0">
                    {art.remotePostId !== null && canAutoUpdateRemote && (
                      <button
                        type="button"
                        disabled={renewing}
                        onClick={() => handleRenewPosts([art.remotePostId as number])}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                      >
                        Auto-Renew (~${art.estimatedCostUsd.toFixed(4)})
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={sendingToStudioUrl === art.url}
                      onClick={() => handleSendToContentStudio(art)}
                      className="px-3 py-1.5 rounded-lg border border-indigo-200 bg-white text-indigo-700 font-semibold hover:bg-indigo-50 disabled:opacity-50 cursor-pointer"
                    >
                      {sendingToStudioUrl === art.url ? "Sending…" : "Send Checklist to Content →"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Live Renewal Results with Exact Model & Cost Per Article */}
      {renewalResults.length > 0 && (
        <div className="p-5 rounded-2xl bg-emerald-50/50 border-2 border-emerald-200 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-emerald-950">
              Bot Renewal Completed — Live Website Updated
            </h3>
            {lastBatchCostUsd !== null && (
              <span className="px-2.5 py-1 rounded-full bg-white border border-emerald-300 font-bold text-emerald-800 tabular-nums">
                Total Actual Cost: ${lastBatchCostUsd.toFixed(5)}
              </span>
            )}
          </div>
          <div className="space-y-2">
            {renewalResults.map((r) => (
              <div
                key={r.postId}
                className="p-3 rounded-xl bg-white border border-emerald-200 flex flex-col gap-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <a
                    href={r.remoteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold text-stone-900 hover:text-indigo-700 inline-flex items-center gap-1"
                  >
                    <span>{r.title}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      r.status === "updated"
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-rose-100 text-rose-800"
                    }`}
                  >
                    {r.status === "updated"
                      ? `Updated Live (${r.wordsBefore} → ${r.wordsAfter} words)`
                      : `Failed: ${r.error}`}
                  </span>
                </div>
                {r.status === "updated" && (
                  <ActionCostBadge
                    label="Renewal Bot"
                    telemetry={{
                      engine: "openrouter_ai",
                      model: r.modelUsed,
                      costUsd: r.costUsd,
                      tokens: r.tokens,
                    }}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
