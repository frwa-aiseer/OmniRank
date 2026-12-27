import { useState, useEffect } from "react";
import { supabase } from "../../lib/supabase/client.ts";
import { Globe, Sparkles, Search, BarChart3, ArrowRight, CheckCircle2, Upload } from "lucide-react";

interface OnboardingWizardProps {
  onComplete: () => void;
}

export function OnboardingWizard({ onComplete }: OnboardingWizardProps) {
  const [step, setStep] = useState<"workspace" | "integrations">("workspace");
  const [brandName, setBrandName] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [xUrl, setXUrl] = useState("");
  const [instagramUrl, setInstagramUrl] = useState("");
  const [brandDocFile, setBrandDocFile] = useState<File | null>(null);
  const [industry, setIndustry] = useState("");
  const [audience, setAudience] = useState("");
  const [contentObjective, setContentObjective] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const { data: s } = await supabase.auth.getSession();
      const token = s.session?.access_token;
      if (!token) return;
      const res = await fetch("/api/tenancy/onboarding", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok || !active) return;
      const payload = await res.json();
      const draft = payload.session?.draft_data || {};
      if (draft.brandName) setBrandName(String(draft.brandName));
      if (draft.websiteUrl) setWebsiteUrl(String(draft.websiteUrl));
      if (draft.industry) setIndustry(String(draft.industry));
      if (draft.audience) setAudience(String(draft.audience));
      if (draft.contentObjective) setContentObjective(String(draft.contentObjective));
      if (payload.currentStep === "integrations") setStep("integrations");
    })();
    return () => {
      active = false;
    };
  }, []);

  const handleSaveWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brandName.trim()) {
      setError("Brand or business name is required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { data: s } = await supabase.auth.getSession();
      const token = s.session?.access_token;
      const res = await fetch("/api/tenancy/onboarding/step", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          step: "integrations",
          brandName,
          organizationName: `${brandName.trim()} Workspace`,
          websiteUrl,
          industry,
          audience,
          contentObjective,
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Failed to initialize workspace.");

      // Automatically run AI Brand Brain Agent on provided Website, Social Pages, and uploaded Document
      if (
        payload.brandId &&
        (websiteUrl.trim() || linkedinUrl.trim() || xUrl.trim() || instagramUrl.trim() || brandDocFile)
      ) {
        try {
          const formData = new FormData();
          formData.append("websiteUrl", websiteUrl.trim());
          formData.append(
            "socialUrls",
            JSON.stringify({
              linkedin: linkedinUrl.trim(),
              x: xUrl.trim(),
              instagram: instagramUrl.trim(),
            })
          );
          if (brandDocFile) formData.append("document", brandDocFile);
          await fetch(`/api/brand-brain/${payload.brandId}/auto-fill`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body: formData,
          });
        } catch {
          // non-fatal
        }
      }

      setStep("integrations");
    } catch (err: unknown) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleFinish = async (targetUrl = "/content?section=pipeline") => {
    setSaving(true);
    setError(null);
    try {
      const { data: s } = await supabase.auth.getSession();
      const token = s.session?.access_token;
      const res = await fetch("/api/tenancy/onboarding/step", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ step: "completed" }),
      });
      if (!res.ok) {
        const errPayload = await res.json().catch(() => ({}));
        throw new Error(errPayload.error || "Unable to complete onboarding.");
      }
      if (targetUrl !== "/content?section=pipeline") {
        window.location.href = targetUrl;
      } else {
        onComplete();
      }
    } catch (err: unknown) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-neutral-50 flex items-center justify-center p-6">
      <div className="w-full max-w-2xl bg-white rounded-2xl border border-neutral-200 shadow-sm p-8 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 text-xs font-semibold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>OmniRank Workspace Setup ({step === "workspace" ? "Step 1 of 2" : "Step 2 of 2"})</span>
            </div>
            <h1 className="text-xl font-bold text-neutral-900">
              {step === "workspace" ? "Tell us about your brand" : "Optional Integrations"}
            </h1>
            <p className="text-xs text-neutral-500">
              {step === "workspace"
                ? "We will initialize your Organization, Brand, and Brand Brain. No external integrations or payment details are required to start."
                : "Connect these anytime from Integrations or Growth, or skip directly to Content Studio."}
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              await supabase.auth.signOut();
              window.location.href = "/auth";
            }}
            className="shrink-0 px-3 py-1.5 rounded-lg border border-neutral-200 text-xs font-medium text-neutral-600 hover:bg-neutral-100 transition cursor-pointer"
          >
            Sign Out
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{error}</div>
        )}

        {step === "workspace" ? (
          <form onSubmit={handleSaveWorkspace} className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-neutral-700 mb-1">Brand or Business Name *</label>
              <input
                type="text"
                required
                value={brandName}
                onChange={(e) => setBrandName(e.target.value)}
                placeholder="e.g. Acme Cloud"
                className="w-full px-3 py-2 rounded-lg border border-neutral-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block font-medium text-neutral-700 mb-1">
                Website URL &amp; Social Media Pages (AI Agent auto-fills your Brand Brain!)
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                  placeholder="Website URL (e.g. https://yourdomain.com)"
                  className="w-full px-3 py-2 rounded-lg border border-neutral-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <input
                  type="url"
                  value={linkedinUrl}
                  onChange={(e) => setLinkedinUrl(e.target.value)}
                  placeholder="LinkedIn Page URL (optional)"
                  className="w-full px-3 py-2 rounded-lg border border-neutral-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <input
                  type="url"
                  value={xUrl}
                  onChange={(e) => setXUrl(e.target.value)}
                  placeholder="X / Twitter URL (optional)"
                  className="w-full px-3 py-2 rounded-lg border border-neutral-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <input
                  type="url"
                  value={instagramUrl}
                  onChange={(e) => setInstagramUrl(e.target.value)}
                  placeholder="Instagram URL (optional)"
                  className="w-full px-3 py-2 rounded-lg border border-neutral-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <label className="mt-2.5 px-3 py-2 border border-dashed border-indigo-300 bg-indigo-50/40 hover:bg-indigo-50 rounded-lg flex items-center gap-2 cursor-pointer text-indigo-800 font-medium">
                <Upload className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                <span className="truncate">
                  {brandDocFile
                    ? `Attached: ${brandDocFile.name}`
                    : "Or upload Brand Presentation / Technical Doc (.pdf, .pptx, .docx, .md — optional)"}
                </span>
                <input
                  type="file"
                  accept=".pdf,.docx,.pptx,.xlsx,.csv,.md,.txt,.html"
                  onChange={(e) => setBrandDocFile(e.target.files?.[0] || null)}
                  className="hidden"
                />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Industry or Description</label>
                <input
                  type="text"
                  value={industry}
                  onChange={(e) => setIndustry(e.target.value)}
                  placeholder="e.g. B2B Cloud Infrastructure"
                  className="w-full px-3 py-2 rounded-lg border border-neutral-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block font-medium text-neutral-700 mb-1">Intended Audience</label>
                <input
                  type="text"
                  value={audience}
                  onChange={(e) => setAudience(e.target.value)}
                  placeholder="e.g. Engineering leaders & FinOps teams"
                  className="w-full px-3 py-2 rounded-lg border border-neutral-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>
            <div>
              <label className="block font-medium text-neutral-700 mb-1">Content Objective</label>
              <input
                type="text"
                value={contentObjective}
                onChange={(e) => setContentObjective(e.target.value)}
                placeholder="e.g. Publish authoritative technical guides that rank in search and AI answers"
                className="w-full px-3 py-2 rounded-lg border border-neutral-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition cursor-pointer"
              >
                <span>{saving ? "Creating Workspace…" : "Continue"}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => handleFinish("/integrations")}
                className="text-left p-4 rounded-xl border border-neutral-200 hover:border-indigo-400 hover:bg-indigo-50/30 transition space-y-1.5 cursor-pointer"
              >
                <Globe className="w-4 h-4 text-indigo-600" />
                <div className="font-semibold text-neutral-900">WordPress</div>
                <p className="text-neutral-500">Publish approved content directly to your website.</p>
                <div className="text-[11px] font-semibold text-indigo-600 pt-1">Configure after setup →</div>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleFinish("/growth")}
                className="text-left p-4 rounded-xl border border-neutral-200 hover:border-emerald-400 hover:bg-emerald-50/30 transition space-y-1.5 cursor-pointer"
              >
                <Search className="w-4 h-4 text-emerald-600" />
                <div className="font-semibold text-neutral-900">Google Search Console</div>
                <p className="text-neutral-500">Understand organic search visibility.</p>
                <div className="text-[11px] font-semibold text-emerald-700 pt-1">Connect in Growth →</div>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleFinish("/growth")}
                className="text-left p-4 rounded-xl border border-neutral-200 hover:border-amber-400 hover:bg-amber-50/30 transition space-y-1.5 cursor-pointer"
              >
                <BarChart3 className="w-4 h-4 text-amber-600" />
                <div className="font-semibold text-neutral-900">Google Analytics</div>
                <p className="text-neutral-500">Understand website traffic and conversions.</p>
                <div className="text-[11px] font-semibold text-amber-700 pt-1">Connect in Growth →</div>
              </button>
            </div>
            <div className="flex items-center justify-between pt-3 border-t border-neutral-100">
              <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                <CheckCircle2 className="w-4 h-4" />
                Workspace & Brand Brain initialized on Alpha Free plan
              </span>
              <button
                type="button"
                onClick={() => handleFinish("/content?section=pipeline")}
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition cursor-pointer"
              >
                <span>{saving ? "Entering…" : "Skip & Enter Content Studio"}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
