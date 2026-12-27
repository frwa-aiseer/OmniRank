import { useEffect } from "react";
import { Sparkles, Lock, CheckCircle2, X, ArrowRight } from "lucide-react";

export interface UpgradeLimitInfo {
  limitType: "brand" | "website" | "article";
  currentCount: number;
  maxAllowed: number;
  currentPlanName: string;
  suggestedPlanCode?: string;
  suggestedPlanName?: string;
  message?: string;
}

interface UpgradePlanModalProps {
  info: UpgradeLimitInfo | null;
  onClose: () => void;
  onGoToBilling: (planCode?: string) => void;
}

const UPGRADE_TIERS = [
  {
    code: "starter_sandbox",
    name: "Launchpad",
    price: "$19/mo",
    highlights: ["Up to 2 Brands & 2 Websites", "12 AI Articles / month", "Auto-Fill Brand Brain & Social Publishing"],
    recommended: true,
  },
  {
    code: "growth_sandbox",
    name: "Velocity Pro",
    price: "$49/mo",
    highlights: ["Up to 5 Brands & 5 Websites", "40 AI Articles / month", "Multi-Agent Orchestration & Analytics Sync"],
    recommended: false,
  },
  {
    code: "scale_sandbox",
    name: "Empire Scale",
    price: "$129/mo",
    highlights: ["Up to 15 Brands & 15 Websites", "150 AI Articles / month", "Full Agency Automation & Priority Queue"],
    recommended: false,
  },
];

export function UpgradePlanModal({ info, onClose, onGoToBilling }: UpgradePlanModalProps) {
  useEffect(() => {
    if (!info) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [info, onClose]);

  if (!info) return null;

  const noun =
    info.limitType === "brand"
      ? "brand workspace"
      : info.limitType === "website"
        ? "connected website"
        : "monthly AI article";

  return (
    <div
      className="fixed inset-0 z-[70] bg-stone-900/50 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      data-testid="upgrade-plan-modal"
    >
      <div className="omni-page-enter bg-white rounded-2xl border border-stone-200 shadow-2xl max-w-2xl w-full overflow-hidden">
        <div className="px-6 py-5 bg-gradient-to-r from-[#eef2ff] via-white to-[#ecfdf5] border-b border-stone-200 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-800">
                {info.currentPlanName} Limit Reached
              </span>
              <h2 className="text-lg font-bold text-stone-900 mt-1">
                Upgrade to add another {noun}
              </h2>
              <p className="text-xs text-stone-600 mt-0.5">
                {info.message ||
                  `Your ${info.currentPlanName} plan includes ${info.maxAllowed} ${noun}${info.maxAllowed === 1 ? "" : "s"} (${info.currentCount}/${info.maxAllowed} used). Choose a growth package below to unlock more brands, websites, and monthly articles immediately.`}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close upgrade modal"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-xs">
            {UPGRADE_TIERS.map((tier) => (
              <div
                key={tier.code}
                className={`p-4 rounded-xl border flex flex-col justify-between space-y-3 ${
                  tier.recommended
                    ? "border-indigo-400 bg-indigo-50/40 ring-1 ring-indigo-300"
                    : "border-stone-200 bg-white"
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-stone-900 text-sm">{tier.name}</span>
                    {tier.recommended && (
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-indigo-600 text-white">
                        Popular
                      </span>
                    )}
                  </div>
                  <div className="text-xl font-extrabold text-stone-900">{tier.price}</div>
                  <ul className="space-y-1.5 text-[11px] text-stone-600 pt-1">
                    {tier.highlights.map((h, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{h}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onGoToBilling(tier.code);
                  }}
                  className="w-full py-2 px-3 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition cursor-pointer inline-flex items-center justify-center gap-1"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Choose {tier.name}</span>
                </button>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-stone-100 text-xs">
            <button
              type="button"
              onClick={onClose}
              className="text-stone-500 hover:text-stone-800 font-medium cursor-pointer"
            >
              Stay on {info.currentPlanName}
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onGoToBilling();
              }}
              className="inline-flex items-center gap-1 text-indigo-700 hover:text-indigo-900 font-semibold cursor-pointer"
            >
              <span>Compare all plans in Billing &amp; Usage</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
