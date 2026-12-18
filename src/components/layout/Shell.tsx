import { useApp } from "../../context/AppContext.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { Header } from "./Header.tsx";
import { HomeView } from "../views/HomeView.tsx";
import { ContentView } from "../views/ContentView.tsx";
import { GrowthView } from "../views/GrowthView.tsx";
import { BrandBrainView } from "../views/BrandBrainView.tsx";
import { SettingsView } from "../views/SettingsView.tsx";
import { AuthView } from "../views/AuthView.tsx";
import { OnboardingWizard } from "../views/OnboardingWizard.tsx";

export function Shell() {
  const { currentView, navigate, loadDemoWorkspace, isLiveSupabase, isAuthenticated, organizations } = useApp();

  if (currentView === "auth") {
    return (
      <AuthView
        onSuccess={() => navigate({ view: "content", section: "pipeline" })}
        onExploreDemo={() => loadDemoWorkspace()}
      />
    );
  }

  // First-time authenticated live customer with no organization yet enters resumable Onboarding Wizard
  if (isLiveSupabase && isAuthenticated && organizations.length === 0) {
    return (
      <OnboardingWizard
        onComplete={() => {
          window.location.href = "/content?section=pipeline";
        }}
      />
    );
  }

  const isContentView = currentView === "content" || !["overview", "brand-brain", "growth", "integrations", "team", "billing", "settings"].includes(currentView);

  const renderNonContentView = () => {
    switch (currentView) {
      case "overview":
        return <HomeView />;
      case "brand-brain":
        return <BrandBrainView />;
      case "growth":
        return <GrowthView />;
      case "integrations":
        return <SettingsView initialAdminTab="integrations" />;
      case "team":
        return <SettingsView initialAdminTab="team" />;
      case "billing":
        return <SettingsView initialAdminTab="billing" />;
      case "settings":
        return <SettingsView initialAdminTab="settings" />;
      default:
        return null;
    }
  };

  return (
    <div
      id="omnirank-root"
      className="flex h-screen w-screen overflow-hidden bg-[#f8f7ff] font-sans antialiased text-neutral-900"
    >
      <Sidebar />
      <div className="flex-1 flex flex-col h-full overflow-hidden">
        <Header />
        <main className="flex-1 overflow-y-auto bg-[#f8f7ff]">
          <ContentView isBackgroundView={!isContentView} />
          {!isContentView && renderNonContentView()}
        </main>
      </div>
    </div>
  );
}
