import { Article, ArticleStatus } from "../../types/article.ts";

export type KanbanStageId = "ideation" | "in_progress" | "scheduled" | "published";

export type DraftPriority = "high" | "medium" | "low";

export const CONTENT_TYPES = [
  { id: "blog_article", label: "Blog Article" },
  { id: "social_post", label: "Social Post" },
  { id: "product_description", label: "Product Description" },
  { id: "service_description", label: "Service Description" },
  { id: "blog_social_package", label: "Blog + Social Package" },
] as const;

export type ContentTypeId = (typeof CONTENT_TYPES)[number]["id"];

export interface KanbanStageDefinition {
  id: KanbanStageId;
  label: string;
  shortLabel: string;
  description: string;
  statuses: readonly ArticleStatus[];
  defaultStatus: ArticleStatus;
  requiresApprovalRole: boolean;
}

export const KANBAN_STAGES: readonly KanbanStageDefinition[] = [
  {
    id: "ideation",
    label: "Ideation",
    shortLabel: "Ideation",
    description: "Topic ideas, angles, and early content opportunities",
    statuses: ["idea"],
    defaultStatus: "idea",
    requiresApprovalRole: false,
  },
  {
    id: "in_progress",
    label: "In Progress",
    shortLabel: "In Progress",
    description: "Research, outlines, active drafting, editorial review, and approved pieces",
    statuses: [
      "researching",
      "brief",
      "drafting",
      "ai_review",
      "human_review",
      "approved",
    ],
    defaultStatus: "drafting",
    requiresApprovalRole: false,
  },
  {
    id: "scheduled",
    label: "Scheduled",
    shortLabel: "Scheduled",
    description: "Approved content scheduled for publication on a target date",
    statuses: ["scheduled"],
    defaultStatus: "scheduled",
    requiresApprovalRole: true,
  },
  {
    id: "published",
    label: "Published",
    shortLabel: "Published",
    description: "Live published content and active performance monitoring",
    statuses: ["published", "monitoring", "refresh_recommended"],
    defaultStatus: "published",
    requiresApprovalRole: true,
  },
] as const;

export const VALID_ARTICLE_STATUSES: ReadonlySet<ArticleStatus> = new Set<ArticleStatus>([
  "idea",
  "researching",
  "brief",
  "drafting",
  "ai_review",
  "human_review",
  "approved",
  "scheduled",
  "published",
  "monitoring",
  "refresh_recommended",
  "archived",
]);

export const APPROVAL_GATED_STATUSES: ReadonlySet<ArticleStatus> = new Set<ArticleStatus>([
  "approved",
  "scheduled",
  "published",
  "monitoring",
  "refresh_recommended",
]);

export function getStageForArticleStatus(status: ArticleStatus): KanbanStageId | null {
  if (status === "archived") return null;
  for (const stage of KANBAN_STAGES) {
    if (stage.statuses.includes(status)) {
      return stage.id;
    }
  }
  return "ideation";
}

export function getStageDefinition(stageId: KanbanStageId): KanbanStageDefinition {
  const found = KANBAN_STAGES.find((s) => s.id === stageId);
  return found ?? KANBAN_STAGES[0];
}

export function getAdjacentStages(stageId: KanbanStageId): {
  prev: KanbanStageDefinition | null;
  next: KanbanStageDefinition | null;
} {
  const idx = KANBAN_STAGES.findIndex((s) => s.id === stageId);
  if (idx === -1) return { prev: null, next: null };
  return {
    prev: idx > 0 ? KANBAN_STAGES[idx - 1] : null,
    next: idx < KANBAN_STAGES.length - 1 ? KANBAN_STAGES[idx + 1] : null,
  };
}

export function getSubStatusLabel(status: ArticleStatus): string | null {
  switch (status) {
    case "researching":
      return "Researching";
    case "brief":
      return "Brief ready";
    case "drafting":
      return "Drafting";
    case "ai_review":
      return "AI review";
    case "human_review":
      return "In review";
    case "approved":
      return "Approved";
    case "scheduled":
      return "Scheduled";
    case "monitoring":
      return "Monitoring";
    case "refresh_recommended":
      return "Refresh due";
    default:
      return null;
  }
}

export interface DraftCardMeta {
  summary: string;
  targetKeyword: string;
  priority: DraftPriority | null;
  contentType: string;
  targetDate: string;
}

export function extractDraftMeta(article: Article): DraftCardMeta {
  const meta = (article.metadata ?? {}) as Record<string, unknown>;
  const seo = (article.seo ?? {}) as Record<string, unknown>;

  const rawPriority = typeof meta.priority === "string" ? meta.priority.toLowerCase() : "";
  const priority: DraftPriority | null =
    rawPriority === "high" || rawPriority === "medium" || rawPriority === "low"
      ? rawPriority
      : null;

  const targetKeyword =
    (typeof meta.targetKeyword === "string" && meta.targetKeyword.trim()) ||
    (typeof seo.primaryKeyword === "string" && seo.primaryKeyword.trim()) ||
    (typeof seo.targetKeyword === "string" && seo.targetKeyword.trim()) ||
    "";

  return {
    summary: typeof meta.summary === "string" ? meta.summary.trim() : "",
    targetKeyword,
    priority,
    contentType: typeof meta.contentType === "string" ? meta.contentType.trim() : "",
    targetDate: typeof meta.targetDate === "string" ? meta.targetDate.trim() : "",
  };
}

export function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

export function formatShortDate(iso: string | undefined): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
