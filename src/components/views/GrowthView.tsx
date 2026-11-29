import { useState, useEffect, useCallback } from "react";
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

interface GrowthSummaryResponse {
  googleOAuthConfigured: boolean;
  connection: {
    status: string;
    gsc_site_url?: string;
    ga4_property_id?: string;
    last_synced_at?: string;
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
  const { currentBrand, isLiveSupabase, navigate } = useApp();

  const brandId =
    currentBrand?.id && currentBrand.id !== "00000000-0000-0000-0000-000000000000" ? currentBrand.id : "";

  const [data, setData] = useState<GrowthSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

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

  const loadSummary = useCallback(async () => {
    if (!brandId) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/growth/${brandId}/summary`, { headers: await getHeaders() });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to load Growth Brain (${res.status})`);
      }
      setData(await res.json());
    } catch (e: unknown) {
      setErrorMessage((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [brandId, getHeaders]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary]);

  const handleConnectGoogle = async () => {
    if (!brandId) return;
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/growth/${brandId}/oauth/start`, {
        method: "POST",
        headers: await getHeaders(),
      });
      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || "Google OAuth is not configured yet.");
      }
      if (payload.authUrl) {
        window.location.href = payload.authUrl;
      }
    } catch (e: unknown) {
      setErrorMessage((e as Error).message);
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
        <div className="flex items-center gap-2">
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
          <button
            onClick={handleConnectGoogle}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 transition cursor-pointer"
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>{isConnected ? "Reconnect GSC / GA4" : "Connect GSC & GA4"}</span>
          </button>
        </div>
      </div>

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

      {!isConnected && (
        <div className="p-5 rounded-xl bg-amber-50/70 border border-amber-200 text-xs space-y-2">
          <div className="flex items-center gap-2 font-semibold text-amber-800">
            <AlertCircle className="w-4 h-4 text-amber-600" />
            <span>
              {data?.googleOAuthConfigured
                ? "Google Search Console & GA4 Not Connected Yet"
                : "Google OAuth Credentials Required for Live Sync"}
            </span>
          </div>
          <p className="text-amber-700 leading-relaxed max-w-2xl">
            {data?.googleOAuthConfigured
              ? "Click Connect GSC & GA4 above to authorize read-only Search Console and Analytics access for this brand."
              : "OmniRank never fabricates traffic, impressions, or rankings. Configure GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GSC_SITE_URL, and GA4_PROPERTY_ID on the server to enable live Growth Brain sync."}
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
                  <div className="flex items-center gap-2">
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
    </div>
  );
}
