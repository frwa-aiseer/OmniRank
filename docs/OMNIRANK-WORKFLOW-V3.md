# OmniRank V3.0 — Unified Content Growth OS Workflow

## Core Design Principle
**Simple frontend. Intelligent backend. Human-controlled automation.**

## Simplified Navigation Architecture
Primary Sidebar (exact order):
1. **Content** (Default landing workspace for new sessions)
   - **A. Ideas & Pipeline** — 4-column Kanban (`Ideation`, `In Progress`, `Scheduled`, `Published`) + Idea Discovery Agent
   - **B. Create** — AI-First Content Creation Wizard (Content Type, Source-Backed Keywords & Competitor Gap Analysis, Editable SEO/GEO Outline, Dynamic OpenRouter Model Catalog & Orchestration Mode) + Manual Writing
   - **C. Optimize** — Trusted Server-Side SEO, GEO, Brand Policy, and Evidence Audits + Website Knowledge Internal Link Planner + BlockNote Editor
   - **D. Publish** — WordPress Publishing & Article-Level Scheduling + Platform-Specific Social Content Outputs (`LinkedIn`, `X`, `Facebook`, `Instagram` with explicit manual publish tracking)
2. **Overview** — Authoritative PostgreSQL-backed operational pipeline counts ("What should I do today?")
3. **Brand Brain** — 4 consolidated sections:
   - **A. Brand Profile**
   - **B. Knowledge Base** (Website Knowledge URL/Sitemap Sync, Documents & Uploads, Contextual Evidence Verification)
   - **C. Audience & Offerings** (Products/Services, Audience Personas, Competitors)
   - **D. Guidelines** (Brand Voice, Editorial Policies, Advanced Terminology)
4. **Growth** — Google Search Console & GA4 Analytics + Data-Backed Recommendations feeding back into Content → Ideas & Pipeline

Administrative Navigation:
- **Integrations**, **Settings** (including Automations & Real PostgreSQL RLS Diagnostics), **Team**, **Billing & Usage**.

## Navigation Continuity & Legacy Redirects
- Switching browser tabs or refreshing Supabase tokens (`TOKEN_REFRESHED` / focus `SIGNED_IN`) never resets the active workspace, brand, subsection, or open BlockNote editor.
- URL-based routing (`src/lib/navigation/router.ts`) syncs view, subsection, `articleId`, and `brandId` with browser history (`pushState`/`popstate`) and user-scoped persistence.
- Legacy paths redirect transparently: `/home` → `/overview`, `/opportunities` → `/content?section=pipeline`, `/research` → `/content?section=create`, `/calendar` → `/content?section=publish`, `/evidence` → `/brand-brain?section=knowledge`, `/competitors` → `/brand-brain?section=audience`, `/automations` → `/settings?section=automations`.
