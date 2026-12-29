import { useState } from "react";
import {
  LayoutDashboard,
  Brain,
  FileText,
  TrendingUp,
  RefreshCw,
  Settings,
  Plug,
  Users,
  CreditCard,
  PanelLeftClose,
  PanelLeftOpen,
  X,
} from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { CanonicalAppView } from "../../lib/navigation/router.ts";

interface NavItem {
  id: CanonicalAppView;
  label: string;
  icon: typeof FileText;
  activeBg: string;
  activeText: string;
  activeBorder: string;
}

const PRIMARY_NAV_ITEMS: NavItem[] = [
  {
    id: "content",
    label: "Content",
    icon: FileText,
    activeBg: "bg-[#eef2ff]",
    activeText: "text-[#4338ca]",
    activeBorder: "border-[#c7d2fe]",
  },
  {
    id: "overview",
    label: "Overview",
    icon: LayoutDashboard,
    activeBg: "bg-[#ecfdf5]",
    activeText: "text-[#047857]",
    activeBorder: "border-[#a7f3d0]",
  },
  {
    id: "brand-brain",
    label: "Brand Brain",
    icon: Brain,
    activeBg: "bg-[#f5f3ff]",
    activeText: "text-[#6d28d9]",
    activeBorder: "border-[#ddd6fe]",
  },
  {
    id: "growth",
    label: "Growth",
    icon: TrendingUp,
    activeBg: "bg-[#f0f9ff]",
    activeText: "text-[#0369a1]",
    activeBorder: "border-[#bae6fd]",
  },
  {
    id: "site-renewal",
    label: "Site Renewal",
    icon: RefreshCw,
    activeBg: "bg-[#fffbeb]",
    activeText: "text-[#b45309]",
    activeBorder: "border-[#fde68a]",
  },
];

const ADMIN_NAV_ITEMS: NavItem[] = [
  {
    id: "integrations",
    label: "Integrations",
    icon: Plug,
    activeBg: "bg-[#fff7ed]",
    activeText: "text-[#c2410c]",
    activeBorder: "border-[#fed7aa]",
  },
  {
    id: "settings",
    label: "Settings",
    icon: Settings,
    activeBg: "bg-[#f5f5f4]",
    activeText: "text-[#292524]",
    activeBorder: "border-[#d6d3d1]",
  },
  {
    id: "team",
    label: "Team",
    icon: Users,
    activeBg: "bg-[#fdf2f8]",
    activeText: "text-[#be185d]",
    activeBorder: "border-[#fbcfe8]",
  },
  {
    id: "billing",
    label: "Billing & Usage",
    icon: CreditCard,
    activeBg: "bg-[#ecfeff]",
    activeText: "text-[#0e7490]",
    activeBorder: "border-[#a5f3fc]",
  },
];

export function Sidebar({
  mobileOpen = false,
  onCloseMobile,
}: {
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
} = {}) {
  const { currentView, navigate } = useApp();
  const [collapsed, setCollapsed] = useState(false);

  const handleSelect = (view: CanonicalAppView) => {
    if (view === "content") {
      navigate({ view: "content", section: "pipeline", articleId: undefined });
    } else if (view === "brand-brain") {
      navigate({ view: "brand-brain", section: "profile" });
    } else {
      navigate({ view, section: undefined, articleId: undefined });
    }
    onCloseMobile?.();
  };

  return (
    <>
      {/* Mobile / Tablet Drawer Backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-stone-950/40 backdrop-blur-[2px] lg:hidden"
          onClick={() => onCloseMobile?.()}
          aria-hidden="true"
        />
      )}
      <aside
        id="omnirank-sidebar"
        className={`fixed inset-y-0 left-0 z-50 lg:static lg:z-auto h-full bg-white text-stone-700 flex flex-col border-r border-stone-200/90 shrink-0 transition-all duration-200 shadow-2xl lg:shadow-none ${
          mobileOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        } ${collapsed ? "lg:w-16 w-64" : "w-64 lg:w-60"}`}
      >
      {/* Brand Logo + Toggle */}
      <div className="h-14 flex items-center justify-between px-3.5 border-b border-stone-100">
        {(!collapsed || mobileOpen) && (
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[#5b5fc7] flex items-center justify-center font-bold text-white text-sm shadow-xs shrink-0">
              O
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-stone-900 tracking-tight text-sm leading-tight truncate">
                OmniRank
              </div>
              <div className="text-[10px] text-stone-400 leading-tight truncate">
                Content Growth OS
              </div>
            </div>
          </div>
        )}
        <div className="flex items-center gap-1">
          {mobileOpen && (
            <button
              type="button"
              onClick={() => onCloseMobile?.()}
              aria-label="Close navigation menu"
              className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-100 lg:hidden cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          <button
            id="toggle-main-sidebar"
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={`hidden lg:inline-flex p-1.5 rounded-lg text-stone-400 hover:bg-stone-100 hover:text-stone-700 transition-colors cursor-pointer ${
              collapsed ? "mx-auto" : ""
            }`}
          >
            {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-4" aria-label="Main Navigation">
        <div className="space-y-1">
          {!collapsed && (
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-stone-400">
              Workspace
            </div>
          )}
          {PRIMARY_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = currentView === item.id;
            return (
              <button
                key={item.id}
                id={`nav-item-${item.id}`}
                type="button"
                title={collapsed ? item.label : undefined}
                onClick={() => handleSelect(item.id)}
                className={`w-full flex items-center ${
                  collapsed ? "justify-center px-2" : "gap-2.5 px-3"
                } py-2 rounded-xl text-sm transition-all cursor-pointer border ${
                  isActive
                    ? `${item.activeBg} ${item.activeText} ${item.activeBorder} font-semibold shadow-2xs`
                    : "border-transparent text-stone-600 hover:bg-stone-50 hover:text-stone-900"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </div>

        {/* Admin Navigation (compact, right below Growth) */}
        <div className="mt-5 pt-4 border-t border-stone-100 space-y-1">
          {!collapsed && (
            <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-stone-400">
              Admin
            </div>
          )}
          {ADMIN_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = currentView === item.id;
            return (
              <button
                key={item.id}
                id={`nav-item-${item.id}`}
                type="button"
                title={collapsed ? item.label : undefined}
                onClick={() => handleSelect(item.id)}
                className={`w-full flex items-center ${
                  collapsed ? "justify-center px-2" : "gap-2.5 px-3"
                } py-2 rounded-xl text-sm transition-all cursor-pointer border ${
                  isActive
                    ? `${item.activeBg} ${item.activeText} ${item.activeBorder} font-semibold shadow-2xs`
                    : "border-transparent text-stone-600 hover:bg-stone-50 hover:text-stone-900"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </div>
      </nav>
    </aside>
    </>
  );
}
