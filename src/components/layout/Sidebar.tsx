import {
  FileText,
  Compass,
  Brain,
  TrendingUp,
  Plug,
  Settings,
  Users,
  CreditCard,
  Layers,
} from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { CanonicalAppView } from "../../lib/navigation/router.ts";
import { cn } from "../../lib/utils.ts";

interface NavItem {
  id: CanonicalAppView;
  label: string;
  question: string;
  icon: typeof FileText;
}

const primaryNavItems: NavItem[] = [
  {
    id: "content",
    label: "Content",
    question: "Ideas, creation & publishing",
    icon: FileText,
  },
  {
    id: "overview",
    label: "Overview",
    question: "What should I do today?",
    icon: Compass,
  },
  {
    id: "brand-brain",
    label: "Brand Brain",
    question: "What does OmniRank know about us?",
    icon: Brain,
  },
  {
    id: "growth",
    label: "Growth",
    question: "What is working?",
    icon: TrendingUp,
  },
];

const adminNavItems: NavItem[] = [
  {
    id: "integrations",
    label: "Integrations",
    question: "CMS & analytics connections",
    icon: Plug,
  },
  {
    id: "settings",
    label: "Settings",
    question: "Workspace, AI & automation",
    icon: Settings,
  },
  {
    id: "team",
    label: "Team",
    question: "Members & roles",
    icon: Users,
  },
  {
    id: "billing",
    label: "Billing & Usage",
    question: "Plans, runs & AI budget",
    icon: CreditCard,
  },
];

export function Sidebar() {
  const { currentView, navigate, currentBrand } = useApp();

  return (
    <aside
      id="omnirank-sidebar"
      className="w-64 bg-neutral-900 text-neutral-100 flex flex-col justify-between border-r border-neutral-800 shrink-0 select-none"
    >
      <div className="p-4 space-y-6">
        {/* Brand/App Brand Header */}
        <div className="flex items-center gap-3 px-2 py-1">
          <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center font-bold text-white shadow-sm">
            <Layers className="w-4 h-4" />
          </div>
          <div>
            <h1 className="font-semibold text-sm tracking-tight text-white leading-tight">OmniRank</h1>
            <p className="text-[11px] text-neutral-400 truncate max-w-[140px]">
              {currentBrand?.name || "OmniRank Workspace"}
            </p>
          </div>
        </div>

        {/* Primary Navigation Items (Exact V3.0 Order: Content, Overview, Brand Brain, Growth) */}
        <nav className="space-y-1" aria-label="Main Navigation">
          {primaryNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = currentView === item.id;
            return (
              <button
                key={item.id}
                id={`nav-${item.id}`}
                onClick={() => navigate({ view: item.id })}
                className={cn(
                  "w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-left group cursor-pointer",
                  isActive
                    ? "bg-neutral-800 text-white shadow-xs"
                    : "text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800/60"
                )}
              >
                <Icon
                  className={cn(
                    "w-4 h-4 shrink-0 transition-colors",
                    isActive ? "text-indigo-400" : "text-neutral-400 group-hover:text-neutral-200"
                  )}
                />
                <div className="flex-1 truncate">
                  <div className="leading-none">{item.label}</div>
                  <div className="text-[10px] text-neutral-500 font-normal truncate mt-0.5 group-hover:text-neutral-400">
                    {item.question}
                  </div>
                </div>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Administrative Navigation */}
      <div className="p-4 border-t border-neutral-800 space-y-1" aria-label="Administrative Navigation">
        <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
          Workspace Admin
        </div>
        {adminNavItems.map((item) => {
          const Icon = item.icon;
          const isActive = currentView === item.id;
          return (
            <button
              key={item.id}
              id={`nav-${item.id}`}
              onClick={() => navigate({ view: item.id })}
              className={cn(
                "w-full flex items-center gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-colors text-left cursor-pointer",
                isActive
                  ? "bg-neutral-800 text-white"
                  : "text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800/60"
              )}
            >
              <Icon
                className={cn(
                  "w-3.5 h-3.5 shrink-0",
                  isActive ? "text-indigo-400" : "text-neutral-400"
                )}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
