import { useState, useEffect, useCallback } from "react";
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

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function findVisibleTarget(selector?: string): HTMLElement | null {
  if (!selector) return null;
  const parts = selector
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of parts) {
    try {
      const candidates = Array.from(document.querySelectorAll(part)) as HTMLElement[];
      for (const el of candidates) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 4 && rect.height > 4) {
          return el;
        }
      }
    } catch {
      // ignore invalid selector
    }
  }
  return null;
}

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
  const [targetRect, setTargetRect] = useState<SpotlightRect | null>(null);

  useEffect(() => {
    try {
      setIsOpen(localStorage.getItem(storageKey) !== "1");
      setStepIndex(0);
    } catch {
      // ignore
    }
  }, [storageKey]);

  const measureTarget = useCallback(
    (shouldScroll = false) => {
      const currentStep = steps[stepIndex];
      const el = findVisibleTarget(currentStep?.targetSelector);
      if (!el) {
        setTargetRect(null);
        return;
      }

      if (shouldScroll) {
        const initialRect = el.getBoundingClientRect();
        const outOfView =
          initialRect.top < 72 ||
          initialRect.bottom > window.innerHeight - 180 ||
          initialRect.left < 0 ||
          initialRect.right > window.innerWidth;
        if (outOfView) {
          el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
        }
      }

      const updateRect = () => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) {
          setTargetRect(null);
          return;
        }
        const pad = 6;
        const left = Math.max(4, r.left - pad);
        const top = Math.max(4, r.top - pad);
        const right = Math.min(window.innerWidth - 4, r.right + pad);
        const bottom = Math.min(window.innerHeight - 4, r.bottom + pad);
        setTargetRect({
          top,
          left,
          width: Math.max(24, right - left),
          height: Math.max(24, bottom - top),
        });
      };

      updateRect();
      if (shouldScroll) {
        setTimeout(updateRect, 220);
        setTimeout(updateRect, 480);
      }
    },
    [stepIndex, steps]
  );

  // Measure real DOM target on step change, resize, and scroll
  useEffect(() => {
    if (!isOpen) return;
    measureTarget(true);

    const onViewportChange = () => measureTarget(false);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    const settleTimer = setTimeout(() => measureTarget(false), 320);

    return () => {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
      clearTimeout(settleTimer);
    };
  }, [isOpen, stepIndex, measureTarget]);

  const handleSkip = useCallback(() => {
    setIsOpen(false);
    try {
      localStorage.setItem(storageKey, "1");
    } catch {
      // ignore
    }
  }, [storageKey]);

  // Allow Escape key to skip tour immediately
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleSkip();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, handleSkip]);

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
  const isLast = stepIndex >= steps.length - 1;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  // Point the animated cursor directly to the real target element's coordinates
  const cursorX = targetRect
    ? Math.min(vw - 28, Math.max(20, targetRect.left + Math.min(targetRect.width * 0.55, targetRect.width - 18)))
    : Math.round(vw * 0.5);
  const cursorY = targetRect
    ? Math.min(vh - 28, Math.max(20, targetRect.top + Math.min(targetRect.height * 0.5, 44)))
    : Math.round(vh * 0.35);

  // Flip label pill to left when cursor is near the right edge so text never clips off-screen
  const alignPillRight = cursorX > vw * 0.58;
  // Move floating guide card to top if target element sits in the bottom 40% of viewport
  const cardAtTop = targetRect ? targetRect.top + targetRect.height * 0.5 > vh * 0.62 : false;

  return (
    <div
      data-testid={`page-tutorial-${pageKey}`}
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[80] pointer-events-auto"
    >
      {/* 4-Panel Blurred Backdrop Leaving the Real Target Element Sharp & Unblurred */}
      {targetRect ? (
        <>
          {/* Top blurred strip */}
          <div
            style={{ top: 0, left: 0, right: 0, height: `${Math.max(0, targetRect.top)}px` }}
            className="fixed bg-stone-950/35 backdrop-blur-[3px] transition-all duration-500 ease-out"
          />
          {/* Bottom blurred strip */}
          <div
            style={{
              top: `${targetRect.top + targetRect.height}px`,
              left: 0,
              right: 0,
              bottom: 0,
            }}
            className="fixed bg-stone-950/35 backdrop-blur-[3px] transition-all duration-500 ease-out"
          />
          {/* Left blurred strip */}
          <div
            style={{
              top: `${targetRect.top}px`,
              left: 0,
              width: `${Math.max(0, targetRect.left)}px`,
              height: `${targetRect.height}px`,
            }}
            className="fixed bg-stone-950/35 backdrop-blur-[3px] transition-all duration-500 ease-out"
          />
          {/* Right blurred strip */}
          <div
            style={{
              top: `${targetRect.top}px`,
              left: `${targetRect.left + targetRect.width}px`,
              right: 0,
              height: `${targetRect.height}px`,
            }}
            className="fixed bg-stone-950/35 backdrop-blur-[3px] transition-all duration-500 ease-out"
          />
          {/* Crisp Glowing Spotlight Frame Around the Exact Target */}
          <div
            style={{
              top: `${targetRect.top}px`,
              left: `${targetRect.left}px`,
              width: `${targetRect.width}px`,
              height: `${targetRect.height}px`,
            }}
            className="fixed z-[81] pointer-events-none rounded-xl ring-2 ring-indigo-500 shadow-[0_0_0_4px_rgba(99,102,241,0.22)] transition-all duration-500 ease-out"
          />
        </>
      ) : (
        <div className="fixed inset-0 bg-stone-950/35 backdrop-blur-[3px] transition-all duration-300" />
      )}

      {/* Animated Live Guiding Pointer Cursor Anchored to the Exact Element */}
      <div
        style={{ left: `${cursorX}px`, top: `${cursorY}px` }}
        className="fixed z-[82] pointer-events-none transition-all duration-500 ease-out -translate-x-2 -translate-y-2"
      >
        <div className="relative flex flex-col">
          <div className="relative w-9 h-9">
            <span className="absolute -inset-2.5 rounded-full bg-indigo-500/30 animate-ping" />
            <span className="absolute -inset-1 rounded-full bg-indigo-500/20" />
            <div className="relative w-9 h-9 rounded-full bg-indigo-600 text-white shadow-xl border-2 border-white flex items-center justify-center">
              <MousePointer2 className="w-4 h-4 fill-white" />
            </div>
          </div>
          <div
            className={`mt-2 px-3 py-1 rounded-full bg-indigo-600 text-white text-[11px] font-bold shadow-lg whitespace-nowrap max-w-[260px] truncate ${
              alignPillRight ? "-translate-x-full -ml-1" : "ml-5"
            }`}
          >
            Step {stepIndex + 1}: {activeStep.title}
          </div>
        </div>
      </div>

      {/* Interactive Floating Spotlight Card (auto-positions away from target element) */}
      <div
        className={`fixed left-1/2 -translate-x-1/2 z-[83] w-[min(94vw,540px)] bg-white rounded-2xl border border-indigo-200 shadow-2xl overflow-hidden transition-all duration-300 ${
          cardAtTop ? "top-5" : "bottom-5"
        }`}
      >
        <div className="px-4 sm:px-5 py-3 bg-gradient-to-r from-[#eef2ff] via-white to-[#ecfdf5] border-b border-stone-200 flex items-center justify-between gap-3">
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

        <div className="p-4 sm:p-5 space-y-4">
          <div className="flex items-start gap-3">
            <span className="w-7 h-7 rounded-full bg-indigo-600 text-white text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
              {stepIndex + 1}
            </span>
            <div className="space-y-1 flex-1 min-w-0">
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
          <div className="flex items-center justify-between gap-2 pt-3 border-t border-stone-100">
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
              <span className="ml-1.5 text-[11px] font-medium text-stone-400 tabular-nums">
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
