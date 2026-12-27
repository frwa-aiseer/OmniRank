import { afterEach, describe, expect, it, vi } from "vitest";
import { executeWorkflowWorkerBatch } from "../routes/automation-billing.ts";
import { selectDailyPromptBatches } from "../../components/views/DailyContentPromptPanel.tsx";

const { getAdmin, safeEndpoint } = vi.hoisted(() => ({getAdmin:vi.fn(),safeEndpoint:vi.fn()}));
vi.mock("../routes/v3-auth-helper.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../routes/v3-auth-helper.ts")>(),
  getAdminSupabaseClient:getAdmin,
}));
vi.mock("../publishing/endpoint-security.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../publishing/endpoint-security.ts")>(),
  validateWordPressEndpointUrl:safeEndpoint,
}));

type Row = Record<string, any>;
const fields:Record<string,string[]> = {
  idea_discovery_configs:["organization_id","brand_id","feed_urls","daily_limit","routing_config","enabled"],
  brands:["id","organization_id","name","industry"],
  brand_profiles:["brand_id","mission","positioning_statement","tone_keywords"],
  brand_products:["brand_id","name","status"],
  brand_audiences:["brand_id","name","status"],
  brand_voice_profiles:["brand_id","primary_tone_traits","style_guidelines"],
  brand_policies:["brand_id","title","description","category","severity","enforcement_action","status","created_at"],
  idea_feedback:["brand_id","decision","topic_tags","created_at"],
  opportunities:["id","organization_id","brand_id","fingerprint","type","status","title","summary","rationale","priority_score","confidence_score","effort_score","impact_score","target_url","source_signals","created_at"],
  integrations:["id","organization_id","brand_id","type","status","config"],
  workflow_steps:["id","organization_id","brand_id","run_id","step_name","step_order","status","input_summary","started_at","output_summary","finished_at","error_message"],
};
const assertColumn = (table:string, column:string) => {
  if (!fields[table]?.includes(column)) throw new Error("Nonexistent fixture schema field: "+table+"."+column);
};
const eligibleRun = (id:string) => ({id,brand_id:"b1",organization_id:"o1",workflow_type:"daily_idea_discovery",created_at:new Date().toISOString(),lease_token:"lease"+id,attempts:1,max_attempts:3,payload:{}});
function fixture() {
  const tables:Record<string,Row[]> = {
    idea_discovery_configs:[{organization_id:"o1",brand_id:"b1",feed_urls:["https://example.test/feed"],daily_limit:2}],
    brands:[{id:"b1",organization_id:"o1",name:"Power Lab",industry:"Power"}],
    brand_profiles:[{brand_id:"b1",mission:"Explain evidence",positioning_statement:"Practical",tone_keywords:["clear"]}],
    brand_products:[{brand_id:"b1",name:"Engineering design",status:"active"}],
    brand_audiences:[{brand_id:"b1",name:"Technicians",status:"active"}],
    brand_voice_profiles:[{brand_id:"b1",primary_tone_traits:["warm"],style_guidelines:"Plain English"}],
    brand_policies:[{brand_id:"b1",title:"No invented numerical savings",description:"Verify numerical claims",category:"factual_claim",severity:"blocking",enforcement_action:"Require evidence",status:"active",created_at:new Date().toISOString()}],
    idea_feedback:[],opportunities:[],workflow_steps:[],
    integrations:[
      {id:"a1",organization_id:"o1",brand_id:"b1",type:"custom_webhook",status:"active",config:{category:"social_account",platform:"linkedin",accountHandle:"Local account",webhookUrl:"https://secret.test/never-send"}},
      {id:"wrong",organization_id:"o1",brand_id:"b2",type:"custom_webhook",status:"active",config:{category:"social_account",platform:"linkedin",accountHandle:"Wrong account"}},
      {id:"off",organization_id:"o1",brand_id:"b1",type:"custom_webhook",status:"disabled",config:{category:"social_account",platform:"linkedin",accountHandle:"Disabled account"}},
    ],
  };
  const runs:Row[] = [];
  const receipts:Row[] = [];
  const failed:Row[] = [];
  const calls:string[] = [];
  let failRead = "";
  let completeError = "";
  function from(table:string) {
    if (!tables[table]) throw new Error("Unexpected table: "+table);
    calls.push(table);
    let criteria:((row:Row)=>boolean)[]=[];
    let columns:string[]|null=null, write:Row|null=null, op="select", one=false, limit=Infinity, order:string|null=null, ascending=true, ignored=false;
    const b = {
      select(cols:string) { if(cols!=="*"){ columns=cols.split(",").map(x=>x.trim()); columns.forEach(x=>assertColumn(table,x)); } return b; },
      eq(c:string,v:any){const [col,key]=c.split("->>");assertColumn(table,col);criteria.push(r=>key?r[col]?.[key]===v:r[col]===v);return b;},
      in(c:string,v:any[]){assertColumn(table,c);criteria.push(r=>v.includes(r[c]));return b;},
      gte(c:string,v:string){assertColumn(table,c);criteria.push(r=>r[c]>=v);return b;},
      lt(c:string,v:string){assertColumn(table,c);criteria.push(r=>r[c]<v);return b;},
      order(c:string,o?:{ascending?:boolean}){assertColumn(table,c);order=c;ascending=o?.ascending!==false;return b;},
      limit(n:number){limit=n;return b;},
      single(){one=true;return b;},maybeSingle(){one=true;return b;},
      insert(v:Row){op="insert";write=v;return b;},
      upsert(v:Row,o:{onConflict:string,ignoreDuplicates?:boolean}){expect(o.onConflict).toBe("brand_id,fingerprint");ignored=!!o.ignoreDuplicates;op="upsert";write=v;return b;},
      update(v:Row){op="update";write=v;return b;},
      then(ok:(result:any)=>any, error:(e:any)=>any){
        try {
          if(table===failRead && op==="select") return Promise.resolve({data:null,error:{message:"fixture DB failure"}}).then(ok,error);
          const matches=tables[table].filter(r=>criteria.every(f=>f(r)));
          let data:Row[]=matches;
          if(write) Object.keys(write).forEach(x=>assertColumn(table,x));
          if(op==="insert"){const r={...write,id:"step-"+tables[table].length};tables[table].push(r);data=[r];}
          if(op==="upsert"){const existing=tables[table].find(r=>r.brand_id===write!.brand_id&&r.fingerprint===write!.fingerprint);
            if(existing){if(!ignored) Object.assign(existing,write);data=ignored?[]:[existing];}
            else {const r={...write,id:"opp-"+tables[table].length,created_at:new Date().toISOString()};tables[table].push(r);data=[r];}}
          if(op==="update"){matches.forEach(r=>Object.assign(r,write));}
          if(order) data=[...data].sort((a,b)=>String(a[order!]).localeCompare(String(b[order!]))*(ascending?1:-1));
          data=data.slice(0,limit).map(r=>columns?Object.fromEntries(columns.map(c=>[c,r[c]])):{...r});
          return Promise.resolve({data:one?(data[0]??null):data,error:null}).then(ok,error);
        } catch(e){return Promise.reject(e).then(ok,error);}
      }
    }; return b;
  }
  getAdmin.mockReturnValue({from,rpc:async(name:string,args:Row)=>{
    if(name==="claim_next_workflow_run") return {data:runs.shift()??null,error:null};
    if(name==="complete_workflow_run"){if(completeError)return {error:{message:completeError}};receipts.push(args);return{error:null};}
    if(name==="fail_workflow_run"){failed.push(args);return{error:null};}
    throw new Error("Unexpected RPC "+name);
  }});
  safeEndpoint.mockImplementation(async(url:string)=>new URL(url));
  const feedDate=new Date(Date.now()-86_400_000).toUTCString();
  const staleDate=new Date(Date.now()-40*86_400_000).toUTCString();
  vi.stubGlobal("fetch",vi.fn(async()=>new Response(`<rss><channel><item><title>Power engineering guide</title><link>https://example.test/guide</link><description>Evidence lead</description><pubDate>${feedDate}</pubDate></item><item><title>Old data</title><link>https://example.test/old</link><pubDate>${staleDate}</pubDate></item></channel></rss>`)));
  return {tables,runs,receipts,failed,calls,fail:(table:string)=>{failRead=table;},leaseFail:(s:string)=>{completeError=s;}};
}
function enable() {vi.stubEnv("OMNIRANK_DAILY_PROMPTS_ENABLED","true");vi.stubEnv("OMNIRANK_DAILY_PROMPTS_BRANDS","b1");vi.stubEnv("OMNIRANK_DAILY_PROMPTS_TIME_ZONE","UTC");}
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.clearAllMocks();});
describe("Daily discovery worker prompt-review integration (isolated schema fixtures)",()=>{
  it("performs actual feed parsing, persists one fresh lead, completes lease and supplies review UI; retry does not duplicate",async()=>{
    enable();const f=fixture();f.runs.push(eligibleRun("1"));
    const a=await executeWorkflowWorkerBatch("fixture",1,"b1");
    expect(a.succeeded).toBe(1); expect(f.tables.opportunities).toHaveLength(1);
    const summary=f.receipts[0].p_summary;
    expect(f.receipts[0].p_lease_token).toBe("lease1");
    expect(summary.freshnessExcluded).toBe(1);
    expect(summary.dailyContentPromptBatch.prompts[0].copyPrompt).toContain("Technicians");
    expect(summary.dailyContentPromptBatch.prompts[0].copyPrompt).toContain("No invented numerical savings");
    expect(JSON.stringify(summary)).not.toContain("secret.test");
    expect(summary.dailyContentPromptBatch.prompts.map((p:Row)=>p.accountId)).toEqual(["a1"]);
    const visible=selectDailyPromptBatches([{brand_id:"b1",status:"succeeded",created_at:new Date().toISOString(),result_summary:summary}],"b1");
    expect(visible.flatMap(b=>b.prompts)).toHaveLength(1);
    f.tables.opportunities[0].status="accepted";f.runs.push(eligibleRun("2"));
    const b=await executeWorkflowWorkerBatch("fixture",1,"b1");
    expect(b.succeeded).toBe(1);expect(f.tables.opportunities).toHaveLength(1);
    expect(f.tables.opportunities[0].status).toBe("accepted");
    expect(f.receipts[1].p_summary.dailyContentPromptBatch.prompts[0].key).toBe(summary.dailyContentPromptBatch.prompts[0].key);
  });
  it("preserves discovery when opt-in is absent",async()=>{
    vi.stubEnv("OMNIRANK_DAILY_PROMPTS_ENABLED","false");const f=fixture();f.runs.push(eligibleRun("3"));
    const result=await executeWorkflowWorkerBatch("fixture",1);
    expect(result.succeeded).toBe(1);expect(f.tables.opportunities).toHaveLength(2);
    expect(f.receipts[0].p_summary.dailyContentPromptBatch).toBeUndefined();
    expect(f.calls).not.toContain("integrations");
  });
  it("distinguishes no configured feeds from a successful search returning nothing",async()=>{
    enable();const f=fixture();f.tables.idea_discovery_configs[0].feed_urls=[];f.runs.push(eligibleRun("empty"));
    const result=await executeWorkflowWorkerBatch("fixture",1);
    expect(result.succeeded).toBe(1);expect(fetch).not.toHaveBeenCalled();
    expect(f.receipts[0].p_summary.retrievalStatus).toBe("no_feeds_configured");
    expect(f.receipts[0].p_summary.dailyContentPromptBatch.prompts).toHaveLength(0);
  });
  it("does not accept prompts when context read fails",async()=>{
    enable();const f=fixture();f.fail("integrations");f.runs.push(eligibleRun("4"));
    const result=await executeWorkflowWorkerBatch("fixture",1);
    expect(result.failed).toBe(1);expect(f.receipts).toHaveLength(0);
    expect(f.failed[0].p_error).toContain("Daily prompt context load failed");
  });
  it("does not report a successful batch when fenced completion is rejected",async()=>{
    enable();const f=fixture();f.leaseFail("STALE_WORKER_LEASE");f.runs.push(eligibleRun("5"));
    const result=await executeWorkflowWorkerBatch("fixture",1);
    expect(result.succeeded).toBe(0);expect(f.receipts).toHaveLength(0);expect(f.failed).toHaveLength(0);
  });
  it("uses configured niche, strict fallback and current account; queued payload cannot bypass config",async()=>{
    enable();const f=fixture();
    Object.assign(f.tables.idea_discovery_configs[0],{enabled:true,routing_config:{version:1,niche:"Grid safety",topicFilters:["power"],excludedTopics:["promotion"],sourceFamilies:[
      {label:"Primary literature",stage:"primary",feedUrls:["https://example.test/primary"]},
      {label:"Fallback standards",stage:"fallback",feedUrls:["https://example.test/fallback"]}]}});
    const date=new Date(Date.now()-86400000).toUTCString();
    const read=vi.fn(async(url:string)=>new Response(url.includes("primary")?`<rss><item><title>Irrelevant gardening</title><link>https://example.test/garden</link><pubDate>${date}</pubDate></item></rss>`:
      `<rss><item><title>Power engineering evidence</title><link>https://example.test/new?utm_source=feed</link><pubDate>${date}</pubDate></item></rss>`));
    vi.stubGlobal("fetch",read);f.runs.push({...eligibleRun("family"),payload:{feedUrls:["https://unconfigured.test/feed"]}});
    const r=await executeWorkflowWorkerBatch("fixture",1);
    expect(r.succeeded).toBe(1);expect(read.mock.calls.map(x=>x[0])).toEqual(["https://example.test/primary","https://example.test/fallback"]);
    expect(f.tables.opportunities).toHaveLength(1);expect(f.tables.opportunities[0].target_url).toBe("https://example.test/new");
    expect(f.tables.opportunities[0].source_signals.sourceFamily).toEqual({label:"Fallback standards",stage:"fallback"});
    const sum=f.receipts[0].p_summary;
    expect(sum).toMatchObject({routingMode:"configured_families",fallbackAttempted:true,routingExcluded:1,niche:"Grid safety"});
    expect(sum.dailyContentPromptBatch.prompts[0].copyPrompt).toContain("Grid safety");
    expect(sum.dailyContentPromptBatch.prompts.map((p:Row)=>p.accountId)).toEqual(["a1"]);
  });
  it("paused configured worker and foreign-org claims never fetch",async()=>{
    enable();const f=fixture();Object.assign(f.tables.idea_discovery_configs[0],{enabled:false,routing_config:{version:1}});
    f.runs.push(eligibleRun("paused"),{...eligibleRun("foreign"),organization_id:"foreign"});
    let r=await executeWorkflowWorkerBatch("fixture",1);expect(r.succeeded).toBe(1);
    expect(f.receipts[0].p_summary.retrievalStatus).toBe("paused");
    r=await executeWorkflowWorkerBatch("fixture",1);expect(r.failed).toBe(1);expect(fetch).not.toHaveBeenCalled();
  });
  it("invalid stored routing or failed config read rejects before feed calls",async()=>{
    enable();const f=fixture();Object.assign(f.tables.idea_discovery_configs[0],{enabled:true,routing_config:{version:2}});
    f.runs.push(eligibleRun("bad"));expect((await executeWorkflowWorkerBatch("fixture",1)).failed).toBe(1);
    f.fail("idea_discovery_configs");f.runs.push(eligibleRun("read"));expect((await executeWorkflowWorkerBatch("fixture",1)).failed).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("configured prompt batch excludes a same-day legacy or previous-niche opportunity",async()=>{
    enable();const f=fixture();Object.assign(f.tables.idea_discovery_configs[0],{enabled:true,routing_config:{version:1,niche:"Power controls",topicFilters:["power"],excludedTopics:[],sourceFamilies:[{label:"Primary",stage:"primary",feedUrls:["https://example.test/feed"]}]}});
    f.tables.opportunities.push({id:"legacy",organization_id:"o1",brand_id:"b1",fingerprint:"legacy",title:"Different niche",target_url:"https://example.test/legacy",type:"new_content",status:"new",priority_score:100,created_at:new Date().toISOString(),source_signals:{publishedAt:new Date(Date.now()-3600000).toISOString(),discoveryRoutingRevision:"old"}});
    f.runs.push(eligibleRun("new-niche"));
    expect((await executeWorkflowWorkerBatch("fixture",1)).succeeded).toBe(1);
    const sum=f.receipts[0].p_summary;
    expect(sum.dailyContentPromptBatch.prompts).toHaveLength(1);
    expect(sum.dailyContentPromptBatch.prompts[0].sourceUrl).toBe("https://example.test/guide");
    expect(f.tables.opportunities[1].source_signals.discoveryRoutingRevision).toBe(sum.routingRevision);
  });
});
