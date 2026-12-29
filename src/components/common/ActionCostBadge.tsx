import { Cpu, Sparkles } from "lucide-react";

export interface ExecutionTelemetry {
  engine: "openrouter_ai" | "deterministic_engine";
  model: string;
  costUsd: number;
  tokens?: number;
  runs?: number;
  totalCostUsd?: number;
}

export function mergeTelemetry(
  prev: ExecutionTelemetry | null | undefined,
  next: ExecutionTelemetry
): ExecutionTelemetry {
  const runs = (prev?.runs ?? 0) + 1;
  const totalCostUsd = (prev?.totalCostUsd ?? 0) + (next.costUsd || 0);
  return {
    ...next,
    runs,
    totalCostUsd,
  };
}

export function ActionCostBadge({
  telemetry,
  label,
}: {
  telemetry: ExecutionTelemetry | null | undefined;
  label?: string;
}) {
  if (!telemetry) return null;
  const isAi = telemetry.engine === "openrouter_ai";
  const costText = `$${(telemetry.costUsd ?? 0).toFixed(5)}`;
  const totalText =
    telemetry.runs && telemetry.runs > 1
      ? ` · ${telemetry.runs} runs (Total: $${(telemetry.totalCostUsd ?? telemetry.costUsd).toFixed(5)})`
      : "";

  return (
    <div
      className={`mt-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] leading-snug flex flex-wrap items-center gap-x-2 gap-y-0.5 ${
        isAi
          ? "bg-indigo-50/80 border-indigo-200 text-indigo-900"
          : "bg-emerald-50/80 border-emerald-200 text-emerald-900"
      }`}
    >
      <span className="inline-flex items-center gap-1 font-bold">
        {isAi ? (
          <Sparkles className="w-3 h-3 text-indigo-600 shrink-0" />
        ) : (
          <Cpu className="w-3 h-3 text-emerald-600 shrink-0" />
        )}
        <span>{label ? `${label}:` : isAi ? "AI Model:" : "Engine:"}</span>
      </span>
      <span className="font-semibold break-all">{telemetry.model}</span>
      <span className="opacity-40">•</span>
      <span className="font-bold tabular-nums">Cost: {costText}</span>
      {typeof telemetry.tokens === "number" && telemetry.tokens > 0 && (
        <>
          <span className="opacity-40">•</span>
          <span className="tabular-nums">{telemetry.tokens.toLocaleString()} tokens</span>
        </>
      )}
      {totalText && <span className="text-[10px] font-medium opacity-80 tabular-nums">{totalText}</span>}
    </div>
  );
}
