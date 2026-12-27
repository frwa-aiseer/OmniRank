import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase/client.ts";
import {parseDiscoverySettings,type DiscoveryRouting,type SourceFamily} from "../../shared/discovery-routing.ts";

type Settings={brandId:string;enabled:boolean;dailyLimit:number;routing:DiscoveryRouting|null;legacyFeedCount:number;demo:boolean};
type FamilyInput={label:string;stage:SourceFamily["stage"];feeds:string};
const blank=():FamilyInput=>({label:"",stage:"primary",feeds:""});
const lines=(s:string)=>s.split(/\n/).map(x=>x.trim()).filter(Boolean);
const inputClass="w-full px-3 py-2 border rounded-lg border-neutral-300";
export function DiscoveryRoutingForm({settings,onSave,busy}:{settings:Settings;onSave:(body:ReturnType<typeof parseDiscoverySettings>)=>Promise<void>;busy:boolean}){
 const [niche,setNiche]=useState(settings.routing?.niche??"");
 const [topics,setTopics]=useState(settings.routing?.topicFilters.join("\n")??"");
 const [excluded,setExcluded]=useState(settings.routing?.excludedTopics.join("\n")??"");
 const [families,setFamilies]=useState<FamilyInput[]>(settings.routing?.sourceFamilies.map(f=>({label:f.label,stage:f.stage,feeds:f.feedUrls.join("\n")}))??[blank()]);
 const [enabled,setEnabled]=useState(settings.enabled);
 const [dailyLimit,setLimit]=useState(settings.dailyLimit);
 const [status,setStatus]=useState("");
 function update(index:number,patch:Partial<FamilyInput>){setFamilies(old=>old.map((f,i)=>i===index?{...f,...patch}:f));}
 async function save(e:React.FormEvent){
  e.preventDefault();setStatus("");
  try{
   const parsed=parseDiscoverySettings({enabled,dailyLimit,routing:{version:1,niche,topicFilters:lines(topics),excludedTopics:lines(excluded),sourceFamilies:families.map(f=>({label:f.label,stage:f.stage,feedUrls:lines(f.feeds)}))}});
   await onSave(parsed);setStatus("Discovery settings saved for this brand.");
  }catch(err){setStatus((err as Error).message);}
 }
 return <form onSubmit={save} className="space-y-3">
  <p className="text-neutral-600">Use the selected brand’s Brand Brain, active accounts and existing daily discovery. Each source family is a set of public RSS/Atom feeds. Fallback is tried only if primary feeds yield no eligible new leads. The same topic and 30-day freshness filters apply to both.</p>
  {settings.demo?<p className="text-amber-700">Demo mode: changes cannot be saved.</p>:null}
  {!settings.routing&&settings.legacyFeedCount>0?<p className="text-neutral-600">Existing legacy feeds: {settings.legacyFeedCount}. Saving configured routing preserves them but uses these source families for subsequent discovery.</p>:null}
  <fieldset disabled={busy||settings.demo} className="space-y-3">
   <label className="block">Niche<input className={inputClass} value={niche} onChange={e=>setNiche(e.target.value)} required placeholder="Type a niche specific to this brand"/></label>
   <div className="grid md:grid-cols-2 gap-3">
    <label className="block">Relevant topic terms (one per line)<textarea className={inputClass} rows={3} value={topics} onChange={e=>setTopics(e.target.value)} required/></label>
    <label className="block">Excluded topics (one per line)<textarea className={inputClass} rows={3} value={excluded} onChange={e=>setExcluded(e.target.value)}/></label>
   </div>
   {families.map((f,i)=><fieldset key={i} className="border border-neutral-200 rounded-lg p-3 space-y-2">
    <legend className="font-semibold px-1">Source family {i+1}</legend>
    <div className="grid md:grid-cols-2 gap-2">
     <label className="block">Family name<input aria-label={"Family "+(i+1)+" name"} className={inputClass} value={f.label} onChange={e=>update(i,{label:e.target.value})} required/></label>
     <label className="block">Use<select aria-label={"Family "+(i+1)+" stage"} className={inputClass} value={f.stage} onChange={e=>update(i,{stage:e.target.value as FamilyInput["stage"]})}><option value="primary">Primary</option><option value="fallback">Fallback only if primary empty</option></select></label>
    </div>
    <label className="block">Public HTTPS feed URLs (one per line)<textarea aria-label={"Family "+(i+1)+" feeds"} className={inputClass} rows={3} value={f.feeds} onChange={e=>update(i,{feeds:e.target.value})} required/></label>
    {families.length>1&&<button type="button" className="text-rose-700" onClick={()=>setFamilies(old=>old.filter((_,n)=>n!==i))}>Remove family {i+1}</button>}
   </fieldset>)}
   <button type="button" disabled={families.length>=6} onClick={()=>setFamilies(old=>[...old,{...blank(),stage:"fallback"}])} className="border rounded px-3 py-2 disabled:opacity-50">Add source family</button>
   <label className="block">Maximum candidates per discovery run<input type="number" min={1} max={10} step={1} value={dailyLimit} onChange={e=>setLimit(Number(e.target.value))} className={inputClass}/></label>
   <label className="flex items-center gap-2"><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/>Enable existing recurring discovery for this brand</label>
   <p className="text-amber-700">Saving an enabled configuration allows the existing scheduler to retrieve these public feeds. This will not add another rule, generate paid AI content, or publish anything.</p>
   <button type="submit" className="bg-indigo-600 text-white rounded-lg px-4 py-2">Save discovery settings</button>
  </fieldset>
  {status&&<p role="status">{status}</p>}
 </form>
}
export function DiscoveryRoutingPanel({brandId}:{brandId:string}){
 const [settings,setSettings]=useState<Settings|null>(null);
 const [error,setError]=useState("");
 const [busy,setBusy]=useState(false);
 useEffect(()=>{
  let cancelled=false;
  setSettings(null);setError("");
  (async()=>{try{
    const {data}=await supabase.auth.getSession();
    const token=data.session?.access_token||"demo-token";
    const r=await fetch("/api/ops/automations/"+encodeURIComponent(brandId)+"/discovery-config",{headers:{Authorization:"Bearer "+token}});
    if(!r.ok)throw Error("Discovery settings require a strategist or organization administrator.");
    const body=await r.json();
    if(body.brandId!==brandId)throw Error("Wrong brand response");
    if(!cancelled)setSettings(body);
  }catch(err){if(!cancelled)setError((err as Error).message);}})();
  return()=>{cancelled=true};
 },[brandId]);
 async function save(body:ReturnType<typeof parseDiscoverySettings>){
   setBusy(true);
   try{
    const {data}=await supabase.auth.getSession();
    const token=data.session?.access_token||"demo-token";
    const r=await fetch("/api/ops/automations/"+encodeURIComponent(brandId)+"/discovery-config",{method:"PUT",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body)});
    const v=await r.json();
    if(!r.ok||v.brandId!==brandId)throw Error(v.error||"Discovery settings could not be saved");
    setSettings(v);
   }finally{setBusy(false)}
 }
 return <section key={brandId} className="bg-white rounded-xl border border-neutral-200 p-6 space-y-3 shadow-xs" aria-label="Brand discovery routing">
  <h3 className="text-sm font-semibold">Brand discovery routing</h3>
  {error?<p role="alert">{error}</p>:settings&&settings.brandId===brandId?<DiscoveryRoutingForm key={brandId} settings={settings} onSave={save} busy={busy}/>:<p>Loading brand discovery settings…</p>}
 </section>
}
