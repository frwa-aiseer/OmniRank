import React, { useState, useEffect } from "react";
import { Archive, ArrowUpRight, BookOpen, X } from "lucide-react";
import { Article, ArticleStatus } from "../../types/article.ts";
import {
  DraftPriority,
  KANBAN_STAGES,
  extractDraftMeta,
  formatShortDate,
  getStageForArticleStatus,
} from "../../lib/opportunities/kanban.ts";

export interface UpdateDraftDetailsPayload {
  title: string;
  slug: string;
  targetKeyword: string;
  priority: DraftPriority | "";
  contentType: string;
  targetDate: string;
  summary: string;
}

interface DraftDetailDrawerProps {
  article: Article | null;
  canEdit: boolean;
  canApproveOrPublish: boolean;
  saving: boolean;
  error: string | null;
  onClose: () => void;
  onSaveDetails: (articleId: string, payload: UpdateDraftDetailsPayload) => Promise<void>;
  onChangeStatus: (article: Article, status: ArticleStatus) => Promise<void>;
  onOpenContentStudio: () => void;
  onOpenResearch: () => void;
}

const CONTENT_TYPES = ["Guide", "Comparison", "How-To", "Case Study", "Thought Leadership", "Product Update"];

const STATUS_OPTIONS: Array<{ value: ArticleStatus; label: string; requiresApproval: boolean }> = [
  { value: "idea", label: "Ideation — Idea", requiresApproval: false },
  { value: "researching", label: "In-Progress — Researching", requiresApproval: false },
  { value: "brief", label: "In-Progress — Brief Ready", requiresApproval: false },
  { value: "drafting", label: "In-Progress — Drafting", requiresApproval: false },
  { value: "ai_review", label: "In-Progress — AI Review", requiresApproval: false },
  { value: "human_review", label: "In-Progress — Editorial Review", requiresApproval: false },
  { value: "approved", label: "In-Progress — Approved", requiresApproval: true },
  { value: "scheduled", label: "In-Progress — Scheduled", requiresApproval: true },
  { value: "published", label: "Published — Live", requiresApproval: true },
  { value: "monitoring", label: "Published — Monitoring", requiresApproval: true },
  { value: "refresh_recommended", label: "Published — Refresh Recommended", requiresApproval: true },
];

export const DraftDetailDrawer: React.FC<DraftDetailDrawerProps> = ({
  article,
  canEdit,
  canApproveOrPublish,
  saving,
  error,
  onClose,
  onSaveDetails,
  onChangeStatus,
  onOpenContentStudio,
  onOpenResearch,
}) => {
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [targetKeyword, setTargetKeyword] = useState("");
  const [priority, setPriority] = useState<DraftPriority | "">("");
  const [contentType, setContentType] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [summary, setSummary] = useState("");
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (article) {
      const meta = extractDraftMeta(article);
      setTitle(article.title);
      setSlug(article.slug);
      setTargetKeyword(meta.targetKeyword);
      setPriority(meta.priority ?? "");
      setContentType(meta.contentType);
      setTargetDate(meta.targetDate);
      setSummary(meta.summary);
      setSavedNotice(false);
    }
  }, [article]);

  if (!article) return null;

  const currentStageId = getStageForArticleStatus(article.status);
  const currentStage = KANBAN_STAGES.find((s) => s.id === currentStageId);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSavedNotice(false);
    await onSaveDetails(article.id, {
      title: title.trim(),
      slug: slug.trim(),
      targetKeyword: targetKeyword.trim(),
      priority,
      contentType: contentType.trim(),
      targetDate: targetDate.trim(),
      summary: summary.trim(),
    });
    setSavedNotice(true);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-neutral-900/35"
      role="dialog"
      aria-modal="true"
      aria-labelledby="draft-drawer-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white h-full border-l border-neutral-200 shadow-xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-neutral-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
              {currentStage ? currentStage.label : "Archived Draft"}
            </div>
            <h2
              id="draft-drawer-title"
              className="text-base font-semibold text-neutral-900 truncate mt-0.5"
            >
              {article.title || "Untitled draft"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {error && (
            <div className="px-3.5 py-2.5 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg">
              {error}
            </div>
          )}

          {savedNotice && !error && (
            <div className="px-3.5 py-2.5 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg">
              Draft details updated.
            </div>
          )}

          {/* Stage Selector */}
          <div>
            <label htmlFor="drawer-status" className="block text-xs font-medium text-neutral-700 mb-1.5">
              Pipeline Stage
            </label>
            <select
              id="drawer-status"
              disabled={!canEdit || saving}
              value={article.status}
              onChange={(e) => onChangeStatus(article, e.target.value as ArticleStatus)}
              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-neutral-50 disabled:text-neutral-500"
            >
              {STATUS_OPTIONS.map((opt) => (
                <option
                  key={opt.value}
                  value={opt.value}
                  disabled={opt.requiresApproval && !canApproveOrPublish}
                >
                  {opt.label}
                  {opt.requiresApproval && !canApproveOrPublish ? " (Strategist/Reviewer required)" : ""}
                </option>
              ))}
            </select>
          </div>

          {/* Quick Workspace Links */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenContentStudio}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-700 bg-neutral-50 border border-neutral-200 rounded-lg hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              Open Content Studio
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onOpenResearch}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-700 bg-neutral-50 border border-neutral-200 rounded-lg hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5" />
              Research Workspace
            </button>
          </div>

          {/* Editable Draft Form */}
          <form id="draft-details-form" onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="drawer-title" className="block text-xs font-medium text-neutral-700 mb-1">
                Title
              </label>
              <input
                id="drawer-title"
                type="text"
                required
                disabled={!canEdit}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-neutral-50"
              />
            </div>

            <div>
              <label htmlFor="drawer-slug" className="block text-xs font-medium text-neutral-700 mb-1">
                Slug
              </label>
              <input
                id="drawer-slug"
                type="text"
                disabled={!canEdit}
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-neutral-50"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="drawer-keyword" className="block text-xs font-medium text-neutral-700 mb-1">
                  Target Keyword
                </label>
                <input
                  id="drawer-keyword"
                  type="text"
                  disabled={!canEdit}
                  value={targetKeyword}
                  onChange={(e) => setTargetKeyword(e.target.value)}
                  placeholder="Primary keyword"
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-neutral-50"
                />
              </div>

              <div>
                <label htmlFor="drawer-priority" className="block text-xs font-medium text-neutral-700 mb-1">
                  Priority
                </label>
                <select
                  id="drawer-priority"
                  disabled={!canEdit}
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as DraftPriority | "")}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-neutral-50"
                >
                  <option value="">None</option>
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="drawer-type" className="block text-xs font-medium text-neutral-700 mb-1">
                  Content Format
                </label>
                <select
                  id="drawer-type"
                  disabled={!canEdit}
                  value={contentType}
                  onChange={(e) => setContentType(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-neutral-50"
                >
                  <option value="">None</option>
                  {CONTENT_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="drawer-date" className="block text-xs font-medium text-neutral-700 mb-1">
                  Target Publish Date
                </label>
                <input
                  id="drawer-date"
                  type="date"
                  disabled={!canEdit}
                  value={targetDate}
                  onChange={(e) => setTargetDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-neutral-50"
                />
              </div>
            </div>

            <div>
              <label htmlFor="drawer-summary" className="block text-xs font-medium text-neutral-700 mb-1">
                Angle & Editorial Notes
              </label>
              <textarea
                id="drawer-summary"
                rows={4}
                disabled={!canEdit}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Outline key points, audience intent, or source notes..."
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 disabled:bg-neutral-50 resize-none"
              />
            </div>
          </form>

          {/* Metadata Readout */}
          <dl className="pt-4 border-t border-neutral-100 grid grid-cols-2 gap-y-3 gap-x-4 text-xs">
            <div>
              <dt className="text-neutral-400">Created</dt>
              <dd className="text-neutral-700 font-medium tabular-nums mt-0.5">
                {formatShortDate(article.createdAt) || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-neutral-400">Last Updated</dt>
              <dd className="text-neutral-700 font-medium tabular-nums mt-0.5">
                {formatShortDate(article.updatedAt) || "—"}
              </dd>
            </div>
            <div>
              <dt className="text-neutral-400">Locale</dt>
              <dd className="text-neutral-700 font-medium uppercase mt-0.5">{article.locale || "en"}</dd>
            </div>
            <div>
              <dt className="text-neutral-400">Status Code</dt>
              <dd className="text-neutral-700 font-mono mt-0.5">{article.status}</dd>
            </div>
          </dl>
        </div>

        {/* Footer Actions */}
        {canEdit && (
          <div className="px-6 py-4 border-t border-neutral-200 bg-neutral-50/60 flex items-center justify-between gap-3">
            {article.status !== "archived" ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => onChangeStatus(article, "archived")}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500 hover:text-rose-600 transition-colors cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" />
                Archive Draft
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => onChangeStatus(article, "idea")}
                className="text-xs font-medium text-indigo-600 hover:text-indigo-700 cursor-pointer"
              >
                Restore to Ideation
              </button>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 text-xs font-medium text-neutral-700 bg-white border border-neutral-300 rounded-lg hover:bg-neutral-50 transition-colors cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                form="draft-details-form"
                disabled={saving}
                className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors cursor-pointer"
              >
                {saving ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
