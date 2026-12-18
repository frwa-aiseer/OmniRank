import { useState } from "react";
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
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { CanonicalAppView } from "../../lib/navigation/router.ts";
import { cn } from "../../lib/utils.ts";

interface NavItem {
  id: CanonicalAppView;
  label: string;
  question: string;
  icon: typeof FileText;
  pastelActive: string;
  iconTone: string;
}

const primaryNavItems: NavItem[] = [
  {
    id: "content",
    label: "Content",
    question: "Ideas, creation & publishing",
    icon: FileText,
    pastelActive: "bg-indigo-100/90 text-indigo-950 border border-indigo-200 shadow-[0_2px_0_0_#c7d2fe]",
    iconTone: "text-indigo-600",
  },
  {
    id: "overview",
    label: "Overview",
    question: "What should I do today?",
    icon: Compass,
    pastelActive: "bg-sky-100/90 text-sky-950 border border-sky-200 shadow-[0_2px_0_0_#bae6fd]",
    iconTone: "text-sky-600",
  },
  {
    id: "brand-brain",
    label: "Brand Brain",
    question: "What does OmniRank know?",
    icon: Brain,
    pastelActive: "bg-violet-100/90 text-violet-950 border border-violet-200 shadow-[0_2px_0_0_#ddd6fe]",
    iconTone: "text-violet-600",
  },
  {
    id: "growth",
    label: "Growth",
    question: "What is working?",
    icon: TrendingUp,
    pastelActive: "bg-emerald-100/90 text-emerald-950 border border-emerald-200 shadow-[0_2px_0_0_#a7f3d0]",
    iconTone: "text-emerald-600",
  },
];

const adminNavItems: NavItem[] = [
  {
    id: "integrations",
    label: "Integrations",
    question: "CMS & analytics connections",
    icon: Plug,
    pastelActive: "bg-rose-100/90 text-rose-950 border border-rose-200 shadow-[0_2px_0_0_#fecdd3]",
    iconTone: "text-rose-600",
  },
  {
    id: "settings",
    label: "Settings",
    question: "Workspace & automations",
    icon: Settings,
    pastelActive: "bg-amber-100/90 text-amber-950 border border-amber-200 shadow-[0_2px_0_0_#fde68a]",
    iconTone: "text-amber-600",
  },
  {
    id: "team",
    label: "Team",
    question: "Members & roles",
    icon: Users,
    pastelActive: "bg-teal-100/90 text-teal-950 border border-teal-200 shadow-[0_2px_0_0_#99f6e4]",
    iconTone: "text-teal-600",
  },
  {
    id: "billing",
    label: "Billing & Usage",
    question: "Plans, runs & AI budget",
    icon: CreditCard,
    pastelActive: "bg-fuchsia-100/90 text-fuchsia-950 border border-fuchsia-200 shadow-[0_2px_0_0_#f5d0fe]",
    iconTone: "text-fuchsia-600",
  },
];

export function Sidebar() {
  const { currentView, navigate, currentBrand } = useApp();
  const [collapsed, setCollapsed] = useState(false);

  return (
    <aside
      id="omnirank-sidebar"
      className={cn(
        "bg-gradient-to-b from-[#f5f3ff] via-[#faf8ff] to-[#f0f9ff] text-slate-800 flex flex-col border-r border-indigo-100 shrink-0 select-none transition-all duration-200 overflow-y-auto",
        collapsed ? "w-[68px]" : "w-64"
      )}
    >
      {/* Brand Header + Toggle Button */}
      <div className="p-3.5 flex items-center justify-between gap-2 border-b border-indigo-100/80">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-400 to-violet-500 flex items-center justify-center font-bold text-white shadow-[0_2px_0_0_#4f46e5] shrink-0">
            <Layers className="w-4 h-4" />
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <h1 className="font-bold text-sm tracking-tight text-indigo-950 leading-tight">OmniRank</h1>
              <p className="text-[11px] text-slate-500 truncate max-w-[125px]">
                {currentBrand?.name || "OmniRank Workspace"}
              </p>
            </div>
          )}
        </div>
        <button
          type="button"
          id="toggle-main-sidebar"
          onClick={() => setCollapsed((c) => !c)}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className="p-1.5 rounded-lg bg-white/80 hover:bg-indigo-50 text-slate-500 hover:text-indigo-700 border border-indigo-100 cursor-pointer shrink-0"
        >
          {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
        </button>
      </div>

      {/* Primary Navigation (Compact — no empty gap before Workspace Admin!) */}
      <div className="p-3 space-y-1.5">
        {!collapsed && (
          <div className="px-2.5 pb-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-400">
            Workspace
          </div>
        )}
        <nav className="space-y-1.5" aria-label="Main Navigation">
          {primaryNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = currentView === item.id;
            return (
              <button
                key={item.id}
                id={`nav-${item.id}`}
                title={collapsed ? item.label : undefined}
                onClick={() => navigate({ view: item.id })}
                className={cn(
                  "w-full flex items-center gap-3 px-2.5 py-2.5 rounded-xl text-sm font-semibold transition-all text-left group cursor-pointer",
                  collapsed && "justify-center px-2",
                  isActive
                    ? item.pastelActive
                    : "text-slate-600 hover:text-indigo-950 hover:bg-white/80 border border-transparent"
                )}
              >
                <Icon
                  className={cn(
                    "w-4 h-4 shrink-0 transition-colors",
                    isActive ? item.iconTone : "text-slate-400 group-hover:text-indigo-500"
                  )}
                />
                {!collapsed && (
                  <div className="flex-1 truncate">
                    <div className="leading-none">{item.label}</div>
                    <div className="text-[10px] text-slate-400 font-normal truncate mt-0.5">
                      {item.question}
                    </div>
                  </div>
                )}
              </button>
            );
          })}
        </nav>

        {/* Administrative Navigation — sits cleanly right below Growth with compact spacing */}
        <div className="mt-4 pt-4 border-t border-indigo-100 space-y-1.5" aria-label="Administrative Navigation">
          {!collapsed && (
            <div className="px-2.5 pb-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-400">
              Workspace Admin
            </div>
          )}
          {adminNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = currentView === item.id;
            return (
              <button
                key={item.id}
                id={`nav-${item.id}`}
                title={collapsed ? item.label : undefined}
                onClick={() => navigate({ view: item.id })}
                className={cn(
                  "w-full flex items-center gap-3 px-2.5 py-2 rounded-xl text-xs font-semibold transition-all text-left group cursor-pointer",
                  collapsed && "justify-center px-2",
                  isActive
                    ? item.pastelActive
                    : "text-slate-600 hover:text-indigo-950 hover:bg-white/80 border border-transparent"
                )}
              >
                <Icon
                  className={cn(
                    "w-4 h-4 shrink-0 transition-colors",
                    isActive ? item.iconTone : "text-slate-400 group-hover:text-indigo-500"
                  )}
                />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
