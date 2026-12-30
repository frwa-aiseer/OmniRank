import { useState } from "react";
import {
  Brain,
  Lightbulb,
  Sparkles,
  ShieldCheck,
  Send,
  TrendingUp,
  ArrowRight,
  RefreshCw,
  Database,
  Cpu,
  ChevronDown,
  ChevronUp,
} from "lucide-react";

interface EngineNode {
  id: string;
  title: string;
  shortRole: string;
  icon: typeof Brain;
  colorClasses: string;
  activeBorder: string;
  costProfile: string;
  inputs: string[];
  logic: string[];
  outputs: string[];
  tables: string[];
}

const ARCHITECTURE_ENGINES: EngineNode[] = [
  {
    id: "brand-brain",
    title: "1. Brand Brain",
    shortRole: "Single source of truth for identity, voice, products & verified claims",
    icon: Brain,
    colorClasses: "bg-purple-50 text-purple-800 border-purple-200",
    activeBorder: "ring-2 ring-purple-500 border-purple-400",
    costProfile: "Auto-Fill: OpenRouter AI (~$0.0006) · Lookups: $0.0000 (Local DB)",
    inputs: [
      "Brand Website URL + Sitemap crawl",
      "Social Media profiles (LinkedIn, X, IG, FB)",
      "Uploaded Decks / Specs (.pptx, .pdf, .docx)",
      "Editorial policies, tone & verified evidence claims",
    ],
    logic: [
      "Extracts brand positioning, mission, audiences, offerings & competitor domains.",
      "Indexes approved website pages for contextual internal backlink placement.",
      "Feeds brand context + compliance rules into Ideation, Content Mini-Agents & Growth.",
    ],
    outputs: [
      "Brand Profile, Products & Audience Persona Context",
      "Approved Internal Link Graph (website_pages)",
      "Brand Policy Guardrails & Evidence Claims",
    ],
    tables: ["brand_profiles", "brand_products", "brand_audiences", "brand_policies", "website_pages", "evidence_claims"],
  },
  {
    id: "ideation",
    title: "2. Ideation & Signals",
    shortRole: "Discovers high-opportunity topics from Brand Brain, web & Growth feedback",
    icon: Lightbulb,
    colorClasses: "bg-emerald-50 text-emerald-800 border-emerald-200",
    activeBorder: "ring-2 ring-emerald-500 border-emerald-400",
    costProfile: "Signal Scan & URL Fetch: $0.0000 (Local Engine)",
    inputs: [
      "Brand Brain positioning + existing published/in-progress articles",
      "Growth Brain recommendations (declining/high-opportunity queries)",
      "Manual URLs, RSS feeds & original user ideas",
    ],
    logic: [
      "Detects fresh topic gaps not already covered in your Pipeline or Published library.",
      "Scores each opportunity (0–100) by relevance, urgency, and keyword intent.",
      "Promotes selected signals straight into the 4-column Pipeline Kanban.",
    ],
    outputs: [
      "Prioritized Content Opportunities & Ideation Cards",
      "Source URLs & Seed Keywords passed to Content Studio",
    ],
    tables: ["content_opportunities", "discovery_sources", "keyword_sets"],
  },
  {
    id: "content-agents",
    title: "3. Content Mini-Agents",
    shortRole: "SERP · SEO · GEO · AI · Brand · Technical agents build & verify every post",
    icon: Sparkles,
    colorClasses: "bg-indigo-50 text-indigo-800 border-indigo-200",
    activeBorder: "ring-2 ring-indigo-500 border-indigo-400",
    costProfile: "Draft/Rewrite: OpenRouter AI (live $ shown) · Audits/Guidelines: $0.0000",
    inputs: [
      "Approved topic/keywords + Brand Brain voice & internal links",
      "Live Google Search Central Blog ranking updates (auto-fetched)",
      "Growth Brain renewal checklist (for old article upgrades)",
    ],
    logic: [
      "Guidelines Agent: pulls live developers.google.com/search/blog updates & sets targets.",
      "AI Writer Agent (OpenRouter): writes blog starting with 'Direct Answer', tables, 3–4 SVG visuals/graphs & inline clickable backlinks.",
      "SEO / GEO / SERP / Brand / Evidence Mini-Agents: audit scores (0–100), auto-apply fixes, highlight exact changed blocks in BlockNote.",
    ],
    outputs: [
      "Canonical Article JSON + Immutable Approved Versions",
      "Audited SEO/GEO/Brand/Evidence scores & Social Adaptations",
    ],
    tables: ["articles", "article_working_documents", "article_versions", "content_outlines", "seo_audits", "geo_audits", "brand_audits"],
  },
  {
    id: "publishing",
    title: "4. Publishing Engine",
    shortRole: "Publishes new posts & remotely updates renewed posts on WordPress/Social",
    icon: Send,
    colorClasses: "bg-sky-50 text-sky-800 border-sky-200",
    activeBorder: "ring-2 ring-sky-500 border-sky-400",
    costProfile: "WordPress & Social Dispatch: $0.0000 (Direct REST API)",
    inputs: [
      "Approved Article Version (or Renewed HTML from Growth Bot)",
      "Encrypted WordPress Application Password from Integrations",
      "Visual Calendar Date + Global Timezone (or Growth-Learning recommended slot)",
    ],
    logic: [
      "Verifies SSRF-safe endpoint & AES-256-GCM encrypted credentials on server.",
      "Publishes immediately or reserves a durable scheduled publishing_job.",
      "Updates existing WordPress posts in-place by Post ID (preserving live URLs & SEO equity).",
    ],
    outputs: [
      "Live WordPress URL & Remote Post Mapping",
      "Scheduled Job Confirmation & Social Posts",
    ],
    tables: ["integrations", "protected_credentials", "publishing_jobs", "cms_post_mappings"],
  },
  {
    id: "growth-loop",
    title: "5. Growth Brain & Site Renewal Loop",
    shortRole: "Monitors all published posts via GSC/GA4, detects decay & feeds back into Content & Ideation",
    icon: TrendingUp,
    colorClasses: "bg-amber-50 text-amber-900 border-amber-200",
    activeBorder: "ring-2 ring-amber-500 border-amber-400",
    costProfile: "GSC/GA4 Sync & Site Decay Scan: $0.0000 · AI Post Renewal: ~$0.0045/post",
    inputs: [
      "Real Google Search Console (clicks, impressions, CTR, avg position) & GA4",
      "All existing articles fetched live from integrated WordPress websites",
      "Latest Google Search Central Blog algorithm & AI Search updates",
    ],
    logic: [
      "Scans existing published posts (1-by-1 & overall site summary) across 5 pillars: SEO, GEO, SERP, AI Overview Readiness, Technical.",
      "Flags aging (>90d/>180d), low-CTR, off-Page-1, or Direct-Answer-missing posts.",
      "Closes the loop: (A) feeds winning topics back into Ideation, (B) sends checklists to Content Mini-Agents, or (C) auto-renews live posts directly on WordPress.",
    ],
    outputs: [
      "Overall Site Health + Per-Article Decay Scores & Action Checklists",
      "New Ideation Opportunities + Optimal Publish Time/Timezone Recommendations",
    ],
    tables: ["google_oauth_connections", "gsc_daily_metrics", "ga4_daily_metrics", "growth_recommendations"],
  },
];

export function SystemArchitectureDiagram() {
  const [selectedId, setSelectedId] = useState<string>("growth-loop");
  const [expanded, setExpanded] = useState<boolean>(true);

  const selected = ARCHITECTURE_ENGINES.find((e) => e.id === selectedId) || ARCHITECTURE_ENGINES[0];

  return (
    <div
      data-tour="overview-architecture-diagram"
      className="p-5 rounded-2xl bg-white border border-indigo-200/80 shadow-xs space-y-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-bold">
              <RefreshCw className="w-3 h-3" />
              Closed-Loop System Architecture
            </span>
            <h2 className="text-sm font-bold text-stone-900">
              How OmniRank&apos;s Engines &amp; Mini-Agents Work Together
            </h2>
          </div>
          <p className="text-[11px] text-stone-500">
            Interactive logic &amp; schema map for your product &amp; QA team. Click any engine below to inspect its exact inputs, decision logic, DB tables, and cost profile.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-stone-200 bg-stone-50 text-stone-700 font-semibold hover:bg-stone-100 cursor-pointer"
        >
          <span>{expanded ? "Hide Logic Map" : "Show Logic Map"}</span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {expanded && (
        <>
          {/* Visual Connected Loop Nodes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-stretch">
            {ARCHITECTURE_ENGINES.map((eng, idx) => {
              const Icon = eng.icon;
              const isSelected = eng.id === selectedId;
              return (
                <div key={eng.id} className="relative flex items-stretch">
                  <button
                    type="button"
                    onClick={() => setSelectedId(eng.id)}
                    className={`w-full text-left p-3 rounded-xl border transition cursor-pointer flex flex-col justify-between gap-2 ${
                      eng.colorClasses
                    } ${isSelected ? `${eng.activeBorder} shadow-sm` : "hover:opacity-90"}`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="text-[9px] font-bold uppercase tracking-wider opacity-75">
                        {isSelected ? "Inspecting" : "Click"}
                      </span>
                    </div>
                    <div>
                      <div className="font-bold text-xs leading-tight">{eng.title}</div>
                      <p className="text-[10px] opacity-85 mt-1 leading-snug">{eng.shortRole}</p>
                    </div>
                  </button>
                  {idx < ARCHITECTURE_ENGINES.length - 1 && (
                    <ArrowRight className="hidden lg:block w-3.5 h-3.5 text-stone-400 absolute -right-2.5 top-1/2 -translate-y-1/2 z-10 pointer-events-none" />
                  )}
                </div>
              );
            })}
          </div>

          {/* Feedback Loop Ribbon */}
          <div className="px-3 py-2 rounded-xl bg-gradient-to-r from-amber-50 via-indigo-50/70 to-emerald-50 border border-indigo-100 text-[11px] text-stone-700 flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span>
                Continuous Feedback Loop: <b>Growth Brain</b> monitors live Google impressions/CTR + latest Google Search Blog updates → feeds winning topics into <b>Ideation</b> &amp; sends decay checklists back to <b>Content Mini-Agents</b> (or auto-renews live posts).
              </span>
            </span>
          </div>

          {/* Selected Engine Deep-Dive Specification Panel */}
          <div className="p-4 rounded-xl bg-stone-50/90 border border-stone-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-stone-200">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-indigo-600" />
                <span className="font-bold text-sm text-stone-900">{selected.title} — Logic &amp; Schema Spec</span>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white border border-stone-200 text-[10px] font-semibold text-stone-700">
                <Cpu className="w-3 h-3 text-indigo-500" />
                <span>{selected.costProfile}</span>
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg bg-white border border-stone-200 space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-600">Inputs Received</div>
                <ul className="space-y-1 text-[11px] text-stone-700">
                  {selected.inputs.map((item, i) => (
                    <li key={i}>• {item}</li>
                  ))}
                </ul>
              </div>
              <div className="p-3 rounded-lg bg-white border border-stone-200 space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Execution Logic</div>
                <ul className="space-y-1 text-[11px] text-stone-700">
                  {selected.logic.map((item, i) => (
                    <li key={i}>• {item}</li>
                  ))}
                </ul>
              </div>
              <div className="p-3 rounded-lg bg-white border border-stone-200 space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-700">Outputs &amp; DB Schema</div>
                <ul className="space-y-1 text-[11px] text-stone-700">
                  {selected.outputs.map((item, i) => (
                    <li key={i}>• {item}</li>
                  ))}
                </ul>
                <div className="pt-1.5 border-t border-stone-100 flex flex-wrap gap-1 items-center">
                  <Database className="w-3 h-3 text-stone-400 mr-0.5" />
                  {selected.tables.map((t) => (
                    <span
                      key={t}
                      className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 font-mono text-[10px]"
                    >
                      {t}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
