import { useState } from "react";
import type { DailyContentPrompt } from "../../server/automation/daily-content-prompts.ts";

type Run = Record<string, unknown>;
type BatchView = { day: string; prompts: DailyContentPrompt[]; retrievalStatus: string; feedsChecked:number; feedErrors:number; freshnessExcluded:number; routingMode:string; fallbackAttempted:boolean; routingExcluded:number; niche:string };
/** API returns server-owned workflow summaries; ignore stale cross-brand responses. */
export function selectDailyPromptBatches(runs: Run[], brandId: string): BatchView[] {
  const seen = new Set<string>();
  const batches: BatchView[] = [];
  const sorted = [...runs].sort((a,b)=>String(b.created_at || "").localeCompare(String(a.created_at || "")));
  for (const run of sorted) {
    if (run.brand_id !== brandId || run.status !== "succeeded") continue;
    const summary = run.result_summary as Record<string,unknown> | undefined;
    const batch = summary?.dailyContentPromptBatch as Record<string,unknown> | undefined;
    if (!batch || batch.brandId !== brandId || batch.version !== 1 || !Array.isArray(batch.prompts)) continue;
    const prompts = batch.prompts.filter((p):p is DailyContentPrompt => {
      if (!p || p.brandId !== brandId || p.status !== "research_required" || p.publicationMode !== "manual" ||
          typeof p.key !== "string" || seen.has(p.key) || typeof p.researchPrompt !== "string" ||
          typeof p.assetPrompt !== "string" || typeof p.copyPrompt !== "string") return false;
      seen.add(p.key);
      return true;
    });
    if (!prompts.length && batches.some(b=>b.day === batch.dateBucket)) continue;
    batches.push({
      day:String(batch.dateBucket || ""),
      prompts,
      retrievalStatus:String(summary?.retrievalStatus || "unknown"),
      feedsChecked:Number(summary?.feedsChecked || 0),
      feedErrors:Number(summary?.feedErrors || 0),
      freshnessExcluded:Number(summary?.freshnessExcluded || 0),
      routingMode:String(summary?.routingMode||"legacy"),fallbackAttempted:summary?.fallbackAttempted===true,
      routingExcluded:Number(summary?.routingExcluded||0),niche:String(summary?.niche||""),
    });
  }
  return batches.slice(0,10);
}
const statusLabel: Record<string,string> = {
  candidates_found:"Candidate sources found",
  no_feeds_configured:"No source feeds configured",
  no_new_candidates:"No new eligible candidates",
  partial_error:"Partial source retrieval; some feeds failed",
  retrieval_failed:"Source retrieval failed",
};
export function DailyContentPromptPanel({runs,brandId}:{runs:Run[];brandId:string}) {
  const batches=selectDailyPromptBatches(runs,brandId);
  const [copied,setCopied]=useState("");
  async function copy(key:string,text:string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch { setCopied("failed"); }
  }
  return <section className="bg-white rounded-xl border border-neutral-200 p-6 space-y-3 shadow-xs" aria-label="Daily content agent">
    <h3 className="text-sm font-semibold text-neutral-900">Daily content agent · Prompt review</h3>
    <p className="text-neutral-500">Uses your existing Brand Brain and daily discovery. Leads require evidence review; these are prompts, not generated assets or published posts.</p>
    {!batches.length ? <p className="text-neutral-500">No completed prompt batch for this brand yet. The server administrator must enable the draft-only workflow for this brand.</p> :
      batches.map((batch,index)=><details key={batch.day+"-"+index} open={index===0} className="border border-neutral-200 rounded-lg p-3">
        <summary className="cursor-pointer text-neutral-800 font-semibold">{batch.day} · {batch.prompts.length} prompt sets · {statusLabel[batch.retrievalStatus] || "Retrieval status not recorded"}</summary>
        <div className="text-neutral-500 pt-2">Feeds checked: {batch.feedsChecked} · Errors: {batch.feedErrors} · Stale/undated leads excluded: {batch.freshnessExcluded}</div>
        {batch.routingMode==="configured_families"&&<div className="text-neutral-500">Niche: {batch.niche} · Topic/unsafe leads excluded: {batch.routingExcluded} · {batch.fallbackAttempted?"Fallback attempted (same eligibility filters)":"Primary sources only"}</div>}
        {!batch.prompts.length && <p className="text-neutral-500 mt-2">No retained prompt sets. No artificial quota filler or publication occurred.</p>}
        {batch.prompts.map(p=><article key={p.key} className="mt-3 rounded border border-neutral-200 p-3 space-y-2">
          <div className="font-semibold text-neutral-900">{p.sourceTitle}</div>
          <div className="break-all text-neutral-500">{p.sourceUrl}</div>
          <div className="text-neutral-600">{p.platform} · {p.accountHandle} · Feed-reported date: {p.sourcePublishedAt}</div>
          <div className="text-amber-700">Research required · Manual review only</div>
          {(["researchPrompt","assetPrompt","copyPrompt"] as const).map(field=><details key={field} className="rounded bg-neutral-50 p-2">
            <summary className="cursor-pointer font-medium">{field==="researchPrompt"?"Research and verification":field==="assetPrompt"?"Visual asset brief":"Platform copy prompt"}</summary>
            <pre className="whitespace-pre-wrap break-words font-sans text-neutral-700 py-2">{p[field]}</pre>
            <button type="button" className="border border-neutral-300 rounded px-2 py-1" onClick={()=>void copy(p.key+field,p[field])}>{copied===p.key+field?"Copied":"Copy prompt"}</button>
          </details>)}
        </article>)}
      </details>)}
    {copied==="failed" && <p role="status" className="text-neutral-600">Clipboard unavailable. Select and copy the prompt text instead.</p>}
  </section>;
}
