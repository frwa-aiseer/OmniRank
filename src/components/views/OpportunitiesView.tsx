import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FilePlus2,
  Kanban,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { supabase } from "../../lib/supabase/client.ts";
import { Article, ArticleStatus } from "../../types/article.ts";
import { Opportunity, OpportunityType } from "../../types/opportunity.ts";
import {
  DraftPriority,
  KANBAN_STAGES,
  KanbanStageDefinition,
  KanbanStageId,
  extractDraftMeta,
  getStageDefinition,
  getStageForArticleStatus,
} from "../../lib/opportunities/kanban.ts";
import { DraftCard } from "../opportunities/DraftCard.tsx";
import { CreateDraftModal, CreateDraftPayload } from "../opportunities/CreateDraftModal.tsx";
import { DraftDetailDrawer, UpdateDraftDetailsPayload } from "../opportunities/DraftDetailDrawer.tsx";
import { cn } from "../../lib/utils.ts";

const EMPTY_BRAND_ID = "00000000-0000-0000-0000-000000000000";
const DND_MIME = "application/x-omnirank-draft-id";

type ViewMode = "board" | "signals";
type PriorityFilter = "all" | DraftPriority;

function reorderArticles(
  list: Article[],
  draggedId: string,
  targetCardId: string | null,
  newStatus?: ArticleStatus
): Article[] {
  const dragged = list.find((a) => a.id === draggedId);
  if (!dragged) return list;

  const updatedDragged: Article = newStatus
    ? { ...dragged, status: newStatus, updatedAt: new Date().toISOString() }
    : dragged;

  const withoutDragged = list.filter((a) => a.id !== draggedId);

  if (targetCardId) {
    const targetIdx = withoutDragged.findIndex((a) => a.id === targetCardId);
    if (targetIdx !== -1) {
      return [
        ...withoutDragged.slice(0, targetIdx),
        updatedDragged,
        ...withoutDragged.slice(targetIdx),
      ];
    }
  }

  return [updatedDragged, ...withoutDragged];
}

export const OpportunitiesView: React.FC<{
  onOpenArticle?: (article: Article) => void;
  onWriteInCanvas?: (article: Article) => void;
  onArticlesChanged?: () => void;
}> = ({ onOpenArticle, onWriteInCanvas, onArticlesChanged }) => {
  const { currentBrand, currentUser, isLiveSupabase, setCurrentView } = useApp();

  // ---- View & filter state ----
  const [viewMode, setViewMode] = useState<ViewMode>("board");
  const [searchQuery, setSearchQuery] = useState("");
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilter>("all");
  const [showArchived, setShowArchived] = useState(false);

  // ---- Kanban drafts state ----
  const [articles, setArticles] = useState<Article[]>([]);
  const [loadingArticles, setLoadingArticles] = useState(true);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [movingIds, setMovingIds] = useState<Set<string>>(new Set());

  // ---- Drag and drop state ----
  const draggingIdRef = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverStageId, setDragOverStageId] = useState<KanbanStageId | null>(null);
  const [dragOverCardId, setDragOverCardId] = useState<string | null>(null);

  // ---- Create modal state ----
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createInitialStage, setCreateInitialStage] = useState<KanbanStageId>("ideation");
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // ---- Detail drawer state ----
  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
  const [savingDetail, setSavingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // ---- Detected signals (OR-P06 opportunities) state ----
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [loadingOpps, setLoadingOpps] = useState(false);
  const [generatingOpps, setGeneratingOpps] = useState(false);
  const [promotingOppId, setPromotingOppId] = useState<string | null>(null);
  const [lastSignalScanCostUsd, setLastSignalScanCostUsd] = useState<number | null>(null);
  const [boardNotice, setBoardNotice] = useState<string | null>(null);
  const [oppsError, setOppsError] = useState<string | null>(null);
  const [signalTypeFilter, setSignalTypeFilter] = useState<OpportunityType | "all">("all");

  const hasValidBrand = Boolean(currentBrand && currentBrand.id && currentBrand.id !== EMPTY_BRAND_ID);
  const brandId = hasValidBrand ? currentBrand.id : "";

  const isOrgAdmin = currentUser.orgRole === "owner" || currentUser.orgRole === "admin";
  const canEdit =
    isOrgAdmin ||
    currentUser.brandRole === "strategist" ||
    currentUser.brandRole === "writer" ||
    currentUser.brandRole === "reviewer";
  const canApproveOrPublish =
    isOrgAdmin ||
    currentUser.brandRole === "strategist" ||
    currentUser.brandRole === "reviewer";

  const getAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (isLiveSupabase) {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (token) headers.Authorization = `Bearer ${token}`;
    } else {
      headers.Authorization = "Bearer demo-token";
    }
    return headers;
  }, [isLiveSupabase]);

  const fetchArticles = useCallback(async () => {
    if (!brandId) {
      setArticles([]);
      setLoadingArticles(false);
      return;
    }
    setLoadingArticles(true);
    setBoardError(null);
    try {
      const res = await fetch(`/api/articles/${brandId}`, {
        headers: await getAuthHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to load content drafts (${res.status})`);
      }
      const data = await res.json();
      setArticles(Array.isArray(data.articles) ? data.articles : []);
    } catch (err: unknown) {
      setBoardError((err as Error).message || "Unable to load content drafts.");
    } finally {
      setLoadingArticles(false);
    }
  }, [brandId, getAuthHeaders]);

  const fetchOpportunities = useCallback(async () => {
    if (!brandId) {
      setOpportunities([]);
      return;
    }
    setLoadingOpps(true);
    setOppsError(null);
    try {
      const res = await fetch(`/api/opportunities/${brandId}`, {
        headers: await getAuthHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to load detected signals (${res.status})`);
      }
      const data = await res.json();
      setOpportunities(Array.isArray(data.opportunities) ? data.opportunities : []);
    } catch (err: unknown) {
      setOppsError((err as Error).message || "Detected signals are currently unavailable.");
      setOpportunities([]);
    } finally {
      setLoadingOpps(false);
    }
  }, [brandId, getAuthHeaders]);

  useEffect(() => {
    setSelectedArticleId(null);
    fetchArticles();
    fetchOpportunities();
  }, [fetchArticles, fetchOpportunities]);

  // ---- Draft mutations ----
  const handleCreateDraft = async (payload: CreateDraftPayload) => {
    if (!brandId) return;
    setCreatingDraft(true);
    setCreateError(null);
    try {
      const res = await fetch(`/api/articles/${brandId}`, {
        method: "POST",
        headers: await getAuthHeaders(),
        body: JSON.stringify({
          organizationId: currentBrand.organizationId,
          title: payload.title,
          slug: payload.slug,
          status: payload.status,
          locale: "en",
          seo: payload.targetKeyword ? { primaryKeyword: payload.targetKeyword } : {},
          metadata: {
            summary: payload.summary,
            targetKeyword: payload.targetKeyword,
            priority: payload.priority,
            contentType: payload.contentType,
          },
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to create content draft (${res.status})`);
      }
      const data = await res.json();
      if (data.article) {
        setArticles((prev) => [data.article, ...prev]);
      } else {
        await fetchArticles();
      }
      setIsCreateOpen(false);
    } catch (err: unknown) {
      setCreateError((err as Error).message || "Failed to create draft.");
    } finally {
      setCreatingDraft(false);
    }
  };

  const handleMoveStatus = async (
    article: Article,
    targetStatus: ArticleStatus,
    insertBeforeCardId: string | null = null
  ) => {
    if (!brandId) return;
    if (article.status === targetStatus && !insertBeforeCardId) return;

    const previousArticles = articles;
    setBoardError(null);
    setDetailError(null);

    // Same-stage card reorder only (no status change needed)
    if (article.status === targetStatus) {
      setArticles((prev) => reorderArticles(prev, article.id, insertBeforeCardId));
      return;
    }

    setMovingIds((prev) => new Set(prev).add(article.id));

    // Optimistic status + order update
    setArticles((prev) => reorderArticles(prev, article.id, insertBeforeCardId, targetStatus));

    try {
      const res = await fetch(`/api/articles/${brandId}/${article.id}/status`, {
        method: "PATCH",
        headers: await getAuthHeaders(),
        body: JSON.stringify({ status: targetStatus }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to update stage (${res.status})`);
      }
      const data = await res.json();
      if (data.article) {
        setArticles((prev) => prev.map((a) => (a.id === article.id ? data.article : a)));
      }
    } catch (err: unknown) {
      setArticles(previousArticles);
      const message = (err as Error).message || "Could not move draft to the selected stage.";
      setBoardError(message);
      setDetailError(message);
    } finally {
      setMovingIds((prev) => {
        const next = new Set(prev);
        next.delete(article.id);
        return next;
      });
    }
  };

  const handleSaveDraftDetails = async (articleId: string, payload: UpdateDraftDetailsPayload) => {
    if (!brandId) return;
    setSavingDetail(true);
    setDetailError(null);
    try {
      const res = await fetch(`/api/articles/${brandId}/${articleId}`, {
        method: "PATCH",
        headers: await getAuthHeaders(),
        body: JSON.stringify({
          title: payload.title,
          slug: payload.slug,
          seo: { primaryKeyword: payload.targetKeyword },
          metadata: {
            summary: payload.summary,
            targetKeyword: payload.targetKeyword,
            priority: payload.priority,
            contentType: payload.contentType,
            targetDate: payload.targetDate,
          },
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to save changes (${res.status})`);
      }
      const data = await res.json();
      if (data.article) {
        setArticles((prev) => prev.map((a) => (a.id === articleId ? data.article : a)));
      }
    } catch (err: unknown) {
      setDetailError((err as Error).message || "Failed to save draft details.");
    } finally {
      setSavingDetail(false);
    }
  };

  // ---- Drag & Drop helpers ----
  const resetDragState = () => {
    draggingIdRef.current = null;
    setDraggingId(null);
    setDragOverStageId(null);
    setDragOverCardId(null);
  };

  const resolveDraggedArticleId = (e: React.DragEvent): string | null => {
    return (
      draggingIdRef.current ||
      e.dataTransfer.getData(DND_MIME) ||
      e.dataTransfer.getData("text/plain") ||
      null
    );
  };

  const canDropIntoStage = (stage: KanbanStageDefinition): boolean => {
    if (!canEdit) return false;
    if (stage.requiresApprovalRole && !canApproveOrPublish) return false;
    return true;
  };

  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, article: Article) => {
    if (!canEdit) {
      e.preventDefault();
      return;
    }
    draggingIdRef.current = article.id;
    setDraggingId(article.id);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(DND_MIME, article.id);
    e.dataTransfer.setData("text/plain", article.id);
  };

  const handleDragEnd = () => {
    resetDragState();
  };

  const handleLaneDragEnter = (e: React.DragEvent<HTMLElement>, stage: KanbanStageDefinition) => {
    if (!canEdit) return;
    e.preventDefault();
    if (dragOverStageId !== stage.id) {
      setDragOverStageId(stage.id);
    }
  };

  const handleLaneDragOver = (e: React.DragEvent<HTMLElement>, stage: KanbanStageDefinition) => {
    if (!canEdit) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = canDropIntoStage(stage) ? "move" : "none";
    if (dragOverStageId !== stage.id) {
      setDragOverStageId(stage.id);
    }
  };

  const handleCardDragOver = (e: React.DragEvent<HTMLDivElement>, targetCard: Article) => {
    if (!canEdit) return;
    const draggedId = draggingIdRef.current;
    if (!draggedId || draggedId === targetCard.id) return;

    const targetStageId = getStageForArticleStatus(targetCard.status);
    if (!targetStageId) return;
    const targetStage = getStageDefinition(targetStageId);

    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = canDropIntoStage(targetStage) ? "move" : "none";

    if (dragOverStageId !== targetStageId) {
      setDragOverStageId(targetStageId);
    }
    if (dragOverCardId !== targetCard.id) {
      setDragOverCardId(targetCard.id);
    }
  };

  const executeDrop = (
    e: React.DragEvent,
    stage: KanbanStageDefinition,
    insertBeforeCardId: string | null
  ) => {
    e.preventDefault();
    const droppedId = resolveDraggedArticleId(e);
    resetDragState();

    if (!droppedId || !canEdit) return;

    const targetArticle = articles.find((a) => a.id === droppedId);
    if (!targetArticle) return;

    const sourceStageId = getStageForArticleStatus(targetArticle.status);

    // Same column drop: reorder if dropped on a different card
    if (sourceStageId === stage.id) {
      if (insertBeforeCardId && insertBeforeCardId !== targetArticle.id) {
        setArticles((prev) => reorderArticles(prev, targetArticle.id, insertBeforeCardId));
      }
      return;
    }

    // Cross-column drop: enforce approval permission clearly before requesting API
    if (!canDropIntoStage(stage)) {
      setBoardError(
        `Only a Strategist, Reviewer, or Organization Admin can move drafts to ${stage.label}.`
      );
      return;
    }

    void handleMoveStatus(targetArticle, stage.defaultStatus, insertBeforeCardId);
  };

  const handleLaneDrop = (e: React.DragEvent<HTMLElement>, stage: KanbanStageDefinition) => {
    executeDrop(e, stage, null);
  };

  const handleCardDrop = (
    e: React.DragEvent<HTMLDivElement>,
    targetCard: Article,
    stageId: KanbanStageId
  ) => {
    e.stopPropagation();
    const stage = getStageDefinition(stageId);
    executeDrop(e, stage, targetCard.id);
  };

  // ---- Detected Signals handlers ----
  const generateOpps = async () => {
    if (!brandId) return;
    setGeneratingOpps(true);
    setOppsError(null);
    try {
      const res = await fetch(`/api/opportunities/${brandId}/generate`, {
        method: "POST",
        headers: await getAuthHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Detection failed (${res.status})`);
      }
      const data = await res.json().catch(() => ({}));
      setLastSignalScanCostUsd(typeof data.directCostUsd === "number" ? data.directCostUsd : 0);
      await fetchOpportunities();
    } catch (err: unknown) {
      setOppsError((err as Error).message || "Unable to detect opportunities.");
    } finally {
      setGeneratingOpps(false);
    }
  };

  const updateOppStatus = async (id: string, action: "accept" | "dismiss" | "complete") => {
    if (!brandId) return;
    setOppsError(null);
    try {
      const res = await fetch(`/api/opportunities/${brandId}/${id}/${action}`, {
        method: "POST",
        headers: await getAuthHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Failed to ${action} signal (${res.status})`);
      }
      await fetchOpportunities();
    } catch (err: unknown) {
      setOppsError((err as Error).message || "Unable to update opportunity status.");
    }
  };

  const promoteOpportunityToDraft = async (opp: Opportunity, targetStage: "ideation" | "in_progress" = "ideation") => {
    if (!brandId) return;
    setPromotingOppId(opp.id);
    setOppsError(null);
    try {
      const res = await fetch(`/api/opportunities/${brandId}/${opp.id}/create-article`, {
        method: "POST",
        headers: await getAuthHeaders(),
        body: JSON.stringify({ targetStage, openInEditor: false }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Failed to move signal to pipeline (${res.status})`);
      }
      await Promise.all([fetchArticles(), fetchOpportunities()]);
      onArticlesChanged?.();
      setBoardNotice(
        `Moved "${opp.title}" to ${targetStage === "ideation" ? "Ideation" : "In-Progress"} on the Pipeline Board.`
      );
      setViewMode("board");
    } catch (err: unknown) {
      setOppsError((err as Error).message || "Unable to move signal to pipeline.");
    } finally {
      setPromotingOppId(null);
    }
  };

  const startResearchFromOpportunity = async (opp: Opportunity) => {
    if (!brandId) return;
    setPromotingOppId(opp.id);
    setOppsError(null);
    try {
      const res = await fetch(`/api/opportunities/${brandId}/${opp.id}/create-article`, {
        method: "POST",
        headers: await getAuthHeaders(),
        body: JSON.stringify({ targetStage: "in_progress", openInEditor: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Failed to start research (${res.status})`);
      }
      await Promise.all([fetchArticles(), fetchOpportunities()]);
      onArticlesChanged?.();
      setViewMode("board");
      if (data.article && onOpenArticle) {
        onOpenArticle(data.article as Article);
      }
    } catch (err: unknown) {
      setOppsError((err as Error).message || "Unable to open signal in editor.");
    } finally {
      setPromotingOppId(null);
    }
  };

  // ---- Filtered & grouped articles ----
  const activeArticles = useMemo(
    () => articles.filter((a) => a.status !== "archived"),
    [articles]
  );

  const archivedArticles = useMemo(
    () => articles.filter((a) => a.status === "archived"),
    [articles]
  );

  const filteredActiveArticles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeArticles.filter((article) => {
      const meta = extractDraftMeta(article);
      if (priorityFilter !== "all" && meta.priority !== priorityFilter) {
        return false;
      }
      if (!q) return true;
      return (
        article.title.toLowerCase().includes(q) ||
        article.slug.toLowerCase().includes(q) ||
        meta.targetKeyword.toLowerCase().includes(q) ||
        meta.summary.toLowerCase().includes(q) ||
        meta.contentType.toLowerCase().includes(q)
      );
    });
  }, [activeArticles, searchQuery, priorityFilter]);

  const groupedByStage = useMemo(() => {
    const map: Record<KanbanStageId, Article[]> = {
      ideation: [],
      in_progress: [],
      scheduled: [],
      published: [],
    };
    // Track opportunity IDs & normalized titles already progressed past Ideation so no duplicate card shows in Ideation
    const progressedOppIds = new Set<string>();
    const progressedTitles = new Set<string>();
    for (const article of filteredActiveArticles) {
      const stageId = getStageForArticleStatus(article.status);
      if (stageId && stageId !== "ideation") {
        const oppId = (article as unknown as { opportunityId?: string; opportunity_id?: string }).opportunityId
          || (article as unknown as { opportunity_id?: string }).opportunity_id;
        if (oppId) progressedOppIds.add(oppId);
        if (article.title) progressedTitles.add(article.title.trim().toLowerCase());
      }
    }
    for (const article of filteredActiveArticles) {
      const stageId = getStageForArticleStatus(article.status);
      if (!stageId) continue;
      if (stageId === "ideation") {
        const oppId = (article as unknown as { opportunityId?: string; opportunity_id?: string }).opportunityId
          || (article as unknown as { opportunity_id?: string }).opportunity_id;
        const normTitle = (article.title || "").trim().toLowerCase();
        if ((oppId && progressedOppIds.has(oppId)) || (normTitle && progressedTitles.has(normTitle))) {
          continue;
        }
      }
      map[stageId].push(article);
    }
    return map;
  }, [filteredActiveArticles]);

  const pipelineSummary = useMemo(() => {
    return {
      total:
        groupedByStage.ideation.length +
        groupedByStage.in_progress.length +
        groupedByStage.scheduled.length +
        groupedByStage.published.length,
      ideation: groupedByStage.ideation.length,
      inProgress: groupedByStage.in_progress.length,
      published: groupedByStage.published.length,
    };
  }, [groupedByStage]);

  const draggingArticle = useMemo(
    () => (draggingId ? articles.find((a) => a.id === draggingId) ?? null : null),
    [articles, draggingId]
  );
  const draggingSourceStageId = draggingArticle
    ? getStageForArticleStatus(draggingArticle.status)
    : null;

  const isSystemDetectedSignal = (o: Opportunity) => {
    const signals = (o.sourceSignals ?? {}) as Record<string, unknown>;
    if (signals.origin === "manual_user_input") return false;
    if (signals.acquisitionMode === "manual_url" || signals.acquisitionMode === "manual_idea" || signals.acquisitionMode === "manual_multi_source") {
      return false;
    }
    return true;
  };

  const promotedOpportunityIds = useMemo(() => {
    const ids = new Set<string>();
    for (const art of articles) {
      if (art.status === "archived") continue;
      const oppId =
        (art as unknown as { opportunityId?: string; opportunity_id?: string }).opportunityId ||
        (art as unknown as { opportunity_id?: string }).opportunity_id ||
        ((art.metadata as Record<string, unknown> | undefined)?.generatedFromOpportunity as string | undefined);
      if (oppId) ids.add(String(oppId));
    }
    return ids;
  }, [articles]);

  const activeSignals = useMemo(
    () =>
      opportunities.filter(
        (o) =>
          isSystemDetectedSignal(o) &&
          !o.relatedArticleId &&
          !promotedOpportunityIds.has(o.id) &&
          (o.status === "new" || o.status === "accepted") &&
          (signalTypeFilter === "all" || o.type === signalTypeFilter)
      ),
    [opportunities, signalTypeFilter, promotedOpportunityIds]
  );

  const totalOpenSignals = useMemo(
    () =>
      opportunities.filter(
        (o) =>
          isSystemDetectedSignal(o) &&
          !o.relatedArticleId &&
          !promotedOpportunityIds.has(o.id) &&
          (o.status === "new" || o.status === "accepted")
      ).length,
    [opportunities, promotedOpportunityIds]
  );

  const selectedArticle = useMemo(
    () => articles.find((a) => a.id === selectedArticleId) ?? null,
    [articles, selectedArticleId]
  );

  const openCreateForStage = (stageId: KanbanStageId) => {
    setCreateInitialStage(stageId);
    setCreateError(null);
    setIsCreateOpen(true);
  };

  if (!hasValidBrand) {
    return (
      <div className="p-8 max-w-4xl mx-auto">
        <div className="bg-white border border-neutral-200 rounded-xl p-10 text-center space-y-3">
          <Kanban className="w-8 h-8 text-neutral-400 mx-auto" />
          <h1 className="text-lg font-semibold text-neutral-900">Select a Brand Workspace</h1>
          <p className="text-sm text-neutral-500 max-w-md mx-auto">
            Choose or create a brand in Settings &amp; Tenancy to manage its Content Opportunities pipeline.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => setCurrentView("settings")}
              className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 transition-colors cursor-pointer"
            >
              Go to Settings
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full flex flex-col">
      {/* Top Page Header */}
      <div className="px-6 pt-6 pb-4 border-b border-neutral-200 bg-white">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-stone-900">
              {viewMode === "board" ? "Content Pipeline" : "AI-Detected Signals"}
            </h1>
            <p className="text-xs text-stone-500 mt-0.5">
              {viewMode === "board"
                ? "Move ideas from Ideation to Canvas, In-Progress, and Published."
                : "Fresh content ideas automatically derived from your Brand Brain and In-Progress / Published articles."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Segmented Mode Switch */}
            <div
              className="inline-flex items-center p-0.5 bg-stone-100 border border-stone-200 rounded-lg"
              role="tablist"
              aria-label="Content Pipeline View Mode"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "board"}
                onClick={() => setViewMode("board")}
                className={cn(
                  "px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer",
                  viewMode === "board"
                    ? "bg-white text-stone-900 shadow-xs"
                    : "text-stone-600 hover:text-stone-900"
                )}
              >
                Pipeline Board
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "signals"}
                onClick={() => setViewMode("signals")}
                className={cn(
                  "px-3 py-1.5 text-xs font-medium rounded-md transition-colors tabular-nums cursor-pointer",
                  viewMode === "signals"
                    ? "bg-white text-stone-900 shadow-xs"
                    : "text-stone-600 hover:text-stone-900"
                )}
              >
                AI Signals{totalOpenSignals > 0 ? ` (${totalOpenSignals})` : ""}
              </button>
            </div>

            {viewMode === "board" ? (
              <button
                type="button"
                disabled={!canEdit}
                onClick={() => openCreateForStage("ideation")}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                New Draft
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-700">
                  {lastSignalScanCostUsd !== null
                    ? `Scan Cost: $${lastSignalScanCostUsd.toFixed(4)}`
                    : "Est. Direct Cost: $0.0000"}
                </span>
                <button
                  type="button"
                  onClick={generateOpps}
                  disabled={generatingOpps}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors cursor-pointer"
                >
                  <RefreshCw className={cn("w-4 h-4", generatingOpps && "animate-spin")} />
                  Detect Opportunities
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Toolbar for Pipeline Board */}
        {viewMode === "board" && (
          <div className="mt-4 pt-4 border-t border-neutral-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              {/* Search Input */}
              <div className="relative w-full sm:w-64">
                <Search
                  aria-hidden="true"
                  className="w-3.5 h-3.5 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter drafts or keywords..."
                  aria-label="Filter content drafts"
                  className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-neutral-200 rounded-lg text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Clear filter"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Priority Filter Buttons */}
              <div className="inline-flex items-center border border-neutral-200 rounded-lg bg-white p-0.5">
                {(["all", "high", "medium", "low"] as const).map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => setPriorityFilter(level)}
                    className={cn(
                      "px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer",
                      priorityFilter === level
                        ? "bg-neutral-900 text-white"
                        : "text-neutral-600 hover:text-neutral-900"
                    )}
                  >
                    {level === "all" ? "All priorities" : level}
                  </button>
                ))}
              </div>
            </div>

            {/* Quiet unboxed pipeline summary */}
            <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-neutral-500 tabular-nums">
              <span>{pipelineSummary.ideation} ideation</span>
              <span aria-hidden="true" className="text-neutral-300">·</span>
              <span>{pipelineSummary.inProgress} in-progress</span>
              <span aria-hidden="true" className="text-neutral-300">·</span>
              <span>{pipelineSummary.published} published</span>
              {archivedArticles.length > 0 && (
                <>
                  <span aria-hidden="true" className="text-neutral-300">·</span>
                  <button
                    type="button"
                    onClick={() => setShowArchived((prev) => !prev)}
                    className="text-neutral-600 hover:text-indigo-700 underline underline-offset-2 cursor-pointer"
                  >
                    {showArchived ? "Hide archived" : `${archivedArticles.length} archived`}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Main Content Area */}
      {viewMode === "board" ? (
        <div className="flex-1 p-6 flex flex-col gap-4">
          {/* Dismissible inline notice banner when signal moves onto board */}
          {boardNotice && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 px-4 py-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg"
            >
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>{boardNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setBoardNotice(null)}
                aria-label="Dismiss notice"
                className="text-emerald-600 hover:text-emerald-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Dismissible inline error banner */}
          {boardError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 px-4 py-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{boardError}</span>
              </div>
              <button
                type="button"
                onClick={() => setBoardError(null)}
                aria-label="Dismiss error"
                className="text-rose-500 hover:text-rose-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Subtle empty-board prompt (keeps all 3 Kanban lanes visible below) */}
          {!loadingArticles && activeArticles.length === 0 && (
            <div className="bg-white border border-neutral-200 rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium text-neutral-900">
                  Your content pipeline for {currentBrand.name} is ready
                </h2>
                <p className="text-xs text-neutral-500 mt-0.5">
                  Create a draft card in Ideation, then drag it across In-Progress and Published as you work.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode("signals")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-700 bg-white border border-neutral-300 rounded-lg hover:bg-neutral-50 transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Detected Signals
                </button>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => openCreateForStage("ideation")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add First Draft
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 3-Column Kanban Board: Ideation | In-Progress | Published */}
          <div
            className="grid grid-cols-1 lg:grid-cols-3 gap-5 flex-1 items-stretch"
            aria-label="Content Opportunities Kanban Board"
          >
            {KANBAN_STAGES.map((stage) => {
              const stageCards = groupedByStage[stage.id];
              const isDropTarget = dragOverStageId === stage.id && Boolean(draggingId);
              const isCrossColumnDrag =
                isDropTarget && draggingSourceStageId !== null && draggingSourceStageId !== stage.id;
              const isDropAllowed = canDropIntoStage(stage);
              const canCreateHere = canEdit && (!stage.requiresApprovalRole || canApproveOrPublish);

              return (
                <section
                  key={stage.id}
                  data-stage={stage.id}
                  aria-label={`${stage.label} column`}
                  onDragEnter={(e) => handleLaneDragEnter(e, stage)}
                  onDragOver={(e) => handleLaneDragOver(e, stage)}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDragOverStageId((current) => (current === stage.id ? null : current));
                      setDragOverCardId(null);
                    }
                  }}
                  onDrop={(e) => handleLaneDrop(e, stage)}
                  className={cn(
                    "flex flex-col rounded-xl border transition-all min-h-[460px]",
                    isDropTarget && isDropAllowed
                      ? "bg-indigo-50/55 border-indigo-400 ring-2 ring-indigo-500/15"
                      : isDropTarget && !isDropAllowed
                        ? "bg-amber-50/45 border-amber-300 ring-2 ring-amber-500/15"
                        : "bg-neutral-100/75 border-neutral-200/80"
                  )}
                >
                  {/* Column Header */}
                  <div className="px-4 py-3.5 border-b border-neutral-200/70 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-800 truncate">
                          {stage.label}
                        </h3>
                        <span className="text-xs font-medium text-neutral-400 tabular-nums">
                          {loadingArticles ? "—" : stageCards.length}
                        </span>
                      </div>
                      <p className="text-[11px] text-neutral-500 truncate mt-0.5">
                        {stage.description}
                      </p>
                    </div>

                    {canCreateHere && (
                      <button
                        type="button"
                        onClick={() => openCreateForStage(stage.id)}
                        title={`Add draft to ${stage.label}`}
                        aria-label={`Add draft to ${stage.label}`}
                        className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-700 hover:bg-neutral-200/70 transition-colors shrink-0 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  {/* Column Cards & Drop Zone */}
                  <div className="p-3 flex-1 flex flex-col gap-3">
                    {loadingArticles ? (
                      <div className="space-y-3">
                        <div className="h-28 rounded-lg bg-white/75 border border-neutral-200/60 animate-pulse" />
                        <div className="h-24 rounded-lg bg-white/55 border border-neutral-200/40 animate-pulse" />
                      </div>
                    ) : (
                      <>
                        {stageCards.map((article) => (
                          <DraftCard
                            key={article.id}
                            article={article}
                            stageId={stage.id}
                            canEdit={canEdit}
                            canApproveOrPublish={canApproveOrPublish}
                            isDragging={draggingId === article.id}
                            isDropBefore={
                              isDropTarget &&
                              isDropAllowed &&
                              dragOverCardId === article.id &&
                              draggingId !== article.id
                            }
                            isMoving={movingIds.has(article.id)}
                            onDragStart={handleDragStart}
                            onDragEnd={handleDragEnd}
                            onCardDragOver={handleCardDragOver}
                            onCardDrop={handleCardDrop}
                            onOpenDetail={(a) => {
                              setDetailError(null);
                              setSelectedArticleId(a.id);
                            }}
                            onOpenEditor={onOpenArticle}
                            onWriteInCanvas={onWriteInCanvas}
                            onMoveStatus={handleMoveStatus}
                          />
                        ))}

                        {/* Explicit visual drop indicator when dragging into another column */}
                        {isCrossColumnDrag && (
                          <div
                            className={cn(
                              "px-3.5 py-4 rounded-lg border border-dashed text-center text-xs font-medium transition-colors",
                              isDropAllowed
                                ? "border-indigo-400 bg-indigo-50/70 text-indigo-700"
                                : "border-amber-300 bg-amber-50/70 text-amber-800"
                            )}
                          >
                            {isDropAllowed
                              ? `Drop here to move to ${stage.label}`
                              : `Strategist, Reviewer, or Admin required to move to ${stage.label}`}
                          </div>
                        )}

                        {stageCards.length === 0 && !isCrossColumnDrag && (
                          <div className="flex-1 flex flex-col items-center justify-center text-center px-4 py-10 rounded-lg border border-dashed border-neutral-200/90 text-neutral-400">
                            <p className="text-xs">
                              {searchQuery || priorityFilter !== "all"
                                ? "No matching drafts"
                                : `Drag a draft here to move it to ${stage.label}`}
                            </p>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </section>
              );
            })}
          </div>

          {/* Optional Archived Drawer Section */}
          {showArchived && archivedArticles.length > 0 && (
            <div className="bg-white border border-neutral-200 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-600 tabular-nums">
                  Archived Drafts ({archivedArticles.length})
                </h3>
                <button
                  type="button"
                  onClick={() => setShowArchived(false)}
                  className="text-xs text-neutral-500 hover:text-neutral-800 cursor-pointer"
                >
                  Hide
                </button>
              </div>
              <div className="divide-y divide-neutral-100">
                {archivedArticles.map((article) => (
                  <div
                    key={article.id}
                    className="py-2.5 flex items-center justify-between gap-4 text-sm"
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedArticleId(article.id)}
                      className="text-left font-medium text-neutral-700 hover:text-indigo-700 truncate cursor-pointer"
                    >
                      {article.title || "Untitled draft"}
                    </button>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => handleMoveStatus(article, "idea")}
                        className="text-xs font-medium text-indigo-600 hover:text-indigo-700 shrink-0 cursor-pointer"
                      >
                        Restore to Ideation
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Detected Signals Tab (OR-P06 Opportunities preserved & restyled) */
        <div className="p-6 max-w-6xl w-full mx-auto space-y-5">
          {oppsError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 px-4 py-3 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
                <span>{oppsError}</span>
              </div>
              <button
                type="button"
                onClick={() => setOppsError(null)}
                aria-label="Dismiss notice"
                className="text-amber-600 hover:text-amber-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Type filter bar */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {(
              [
                "all",
                "new_content",
                "refresh_content",
                "content_gap",
                "internal_link",
                "evidence_gap",
                "brand_knowledge_gap",
              ] as const
            ).map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => setSignalTypeFilter(type)}
                className={cn(
                  "px-3 py-1.5 text-xs font-medium rounded-lg border capitalize transition-colors shrink-0 cursor-pointer",
                  signalTypeFilter === type
                    ? "bg-neutral-900 text-white border-neutral-900"
                    : "bg-white text-neutral-700 border-neutral-200 hover:bg-neutral-50"
                )}
              >
                {type === "all" ? "All signals" : type.replace(/_/g, " ")}
              </button>
            ))}
          </div>

          {loadingOpps && opportunities.length === 0 ? (
            <div className="bg-white border border-neutral-200 rounded-xl p-10 text-center text-sm text-neutral-500">
              Loading detected signals...
            </div>
          ) : activeSignals.length === 0 ? (
            <div className="bg-white border border-neutral-200 rounded-xl p-12 text-center space-y-2">
              <h3 className="text-base font-semibold text-neutral-900">No active signals found</h3>
              <p className="text-sm text-neutral-500 max-w-md mx-auto">
                Run opportunity detection to surface new content gaps, refresh candidates, and evidence recommendations.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {activeSignals.map((opp) => (
                <div
                  key={opp.id}
                  className="p-5 border border-neutral-200 rounded-xl bg-white flex flex-col md:flex-row gap-5 items-start"
                >
                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex items-center flex-wrap gap-x-2 text-xs text-neutral-500 tabular-nums">
                      <span className="font-medium text-indigo-700 capitalize">
                        {opp.type.replace(/_/g, " ")}
                      </span>
                      <span aria-hidden="true" className="text-neutral-300">·</span>
                      <span>Priority {opp.priorityScore}</span>
                      <span aria-hidden="true" className="text-neutral-300">·</span>
                      <span>Impact {opp.impactScore}</span>
                      <span aria-hidden="true" className="text-neutral-300">·</span>
                      <span>Confidence {opp.confidenceScore}</span>
                      <span aria-hidden="true" className="text-neutral-300">·</span>
                      <span>Effort {opp.effortScore}</span>
                    </div>

                    <h3 className="text-base font-semibold text-neutral-900">{opp.title}</h3>
                    <p className="text-sm text-neutral-600">{opp.summary}</p>
                    {opp.rationale && (
                      <div className="text-xs bg-neutral-50 border border-neutral-200/70 p-3 rounded-lg text-neutral-700">
                        <span className="font-medium text-neutral-900">Rationale: </span>
                        {opp.rationale}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col gap-2 min-w-[185px] w-full md:w-auto">
                    <button
                      type="button"
                      disabled={promotingOppId === opp.id}
                      onClick={() => startResearchFromOpportunity(opp)}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors cursor-pointer"
                      title="Create In-Progress draft and open immediately in the Editor to start writing"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>{promotingOppId === opp.id ? "Opening Editor..." : "Start Research & Write"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={promotingOppId === opp.id}
                      onClick={() => promoteOpportunityToDraft(opp, "ideation")}
                      className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-indigo-200 text-indigo-700 rounded-lg hover:bg-indigo-50 disabled:opacity-50 transition-colors cursor-pointer"
                      title="Move this signal directly onto the Pipeline Board"
                    >
                      <FilePlus2 className="w-3.5 h-3.5" />
                      <span>Promote to Board</span>
                    </button>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateOppStatus(opp.id, "complete")}
                        className="flex-1 inline-flex items-center justify-center px-2.5 py-1.5 text-[11px] font-medium bg-white border border-neutral-200 text-neutral-600 rounded-lg hover:bg-neutral-50 transition-colors cursor-pointer"
                      >
                        Mark Completed
                      </button>
                      <button
                        type="button"
                        onClick={() => updateOppStatus(opp.id, "dismiss")}
                        className="inline-flex items-center justify-center px-2.5 py-1.5 text-[11px] font-medium bg-white border border-rose-200 text-rose-600 rounded-lg hover:bg-rose-50 transition-colors cursor-pointer"
                        title="Dismiss signal"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Draft Modal */}
      <CreateDraftModal
        isOpen={isCreateOpen}
        initialStageId={createInitialStage}
        canApproveOrPublish={canApproveOrPublish}
        submitting={creatingDraft}
        error={createError}
        onClose={() => setIsCreateOpen(false)}
        onSubmit={handleCreateDraft}
      />

      {/* Draft Detail Slide-Over Drawer */}
      <DraftDetailDrawer
        article={selectedArticle}
        canEdit={canEdit}
        canApproveOrPublish={canApproveOrPublish}
        saving={savingDetail}
        error={detailError}
        onClose={() => {
          setSelectedArticleId(null);
          setDetailError(null);
        }}
        onSaveDetails={handleSaveDraftDetails}
        onChangeStatus={handleMoveStatus}
        onOpenContentStudio={() => {
          setSelectedArticleId(null);
          setCurrentView("content");
        }}
        onOpenResearch={() => {
          setSelectedArticleId(null);
          setCurrentView("research");
        }}
      />
    </div>
  );
};
