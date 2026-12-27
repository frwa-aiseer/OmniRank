import {afterEach,describe,expect,it,vi} from "vitest";
import {parseDiscoveryRouting,parseDiscoverySettings,safeDiscoveryUrl} from "../../shared/discovery-routing.ts";
import {discoverForBrand} from "./configured-discovery.ts";
import {buildIdeaFingerprint} from "./idea-agent.ts";
const {safeEndpoint}=vi.hoisted(()=>({safeEndpoint:vi.fn(async(url:string)=>new URL(url))}));
vi.mock("../publishing/endpoint-security.ts",()=>({validateWordPressEndpointUrl:safeEndpoint}));
const routing={version:1,niche:"Synthetic controls",topicFilters:["power"],excludedTopics:["sponsored"],sourceFamilies:[
 {label:"Primary",stage:"primary",feedUrls:["https://primary.test/feed"]},
 {label:"Backup",stage:"fallback",feedUrls:["https://backup.test/feed"]},
]};
const scope={brandId:"b1",config:routing,legacyFeeds:["https://legacy.test/feed"],dailyLimit:2,
 existingFingerprints:new Set<string>(),brandContext:{brandName:"Synthetic",products:[],audiences:[]},asOf:"2026-12-27T10:00:00Z"};
const item=(title:string,link:string,date="Sat, 26 Dec 2026 10:00:00 GMT")=>`<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate></item>`;
const rss=(...items:string[])=>new Response("<rss><channel>"+items.join("")+"</channel></rss>");
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks();});
describe("shared source family discovery with same eligibility criteria",()=>{
 it("validates bounded generic config and defaults to no routing on null config",async()=>{
  expect(parseDiscoverySettings({enabled:false,dailyLimit:2,routing})).toMatchObject({enabled:false,routing:{niche:"Synthetic controls"}});
  const fetcher=vi.fn(async()=>rss(item("Legacy lead","https://legacy.test/post")));vi.stubGlobal("fetch",fetcher);
  const result=await discoverForBrand({...scope,config:null});
  expect(result.routingMode).toBe("legacy");expect(fetcher.mock.calls.length).toBe(1);expect(result.candidates).toHaveLength(1);
 });
 it.each([
  {...routing,version:2},{...routing,topicFilters:[]},{...routing,sourceFamilies:[routing.sourceFamilies[1]]},
  {...routing,sourceFamilies:[routing.sourceFamilies[0],{...routing.sourceFamilies[1],feedUrls:["https://primary.test/feed"]}]},
  {...routing,sourceFamilies:[{...routing.sourceFamilies[0],feedUrls:["http://private.test/feed"]}]},
  {...routing,sourceFamilies:[{...routing.sourceFamilies[0],feedUrls:["https://127.0.0.1/feed"]}]},
  {...routing,sourceFamilies:[{...routing.sourceFamilies[0],feedUrls:["https://public.test/feed?api_key=secret"]}]},
  {...routing,organizationId:"foreign"},
 ])("rejects invalid config instead of running legacy fallback",async bad=>{
  const fetcher=vi.fn();vi.stubGlobal("fetch",fetcher);
  expect(()=>parseDiscoveryRouting(bad)).toThrow();
  await expect(discoverForBrand({...scope,config:bad})).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
 });
 it("uses only primary when qualifying fresh source exists",async()=>{
  const fetcher=vi.fn(async()=>rss(item("Power systems findings","https://primary.test/post")));vi.stubGlobal("fetch",fetcher);
  const result=await discoverForBrand(scope);
  expect(result).toMatchObject({fallbackAttempted:false,feedsChecked:1,niche:"Synthetic controls"});
  expect(result.candidates[0]).toMatchObject({sourceFamily:{label:"Primary",stage:"primary"}});
  expect(fetcher).toHaveBeenCalledWith("https://primary.test/feed",expect.objectContaining({redirect:"error"}));
 });
 it("fallback only after empty primary, and rejects stale, undated, excluded and off-topic backup items",async()=>{
  const fetcher=vi.fn(async(url:string)=>url.includes("primary")?rss(item("Gardening","https://primary.test/no")):
    rss(item("Power findings","https://backup.test/good?utm_source=mail"),item("Sponsored power","https://backup.test/blocked"),
      item("Power old","https://backup.test/old","Sun, 01 Nov 2026 10:00:00 GMT"),item("Power undated","https://backup.test/undated",""),
      item("Gardening","https://backup.test/offtopic"),item("Power internal","https://127.0.0.1/secret")));
  vi.stubGlobal("fetch",fetcher);
  const r=await discoverForBrand(scope);
  expect(r).toMatchObject({fallbackAttempted:true,primaryFeedsChecked:1,fallbackFeedsChecked:1,routingExcluded:4,freshnessExcluded:2});
  expect(r.candidates.map(x=>x.sourceUrls[0])).toEqual(["https://backup.test/good"]);
 });
 it("successfully reconciles duplicate tracked URLs, no artificial filler",async()=>{
  const fetcher=vi.fn(async()=>rss(item("Power already recorded","https://backup.test/good?utm_medium=rss")));vi.stubGlobal("fetch",fetcher);
  const r=await discoverForBrand({...scope,existingUrls:["https://backup.test/good?utm_source=other"]});
  expect(r.candidates).toEqual([]);expect(r.fallbackAttempted).toBe(true);
  expect(buildIdeaFingerprint("b1",safeDiscoveryUrl("https://backup.test/good?utm_medium=rss",true)!)).not.toBe(buildIdeaFingerprint("b2","https://backup.test/good"));
 });
 it("isolates provider failure and uses configured fallback",async()=>{
  const fetcher=vi.fn(async(url:string)=>url.includes("primary")?new Response("",{status:503}):rss(item("Power new","https://backup.test/new")));vi.stubGlobal("fetch",fetcher);
  const r=await discoverForBrand(scope);expect(r.errors).toHaveLength(1);expect(r.candidates).toHaveLength(1);expect(r.fallbackAttempted).toBe(true);
 });
 it("bounds streaming feed size and falls back honestly instead of using an oversized response",async()=>{
  const fetcher=vi.fn(async(url:string)=>url.includes("primary")?new Response("x".repeat(1_000_001)):rss(item("Power new","https://backup.test/new")));vi.stubGlobal("fetch",fetcher);
  const r=await discoverForBrand(scope);expect(r.errors[0]?.error).toContain("too large");expect(r.candidates).toHaveLength(1);
 });
});
