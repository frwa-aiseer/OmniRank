import { useState, useEffect } from "react";
import { Sparkles, X, ArrowRight, ArrowLeft, MousePointer2, PlayCircle, CheckCircle2 } from "lucide-react";

export interface TutorialStep {
  title: string;
  description: string;
  targetSelector?: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface PageTutorialProps {
  pageKey: string;
  title: string;
  subtitle?: string;
  steps: TutorialStep[];
}

// Anchored visual coordinates (%) for the animated live pointer cursor when no specific selector is targeted
const CURSOR_WAYPOINTS: Array<{ left: string; top: string }> = [
  { left: "26%", top: "28%" },
  { left: "54%", top: "36%" },
  { left: "72%", top: "52%" },
  { left: "44%", top: "64%" },
];

export function PageTutorial({ pageKey, title, subtitle, steps }: PageTutorialProps) {
  const storageKey = `omnirank_live_tour_seen:${pageKey}`;
  const [isOpen, setIsOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(storageKey) !== "1";
    } catch {
      return false;
    }
  });
  const [stepIndex, setStepIndex] = useState(0);
  const [cursorPx, setCursorPx] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    try {
      setIsOpen(localStorage.getItem(storageKey) !== "1");
      setStepIndex(0);
    } catch {
      // ignore
    }
  }, [storageKey]);

  // Smoothly glide the live cursor to the active step's DOM target (or smart screen waypoint)
  useEffect(() => {
    if (!isOpen) return;
    const currentStep = steps[stepIndex];
    if (currentStep?.targetSelector) {
      const el = document.querySelector(currentStep.targetSelector) as HTMLElement | null;
      if (el) {
        const rect = el.getBoundingClientRect();
        setCursorPx({
          x: Math.min(window.innerWidth - 40, Math.max(24, rect.left + rect.width * 0.45)),
          y: Math.min(window.innerHeight - 40, Math.max(24, rect.top + rect.height * 0.5)),
        });
        return;
      }
    }
    setCursorPx(null);
  }, [isOpen, stepIndex, steps]);

  // Allow Escape key to skip tour immediately
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleSkip();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handleSkip = () => {
    setIsOpen(false);
    try {
      localStorage.setItem(storageKey, "1");
    } catch {
      // ignore
    }
  };

  const handleStartTour = () => {
    setStepIndex(0);
    setIsOpen(true);
  };

  if (!isOpen) {
    return (
      <div className="flex justify-end">
        <button
          type="button"
          onClick={handleStartTour}
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-indigo-200 text-indigo-700 text-[11px] font-semibold hover:bg-indigo-50 transition cursor-pointer shadow-2xs"
          title="Replay interactive live spotlight tour for this page"
        >
          <PlayCircle className="w-3.5 h-3.5" />
          <span>Interactive Tour</span>
        </button>
      </div>
    );
  }

  const activeStep = steps[stepIndex] || steps[0];
  const waypoint = CURSOR_WAYPOINTS[stepIndex % CURSOR_WAYPOINTS.length];
  const isLast = stepIndex >= steps.length - 1;

  const cursorStyle: React.CSSProperties = cursorPx
    ? { left: `${cursorPx.x}px`, top: `${cursorPx.y}px` }
    : { left: waypoint.left, top: waypoint.top };

  return (
    <div
      data-testid={`page-tutorial-${pageKey}`}
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[80] bg-stone-950/35 backdrop-blur-[3px] transition-all duration-300"
    >
      {/* Animated Live Guiding Pointer Cursor */}
      <div
        style={cursorStyle}
        className="fixed z-[82] pointer-events-none transition-all duration-700 ease-out -translate-x-1 -translate-y-1"
      >
        <div className="relative">
          <span className="absolute -inset-3 rounded-full bg-indigo-500/30 animate-ping" />
          <span className="absolute -inset-1.5 rounded-full bg-indigo-500/25" />
          <div className="relative w-9 h-9 rounded-full bg-indigo-600 text-white shadow-xl border-2 border-white flex items-center justify-center">
            <MousePointer2 className="w-4 h-4 fill-white" />
          </div>
          <div className="mt-2 ml-6 px-3 py-1 rounded-full bg-indigo-600 text-white text-[11px] font-bold shadow-lg whitespace-nowrap">
            Step {stepIndex + 1}: {activeStep.title}
          </div>
        </div>
      </div>

      {/* Interactive Floating Spotlight Card */}
      <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[83] w-[min(94vw,540px)] bg-white rounded-2xl border border-indigo-200 shadow-2xl overflow-hidden omni-page-enter">
        <div className="px-5 py-3.5 bg-gradient-to-r from-[#eef2ff] via-white to-[#ecfdf5] border-b border-stone-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-stone-900 truncate">{title}</div>
              {subtitle && <div className="text-[11px] text-stone-500 truncate">{subtitle}</div>}
            </div>
          </div>
          <button
            type="button"
            onClick={handleSkip}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold text-stone-600 hover:text-stone-900 hover:bg-stone-100 border border-stone-200 bg-white transition cursor-pointer shrink-0"
          >
            <span>Skip Tour</span>
            <X className="w-3 h-3" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-start gap-3">
            <span className="w-7 h-7 rounded-full bg-indigo-600 text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
              {stepIndex + 1}
            </span>
            <div className="space-y-1 flex-1">
              <h4 className="text-sm font-bold text-stone-900">{activeStep.title}</h4>
              <p className="text-xs text-stone-600 leading-relaxed">{activeStep.description}</p>
              {activeStep.actionLabel && activeStep.onAction && (
                <button
                  type="button"
                  onClick={() => {
                    handleSkip();
                    activeStep.onAction?.();
                  }}
                  className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer"
                >
                  <span>{activeStep.actionLabel}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Step Dots + Navigation */}
          <div className="flex items-center justify-between pt-3 border-t border-stone-100">
            <div className="flex items-center gap-1.5">
              {steps.map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  aria-label={`Go to step ${idx + 1}`}
                  onClick={() => setStepIndex(idx)}
                  className={`h-2 rounded-full transition-all cursor-pointer ${
                    idx === stepIndex ? "w-6 bg-indigo-600" : "w-2 bg-stone-300 hover:bg-stone-400"
                  }`}
                />
              ))}
              <span className="ml-2 text-[11px] font-medium text-stone-400 tabular-nums">
                {stepIndex + 1} / {steps.length}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {stepIndex > 0 && (
                <button
                  type="button"
                  onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-stone-200 bg-white text-xs font-semibold text-stone-700 hover:bg-stone-50 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
              )}
              {isLast ? (
                <button
                  type="button"
                  onClick={handleSkip}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Finish Tour</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setStepIndex((i) => Math.min(steps.length - 1, i + 1))}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 cursor-pointer"
                >
                  <span>Next Step</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
