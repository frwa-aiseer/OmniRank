import {afterEach,describe,expect,it,vi} from "vitest";
import {automationBillingRouter} from "../routes/automation-billing.ts";
import {workflowV3Router} from "../routes/workflow-v3.ts";
const {auth,dbFactory}=vi.hoisted(()=>({auth:vi.fn(),dbFactory:vi.fn()}));
vi.mock("../routes/v3-auth-helper.ts",async orig=>({...await orig<typeof import("../routes/v3-auth-helper.ts")>(),resolveBrandRouteAuth:auth,createScopedUserSupabaseClient:dbFactory}));
vi.mock("../publishing/endpoint-security.ts",async orig=>({...await orig<typeof import("../publishing/endpoint-security.ts")>(),validateWordPressEndpointUrl:vi.fn(async(url:string)=>new URL(url))}));
const routing={version:1,niche:"Fixture",topicFilters:["energy"],excludedTopics:[],sourceFamilies:[{label:"Sources",stage:"primary",feedUrls:["https://example.test/feed"]}]};
const valid={enabled:false,dailyLimit:2,routing};
async function invoke(method:"get"|"put",body:unknown){
 const layer=(automationBillingRouter as any).stack.find((x:any)=>x.route?.path==="/automations/:brandId/discovery-config"&&x.route.methods[method]);
 let status=200;let output:any;
 const res={status:(n:number)=>{status=n;return res;},json:(v:any)=>{output=v;return res;}};
 await layer.route.stack.at(-1).handle({params:{brandId:"b"},body},res);
 return {status,output};
}
function access(isDemo=false){auth.mockResolvedValue({allowed:true,status:200,isDemo,organizationId:"o",token:"fixture"});}
afterEach(()=>{vi.resetAllMocks();vi.unstubAllGlobals();});
describe("existing per-brand configuration route",()=>{
 it("authorizes strategist before any scoped read or write",async()=>{
  auth.mockResolvedValue({allowed:false,status:403,error:"Forbidden"});
  expect((await invoke("get",{})).status).toBe(403);
  expect((await invoke("put",valid)).status).toBe(403);
  expect(dbFactory).not.toHaveBeenCalled();
  expect(auth).toHaveBeenCalledWith(expect.anything(),"b",["strategist"]);
 });
 it("new or demo brand defaults disabled; demo writes blocked",async()=>{
  access(true);expect((await invoke("get",{})).output).toMatchObject({brandId:"b",enabled:false,routing:null,demo:true});
  expect((await invoke("put",valid)).status).toBe(409);expect(dbFactory).not.toHaveBeenCalled();
 });
 it("reads only exact brand + org and returns default if absent",async()=>{
  access();const b={select:vi.fn(),eq:vi.fn(),maybeSingle:vi.fn().mockResolvedValue({data:null,error:null})};
  b.select.mockReturnValue(b);b.eq.mockReturnValue(b);dbFactory.mockReturnValue({from:vi.fn().mockReturnValue(b)});
  expect((await invoke("get",{})).output).toMatchObject({brandId:"b",enabled:false,routing:null});
  expect(b.eq.mock.calls).toEqual([["brand_id","b"],["organization_id","o"]]);
 });
 it("validates shape then upserts unique config preserving legacy feeds; never creates workflow",async()=>{
  access();const b={upsert:vi.fn(),select:vi.fn(),single:vi.fn().mockResolvedValue({data:{brand_id:"b",organization_id:"o",enabled:false,daily_limit:2,routing_config:routing,feed_urls:["old"]},error:null})};
  b.upsert.mockReturnValue(b);b.select.mockReturnValue(b);
  const from=vi.fn().mockReturnValue(b);dbFactory.mockReturnValue({from});
  expect((await invoke("put",{...valid,brand_id:"foreign"})).status).toBe(400);expect(from).not.toHaveBeenCalled();
  const r=await invoke("put",valid);expect(r.output).toMatchObject({brandId:"b",legacyFeedCount:1});
  expect(from.mock.calls).toEqual([["idea_discovery_configs"]]);
  expect(b.upsert).toHaveBeenCalledWith({brand_id:"b",organization_id:"o",enabled:false,daily_limit:2,routing_config:routing,updated_at:expect.any(String)},{onConflict:"brand_id"});
 });
 it("rejects a returned foreign-scope settings row",async()=>{
  access();const b={upsert:vi.fn(),select:vi.fn(),single:vi.fn().mockResolvedValue({data:{brand_id:"other",organization_id:"o"},error:null})};
  b.upsert.mockReturnValue(b);b.select.mockReturnValue(b);dbFactory.mockReturnValue({from:vi.fn().mockReturnValue(b)});
  expect((await invoke("put",valid)).status).toBe(409);
 });
 it("manual run uses the same persisted source families, exact scope and immutable dedup path",async()=>{
  access();
  const rows:Record<string,unknown>={brands:{name:"Fixture",industry:"Engineering"},brand_profiles:{mission:"Evidence"},brand_products:[],brand_audiences:[],idea_feedback:[],opportunities:[],idea_discovery_configs:{routing_config:routing,daily_limit:1,feed_urls:["https://legacy.test/feed"]}};
  const upserts:unknown[]=[];const filters:unknown[]=[];
  function from(table:string){
    let write=false;
    const b={select(){return b},eq(k:string,v:unknown){filters.push([table,k,v]);return b},order(){return b},limit(){return b},maybeSingle(){return b},
      upsert(value:unknown,options:unknown){write=true;upserts.push({value,options});return b},
      then(ok:(v:unknown)=>unknown,err:(e:unknown)=>unknown){return Promise.resolve({data:write?{id:"new"}:rows[table],error:null}).then(ok,err)}};
    return b;
  }
  dbFactory.mockReturnValue({from});
  const date=new Date(Date.now()-86400000).toUTCString();
  const read=vi.fn(async()=>new Response(`<rss><item><title>Energy evidence</title><link>https://example.test/topic</link><pubDate>${date}</pubDate></item></rss>`));vi.stubGlobal("fetch",read);
  const route=(workflowV3Router as any).stack.find((x:any)=>x.route?.path==="/discovery/:brandId/run"&&x.route.methods.post);
  let status=200;let output:any;
  const res={status:(n:number)=>{status=n;return res;},json:(v:any)=>{output=v;return res;}};
  await route.route.stack.at(-1).handle({params:{brandId:"b"},body:{feedUrls:["https://unconfigured.test/feed"],dailyLimit:10}},res);
  expect(status).toBe(200);expect(output).toMatchObject({discoveredCount:1,persistedCount:1,routingMode:"configured_families"});
  expect(read).toHaveBeenCalledWith("https://example.test/feed",expect.anything());
  expect(filters).toContainEqual(["idea_discovery_configs","organization_id","o"]);
  expect(upserts).toEqual([{value:expect.objectContaining({organization_id:"o",brand_id:"b",source_signals:expect.objectContaining({sourceFamily:{label:"Sources",stage:"primary"},discoveryRoutingRevision:expect.stringMatching(/^[a-f0-9]{64}$/),publishedAt:expect.any(String)})}),options:{onConflict:"brand_id,fingerprint",ignoreDuplicates:true}}]);
 });
});
