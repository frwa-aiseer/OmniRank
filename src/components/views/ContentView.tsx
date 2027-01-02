/**
 * OR-W01 V3.0 — Unified Content Studio
 *
 * Consolidates the entire content lifecycle into 4 connected tabs:
 *   A. Ideas & Pipeline (4-Column Kanban + Idea Discovery Agent)
 *   B. Create (AI-First Content Creation Wizard: Keywords, Outline, OpenRouter Models, Manual Write)
 *   C. Optimize (SEO/GEO/Brand/Evidence Audits + Website Knowledge Link Planner)
 *   D. Publish (WordPress Publish/Schedule + Platform-Specific Social Outputs)
 *
 * Preserves full BlockNote ArticleEditorView with URL-synced `articleId` so tab switches
 * and page reloads never lose the active article or workspace state.
 */

import { useState, useCallback, useEffect } from "react";
import {
  FileText,
  Plus,
  Sparkles,
  CheckCircle2,
  Eye,
  ArrowLeft,
  Kanban,
  Wand2,
  ShieldCheck,
  Send,
  Globe,
  Search,
  Share2,
  Link2,
  Copy,
  Check,
  AlertCircle,
  Loader2,
  ListChecks,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  X,
  DollarSign,
  GripHorizontal,
} from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { supabase } from "../../lib/supabase/client.ts";
import { ArticleEditorView, EditorDisplayMode } from "./ArticleEditorView.tsx";
import { PageTutorial } from "../common/PageTutorial.tsx";
import { CalendarTimePicker } from "../common/CalendarTimePicker.tsx";
import { ActionCostBadge } from "../common/ActionCostBadge.tsx";
import { OpportunitiesView } from "./OpportunitiesView.tsx";
import { CONTENT_TYPES, ContentTypeId } from "../../lib/opportunities/kanban.ts";
import { ContentStudioSection } from "../../lib/navigation/router.ts";
import {
  ArticleEnvelope,
  ArticleVersion,
  ARTICLE_SCHEMA_VERSION,
  Article,
  ArticleStatus,
} from "../../types/article.ts";

const demoArticlesStore = new Map<string, Article[]>();
const demoWorkingDocsStore = new Map<string, ArticleEnvelope>();
const demoVersionsStore = new Map<string, ArticleVersion[]>();

async function getAuthHeaders(isLiveSupabase: boolean): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (isLiveSupabase) {
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData.session?.access_token;
    if (token) headers.Authorization = `Bearer ${token}`;
  } else {
    headers.Authorization = "Bearer demo-token";
  }
  return headers;
}

interface CatalogModel {
  id: string;
  name: string;
  isFree: boolean;
  promptPricePerMillion: number;
  completionPricePerMillion: number;
}

interface KeywordItemRow {
  id?: string;
  keyword: string;
  keyword_role?: string;
  keywordRole?: string;
  search_intent?: string;
  searchIntent?: string;
  opportunity_score?: number;
  opportunityScore?: number;
  external_metrics_status?: string;
  externalMetricsStatus?: string;
  selected?: boolean;
}

interface OutlineSectionRow {
  id: string;
  heading: string;
  level: 2 | 3;
  goal: string;
  targetKeywords?: string[];
  estimatedWords: number;
}

interface SocialOutputRow {
  id?: string;
  platform: string;
  title: string;
  body: string;
  hashtags?: string[];
  status?: string;
  publication_mode?: string;
}

export function ContentView({ isBackgroundView = false }: { isBackgroundView?: boolean } = {}) {
  const { currentBrand, currentUser, isLiveSupabase, navState, navigate, openCostModal } = useApp();

  const rawSection = (navState.section || "pipeline") as ContentStudioSection;
  const activeTab: ContentStudioSection = ["pipeline", "create", "optimize", "publish"].includes(rawSection)
    ? rawSection
    : "pipeline";

  const setActiveTab = (section: ContentStudioSection) => {
    navigate({ view: "content", section, articleId: undefined });
  };

  // ---- Articles & Editor state ----
  const [articles, setArticles] = useState<Article[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [editingArticle, setEditingArticle] = useState<Article | null>(null);
  const [editingWorkingDoc, setEditingWorkingDoc] = useState<ArticleEnvelope | undefined>(undefined);
  const [editingVersions, setEditingVersions] = useState<ArticleVersion[]>([]);
  const [editorLoading, setEditorLoading] = useState(false);
  const [editorDisplayMode, setEditorDisplayMode] = useState<EditorDisplayMode>("inline");

  // Draggable & Resizable Floating Window coordinates
  const [floatingPos, setFloatingPos] = useState<{ x: number; y: number }>(() => ({
    x: typeof window !== "undefined" ? Math.max(24, window.innerWidth - 880) : 160,
    y: typeof window !== "undefined" ? Math.max(64, window.innerHeight - 620) : 96,
  }));
  const [floatingSize, setFloatingSize] = useState<{ width: number; height: number }>({
    width: 840,
    height: 580,
  });

  // Publish Sub-Channel ("website" vs "social") so Website Management never mixes with Social Media outputs
  const [publishChannel, setPublishChannel] = useState<"website" | "social">(() => {
    try {
      const saved = localStorage.getItem("omnirank_publish_channel");
      if (saved === "social" || saved === "website") return saved;
    } catch {
      // ignore
    }
    return "website";
  });

  useEffect(() => {
    if (activeTab === "publish") {
      try {
        const requested = localStorage.getItem("omnirank_publish_channel");
        if (requested === "social" || requested === "website") {
          setPublishChannel(requested);
        }
      } catch {
        // ignore
      }
    }
  }, [activeTab]);

  const handleFloatingDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = floatingPos.x;
    const origY = floatingPos.y;

    const onMove = (ev: PointerEvent) => {
      const maxX = Math.max(40, window.innerWidth - 220);
      const maxY = Math.max(40, window.innerHeight - 80);
      setFloatingPos({
        x: Math.min(maxX, Math.max(8, origX + (ev.clientX - startX))),
        y: Math.min(maxY, Math.max(8, origY + (ev.clientY - startY))),
      });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handleFloatingResizeStart = (
    e: React.PointerEvent<HTMLDivElement>,
    dir: "se" | "e" | "s"
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = floatingSize.width;
    const origH = floatingSize.height;

    const onMove = (ev: PointerEvent) => {
      const maxW = Math.max(440, window.innerWidth - 24);
      const maxH = Math.max(340, window.innerHeight - 24);
      setFloatingSize({
        width: dir === "s" ? origW : Math.min(maxW, Math.max(420, origW + (ev.clientX - startX))),
        height: dir === "e" ? origH : Math.min(maxH, Math.max(320, origH + (ev.clientY - startY))),
      });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // ---- Idea Discovery quick ingest state ----
  const [ideaUrl, setIdeaUrl] = useState("");
  const [ideaTitle, setIdeaTitle] = useState("");
  const [ideaNotes, setIdeaNotes] = useState("");
  const [ingestingIdea, setIngestingIdea] = useState(false);
  const [signalsRefreshKey, setSignalsRefreshKey] = useState(0);
  const [ideaMessage, setIdeaMessage] = useState<string | null>(null);
  const [lastAddedIdea, setLastAddedIdea] = useState<{ id: string; title: string; targetUrl?: string; summary?: string } | null>(null);
  const [ideaError, setIdeaError] = useState<string | null>(null);

  // ---- AI-First Creation Wizard state ----
  const [contentType, setContentType] = useState<ContentTypeId>("blog_article");
  const [wizardTopic, setWizardTopic] = useState("");
  const [wizardSeeds, setWizardSeeds] = useState("");
  const [wizardCompetitors, setWizardCompetitors] = useState("");
  const [opportunitiesList, setOpportunitiesList] = useState<Array<{ id: string; title: string; targetUrl?: string; summary?: string }>>([]);
  const [selectedOpportunityId, setSelectedOpportunityId] = useState<string>("");
  const [referenceUrlsInput, setReferenceUrlsInput] = useState<string>("");
  const [referenceNotesInput, setReferenceNotesInput] = useState<string>("");
  const [selectedDeliverables, setSelectedDeliverables] = useState<string[]>(["table", "visual_diagram", "internal_links"]);
  const [costMode, setCostMode] = useState<"free_only" | "economy_within_budget" | "quality_within_budget">("quality_within_budget");
  const [executionMode, setExecutionMode] = useState<"automatic" | "single_model" | "multi_agent">("automatic");
  const [targetWordCount, setTargetWordCount] = useState<number>(1200);
  const [mediaMode, setMediaMode] = useState<"ai_recommended" | "custom">("ai_recommended");
  const [imageCount, setImageCount] = useState<number>(3);
  const [graphCount, setGraphCount] = useState<number>(1);
  const [tableCount, setTableCount] = useState<number>(1);
  const [guidelinesData, setGuidelinesData] = useState<{
    niche?: string;
    audience?: string;
    guidelines?: Array<{
      id: string;
      category: string;
      title: string;
      guidance: string;
      reference: string;
      referenceUrl?: string;
      target?: string;
    }>;
    googleUpdates?: {
      source?: string;
      feedUrl?: string;
      updates?: Array<{ title: string; url: string; publishedAt: string; rankingTakeaway: string }>;
    };
    recommendedTargets?: {
      images: number;
      graphs: number;
      tables: number;
      inlineBacklinks: number;
      faqs: number;
      wordCount: number;
    };
    growthLearningNote?: string;
  } | null>(null);
  const [loadingGuidelines, setLoadingGuidelines] = useState(false);
  const [catalogModels, setCatalogModels] = useState<CatalogModel[]>([]);
  const [selectedModelId, setSelectedModelId] = useState<string>("");
  const [showAdvancedCreate, setShowAdvancedCreate] = useState(false);
  const [autoGeneratedResult, setAutoGeneratedResult] = useState<{
    article: Article;
    workingDocument: ArticleEnvelope;
    autoExtracted?: { seedKeywords: string[]; referenceUrls: string[]; competitorUrls: string[]; referenceNotesCount: number; internalLinksCount: number };
    modelsUsed?: string[];
    totalCostUsd?: number;
    socialOutputs?: SocialOutputRow[];
  } | null>(null);
  const [keywordItems, setKeywordItems] = useState<KeywordItemRow[]>([]);
  const [keywordSetId, setKeywordSetId] = useState<string | null>(null);
  const [keywordSetStatus, setKeywordSetStatus] = useState<"draft" | "approved">("draft");
  const [customKeywordInput, setCustomKeywordInput] = useState("");
  const [outlineDraft, setOutlineDraft] = useState<Record<string, unknown> | null>(null);
  const [outlineSections, setOutlineSections] = useState<OutlineSectionRow[]>([]);
  const [outlineStatus, setOutlineStatus] = useState<"draft" | "approved">("draft");
  const [scheduleTimezone, setScheduleTimezone] = useState<string>(
    typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" : "UTC"
  );
  const [wizardBusy, setWizardBusy] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const [wizardStatus, setWizardStatus] = useState<string | null>(null);

  // ---- Optimize (Link Suggestions + Auto-Optimize) state ----
  const [selectedOptArticleId, setSelectedOptArticleId] = useState<string>("");
  const [linkSuggestions, setLinkSuggestions] = useState<Array<{ targetUrl: string; anchorText: string; placementSection: string; relevanceScore: number; rationale: string }>>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [autoOptBusyId, setAutoOptBusyId] = useState<string | null>(null);
  const [autoOptResults, setAutoOptResults] = useState<Record<string, { seo?: number; geo?: number; brand?: number; summary: string }>>({});

  // ---- Publish & Social Outputs + Connected WordPress Sites & Growth Learning ----
  const [selectedPubArticleId, setSelectedPubArticleId] = useState<string>("");
  const [scheduleDateTime, setScheduleDateTime] = useState<string>("");
  const [connectedWpSites, setConnectedWpSites] = useState<Array<{ id: string; name: string; status: string; config?: { site_url?: string } }>>([]);
  const [selectedWpIntegrationId, setSelectedWpIntegrationId] = useState<string>("");
  const [publishingNow, setPublishingNow] = useState(false);
  const [growthPublishRec, setGrowthPublishRec] = useState<{
    recommendedDate: string;
    recommendedTime: string;
    recommendedTimezone: string;
    recommendedIsoLocal: string;
    summary: string;
    confidence: string;
    topWinningFeatures: string[];
    recommendedMediaTargets?: { images: number; graphs: number; tables: number; inlineBacklinks: number; faqs: number };
  } | null>(null);
  const [socialOutputs, setSocialOutputs] = useState<SocialOutputRow[]>([]);
  const [socialAccounts, setSocialAccounts] = useState<Array<{ id: string; platform: string; accountHandle: string; profileUrl: string; webhookUrl: string; postingMode: string; status: string }>>([]);
  const [newSocialPlatform, setNewSocialPlatform] = useState<"linkedin" | "x" | "facebook" | "instagram">("linkedin");
  const [newSocialHandle, setNewSocialHandle] = useState("");
  const [newSocialProfileUrl, setNewSocialProfileUrl] = useState("");
  const [newSocialWebhookUrl, setNewSocialWebhookUrl] = useState("");
  const [connectingSocial, setConnectingSocial] = useState(false);
  const [publishingSocialId, setPublishingSocialId] = useState<string | null>(null);
  const [generatingSocial, setGeneratingSocial] = useState(false);
  const [publishFeedback, setPublishFeedback] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const brandId = currentBrand?.id && currentBrand.id !== "00000000-0000-0000-0000-000000000000" ? currentBrand.id : "";
  const orgId = currentBrand?.organizationId ?? "11111111-1111-4000-8000-111111111111";
  const userId = currentUser?.id ?? "00000000-0000-4000-8000-000000000001";

  // ---- Articles API ----
  const loadArticles = useCallback(async () => {
    if (!brandId) {
      setArticles([]);
      return;
    }
    setLoadingList(true);
    try {
      const res = await fetch(`/api/articles/${brandId}`, { headers: await getAuthHeaders(isLiveSupabase) });
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data.articles) ? data.articles : [];
        setArticles(list);
        if (!isLiveSupabase) {
          demoArticlesStore.set(brandId, list);
        }
        return;
      }
      if (!isLiveSupabase) {
        setArticles(demoArticlesStore.get(brandId) ?? []);
      }
    } catch {
      if (!isLiveSupabase) {
        setArticles(demoArticlesStore.get(brandId) ?? []);
      }
    } finally {
      setLoadingList(false);
    }
  }, [brandId, isLiveSupabase]);

  useEffect(() => {
    loadArticles();
  }, [loadArticles]);

  // Close open editor if the user switches to a different brand
  useEffect(() => {
    if (editingArticle && brandId && editingArticle.brandId !== brandId) {
      setEditingArticle(null);
      setEditingWorkingDoc(undefined);
      setEditingVersions([]);
    }
  }, [brandId, editingArticle]);

  // Load OpenRouter dynamic model catalog & brand opportunities when Create tab is opened
  useEffect(() => {
    if (activeTab !== "create") return;
    if (catalogModels.length === 0) {
      (async () => {
        try {
          const res = await fetch("/api/workflow/ai/models", { headers: await getAuthHeaders(isLiveSupabase) });
          if (res.ok) {
            const data = await res.json();
            const list: CatalogModel[] = data.models ?? [];
            setCatalogModels(list);
          }
        } catch {
          // non-fatal
        }
      })();
    }
    if (brandId) {
      (async () => {
        try {
          const res = await fetch(`/api/opportunities/${brandId}`, { headers: await getAuthHeaders(isLiveSupabase) });
          if (res.ok) {
            const data = await res.json();
            const list = Array.isArray(data.opportunities) ? data.opportunities : [];
            setOpportunitiesList(
              list.map((o: any) => ({
                id: o.id,
                title: o.title,
                targetUrl: o.targetUrl || o.target_url || undefined,
                summary: o.summary || undefined,
              }))
            );
          }
        } catch {
          // non-fatal
        }
      })();
    }
  }, [activeTab, catalogModels.length, isLiveSupabase, selectedModelId, brandId]);

  // Load social outputs & connected social accounts when Publish tab is opened
  useEffect(() => {
    if (activeTab !== "publish" || !brandId) return;
    (async () => {
      try {
        const headers = await getAuthHeaders(isLiveSupabase);
        const [outRes, accRes] = await Promise.all([
          fetch(`/api/workflow/social/${brandId}`, { headers }),
          fetch(`/api/workflow/social-accounts/${brandId}`, { headers }),
        ]);
        if (outRes.ok) {
          const data = await outRes.json();
          setSocialOutputs(data.outputs ?? []);
        }
        if (accRes.ok) {
          const accData = await accRes.json();
          setSocialAccounts(accData.accounts ?? []);
        }
      } catch {
        // non-fatal
      }
    })();
  }, [activeTab, brandId, isLiveSupabase]);

  const apiGetWorkingDocument = useCallback(
    async (artId: string, bId: string): Promise<ArticleEnvelope | null> => {
      try {
        const res = await fetch(`/api/articles/${bId}/${artId}/working-document`, {
          headers: await getAuthHeaders(isLiveSupabase),
        });
        if (res.status === 404 || !res.ok) {
          return !isLiveSupabase ? (demoWorkingDocsStore.get(artId) ?? null) : null;
        }
        const data = await res.json();
        const content = (data.workingDocument?.content as ArticleEnvelope | undefined) ?? null;
        if (content && !isLiveSupabase) {
          demoWorkingDocsStore.set(artId, content);
        }
        return content;
      } catch {
        return !isLiveSupabase ? (demoWorkingDocsStore.get(artId) ?? null) : null;
      }
    },
    [isLiveSupabase]
  );

  const apiListVersions = useCallback(
    async (artId: string, bId: string): Promise<ArticleVersion[]> => {
      try {
        const res = await fetch(`/api/articles/${bId}/${artId}/versions`, {
          headers: await getAuthHeaders(isLiveSupabase),
        });
        if (!res.ok) {
          return !isLiveSupabase ? (demoVersionsStore.get(artId) ?? []) : [];
        }
        const data = await res.json();
        const vers: ArticleVersion[] = data.versions ?? [];
        if (!isLiveSupabase) {
          demoVersionsStore.set(artId, vers);
        }
        return vers;
      } catch {
        return !isLiveSupabase ? (demoVersionsStore.get(artId) ?? []) : [];
      }
    },
    [isLiveSupabase]
  );

  const openEditor = useCallback(
    async (article: Article) => {
      setEditorLoading(true);
      setEditingArticle(article);
      navigate({ view: "content", section: activeTab, articleId: article.id });
      try {
        const [workingDoc, versionList] = await Promise.all([
          apiGetWorkingDocument(article.id, article.brandId),
          apiListVersions(article.id, article.brandId),
        ]);
        let resolvedDoc = workingDoc ?? versionList[0]?.content ?? undefined;
        try {
          const backupRaw = localStorage.getItem(`omnirank_unsaved_doc:${article.id}`);
          if (backupRaw) {
            const backup = JSON.parse(backupRaw) as { savedAt?: number; content?: ArticleEnvelope };
            if (backup?.content && backup.content.articleId === article.id) {
              resolvedDoc = backup.content;
            }
          }
        } catch {
          // ignore localStorage read errors
        }
        setEditingWorkingDoc(resolvedDoc);
        setEditingVersions(versionList);
      } finally {
        setEditorLoading(false);
      }
    },
    [activeTab, apiGetWorkingDocument, apiListVersions, navigate]
  );

  // Restore open editor automatically from URL `articleId` after reload
  useEffect(() => {
    if (navState.articleId && !editingArticle && articles.length > 0) {
      const found = articles.find((a) => a.id === navState.articleId && (!brandId || a.brandId === brandId));
      if (found) openEditor(found);
    }
  }, [navState.articleId, editingArticle, articles, openEditor, brandId]);

  const apiAutosave = useCallback(
    async (content: ArticleEnvelope): Promise<void> => {
      if (!editingArticle) return;
      try {
        localStorage.setItem(
          `omnirank_unsaved_doc:${editingArticle.id}`,
          JSON.stringify({ savedAt: Date.now(), content })
        );
      } catch {
        // ignore quota errors
      }
      if (!isLiveSupabase) {
        demoWorkingDocsStore.set(editingArticle.id, content);
      }
      const res = await fetch(
        `/api/articles/${editingArticle.brandId}/${editingArticle.id}/autosave`,
        {
          method: "PUT",
          headers: await getAuthHeaders(isLiveSupabase),
          body: JSON.stringify({ content, organizationId: editingArticle.organizationId }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Autosave failed (${res.status})`);
      }
      if (content.title && content.title.trim() && content.title.trim() !== editingArticle.title) {
        const trimmedTitle = content.title.trim();
        setEditingArticle((prev) => (prev && prev.id === editingArticle.id ? { ...prev, title: trimmedTitle } : prev));
        setArticles((prev) => prev.map((a) => (a.id === editingArticle.id ? { ...a, title: trimmedTitle } : a)));
        fetch(`/api/articles/${editingArticle.brandId}/${editingArticle.id}`, {
          method: "PATCH",
          headers: await getAuthHeaders(isLiveSupabase),
          body: JSON.stringify({ title: trimmedTitle }),
        }).catch(() => {});
      }
      try {
        localStorage.removeItem(`omnirank_unsaved_doc:${editingArticle.id}`);
      } catch {
        // ignore
      }
    },
    [isLiveSupabase, editingArticle]
  );

  const apiCreateVersion = useCallback(
    async (content: ArticleEnvelope, label: string): Promise<ArticleVersion> => {
      if (!editingArticle) throw new Error("No article open");
      const res = await fetch(
        `/api/articles/${editingArticle.brandId}/${editingArticle.id}/versions`,
        {
          method: "POST",
          headers: await getAuthHeaders(isLiveSupabase),
          body: JSON.stringify({ content, label, organizationId: editingArticle.organizationId }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Version creation failed (${res.status})`);
      }
      const data = await res.json();
      if (!isLiveSupabase && data.version) {
        const currentVers = demoVersionsStore.get(editingArticle.id) ?? [];
        demoVersionsStore.set(editingArticle.id, [data.version, ...currentVers]);
      }
      return data.version;
    },
    [isLiveSupabase, editingArticle]
  );

  const apiRestoreVersion = useCallback(
    async (versionId: string): Promise<ArticleEnvelope> => {
      if (!editingArticle) throw new Error("No article open");
      const res = await fetch(
        `/api/articles/${editingArticle.brandId}/${editingArticle.id}/versions/${versionId}/restore`,
        {
          method: "POST",
          headers: await getAuthHeaders(isLiveSupabase),
          body: JSON.stringify({ organizationId: editingArticle.organizationId }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Restore failed (${res.status})`);
      }
      const data = await res.json();
      const restored = data.workingDocument?.content as ArticleEnvelope;
      if (!isLiveSupabase && restored) {
        demoWorkingDocsStore.set(editingArticle.id, restored);
      }
      setEditingWorkingDoc(restored);
      return restored;
    },
    [isLiveSupabase, editingArticle]
  );

  const handleSaveVersion = useCallback(
    async (content: ArticleEnvelope, label: string): Promise<ArticleVersion> => {
      const ver = await apiCreateVersion(content, label);
      setEditingVersions((prev) => [ver, ...prev]);
      return ver;
    },
    [apiCreateVersion]
  );

  // ---- Idea Discovery Manual Ingest Handler ----
  const handleManualIdeaIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brandId) return;
    setIngestingIdea(true);
    setIdeaError(null);
    setIdeaMessage(null);
    try {
      const res = await fetch(`/api/workflow/discovery/${brandId}/manual`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          title: ideaTitle.trim() || undefined,
          notes: ideaNotes.trim() || undefined,
          urls: ideaUrl.trim() ? [ideaUrl.trim()] : [],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to ingest idea");
      setIdeaUrl("");
      setIdeaTitle("");
      setIdeaNotes("");
      setLastAddedIdea(null);
      setIdeaMessage(null);
      setSignalsRefreshKey((k) => k + 1);
      await loadArticles();
    } catch (err: unknown) {
      setIdeaError((err as Error).message);
    } finally {
      setIngestingIdea(false);
    }
  };

  // ---- One-Click Auto-Research & Generate Handler ----
  const handleOneClickAutoGenerate = async () => {
    if (!brandId || (!wizardTopic.trim() && !selectedOpportunityId)) return;
    setWizardBusy(true);
    setWizardError(null);
    setAutoGeneratedResult(null);
    setWizardStatus("Auto-extracting keywords, Brand Brain sources & competitor gaps → building outline → generating complete content…");
    try {
      const seeds = wizardSeeds.split(",").map((s) => s.trim()).filter(Boolean);
      const refUrls = referenceUrlsInput.split(/\n|,/).map((s) => s.trim()).filter((u) => u.startsWith("http"));
      const compUrls = wizardCompetitors.split(/\n|,/).map((s) => s.trim()).filter((u) => u.startsWith("http"));
      const refNotes = referenceNotesInput.split("\n").map((s) => s.trim()).filter(Boolean);

      const res = await fetch(`/api/workflow/auto-generate/${brandId}`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          topic: wizardTopic.trim() || undefined,
          opportunityId: selectedOpportunityId || undefined,
          contentType,
          costMode,
          executionMode,
          preferredModelId: selectedModelId || undefined,
          seedKeywords: seeds,
          referenceUrls: refUrls,
          referenceNotes: refNotes,
          competitorUrls: compUrls,
          requestedDeliverables: selectedDeliverables,
          generateVisualAssets: selectedDeliverables.includes("visual_diagram") || imageCount > 0 || graphCount > 0,
          imageCount,
          graphCount,
          tableCount,
          targetWordCount: contentType === "blog_article" || contentType === "blog_social_package" ? targetWordCount : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Auto-generation failed");

      const createdArt = data.article as Article;
      setAutoGeneratedResult({
        article: createdArt,
        workingDocument: data.workingDocument as ArticleEnvelope,
        autoExtracted: data.autoExtracted,
        modelsUsed: data.modelsUsed,
        totalCostUsd: data.totalCostUsd,
        socialOutputs: data.socialOutputs ?? [],
      });
      setWizardStatus(
        `Generated "${createdArt.title}" (${data.keywordCount ?? 0} keywords · ${data.outlineSections ?? 0} sections · models: ${(data.modelsUsed ?? []).join(", ") || "Smart Routing"}). Preview it below or open in Editor!`
      );
      await loadArticles();
    } catch (err: unknown) {
      setWizardError((err as Error).message);
      setWizardStatus(null);
    } finally {
      setWizardBusy(false);
    }
  };

  // ---- One-Click Auto-Optimize All (SEO + GEO + Brand) ----
  const handleAutoOptimizeAll = async (art: Article) => {
    if (!brandId) return;
    setAutoOptBusyId(art.id);
    setSelectedOptArticleId(art.id);
    try {
      const headers = await getAuthHeaders(isLiveSupabase);
      const [seoRes, geoRes, brandRes] = await Promise.all([
        fetch(`/api/articles/${brandId}/${art.id}/audits/seo`, { method: "POST", headers, body: JSON.stringify({}) }),
        fetch(`/api/articles/${brandId}/${art.id}/audits/geo`, { method: "POST", headers, body: JSON.stringify({}) }),
        fetch(`/api/articles/${brandId}/${art.id}/audits/brand`, { method: "POST", headers, body: JSON.stringify({}) }),
      ]);
      const [seoData, geoData, brandData] = await Promise.all([
        seoRes.json().catch(() => ({})),
        geoRes.json().catch(() => ({})),
        brandRes.json().catch(() => ({})),
      ]);
      const seoScore = seoData.audit?.score ?? seoData.score;
      const geoScore = geoData.audit?.score ?? geoData.score;
      const brandScore = brandData.audit?.score ?? brandData.score;
      setAutoOptResults((prev) => ({
        ...prev,
        [art.id]: {
          seo: typeof seoScore === "number" ? seoScore : undefined,
          geo: typeof geoScore === "number" ? geoScore : undefined,
          brand: typeof brandScore === "number" ? brandScore : undefined,
          summary: "SEO, GEO & Brand audits completed automatically.",
        },
      }));
      await handleSuggestLinks(art);
    } catch {
      // non-fatal
    } finally {
      setAutoOptBusyId(null);
    }
  };

  // ---- Connected Social Accounts Handlers ----
  const handleConnectSocialAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brandId || !newSocialHandle.trim()) return;
    setConnectingSocial(true);
    setPublishFeedback(null);
    try {
      const res = await fetch(`/api/workflow/social-accounts/${brandId}`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          platform: newSocialPlatform,
          accountHandle: newSocialHandle.trim(),
          profileUrl: newSocialProfileUrl.trim(),
          webhookUrl: newSocialWebhookUrl.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to connect social account");
      if (data.account) setSocialAccounts((prev) => [data.account, ...prev]);
      setNewSocialHandle("");
      setNewSocialProfileUrl("");
      setNewSocialWebhookUrl("");
      setPublishFeedback(`Connected ${newSocialPlatform.toUpperCase()} account (${data.account?.accountHandle}).`);
    } catch (err: unknown) {
      setPublishFeedback((err as Error).message);
    } finally {
      setConnectingSocial(false);
    }
  };

  const handleDisconnectSocialAccount = async (accountId: string) => {
    if (!brandId) return;
    try {
      const res = await fetch(`/api/workflow/social-accounts/${brandId}/${accountId}`, {
        method: "DELETE",
        headers: await getAuthHeaders(isLiveSupabase),
      });
      if (res.ok) {
        setSocialAccounts((prev) => prev.filter((a) => a.id !== accountId));
      }
    } catch {
      // non-fatal
    }
  };

  const handlePublishSocialPost = async (out: SocialOutputRow) => {
    if (!brandId || !out.id) return;
    setPublishingSocialId(out.id);
    setPublishFeedback(null);
    try {
      const res = await fetch(`/api/workflow/social/${brandId}/${out.id}/publish`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Social publish failed");
      if (data.published && data.output) {
        setSocialOutputs((prev) => prev.map((p) => (p.id === out.id ? data.output : p)));
        setPublishFeedback(`Published to ${out.platform.toUpperCase()} (${data.accountHandle}) automatically!`);
      } else {
        setPublishFeedback(data.message || `Ready to post on ${out.platform.toUpperCase()}.`);
      }
    } catch (err: unknown) {
      setPublishFeedback((err as Error).message);
    } finally {
      setPublishingSocialId(null);
    }
  };

  // ---- Wizard Step 1: Keyword Intelligence ----
  const handleAnalyzeKeywords = async () => {
    if (!brandId || !wizardTopic.trim()) return;
    setWizardBusy(true);
    setWizardError(null);
    setWizardStatus(null);
    try {
      const refUrls = referenceUrlsInput.split("\n").map((u) => u.trim()).filter(Boolean).slice(0, 3);
      const refNotes = referenceNotesInput.split("\n").map((n) => n.trim()).filter(Boolean);
      const res = await fetch(`/api/workflow/keywords/${brandId}/analyze`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          topic: wizardTopic.trim(),
          seedKeywords: wizardSeeds.split(",").map((s) => s.trim()).filter(Boolean),
          competitorUrls: wizardCompetitors.split("\n").map((u) => u.trim()).filter(Boolean).slice(0, 5),
          referenceUrls: refUrls,
          referenceTexts: refNotes,
          opportunityId: selectedOpportunityId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Keyword analysis failed");
      setKeywordItems(data.items ?? []);
      setKeywordSetId(data.keywordSet?.id ?? null);
      setKeywordSetStatus("draft");
      setOutlineDraft(null);
      setOutlineSections([]);
      setOutlineStatus("draft");
      setWizardStatus(`Generated ${(data.items ?? []).length} source-backed keywords. Select/edit and approve before generating an outline.`);
    } catch (err: unknown) {
      setWizardError((err as Error).message);
    } finally {
      setWizardBusy(false);
    }
  };

  const handleToggleKeywordSelection = async (idx: number) => {
    const item = keywordItems[idx];
    if (!item) return;
    const nextSelected = !(item.selected ?? true);
    const updated = keywordItems.map((k, i) => (i === idx ? { ...k, selected: nextSelected } : k));
    setKeywordItems(updated);
    if (brandId && keywordSetId && item.id) {
      await fetch(`/api/workflow/keywords/${brandId}/${keywordSetId}/items`, {
        method: "PATCH",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({ updates: [{ id: item.id, selected: nextSelected }] }),
      });
    }
  };

  const handleSetPrimaryKeyword = async (idx: number) => {
    const updated = keywordItems.map((k, i) => ({
      ...k,
      keyword_role: i === idx ? "primary" : (k.keyword_role || k.keywordRole) === "primary" ? "secondary" : (k.keyword_role || k.keywordRole),
      keywordRole: i === idx ? "primary" : (k.keyword_role || k.keywordRole) === "primary" ? "secondary" : (k.keyword_role || k.keywordRole),
      selected: i === idx ? true : k.selected,
    }));
    setKeywordItems(updated);
    if (brandId && keywordSetId) {
      const updates = updated
        .filter((k) => k.id)
        .map((k) => ({ id: k.id!, keywordRole: k.keyword_role || k.keywordRole, selected: k.selected ?? true }));
      if (updates.length > 0) {
        await fetch(`/api/workflow/keywords/${brandId}/${keywordSetId}/items`, {
          method: "PATCH",
          headers: await getAuthHeaders(isLiveSupabase),
          body: JSON.stringify({ updates }),
        });
      }
    }
  };

  const handleAddCustomKeyword = async () => {
    const kw = customKeywordInput.trim();
    if (!kw || !brandId || !keywordSetId) return;
    setWizardBusy(true);
    setWizardError(null);
    try {
      const res = await fetch(`/api/workflow/keywords/${brandId}/${keywordSetId}/items`, {
        method: "PATCH",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({ customKeyword: { keyword: kw, keywordRole: "secondary", searchIntent: "informational" } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to add custom keyword");
      if (Array.isArray(data.items)) {
        setKeywordItems(data.items);
      } else {
        setKeywordItems((prev) => [...prev, { keyword: kw, keywordRole: "secondary", searchIntent: "informational", opportunityScore: 75, selected: true, externalMetricsStatus: "not_available" }]);
      }
      setCustomKeywordInput("");
    } catch (err: unknown) {
      setWizardError((err as Error).message);
    } finally {
      setWizardBusy(false);
    }
  };

  const handleApproveKeywordSet = async () => {
    if (!brandId || !keywordSetId) return;
    setWizardBusy(true);
    setWizardError(null);
    try {
      const res = await fetch(`/api/workflow/keywords/${brandId}/${keywordSetId}/approve`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Keyword set approval failed");
      setKeywordSetStatus("approved");
      setWizardStatus("Keyword set approved (immutable). You can now generate the SEO/GEO outline.");
    } catch (err: unknown) {
      setWizardError((err as Error).message);
    } finally {
      setWizardBusy(false);
    }
  };

  // ---- Wizard Step 2: Real OpenRouter SEO/GEO Outline ----
  const handleGenerateOutline = async () => {
    if (!brandId || !wizardTopic.trim()) return;
    if (keywordSetId && keywordSetStatus !== "approved") {
      setWizardError("Approve your keyword set before generating the SEO/GEO outline.");
      return;
    }
    setWizardBusy(true);
    setWizardError(null);
    try {
      const selected = keywordItems.filter((k) => k.selected !== false);
      const primary = selected.find((k) => (k.keyword_role || k.keywordRole) === "primary")?.keyword || wizardTopic.trim();
      const secondary = selected.filter((k) => k.keyword !== primary).map((k) => k.keyword);
      const res = await fetch(`/api/workflow/outlines/${brandId}/generate`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          topic: wizardTopic.trim(),
          primaryKeyword: primary,
          secondaryKeywords: secondary,
          keywordSetId: keywordSetId || undefined,
          costMode,
          preferredModelId: selectedModelId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Outline generation failed");
      setOutlineDraft(data.outline ?? null);
      setOutlineSections(Array.isArray(data.outline?.sections) ? data.outline.sections : []);
      setOutlineStatus("draft");
      setWizardStatus(
        `SEO/GEO outline generated (${data.generationSource === "openrouter_ai" ? `AI: ${data.modelUsed}` : "local fallback"}). Edit sections and approve before full generation.`
      );
    } catch (err: unknown) {
      setWizardError((err as Error).message);
    } finally {
      setWizardBusy(false);
    }
  };

  const handleSaveOutlineEdits = async (nextSections: OutlineSectionRow[]) => {
    setOutlineSections(nextSections);
    if (!brandId || !outlineDraft?.id) return;
    const res = await fetch(`/api/workflow/outlines/${brandId}/${String(outlineDraft.id)}`, {
      method: "PATCH",
      headers: await getAuthHeaders(isLiveSupabase),
      body: JSON.stringify({ sections: nextSections }),
    });
    const data = await res.json();
    if (res.ok && data.outline) {
      setOutlineDraft(data.outline);
      if (data.approvalInvalidated) {
        setOutlineStatus("draft");
        setWizardStatus("Outline modified — created new draft version (re-approval required before generation).");
      }
    }
  };

  const handleApproveOutline = async () => {
    if (!brandId || !outlineDraft?.id) return;
    setWizardBusy(true);
    setWizardError(null);
    try {
      const res = await fetch(`/api/workflow/outlines/${brandId}/${String(outlineDraft.id)}/approve`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Outline approval failed");
      setOutlineDraft(data.outline ?? outlineDraft);
      setOutlineStatus("approved");
      setWizardStatus("SEO/GEO outline approved (immutable). Ready for full AI article generation.");
    } catch (err: unknown) {
      setWizardError((err as Error).message);
    } finally {
      setWizardBusy(false);
    }
  };

  // ---- Wizard Step 3A: REAL AI-First Article Generation via OmniRouter ----
  const handleGenerateAiArticle = async () => {
    if (!brandId || !wizardTopic.trim()) return;
    if (!keywordSetId || keywordSetStatus !== "approved" || !outlineDraft?.id || outlineStatus !== "approved") {
      setWizardError("Approve both the Keyword Set and SEO/GEO Outline before running full AI article generation.");
      return;
    }
    setWizardBusy(true);
    setWizardError(null);
    setWizardStatus("Running AI orchestration pipeline and building article blocks…");
    try {
      const refNotes = [
        ...referenceNotesInput.split("\n").map((n) => n.trim()).filter(Boolean),
        ...referenceUrlsInput.split("\n").map((u) => u.trim()).filter(Boolean).map((u) => `Reference URL: ${u}`),
      ];
      const res = await fetch(`/api/workflow/generate-article/${brandId}`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          title: wizardTopic.trim(),
          contentType,
          keywordSetId,
          outlineId: String(outlineDraft.id),
          opportunityId: selectedOpportunityId || undefined,
          costMode,
          executionMode,
          preferredModelId: selectedModelId || undefined,
          requestedDeliverables: selectedDeliverables,
          generateVisualAssets: selectedDeliverables.includes("visual_diagram"),
          referenceNotes: refNotes,
        }),
      });
      const data = await res.json();
      if (res.status === 202 || data.status === "running") {
        setWizardStatus(`Generation is still running in background (articleId: ${data.articleId}). Please wait a moment and retry.`);
        return;
      }
      if (!res.ok) throw new Error(data.error || "AI article generation failed");

      const created: Article = data.article;
      setArticles((prev) => [created, ...prev]);
      setEditingArticle(created);
      setEditingWorkingDoc(data.workingDocument ?? undefined);
      setEditingVersions(data.version ? [data.version] : []);
      navigate({ view: "content", section: "create", articleId: created.id });
    } catch (err: unknown) {
      setWizardError((err as Error).message);
      setWizardStatus(null);
    } finally {
      setWizardBusy(false);
    }
  };

  // ---- Wizard Step 3B: Explicit Manual Writing (Blank Editor) ----
  const handleCreateManualArticle = async () => {
    if (!brandId || !wizardTopic.trim()) return;
    setWizardBusy(true);
    setWizardError(null);
    try {
      const slug = wizardTopic
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, "")
        .replace(/\s+/g, "-")
        .slice(0, 70);

      const res = await fetch(`/api/articles/${brandId}`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          organizationId: orgId,
          title: wizardTopic.trim(),
          slug,
          locale: "en",
          status: "drafting",
          contentType,
          metadata: { contentType, targetKeyword: keywordItems[0]?.keyword || wizardTopic.trim() },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create article");
      const created: Article = data.article;
      if (!isLiveSupabase) {
        demoArticlesStore.set(brandId, [created, ...(demoArticlesStore.get(brandId) ?? [])]);
      }

      setArticles((prev) => [created, ...prev]);
      openEditor(created);
    } catch (err: unknown) {
      setWizardError((err as Error).message);
    } finally {
      setWizardBusy(false);
    }
  };

  // ---- Optimize: Suggest Internal Links ----
  const handleSuggestLinks = async (art: Article) => {
    if (!brandId) return;
    setLoadingLinks(true);
    try {
      const res = await fetch(`/api/workflow/website-knowledge/${brandId}/suggest-links`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          topic: art.title,
          keywords: [String((art.seo as Record<string, unknown>)?.primaryKeyword || art.title)],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setLinkSuggestions(data.suggestions ?? []);
      }
    } finally {
      setLoadingLinks(false);
    }
  };

  // ---- Publish: Generate Social Pack ----
  const handleGenerateSocial = async () => {
    const art = articles.find((a) => a.id === selectedPubArticleId) || articles[0];
    if (!brandId || !art) return;
    setGeneratingSocial(true);
    setPublishFeedback(null);
    try {
      const res = await fetch(`/api/workflow/social/${brandId}/generate`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          articleId: art.id,
          title: art.title,
          summary: String((art.metadata as Record<string, unknown>)?.summary || `New content piece: ${art.title}`),
          keyTakeaways: [
            `Published by ${currentBrand?.name || "Brand"}`,
            `Core topic: ${art.title}`,
          ],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to generate social drafts");
      setSocialOutputs((prev) => [...(data.outputs ?? []), ...prev]);
      setPublishFeedback("Generated LinkedIn, X, Facebook, and Instagram drafts (manual publish mode).");
    } catch (err: unknown) {
      setPublishFeedback((err as Error).message);
    } finally {
      setGeneratingSocial(false);
    }
  };

  // ---- Guidelines & Quality Checklist Recommendation Agent ----
  const handleFetchGuidelines = useCallback(async (topicOverride?: string) => {
    if (!brandId) return;
    setLoadingGuidelines(true);
    try {
      const res = await fetch(`/api/workflow/guidelines/${brandId}`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          topic: (topicOverride ?? wizardTopic).trim() || currentBrand?.name || "Industry Content Guide",
          contentType,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setGuidelinesData(data);
        if (mediaMode === "ai_recommended" && data.recommendedTargets) {
          setImageCount(data.recommendedTargets.images ?? 3);
          setGraphCount(data.recommendedTargets.graphs ?? 1);
          setTableCount(data.recommendedTargets.tables ?? 1);
        }
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingGuidelines(false);
    }
  }, [brandId, isLiveSupabase, wizardTopic, currentBrand?.name, contentType, mediaMode]);

  // Load Connected WordPress Sites & Growth-Learning Publish-Time Recommendations on Publish tab
  useEffect(() => {
    if (activeTab !== "publish" || !brandId) return;
    let cancelled = false;
    (async () => {
      try {
        const headers = await getAuthHeaders(isLiveSupabase);
        const [wpRes, recRes] = await Promise.all([
          fetch(`/api/publishing/${brandId}/integrations`, { headers }),
          fetch(`/api/growth/${brandId}/learning-recommendations`, { headers }),
        ]);
        if (!cancelled && wpRes.ok) {
          const wpData = await wpRes.json();
          const sites = Array.isArray(wpData.integrations) ? wpData.integrations : [];
          setConnectedWpSites(sites);
          if (sites.length > 0 && !selectedWpIntegrationId) {
            setSelectedWpIntegrationId(sites[0].id);
          }
        }
        if (!cancelled && recRes.ok) {
          const recData = await recRes.json();
          setGrowthPublishRec(recData);
        }
      } catch {
        // non-fatal
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, brandId, isLiveSupabase]);

  // ---- Publish: Authoritative Immediate Publish to Selected WordPress Website ----
  const handlePublishNowArticle = async () => {
    const art = articles.find((a) => a.id === selectedPubArticleId);
    if (!art || !selectedWpIntegrationId) {
      setPublishFeedback("Select both a connected WordPress website and a blog article first.");
      return;
    }
    setPublishingNow(true);
    setPublishFeedback(null);
    try {
      const headers = await getAuthHeaders(isLiveSupabase);
      let versionId = art.approvedVersionId;
      if (!versionId) {
        const detailRes = await fetch(`/api/articles/${brandId}/${art.id}`, { headers });
        if (detailRes.ok) {
          const detailData = await detailRes.json();
          versionId = detailData.versions?.[0]?.id;
        }
      }
      if (!versionId) {
        throw new Error("This article does not have a saved version yet. Open it in the editor and create a version or approve first.");
      }
      const res = await fetch(`/api/publishing/${brandId}/articles/${art.id}/publish`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          versionId,
          integrationId: selectedWpIntegrationId,
          status: art.approvedVersionId ? "publish" : "draft",
          organizationId: orgId,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "WordPress publish failed");
      setPublishFeedback(
        `Synced "${art.title}" to WordPress (${data.status || "published"})${data.remoteUrl ? ` — ${data.remoteUrl}` : ""}.`
      );
      loadArticles();
    } catch (err: unknown) {
      setPublishFeedback((err as Error).message);
    } finally {
      setPublishingNow(false);
    }
  };

  // ---- Publish: Authoritative Article-Level Scheduling (Creates Durable Publishing Job) ----
  const handleScheduleArticle = async () => {
    const art = articles.find((a) => a.id === selectedPubArticleId);
    if (!art || !scheduleDateTime) return;
    setPublishFeedback(null);
    try {
      const res = await fetch(`/api/workflow/schedule/${brandId}/${art.id}`, {
        method: "POST",
        headers: await getAuthHeaders(isLiveSupabase),
        body: JSON.stringify({
          scheduledFor: new Date(scheduleDateTime).toISOString(),
          timezone: scheduleTimezone,
          integrationId: selectedWpIntegrationId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Scheduling requires an approved version, passing server audits, and an active WordPress integration.");
      }
      setPublishFeedback(
        `Reserved durable publishing job (${String(data.job?.id || "").slice(0, 8)}) for "${art.title}" at ${new Date(scheduleDateTime).toLocaleString()} (${scheduleTimezone}).`
      );
      loadArticles();
    } catch (err: unknown) {
      setPublishFeedback((err as Error).message);
    }
  };

  const handleCancelSchedule = async () => {
    const art = articles.find((a) => a.id === selectedPubArticleId);
    if (!art) return;
    setPublishFeedback(null);
    try {
      const res = await fetch(`/api/workflow/schedule/${brandId}/${art.id}`, {
        method: "DELETE",
        headers: await getAuthHeaders(isLiveSupabase),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to cancel schedule");
      setPublishFeedback(`Cancelled scheduled job for "${art.title}" and returned status to approved.`);
      loadArticles();
    } catch (err: unknown) {
      setPublishFeedback((err as Error).message);
    }
  };

  // ============================================================
  // BACKGROUND VIEW MODE (Keeps Floating Editor Alive Across Tabs)
  // ============================================================
  if (isBackgroundView && (!editingArticle || editorDisplayMode !== "floating")) {
    return null;
  }

  // ============================================================
  // EDITOR OVERLAY / VIEW HELPER (Inline, Full-Screen, or Floating Over Any Tab!)
  // ============================================================
  const renderEditorSurface = () => {
    if (!editingArticle) return null;
    const isFullscreen = editorDisplayMode === "fullscreen";
    const isFloating = editorDisplayMode === "floating";

    const containerClass = isFullscreen
      ? "fixed inset-0 z-50 flex flex-col bg-white shadow-2xl"
      : isFloating
        ? "fixed z-50 rounded-2xl border-2 border-indigo-300 bg-white shadow-2xl flex flex-col overflow-hidden"
        : "h-full flex flex-col";

    const floatingStyle: React.CSSProperties | undefined = isFloating
      ? {
          left: `${floatingPos.x}px`,
          top: `${floatingPos.y}px`,
          width: `${Math.min(floatingSize.width, typeof window !== "undefined" ? window.innerWidth - 16 : 840)}px`,
          height: `${Math.min(floatingSize.height, typeof window !== "undefined" ? window.innerHeight - 16 : 580)}px`,
        }
      : undefined;

    return (
      <div className={containerClass} style={floatingStyle} data-editor-mode={editorDisplayMode}>
        <div
          onPointerDown={isFloating ? handleFloatingDragStart : undefined}
          className={`flex items-center gap-2.5 px-4 py-2 border-b border-indigo-100 bg-gradient-to-r from-[#eef2ff] via-white to-[#ecfdf5] shrink-0 ${
            isFloating ? "cursor-move select-none" : ""
          }`}
          title={isFloating ? "Drag header to move floating editor anywhere on screen" : undefined}
        >
          {!isFloating && (
            <button
              type="button"
              onClick={() => {
                setEditorDisplayMode("inline");
                setEditingArticle(null);
                navigate({ view: "content", section: activeTab, articleId: undefined });
                loadArticles();
              }}
              className="flex items-center gap-1.5 text-xs font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 rounded-lg transition cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Content Studio
            </button>
          )}
          {isFloating && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-purple-100 text-purple-700 border border-purple-200 shrink-0">
              <GripHorizontal className="w-3 h-3" />
              Drag Floating Editor
            </span>
          )}
          <span className="text-indigo-200">|</span>
          <span className="text-xs font-semibold text-neutral-800 truncate">{editingArticle.title}</span>
          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full border bg-indigo-50 text-indigo-700 border-indigo-200 shrink-0">
            {editingArticle.status.toUpperCase()}
          </span>

          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (isFloating) {
                  setEditorDisplayMode("inline");
                  if (isBackgroundView) {
                    navigate({ view: "content", section: activeTab, articleId: editingArticle.id });
                  }
                } else {
                  setEditorDisplayMode("floating");
                }
              }}
              title={isFloating ? "Dock editor back into Content Studio" : "Float draggable & resizable editor on top of other tabs"}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                isFloating
                  ? "bg-purple-100 text-purple-800 border-purple-200"
                  : "bg-white text-indigo-700 border-indigo-200 hover:bg-indigo-50"
              }`}
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
              <span>{isFloating ? "Dock Inline" : "Float Over Tabs"}</span>
            </button>
            <button
              type="button"
              onClick={() => setEditorDisplayMode(isFullscreen ? "inline" : "fullscreen")}
              title={isFullscreen ? "Exit full screen" : "Full screen editor"}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                isFullscreen
                  ? "bg-sky-100 text-sky-800 border-sky-200"
                  : "bg-white text-sky-700 border-sky-200 hover:bg-sky-50"
              }`}
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              <span>{isFullscreen ? "Exit Full Screen" : "Full Screen"}</span>
            </button>
            {isFloating && (
              <button
                type="button"
                aria-label="Close floating editor"
                onClick={() => {
                  setEditorDisplayMode("inline");
                  setEditingArticle(null);
                  if (!isBackgroundView) {
                    navigate({ view: "content", section: activeTab, articleId: undefined });
                  }
                  loadArticles();
                }}
                title="Close floating editor"
                className="p-1 rounded-lg text-neutral-500 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {editorLoading ? (
          <div className="flex-1 flex items-center justify-center text-neutral-400 text-sm">
            Loading editor…
          </div>
        ) : (
          <div className="flex-1 overflow-hidden relative">
            <ArticleEditorView
              key={editingArticle.id}
              articleId={editingArticle.id}
              brandId={editingArticle.brandId}
              organizationId={editingArticle.organizationId}
              userId={userId}
              initialTitle={editingArticle.title}
              initialContent={editingWorkingDoc}
              initialVersions={editingVersions}
              onAutosave={apiAutosave}
              onSaveVersion={handleSaveVersion}
              onRestoreVersion={apiRestoreVersion}
              displayMode={editorDisplayMode}
              onChangeDisplayMode={(nextMode) => {
                setEditorDisplayMode(nextMode);
                if (nextMode === "inline" && isBackgroundView) {
                  navigate({ view: "content", section: activeTab, articleId: editingArticle.id });
                }
              }}
              onOpenCostBreakdown={() => openCostModal(editingArticle.id, editingArticle.title)}
            />
          </div>
        )}

        {/* Interactive Resize Handles for Floating Window */}
        {isFloating && (
          <>
            <div
              onPointerDown={(e) => handleFloatingResizeStart(e, "e")}
              className="absolute top-10 right-0 bottom-4 w-2 cursor-ew-resize"
              title="Drag edge to resize width"
            />
            <div
              onPointerDown={(e) => handleFloatingResizeStart(e, "s")}
              className="absolute left-4 right-4 bottom-0 h-2 cursor-ns-resize"
              title="Drag edge to resize height"
            />
            <div
              data-testid="floating-editor-resize-handle"
              onPointerDown={(e) => handleFloatingResizeStart(e, "se")}
              title="Drag corner to resize floating editor"
              className="absolute bottom-0 right-0 w-5 h-5 cursor-nwse-resize flex items-end justify-end p-1 bg-indigo-50/90 border-tl rounded-tl-lg border-t border-l border-indigo-200"
            >
              <svg className="w-2.5 h-2.5 text-indigo-500" viewBox="0 0 10 10" fill="currentColor">
                <circle cx="8" cy="8" r="1.3" />
                <circle cx="4" cy="8" r="1.3" />
                <circle cx="8" cy="4" r="1.3" />
              </svg>
            </div>
          </>
        )}
      </div>
    );
  };

  if (isBackgroundView) {
    return editingArticle && (editorDisplayMode === "floating" || editorDisplayMode === "fullscreen")
      ? renderEditorSurface()
      : null;
  }

  if (editingArticle && editorDisplayMode !== "floating") {
    return renderEditorSurface();
  }

  // ============================================================
  // CONTENT STUDIO 4-TAB WORKSPACE
  // ============================================================
  const studioTabs: Array<{ id: ContentStudioSection; label: string; icon: typeof Kanban }> = [
    { id: "pipeline", label: "Ideas & Pipeline", icon: Kanban },
    { id: "create", label: "Canvas", icon: Wand2 },
    { id: "optimize", label: "Optimize", icon: ShieldCheck },
    { id: "publish", label: "Publish", icon: Send },
  ];

  return (
    <div id="content-view" className="h-full flex flex-col">
      {/* Keep Floating Editor rendered right on top of Content Studio tabs when floating! */}
      {editingArticle && editorDisplayMode === "floating" && renderEditorSurface()}

      {/* Studio Sub-Navigation Bar */}
      <div className="bg-white border-b border-neutral-200 px-6 py-3 flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-2">
          <FileText className="w-4 h-4 text-indigo-600" />
          <h1 className="text-sm font-bold text-neutral-900">Content Studio</h1>
          <span className="text-neutral-300">·</span>
          <div className="flex items-center gap-1" role="tablist" aria-label="Content Studio Sections">
            {studioTabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`content-tab-${tab.id}`}
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                    isActive
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "text-neutral-600 hover:bg-neutral-100"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <button
          id="new-content-cta"
          onClick={() => setActiveTab("create")}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 transition cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Content</span>
        </button>
      </div>

      {/* Active Studio Section */}
      <div className="flex-1 overflow-y-auto">
        {activeTab === "pipeline" && (
          <div className="space-y-4">
            <div className="px-6 pt-5 max-w-7xl mx-auto space-y-4">
              <PageTutorial
                pageKey="content-pipeline"
                title="Start Here: Content Pipeline & AI Signal Discovery"
                subtitle="Turn brand intelligence and web sources into ready-to-write content cards."
                steps={[
                  {
                    title: "Set up Brand Brain first",
                    description: "Auto-fill your Brand Brain from your website, social pages, or docs so ideas match your voice.",
                    targetSelector: "#nav-item-brand-brain",
                    actionLabel: "Open Brand Brain",
                    onAction: () => navigate({ view: "brand-brain", section: "profile" }),
                  },
                  {
                    title: "Add Ideas or Detect Signals",
                    description: "Paste a URL here to auto-fetch it into Ideation, or switch to AI Signals to scan content gaps.",
                    targetSelector: "[data-tour='pipeline-idea-input'], #content-view",
                  },
                  {
                    title: "Write in Canvas or Editor",
                    description: "Click 'Write in Canvas' on any Ideation card for 1-click AI generation, or open the Canvas tab directly.",
                    targetSelector: "#content-tab-create, #nav-item-content",
                    actionLabel: "Go to Canvas",
                    onAction: () => setActiveTab("create"),
                  },
                ]}
              />

              <form
                data-tour="pipeline-idea-input"
                onSubmit={handleManualIdeaIngest}
                className="p-4 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-semibold text-neutral-800">
                    <Sparkles className="w-4 h-4 text-indigo-600" />
                    <span>Idea Discovery Agent — Add URL, Multi-Source, or Original Idea</span>
                  </div>
                  <span className="text-[11px] text-neutral-400">
                    URL-only mode auto-retrieves title & metadata
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
                  <input
                    type="url"
                    value={ideaUrl}
                    onChange={(e) => setIdeaUrl(e.target.value)}
                    placeholder="Source URL (optional — auto-retrieves title)"
                    className="px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <input
                    type="text"
                    value={ideaTitle}
                    onChange={(e) => setIdeaTitle(e.target.value)}
                    placeholder="Or enter original idea title"
                    className="px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <input
                    type="text"
                    value={ideaNotes}
                    onChange={(e) => setIdeaNotes(e.target.value)}
                    placeholder="Angle / notes (optional)"
                    className="px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="submit"
                    disabled={ingestingIdea || (!ideaUrl.trim() && !ideaTitle.trim() && !ideaNotes.trim())}
                    className="px-4 py-2 rounded-lg bg-indigo-600 text-white font-medium hover:bg-indigo-700 disabled:opacity-50 transition cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    {ingestingIdea ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                    <span>Add to Pipeline</span>
                  </button>
                </div>
                {ideaError && <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 px-3 py-2 rounded-lg">{ideaError}</div>}
              </form>
            </div>

            {/* Kanban Pipeline Board */}
            <OpportunitiesView
              key={signalsRefreshKey}
              onOpenArticle={openEditor}
              onArticlesChanged={loadArticles}
              onWriteInCanvas={(art) => {
                const meta = (art.metadata ?? {}) as Record<string, unknown>;
                const oppId = (art as unknown as { opportunityId?: string; opportunity_id?: string }).opportunityId
                  || (art as unknown as { opportunity_id?: string }).opportunity_id;
                if (oppId) setSelectedOpportunityId(oppId);
                setWizardTopic(art.title || "");
                if (typeof meta.targetUrl === "string" && meta.targetUrl) {
                  setReferenceUrlsInput(meta.targetUrl);
                }
                if (typeof meta.summary === "string" && meta.summary) {
                  setReferenceNotesInput(meta.summary);
                }
                setAutoGeneratedResult(null);
                setActiveTab("create");
              }}
            />
          </div>
        )}

        {activeTab === "create" && (
          <div className="p-6 max-w-5xl mx-auto space-y-6">
            <PageTutorial
              pageKey="content-canvas"
              title="Canvas: 1-Click or Step-by-Step Content Generation"
              subtitle="Generate complete SEO/GEO blogs, tables, visual diagrams, and social packages."
              steps={[
                {
                  title: "Pick an Idea or Enter Topic",
                  description: "Select any card from your Pipeline dropdown or type a fresh topic.",
                  targetSelector: "[data-tour='canvas-topic-card']",
                },
                {
                  title: "Choose Format, Visuals & Guidelines",
                  description: "Select Blog Article or Social Package, pick Images/Graphs/Tables, and load latest SEO/GEO guidelines.",
                  targetSelector: "[data-tour='canvas-media-bar'], [data-tour='canvas-topic-card']",
                },
                {
                  title: "Generate & Open in Editor",
                  description: "Click Generate Complete Content — then open in the BlockNote Editor to refine, audit, and publish.",
                  targetSelector: "#one-click-auto-generate-btn",
                },
              ]}
            />

            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-neutral-900">AI-First Content Creation Wizard</h2>
                <p className="text-xs text-neutral-500">
                  Choose content type, analyze source-backed keywords &amp; competitor gaps, approve an SEO/GEO outline, select routing mode, and launch into the BlockNote editor. Live model &amp; exact cost appear inline after each step.
                </p>
              </div>
            </div>

            {wizardError && (
              <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{wizardError}</span>
              </div>
            )}
            {wizardStatus && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{wizardStatus}</span>
              </div>
            )}

            {/* Content Blueprint: Effortless 1-Click Auto-Create */}
            <div
              data-tour="canvas-topic-card"
              className="p-5 rounded-2xl bg-white border border-indigo-200/80 shadow-xs space-y-4 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-neutral-100">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white flex items-center justify-center shadow-xs">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-neutral-900 text-sm">Content Blueprint</span>
                    </div>
                    <p className="text-[11px] text-neutral-500 mt-0.5">
                      Pick a Pipeline idea or enter a topic — OmniRank auto-extracts keywords, sources, competitor gaps, outline &amp; full content.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAdvancedCreate((v) => !v)}
                  className="px-2.5 py-1.5 rounded-lg border border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100 font-medium cursor-pointer"
                >
                  {showAdvancedCreate ? "Hide Advanced Options" : "Advanced / Step-by-Step Options"}
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                {CONTENT_TYPES.map((ct) => (
                  <button
                    key={ct.id}
                    type="button"
                    onClick={() => setContentType(ct.id)}
                    className={`px-3 py-1.5 rounded-lg border font-medium cursor-pointer transition ${
                      contentType === ct.id
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "bg-white text-neutral-700 border-neutral-300 hover:bg-neutral-50"
                    }`}
                  >
                    {ct.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-medium text-neutral-700">
                    Fetch from Ideas &amp; Pipeline ({opportunitiesList.length} available)
                  </label>
                  <select
                    value={selectedOpportunityId}
                    onChange={(e) => {
                      const oppId = e.target.value;
                      setSelectedOpportunityId(oppId);
                      const opp = opportunitiesList.find((o) => o.id === oppId);
                      if (opp) {
                        setWizardTopic(opp.title);
                        if (opp.targetUrl) setReferenceUrlsInput(opp.targetUrl);
                        if (opp.summary) setReferenceNotesInput(opp.summary);
                      }
                    }}
                    className="w-full px-3 py-2 border border-indigo-300 rounded-lg bg-indigo-50/40 font-medium text-neutral-900"
                  >
                    <option value="">-- Pick an Idea from Ideas &amp; Pipeline (or type below) --</option>
                    {opportunitiesList.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="font-medium text-neutral-700">Idea / Topic *</label>
                  <input
                    type="text"
                    value={wizardTopic}
                    onChange={(e) => setWizardTopic(e.target.value)}
                    placeholder="e.g. How to choose a tech stack, top coding tools and technologies"
                    className="w-full px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

            {/* Multi-Visuals & Guidelines Recommendation Agent Bar */}
              {(contentType === "blog_article" || contentType === "blog_social_package") && (
                <div
                  data-tour="canvas-media-bar"
                  className="p-3.5 rounded-xl bg-gradient-to-r from-indigo-50/60 via-white to-emerald-50/50 border border-indigo-200/70 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-neutral-800">Visuals, Graphs &amp; Tables</span>
                      <div className="inline-flex rounded-lg border border-indigo-200 bg-white p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            setMediaMode("ai_recommended");
                            if (guidelinesData?.recommendedTargets) {
                              setImageCount(guidelinesData.recommendedTargets.images);
                              setGraphCount(guidelinesData.recommendedTargets.graphs);
                              setTableCount(guidelinesData.recommendedTargets.tables);
                            } else {
                              setImageCount(3);
                              setGraphCount(1);
                              setTableCount(1);
                            }
                          }}
                          className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                            mediaMode === "ai_recommended" ? "bg-indigo-600 text-white" : "text-stone-600"
                          }`}
                        >
                          AI Recommended
                        </button>
                        <button
                          type="button"
                          onClick={() => setMediaMode("custom")}
                          className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                            mediaMode === "custom" ? "bg-indigo-600 text-white" : "text-stone-600"
                          }`}
                        >
                          Custom Counts
                        </button>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleFetchGuidelines()}
                      disabled={loadingGuidelines || !brandId}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 font-semibold hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                    >
                      {loadingGuidelines ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                      <span>{loadingGuidelines ? "Fetching Latest SEO/GEO Guidelines…" : "SEO/GEO Guidelines & Quality Checklist"}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px]">
                    <div className="bg-white rounded-lg border border-stone-200 px-3 py-2 flex items-center justify-between">
                      <span className="font-medium text-stone-700">Images</span>
                      <select
                        value={imageCount}
                        onChange={(e) => {
                          setMediaMode("custom");
                          setImageCount(Number(e.target.value));
                        }}
                        className="font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5"
                      >
                        {[1, 2, 3, 4].map((n) => (
                          <option key={n} value={n}>{n}</option>
                        ))}
                      </select>
                    </div>
                    <div className="bg-white rounded-lg border border-stone-200 px-3 py-2 flex items-center justify-between">
                      <span className="font-medium text-stone-700">Graphs / Charts</span>
                      <select
                        value={graphCount}
                        onChange={(e) => {
                          setMediaMode("custom");
                          setGraphCount(Number(e.target.value));
                        }}
                        className="font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5"
                      >
                        {[0, 1, 2].map((n) => (
                          <option key={n} value={n}>{n}</option>
                        ))}
                      </select>
                    </div>
                    <div className="bg-white rounded-lg border border-stone-200 px-3 py-2 flex items-center justify-between">
                      <span className="font-medium text-stone-700">Data Tables</span>
                      <select
                        value={tableCount}
                        onChange={(e) => {
                          setMediaMode("custom");
                          setTableCount(Number(e.target.value));
                        }}
                        className="font-bold text-sky-700 bg-sky-50 border border-sky-200 rounded px-1.5 py-0.5"
                      >
                        {[0, 1, 2].map((n) => (
                          <option key={n} value={n}>{n}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {guidelinesData?.guidelines && guidelinesData.guidelines.length > 0 && (
                    <div className="pt-2 border-t border-indigo-100 space-y-2">
                      <div className="flex items-center justify-between flex-wrap gap-1">
                        <span className="text-[11px] font-bold text-indigo-900">
                          Active Pre-Write &amp; QC Checklist ({guidelinesData.niche || "Brand Niche"} · Audience: {guidelinesData.audience || "Core Readers"})
                        </span>
                        <span className="text-[10px] text-emerald-700 font-semibold">
                          Auto-enforced in writing &amp; QC audits
                        </span>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {guidelinesData.guidelines.map((g) => (
                          <div key={g.id} className="p-2.5 rounded-lg bg-white border border-indigo-100 space-y-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-semibold text-stone-900">{g.title}</span>
                              {g.target && (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold shrink-0">
                                  {g.target}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-stone-600 leading-snug">{g.guidance}</p>
                            <div className="text-[10px] text-stone-400">
                              Ref:{" "}
                              {g.referenceUrl ? (
                                <a
                                  href={g.referenceUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-indigo-600 hover:underline font-medium"
                                >
                                  {g.reference} ↗
                                </a>
                              ) : (
                                g.reference
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                      {guidelinesData.googleUpdates?.updates && guidelinesData.googleUpdates.updates.length > 0 && (
                        <div className="p-2.5 rounded-lg bg-sky-50/70 border border-sky-200 space-y-1">
                          <div className="flex items-center justify-between text-[10px] font-bold text-sky-900">
                            <span>Live Google Search Central Blog Updates (Auto-Applied to Writing)</span>
                            <a
                              href="https://developers.google.com/search/blog"
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-indigo-700 hover:underline"
                            >
                              developers.google.com/search/blog ↗
                            </a>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {guidelinesData.googleUpdates.updates.slice(0, 3).map((u, idx) => (
                              <a
                                key={idx}
                                href={u.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2 py-0.5 rounded bg-white border border-sky-200 text-[10px] text-sky-900 hover:border-indigo-400 font-medium"
                              >
                                {u.publishedAt}: {u.title} ↗
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                      {guidelinesData.growthLearningNote && (
                        <div className="p-2 rounded-lg bg-amber-50/80 border border-amber-200 text-[11px] text-amber-900">
                          <strong>Growth Self-Learning Signal:</strong> {guidelinesData.growthLearningNote}
                        </div>
                      )}
                      <ActionCostBadge
                        label="Guidelines Agent"
                        telemetry={{
                          engine: "deterministic_engine",
                          model: "OmniRank Guidelines & Brand Engine (Local — No AI Call)",
                          costUsd: 0,
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  id="one-click-auto-generate-btn"
                  onClick={handleOneClickAutoGenerate}
                  disabled={wizardBusy || (!wizardTopic.trim() && !selectedOpportunityId)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  {wizardBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  <span>{wizardBusy ? "Auto-Researching & Generating…" : "Auto-Research & Generate Complete Content"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleCreateManualArticle}
                  disabled={wizardBusy || !wizardTopic.trim()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-neutral-300 bg-white text-neutral-700 font-medium hover:bg-neutral-50 disabled:opacity-50 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Write Manually</span>
                </button>
              </div>

              {showAdvancedCreate && (
                <div className="pt-4 mt-2 border-t border-neutral-200 space-y-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                    Optional Manual Overrides (Leave blank to let AI auto-extract)
                  </div>
                  {(contentType === "blog_article" || contentType === "blog_social_package") && (
                    <div className="p-3 rounded-xl bg-indigo-50/40 border border-indigo-200/70 flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <label className="font-semibold text-neutral-800 block">Target Blog Article Length (Words)</label>
                        <span className="text-[11px] text-neutral-500">Choose your desired word count for the generated blog post.</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {[
                          { label: "Short (~600)", words: 600 },
                          { label: "Standard (~1,200)", words: 1200 },
                          { label: "In-Depth (~1,800)", words: 1800 },
                          { label: "Deep Guide (~2,500)", words: 2500 },
                        ].map((preset) => (
                          <button
                            key={preset.words}
                            type="button"
                            onClick={() => setTargetWordCount(preset.words)}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition ${
                              targetWordCount === preset.words
                                ? "bg-indigo-600 text-white border-indigo-600"
                                : "bg-white text-neutral-700 border-neutral-300 hover:bg-neutral-50"
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                        <input
                          type="number"
                          min={300}
                          max={5000}
                          step={100}
                          value={targetWordCount}
                          onChange={(e) => setTargetWordCount(Math.max(300, Math.min(5000, Number(e.target.value) || 1200)))}
                          className="w-20 px-2 py-1 border border-neutral-300 rounded-lg bg-white text-center font-semibold text-neutral-800"
                          title="Custom word count (300 - 5000)"
                        />
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="font-medium text-neutral-700">Seed Keywords (comma-separated)</label>
                      <input
                        type="text"
                        value={wizardSeeds}
                        onChange={(e) => setWizardSeeds(e.target.value)}
                        placeholder="Auto-extracted from idea if left blank"
                        className="w-full px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="font-medium text-neutral-700">Reference URLs (up to 3, one per line)</label>
                      <textarea
                        rows={2}
                        value={referenceUrlsInput}
                        onChange={(e) => setReferenceUrlsInput(e.target.value)}
                        placeholder="Auto-loaded from Pipeline Idea & Brand Brain if left blank"
                        className="w-full px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="font-medium text-neutral-700">Reference Notes / Collection Context</label>
                      <textarea
                        rows={2}
                        value={referenceNotesInput}
                        onChange={(e) => setReferenceNotesInput(e.target.value)}
                        placeholder="Auto-synthesized from Brand Brain & Idea if left blank"
                        className="w-full px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="font-medium text-neutral-700">Competitor URLs for Content-Gap Analysis</label>
                      <textarea
                        rows={2}
                        value={wizardCompetitors}
                        onChange={(e) => setWizardCompetitors(e.target.value)}
                        placeholder="Auto-loaded from Brand Brain competitors if left blank"
                        className="w-full px-3 py-2 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="font-medium text-neutral-700">Included Content Elements</label>
                    <div className="flex flex-wrap gap-3">
                      {[
                        { id: "table", label: "Summary Table" },
                        { id: "comparison_table", label: "Comparison Matrix" },
                        { id: "citations", label: "Verified Citations" },
                        { id: "visual_diagram", label: "SVG Workflow Diagram" },
                        { id: "internal_links", label: "Intelligent Internal Links" },
                      ].map((deliv) => (
                        <label key={deliv.id} className="inline-flex items-center gap-1.5 cursor-pointer text-neutral-700">
                          <input
                            type="checkbox"
                            checked={selectedDeliverables.includes(deliv.id)}
                            onChange={(e) => {
                              setSelectedDeliverables((prev) =>
                                e.target.checked ? [...prev, deliv.id] : prev.filter((d) => d !== deliv.id)
                              );
                            }}
                          />
                          <span>{deliv.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAnalyzeKeywords}
                      disabled={wizardBusy || !wizardTopic.trim()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-neutral-800 text-white font-medium hover:bg-neutral-900 disabled:opacity-50 cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>Step-by-Step: Analyze Keywords</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleGenerateOutline}
                      disabled={wizardBusy || !wizardTopic.trim()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 font-medium hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
                    >
                      <ListChecks className="w-3.5 h-3.5" />
                      <span>Step-by-Step: Generate Outline</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Same-Screen Generated Content Preview + Pipeline Next Steps */}
            {autoGeneratedResult && (
              <div className="p-5 rounded-xl bg-emerald-50/50 border-2 border-emerald-300 shadow-xs space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                      Generated Content Ready
                    </div>
                    <h3 className="text-base font-bold text-neutral-900 mt-0.5">{autoGeneratedResult.article.title}</h3>
                    <ActionCostBadge
                      label="Generation Model"
                      telemetry={{
                        engine: (autoGeneratedResult.modelsUsed?.length ?? 0) > 0 ? "openrouter_ai" : "deterministic_engine",
                        model: (autoGeneratedResult.modelsUsed ?? []).join(", ") || "OpenRouter Smart Routing",
                        costUsd: autoGeneratedResult.totalCostUsd ?? 0,
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEditor(autoGeneratedResult.article)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Open in Content Editor</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedOptArticleId(autoGeneratedResult.article.id);
                        setActiveTab("optimize");
                        handleAutoOptimizeAll(autoGeneratedResult.article);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 text-white font-semibold hover:bg-amber-700 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Auto-Optimize (SEO / GEO)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPubArticleId(autoGeneratedResult.article.id);
                        setActiveTab("publish");
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Go to Publish</span>
                    </button>
                  </div>
                </div>

                {autoGeneratedResult.autoExtracted && (
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 text-neutral-700">
                      Auto Seeds: <b>{autoGeneratedResult.autoExtracted.seedKeywords.slice(0, 4).join(", ")}</b>
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 text-neutral-700">
                      Models: <b>{(autoGeneratedResult.modelsUsed ?? []).join(" → ") || "Smart Routing"}</b>
                    </span>
                    {typeof autoGeneratedResult.totalCostUsd === "number" && (
                      <span className="px-2 py-0.5 rounded bg-emerald-100 border border-emerald-300 text-emerald-900">
                        Direct AI Cost: <b>${autoGeneratedResult.totalCostUsd.toFixed(5)}</b>
                      </span>
                    )}
                  </div>
                )}

                <div className="p-4 rounded-lg bg-white border border-emerald-200 space-y-2 max-h-64 overflow-y-auto">
                  {(autoGeneratedResult.workingDocument?.document?.blocks ?? []).slice(0, 8).map((blk) => {
                    const txt = String((blk.content as Record<string, unknown>)?.text || (blk.content as Record<string, unknown>)?.caption || "");
                    if (!txt) return null;
                    if (blk.type === "heading") {
                      return <div key={blk.id} className="font-bold text-neutral-900 text-sm pt-1">{txt}</div>;
                    }
                    return <p key={blk.id} className="text-neutral-700 leading-relaxed">{txt}</p>;
                  })}
                </div>

                {(autoGeneratedResult.socialOutputs?.length ?? 0) > 0 && (
                  <div className="space-y-2">
                    <div className="font-semibold text-neutral-800">
                      Auto-Generated Social Posts ({autoGeneratedResult.socialOutputs!.length} platforms ready in Publish)
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {autoGeneratedResult.socialOutputs!.map((s, idx) => (
                        <div key={s.id || idx} className="p-3 rounded-lg bg-white border border-neutral-200 space-y-1">
                          <div className="font-bold uppercase text-indigo-700 text-[11px]">{s.platform}</div>
                          <p className="text-neutral-700 line-clamp-3 whitespace-pre-wrap">{s.body}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Step 2: Source-Backed Keywords (Interactive Selection, Custom Add & Approval) */}
            {keywordItems.length > 0 && (
              <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-lg bg-sky-100 text-sky-700 inline-flex items-center justify-center">
                      <Search className="w-3.5 h-3.5" />
                    </span>
                    <span className="font-bold text-neutral-900 text-sm">Keyword Intelligence Radar</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                      100-pt Transparency Score
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded font-medium ${
                        keywordSetStatus === "approved"
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : "bg-amber-50 text-amber-700 border border-amber-200"
                      }`}
                    >
                      {keywordSetStatus.toUpperCase()}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {keywordSetStatus !== "approved" && (
                      <button
                        type="button"
                        id="approve-keywords-btn"
                        onClick={handleApproveKeywordSet}
                        disabled={wizardBusy}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-medium hover:bg-emerald-700 cursor-pointer"
                      >
                        Approve Keyword Set
                      </button>
                    )}
                  </div>
                </div>
                {keywordSetStatus !== "approved" && (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={customKeywordInput}
                      onChange={(e) => setCustomKeywordInput(e.target.value)}
                      placeholder="Add custom keyword…"
                      className="flex-1 px-3 py-1.5 border border-neutral-300 rounded-lg"
                    />
                    <button
                      type="button"
                      onClick={handleAddCustomKeyword}
                      disabled={wizardBusy || !customKeywordInput.trim()}
                      className="px-3 py-1.5 rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 font-medium cursor-pointer"
                    >
                      Add Keyword
                    </button>
                  </div>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-200 text-neutral-500">
                        <th className="py-1.5 pr-2">Use</th>
                        <th className="py-1.5 pr-3">Keyword</th>
                        <th className="py-1.5 pr-3">Role</th>
                        <th className="py-1.5 pr-3">Intent</th>
                        <th className="py-1.5 pr-3">Score</th>
                        <th className="py-1.5">External Metrics</th>
                      </tr>
                    </thead>
                    <tbody>
                      {keywordItems.slice(0, 12).map((kw, i) => {
                        const role = kw.keyword_role || kw.keywordRole || "secondary";
                        return (
                          <tr key={kw.id || i} className="border-b border-neutral-100">
                            <td className="py-1.5 pr-2">
                              <input
                                type="checkbox"
                                checked={kw.selected !== false}
                                disabled={keywordSetStatus === "approved"}
                                onChange={() => handleToggleKeywordSelection(i)}
                              />
                            </td>
                            <td className="py-1.5 pr-3 font-medium text-neutral-800">{kw.keyword}</td>
                            <td className="py-1.5 pr-3 capitalize">
                              {role === "primary" ? (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold">Primary</span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={keywordSetStatus === "approved"}
                                  onClick={() => handleSetPrimaryKeyword(i)}
                                  className="text-neutral-500 hover:text-indigo-600 underline cursor-pointer disabled:no-underline"
                                >
                                  {role} (make primary)
                                </button>
                              )}
                            </td>
                            <td className="py-1.5 pr-3 capitalize text-neutral-600">{kw.search_intent || kw.searchIntent}</td>
                            <td className="py-1.5 pr-3 font-semibold text-indigo-700">{kw.opportunity_score ?? kw.opportunityScore}/100</td>
                            <td className="py-1.5 text-neutral-500">
                              {(kw.external_metrics_status || kw.externalMetricsStatus) === "gsc_live" ? "GSC Live" : "Not Available"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Step 3: Editable & Approvable SEO/GEO Outline */}
            {outlineDraft && (
              <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-lg bg-violet-100 text-violet-700 inline-flex items-center justify-center">
                      <ListChecks className="w-3.5 h-3.5" />
                    </span>
                    <span className="font-bold text-neutral-900 text-sm">SEO / GEO Structure Studio</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-violet-50 text-violet-700 border border-violet-200">
                      Editable Blueprint
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded font-medium ${
                        outlineStatus === "approved"
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : "bg-amber-50 text-amber-700 border border-amber-200"
                      }`}
                    >
                      {outlineStatus.toUpperCase()}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        handleSaveOutlineEdits([
                          ...outlineSections,
                          { id: `sec-${Date.now()}`, heading: "New Section", level: 2, goal: "Describe section objective", estimatedWords: 200 },
                        ])
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-neutral-300 bg-white hover:bg-neutral-50 font-medium cursor-pointer"
                    >
                      + Add Section
                    </button>
                    {outlineStatus !== "approved" && (
                      <button
                        type="button"
                        id="approve-outline-btn"
                        onClick={handleApproveOutline}
                        disabled={wizardBusy}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-medium hover:bg-emerald-700 cursor-pointer"
                      >
                        Approve Outline
                      </button>
                    )}
                  </div>
                </div>
                <div className="text-neutral-700 font-medium">SEO Title: {String(outlineDraft.seo_title || outlineDraft.seoTitle || "")}</div>
                <div className="space-y-2 pt-1">
                  {outlineSections.map((sec, idx) => (
                    <div key={sec.id || idx} className="p-3 rounded-lg bg-neutral-50 border border-neutral-200 space-y-1.5">
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={sec.heading}
                          onChange={(e) => {
                            const next = outlineSections.map((s, i) => (i === idx ? { ...s, heading: e.target.value } : s));
                            setOutlineSections(next);
                          }}
                          onBlur={() => handleSaveOutlineEdits(outlineSections)}
                          className="flex-1 px-2 py-1 border border-neutral-300 rounded bg-white font-semibold text-neutral-800"
                        />
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => {
                            const copy = [...outlineSections];
                            [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
                            handleSaveOutlineEdits(copy);
                          }}
                          className="px-2 py-1 border border-neutral-300 rounded bg-white disabled:opacity-40 cursor-pointer"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          disabled={idx === outlineSections.length - 1}
                          onClick={() => {
                            const copy = [...outlineSections];
                            [copy[idx + 1], copy[idx]] = [copy[idx], copy[idx + 1]];
                            handleSaveOutlineEdits(copy);
                          }}
                          className="px-2 py-1 border border-neutral-300 rounded bg-white disabled:opacity-40 cursor-pointer"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveOutlineEdits(outlineSections.filter((_, i) => i !== idx))}
                          className="px-2 py-1 border border-rose-200 text-rose-600 rounded bg-white hover:bg-rose-50 cursor-pointer"
                        >
                          ✕
                        </button>
                      </div>
                      <input
                        type="text"
                        value={sec.goal}
                        onChange={(e) => {
                          const next = outlineSections.map((s, i) => (i === idx ? { ...s, goal: e.target.value } : s));
                          setOutlineSections(next);
                        }}
                        onBlur={() => handleSaveOutlineEdits(outlineSections)}
                        className="w-full px-2 py-1 border border-neutral-200 rounded bg-white text-[11px] text-neutral-600"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* AI Engine & Model Routing (shown in Advanced / Step-by-Step mode) */}
            {(showAdvancedCreate || outlineSections.length > 0) && (
            <div className="p-5 rounded-2xl bg-white border border-violet-200/80 shadow-xs space-y-4 text-xs">
              <div className="flex items-center gap-2.5 pb-2 border-b border-neutral-100">
                <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-violet-600 to-fuchsia-600 text-white flex items-center justify-center shadow-xs">
                  <Wand2 className="w-3.5 h-3.5" />
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-neutral-900 text-sm">AI Engine &amp; Model Routing</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-violet-50 text-violet-700 border border-violet-200">
                    OmniRouter Studio
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="font-medium text-neutral-700">Cost Mode</label>
                  <select
                    value={costMode}
                    onChange={(e) => setCostMode(e.target.value as typeof costMode)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-lg bg-white"
                  >
                    <option value="free_only">Free Only ($0.00)</option>
                    <option value="economy_within_budget">Economy Within $5 Budget</option>
                    <option value="quality_within_budget">Quality Within $5 Budget</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="font-medium text-neutral-700">Orchestration Mode</label>
                  <select
                    value={executionMode}
                    onChange={(e) => setExecutionMode(e.target.value as typeof executionMode)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-lg bg-white"
                  >
                    <option value="automatic">Automatic (OmniRouter)</option>
                    <option value="single_model">Single Model</option>
                    <option value="multi_agent">Multi-Agent Pipeline</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="font-medium text-neutral-700">AI Model Selection ({catalogModels.length})</label>
                  <select
                    value={selectedModelId}
                    onChange={(e) => setSelectedModelId(e.target.value)}
                    className="w-full px-3 py-2 border border-neutral-300 rounded-lg bg-white"
                  >
                    <option value="">Auto (Complexity-Based Routing)</option>
                    {catalogModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} {m.isFree ? "(Free)" : `($${m.promptPricePerMillion}/1M)`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100">
                <button
                  type="button"
                  onClick={handleCreateManualArticle}
                  disabled={wizardBusy || !wizardTopic.trim()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-neutral-300 bg-white text-neutral-800 font-medium hover:bg-neutral-50 disabled:opacity-50 cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Write Manually (Blank Editor)</span>
                </button>
                <button
                  type="button"
                  id="generate-ai-article-btn"
                  onClick={handleGenerateAiArticle}
                  disabled={wizardBusy || !wizardTopic.trim() || keywordSetStatus !== "approved" || outlineStatus !== "approved"}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 text-white font-medium hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                >
                  {wizardBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>Generate Full AI Article & Open Editor</span>
                </button>
              </div>
            </div>
            )}
          </div>
        )}

        {activeTab === "optimize" && (
          <div className="p-6 max-w-5xl mx-auto space-y-6">
            <PageTutorial
              pageKey="content-optimize"
              title="Optimize & Quality Gate: SEO, GEO, Brand & Internal Links"
              subtitle="Boost search & AI-answer visibility and verify brand compliance before publishing."
              steps={[
                {
                  title: "Run Auto-Optimize All",
                  description: "Click 'Auto-Optimize All' on any draft to boost SEO metadata, GEO citations/facts, and brand compliance.",
                  targetSelector: "[data-tour='optimize-articles-grid'], #content-tab-optimize",
                },
                {
                  title: "Insert Internal Backlinks",
                  description: "Click 'Suggest Internal Links' or open the Editor → Links panel to weave brand pages into sections.",
                  targetSelector: "[data-tour='optimize-articles-grid'], #content-tab-optimize",
                },
                {
                  title: "Save & Approve Milestone",
                  description: "Open the Editor → Versions tab to save and approve the exact version ready for publication.",
                  targetSelector: "#content-tab-publish",
                },
              ]}
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-neutral-900">Optimize &amp; Review</h2>
                <p className="text-xs text-neutral-500">
                  Run trusted server-side SEO, GEO, Brand Policy, and Evidence audits, review Website Knowledge internal link suggestions, and approve exact immutable versions.
                </p>
              </div>
            </div>

            {loadingList ? (
              <div className="text-xs text-neutral-400">Loading articles…</div>
            ) : articles.length === 0 ? (
              <div className="p-8 rounded-xl bg-white border border-neutral-200 text-center text-xs text-neutral-500">
                No articles yet. Create one in the Create tab first.
              </div>
            ) : (
              <div data-tour="optimize-articles-grid" className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {articles.map((art) => (
                  <div
                    key={art.id}
                    className={`p-4 rounded-xl bg-white border shadow-xs space-y-3 ${
                      selectedOptArticleId === art.id ? "border-indigo-400 ring-1 ring-indigo-200" : "border-neutral-200"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-neutral-100 text-neutral-700">
                        {art.status.toUpperCase()}
                      </span>
                      <span className="text-[11px] text-neutral-400">{new Date(art.updatedAt).toLocaleDateString()}</span>
                    </div>
                    <div className="font-semibold text-sm text-neutral-900">{art.title}</div>
                    {autoOptResults[art.id] && (
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {autoOptResults[art.id].seo !== undefined && (
                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                            SEO: {autoOptResults[art.id].seo}/100
                          </span>
                        )}
                        {autoOptResults[art.id].geo !== undefined && (
                          <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">
                            GEO: {autoOptResults[art.id].geo}/100
                          </span>
                        )}
                        {autoOptResults[art.id].brand !== undefined && (
                          <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 font-semibold">
                            Brand: {autoOptResults[art.id].brand}/100
                          </span>
                        )}
                        <div className="w-full">
                          <ActionCostBadge
                            label="Audit Engine"
                            telemetry={{
                              engine: "deterministic_engine",
                              model: "OmniRank Local Audit Engine (No AI Call)",
                              costUsd: 0,
                            }}
                          />
                        </div>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        onClick={() => handleAutoOptimizeAll(art)}
                        disabled={autoOptBusyId === art.id}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                      >
                        {autoOptBusyId === art.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                        <span>{autoOptBusyId === art.id ? "Optimizing…" : "Auto-Optimize All"}</span>
                      </button>
                      <button
                        onClick={() => openEditor(art)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Open Audits &amp; Editor</span>
                      </button>
                      <button
                        onClick={() => {
                          setSelectedOptArticleId(art.id);
                          handleSuggestLinks(art);
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-neutral-300 bg-white text-neutral-700 text-xs font-medium hover:bg-neutral-50 cursor-pointer"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>Suggest Internal Links</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {loadingLinks && <div className="text-xs text-neutral-500">Scoring Website Knowledge internal links…</div>}
            {linkSuggestions.length > 0 && (
              <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-3 text-xs">
                <div className="font-semibold text-neutral-800 flex items-center gap-2">
                  <Globe className="w-4 h-4 text-indigo-600" />
                  <span>Website Knowledge Internal Link Suggestions</span>
                </div>
                <div className="space-y-2">
                  {linkSuggestions.map((s, idx) => (
                    <div key={idx} className="p-3 rounded-lg bg-neutral-50 border border-neutral-100 flex items-center justify-between gap-3">
                      <div>
                        <div className="font-medium text-neutral-900">{s.anchorText}</div>
                        <div className="text-[11px] text-indigo-600 truncate">{s.targetUrl}</div>
                        <div className="text-[11px] text-neutral-500">{s.rationale} · Section: {s.placementSection}</div>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold shrink-0">
                        {s.relevanceScore}/100
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === "publish" && (
          <div className="p-6 max-w-5xl mx-auto space-y-6">
            <PageTutorial
              pageKey={`content-publish-${publishChannel}`}
              title={
                publishChannel === "website"
                  ? "Website Management & WordPress Publishing"
                  : "Social Media Channels & Automated Distribution"
              }
              subtitle={
                publishChannel === "website"
                  ? "Manage your brand's target websites and publish or schedule approved articles."
                  : "Connect LinkedIn, X, Facebook & Instagram accounts and publish social adaptations."
              }
              steps={
                publishChannel === "website"
                  ? [
                      {
                        title: "Pick Connected Website",
                        description: "Select a website connected in Integrations (or click 'Manage websites in Integrations').",
                        targetSelector: "[data-tour='publish-wp-card']",
                      },
                      {
                        title: "Use Growth-Learning Calendar",
                        description: "Apply the AI-recommended best publish slot or click the visual calendar & global timezone picker.",
                        targetSelector: "[data-tour='publish-wp-card']",
                      },
                      {
                        title: "Publish Now or Schedule",
                        description: "Click Publish Now to push immediately to WordPress, or Schedule Publication for later.",
                        targetSelector: "[data-tour='publish-wp-card']",
                      },
                    ]
                  : [
                      {
                        title: "Connect Social Accounts",
                        description: "Link your LinkedIn, X, Facebook, or Instagram handles (plus optional auto-post webhook).",
                        targetSelector: "#content-tab-publish",
                      },
                      {
                        title: "Generate Social Posts",
                        description: "Select any article and click 'Generate Social Adaptations' to craft platform-native posts.",
                        targetSelector: "#content-tab-publish",
                      },
                      {
                        title: "1-Click Publish or Copy",
                        description: "Publish directly to connected accounts or copy formatted text + hashtags.",
                        targetSelector: "#content-tab-publish",
                      },
                    ]
              }
            />

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-neutral-900">
                  {publishChannel === "website"
                    ? "Manage Website Connections & Blog Publishing"
                    : "Manage Social Media Channels & Social Outputs"}
                </h2>
                <p className="text-xs text-neutral-500">
                  {publishChannel === "website"
                    ? "Register target websites for this brand and publish or schedule approved blog articles to WordPress."
                    : "Connect your social media profiles and publish platform-tailored social posts."}
                </p>
              </div>

              {/* Explicit Separation Toggle: Website Publishing vs Social Media Channels */}
              <div className="inline-flex items-center p-1 rounded-xl bg-stone-100 border border-stone-200 text-xs shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setPublishChannel("website");
                    try {
                      localStorage.setItem("omnirank_publish_channel", "website");
                    } catch {
                      // ignore
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer ${
                    publishChannel === "website"
                      ? "bg-white text-indigo-700 shadow-2xs"
                      : "text-stone-600 hover:text-stone-900"
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>Website Publishing</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPublishChannel("social");
                    try {
                      localStorage.setItem("omnirank_publish_channel", "social");
                    } catch {
                      // ignore
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold transition cursor-pointer ${
                    publishChannel === "social"
                      ? "bg-white text-indigo-700 shadow-2xs"
                      : "text-stone-600 hover:text-stone-900"
                  }`}
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>Social Media Channels</span>
                </button>
              </div>
            </div>

            {publishFeedback && (
              <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs">
                {publishFeedback}
              </div>
            )}

            {publishChannel === "website" ? (
              <div className="space-y-5">
                {/* Self-Improving Growth-Learning Publish-Time Recommendation */}
                {growthPublishRec && (
                  <div className="p-4 rounded-2xl bg-gradient-to-r from-indigo-50 via-white to-emerald-50 border border-indigo-200/80 shadow-xs space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-bold">
                          <Sparkles className="w-3 h-3" />
                          Growth-Learning Agent
                        </span>
                        <span className="font-bold text-stone-900">
                          Recommended Slot: {growthPublishRec.recommendedDate} at {growthPublishRec.recommendedTime} ({growthPublishRec.recommendedTimezone})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setScheduleDateTime(growthPublishRec.recommendedIsoLocal);
                          setScheduleTimezone(growthPublishRec.recommendedTimezone);
                          setPublishFeedback(
                            `Applied Growth-Learning slot: ${growthPublishRec.recommendedDate} at ${growthPublishRec.recommendedTime} (${growthPublishRec.recommendedTimezone}).`
                          );
                        }}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 transition cursor-pointer"
                      >
                        Apply Recommended Time &amp; Timezone
                      </button>
                    </div>
                    <p className="text-stone-600 leading-relaxed">{growthPublishRec.summary}</p>
                    {growthPublishRec.topWinningFeatures?.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {growthPublishRec.topWinningFeatures.map((feat, i) => (
                          <span
                            key={i}
                            className="px-2 py-0.5 rounded-full bg-white border border-emerald-200 text-emerald-800 text-[10px] font-medium"
                          >
                            ✓ {feat}
                          </span>
                        ))}
                      </div>
                    )}
                    <ActionCostBadge
                      label="Timezone & Timing Agent"
                      telemetry={{
                        engine: "deterministic_engine",
                        model: "growth-self-learning-analyzer (Internal — No AI Call)",
                        costUsd: 0,
                      }}
                    />
                  </div>
                )}

                {/* Pure Blog Publishing & Visual Calendar Scheduling (Websites managed in Integrations) */}
                <div
                  data-tour="publish-wp-card"
                  className="p-5 rounded-2xl bg-white border border-neutral-200 shadow-xs space-y-4 text-xs"
                >
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div>
                      <div className="font-bold text-sm text-neutral-900">
                        WordPress Blog Publishing &amp; Smart Scheduling
                      </div>
                      <p className="text-[11px] text-stone-500">
                        Choose a connected website from Integrations, select your blog article, and either publish now or schedule with the interactive calendar.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => navigate({ view: "integrations" })}
                        className="text-indigo-700 hover:text-indigo-900 font-semibold underline underline-offset-2 cursor-pointer"
                      >
                        Manage websites in Integrations →
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0">
                    <div className="space-y-1 min-w-0">
                      <label className="text-[11px] font-semibold text-stone-700">Target Connected Website</label>
                      {connectedWpSites.length === 0 ? (
                        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 flex flex-wrap items-center justify-between gap-2">
                          <span>No WordPress website connected yet.</span>
                          <button
                            type="button"
                            onClick={() => navigate({ view: "integrations" })}
                            className="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-semibold hover:bg-amber-700 cursor-pointer shrink-0"
                          >
                            Add in Integrations →
                          </button>
                        </div>
                      ) : (
                        <select
                          value={selectedWpIntegrationId}
                          onChange={(e) => setSelectedWpIntegrationId(e.target.value)}
                          className="w-full min-w-0 max-w-full truncate px-3 py-2 border border-stone-300 rounded-xl bg-white text-stone-800 font-medium"
                        >
                          {connectedWpSites.map((site) => (
                            <option key={site.id} value={site.id}>
                              {site.name} {site.config?.site_url ? `(${site.config.site_url})` : ""}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="space-y-1 min-w-0">
                      <label className="text-[11px] font-semibold text-stone-700">Select Blog Article</label>
                      <select
                        value={selectedPubArticleId}
                        onChange={(e) => setSelectedPubArticleId(e.target.value)}
                        className="w-full min-w-0 max-w-full truncate px-3 py-2 border border-stone-300 rounded-xl bg-white text-stone-800 font-medium"
                      >
                        <option value="">Select article…</option>
                        {articles.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.title} ({a.status})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Visual Interactive Calendar + All Global Timezones */}
                  <CalendarTimePicker
                    value={scheduleDateTime}
                    onChange={setScheduleDateTime}
                    timezone={scheduleTimezone}
                    onTimezoneChange={setScheduleTimezone}
                  />

                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-stone-100">
                    <button
                      type="button"
                      onClick={handlePublishNowArticle}
                      disabled={publishingNow || !selectedPubArticleId || !selectedWpIntegrationId}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                    >
                      {publishingNow ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                      <span>{publishingNow ? "Publishing…" : "Publish Now to WordPress"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleScheduleArticle}
                      disabled={!selectedPubArticleId || !scheduleDateTime}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
                    >
                      <span>Schedule Publication</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelSchedule}
                      disabled={!selectedPubArticleId}
                      className="w-full sm:w-auto px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 font-semibold hover:bg-rose-100 disabled:opacity-50 cursor-pointer"
                    >
                      Cancel Schedule
                    </button>
                    {selectedPubArticleId && (
                      <button
                        type="button"
                        onClick={() => {
                          const found = articles.find((a) => a.id === selectedPubArticleId);
                          if (found) openEditor(found);
                        }}
                        className="ml-auto text-indigo-700 hover:text-indigo-900 font-semibold cursor-pointer"
                      >
                        Open in Editor →
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                {/* Generate Social Adaptations from Article */}
                <div className="p-4 rounded-xl bg-white border border-stone-200 shadow-xs flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                    <select
                      value={selectedPubArticleId}
                      onChange={(e) => setSelectedPubArticleId(e.target.value)}
                      className="flex-1 px-3 py-2 border border-stone-300 rounded-lg bg-white"
                    >
                      <option value="">Select article to adapt for social media…</option>
                      {articles.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.title} ({a.status})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={handleGenerateSocial}
                      disabled={generatingSocial || articles.length === 0}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer shrink-0"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>{generatingSocial ? "Generating…" : "Generate Social Posts"}</span>
                    </button>
                  </div>
                  <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold">
                    Est. Cost: ~$0.0003
                  </span>
                </div>

                {/* Connected Social Media Accounts */}
                <div className="p-5 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-neutral-900">Connected Social Media Accounts</div>
                      <p className="text-[11px] text-neutral-500">
                        Connect LinkedIn, X (Twitter), Facebook, or Instagram pages. Add an optional Make/Zapier/n8n webhook URL for 1-click automated posting.
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">
                      {socialAccounts.length} Connected
                    </span>
                  </div>

              <form onSubmit={handleConnectSocialAccount} className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <select
                  value={newSocialPlatform}
                  onChange={(e) => setNewSocialPlatform(e.target.value as typeof newSocialPlatform)}
                  className="px-3 py-2 border border-neutral-300 rounded-lg bg-white"
                >
                  <option value="linkedin">LinkedIn</option>
                  <option value="x">X (Twitter)</option>
                  <option value="facebook">Facebook</option>
                  <option value="instagram">Instagram</option>
                </select>
                <input
                  type="text"
                  value={newSocialHandle}
                  onChange={(e) => setNewSocialHandle(e.target.value)}
                  placeholder="Account / Page handle (e.g. @pycodeai)"
                  className="px-3 py-2 border border-neutral-300 rounded-lg"
                />
                <input
                  type="url"
                  value={newSocialProfileUrl}
                  onChange={(e) => setNewSocialProfileUrl(e.target.value)}
                  placeholder="Page URL (https://linkedin.com/company/...)"
                  className="px-3 py-2 border border-neutral-300 rounded-lg"
                />
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={newSocialWebhookUrl}
                    onChange={(e) => setNewSocialWebhookUrl(e.target.value)}
                    placeholder="Auto-post webhook URL (optional)"
                    className="flex-1 min-w-0 px-3 py-2 border border-neutral-300 rounded-lg"
                  />
                  <button
                    type="submit"
                    disabled={connectingSocial || !newSocialHandle.trim()}
                    className="px-3 py-2 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    {connectingSocial ? "…" : "Connect"}
                  </button>
                </div>
              </form>

              {socialAccounts.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {socialAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-neutral-50 border border-neutral-200"
                    >
                      <span className="font-bold uppercase text-indigo-700">{acc.platform}</span>
                      <span className="font-medium text-neutral-800">{acc.accountHandle}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                        {acc.postingMode === "webhook_auto" ? "Auto-Post Ready" : "Profile Linked"}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDisconnectSocialAccount(acc.id)}
                        className="text-neutral-400 hover:text-rose-600 cursor-pointer font-bold"
                        title="Disconnect"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Social Content Outputs */}
            <div className="space-y-3">
              <div className="text-xs font-semibold text-neutral-800">
                Social Content Outputs (Publish to Connected Accounts or Copy)
              </div>
              {socialOutputs.length === 0 ? (
                <div className="p-6 rounded-xl bg-white border border-neutral-200 text-xs text-neutral-500 text-center">
                  No social adaptations generated yet. Select an article above and click Social, or generate a Social Post / Blog + Social Package in Create.
                </div>
              ) : (
                <div data-tour="optimize-articles-grid" className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {socialOutputs.map((out, idx) => {
                    const key = out.id || `${out.platform}-${idx}`;
                    const hasConnected = socialAccounts.some((a) => a.platform.toLowerCase() === out.platform.toLowerCase());
                    return (
                      <div key={key} className="p-4 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-2 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-bold uppercase text-indigo-700">{out.platform}</span>
                          <span className="px-2 py-0.5 rounded bg-neutral-100 text-neutral-600 text-[10px]">
                            {out.status === "published" ? "Published" : out.publication_mode === "platform_confirmed" ? "Platform Confirmed" : "Draft"}
                          </span>
                        </div>
                        <p className="whitespace-pre-wrap text-neutral-700 bg-neutral-50 p-3 rounded-lg border border-neutral-100">
                          {out.body}
                        </p>
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="text-[11px] text-neutral-400 truncate">{(out.hashtags ?? []).join(" ")}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            {out.id && (
                              <button
                                type="button"
                                disabled={publishingSocialId === out.id}
                                onClick={() => handlePublishSocialPost(out)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                                  hasConnected
                                    ? "bg-indigo-600 text-white hover:bg-indigo-700"
                                    : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200"
                                }`}
                              >
                                <Send className="w-3 h-3" />
                                <span>{publishingSocialId === out.id ? "Posting…" : `Post to ${out.platform.toUpperCase()}`}</span>
                              </button>
                            )}
                            <button
                              onClick={() => {
                                navigator.clipboard?.writeText(`${out.body}\n${(out.hashtags ?? []).join(" ")}`);
                                setCopiedKey(key);
                                setTimeout(() => setCopiedKey(null), 1500);
                              }}
                              className="inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-800 font-medium cursor-pointer"
                            >
                              {copiedKey === key ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                              <span>{copiedKey === key ? "Copied" : "Copy"}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
