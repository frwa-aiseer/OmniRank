import React, { useState, useEffect } from "react";
import { X } from "lucide-react";
import { ArticleStatus } from "../../types/article.ts";
import {
  DraftPriority,
  KANBAN_STAGES,
  KanbanStageId,
  getStageDefinition,
  slugifyTitle,
} from "../../lib/opportunities/kanban.ts";

export interface CreateDraftPayload {
  title: string;
  slug: string;
  status: ArticleStatus;
  targetKeyword: string;
  priority: DraftPriority | "";
  contentType: string;
  summary: string;
}

interface CreateDraftModalProps {
  isOpen: boolean;
  initialStageId: KanbanStageId;
  canApproveOrPublish: boolean;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (payload: CreateDraftPayload) => Promise<void>;
}

const CONTENT_TYPES = ["Guide", "Comparison", "How-To", "Case Study", "Thought Leadership", "Product Update"];

export const CreateDraftModal: React.FC<CreateDraftModalProps> = ({
  isOpen,
  initialStageId,
  canApproveOrPublish,
  submitting,
  error,
  onClose,
  onSubmit,
}) => {
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [stageId, setStageId] = useState<KanbanStageId>(initialStageId);
  const [targetKeyword, setTargetKeyword] = useState("");
  const [priority, setPriority] = useState<DraftPriority | "">("medium");
  const [contentType, setContentType] = useState("");
  const [summary, setSummary] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      const stageDef = getStageDefinition(initialStageId);
      setStageId(
        stageDef.requiresApprovalRole && !canApproveOrPublish ? "ideation" : initialStageId
      );
      setTitle("");
      setSlug("");
      setSlugManuallyEdited(false);
      setTargetKeyword("");
      setPriority("medium");
      setContentType("");
      setSummary("");
      setLocalError(null);
    }
  }, [isOpen, initialStageId, canApproveOrPublish]);

  if (!isOpen) return null;

  const handleTitleChange = (val: string) => {
    setTitle(val);
    if (!slugManuallyEdited) {
      setSlug(slugifyTitle(val));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedTitle = title.trim();
    if (!cleanedTitle) {
      setLocalError("Please enter a draft title.");
      return;
    }
    setLocalError(null);
    const stageDef = getStageDefinition(stageId);
    await onSubmit({
      title: cleanedTitle,
      slug: slug.trim() || slugifyTitle(cleanedTitle),
      status: stageDef.defaultStatus,
      targetKeyword: targetKeyword.trim(),
      priority,
      contentType: contentType.trim(),
      summary: summary.trim(),
    });
  };

  const availableStages = KANBAN_STAGES.filter(
    (s) => !s.requiresApprovalRole || canApproveOrPublish
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-draft-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white border border-neutral-200 rounded-xl shadow-lg overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-neutral-200 flex items-center justify-between">
          <div>
            <h2 id="create-draft-modal-title" className="text-base font-semibold text-neutral-900">
              New Content Draft
            </h2>
            <p className="text-xs text-neutral-500 mt-0.5">
              Add a draft card to your editorial pipeline.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {(localError || error) && (
            <div className="px-3.5 py-2.5 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg">
              {localError || error}
            </div>
          )}

          <div>
            <label htmlFor="draft-title" className="block text-xs font-medium text-neutral-700 mb-1">
              Draft Title <span className="text-rose-500">*</span>
            </label>
            <input
              id="draft-title"
              type="text"
              required
              autoFocus
              value={title}
              onChange={(e) => handleTitleChange(e.target.value)}
              placeholder="e.g. Zero-Downtime Kubernetes Deployment Guide"
              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="draft-slug" className="block text-xs font-medium text-neutral-700 mb-1">
                URL Slug
              </label>
              <input
                id="draft-slug"
                type="text"
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value);
                  setSlugManuallyEdited(true);
                }}
                placeholder="zero-downtime-kubernetes-guide"
                className="w-full px-3 py-2 text-sm font-mono border border-neutral-300 rounded-lg bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="draft-stage" className="block text-xs font-medium text-neutral-700 mb-1">
                Initial Stage
              </label>
              <select
                id="draft-stage"
                value={stageId}
                onChange={(e) => setStageId(e.target.value as KanbanStageId)}
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              >
                {availableStages.map((stage) => (
                  <option key={stage.id} value={stage.id}>
                    {stage.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="draft-keyword" className="block text-xs font-medium text-neutral-700 mb-1">
                Target Keyword
              </label>
              <input
                id="draft-keyword"
                type="text"
                value={targetKeyword}
                onChange={(e) => setTargetKeyword(e.target.value)}
                placeholder="e.g. kubernetes blue green deploy"
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>

            <div>
              <label htmlFor="draft-priority" className="block text-xs font-medium text-neutral-700 mb-1">
                Priority
              </label>
              <select
                id="draft-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as DraftPriority | "")}
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
                <option value="">None</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="draft-type" className="block text-xs font-medium text-neutral-700 mb-1">
              Content Format
            </label>
            <select
              id="draft-type"
              value={contentType}
              onChange={(e) => setContentType(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
            >
              <option value="">Select format (optional)</option>
              {CONTENT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="draft-summary" className="block text-xs font-medium text-neutral-700 mb-1">
              Angle & Notes
            </label>
            <textarea
              id="draft-summary"
              rows={3}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="Core angle, target audience, or evidence needed..."
              className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg bg-white text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 resize-none"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-neutral-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-neutral-700 bg-white border border-neutral-300 rounded-lg hover:bg-neutral-50 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {submitting ? "Creating..." : "Create Draft"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
