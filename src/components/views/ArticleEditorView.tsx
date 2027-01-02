/**
 * OR-P05-FIX / OR-P05-FINAL — Article Editor View (BlockNote-based)
 *
 * Uses real BlockNote editor as the editing surface.
 * Canonical source of truth = OmniRank structured JSON (ArticleEnvelope).
 * HTML is NEVER persisted — only derived at render time.
 *
 * Three-column layout:
 *   Left  : Outline / Blocks / Versions panel
 *   Center: BlockNote editor (converts to/from OmniRank JSON)
 *   Right : AI / SEO / GEO / Evidence / Brand / Links panel
 */

import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import type { Block } from "@blocknote/core";
import { ActionCostBadge, ExecutionTelemetry, mergeTelemetry } from "../common/ActionCostBadge.tsx";
import {
  FileText,
  List,
  History,
  Cpu,
  Search,
  Globe,
  Shield,
  Tag,
  Link2,
  Save,
  RotateCcw,
  ChevronRight,
  ChevronDown,
  Hash,
  AlignLeft,
  Table,
  Image,
  Video,
  Quote,
  BarChart2,
  AlertTriangle,
  ExternalLink,
  HelpCircle,
  Code,
  Minus,
  Sparkles,
  CheckCircle2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Upload,
  DollarSign,
} from "lucide-react";
import { cn } from "../../lib/utils.ts";
import { isLiveBrowserSupabaseConfigured } from "../../lib/env.ts";
import { supabase } from "../../lib/supabase/client.ts";
import {
  ArticleEnvelope,
  ArticleBlock,
  ArticleVersion,
  ARTICLE_SCHEMA_VERSION,
  BlockType,
  V1_BLOCK_TYPES,
} from "../../types/article.ts";

// ============================================================================
// Block conversion: BlockNote ↔ OmniRank JSON
// ============================================================================

const INSERTABLE_BLOCKS: Array<{ type: BlockType; label: string; icon: typeof AlignLeft }> = [
  { type: "heading", label: "Heading", icon: Hash },
  { type: "paragraph", label: "Paragraph", icon: AlignLeft },
  { type: "bulletList", label: "Bullet List", icon: List },
  { type: "numberedList", label: "Numbered List", icon: List },
  { type: "table", label: "Data Table", icon: Table },
  { type: "comparisonTable", label: "Comparison Table", icon: Table },
  { type: "image", label: "Image", icon: Image },
  { type: "youtube", label: "YouTube Video", icon: Video },
  { type: "quote", label: "Blockquote", icon: Quote },
  { type: "statistic", label: "Statistic Claim", icon: BarChart2 },
  { type: "callout", label: "Callout", icon: AlertTriangle },
  { type: "cta", label: "Call to Action", icon: ExternalLink },
  { type: "faq", label: "FAQ Item", icon: HelpCircle },
  { type: "code", label: "Code Block", icon: Code },
  { type: "citation", label: "Citation Claim", icon: FileText },
  { type: "divider", label: "Divider", icon: Minus },
];

function mapBnType(bnType: string): BlockType {
  const MAP: Record<string, BlockType> = {
    heading: "heading",
    paragraph: "paragraph",
    bulletListItem: "bulletList",
    numberedListItem: "numberedList",
    table: "table",
    image: "image",
    video: "youtube",
    quote: "quote",
    codeBlock: "code",
    divider: "divider",
  };
  return MAP[bnType] ?? "paragraph";
}

function getText(ic: unknown[]): string {
  if (!Array.isArray(ic)) return "";
  return ic
    .map((item: unknown) => {
      if (typeof item === "object" && item !== null && "text" in item) {
        return (item as { text: string }).text;
      }
      return "";
    })
    .join("");
}

function extractTableData(bn: Block): { headers: string[]; rows: string[][] } {
  const tc = bn.content as unknown as {
    type?: string;
    rows?: Array<{ cells: Array<{ content?: unknown[] } | unknown[]> }>;
  };
  if (tc && typeof tc === "object" && Array.isArray(tc.rows)) {
    const allRows: string[][] = tc.rows.map((row) => {
      return (row.cells ?? []).map((cell) => {
        const cellContent = Array.isArray(cell) ? cell : ((cell as { content?: unknown[] })?.content ?? []);
        return getText(cellContent);
      });
    });
    return {
      headers: allRows[0] ?? ["Column 1", "Column 2"],
      rows: allRows.slice(1),
    };
  }
  return { headers: ["Column 1", "Column 2"], rows: [["Value 1", "Value 2"]] };
}

export function extractBlockPreviewText(
  block: { type?: string; content?: unknown; props?: Record<string, unknown> },
  maxLen = 30
): string {
  const rawContent = block?.content;
  if (Array.isArray(rawContent)) {
    const text = getText(rawContent).trim();
    if (text) return text.slice(0, maxLen);
  } else if (
    rawContent &&
    typeof rawContent === "object" &&
    Array.isArray((rawContent as { rows?: unknown[] }).rows)
  ) {
    const rows = (rawContent as { rows: Array<{ cells?: Array<{ content?: unknown[] } | unknown[]> }> }).rows;
    const firstRowCells = (rows[0]?.cells ?? []).map((cell) => {
      const cellContent = Array.isArray(cell) ? cell : ((cell as { content?: unknown[] })?.content ?? []);
      return getText(cellContent).trim();
    }).filter(Boolean);
    if (firstRowCells.length > 0) {
      return `Table: ${firstRowCells.join(" | ")}`.slice(0, maxLen);
    }
    return "Table";
  }
  const caption = typeof block?.props?.caption === "string" ? block.props.caption.trim() : "";
  if (caption) return caption.slice(0, maxLen);
  return block?.type || "block";
}

function extractContent(
  bn: Block,
  resolvedType: BlockType,
  existing?: ArticleBlock
): Record<string, unknown> {
  const ic = (bn as unknown as { content?: unknown[] }).content ?? [];

  switch (resolvedType) {
    case "heading":
      return {
        level: (bn.props as Record<string, unknown>).level ?? 2,
        text: getText(ic),
      };
    case "bulletList":
    case "numberedList":
      return {
        text: getText(ic),
        items: [getText(ic)],
      };
    case "table": {
      const tableData = extractTableData(bn);
      return {
        headers: tableData.headers,
        rows: tableData.rows,
        caption: existing?.content?.caption ? String(existing.content.caption) : undefined,
      };
    }
    case "comparisonTable": {
      const tableData = extractTableData(bn);
      const headers = tableData.headers.length > 0 ? tableData.headers : ["Feature", "Our Brand", "Competitor"];
      const rowObjects = tableData.rows.map((row) => {
        const obj: Record<string, string> = {};
        headers.forEach((h, idx) => {
          obj[h] = row[idx] ?? "";
        });
        return obj;
      });
      return {
        headers,
        rows: rowObjects,
        caption: existing?.content?.caption ? String(existing.content.caption) : undefined,
      };
    }
    case "image":
      return {
        src: String((bn.props as Record<string, unknown>).url ?? ""),
        alt: String((bn.props as Record<string, unknown>).caption ?? "image"),
        caption: String((bn.props as Record<string, unknown>).caption ?? ""),
      };
    case "youtube":
      return {
        videoId: String((bn.props as Record<string, unknown>).url ?? ""),
        caption: String((bn.props as Record<string, unknown>).caption ?? ""),
      };
    case "quote":
      return {
        text: getText(ic),
        attribution: existing?.content?.attribution ? String(existing.content.attribution) : "",
        source: existing?.content?.source ? String(existing.content.source) : "",
      };
    case "statistic":
      return {
        value: existing?.content?.value ? String(existing.content.value) : getText(ic),
        label: existing?.content?.label ? String(existing.content.label) : "Metric",
        evidenceClaimId: existing?.content?.evidenceClaimId ? String(existing.content.evidenceClaimId) : undefined,
      };
    case "callout":
      return {
        variant: (existing?.content?.variant as string) ?? "info",
        text: getText(ic),
      };
    case "cta":
      return {
        text: getText(ic),
        href: existing?.content?.href ? String(existing.content.href) : "/",
        label: existing?.content?.label ? String(existing.content.label) : "Get Started",
      };
    case "faq":
      return {
        question: existing?.content?.question ? String(existing.content.question) : getText(ic),
        answer: existing?.content?.answer ? String(existing.content.answer) : "",
      };
    case "code":
      return {
        language: String((bn.props as Record<string, unknown>).language ?? "plaintext"),
        code: getText(ic),
      };
    case "citation":
      return {
        text: getText(ic),
        href: existing?.content?.href ? String(existing.content.href) : undefined,
        evidenceClaimId: existing?.content?.evidenceClaimId ? String(existing.content.evidenceClaimId) : undefined,
      };
    case "divider":
      return { style: "solid" };
    default:
      return { text: getText(ic) };
  }
}

/**
 * Convert a BlockNote block to an OmniRank ArticleBlock.
 * Preserves the stable BlockNote block id and custom canonical V1 block types.
 */
function bnBlockToOmniBlock(
  bn: Block,
  userId: string,
  blockTypeRegistry?: Map<string, BlockType>,
  existingBlocksById?: Map<string, ArticleBlock>
): ArticleBlock {
  const now = new Date().toISOString();
  const existing = existingBlocksById?.get(bn.id);
  const baseType = mapBnType(bn.type);

  // Preserve canonical V1 block types (comparisonTable, statistic, callout, cta, faq, citation)
  let resolvedType = blockTypeRegistry?.get(bn.id) ?? existing?.type ?? baseType;
  if (!V1_BLOCK_TYPES.includes(resolvedType)) {
    resolvedType = baseType;
  }

  const content = extractContent(bn, resolvedType, existing);

  // For statistic and citation, ensure at least one valid evidence reference exists
  let evidenceRefs = existing?.evidenceRefs ?? [];

  return {
    id: bn.id,
    type: resolvedType,
    schemaVersion: ARTICLE_SCHEMA_VERSION,
    content,
    attributes: existing?.attributes ?? {},
    sourceRefs: existing?.sourceRefs ?? [],
    evidenceRefs,
    provenance: existing?.provenance
      ? { ...existing.provenance, lastModifiedBy: userId, lastModifiedAt: now }
      : { createdBy: userId, createdAt: now },
    children: bn.children?.length
      ? bn.children.map((c) => bnBlockToOmniBlock(c as Block, userId, blockTypeRegistry, existingBlocksById))
      : undefined,
  };
}

/**
 * Convert an OmniRank ArticleBlock to a BlockNote PartialBlock for initialization.
 */
function omniBlockToBnPartial(block: ArticleBlock): Record<string, unknown> {
  const c = block.content as Record<string, unknown>;

  switch (block.type) {
    case "heading":
      return {
        id: block.id,
        type: "heading",
        props: { level: (c.level as 1 | 2 | 3) ?? 2 },
        content: [{ type: "text", text: String(c.text ?? ""), styles: {} }],
      };
    case "bulletList":
      return {
        id: block.id,
        type: "bulletListItem",
        content: [{ type: "text", text: String(c.text ?? ""), styles: {} }],
      };
    case "numberedList":
      return {
        id: block.id,
        type: "numberedListItem",
        content: [{ type: "text", text: String(c.text ?? ""), styles: {} }],
      };
    case "table": {
      const headers = (c.headers as string[]) ?? ["Column 1", "Column 2"];
      const rows = (c.rows as string[][]) ?? [["Value 1", "Value 2"]];
      const allRows = [headers, ...rows];
      return {
        id: block.id,
        type: "table",
        content: {
          type: "tableContent",
          rows: allRows.map((r) => ({
            cells: r.map((cellText) => [{ type: "text", text: String(cellText), styles: {} }]),
          })),
        },
      };
    }
    case "comparisonTable": {
      const headers = (c.headers as string[]) ?? ["Feature", "Our Brand", "Competitor"];
      const rows = (c.rows as Array<Record<string, string>>) ?? [
        { Feature: "Performance", "Our Brand": "10x", Competitor: "1x" },
      ];
      const rowArrays = rows.map((rowObj) => headers.map((h) => String(rowObj[h] ?? "")));
      const allRows = [headers, ...rowArrays];
      return {
        id: block.id,
        type: "table",
        content: {
          type: "tableContent",
          rows: allRows.map((r) => ({
            cells: r.map((cellText) => [{ type: "text", text: String(cellText), styles: {} }]),
          })),
        },
      };
    }
    case "image":
      return {
        id: block.id,
        type: "image",
        props: { url: String(c.src ?? ""), caption: String(c.caption ?? c.alt ?? "") },
      };
    case "youtube":
      return {
        id: block.id,
        type: "video",
        props: { url: String(c.videoId ?? "") },
      };
    case "quote":
      return {
        id: block.id,
        type: "quote",
        content: [{ type: "text", text: String(c.text ?? ""), styles: {} }],
      };
    case "code":
      return {
        id: block.id,
        type: "codeBlock",
        props: { language: String(c.language ?? "plaintext") },
        content: [{ type: "text", text: String(c.code ?? ""), styles: {} }],
      };
    case "divider":
      return {
        id: block.id,
        type: "divider",
      };
    case "statistic":
      return {
        id: block.id,
        type: "paragraph",
        content: [{ type: "text", text: `[Statistic: ${String(c.value ?? "")} - ${String(c.label ?? "")}]`, styles: { bold: true } }],
      };
    case "callout":
      return {
        id: block.id,
        type: "paragraph",
        content: [{ type: "text", text: `[${String(c.variant ?? "info").toUpperCase()}]: ${String(c.text ?? "")}`, styles: {} }],
      };
    case "cta":
      return {
        id: block.id,
        type: "paragraph",
        content: [{ type: "text", text: `[CTA: ${String(c.label ?? "")} -> ${String(c.href ?? "")}] ${String(c.text ?? "")}`, styles: { underline: true } }],
      };
    case "faq":
      return {
        id: block.id,
        type: "paragraph",
        content: [{ type: "text", text: `FAQ: ${String(c.question ?? "")}\nA: ${String(c.answer ?? "")}`, styles: {} }],
      };
    case "citation": {
      const citeText = String(c.text ?? "").trim();
      return {
        id: block.id,
        type: "paragraph",
        content: [{ type: "text", text: citeText.startsWith("[Citation]:") ? citeText : `[Citation]: ${citeText}`, styles: {} }],
      };
    }
    default: {
      const rawText = String(c.text ?? c.value ?? "");
      const marks = Array.isArray(c.marks)
        ? (c.marks as Array<{ type?: string; href?: string; text?: string }>).filter((m) => m?.type === "link" && m.href && m.text)
        : [];
      const inlineContent: Array<Record<string, unknown>> = [];

      // 1. Parse inline Markdown links [anchor text](https://...) directly into clickable BlockNote hyperlinks
      const mdLinkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
      if (mdLinkRegex.test(rawText)) {
        mdLinkRegex.lastIndex = 0;
        let lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = mdLinkRegex.exec(rawText)) !== null) {
          if (match.index > lastIndex) {
            inlineContent.push({ type: "text", text: rawText.slice(lastIndex, match.index), styles: {} });
          }
          inlineContent.push({
            type: "link",
            href: match[2],
            content: [{ type: "text", text: match[1], styles: {} }],
          });
          lastIndex = match.index + match[0].length;
        }
        if (lastIndex < rawText.length) {
          inlineContent.push({ type: "text", text: rawText.slice(lastIndex), styles: {} });
        }
      } else if (marks.length > 0) {
        // 2. Embed canonical paragraph `marks` as real clickable inline links behind matching words inside the paragraph!
        let remaining = rawText;
        for (const m of marks) {
          const anchor = String(m.text || "").trim();
          const href = String(m.href || "").trim();
          if (!anchor || !href) continue;
          const idx = remaining.toLowerCase().indexOf(anchor.toLowerCase());
          if (idx >= 0) {
            if (idx > 0) {
              inlineContent.push({ type: "text", text: remaining.slice(0, idx), styles: {} });
            }
            inlineContent.push({
              type: "link",
              href,
              content: [{ type: "text", text: remaining.slice(idx, idx + anchor.length), styles: {} }],
            });
            remaining = remaining.slice(idx + anchor.length);
          }
        }
        if (remaining) {
          inlineContent.push({ type: "text", text: remaining, styles: {} });
        }
        // Append any mark whose exact phrase wasn't found verbatim as a natural inline clickable phrase
        for (const m of marks) {
          const href = String(m.href || "").trim();
          const anchor = String(m.text || "").trim();
          const alreadyEmbedded = inlineContent.some((n) => n.type === "link" && n.href === href);
          if (!alreadyEmbedded && anchor && href) {
            inlineContent.push({ type: "text", text: " — explore ", styles: {} });
            inlineContent.push({
              type: "link",
              href,
              content: [{ type: "text", text: anchor, styles: {} }],
            });
          }
        }
      } else {
        inlineContent.push({ type: "text", text: rawText, styles: {} });
      }

      return {
        id: block.id,
        type: "paragraph",
        content: inlineContent.length > 0 ? inlineContent : [{ type: "text", text: rawText, styles: {} }],
      };
    }
  }
}

// ============================================================================
// Types
// ============================================================================

type LeftPanel = "outline" | "blocks" | "versions";
type RightPanel = "ai" | "seo" | "geo" | "evidence" | "brand" | "links" | "publish";

// ============================================================================
// Sub-components
// ============================================================================

function VersionRow({
  version,
  onRestore,
  onApprove,
  isApproved,
}: {
  version: ArticleVersion;
  onRestore: (id: string) => void;
  onApprove?: (id: string) => void;
  isApproved?: boolean;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onRestore(version.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onRestore(version.id);
        }
      }}
      title="Click to load this version into the editor"
      className="flex items-center justify-between px-2.5 py-2 rounded-xl border border-transparent hover:border-indigo-200 hover:bg-indigo-50/70 transition-all cursor-pointer group"
    >
      <div className="min-w-0 flex-1 pr-1">
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-semibold text-neutral-700 group-hover:text-indigo-700 truncate">
            v{version.versionNumber} {version.label && `— ${version.label}`}
          </span>
          {isApproved && (
            <span className="px-1.5 py-0.5 text-[9px] font-semibold bg-emerald-100 text-emerald-700 rounded-full shrink-0">
              Approved
            </span>
          )}
        </div>
        <div className="text-[10px] text-neutral-400 mt-0.5">
          {new Date(version.createdAt).toLocaleString()}
        </div>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {onApprove && !isApproved && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onApprove(version.id);
            }}
            className="p-1 rounded-lg text-emerald-600 bg-emerald-50/80 hover:bg-emerald-100 transition-colors cursor-pointer"
            title="Approve this version"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRestore(version.id);
          }}
          className="p-1 rounded-lg text-indigo-600 bg-indigo-50/80 hover:bg-indigo-100 transition-colors cursor-pointer"
          title="Load / restore this version"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

// ============================================================================
// Main Editor View
// ============================================================================

export type EditorDisplayMode = "inline" | "fullscreen" | "floating";

export interface ArticleEditorViewProps {
  articleId: string;
  brandId: string;
  organizationId: string;
  userId: string;
  initialTitle?: string;
  initialContent?: ArticleEnvelope;
  initialVersions?: ArticleVersion[];
  onAutosave?: (content: ArticleEnvelope) => Promise<void>;
  onSaveVersion?: (content: ArticleEnvelope, label: string) => Promise<ArticleVersion>;
  onRestoreVersion?: (versionId: string) => Promise<ArticleEnvelope | void>;
  displayMode?: EditorDisplayMode;
  onChangeDisplayMode?: (mode: EditorDisplayMode) => void;
  onOpenCostBreakdown?: () => void;
}

export function ArticleEditorView({
  articleId,
  brandId,
  organizationId,
  userId,
  initialTitle,
  initialContent,
  initialVersions = [],
  onAutosave,
  onSaveVersion,
  onRestoreVersion,
  displayMode = "inline",
  onChangeDisplayMode,
  onOpenCostBreakdown,
}: ArticleEditorViewProps) {
  // ---- State ----
  const [title, setTitle] = useState(initialContent?.title || initialTitle || "Untitled Article");
  const [seo, setSeo] = useState(initialContent?.seo ?? {});
  const [geo, setGeo] = useState(initialContent?.geo ?? {});
  const [versions, setVersions] = useState<ArticleVersion[]>(initialVersions);
  const [leftPanel, setLeftPanel] = useState<LeftPanel>("outline");
  const [rightPanel, setRightPanel] = useState<RightPanel>("seo");
  const [leftExpanded, setLeftExpanded] = useState(
    () => displayMode !== "floating" && (typeof window === "undefined" || window.innerWidth >= 1024)
  );
  const [rightExpanded, setRightExpanded] = useState(
    () => displayMode !== "floating" && (typeof window === "undefined" || window.innerWidth >= 1024)
  );
  const [activeOutlineBlockId, setActiveOutlineBlockId] = useState<string | null>(null);
  const editorScrollRef = useRef<HTMLDivElement | null>(null);
  const [versionLabel, setVersionLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // OR-P08 / OR-P09 / OR-P10 state
  const [selectedBlockId, setSelectedBlockId] = useState<string>("");
  const [aiInstruction, setAiInstruction] = useState("");
  const [aiQuality, setAiQuality] = useState<"economy" | "balanced" | "quality">("balanced");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiFeedback, setAiFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [briefIdInput, setBriefIdInput] = useState("");
  const fileImportInputRef = useRef<HTMLInputElement | null>(null);
  const [approvedVersionId, setApprovedVersionId] = useState<string | null>(null);

  // Audits & internal links state
  const [seoAudit, setSeoAudit] = useState<any>(null);
  const [geoAudit, setGeoAudit] = useState<any>(null);
  const [brandAudit, setBrandAudit] = useState<any>(null);
  const [evidenceAudit, setEvidenceAudit] = useState<any>(null);
  const [stepTelemetry, setStepTelemetry] = useState<{
    rewrite?: ExecutionTelemetry;
    seo?: ExecutionTelemetry;
    geo?: ExecutionTelemetry;
    brand?: ExecutionTelemetry;
    evidence?: ExecutionTelemetry;
  }>({});
  const [linkSuggestions, setLinkSuggestions] = useState<any[]>([]);
  const [insertedLinkUrls, setInsertedLinkUrls] = useState<string[]>([]);
  const [optimizeNote, setOptimizeNote] = useState<string | null>(null);
  const [auditLoading, setAuditLoading] = useState<string | null>(null);

  // WordPress Publishing state
  const [wpIntegrations, setWpIntegrations] = useState<any[]>([]);
  const [selectedIntegrationId, setSelectedIntegrationId] = useState<string>("");
  const [wpSiteName, setWpSiteName] = useState("");
  const [wpEndpointUrl, setWpEndpointUrl] = useState("");
  const [wpUsername, setWpUsername] = useState("");
  const [wpAppPassword, setWpAppPassword] = useState("");
  const [wpPublishStatus, setWpPublishStatus] = useState<"draft" | "publish" | "future">("draft");
  const [wpScheduledFor, setWpScheduledFor] = useState("");
  const [wpLoading, setWpLoading] = useState(false);
  const [wpTestMessage, setWpTestMessage] = useState<string | null>(null);
  const [wpMappings, setWpMappings] = useState<any[]>([]);

  // Counter to trigger debounced autosave on editor document change
  const [docVersion, setDocVersion] = useState(0);

  // Registry of block IDs to their canonical V1 BlockType
  const blockTypeRegistryRef = useRef<Map<string, BlockType>>(
    new Map((initialContent?.document?.blocks ?? []).map((b) => [b.id, b.type]))
  );

  // Keep a map of known blocks to preserve non-BlockNote metadata
  const blockMapRef = useRef<Map<string, ArticleBlock>>(
    new Map((initialContent?.document?.blocks ?? []).map((b) => [b.id, b]))
  );

  // ---- BlockNote editor instance ----
  const initialBnBlocks = useMemo(
    () => (initialContent?.document?.blocks ?? []).map(omniBlockToBnPartial),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleUploadEditorFile = useCallback(
    async (file: File): Promise<string> => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData?.session?.access_token;
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch(`/api/articles/${brandId}/${articleId}/upload-media`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: formData,
        });
        if (res.ok) {
          const data = await res.json();
          if (data.url) return String(data.url);
        }
      } catch {
        // Fallback to local data URL below
      }
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Failed to read uploaded image"));
        reader.readAsDataURL(file);
      });
    },
    [brandId, articleId]
  );

  const editor = useCreateBlockNote({
    initialContent: initialBnBlocks.length > 0 ? (initialBnBlocks as unknown as Block[]) : undefined,
    uploadFile: handleUploadEditorFile,
  });

  // Import a full article file (.md, .txt, .html) directly into the BlockNote editor
  const handleImportArticleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const lowerName = file.name.toLowerCase();
      let importedBlocks: unknown[] = [];

      if (lowerName.endsWith(".html") || lowerName.endsWith(".htm")) {
        importedBlocks = await editor.tryParseHTMLToBlocks(text);
      } else {
        importedBlocks = await editor.tryParseMarkdownToBlocks(text);
      }

      if (importedBlocks.length > 0) {
        editor.replaceBlocks(editor.document, importedBlocks as unknown as Block[]);
        const baseTitle = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();
        if (baseTitle && (!title || title === "Untitled Article")) {
          setTitle(baseTitle);
        }
        setStatusMessage(`Imported "${file.name}" (${importedBlocks.length} blocks).`);
        setTimeout(() => setStatusMessage(null), 3500);
      }
    } catch (err: unknown) {
      setStatusMessage(`Import failed: ${(err as Error).message}`);
    } finally {
      if (fileImportInputRef.current) fileImportInputRef.current.value = "";
    }
  };

  // Subscribe to BlockNote document changes to trigger debounced autosave
  useEffect(() => {
    return editor.onChange(() => {
      setDocVersion((v) => v + 1);
    });
  }, [editor]);

  // Build the current OmniRank envelope from editor state (canonical structured JSON, never HTML)
  const buildEnvelope = useCallback((): ArticleEnvelope => {
    const blocks = editor.document.map((bn) =>
      bnBlockToOmniBlock(bn, userId, blockTypeRegistryRef.current, blockMapRef.current)
    );
    // Update local cache
    blocks.forEach((b) => blockMapRef.current.set(b.id, b));

    return {
      schemaVersion: ARTICLE_SCHEMA_VERSION,
      articleId,
      brandId,
      locale: initialContent?.locale ?? "en",
      title,
      slug: initialContent?.slug ?? "",
      document: { blocks },
      metadata: { ...(initialContent?.metadata ?? {}), status: initialContent?.metadata?.status ?? "drafting" },
      seo,
      geo,
      sources: initialContent?.sources ?? [],
      relationships: initialContent?.relationships ?? [],
      provenance: initialContent?.provenance ?? {
        createdBy: userId,
        createdAt: new Date().toISOString(),
      },
    };
  }, [editor, userId, articleId, brandId, title, seo, geo, initialContent]);

  // Autosave triggers ONLY after initial mount when user actually edits document or metadata
  // (prevents spurious on-mount autosave from clearing approved_version_id when reopening approved articles)
  const hasMountedAutosaveRef = useRef(false);
  const isDirtyRef = useRef(false);
  const latestAutosaveFnRef = useRef<(() => void) | null>(null);
  latestAutosaveFnRef.current = () => {
    if (onAutosave && isDirtyRef.current) {
      isDirtyRef.current = false;
      onAutosave(buildEnvelope()).catch(() => {});
    }
  };

  useEffect(() => {
    return () => {
      latestAutosaveFnRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!onAutosave) return;
    if (!hasMountedAutosaveRef.current) {
      hasMountedAutosaveRef.current = true;
      return;
    }
    isDirtyRef.current = true;
    const timer = setTimeout(async () => {
      setSaving(true);
      try {
        await onAutosave(buildEnvelope());
        isDirtyRef.current = false;
        setLastSaved(new Date());
      } catch {
        // autosave failure is non-critical
      } finally {
        setSaving(false);
      }
    }, 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docVersion, title, seo, geo, onAutosave]);

  // Scroll to and focus a specific block in BlockNote (used by Outline clicks, Block insertion, Rewrites & SEO/GEO boosts)
  const [lastChangedBlockIds, setLastChangedBlockIds] = useState<string[]>([]);

  const highlightBlocksInEditor = useCallback(
    (blockIds: string[], focusFirst = true) => {
      if (!blockIds.length) return;
      setLastChangedBlockIds(blockIds);
      const firstId = blockIds[0];
      if (focusFirst) {
        setActiveOutlineBlockId(firstId);
        try {
          editor.setTextCursorPosition(firstId, "start");
          editor.focus();
        } catch {
          // Fallback to DOM scrolling
        }
      }
      setTimeout(() => {
        const container = editorScrollRef.current || document;
        blockIds.forEach((id, idx) => {
          const el = container.querySelector(`[data-id="${CSS.escape(id)}"]`) as HTMLElement | null;
          if (el) {
            if (idx === 0) {
              el.scrollIntoView({ behavior: "smooth", block: "center" });
            }
            el.style.transition = "background-color 0.35s ease, box-shadow 0.35s ease";
            el.style.backgroundColor = "#dcfce7";
            el.style.boxShadow = "0 0 0 2px #22c55e";
            el.style.borderRadius = "8px";
            setTimeout(() => {
              el.style.backgroundColor = "";
              el.style.boxShadow = "";
            }, 4200);
          }
        });
      }, 90);
    },
    [editor]
  );

  const scrollToBlock = useCallback(
    (blockId: string) => {
      highlightBlocksInEditor([blockId], true);
    },
    [highlightBlocksInEditor]
  );

  // Insert block handler for Blocks tab
  const handleInsertBlock = (type: BlockType) => {
    const lastBlock = editor.document[editor.document.length - 1];
    const newId = crypto.randomUUID();
    blockTypeRegistryRef.current.set(newId, type);

    let newBnBlock: Record<string, unknown>;

    switch (type) {
      case "heading":
        newBnBlock = { id: newId, type: "heading", props: { level: 2 }, content: [{ type: "text", text: "New Heading", styles: {} }] };
        break;
      case "bulletList":
        newBnBlock = { id: newId, type: "bulletListItem", content: [{ type: "text", text: "Bullet list item", styles: {} }] };
        break;
      case "numberedList":
        newBnBlock = { id: newId, type: "numberedListItem", content: [{ type: "text", text: "Numbered list item", styles: {} }] };
        break;
      case "table":
        newBnBlock = {
          id: newId,
          type: "table",
          content: {
            type: "tableContent",
            rows: [
              { cells: [[{ type: "text", text: "Column 1", styles: {} }], [{ type: "text", text: "Column 2", styles: {} }]] },
              { cells: [[{ type: "text", text: "Data 1", styles: {} }], [{ type: "text", text: "Data 2", styles: {} }]] },
            ],
          },
        };
        break;
      case "comparisonTable":
        newBnBlock = {
          id: newId,
          type: "table",
          content: {
            type: "tableContent",
            rows: [
              { cells: [[{ type: "text", text: "Feature", styles: {} }], [{ type: "text", text: "Our Brand", styles: {} }], [{ type: "text", text: "Competitor", styles: {} }]] },
              { cells: [[{ type: "text", text: "Performance", styles: {} }], [{ type: "text", text: "High", styles: {} }], [{ type: "text", text: "Medium", styles: {} }]] },
            ],
          },
        };
        break;
      case "image":
        newBnBlock = { id: newId, type: "image", props: { url: "https://placehold.co/600x400", caption: "Image caption" } };
        break;
      case "youtube":
        newBnBlock = { id: newId, type: "video", props: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } };
        break;
      case "quote":
        newBnBlock = { id: newId, type: "quote", content: [{ type: "text", text: "Quote text here...", styles: {} }] };
        break;
      case "code":
        newBnBlock = { id: newId, type: "codeBlock", props: { language: "typescript" }, content: [{ type: "text", text: "// Code goes here", styles: {} }] };
        break;
      case "divider":
        newBnBlock = { id: newId, type: "divider" };
        break;
      case "statistic":
        newBnBlock = { id: newId, type: "paragraph", content: [{ type: "text", text: "[Statistic: 99.9% - Uptime Guarantee]", styles: { bold: true } }] };
        break;
      case "callout":
        newBnBlock = { id: newId, type: "paragraph", content: [{ type: "text", text: "[TIP]: Critical architectural pattern note.", styles: { italic: true } }] };
        break;
      case "cta":
        newBnBlock = { id: newId, type: "paragraph", content: [{ type: "text", text: "[CTA: Get Started -> /signup] Explore OmniRank", styles: { underline: true } }] };
        break;
      case "faq":
        newBnBlock = { id: newId, type: "paragraph", content: [{ type: "text", text: "FAQ: How does OmniRank guarantee consistency?\nAnswer: Through canonical versioned JSON schema validation.", styles: {} }] };
        break;
      case "citation":
        newBnBlock = { id: newId, type: "paragraph", content: [{ type: "text", text: "[Citation]: Source citation claim reference.", styles: {} }] };
        break;
      default:
        newBnBlock = { id: newId, type: "paragraph", content: [{ type: "text", text: "New paragraph content...", styles: {} }] };
        break;
    }

    try {
      editor.insertBlocks([newBnBlock as unknown as Block], lastBlock, "after");
      setStatusMessage(`Added ${type} block.`);
      setTimeout(() => scrollToBlock(newId), 60);
      setTimeout(() => setStatusMessage(null), 2500);
    } catch {
      // fallback insert
    }
  };

  const handleSaveVersion = async () => {
    if (!onSaveVersion) return;
    const label = versionLabel.trim() || `Milestone ${versions.length + 1}`;
    const envelope = buildEnvelope();
    if (onAutosave) {
      await onAutosave(envelope);
      isDirtyRef.current = false;
      setLastSaved(new Date());
    }
    const version = await onSaveVersion(envelope, label);
    setVersions((prev) => [version, ...prev]);
    setVersionLabel("");
    setStatusMessage(`Version ${version.versionNumber} saved.`);
    setTimeout(() => setStatusMessage(null), 3000);
  };

  const handleRestoreVersion = async (versionId: string) => {
    if (!onRestoreVersion) return;
    const restored = await onRestoreVersion(versionId);
    if (restored && restored.document) {
      // Replace the visible BlockNote document with restored content
      const restoredBnBlocks = (restored.document.blocks ?? []).map(omniBlockToBnPartial);
      if (restoredBnBlocks.length > 0) {
        editor.replaceBlocks(editor.document, restoredBnBlocks as unknown as Block[]);
      } else {
        editor.replaceBlocks(editor.document, [{ type: "paragraph" } as unknown as Block]);
      }
      // Re-populate block registries with restored blocks
      blockTypeRegistryRef.current.clear();
      blockMapRef.current.clear();
      (restored.document.blocks ?? []).forEach((b) => {
        blockTypeRegistryRef.current.set(b.id, b.type);
        blockMapRef.current.set(b.id, b);
      });
      if (restored.title) setTitle(restored.title);
      if (restored.seo) setSeo(restored.seo);
      if (restored.geo) setGeo(restored.geo);
    }
    setStatusMessage("Version restored to working document.");
    setTimeout(() => setStatusMessage(null), 3000);
  };

  const getAuthToken = async () => {
    const { data: sessionData } = await supabase.auth.getSession();
    return sessionData?.session?.access_token || (!isLiveBrowserSupabaseConfigured() ? "demo-token" : undefined);
  };

  const handleRewriteBlock = async () => {
    if (!selectedBlockId || !aiInstruction.trim()) return;
    setAiLoading(true);
    setAiFeedback(null);
    setStatusMessage("Rewriting block with AI...");
    try {
      // Build current block snapshot so even newly added/unsaved blocks can be rewritten
      const currentBnBlock = editor.document.find((b) => b.id === selectedBlockId);
      const currentOmniBlock = currentBnBlock
        ? bnBlockToOmniBlock(currentBnBlock, userId, blockTypeRegistryRef.current, blockMapRef.current)
        : undefined;

      const token = await getAuthToken();
      const res = await fetch(`/api/articles/${brandId}/${articleId}/blocks/${selectedBlockId}/rewrite`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token || "demo-token"}` },
        body: JSON.stringify({
          instruction: aiInstruction.trim(),
          organizationId,
          quality: aiQuality,
          currentBlock: currentOmniBlock,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Rewrite failed");
      const updatedBlock = data.rewrittenBlock as ArticleBlock | undefined;
      if (updatedBlock) {
        blockMapRef.current.set(updatedBlock.id, updatedBlock);
        const bnPartial = omniBlockToBnPartial(updatedBlock) as Record<string, unknown>;
        const { id: _ignoreId, ...updatePayload } = bnPartial;
        editor.updateBlock(selectedBlockId, updatePayload as any);
        setDocVersion((v) => v + 1);
        setTimeout(() => scrollToBlock(selectedBlockId), 60);
      }
      setStatusMessage("Block rewritten ✓");
      setAiFeedback({
        type: "success",
        text: `Block rewritten successfully${data.modelUsed ? ` (${data.modelUsed})` : ""}.`,
      });
      const rwTel: ExecutionTelemetry = data.executionTelemetry ?? {
        engine: "openrouter_ai",
        model: data.modelUsed || "openrouter/auto",
        costUsd: 0,
      };
      setStepTelemetry((prev) => ({ ...prev, rewrite: mergeTelemetry(prev.rewrite, rwTel) }));
      setAiInstruction("");
      setTimeout(() => setStatusMessage(null), 3500);
    } catch (err: any) {
      setAiFeedback({ type: "error", text: err.message || "Rewrite failed" });
      setStatusMessage(null);
    } finally {
      setAiLoading(false);
    }
  };

  const handleGenerateFromBrief = async () => {
    if (!briefIdInput) return;
    setAiLoading(true);
    setStatusMessage("Generating draft from brief...");
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/articles/${brandId}/generate-from-brief`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ briefId: briefIdInput, articleId, organizationId, quality: aiQuality }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Generation failed");
      const blocks: ArticleBlock[] = data.blocks || [];
      if (blocks.length > 0) {
        const bnPartials = blocks.map(omniBlockToBnPartial);
        editor.replaceBlocks(editor.document, bnPartials as any);
        blocks.forEach((b) => {
          blockTypeRegistryRef.current.set(b.id, b.type);
          blockMapRef.current.set(b.id, b);
        });
      }
      if (data.version) {
        setVersions((prev) => [data.version, ...prev]);
      }
      setStatusMessage(`Generated ${blocks.length} blocks`);
    } catch (err: any) {
      alert(err.message);
      setStatusMessage(null);
    } finally {
      setAiLoading(false);
    }
  };

  const applyWorkingDocToEditor = (workingDoc: ArticleEnvelope): string[] => {
    const blocks: ArticleBlock[] = workingDoc?.document?.blocks || [];
    const prevSnapshot = new Map<string, string>();
    for (const oldBlk of editor.document) {
      prevSnapshot.set(oldBlk.id, JSON.stringify(oldBlk.content ?? ""));
    }
    const changedIds: string[] = [];
    if (blocks.length > 0) {
      const bnPartials = blocks.map(omniBlockToBnPartial);
      for (let i = 0; i < blocks.length; i++) {
        const blk = blocks[i];
        const nextStr = JSON.stringify((bnPartials[i] as Record<string, unknown>)?.content ?? "");
        if (!prevSnapshot.has(blk.id) || prevSnapshot.get(blk.id) !== nextStr) {
          changedIds.push(blk.id);
        }
      }
      editor.replaceBlocks(editor.document, bnPartials as any);
      blocks.forEach((b) => {
        blockTypeRegistryRef.current.set(b.id, b.type);
        blockMapRef.current.set(b.id, b);
      });
      if (changedIds.length > 0) {
        highlightBlocksInEditor(changedIds, true);
      }
    }
    return changedIds;
  };

  const handleAutoImproveSeo = async () => {
    setAuditLoading("seo-opt");
    setOptimizeNote(null);
    setStatusMessage("Auto-improving SEO title, meta description & depth...");
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/articles/${brandId}/${articleId}/optimize/seo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ organizationId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "SEO optimization failed");
      if (data.workingDocument) {
        const changed = applyWorkingDocToEditor(data.workingDocument);
        if (changed.length > 0) {
          setStatusMessage(`SEO optimized → ${data.audit?.score ?? 100}/100 (highlighted ${changed.length} updated block${changed.length === 1 ? "" : "s"})`);
        } else {
          setStatusMessage(`SEO optimized → ${data.audit?.score ?? 100}/100`);
        }
      } else {
        setStatusMessage(`SEO optimized → ${data.audit?.score ?? 100}/100`);
      }
      if (data.title) setTitle(data.title);
      if (data.seo) setSeo(data.seo);
      if (data.audit) setSeoAudit(data.audit);
      const seoTel: ExecutionTelemetry = data.executionTelemetry ?? {
        engine: "deterministic_engine",
        model: "OmniRank SEO Rule Engine (Local — No AI Call)",
        costUsd: 0,
      };
      setStepTelemetry((prev) => ({ ...prev, seo: mergeTelemetry(prev.seo, seoTel) }));
      const summary = Array.isArray(data.changesApplied) && data.changesApplied.length > 0
        ? data.changesApplied.join(" · ")
        : "SEO score refreshed.";
      setOptimizeNote(summary);
    } catch (err: any) {
      alert(err.message);
      setStatusMessage(null);
    } finally {
      setAuditLoading(null);
    }
  };

  const handleBoostGeo = async () => {
    setAuditLoading("geo-opt");
    setOptimizeNote(null);
    setStatusMessage("Boosting GEO score (adding FAQs, citations & focus)...");
    try {
      const token = await getAuthToken();
      const geoFocus = (geo as Record<string, string>).geoFocus ?? "";
      const res = await fetch(`/api/articles/${brandId}/${articleId}/optimize/geo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ organizationId, geoFocus }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "GEO optimization failed");
      if (data.workingDocument) {
        const changed = applyWorkingDocToEditor(data.workingDocument);
        setStatusMessage(
          changed.length > 0
            ? `GEO boosted → ${data.audit?.score ?? 0}/100 (jumped to ${changed.length} new block${changed.length === 1 ? "" : "s"})`
            : `GEO boosted → ${data.audit?.score ?? 0}/100`
        );
      } else {
        setStatusMessage(`GEO boosted → ${data.audit?.score ?? 0}/100`);
      }
      if (data.geo) setGeo(data.geo);
      if (data.audit) setGeoAudit(data.audit);
      const geoTel: ExecutionTelemetry = data.executionTelemetry ?? {
        engine: "deterministic_engine",
        model: "OmniRank GEO Optimizer (Local — No AI Call)",
        costUsd: 0,
      };
      setStepTelemetry((prev) => ({ ...prev, geo: mergeTelemetry(prev.geo, geoTel) }));
      const summaryParts = [...(data.changesApplied ?? []), ...(data.note ? [data.note] : [])];
      setOptimizeNote(summaryParts.join(" · ") || "GEO recommendations applied.");
    } catch (err: any) {
      alert(err.message);
      setStatusMessage(null);
    } finally {
      setAuditLoading(null);
    }
  };

  const handleAutoFixBrand = async () => {
    setAuditLoading("brand-opt");
    setOptimizeNote(null);
    setStatusMessage("Auto-fixing brand compliance violations...");
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/articles/${brandId}/${articleId}/optimize/brand`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ organizationId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Brand optimization failed");
      if (data.workingDocument) applyWorkingDocToEditor(data.workingDocument);
      if (data.audit) setBrandAudit(data.audit);
      const brandTel: ExecutionTelemetry = data.executionTelemetry ?? {
        engine: "deterministic_engine",
        model: "OmniRank Brand Policy Engine (Local — No AI Call)",
        costUsd: 0,
      };
      setStepTelemetry((prev) => ({ ...prev, brand: mergeTelemetry(prev.brand, brandTel) }));
      setOptimizeNote(
        Array.isArray(data.changesApplied) && data.changesApplied.length > 0
          ? data.changesApplied.join(" · ")
          : "Brand compliance audit refreshed."
      );
      setStatusMessage(`Brand score → ${data.audit?.score ?? 100}/100`);
    } catch (err: any) {
      alert(err.message);
      setStatusMessage(null);
    } finally {
      setAuditLoading(null);
    }
  };

  const handleInsertInternalLink = (suggestion: { anchorText: string; destinationUrl: string; reason?: string }) => {
    const lastBlock = editor.document[editor.document.length - 1];
    const linkBlock = {
      type: "paragraph",
      content: [
        { type: "text", text: "Related reading: ", styles: { italic: true } },
        {
          type: "link",
          href: suggestion.destinationUrl,
          content: [{ type: "text", text: suggestion.anchorText, styles: { bold: true } }],
        },
      ],
    };
    if (lastBlock) {
      editor.insertBlocks([linkBlock as any], lastBlock, "after");
    } else {
      editor.replaceBlocks(editor.document, [linkBlock as any]);
    }
    setInsertedLinkUrls((prev) => Array.from(new Set([...prev, suggestion.destinationUrl])));
    setStatusMessage(`Inserted internal link "${suggestion.anchorText}"`);
  };

  const handleInsertAllLinks = () => {
    const remaining = linkSuggestions.filter((s) => !insertedLinkUrls.includes(s.destinationUrl));
    for (const s of remaining) {
      handleInsertInternalLink(s);
    }
    if (remaining.length > 0) {
      setStatusMessage(`Inserted ${remaining.length} internal link(s) into article`);
    }
  };

  const handleRunSeoAudit = async () => {
    setAuditLoading("seo");
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/articles/${brandId}/${articleId}/audits/seo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ organizationId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSeoAudit(data.audit);
      setStepTelemetry((prev) => ({
        ...prev,
        seo: mergeTelemetry(prev.seo, {
          engine: "deterministic_engine",
          model: "OmniRank SEO Audit Engine (Local — No AI Call)",
          costUsd: 0,
        }),
      }));
    } catch (err: any) {
      alert(err.message);
    } finally {
      setAuditLoading(null);
    }
  };

  const handleRunGeoAudit = async () => {
    setAuditLoading("geo");
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/articles/${brandId}/${articleId}/audits/geo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ organizationId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setGeoAudit(data.audit);
      setStepTelemetry((prev) => ({
        ...prev,
        geo: mergeTelemetry(prev.geo, {
          engine: "deterministic_engine",
          model: "OmniRank GEO Audit Engine (Local — No AI Call)",
          costUsd: 0,
        }),
      }));
    } catch (err: any) {
      alert(err.message);
    } finally {
      setAuditLoading(null);
    }
  };

  const handleRunBrandAudit = async () => {
    setAuditLoading("brand");
    try {
      const token = await getAuthToken();
      const targetVersionId = versions[0]?.id || approvedVersionId || undefined;
      const res = await fetch(`/api/articles/${brandId}/${articleId}/audits/brand`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ organizationId, versionId: targetVersionId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setBrandAudit(data.audit);
      setStepTelemetry((prev) => ({
        ...prev,
        brand: mergeTelemetry(prev.brand, {
          engine: "deterministic_engine",
          model: "OmniRank Brand Policy Engine (Local — No AI Call)",
          costUsd: 0,
        }),
      }));
    } catch (err: any) {
      alert(err.message);
    } finally {
      setAuditLoading(null);
    }
  };

  const handleApproveVersion = async (vId: string) => {
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/articles/${brandId}/${articleId}/versions/${vId}/approve-version`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Approval failed");
      setApprovedVersionId(vId);
      setStatusMessage(`Version approved (bound to v${vId.slice(0, 8)})`);
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleRunEvidenceAudit = async () => {
    setAuditLoading("evidence");
    try {
      const token = await getAuthToken();
      const targetVersionId = versions[0]?.id || approvedVersionId || undefined;
      const res = await fetch(`/api/articles/${brandId}/${articleId}/audits/evidence`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ organizationId, versionId: targetVersionId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setEvidenceAudit(data.audit);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setAuditLoading(null);
    }
  };

  const handleGenerateLinks = async () => {
    setAuditLoading("links");
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/articles/${brandId}/${articleId}/internal-links`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setLinkSuggestions(data.suggestions ?? []);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setAuditLoading(null);
    }
  };

  const loadWpPublishingData = useCallback(async () => {
    try {
      const token = await getAuthToken();
      const [intRes, mapRes] = await Promise.all([
        fetch(`/api/publishing/${brandId}/integrations`, {
          headers: { Authorization: `Bearer ${token || "demo-token"}` },
        }),
        fetch(`/api/publishing/${brandId}/articles/${articleId}/mappings`, {
          headers: { Authorization: `Bearer ${token || "demo-token"}` },
        }),
      ]);
      if (intRes.ok) {
        const intData = await intRes.json();
        const list = intData.integrations ?? [];
        setWpIntegrations(list);
        if (list.length > 0 && !selectedIntegrationId) {
          setSelectedIntegrationId(list[0].id);
        }
      }
      if (mapRes.ok) {
        const mapData = await mapRes.json();
        setWpMappings(mapData.mappings ?? []);
      }
    } catch {
      // Non-blocking initial load
    }
  }, [brandId, articleId, selectedIntegrationId]);

  useEffect(() => {
    if (rightPanel === "publish") {
      loadWpPublishingData();
    }
  }, [rightPanel, loadWpPublishingData]);

  const handleConnectWordPress = async () => {
    if (!wpEndpointUrl.trim() || !wpUsername.trim() || !wpAppPassword.trim()) {
      setWpTestMessage("Error: Please enter Site URL, WP Username, and Application Password before saving.");
      return;
    }
    setWpLoading(true);
    setWpTestMessage("Encrypting credentials & saving WordPress connection...");
    try {
      const normalizedUrl = /^https?:\/\//i.test(wpEndpointUrl.trim())
        ? wpEndpointUrl.trim()
        : `https://${wpEndpointUrl.trim()}`;
      const token = await getAuthToken();
      const res = await fetch(`/api/publishing/${brandId}/integrations/wordpress`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token || "demo-token"}` },
        body: JSON.stringify({
          name: wpSiteName.trim() || new URL(normalizedUrl).hostname,
          endpointUrl: normalizedUrl,
          username: wpUsername.trim(),
          appPassword: wpAppPassword.trim(),
          organizationId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Failed to save WordPress integration (${res.status})`);
      setWpAppPassword("");
      setSelectedIntegrationId(data.integration.id);
      setWpTestMessage(`Connected & encrypted: ${data.integration.endpointUrl} (${data.integration.maskedUsername}). Click Test Connection to verify.`);
      await loadWpPublishingData();
    } catch (err: any) {
      setWpTestMessage(`Error: ${err.message || "Could not save WordPress connection"}`);
    } finally {
      setWpLoading(false);
    }
  };

  const handleTestWordPress = async () => {
    if (!selectedIntegrationId) {
      setWpTestMessage("Error: Select a connected WordPress site first.");
      return;
    }
    setWpLoading(true);
    setWpTestMessage("Testing WordPress REST API credentials...");
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/publishing/${brandId}/integrations/${selectedIntegrationId}/test`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token || "demo-token"}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `Connection test failed (${res.status})`);
      setWpTestMessage(
        data.success
          ? `Verified: ${data.message || "WordPress REST API authenticated successfully!"}`
          : `Error: ${data.message || data.error || "WordPress rejected the credentials. Verify Application Password & REST API access."}`
      );
    } catch (err: any) {
      setWpTestMessage(`Error: ${err.message || "Connection test failed"}`);
    } finally {
      setWpLoading(false);
    }
  };

  const handlePublishToWordPress = async () => {
    const targetVersionId = approvedVersionId || versions[0]?.id;
    if (!selectedIntegrationId) {
      setWpTestMessage("Error: Connect and select a WordPress site first.");
      return;
    }
    if (!targetVersionId) {
      setWpTestMessage("Error: Save a milestone version (Left panel → Versions → Save milestone) before syncing to WordPress.");
      return;
    }
    setWpLoading(true);
    setWpTestMessage(`Syncing article as '${wpPublishStatus}' to WordPress...`);
    try {
      const token = await getAuthToken();
      const res = await fetch(`/api/publishing/${brandId}/articles/${articleId}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token || "demo-token"}` },
        body: JSON.stringify({
          versionId: targetVersionId,
          integrationId: selectedIntegrationId,
          status: wpPublishStatus,
          scheduledFor: wpPublishStatus === "future" ? wpScheduledFor : undefined,
          organizationId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Publishing failed (${res.status})`);
      setWpTestMessage(
        `Success: WordPress ${data.status} synced (Post #${data.remotePostId})${data.idempotent ? " [Already synced]" : ""}`
      );
      await loadWpPublishingData();
    } catch (err: any) {
      setWpTestMessage(`Error: ${err.message || "Publishing failed"}`);
    } finally {
      setWpLoading(false);
    }
  };

  // ---- Left tabs ----
  const leftTabs: Array<{ id: LeftPanel; label: string; icon: typeof FileText }> = [
    { id: "outline", label: "Outline", icon: FileText },
    { id: "blocks", label: "Blocks", icon: List },
    { id: "versions", label: "Versions", icon: History },
  ];

  // ---- Right tabs ----
  const rightTabs: Array<{ id: RightPanel; label: string; icon: typeof Cpu }> = [
    { id: "ai", label: "AI", icon: Cpu },
    { id: "seo", label: "SEO", icon: Search },
    { id: "geo", label: "GEO", icon: Globe },
    { id: "evidence", label: "Evidence", icon: Shield },
    { id: "brand", label: "Brand", icon: Tag },
    { id: "links", label: "Links", icon: Link2 },
    { id: "publish", label: "Publish", icon: ExternalLink },
  ];

  return (
    <div className="flex h-full overflow-hidden bg-[#f8f7ff] relative min-w-0" data-testid="article-editor">
      {/* LEFT PANEL (Overlay drawer on mobile/tablet when expanded, inline on desktop) */}
      <aside
        className={cn(
          "flex flex-col border-r border-indigo-100 bg-white/95 transition-all duration-200 shrink-0",
          leftExpanded
            ? "w-64 sm:w-56 max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-30 max-md:shadow-2xl"
            : "w-10 sm:w-11"
        )}
      >
        <div className={cn("p-2 flex items-center border-b border-indigo-50", leftExpanded ? "justify-between" : "justify-center")}>
          {leftExpanded && (
            <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-400 px-1">
              Navigator
            </span>
          )}
          <button
            type="button"
            id="toggle-editor-left-sidebar"
            onClick={() => setLeftExpanded((p) => !p)}
            title={leftExpanded ? "Collapse left sidebar" : "Expand left sidebar"}
            className="p-1.5 rounded-lg bg-indigo-50/70 text-indigo-600 hover:bg-indigo-100 transition-colors cursor-pointer"
          >
            {leftExpanded ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
          </button>
        </div>

        {leftExpanded && (
          <>
            <div className="flex border-b border-indigo-100">
              {leftTabs.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setLeftPanel(tab.id)}
                    className={cn(
                      "flex-1 flex flex-col items-center py-2 text-[10px] font-semibold transition-colors cursor-pointer",
                      leftPanel === tab.id
                        ? "text-indigo-700 bg-indigo-50/60 border-b-2 border-indigo-500"
                        : "text-neutral-400 hover:text-indigo-600 hover:bg-indigo-50/30"
                    )}
                  >
                    <Icon className="w-3.5 h-3.5 mb-0.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {leftPanel === "outline" && (
                <>
                  {editor.document.filter((b) => b.type === "heading").length === 0 ? (
                    <p className="text-[11px] text-neutral-400 px-1">Add headings in the editor to build an interactive outline.</p>
                  ) : (
                    editor.document
                      .filter((b) => b.type === "heading")
                      .map((b) => {
                        const text = extractBlockPreviewText(b as unknown as { type?: string; content?: unknown; props?: Record<string, unknown> }, 44) || "(empty)";
                        const level = (b.props as Record<string, unknown>).level as number ?? 2;
                        const isSelected = activeOutlineBlockId === b.id;
                        return (
                          <button
                            type="button"
                            key={b.id}
                            onClick={() => scrollToBlock(b.id)}
                            title={`Jump to: ${text}`}
                            className={cn(
                              "w-full text-left text-[11px] px-2 py-1.5 rounded-lg transition-colors cursor-pointer truncate block",
                              isSelected
                                ? "bg-indigo-100 text-indigo-800 font-semibold"
                                : "text-neutral-600 hover:bg-indigo-50 hover:text-indigo-700"
                            )}
                            style={{ paddingLeft: `${(level - 1) * 8 + 8}px` }}
                          >
                            {text}
                          </button>
                        );
                      })
                  )}
                </>
              )}

              {leftPanel === "blocks" && (
                <div className="space-y-1">
                  <p className="text-[10px] text-indigo-400 font-semibold uppercase tracking-wider px-1 mb-2">
                    Content Blocks
                  </p>
                  {INSERTABLE_BLOCKS.map((b) => {
                    const Icon = b.icon;
                    return (
                      <button
                        type="button"
                        key={b.type}
                        onClick={() => handleInsertBlock(b.type)}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-xs rounded-lg text-neutral-700 hover:bg-indigo-50 hover:text-indigo-700 transition-colors cursor-pointer text-left"
                      >
                        <Icon className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                        <span className="truncate">{b.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {leftPanel === "versions" && (
                <div className="space-y-1.5">
                  <div className="mb-2 space-y-1.5">
                    <input
                      type="text"
                      value={versionLabel}
                      onChange={(e) => setVersionLabel(e.target.value)}
                      placeholder="Version label…"
                      className="w-full text-xs border border-indigo-200 rounded-lg px-2 py-1.5 outline-none focus:border-indigo-400"
                    />
                    <button
                      type="button"
                      onClick={handleSaveVersion}
                      disabled={!onSaveVersion}
                      className="w-full text-xs bg-indigo-600 text-white rounded-lg px-2 py-1.5 hover:bg-indigo-700 disabled:opacity-50 cursor-pointer font-semibold"
                    >
                      Save milestone
                    </button>
                  </div>
                  {versions.length === 0 ? (
                    <p className="text-[11px] text-neutral-400 px-1">No versions yet.</p>
                  ) : (
                    versions.map((v) => (
                      <VersionRow
                        key={v.id}
                        version={v}
                        onRestore={handleRestoreVersion}
                        onApprove={handleApproveVersion}
                        isApproved={approvedVersionId === v.id}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </aside>

      {/* CENTER — EDITOR */}
      <main className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Toolbar */}
        <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-indigo-100 bg-white/95 shrink-0">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Article title…"
            className="text-sm font-semibold bg-transparent outline-none text-neutral-800 placeholder-neutral-300 flex-1 min-w-0 mr-2"
          />
          <div className="flex items-center gap-1.5 shrink-0">
            {statusMessage && <span className="text-xs text-indigo-600 font-medium hidden md:inline">{statusMessage}</span>}
            {lastChangedBlockIds.length > 0 && (
              <button
                type="button"
                onClick={() => highlightBlocksInEditor(lastChangedBlockIds, true)}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 cursor-pointer"
                title="Jump to and highlight the latest AI / SEO / GEO changes"
              >
                <Sparkles className="w-3 h-3 text-emerald-600" />
                <span>Jump to Change ({lastChangedBlockIds.length})</span>
              </button>
            )}
            {saving && <span className="text-xs text-neutral-400">Saving…</span>}
            {lastSaved && !saving && (
              <span className="text-xs text-neutral-400 hidden lg:inline">Saved {lastSaved.toLocaleTimeString()}</span>
            )}
            {onChangeDisplayMode && (
              <div className="flex items-center gap-1 mr-1 pl-2 border-l border-indigo-100">
                <button
                  type="button"
                  id="editor-floating-btn"
                  onClick={() => onChangeDisplayMode(displayMode === "floating" ? "inline" : "floating")}
                  title={displayMode === "floating" ? "Dock editor back inline" : "Float editor on top of other tabs"}
                  className={cn(
                    "inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer",
                    displayMode === "floating"
                      ? "bg-purple-100 text-purple-800 border border-purple-200"
                      : "bg-indigo-50/80 text-indigo-700 hover:bg-indigo-100 border border-indigo-100"
                  )}
                >
                  <PictureInPicture2 className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">{displayMode === "floating" ? "Dock" : "Float"}</span>
                </button>
                <button
                  type="button"
                  id="editor-fullscreen-btn"
                  onClick={() => onChangeDisplayMode(displayMode === "fullscreen" ? "inline" : "fullscreen")}
                  title={displayMode === "fullscreen" ? "Exit full screen" : "Expand editor to full screen"}
                  className={cn(
                    "inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer",
                    displayMode === "fullscreen"
                      ? "bg-sky-100 text-sky-800 border border-sky-200"
                      : "bg-sky-50/80 text-sky-700 hover:bg-sky-100 border border-sky-100"
                  )}
                >
                  {displayMode === "fullscreen" ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                  <span className="hidden xl:inline">{displayMode === "fullscreen" ? "Exit Full" : "Full Screen"}</span>
                </button>
              </div>
            )}
            <input
              ref={fileImportInputRef}
              type="file"
              accept=".md,.txt,.html,.htm"
              onChange={handleImportArticleFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileImportInputRef.current?.click()}
              title="Upload a full article (.md, .txt, .html) directly into the editor"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-stone-100 text-stone-700 hover:bg-stone-200 rounded-lg transition cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Import File</span>
            </button>
            <button
              type="button"
              onClick={handleSaveVersion}
              disabled={!onSaveVersion}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              Save version
            </button>
          </div>
        </div>

        {/* BlockNote editor */}
        <div ref={editorScrollRef} className="flex-1 overflow-y-auto p-4 bg-white w-full min-w-0">
          <div className="w-full max-w-4xl mx-auto">
            <BlockNoteView editor={editor} theme="light" />
          </div>
        </div>
      </main>

      {/* RIGHT PANEL (Overlay drawer on mobile/tablet when expanded, inline on desktop) */}
      <aside
        className={cn(
          "flex flex-col border-l border-indigo-100 bg-white/95 transition-all duration-200 shrink-0",
          rightExpanded
            ? "w-72 sm:w-64 max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-30 max-md:shadow-2xl"
            : "w-10 sm:w-11"
        )}
      >
        <div className={cn("p-2 flex items-center border-b border-indigo-50", rightExpanded ? "justify-between" : "justify-center")}>
          <button
            type="button"
            id="toggle-editor-right-sidebar"
            onClick={() => setRightExpanded((p) => !p)}
            title={rightExpanded ? "Collapse right sidebar" : "Expand right sidebar"}
            className="p-1.5 rounded-lg bg-indigo-50/70 text-indigo-600 hover:bg-indigo-100 transition-colors cursor-pointer"
          >
            {rightExpanded ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
          </button>
          {rightExpanded && (
            <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-400 px-1">
              Studio Tools
            </span>
          )}
        </div>

        {rightExpanded && (
          <>
            <div className="flex flex-wrap border-b border-neutral-100">
              {rightTabs.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setRightPanel(tab.id)}
                    className={cn(
                      "flex flex-col items-center py-2 px-1.5 text-[10px] font-medium transition-colors cursor-pointer",
                      rightPanel === tab.id
                        ? "text-indigo-600 border-b-2 border-indigo-600"
                        : "text-neutral-400 hover:text-neutral-700"
                    )}
                  >
                    <Icon className="w-3.5 h-3.5 mb-0.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="flex-1 overflow-y-auto p-3">
              {rightPanel === "ai" && (
                <div className="space-y-4">
                  <div>
                    <label className="block mb-2">
                      <span className="text-[10px] font-semibold text-neutral-500 uppercase">Quality & Cost Tier</span>
                      <select
                        value={aiQuality}
                        onChange={(e) => setAiQuality(e.target.value as "economy" | "balanced" | "quality")}
                        className="mt-1 w-full text-xs border border-neutral-200 rounded px-2 py-1.5 bg-white"
                      >
                        <option value="economy">Fast (Free / Low Cost)</option>
                        <option value="balanced">Standard (Balanced)</option>
                        <option value="quality">High Quality (Deep Synthesis)</option>
                      </select>
                    </label>
                    <p className="text-xs font-semibold text-neutral-800 flex items-center gap-1.5 mb-1">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                      Smart Block Rewrite
                    </p>
                    <p className="text-[11px] text-neutral-400 mb-2">
                      Select a block from the document and provide rewrite instructions.
                    </p>
                    <select
                      value={selectedBlockId}
                      onChange={(e) => setSelectedBlockId(e.target.value)}
                      className="w-full text-xs border border-neutral-200 rounded px-2 py-1.5 mb-2 bg-white"
                    >
                      <option value="">-- Choose block to rewrite --</option>
                      {editor.document.map((b) => {
                        const preview = extractBlockPreviewText(b as unknown as { type?: string; content?: unknown; props?: Record<string, unknown> }, 30);
                        return (
                          <option key={b.id} value={b.id}>
                            [{b.type}] {preview}
                          </option>
                        );
                      })}
                    </select>
                    <textarea
                      value={aiInstruction}
                      onChange={(e) => setAiInstruction(e.target.value)}
                      placeholder="e.g., Make more punchy, clarify value proposition..."
                      rows={2}
                      className="w-full text-xs border border-neutral-200 rounded px-2 py-1 outline-none focus:border-indigo-400 resize-none mb-2"
                    />
                    <button
                      type="button"
                      onClick={handleRewriteBlock}
                      disabled={aiLoading || !selectedBlockId || !aiInstruction.trim()}
                      className="w-full text-xs bg-indigo-600 text-white rounded-lg px-2 py-1.5 hover:bg-indigo-700 disabled:opacity-50 cursor-pointer font-medium"
                    >
                      {aiLoading ? "Rewriting Block..." : "Rewrite Block"}
                    </button>
                    {aiFeedback && (
                      <div
                        className={cn(
                          "mt-2 p-2 rounded-lg text-[11px] border",
                          aiFeedback.type === "success"
                            ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                            : "bg-rose-50 text-rose-700 border-rose-200"
                        )}
                      >
                        {aiFeedback.text}
                      </div>
                    )}
                    <ActionCostBadge telemetry={stepTelemetry.rewrite} label="Rewrite Model" />
                  </div>

                  <div className="border-t border-neutral-100 pt-3">
                    <p className="text-xs font-semibold text-neutral-800 mb-1">Generate Draft from Brief</p>
                    <p className="text-[11px] text-neutral-400 mb-2">
                      Load an approved Content Brief to generate all structured article blocks.
                    </p>
                    <input
                      type="text"
                      value={briefIdInput}
                      onChange={(e) => setBriefIdInput(e.target.value)}
                      placeholder="Brief UUID..."
                      className="w-full text-xs border border-neutral-200 rounded px-2 py-1 outline-none focus:border-indigo-400 mb-2"
                    />
                    <button
                      onClick={handleGenerateFromBrief}
                      disabled={aiLoading || !briefIdInput}
                      className="w-full text-xs bg-neutral-900 text-white rounded px-2 py-1.5 hover:bg-neutral-800 disabled:opacity-50 cursor-pointer font-medium"
                    >
                      {aiLoading ? "Generating..." : "Generate Full Draft"}
                    </button>
                  </div>
                </div>
              )}

              {rightPanel === "seo" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-neutral-800">SEO</p>
                    <button
                      onClick={handleRunSeoAudit}
                      disabled={auditLoading === "seo"}
                      className="text-[11px] px-2 py-1 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 rounded font-medium cursor-pointer"
                    >
                      {auditLoading === "seo" ? "Auditing..." : "Run SEO Audit"}
                    </button>
                  </div>

                  {seoAudit && (
                    <div className="p-2.5 rounded-lg bg-neutral-50 border border-neutral-200 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-neutral-700">SEO Score</span>
                        <span className={cn(
                          "text-xs font-bold px-1.5 py-0.5 rounded",
                          seoAudit.score >= 80 ? "bg-emerald-100 text-emerald-800" :
                          seoAudit.score >= 50 ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-800"
                        )}>
                          {seoAudit.score}/100
                        </span>
                      </div>
                      {seoAudit.issues?.length > 0 && (
                        <div className="text-[11px] text-amber-700 space-y-1 pt-1">
                          {seoAudit.issues.map((iss: any, i: number) => (
                            <div key={i} className="flex items-start gap-1">
                              <span>•</span>
                              <span>{iss.message}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {seoAudit.score < 100 && (
                        <button
                          onClick={handleAutoImproveSeo}
                          disabled={auditLoading === "seo-opt"}
                          className="mt-2 w-full text-xs bg-emerald-600 text-white rounded px-2.5 py-1.5 hover:bg-emerald-700 disabled:opacity-50 cursor-pointer font-semibold flex items-center justify-center gap-1.5"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>{auditLoading === "seo-opt" ? "Optimizing SEO..." : "Auto-Improve SEO Score"}</span>
                        </button>
                      )}
                    </div>
                  )}

                  {optimizeNote && rightPanel === "seo" && (
                    <div className="p-2 rounded bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800">
                      {optimizeNote}
                    </div>
                  )}
                  <ActionCostBadge telemetry={stepTelemetry.seo} label="SEO Step" />

                  <label className="block">
                    <span className="text-[10px] text-neutral-500">Meta title</span>
                    <input
                      type="text"
                      value={(seo as Record<string, string>).metaTitle ?? ""}
                      onChange={(e) => setSeo((p) => ({ ...p, metaTitle: e.target.value }))}
                      className="mt-0.5 w-full text-xs border border-neutral-200 rounded px-2 py-1 outline-none focus:border-indigo-400"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[10px] text-neutral-500">Meta description</span>
                    <textarea
                      value={(seo as Record<string, string>).metaDescription ?? ""}
                      onChange={(e) => setSeo((p) => ({ ...p, metaDescription: e.target.value }))}
                      rows={3}
                      className="mt-0.5 w-full text-xs border border-neutral-200 rounded px-2 py-1 outline-none focus:border-indigo-400 resize-none"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[10px] text-neutral-500">Canonical URL</span>
                    <input
                      type="text"
                      value={(seo as Record<string, string>).canonicalUrl ?? ""}
                      onChange={(e) => setSeo((p) => ({ ...p, canonicalUrl: e.target.value }))}
                      className="mt-0.5 w-full text-xs border border-neutral-200 rounded px-2 py-1 outline-none focus:border-indigo-400"
                    />
                  </label>
                </div>
              )}

              {rightPanel === "geo" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-neutral-800">GEO</p>
                    <button
                      onClick={handleRunGeoAudit}
                      disabled={auditLoading === "geo"}
                      className="text-[11px] px-2 py-1 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 rounded font-medium cursor-pointer"
                    >
                      {auditLoading === "geo" ? "Auditing..." : "Run GEO Audit"}
                    </button>
                  </div>

                  {geoAudit && (
                    <div className="p-2.5 rounded-lg bg-neutral-50 border border-neutral-200 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-neutral-700">GEO Score</span>
                        <span className={cn(
                          "text-xs font-bold px-1.5 py-0.5 rounded",
                          geoAudit.score >= 80 ? "bg-emerald-100 text-emerald-800" :
                          geoAudit.score >= 50 ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-800"
                        )}>
                          {geoAudit.score}/100
                        </span>
                      </div>
                      {geoAudit.recommendations?.length > 0 && (
                        <div className="text-[11px] text-indigo-700 space-y-1 pt-1">
                          {geoAudit.recommendations.map((rec: string, i: number) => (
                            <div key={i} className="flex items-start gap-1">
                              <span>•</span>
                              <span>{rec}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <label className="block">
                    <span className="text-[10px] text-neutral-500">Geographic / AI Search focus</span>
                    <input
                      type="text"
                      value={(geo as Record<string, string>).geoFocus ?? ""}
                      onChange={(e) => setGeo((p) => ({ ...p, geoFocus: e.target.value }))}
                      placeholder="e.g. Pakistan & Global SaaS Engineering Teams"
                      className="mt-0.5 w-full text-xs border border-neutral-200 rounded px-2 py-1 outline-none focus:border-indigo-400"
                    />
                  </label>

                  <button
                    onClick={handleBoostGeo}
                    disabled={auditLoading === "geo-opt"}
                    className="w-full text-xs bg-indigo-600 text-white rounded px-2.5 py-1.5 hover:bg-indigo-700 disabled:opacity-50 cursor-pointer font-semibold flex items-center justify-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{auditLoading === "geo-opt" ? "Boosting GEO..." : "Boost GEO Score (Auto-Apply)"}</span>
                  </button>

                  {optimizeNote && rightPanel === "geo" && (
                    <div className="p-2 rounded bg-indigo-50 border border-indigo-200 text-[11px] text-indigo-800">
                      {optimizeNote}
                    </div>
                  )}
                  <ActionCostBadge telemetry={stepTelemetry.geo} label="GEO Step" />
                </div>
              )}

              {rightPanel === "evidence" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-neutral-800">Evidence Verification</p>
                    <button
                      onClick={handleRunEvidenceAudit}
                      disabled={auditLoading === "evidence"}
                      className="text-[11px] px-2 py-1 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 rounded font-medium cursor-pointer"
                    >
                      {auditLoading === "evidence" ? "Checking..." : "Verify Claims"}
                    </button>
                  </div>

                  {evidenceAudit && (
                    <div className="p-2.5 rounded-lg bg-neutral-50 border border-neutral-200 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-neutral-700">Evidence Status</span>
                        {evidenceAudit.unsupportedClaims?.length > 0 ? (
                          <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-red-100 text-red-800">
                            Blocked ({evidenceAudit.unsupportedClaims.length} Unsupported)
                          </span>
                        ) : (evidenceAudit.verifiedClaimIds?.length ?? 0) > 0 ? (
                          <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                            Verified ({evidenceAudit.verifiedClaimIds.length} Claims)
                          </span>
                        ) : (
                          <span className="text-xs font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                            No Claims Yet (0 Verified)
                          </span>
                        )}
                      </div>
                      {evidenceAudit.unsupportedClaims?.length === 0 && (evidenceAudit.verifiedClaimIds?.length ?? 0) === 0 && (
                        <div className="text-[11px] text-amber-800 bg-amber-50/70 border border-amber-200 rounded p-2">
                          Nothing is blocked because this article has 0 statistic/citation blocks, and 0 verified claims are linked yet. Add verified claims in <b>Brand Brain → Knowledge Base → Evidence &amp; Claims</b> to cite real data.
                        </div>
                      )}
                      {evidenceAudit.unsupportedClaims?.length > 0 && (
                        <div className="text-[11px] text-red-600 space-y-1 pt-1">
                          {evidenceAudit.unsupportedClaims.map((uc: any, i: number) => (
                            <div key={i}>• [{uc.blockType}] {uc.reason}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <p className="text-[11px] text-neutral-400">
                    Statistic and citation blocks must reference verified same-brand evidence claims before version approval.
                  </p>
                  {evidenceAudit && (
                    <ActionCostBadge
                      telemetry={{
                        engine: "deterministic_engine",
                        model: "OmniRank Evidence Verifier (Local — No AI Call)",
                        costUsd: 0,
                      }}
                      label="Evidence Check"
                    />
                  )}
                </div>
              )}

              {rightPanel === "brand" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-neutral-800">Brand Compliance</p>
                    <button
                      onClick={handleRunBrandAudit}
                      disabled={auditLoading === "brand"}
                      className="text-[11px] px-2 py-1 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 rounded font-medium cursor-pointer"
                    >
                      {auditLoading === "brand" ? "Auditing..." : "Run Brand Audit"}
                    </button>
                  </div>
                  <ActionCostBadge telemetry={stepTelemetry.brand} label="Brand Step" />

                  {brandAudit && (
                    <div className="space-y-2">
                      <div className="p-2.5 rounded-lg bg-neutral-50 border border-neutral-200 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-neutral-700">Brand Score</span>
                          <span className={cn(
                            "text-xs font-bold px-1.5 py-0.5 rounded",
                            brandAudit.score >= 80 ? "bg-emerald-100 text-emerald-800" :
                            brandAudit.score >= 50 ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-800"
                          )}>
                            {brandAudit.score}/100
                          </span>
                        </div>
                      </div>

                      {brandAudit.blockingPolicyViolations?.length > 0 && (
                        <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 space-y-1">
                          <p className="text-[11px] font-bold text-red-700 uppercase tracking-wide">
                            Approval Blocked: Policy Violations
                          </p>
                          {brandAudit.blockingPolicyViolations.map((v: any, i: number) => (
                            <p key={i} className="text-[11px] text-red-600">
                              • {v.policy}: {v.description}
                            </p>
                          ))}
                        </div>
                      )}

                      {brandAudit.issues?.length > 0 && (
                        <div className="text-[11px] text-amber-700 space-y-1">
                          {brandAudit.issues.map((iss: any, i: number) => (
                            <div key={i} className="flex items-start gap-1">
                              <span>•</span>
                              <span>{iss.message}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {brandAudit.score < 100 && (
                        <button
                          onClick={handleAutoFixBrand}
                          disabled={auditLoading === "brand-opt"}
                          className="w-full text-xs bg-emerald-600 text-white rounded px-2.5 py-1.5 hover:bg-emerald-700 disabled:opacity-50 cursor-pointer font-semibold flex items-center justify-center gap-1.5"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>{auditLoading === "brand-opt" ? "Fixing Violations..." : "Auto-Fix Brand Violations"}</span>
                        </button>
                      )}

                      {brandAudit.score === 100 && (!brandAudit.issues || brandAudit.issues.length === 0) && (
                        <div className="p-2 rounded bg-amber-50/70 border border-amber-200 text-[11px] text-amber-800">
                          No policy violations found. Note: if you haven&apos;t added custom Brand Policies or Prohibited Terms in <b>Brand Brain → Guidelines</b> yet, compliance defaults to 100/100.
                        </div>
                      )}
                    </div>
                  )}

                  <p className="text-[11px] text-neutral-400">
                    Active brand policies and terminology are checked. Blocking policy violations prevent version approval.
                  </p>
                </div>
              )}

              {rightPanel === "links" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-neutral-800">Internal Links</p>
                    <button
                      onClick={handleGenerateLinks}
                      disabled={auditLoading === "links"}
                      className="text-[11px] px-2 py-1 bg-indigo-50 text-indigo-600 hover:bg-indigo-100 rounded font-medium cursor-pointer"
                    >
                      {auditLoading === "links" ? "Scanning..." : "Suggest Links"}
                    </button>
                  </div>
                  {linkSuggestions.length > 0 ? (
                    <div className="space-y-2">
                      <button
                        onClick={handleInsertAllLinks}
                        className="w-full text-xs bg-emerald-600 text-white rounded px-2.5 py-1.5 hover:bg-emerald-700 cursor-pointer font-semibold flex items-center justify-center gap-1"
                      >
                        <span>+ Insert All Suggested Links into Article</span>
                      </button>
                      {linkSuggestions.map((s, idx) => {
                        const isAdded = insertedLinkUrls.includes(s.destinationUrl);
                        return (
                          <div key={idx} className="p-2 rounded bg-neutral-50 border border-neutral-200 text-[11px] space-y-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-indigo-700 truncate">{s.anchorText}</div>
                                <div className="text-neutral-500 truncate">{s.destinationUrl}</div>
                              </div>
                              <button
                                onClick={() => handleInsertInternalLink(s)}
                                disabled={isAdded}
                                className={cn(
                                  "shrink-0 px-2 py-1 rounded text-[11px] font-bold cursor-pointer",
                                  isAdded
                                    ? "bg-emerald-100 text-emerald-700"
                                    : "bg-indigo-600 text-white hover:bg-indigo-700"
                                )}
                                title="Insert this link into the article"
                              >
                                {isAdded ? "Added ✓" : "+ Add"}
                              </button>
                            </div>
                            <div className="text-neutral-400">{s.reason}</div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-[11px] text-neutral-400">
                      Generate internal link suggestions from real brand articles and destination URLs.
                    </p>
                  )}
                </div>
              )}

              {rightPanel === "publish" && (
                <div className="space-y-3">
                  <p className="text-xs font-semibold text-neutral-800">WordPress Publishing</p>

                  {wpTestMessage && (
                    <div
                      role="status"
                      className={cn(
                        "p-2.5 rounded-lg border text-[11px] leading-snug font-medium",
                        wpTestMessage.startsWith("Error:")
                          ? "bg-rose-50 border-rose-200 text-rose-800"
                          : wpTestMessage.startsWith("Success:") || wpTestMessage.startsWith("Verified:") || wpTestMessage.startsWith("Connected")
                            ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                            : "bg-indigo-50 border-indigo-200 text-indigo-800"
                      )}
                    >
                      {wpTestMessage}
                    </div>
                  )}

                  {wpIntegrations.length > 0 && (
                    <div className="space-y-2 border-b border-neutral-100 pb-3">
                      <label className="block">
                        <span className="text-[10px] text-neutral-500">Connected Site</span>
                        <select
                          value={selectedIntegrationId}
                          onChange={(e) => setSelectedIntegrationId(e.target.value)}
                          className="mt-0.5 w-full text-xs border border-neutral-200 rounded px-2 py-1 bg-white"
                        >
                          {wpIntegrations.map((integ: any) => (
                            <option key={integ.id} value={integ.id}>
                              {integ.name} ({integ.config?.site_url || "WordPress"})
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        onClick={handleTestWordPress}
                        disabled={wpLoading || !selectedIntegrationId}
                        className="w-full text-[11px] border border-neutral-200 hover:bg-neutral-50 rounded px-2 py-1 font-medium cursor-pointer"
                      >
                        Test Connection
                      </button>

                      <label className="block">
                        <span className="text-[10px] text-neutral-500">Publish Action</span>
                        <select
                          value={wpPublishStatus}
                          onChange={(e) => setWpPublishStatus(e.target.value as "draft" | "publish" | "future")}
                          className="mt-0.5 w-full text-xs border border-neutral-200 rounded px-2 py-1 bg-white"
                        >
                          <option value="draft">Send as Draft</option>
                          <option value="publish">Publish Live (Requires Approved Version)</option>
                          <option value="future">Schedule Future Post</option>
                        </select>
                      </label>

                      {wpPublishStatus === "future" && (
                        <input
                          type="datetime-local"
                          value={wpScheduledFor}
                          onChange={(e) => setWpScheduledFor(e.target.value)}
                          className="w-full text-xs border border-neutral-200 rounded px-2 py-1"
                        />
                      )}

                      <button
                        onClick={handlePublishToWordPress}
                        disabled={wpLoading || !selectedIntegrationId}
                        className="w-full text-xs bg-indigo-600 text-white rounded px-2 py-1.5 hover:bg-indigo-700 disabled:opacity-50 font-medium cursor-pointer"
                      >
                        {wpLoading ? "Syncing to WordPress..." : "Sync to WordPress"}
                      </button>
                    </div>
                  )}

                  {wpMappings.length > 0 && (
                    <div className="space-y-1 border-b border-neutral-100 pb-2">
                      <span className="text-[10px] font-semibold text-neutral-500 uppercase">Remote Mapping</span>
                      {wpMappings.map((m: any) => (
                        <div key={m.id || m.remotePostId} className="text-[11px] text-neutral-600">
                          Post #{m.remote_post_id || m.remotePostId} ({m.remote_status || m.remoteStatus})
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <span className="text-[10px] font-semibold text-neutral-500 uppercase">
                      Connect WordPress Site
                    </span>
                    <input
                      type="text"
                      value={wpSiteName}
                      onChange={(e) => setWpSiteName(e.target.value)}
                      placeholder="Site label (e.g. Local WP Playground)"
                      className="w-full text-xs border border-neutral-200 rounded px-2 py-1"
                    />
                    <input
                      type="text"
                      value={wpEndpointUrl}
                      onChange={(e) => setWpEndpointUrl(e.target.value)}
                      placeholder="https://site.local or http://127.0.0.1:9400"
                      className="w-full text-xs border border-neutral-200 rounded px-2 py-1"
                    />
                    <input
                      type="text"
                      value={wpUsername}
                      onChange={(e) => setWpUsername(e.target.value)}
                      placeholder="WP Username"
                      className="w-full text-xs border border-neutral-200 rounded px-2 py-1"
                    />
                    <input
                      type="password"
                      value={wpAppPassword}
                      onChange={(e) => setWpAppPassword(e.target.value)}
                      placeholder="Application Password (encrypted at rest)"
                      className="w-full text-xs border border-neutral-200 rounded px-2 py-1"
                    />
                    <button
                      type="button"
                      onClick={handleConnectWordPress}
                      disabled={wpLoading}
                      className="w-full text-xs bg-neutral-900 text-white rounded-lg px-2 py-1.5 hover:bg-neutral-800 disabled:opacity-50 font-medium cursor-pointer"
                    >
                      {wpLoading ? "Saving Encrypted Connection..." : "Save Encrypted Connection"}
                    </button>
                    {wpTestMessage && (
                      <div
                        className={cn(
                          "p-2 rounded-lg border text-[11px] leading-snug",
                          wpTestMessage.startsWith("Error:")
                            ? "bg-rose-50 border-rose-200 text-rose-700"
                            : wpTestMessage.startsWith("Success:") || wpTestMessage.startsWith("Verified:") || wpTestMessage.startsWith("Connected")
                              ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                              : "bg-indigo-50 border-indigo-200 text-indigo-700"
                        )}
                      >
                        {wpTestMessage}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
