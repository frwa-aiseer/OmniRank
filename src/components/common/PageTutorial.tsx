import { useState, useEffect } from "react";
import { HelpCircle, Sparkles, X, ArrowRight, CheckCircle2 } from "lucide-react";

export interface TutorialStep {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface PageTutorialProps {
  pageKey: string;
  title: string;
  subtitle?: string;
  steps: TutorialStep[];
}

export function PageTutorial({ pageKey, title, subtitle, steps }: PageTutorialProps) {
  const storageKey = `omnirank_tutorial_seen:${pageKey}`;
  const [isOpen, setIsOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(storageKey) !== "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      setIsOpen(localStorage.getItem(storageKey) !== "1");
    } catch {
      // ignore storage errors
    }
  }, [storageKey]);

  const handleDismiss = () => {
    setIsOpen(false);
    try {
      localStorage.setItem(storageKey, "1");
    } catch {
      // ignore storage errors
    }
  };

  const handleOpen = () => {
    setIsOpen(true);
  };

  if (!isOpen) {
    return (
      <div className="flex justify-end">
        <button
          type="button"
          onClick={handleOpen}
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-indigo-200 text-indigo-700 text-[11px] font-semibold hover:bg-indigo-50 transition cursor-pointer shadow-2xs"
        >
          <HelpCircle className="w-3.5 h-3.5" />
          <span>How this page works</span>
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid={`page-tutorial-${pageKey}`}
      className="omni-page-enter rounded-2xl border border-indigo-200/80 bg-gradient-to-r from-[#eef2ff]/80 via-white to-[#ecfdf5]/70 p-4 shadow-xs space-y-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-bold text-stone-900">{title}</h3>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-100 text-indigo-700">
                Quick Start Guide
              </span>
            </div>
            {subtitle && <p className="text-[11px] text-stone-600 mt-0.5">{subtitle}</p>}
          </div>
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          title="Got it — hide guide"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-stone-200 text-[11px] font-semibold text-stone-600 hover:text-stone-900 hover:bg-stone-50 transition cursor-pointer shrink-0"
        >
          <CheckCircle2 className="w-3 h-3 text-emerald-600" />
          <span>Got it</span>
          <X className="w-3 h-3 ml-0.5 text-stone-400" />
        </button>
      </div>

      <div className={`grid grid-cols-1 md:grid-cols-${Math.min(steps.length, 4)} gap-2.5`}>
        {steps.map((step, idx) => (
          <div
            key={idx}
            className="p-3 rounded-xl bg-white/95 border border-stone-200/80 flex flex-col justify-between gap-2"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-1.5">
                <span className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[10px] font-bold flex items-center justify-center shrink-0">
                  {idx + 1}
                </span>
                <span className="text-xs font-semibold text-stone-900">{step.title}</span>
              </div>
              <p className="text-[11px] text-stone-600 leading-relaxed">{step.description}</p>
            </div>
            {step.actionLabel && step.onAction && (
              <button
                type="button"
                onClick={step.onAction}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer pt-1"
              >
                <span>{step.actionLabel}</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
