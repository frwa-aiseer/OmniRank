import React from "react";
import { ArrowLeft, ArrowRight, GripVertical, Sparkles } from "lucide-react";
import { Article, ArticleStatus } from "../../types/article.ts";
import {
  KanbanStageId,
  extractDraftMeta,
  formatShortDate,
  getAdjacentStages,
  getSubStatusLabel,
} from "../../lib/opportunities/kanban.ts";
import { cn } from "../../lib/utils.ts";

interface DraftCardProps {
  article: Article;
  stageId: KanbanStageId;
  canEdit: boolean;
  canApproveOrPublish: boolean;
  isDragging: boolean;
  isDropBefore: boolean;
  isMoving: boolean;
  onDragStart: (e: React.DragEvent<HTMLDivElement>, article: Article) => void;
  onDragEnd: () => void;
  onCardDragOver: (e: React.DragEvent<HTMLDivElement>, article: Article) => void;
  onCardDrop: (e: React.DragEvent<HTMLDivElement>, article: Article, stageId: KanbanStageId) => void;
  onOpenDetail: (article: Article) => void;
  onOpenEditor?: (article: Article) => void;
  onWriteInCanvas?: (article: Article) => void;
  onMoveStatus: (article: Article, targetStatus: ArticleStatus) => void;
}

export const DraftCard: React.FC<DraftCardProps> = ({
  article,
  stageId,
  canEdit,
  canApproveOrPublish,
  isDragging,
  isDropBefore,
  isMoving,
  onDragStart,
  onDragEnd,
  onCardDragOver,
  onCardDrop,
  onOpenDetail,
  onOpenEditor,
  onWriteInCanvas,
  onMoveStatus,
}) => {
  const meta = extractDraftMeta(article);
  const { prev, next } = getAdjacentStages(stageId);
  const subStatus = getSubStatusLabel(article.status);
  const updatedLabel = formatShortDate(article.updatedAt);

  const canMovePrev =
    Boolean(prev) && canEdit && (!prev?.requiresApprovalRole || canApproveOrPublish);
  const canMoveNext =
    Boolean(next) && canEdit && (!next?.requiresApprovalRole || canApproveOrPublish);

  const metadataParts: Array<{ key: string; text: string; tone?: "high" | "muted" }> = [];
  if (meta.priority === "high") {
    metadataParts.push({ key: "priority", text: "High priority", tone: "high" });
  } else if (meta.priority === "medium") {
    metadataParts.push({ key: "priority", text: "Medium", tone: "muted" });
  } else if (meta.priority === "low") {
    metadataParts.push({ key: "priority", text: "Low", tone: "muted" });
  }

  if (subStatus) {
    metadataParts.push({ key: "sub", text: subStatus, tone: "muted" });
  }

  if (meta.contentType) {
    metadataParts.push({ key: "type", text: meta.contentType, tone: "muted" });
  }

  if (updatedLabel) {
    metadataParts.push({ key: "updated", text: updatedLabel, tone: "muted" });
  }

  return (
    <div className="relative">
      {isDropBefore && (
        <div
          aria-hidden="true"
          className="h-0.5 rounded-full bg-indigo-500 mb-2 transition-all"
        />
      )}
      <div
        draggable={canEdit && !isMoving}
        data-card-id={article.id}
        data-stage-id={stageId}
        onDragStart={(e) => onDragStart(e, article)}
        onDragEnd={onDragEnd}
        onDragOver={(e) => onCardDragOver(e, article)}
        onDrop={(e) => onCardDrop(e, article, stageId)}
        role="article"
        aria-label={article.title || "Untitled content draft"}
        aria-grabbed={isDragging}
        className={cn(
          "group bg-white border border-neutral-200 rounded-lg p-4 transition-all select-none",
          canEdit
            ? "cursor-grab active:cursor-grabbing hover:border-neutral-300 hover:shadow-xs"
            : "cursor-pointer",
          isDragging && "opacity-40 border-indigo-400 scale-[0.99]",
          isMoving && "opacity-70"
        )}
      >
        {/* Title + drag handle */}
        <div className="flex items-start justify-between gap-2.5">
          <button
            type="button"
            draggable={false}
            onClick={() => onOpenDetail(article)}
            className="text-left flex-1 min-w-0 focus:outline-none focus-visible:underline cursor-pointer"
          >
            <h4 className="text-sm font-medium text-neutral-900 leading-snug line-clamp-2 group-hover:text-indigo-700 transition-colors">
              {article.title || "Untitled draft"}
            </h4>
          </button>
          {canEdit && (
            <GripVertical
              aria-hidden="true"
              className="w-4 h-4 text-neutral-300 group-hover:text-neutral-500 shrink-0 mt-0.5 transition-colors"
            />
          )}
        </div>

        {/* Optional target keyword */}
        {meta.targetKeyword && (
          <p className="text-xs text-neutral-600 mt-1.5 truncate" title={meta.targetKeyword}>
            {meta.targetKeyword}
          </p>
        )}

        {/* Optional brief summary */}
        {meta.summary && (
          <p className="text-xs text-neutral-500 mt-1.5 line-clamp-2 leading-relaxed">
            {meta.summary}
          </p>
        )}

        {/* Quiet unboxed metadata line */}
        {metadataParts.length > 0 && (
          <div className="mt-3 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[11px] text-neutral-500 tabular-nums">
            {metadataParts.map((part, idx) => (
              <React.Fragment key={part.key}>
                {idx > 0 && <span aria-hidden="true" className="text-neutral-300">·</span>}
                <span className={part.tone === "high" ? "text-amber-700 font-medium" : undefined}>
                  {part.text}
                </span>
              </React.Fragment>
            ))}
          </div>
        )}

        {/* Footer: primary studio action + accessible stage step buttons */}
        <div className="mt-3 pt-2.5 border-t border-neutral-100 flex items-center justify-between gap-2">
          {stageId === "ideation" && onWriteInCanvas ? (
            <button
              type="button"
              draggable={false}
              onClick={(e) => {
                e.stopPropagation();
                onWriteInCanvas(article);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-semibold hover:bg-indigo-700 shadow-xs transition cursor-pointer"
              title="Open this idea in Canvas to research and generate content"
            >
              <Sparkles className="w-3 h-3" />
              <span>Write in Canvas</span>
            </button>
          ) : stageId !== "ideation" && onOpenEditor ? (
            <button
              type="button"
              draggable={false}
              onClick={(e) => {
                e.stopPropagation();
                onOpenEditor(article);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-semibold hover:bg-indigo-700 shadow-xs transition cursor-pointer"
              title="Open this draft in the Content Studio Editor"
            >
              <Sparkles className="w-3 h-3" />
              <span>Craft &amp; Polish</span>
            </button>
          ) : (
            <button
              type="button"
              draggable={false}
              onClick={() => onOpenDetail(article)}
              className="font-mono text-[11px] text-neutral-400 hover:text-neutral-700 truncate max-w-[180px] text-left cursor-pointer"
              title={article.slug ? `/${article.slug}` : "Edit draft details"}
            >
              {article.slug ? `/${article.slug}` : "Open details"}
            </button>
          )}

          {canEdit && (
            <div className="flex items-center gap-1 shrink-0">
              {prev && (
                <button
                  type="button"
                  draggable={false}
                  disabled={!canMovePrev || isMoving}
                  onClick={(e) => {
                    e.stopPropagation();
                    onMoveStatus(article, prev.defaultStatus);
                  }}
                  title={`Move back to ${prev.label}`}
                  aria-label={`Move "${article.title}" back to ${prev.label}`}
                  className="p-1 rounded text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
              )}
              {next && (
                <button
                  type="button"
                  draggable={false}
                  disabled={!canMoveNext || isMoving}
                  onClick={(e) => {
                    e.stopPropagation();
                    onMoveStatus(article, next.defaultStatus);
                  }}
                  title={
                    !canMoveNext && next.requiresApprovalRole
                      ? `Strategist, Reviewer, or Admin required to move to ${next.label}`
                      : `Move forward to ${next.label}`
                  }
                  aria-label={`Move "${article.title}" forward to ${next.label}`}
                  className="p-1 rounded text-neutral-400 hover:text-indigo-700 hover:bg-indigo-50 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
