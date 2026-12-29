import { useState, useEffect, useCallback } from "react";
import {
  Brain,
  Users,
  BookOpen,
  ShieldAlert,
  Sparkles,
  RefreshCw,
  CheckCircle,
  Globe,
  Plus,
  Loader2,
  Ban,
  Link2,
  Upload,
} from "lucide-react";
import { useApp } from "../../context/AppContext";
import { supabase } from "../../lib/supabase/client";
import { PageTutorial } from "../common/PageTutorial";
import {
  BrandBrainKnowledge,
  BrandProduct,
  BrandAudience,
  BrandVoiceProfile,
  BrandVoiceExample,
  BrandTerminology,
  BrandPolicy,
  BrandCompetitor,
} from "../../types";
import { brandBrainApi } from "../../services/brandBrainApi";
import { BrandBrainSection } from "../../lib/navigation/router";

import { OverviewTab } from "../brand-brain/OverviewTab";
import { SourcesTab } from "../brand-brain/SourcesTab";
import { EvidenceTab } from "../brand-brain/EvidenceTab";
import { ProductsTab } from "../brand-brain/ProductsTab";
import { AudiencesTab } from "../brand-brain/AudiencesTab";
import { VoiceTab } from "../brand-brain/VoiceTab";
import { TerminologyTab } from "../brand-brain/TerminologyTab";
import { PoliciesTab } from "../brand-brain/PoliciesTab";
import { CompetitorsTab } from "../brand-brain/CompetitorsTab";

interface WebsitePageRow {
  id: string;
  url: string;
  title: string;
  page_type: string;
  word_count: number;
  link_eligible: boolean;
  excluded_by_user: boolean;
  last_synced_at: string;
}

export function BrandBrainView() {
  const { currentUser, currentBrand, isLiveSupabase, navState, navigate } = useApp();

  const rawSection = (navState.section || "profile") as BrandBrainSection;
  const activeTab: BrandBrainSection = ["profile", "knowledge", "audience", "guidelines"].includes(rawSection)
    ? rawSection
    : "profile";

  const setActiveTab = (section: BrandBrainSection) => {
    navigate({ view: "brand-brain", section });
  };

  const [knowledgeSub, setKnowledgeSub] = useState<"website" | "sources" | "evidence">("website");
  const [audienceSub, setAudienceSub] = useState<"products" | "audiences" | "competitors">("products");
  const [guidelinesSub, setGuidelinesSub] = useState<"voice" | "policies" | "terminology">("voice");

  const [knowledge, setKnowledge] = useState<BrandBrainKnowledge | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  // Website Knowledge state
  const [websitePages, setWebsitePages] = useState<WebsitePageRow[]>([]);
  const [importUrl, setImportUrl] = useState("");
  const [sitemapUrl, setSitemapUrl] = useState("");
  const [syncingWebsite, setSyncingWebsite] = useState(false);
  const [websiteError, setWebsiteError] = useState<string | null>(null);

  // Quick Auto-Fill Brand Brain from Website + Social Pages
  const [autoFillWebsite, setAutoFillWebsite] = useState(currentBrand?.primaryDomain ? `https://${currentBrand.primaryDomain.replace(/^https?:\/\//i, "")}` : "");
  const [autoFillLinkedin, setAutoFillLinkedin] = useState("");
  const [autoFillX, setAutoFillX] = useState("");
  const [autoFillInstagram, setAutoFillInstagram] = useState("");
  const [autoFillFacebook, setAutoFillFacebook] = useState("");
  const [autoFillDocFile, setAutoFillDocFile] = useState<File | null>(null);
  const [autoFillingBrain, setAutoFillingBrain] = useState(false);
  const [autoFillSuccess, setAutoFillSuccess] = useState<string | null>(null);
  const [autoFillError, setAutoFillError] = useState<string | null>(null);

  const brandId =
    currentBrand?.id && currentBrand.id !== "00000000-0000-0000-0000-000000000000" ? currentBrand.id : "";
  const user = { id: currentUser.id, name: currentUser.fullName };

  const isStrategistOrAdmin =
    currentUser.orgRole === "owner" ||
    currentUser.orgRole === "admin" ||
    currentUser.brandRole === "strategist";
  const isWriterOrAbove = isStrategistOrAdmin || currentUser.brandRole === "writer";

  const getHeaders = useCallback(async () => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (isLiveSupabase) {
      const { data } = await supabase.auth.getSession();
      if (data.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
    } else {
      headers.Authorization = "Bearer demo-token";
    }
    return headers;
  }, [isLiveSupabase]);

  const loadWebsitePages = useCallback(async () => {
    if (!brandId) {
      setWebsitePages([]);
      return;
    }
    try {
      const res = await fetch(`/api/workflow/website-knowledge/${brandId}`, { headers: await getHeaders() });
      if (res.ok) {
        const data = await res.json();
        setWebsitePages(data.pages ?? []);
      }
    } catch {
      // non-fatal
    }
  }, [brandId, getHeaders]);

  const loadKnowledge = useCallback(async () => {
    if (!brandId) {
      setKnowledge({
        profile: {
          id: "",
          brandId: "",
          mission: "",
          positioningStatement: "",
          targetMarket: "",
          valueProposition: "",
          toneKeywords: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        products: [],
        audiences: [],
        voiceProfile: {
          id: "",
          brandId: "",
          archetype: "Professional Guide",
          formalityScore: 3,
          enthusiasmScore: 3,
          technicalDepthScore: 3,
          humorScore: 2,
          readingGradeLevel: "10th Grade",
          primaryToneTraits: ["Authoritative", "Clear"],
          styleGuidelines: "",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        voiceExamples: [],
        terminology: [],
        policies: [],
        competitors: [],
        sources: [],
        documents: [],
        evidenceClaims: [],
        evidenceSources: [],
        recentAuditLogs: [],
        completenessScore: 0,
      });
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const data = await brandBrainApi.getKnowledge(brandId, user.id);
      if (data) setKnowledge(data);
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, [brandId, user.id]);

  useEffect(() => {
    loadKnowledge();
    loadWebsitePages();
  }, [loadKnowledge, loadWebsitePages]);

  const showNotification = (msg: string) => {
    setFeedbackMessage(msg);
    setTimeout(() => setFeedbackMessage(null), 3500);
  };

  // Website Knowledge actions
  const handleImportWebsiteUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brandId || !importUrl.trim()) return;
    setSyncingWebsite(true);
    setWebsiteError(null);
    try {
      const res = await fetch(`/api/workflow/website-knowledge/${brandId}/import-url`, {
        method: "POST",
        headers: await getHeaders(),
        body: JSON.stringify({ url: importUrl.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to import URL");
      setImportUrl("");
      showNotification(data.skippedUnchanged ? "Page unchanged (content fingerprint matched)." : "Imported website page into Website Knowledge.");
      loadWebsitePages();
    } catch (err: unknown) {
      setWebsiteError((err as Error).message);
    } finally {
      setSyncingWebsite(false);
    }
  };

  const handleSyncSitemap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brandId || !sitemapUrl.trim()) return;
    setSyncingWebsite(true);
    setWebsiteError(null);
    try {
      const res = await fetch(`/api/workflow/website-knowledge/${brandId}/sync-sitemap`, {
        method: "POST",
        headers: await getHeaders(),
        body: JSON.stringify({ sitemapUrl: sitemapUrl.trim(), maxPages: 15 }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Sitemap sync failed");
      setSitemapUrl("");
      showNotification(`Synced ${data.syncedCount}/${data.totalDiscovered} sitemap page(s).`);
      loadWebsitePages();
    } catch (err: unknown) {
      setWebsiteError((err as Error).message);
    } finally {
      setSyncingWebsite(false);
    }
  };

  const handleTogglePageLinkEligibility = async (page: WebsitePageRow) => {
    if (!brandId) return;
    await fetch(`/api/workflow/website-knowledge/${brandId}/${page.id}`, {
      method: "PATCH",
      headers: await getHeaders(),
      body: JSON.stringify({ linkEligible: !page.link_eligible }),
    });
    loadWebsitePages();
  };

  const handleTogglePageExclusion = async (page: WebsitePageRow) => {
    if (!brandId) return;
    await fetch(`/api/workflow/website-knowledge/${brandId}/${page.id}`, {
      method: "PATCH",
      headers: await getHeaders(),
      body: JSON.stringify({ excludedByUser: !page.excluded_by_user }),
    });
    loadWebsitePages();
  };

  const handleAutoFillBrandBrain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brandId) return;
    setAutoFillingBrain(true);
    setAutoFillError(null);
    try {
      const headers = await getHeaders();
      const formData = new FormData();
      formData.append("websiteUrl", autoFillWebsite.trim());
      formData.append(
        "socialUrls",
        JSON.stringify({
          linkedin: autoFillLinkedin.trim(),
          x: autoFillX.trim(),
          instagram: autoFillInstagram.trim(),
          facebook: autoFillFacebook.trim(),
        })
      );
      if (autoFillDocFile) {
        formData.append("document", autoFillDocFile);
      }
      const authOnlyHeaders: Record<string, string> = {};
      if (headers.Authorization) authOnlyHeaders.Authorization = headers.Authorization;

      const res = await fetch(`/api/brand-brain/${brandId}/auto-fill`, {
        method: "POST",
        headers: authOnlyHeaders,
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Unable to auto-fill Brand Brain");
      const msg = `Brand Brain auto-filled from ${data.sourcesScanned} source(s) (${data.productsAdded} offerings & ${data.audiencesAdded} audiences added · Direct AI Cost: $${Number(data.directCostUsd ?? 0).toFixed(4)}).`;
      setAutoFillSuccess(msg);
      showNotification(msg);
      setAutoFillDocFile(null);
      await loadKnowledge();
      await loadWebsitePages();
    } catch (err: unknown) {
      setAutoFillError((err as Error).message || "Auto-fill failed");
    } finally {
      setAutoFillingBrain(false);
    }
  };

  // Brand Brain CRUD handlers
  const handleSaveProduct = async (productData: Partial<BrandProduct>) => {
    await brandBrainApi.saveProduct(brandId, productData, user.id);
    showNotification(productData.id ? `Updated "${productData.name}".` : `Created "${productData.name}".`);
    loadKnowledge();
  };
  const handleToggleArchiveProduct = async (productId: string) => {
    await brandBrainApi.toggleArchiveProduct(brandId, productId, user.id);
    loadKnowledge();
  };
  const handleSaveAudience = async (audienceData: Partial<BrandAudience>) => {
    await brandBrainApi.saveAudience(brandId, audienceData, user.id);
    showNotification(audienceData.id ? `Updated "${audienceData.name}".` : `Created "${audienceData.name}".`);
    loadKnowledge();
  };
  const handleToggleArchiveAudience = async (audienceId: string) => {
    await brandBrainApi.toggleArchiveAudience(brandId, audienceId, user.id);
    loadKnowledge();
  };
  const handleSaveVoiceProfile = async (updates: Partial<BrandVoiceProfile>) => {
    await brandBrainApi.saveVoiceProfile(brandId, updates, user.id);
    showNotification("Brand Voice guidelines updated.");
    loadKnowledge();
  };
  const handleAddVoiceExample = async (example: Omit<BrandVoiceExample, "id" | "brandId" | "createdAt">) => {
    await brandBrainApi.addVoiceExample(brandId, example, user.id);
    loadKnowledge();
  };
  const handleDeleteVoiceExample = async (exampleId: string) => {
    await brandBrainApi.deleteVoiceExample(brandId, exampleId, user.id);
    loadKnowledge();
  };
  const handleSaveTerminology = async (data: Omit<BrandTerminology, "id" | "brandId" | "createdAt">) => {
    await brandBrainApi.saveTerminology(brandId, data, user.id);
    loadKnowledge();
  };
  const handleToggleArchiveTerminology = async (termId: string) => {
    await brandBrainApi.toggleArchiveTerminology(brandId, termId, user.id);
    loadKnowledge();
  };
  const handleSavePolicy = async (policyData: Partial<BrandPolicy>) => {
    await brandBrainApi.savePolicy(brandId, policyData, user.id);
    loadKnowledge();
  };
  const handleToggleArchivePolicy = async (policyId: string) => {
    await brandBrainApi.toggleArchivePolicy(brandId, policyId, user.id);
    loadKnowledge();
  };
  const handleSaveCompetitor = async (compData: Partial<BrandCompetitor>) => {
    await brandBrainApi.saveCompetitor(brandId, compData, user.id);
    loadKnowledge();
  };
  const handleToggleArchiveCompetitor = async (competitorId: string) => {
    await brandBrainApi.toggleArchiveCompetitor(brandId, competitorId, user.id);
    loadKnowledge();
  };

  // Exact 4 V3.0 Brand Brain Sections
  const sections: Array<{ id: BrandBrainSection; label: string; icon: typeof Brain }> = [
    { id: "profile", label: "Brand Profile", icon: Brain },
    { id: "knowledge", label: "Knowledge Base", icon: BookOpen },
    { id: "audience", label: "Audience & Offerings", icon: Users },
    { id: "guidelines", label: "Guidelines", icon: ShieldAlert },
  ];

  return (
    <div id="brand-brain-view" className="p-8 max-w-6xl mx-auto space-y-6">
      <PageTutorial
        pageKey="brand-brain"
        title="Brand Brain: Zero-Effort Brand Intelligence Setup"
        subtitle="Teach OmniRank your identity once — every signal, outline, and article adapts to it automatically."
        steps={[
          {
            title: "Paste Website & Social Links",
            description: "Enter your website URL and LinkedIn, X, Instagram, or Facebook pages in the Auto-Fill card.",
            targetSelector: "[data-tour='brand-autofill-form'], #brand-brain-tab-profile",
          },
          {
            title: "Upload Deck or Tech Doc",
            description: "Optionally attach a presentation (.pptx), PDF, DOCX, or spec sheet so the agent learns your products deeply.",
            targetSelector: "[data-tour='brand-autofill-form'], #brand-brain-tab-knowledge",
          },
          {
            title: "Click Auto-Fill Brand Brain",
            description: "Our Brand Agent populates your mission, voice, products, and audiences automatically — ready for Content Studio!",
            targetSelector: "[data-tour='brand-autofill-form'], #nav-item-content",
            actionLabel: "Go to Content Pipeline",
            onAction: () => navigate({ view: "content", section: "pipeline" }),
          },
        ]}
      />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-600">
            <Brain className="w-4 h-4" />
            <span>Brand Brain</span>
            <span className="text-neutral-300">•</span>
            <span className="text-neutral-500">{currentBrand?.name || "Workspace"}</span>
          </div>
          <h1 className="text-2xl font-bold text-neutral-900 tracking-tight">What does OmniRank know about us?</h1>
          <p className="text-sm text-neutral-500">
            Central brand intelligence: profile, website knowledge & evidence, audience/offerings, and editorial guidelines.
          </p>
        </div>
        <button
          onClick={() => {
            loadKnowledge();
            loadWebsitePages();
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-300 bg-white text-xs font-medium text-neutral-700 hover:bg-neutral-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {feedbackMessage && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs flex items-center gap-2">
          <CheckCircle className="w-4 h-4 shrink-0" />
          <span>{feedbackMessage}</span>
        </div>
      )}

      {/* 4 Main Section Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-neutral-200 pb-3" role="tablist">
        {sections.map((sec) => {
          const Icon = sec.icon;
          const isActive = activeTab === sec.id;
          return (
            <button
              key={sec.id}
              id={`brand-brain-tab-${sec.id}`}
              onClick={() => setActiveTab(sec.id)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer ${
                isActive
                  ? "bg-indigo-600 text-white shadow-xs"
                  : "bg-white border border-neutral-200 text-neutral-600 hover:bg-neutral-50"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{sec.label}</span>
            </button>
          );
        })}
      </div>

      {!knowledge ? (
        <div className="text-xs text-neutral-400 py-8 text-center">Loading Brand Brain…</div>
      ) : (
        <>
          {activeTab === "profile" && (
            <div className="space-y-6">
              {/* Auto-Fill Brand Brain from Website & Social Pages */}
              <form
                data-tour="brand-autofill-form"
                onSubmit={handleAutoFillBrandBrain}
                className="p-5 rounded-xl bg-white border border-stone-200 shadow-xs space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-stone-900 flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-indigo-600" />
                      <span>Auto-Fill Brand Brain from Website &amp; Social Media</span>
                    </h2>
                    <p className="text-xs text-stone-500 mt-0.5">
                      Skip manual form filling — paste your website and social profiles and OmniRank will automatically extract your brand positioning, voice, offerings, and target audiences.
                    </p>
                  </div>
                  <button
                    type="submit"
                    disabled={
                      autoFillingBrain ||
                      (!autoFillWebsite.trim() &&
                        !autoFillLinkedin.trim() &&
                        !autoFillX.trim() &&
                        !autoFillInstagram.trim() &&
                        !autoFillFacebook.trim() &&
                        !autoFillDocFile)
                    }
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50 transition cursor-pointer shrink-0"
                  >
                    {autoFillingBrain ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    <span>{autoFillingBrain ? "Analyzing Brand..." : "Auto-Fill Brand Brain"}</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                  <input
                    type="url"
                    value={autoFillWebsite}
                    onChange={(e) => setAutoFillWebsite(e.target.value)}
                    placeholder="Website URL (e.g. https://yourbrand.com)"
                    className="px-3 py-2 border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
                  />
                  <input
                    type="url"
                    value={autoFillLinkedin}
                    onChange={(e) => setAutoFillLinkedin(e.target.value)}
                    placeholder="LinkedIn Page URL (optional)"
                    className="px-3 py-2 border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
                  />
                  <input
                    type="url"
                    value={autoFillX}
                    onChange={(e) => setAutoFillX(e.target.value)}
                    placeholder="X / Twitter Profile URL (optional)"
                    className="px-3 py-2 border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
                  />
                  <input
                    type="url"
                    value={autoFillInstagram}
                    onChange={(e) => setAutoFillInstagram(e.target.value)}
                    placeholder="Instagram Page URL (optional)"
                    className="px-3 py-2 border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
                  />
                  <input
                    type="url"
                    value={autoFillFacebook}
                    onChange={(e) => setAutoFillFacebook(e.target.value)}
                    placeholder="Facebook Page URL (optional)"
                    className="px-3 py-2 border border-stone-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
                  />
                  <label className="px-3 py-2 border border-dashed border-indigo-300 bg-indigo-50/40 hover:bg-indigo-50 rounded-lg flex items-center gap-2 cursor-pointer text-indigo-800 font-medium truncate">
                    <Upload className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span className="truncate">
                      {autoFillDocFile ? autoFillDocFile.name : "Upload Deck / Spec (.pdf, .pptx, .docx, .md)"}
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.docx,.pptx,.xlsx,.csv,.md,.txt,.html"
                      onChange={(e) => setAutoFillDocFile(e.target.files?.[0] || null)}
                      className="hidden"
                    />
                  </label>
                </div>

                {autoFillSuccess && (
                  <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-lg flex items-center gap-2">
                    <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{autoFillSuccess}</span>
                  </div>
                )}
                {autoFillError && (
                  <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 px-3 py-2 rounded-lg">
                    {autoFillError}
                  </div>
                )}
              </form>

              <OverviewTab
                knowledge={knowledge}
                canEdit={isStrategistOrAdmin}
                onNavigateTab={(tab) => {
                  if (tab === "sources" || tab === "evidence") {
                    setActiveTab("knowledge");
                    setKnowledgeSub(tab);
                  } else if (tab === "products" || tab === "audiences" || tab === "competitors") {
                    setActiveTab("audience");
                    setAudienceSub(tab);
                  } else {
                    setActiveTab("guidelines");
                  }
                }}
              />
            </div>
          )}

          {activeTab === "knowledge" && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs">
                {(["website", "sources", "evidence"] as const).map((sub) => (
                  <button
                    key={sub}
                    onClick={() => setKnowledgeSub(sub)}
                    className={`px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
                      knowledgeSub === sub ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200"
                    }`}
                  >
                    {sub === "website" ? `Website Knowledge (${websitePages.length})` : sub === "sources" ? "Documents & Sources" : "Evidence & Claims"}
                  </button>
                ))}
              </div>

              {knowledgeSub === "website" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                    <form onSubmit={handleImportWebsiteUrl} className="p-4 rounded-xl bg-white border border-neutral-200 space-y-2">
                      <div className="font-semibold text-neutral-800 flex items-center gap-1.5">
                        <Globe className="w-4 h-4 text-indigo-600" />
                        <span>Import Website Page URL</span>
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="url"
                          value={importUrl}
                          onChange={(e) => setImportUrl(e.target.value)}
                          placeholder="https://yourdomain.com/product"
                          className="flex-1 px-3 py-2 border border-neutral-300 rounded-lg"
                          required
                        />
                        <button
                          type="submit"
                          disabled={syncingWebsite || !isWriterOrAbove}
                          className="px-3 py-2 rounded-lg bg-indigo-600 text-white font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer flex items-center gap-1"
                        >
                          {syncingWebsite ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                          <span>Import</span>
                        </button>
                      </div>
                    </form>

                    <form onSubmit={handleSyncSitemap} className="p-4 rounded-xl bg-white border border-neutral-200 space-y-2">
                      <div className="font-semibold text-neutral-800 flex items-center gap-1.5">
                        <Sparkles className="w-4 h-4 text-indigo-600" />
                        <span>Sync XML Sitemap (Incremental)</span>
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="url"
                          value={sitemapUrl}
                          onChange={(e) => setSitemapUrl(e.target.value)}
                          placeholder="https://yourdomain.com/sitemap.xml"
                          className="flex-1 px-3 py-2 border border-neutral-300 rounded-lg"
                          required
                        />
                        <button
                          type="submit"
                          disabled={syncingWebsite || !isWriterOrAbove}
                          className="px-3 py-2 rounded-lg bg-neutral-900 text-white font-medium hover:bg-neutral-800 disabled:opacity-50 cursor-pointer"
                        >
                          Sync
                        </button>
                      </div>
                    </form>
                  </div>

                  {websiteError && (
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{websiteError}</div>
                  )}

                  <div className="rounded-xl bg-white border border-neutral-200 overflow-hidden text-xs">
                    {websitePages.length === 0 ? (
                      <div className="p-8 text-center text-neutral-500">
                        No website pages indexed yet. Import a URL or sync your sitemap to enable intelligent internal linking.
                      </div>
                    ) : (
                      <table className="w-full text-left border-collapse">
                        <thead className="bg-neutral-50 border-b border-neutral-200 text-neutral-500">
                          <tr>
                            <th className="py-2 px-4">Page</th>
                            <th className="py-2 px-3">Type</th>
                            <th className="py-2 px-3">Words</th>
                            <th className="py-2 px-3 text-right">Internal Linking</th>
                          </tr>
                        </thead>
                        <tbody>
                          {websitePages.map((p) => (
                            <tr key={p.id} className="border-b border-neutral-100">
                              <td className="py-2.5 px-4">
                                <div className="font-medium text-neutral-900">{p.title}</div>
                                <div className="text-[11px] text-neutral-500 truncate max-w-md">{p.url}</div>
                              </td>
                              <td className="py-2.5 px-3 capitalize text-neutral-600">{p.page_type.replace("_", " ")}</td>
                              <td className="py-2.5 px-3 text-neutral-600">{p.word_count}</td>
                              <td className="py-2.5 px-3 text-right space-x-2">
                                <button
                                  onClick={() => handleTogglePageLinkEligibility(p)}
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] cursor-pointer ${
                                    p.link_eligible
                                      ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                      : "bg-neutral-100 text-neutral-500 border-neutral-200"
                                  }`}
                                >
                                  <Link2 className="w-3 h-3" />
                                  <span>{p.link_eligible ? "Eligible" : "Disabled"}</span>
                                </button>
                                <button
                                  onClick={() => handleTogglePageExclusion(p)}
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] cursor-pointer ${
                                    p.excluded_by_user
                                      ? "bg-rose-50 text-rose-700 border-rose-200"
                                      : "bg-white text-neutral-500 border-neutral-200"
                                  }`}
                                >
                                  <Ban className="w-3 h-3" />
                                  <span>{p.excluded_by_user ? "Excluded" : "Exclude"}</span>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              )}

              {knowledgeSub === "sources" && (
                <SourcesTab
                  brandId={brandId}
                  sources={knowledge.sources || []}
                  documents={knowledge.documents || []}
                  isStrategistOrAdmin={isStrategistOrAdmin}
                  isWriterOrAbove={isWriterOrAbove}
                  onRefresh={loadKnowledge}
                  onNotify={showNotification}
                />
              )}

              {knowledgeSub === "evidence" && (
                <EvidenceTab
                  brandId={brandId}
                  claims={knowledge.evidenceClaims || []}
                  sources={knowledge.evidenceSources || []}
                  isStrategistOrAdmin={isStrategistOrAdmin}
                  onRefresh={loadKnowledge}
                  onNotify={showNotification}
                />
              )}
            </div>
          )}

          {activeTab === "audience" && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs">
                {(["products", "audiences", "competitors"] as const).map((sub) => (
                  <button
                    key={sub}
                    onClick={() => setAudienceSub(sub)}
                    className={`px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
                      audienceSub === sub ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200"
                    }`}
                  >
                    {sub === "products" ? "Products & Services" : sub === "audiences" ? "Target Audiences" : "Competitors"}
                  </button>
                ))}
              </div>
              {audienceSub === "products" && (
                <ProductsTab
                  products={knowledge.products}
                  canEdit={isWriterOrAbove}
                  onSaveProduct={handleSaveProduct}
                  onToggleArchive={handleToggleArchiveProduct}
                />
              )}
              {audienceSub === "audiences" && (
                <AudiencesTab
                  audiences={knowledge.audiences}
                  canEdit={isStrategistOrAdmin}
                  onSaveAudience={handleSaveAudience}
                  onToggleArchive={handleToggleArchiveAudience}
                />
              )}
              {audienceSub === "competitors" && (
                <CompetitorsTab
                  competitors={knowledge.competitors}
                  canEdit={isStrategistOrAdmin}
                  onSaveCompetitor={handleSaveCompetitor}
                  onToggleArchive={handleToggleArchiveCompetitor}
                />
              )}
            </div>
          )}

          {activeTab === "guidelines" && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs">
                {(["voice", "policies", "terminology"] as const).map((sub) => (
                  <button
                    key={sub}
                    onClick={() => setGuidelinesSub(sub)}
                    className={`px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
                      guidelinesSub === sub ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200"
                    }`}
                  >
                    {sub === "voice" ? "Brand Voice & Style" : sub === "policies" ? "Editorial Policies" : "Advanced Terminology"}
                  </button>
                ))}
              </div>
              {guidelinesSub === "voice" && (
                <VoiceTab
                  voiceProfile={knowledge.voiceProfile}
                  voiceExamples={knowledge.voiceExamples}
                  canEdit={isWriterOrAbove}
                  onSaveVoiceProfile={handleSaveVoiceProfile}
                  onAddVoiceExample={handleAddVoiceExample}
                  onDeleteVoiceExample={handleDeleteVoiceExample}
                />
              )}
              {guidelinesSub === "policies" && (
                <PoliciesTab
                  policies={knowledge.policies}
                  canEdit={isStrategistOrAdmin}
                  onSavePolicy={handleSavePolicy}
                  onToggleArchive={handleToggleArchivePolicy}
                />
              )}
              {guidelinesSub === "terminology" && (
                <TerminologyTab
                  terminology={knowledge.terminology}
                  canEdit={isWriterOrAbove}
                  onSaveTerminology={handleSaveTerminology}
                  onToggleArchive={handleToggleArchiveTerminology}
                />
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
