import { useState, useEffect, useCallback, useMemo } from "react";
import {
  TrendingUp,
  Search,
  BarChart3,
  Activity,
  Link2,
  RefreshCw,
  AlertCircle,
  ArrowRight,
  Sparkles,
  CheckCircle2,
} from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { supabase } from "../../lib/supabase/client.ts";
import { PageTutorial } from "../common/PageTutorial.tsx";
import { SiteRenewalView } from "./SiteRenewalView.tsx";
import { createOmniRankApiClient } from "../../lib/api-client.ts";

interface GrowthSummaryResponse {
  googleOAuthConfigured: boolean;
  connectionState?: string;
  connection: {
    status: string;
    gsc_site_url?: string;
    ga4_property_id?: string;
    ga4_web_stream_url?: string;
    gsc_connected?: boolean;
    ga4_connected?: boolean;
    last_synced_at?: string;
    last_error?: string;
  } | null;
  totals: {
    impressions: number;
    clicks: number;
    avgCtr: number;
    sessions: number;
    conversions: number;
  };
  topQueries: Array<{
    query: string;
    page_url: string;
    impressions: number;
    clicks: number;
    ctr: number;
    avg_position: number;
  }>;
  recommendations: Array<{
    id: string;
    recommendation_type: string;
    title: string;
    rationale: string;
    priority_score: number;
    status: string;
  }>;
}

export function GrowthView() {
  const { currentBrand, isLiveSupabase, navigate, navState } = useApp();
  const [growthTab, setGrowthTab] = useState<"metrics" | "renewal">(
    navState.section === "renewal" ? "renewal" : "metrics"
  );
  useEffect(() => {
    if (navState.section === "renewal") setGrowthTab("renewal");
  }, [navState.section]);

  const brandId =
    currentBrand?.id && currentBrand.id !== "00000000-0000-0000-0000-000000000000" ? currentBrand.id : "";

  const [data, setData] = useState<GrowthSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [discoveredGscSites, setDiscoveredGscSites] = useState<Array<{ siteUrl: string; permissionLevel: string }>>([]);
  const [discoveredGa4Props, setDiscoveredGa4Props] = useState<Array<{ propertyId: string; displayName: string; webStreamUrl?: string | null }>>([]);
  const [selectedGscSite, setSelectedGscSite] = useState("");
  const [selectedGa4Prop, setSelectedGa4Prop] = useState("");
  const [showPropertyPicker, setShowPropertyPicker] = useState(false);

  const getHeaders = useCallback(async () => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData.session?.access_token) {
        headers.Authorization = `Bearer ${sessionData.session.access_token}`;
      }
    } else {
      headers.Authorization = "Bearer demo-token";
    }
    return headers;
  }, [isLiveSupabase]);

  const apiClient = useMemo(
    () =>
      createOmniRankApiClient({
        getAccessToken: async () => {
          if (!isLiveSupabase) return "demo-token";
          const { data: sessionData } = await supabase.auth.getSession();
          return sessionData.session?.access_token ?? null;
        },
      }),
    [isLiveSupabase]
  );

  const loadSummary = useCallback(async () => {
    if (!brandId) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const { data: summary, error, response } = await apiClient.GET("/api/growth/{brandId}/summary", {
        params: { path: { brandId } },
      });
      if (error || !summary) {
        const errMsg = (error as { error?: string } | undefined)?.error;
        throw new Error(errMsg || `Failed to load Growth Brain (${response.status})`);
      }
      setData(summary as unknown as GrowthSummaryResponse);
    } catch (e: unknown) {
      setErrorMessage((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [brandId, apiClient]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  const handleConnectGoogle = async (services: Array<"gsc" | "ga4"> = ["gsc", "ga4"]) => {
    if (!brandId) return;
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const { data: payload, error } = await apiClient.POST("/api/growth/{brandId}/oauth/start", {
        params: { path: { brandId } },
        body: { services },
      });
      if (error || !payload) {
        const errMsg = (error as { error?: string } | undefined)?.error;
        throw new Error(errMsg || "Google OAuth is not configured yet.");
      }
      if (payload.authUrl) {
        window.location.href = payload.authUrl;
      }
    } catch (e: unknown) {
      setErrorMessage((e as Error).message);
    }
  };

  const handleLoadProperties = async () => {
    if (!brandId) return;
    setErrorMessage(null);
    setLoading(true);
    try {
      const res = await fetch(`/api/growth/${brandId}/properties`, { headers: await getHeaders() });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to discover authorized Google properties.");
      setDiscoveredGscSites(payload.gscSites ?? []);
      setDiscoveredGa4Props(payload.ga4Properties ?? []);
      setSelectedGscSite(data?.connection?.gsc_site_url ?? payload.gscSites?.[0]?.siteUrl ?? "");
      setSelectedGa4Prop(data?.connection?.ga4_property_id ?? payload.ga4Properties?.[0]?.propertyId ?? "");
      setShowPropertyPicker(true);
    } catch (e: unknown) {
      setErrorMessage((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleSaveProperties = async () => {
    if (!brandId) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setLoading(true);
    try {
      const matchedGa4 = discoveredGa4Props.find((p) => p.propertyId === selectedGa4Prop);
      const res = await fetch(`/api/growth/${brandId}/properties`, {
        method: "POST",
        headers: await getHeaders(),
        body: JSON.stringify({
          gscSiteUrl: selectedGscSite || undefined,
          ga4PropertyId: selectedGa4Prop || undefined,
          ga4WebStreamUrl: matchedGa4?.webStreamUrl || undefined,
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to save property selection.");
      setShowPropertyPicker(false);
      setStatusMessage("Authorized Google properties saved for this brand.");
      await loadSummary();
    } catch (e: unknown) {
      setErrorMessage((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleConvertRecommendation = async (recId: string) => {
    if (!brandId) return;
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/growth/${brandId}/recommendations/${recId}/convert`, {
        method: "POST",
        headers: await getHeaders(),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Conversion failed");
      setStatusMessage("Recommendation sent to Content → Ideas & Pipeline.");
      loadSummary();
    } catch (e: unknown) {
      setErrorMessage((e as Error).message);
    }
  };

  const handleSyncNow = async () => {
    if (!brandId) return;
    setLoading(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/growth/${brandId}/sync`, {
        method: "POST",
        headers: await getHeaders(),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Sync failed");
      setStatusMessage(
        `Synced ${payload.gscRowsSynced ?? 0} GSC rows and ${payload.ga4RowsSynced ?? 0} GA4 rows (${payload.recommendationsCreated ?? 0} recommendations).`
      );
      await loadSummary();
    } catch (e: unknown) {
      setErrorMessage((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleDisconnectGoogle = async () => {
    if (!brandId) return;
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/growth/${brandId}/disconnect`, {
        method: "POST",
        headers: await getHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Disconnect failed");
      }
      setStatusMessage("Disconnected Google Search Console & GA4 and purged stored tokens.");
      await loadSummary();
    } catch (e: unknown) {
      setErrorMessage((e as Error).message);
    }
  };

  const isConnected = data?.connection?.status === "connected";

  return (
    <div id="growth-view" className="p-8 max-w-6xl mx-auto space-y-6">
      <PageTutorial
        pageKey="growth"
        title="Growth Brain: Measure Rankings, Traffic & Next Content Wins"
        subtitle="Close the growth loop by turning real search & engagement metrics into new content ideas."
        steps={[
          {
            title: "Connect Google Account",
            description: "Click 'Connect GSC & GA4' to authorize Search Console and Google Analytics 4 for this brand.",
            targetSelector: "[data-tour='growth-connect-btn']",
          },
          {
            title: "Select Brand Properties & Sync",
            description: "Pick your verified website property and click 'Sync Now' to pull clicks, impressions, and sessions.",
            targetSelector: "[data-tour='growth-actions-bar']",
          },
          {
            title: "Send Wins to Pipeline",
            description: "Convert data-backed refresh or expansion recommendations into Pipeline cards in 1 click.",
            targetSelector: "#nav-item-content",
          },
        ]}
      />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-600">
            <TrendingUp className="w-4 h-4" />
            <span>Growth Brain</span>
          </div>
          <h1 className="text-2xl font-bold text-neutral-900 tracking-tight">What is working?</h1>
          <p className="text-sm text-neutral-500">
            Real Google Search Console & GA4 metrics persisted per brand, feeding actionable recommendations back into Ideas & Pipeline.
          </p>
        </div>
        <div data-tour="growth-actions-bar" className="flex flex-wrap items-center gap-2">
          {isConnected && (
            <>
              <button
                onClick={handleSyncNow}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-xs font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                <span>Sync Now</span>
              </button>
              <button
                onClick={handleDisconnectGoogle}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 text-xs font-medium text-rose-700 hover:bg-rose-100 cursor-pointer"
              >
                <span>Disconnect</span>
              </button>
            </>
          )}
          {(isConnected || data?.connection?.status === "property_selection_required") && (
            <button
              onClick={handleLoadProperties}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 cursor-pointer"
            >
              <span>Select Properties</span>
            </button>
          )}
          <button
            onClick={() => handleConnectGoogle(["gsc"])}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 cursor-pointer whitespace-nowrap"
          >
            <span>GSC Only</span>
          </button>
          <button
            onClick={() => handleConnectGoogle(["ga4"])}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 cursor-pointer whitespace-nowrap"
          >
            <span>GA4 Only</span>
          </button>
          <button
            data-tour="growth-connect-btn"
            onClick={() => handleConnectGoogle(["gsc", "ga4"])}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 transition cursor-pointer whitespace-nowrap"
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span>{isConnected ? "Reconnect GSC / GA4" : "Connect GSC & GA4"}</span>
          </button>
        </div>
      </div>

      {/* Unified Growth Switcher: Live Search Metrics vs Existing Content Audit & Renewal */}
      <div className="flex flex-wrap items-center gap-2 border-b border-stone-200 pb-3 text-xs">
        <button
          type="button"
          onClick={() => {
            setGrowthTab("metrics");
            navigate({ view: "growth", section: undefined });
          }}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-semibold transition cursor-pointer ${
            growthTab === "metrics"
              ? "bg-indigo-600 text-white shadow-xs"
              : "bg-white border border-stone-200 text-stone-600 hover:bg-stone-50"
          }`}
        >
          <TrendingUp className="w-3.5 h-3.5" />
          <span>Performance &amp; Insights (GSC / GA4)</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setGrowthTab("renewal");
            navigate({ view: "growth", section: "renewal" });
          }}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-semibold transition cursor-pointer ${
            growthTab === "renewal"
              ? "bg-indigo-600 text-white shadow-xs"
              : "bg-white border border-stone-200 text-stone-600 hover:bg-stone-50"
          }`}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Existing Content Audit &amp; Renewal</span>
        </button>
      </div>

      {growthTab === "renewal" ? (
        <SiteRenewalView embedded />
      ) : (
      <>

      {statusMessage && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4" />
            {statusMessage}
          </span>
          <button
            onClick={() => navigate({ view: "content", section: "pipeline" })}
            className="font-semibold underline cursor-pointer"
          >
            View Pipeline
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {showPropertyPicker && (
        <div className="p-5 rounded-xl bg-white border border-indigo-200 shadow-xs space-y-3 text-xs">
          <div className="font-semibold text-neutral-900">Select Authorized Google Properties for This Brand</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-neutral-600 font-medium">Search Console Property (Optional)</span>
              <select
                value={selectedGscSite}
                onChange={(e) => setSelectedGscSite(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-neutral-200 bg-white"
              >
                <option value="">None (Skip GSC)</option>
                {discoveredGscSites.map((s) => (
                  <option key={s.siteUrl} value={s.siteUrl}>
                    {s.siteUrl} ({s.permissionLevel})
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-neutral-600 font-medium">GA4 Property (Optional)</span>
              <select
                value={selectedGa4Prop}
                onChange={(e) => setSelectedGa4Prop(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-neutral-200 bg-white"
              >
                <option value="">None (Skip GA4)</option>
                {discoveredGa4Props.map((p) => (
                  <option key={p.propertyId} value={p.propertyId}>
                    {p.displayName} ({p.propertyId}){p.webStreamUrl ? ` — ${p.webStreamUrl}` : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div data-tour="growth-actions-bar" className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleSaveProperties}
              disabled={loading}
              className="px-3.5 py-2 rounded-lg bg-indigo-600 text-white font-medium hover:bg-indigo-700 cursor-pointer"
            >
              Save Property Selection
            </button>
            <button
              onClick={() => setShowPropertyPicker(false)}
              className="px-3 py-2 rounded-lg border border-neutral-200 text-neutral-600 hover:bg-neutral-50 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {!loading && data && !isConnected && (
        <div className="p-5 rounded-xl bg-amber-50/70 border border-amber-200 text-xs space-y-2">
          <div className="flex items-center gap-2 font-semibold text-amber-800">
            <AlertCircle className="w-4 h-4 text-amber-600" />
            <span>
              {data?.connection?.status === "property_selection_required"
                ? "Google Connected — Select Your Brand Properties"
                : data?.googleOAuthConfigured
                  ? "Google Search Console & GA4 Not Connected Yet"
                  : "Google OAuth Credentials Required for Live Sync"}
            </span>
          </div>
          <p className="text-amber-700 leading-relaxed max-w-2xl">
            {data?.connection?.status === "property_selection_required"
              ? "Your Google account is authorized. Click Select Properties above to choose which verified Search Console site and/or GA4 property belongs to this brand."
              : data?.googleOAuthConfigured
                ? "Click Connect GSC & GA4 (or GSC Only / GA4 Only) above to authorize read-only access and choose your brand properties."
                : "OmniRank never fabricates traffic, impressions, or rankings. Configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server to enable customer OAuth and property selection."}
          </p>
        </div>
      )}

      {/* Real Persisted Totals */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-1">
          <div className="text-xs text-neutral-500 flex items-center justify-between">
            <span>GSC Impressions</span>
            <Search className="w-4 h-4 text-neutral-400" />
          </div>
          <div className="text-2xl font-bold text-neutral-900">
            {(data?.totals.impressions ?? 0).toLocaleString()}
          </div>
        </div>
        <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-1">
          <div className="text-xs text-neutral-500 flex items-center justify-between">
            <span>Organic Clicks</span>
            <BarChart3 className="w-4 h-4 text-neutral-400" />
          </div>
          <div className="text-2xl font-bold text-neutral-900">
            {(data?.totals.clicks ?? 0).toLocaleString()}
          </div>
        </div>
        <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-1">
          <div className="text-xs text-neutral-500 flex items-center justify-between">
            <span>Average CTR</span>
            <Activity className="w-4 h-4 text-neutral-400" />
          </div>
          <div className="text-2xl font-bold text-neutral-900">{data?.totals.avgCtr ?? 0}%</div>
        </div>
        <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-1">
          <div className="text-xs text-neutral-500 flex items-center justify-between">
            <span>GA4 Sessions / Conv.</span>
            <TrendingUp className="w-4 h-4 text-neutral-400" />
          </div>
          <div className="text-2xl font-bold text-neutral-900">
            {(data?.totals.sessions ?? 0).toLocaleString()} / {data?.totals.conversions ?? 0}
          </div>
        </div>
      </div>

      {/* Growth Recommendations feeding back into Content Studio */}
      <div className="p-6 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-600" />
            <span>Data-Backed Growth Recommendations</span>
          </h2>
          <span className="text-xs text-neutral-400">Feeds directly into Content → Ideas & Pipeline</span>
        </div>

        {(data?.recommendations ?? []).length === 0 ? (
          <div className="text-xs text-neutral-500 py-4">
            No recommendations yet. Connect GSC/GA4 and sync real performance data to generate striking-distance, CTR, and refresh recommendations.
          </div>
        ) : (
          <div className="space-y-3">
            {data!.recommendations.map((rec) => (
              <div
                key={rec.id}
                className="p-4 rounded-lg bg-neutral-50 border border-neutral-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-1">
                  <div data-tour="growth-actions-bar" className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-neutral-900">{rec.title}</span>
                    <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-medium">
                      Priority {rec.priority_score}/100
                    </span>
                  </div>
                  <p className="text-neutral-600">{rec.rationale}</p>
                </div>
                {rec.status === "converted_to_idea" ? (
                  <span className="text-emerald-700 font-medium shrink-0">Sent to Pipeline</span>
                ) : (
                  <button
                    onClick={() => handleConvertRecommendation(rec.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-neutral-900 text-white font-medium hover:bg-neutral-800 shrink-0 cursor-pointer"
                  >
                    <span>Send to Pipeline</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
}
