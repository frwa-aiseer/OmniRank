import { useEffect, useState } from "react";

export interface SocialOutputRow {
  id?: string; brand_id?:string; platform: string; title: string; body: string;
  hashtags?: string[]; status?: string; publication_mode?: string; review_revision?:number;
  approved_revision?:number|null;approved_account_id?:string|null;approved_account_handle?:string|null;
  approved_account_profile_url?:string|null;approved_by?:string|null;approved_at?:string|null;
  dispatch_state?:"claimed"|"delivery_unknown"|"confirmed"|null;
}
export interface SocialAccount {id:string;brandId?:string;platform:string;accountHandle:string;profileUrl:string;hasWebhook?:boolean;postingMode:string;status:string;}
export type ManualReady = {published:false;mode:"manual_ready";accountHandle:string;profileUrl:string;revision:number;text:string;message:string};
export function matchingSocialAccounts(draft:SocialOutputRow,accounts:SocialAccount[]){
  return accounts.filter(a=>a.status==="active"&&a.platform===draft.platform&&a.accountHandle&&
    (!draft.brand_id||a.brandId===draft.brand_id));
}
export function approvalMatches(draft:SocialOutputRow,account?:SocialAccount) {
  return Boolean(account&&draft.brand_id&&draft.brand_id===account.brandId&&!draft.dispatch_state&&draft.status==="approved"&&draft.review_revision&&draft.approved_revision===draft.review_revision&&
    draft.approved_by&&draft.approved_at&&draft.approved_account_id===account.id&&draft.approved_account_handle===account.accountHandle&&
    (draft.approved_account_profile_url??"")===(account.profileUrl??"")&&account.platform===draft.platform&&account.status==="active");
}
export function SocialDraftReviewCard({draft,accounts,onSave,onApprove,onPrepare,busy}:{
  draft:SocialOutputRow;accounts:SocialAccount[];busy:boolean;
  onSave:(body:string)=>Promise<void>;onApprove:(account:SocialAccount)=>Promise<void>;onPrepare:(account:SocialAccount)=>Promise<ManualReady|null>;
}){
  const [selectedId,setSelectedId]=useState("");
  const [body,setBody]=useState(draft.body);
  const [prepared,setPrepared]=useState<ManualReady|null>(null);
  const [copyStatus,setCopyStatus]=useState("");
  useEffect(()=>{setBody(draft.body);setPrepared(null);setCopyStatus("");},[draft.id,draft.body,draft.review_revision,draft.approved_account_id,draft.approved_at,draft.dispatch_state]);
  const matches=matchingSocialAccounts(draft,accounts);
  const selected=matches.find(a=>a.id===selectedId);
  const approved=approvalMatches(draft,selected);
  const dirty=body!==draft.body;
  const reviewable=Boolean(draft.id&&draft.review_revision&&!draft.dispatch_state&&["draft","approved"].includes(draft.status??""));
  async function copy(text:string){
    try{await navigator.clipboard.writeText(text);setCopyStatus("Copied for manual use.");}
    catch{setCopyStatus("Clipboard unavailable; select and copy the review text.");}
  }
  return <article className="p-4 rounded-xl bg-white border border-neutral-200 shadow-xs space-y-3 text-xs" aria-label={draft.platform+" social draft"}>
    <div className="flex items-center justify-between"><span className="font-bold uppercase text-indigo-700">{draft.platform}</span>
      <span className="px-2 py-0.5 rounded bg-neutral-100 text-neutral-600">{draft.dispatch_state==="confirmed"&&draft.status==="platform_published"?"Platform-confirmed":draft.dispatch_state?"Delivery pending reconciliation":draft.status==="manually_published"?"Historical manual record":draft.status==="archived"?"Archived":approved?"Approved exact revision":draft.status==="approved"?"Choose reviewed account":"Draft"}{draft.review_revision?" · r"+draft.review_revision:""}</span></div>
    <div className="font-semibold">{draft.title}</div>
    <textarea aria-label="Draft text" className="w-full min-h-28 whitespace-pre-wrap text-neutral-700 bg-neutral-50 p-3 rounded-lg border border-neutral-200" value={body} readOnly={!reviewable} onChange={e=>{setBody(e.target.value);setPrepared(null);}}/>
    <div className="text-neutral-500">{(draft.hashtags??[]).join(" ")}</div>
    {reviewable&&<>
      <button type="button" disabled={busy||!dirty||!body.trim()} onClick={()=>void onSave(body)} className="px-3 py-1.5 rounded border disabled:opacity-50">Save draft edit</button>
      {dirty&&<p className="text-amber-700">Save changes and approve the new revision before manual preparation.</p>}
      <label className="block">Target account<select aria-label="Target account" value={selectedId} onChange={e=>{setSelectedId(e.target.value);setPrepared(null);}} className="block w-full border rounded px-2 py-1.5 mt-1">
        <option value="">Choose an exact account</option>
        {matches.map(a=><option key={a.id} value={a.id}>{a.accountHandle} · {a.platform}</option>)}
      </select></label>
      {!matches.length&&<p className="text-neutral-500">No active account for this platform.</p>}
      <p className="text-amber-700">Manual review only. Approval will not publish anything.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy||dirty||!selected||approved} onClick={()=>selected&&void onApprove(selected)} className="px-3 py-1.5 rounded bg-indigo-600 text-white disabled:opacity-50">Approve exact revision</button>
        <button type="button" disabled={busy||dirty||!approved} onClick={()=>{if(selected)void onPrepare(selected).then(setPrepared);}} className="px-3 py-1.5 rounded border disabled:opacity-50">Prepare manual draft</button>
      </div>
    </>}
    {prepared&&approved&&!dirty&&prepared.revision===draft.review_revision&&<>
      <p className="text-emerald-700">{prepared.message}</p>
      <textarea aria-label="Prepared manual draft" readOnly value={prepared.text} className="w-full min-h-20 border rounded p-2"/>
      <button type="button" className="px-3 py-1.5 border rounded" onClick={()=>void copy(prepared.text)}>Copy approved draft</button>
      {prepared.profileUrl&&<a className="ml-2 text-indigo-600 underline" href={prepared.profileUrl} target="_blank" rel="noopener noreferrer">Open selected profile manually</a>}
    </>}
    {!reviewable&&<p className="text-neutral-500">{draft.dispatch_state==="confirmed"&&draft.status==="platform_published"?"A verified provider receipt is recorded.":draft.dispatch_state?"An external delivery may have occurred. Do not repost; wait for verification.":"Review controls are unavailable for unpersisted or historical records."}</p>}
    {copyStatus&&<p role="status">{copyStatus}</p>}
  </article>;
}
