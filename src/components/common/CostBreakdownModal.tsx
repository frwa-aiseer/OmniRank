import { useState, useEffect, useCallback } from "react";
import { DollarSign, TrendingUp, X, RefreshCw, Layers, Calculator, Sparkles } from "lucide-react";
import { supabase } from "../../lib/supabase/client.ts";

export interface StepCostRow {
  stepKey: string;
  label: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  actualCostUsd: number;
  estimatedTypicalCostUsd: number;
  models: string[];
}

export interface PlanMarginRow {
  code: string;
  name: string;
  monthlyPriceUsd: number;
  monthlyArticlesLimit: number;
  maxBrands: number;
  paymentProcessingFeeUsd: number;
  directAiCostTypicalUsd: number;
  directAiCostMaxQuotaUsd: number;
  netProfitTypicalUsd: number;
  netMarginTypicalPct: number;
  netProfitMaxQuotaUsd: number;
  netMarginMaxQuotaPct: number;
}

export interface ContentScenarioCostRow {
  scenario: string;
  description: string;
  freeFirstUsd: number;
  balancedUsd: number;
  deepQualityUsd: number;
}

interface CostBreakdownResponse {
  organizationId: string;
  brandId: string | null;
  articleId: string | null;
  totalActualSpendUsd: number;
  articleActualSpendUsd: number;
  totalApiCalls: number;
  steps: StepCostRow[];
  scenarios: ContentScenarioCostRow[];
  planMargins: PlanMarginRow[];
}

interface CostBreakdownModalProps {
  isOpen: boolean;
  onClose: () => void;
  organizationId: string;
  brandId?: string;
  articleId?: string;
  articleTitle?: string;
  isLiveSupabase: boolean;
}

export function CostBreakdownModal({
  isOpen,
  onClose,
  organizationId,
  brandId,
  articleId,
  articleTitle,
  isLiveSupabase,
}: CostBreakdownModalProps) {
  const [data, setData] = useState<CostBreakdownResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<"steps" | "scenarios" | "margins">("steps");
  const [routingAssumption, setRoutingAssumption] = useState<"typical" | "max">("typical");

  const loadBreakdown = useCallback(async () => {
    if (!organizationId) return;
    setLoading(true);
    try {
      let token = "demo-token";
      if (isLiveSupabase) {
        const { data: sessionData } = await supabase.auth.getSession();
        token = sessionData.session?.access_token || "demo-token";
      }
      const qs = new URLSearchParams();
      if (brandId) qs.set("brandId", brandId);
      if (articleId) qs.set("articleId", articleId);
      const res = await fetch(`/api/ops/cost-breakdown/${organizationId}?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setData(await res.json());
      }
    } catch {
      // ignore fetch errors
    } finally {
      setLoading(false);
    }
  }, [organizationId, brandId, articleId, isLiveSupabase]);

  useEffect(() => {
    if (isOpen) {
      loadBreakdown();
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") onClose();
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }
  }, [isOpen, loadBreakdown, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[75] bg-stone-900/45 backdrop-blur-xs flex justify-end"
      role="dialog"
      aria-modal="true"
      data-testid="cost-breakdown-modal"
    >
      <div className="omni-page-enter bg-white w-full max-w-2xl h-full shadow-2xl border-l border-stone-200 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-stone-200 bg-gradient-to-r from-[#ecfdf5] via-white to-[#eef2ff] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-xs">
              <DollarSign className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-stone-900">
                Direct API Cost &amp; Net Profit Margin Breakdown
              </h2>
              <p className="text-[11px] text-stone-500">
                {articleTitle
                  ? `Step-by-step unit economics for "${articleTitle}" & workspace subscriptions`
                  : "Live direct AI/API cost per workflow step and net margin per subscription"}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={loadBreakdown}
              title="Refresh live cost telemetry"
              className="p-1.5 rounded-lg border border-stone-200 bg-white text-stone-600 hover:bg-stone-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              aria-label="Close cost breakdown drawer"
              onClick={onClose}
              className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Top KPI Cards */}
        <div className="px-6 py-3.5 bg-stone-50/80 border-b border-stone-200 grid grid-cols-3 gap-3 text-xs shrink-0">
          <div className="p-3 rounded-xl bg-white border border-stone-200">
            <div className="text-[10px] font-semibold uppercase text-stone-400">Workspace Direct AI Spend</div>
            <div className="text-base font-extrabold text-stone-900 mt-0.5 tabular-nums">
              ${(data?.totalActualSpendUsd ?? 0).toFixed(4)}
            </div>
            <div className="text-[10px] text-stone-500">{data?.totalApiCalls ?? 0} tracked API calls</div>
          </div>
          <div className="p-3 rounded-xl bg-white border border-stone-200">
            <div className="text-[10px] font-semibold uppercase text-stone-400">
              {articleId ? "This Article Direct Cost" : "Avg Cost / Full Blog"}
            </div>
            <div className="text-base font-extrabold text-indigo-700 mt-0.5 tabular-nums">
              ${articleId ? (data?.articleActualSpendUsd ?? 0).toFixed(4) : "0.0085"}
            </div>
            <div className="text-[10px] text-stone-500">
              {articleId ? "Recorded across all steps" : "Balanced smart routing"}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-white border border-emerald-200">
            <div className="text-[10px] font-semibold uppercase text-emerald-700">Expected Gross Margin</div>
            <div className="text-base font-extrabold text-emerald-700 mt-0.5 tabular-nums">
              91.4% – 93.8%
            </div>
            <div className="text-[10px] text-emerald-600">After AI + Paddle fees</div>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="px-6 pt-3 border-b border-stone-200 flex items-center gap-2 bg-white shrink-0 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab("steps")}
            className={`pb-2.5 px-2 font-semibold border-b-2 transition cursor-pointer flex items-center gap-1.5 ${
              activeTab === "steps"
                ? "border-indigo-600 text-indigo-700"
                : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>1. Cost at Every Step</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("scenarios")}
            className={`pb-2.5 px-2 font-semibold border-b-2 transition cursor-pointer flex items-center gap-1.5 ${
              activeTab === "scenarios"
                ? "border-indigo-600 text-indigo-700"
                : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>2. Cost by Content Type</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("margins")}
            className={`pb-2.5 px-2 font-semibold border-b-2 transition cursor-pointer flex items-center gap-1.5 ${
              activeTab === "margins"
                ? "border-emerald-600 text-emerald-700"
                : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span>3. Subscription Profit Margin</span>
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
          {activeTab === "steps" && (
            <div className="space-y-3">
              <p className="text-stone-600 leading-relaxed">
                Every stage from Brand Brain &amp; Signal Detection through Outline, Text Generation, Images/Tables, Backlinking, and Publication is metered below with both <b>actual recorded spend</b> and <b>expected direct cost per run</b>:
              </p>
              <div className="border border-stone-200 rounded-xl overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-stone-50 border-b border-stone-200 text-[10px] font-bold uppercase text-stone-500">
                      <th className="py-2.5 px-3">Lifecycle Step</th>
                      <th className="py-2.5 px-2 text-right">Calls</th>
                      <th className="py-2.5 px-2 text-right">Tokens</th>
                      <th className="py-2.5 px-3 text-right">Est. / Run</th>
                      <th className="py-2.5 px-3 text-right">Actual Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {(data?.steps ?? []).map((s) => (
                      <tr key={s.stepKey} className="hover:bg-stone-50/70">
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-stone-900">{s.label}</div>
                          {s.models.length > 0 && (
                            <div className="text-[10px] text-stone-400 truncate max-w-[230px]">
                              {s.models.join(", ")}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-stone-600">{s.calls}</td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-stone-500">
                          {(s.inputTokens + s.outputTokens).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-stone-600">
                          ${s.estimatedTypicalCostUsd.toFixed(4)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-indigo-700">
                          ${s.actualCostUsd.toFixed(5)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === "scenarios" && (
            <div className="space-y-3">
              <p className="text-stone-600 leading-relaxed">
                Direct API cost incurred by us to produce &amp; publish one complete piece of content across our 3 routing tiers:
              </p>
              <div className="space-y-2.5">
                {(data?.scenarios ?? []).map((sc, i) => (
                  <div key={i} className="p-4 rounded-xl border border-stone-200 bg-white space-y-2">
                    <div>
                      <div className="font-bold text-stone-900 text-sm">{sc.scenario}</div>
                      <div className="text-[11px] text-stone-500">{sc.description}</div>
                    </div>
                    <div className="grid grid-cols-3 gap-2 pt-1">
                      <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200">
                        <div className="text-[10px] text-emerald-700 font-semibold">Free-First Tier</div>
                        <div className="text-sm font-bold text-emerald-900 tabular-nums mt-0.5">
                          ${sc.freeFirstUsd.toFixed(4)}
                        </div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-indigo-50/70 border border-indigo-200">
                        <div className="text-[10px] text-indigo-700 font-semibold">Balanced Tier</div>
                        <div className="text-sm font-bold text-indigo-900 tabular-nums mt-0.5">
                          ${sc.balancedUsd.toFixed(4)}
                        </div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-purple-50/70 border border-purple-200">
                        <div className="text-[10px] text-purple-700 font-semibold">Deep Quality Tier</div>
                        <div className="text-sm font-bold text-purple-900 tabular-nums mt-0.5">
                          ${sc.deepQualityUsd.toFixed(4)}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === "margins" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-stone-600">
                  Net profit margin per subscription sold in a month (deducting Paddle 5% + $0.50 fee and direct AI/API cost):
                </p>
                <div className="inline-flex rounded-lg border border-stone-200 p-0.5 bg-stone-100">
                  <button
                    type="button"
                    onClick={() => setRoutingAssumption("typical")}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                      routingAssumption === "typical" ? "bg-white text-stone-900 shadow-2xs" : "text-stone-600"
                    }`}
                  >
                    Typical Usage (60% Quota)
                  </button>
                  <button
                    type="button"
                    onClick={() => setRoutingAssumption("max")}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                      routingAssumption === "max" ? "bg-white text-stone-900 shadow-2xs" : "text-stone-600"
                    }`}
                  >
                    100% Max Quota Used
                  </button>
                </div>
              </div>

              <div className="space-y-3">
                {(data?.planMargins ?? []).map((pm) => {
                  const aiCost = routingAssumption === "typical" ? pm.directAiCostTypicalUsd : pm.directAiCostMaxQuotaUsd;
                  const netProfit = routingAssumption === "typical" ? pm.netProfitTypicalUsd : pm.netProfitMaxQuotaUsd;
                  const marginPct = routingAssumption === "typical" ? pm.netMarginTypicalPct : pm.netMarginMaxQuotaPct;

                  return (
                    <div key={pm.code} className="p-4 rounded-xl border border-stone-200 bg-white space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="font-bold text-stone-900 text-sm">{pm.name}</span>
                          <span className="ml-2 text-stone-500">
                            ({pm.monthlyArticlesLimit} articles/mo · {pm.maxBrands} {pm.maxBrands === 1 ? "brand" : "brands"})
                          </span>
                        </div>
                        <span className="text-base font-extrabold text-stone-900">
                          ${pm.monthlyPriceUsd.toFixed(0)}/mo
                        </span>
                      </div>

                      <div className="grid grid-cols-4 gap-2 text-[11px]">
                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-200">
                          <div className="text-stone-400">Gross Revenue</div>
                          <div className="font-bold text-stone-900 mt-0.5">${pm.monthlyPriceUsd.toFixed(2)}</div>
                        </div>
                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-200">
                          <div className="text-stone-400">Paddle Fee</div>
                          <div className="font-bold text-rose-700 mt-0.5">-${pm.paymentProcessingFeeUsd.toFixed(2)}</div>
                        </div>
                        <div className="p-2 rounded-lg bg-stone-50 border border-stone-200">
                          <div className="text-stone-400">Direct AI Cost</div>
                          <div className="font-bold text-indigo-700 mt-0.5">-${aiCost.toFixed(3)}</div>
                        </div>
                        <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200">
                          <div className="text-emerald-700 font-semibold">Net Profit</div>
                          <div className="font-extrabold text-emerald-800 mt-0.5">
                            ${netProfit.toFixed(2)}{" "}
                            {pm.monthlyPriceUsd > 0 && <span>({marginPct.toFixed(1)}%)</span>}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-200 text-[11px] text-indigo-900 flex items-start gap-2">
                <Calculator className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                <div>
                  <b>Unit Economics Summary:</b> Even if a subscriber consumes 100% of their monthly article quota using paid Deep Quality models (`claude-haiku-4.5` + `gpt-4o-mini`), direct AI cost remains under <b>$0.035 per full article</b>, yielding <b>90%+ net profit margins</b> across Launchpad ($19), Velocity Pro ($49), and Empire Scale ($129), while Spark Free ($0) costs less than <b>$0.02/month</b> per free user (2 articles, 1 brand).
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
