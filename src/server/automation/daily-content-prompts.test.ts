import { describe, expect, it } from "vitest";
import { buildDailyPromptBatch, dailyPromptsEnabled, dailyPromptWindow } from "./daily-content-prompts.ts";
const scope = {organizationId:"o1",brandId:"b1"};
const brand = {...scope,brandName:"Electrical Lab",industry:"Power systems",mission:"Explain safety",positioning:"Engineer education",tone:["clear","practical"],styleGuidelines:"Plain English",products:["Design"],audiences:["Technicians"]};
const source = {...scope,fingerprint:"fp1",title:"A source lead",url:"https://example.test/lead",publishedAt:"2026-12-26T07:00:00Z"};
const account = {...scope,id:"a1",platform:"linkedin" as const,handle:"Engr example",active:true};
describe("Daily content workflow prepared prompts",()=>{
  it("defaults OFF and requires an exact brand allowlist",()=>{
    expect(dailyPromptsEnabled("b1",{})).toBe(false);
    expect(dailyPromptsEnabled("b1",{OMNIRANK_DAILY_PROMPTS_ENABLED:"true",OMNIRANK_DAILY_PROMPTS_BRANDS:"b10"})).toBe(false);
    expect(dailyPromptsEnabled("b1",{OMNIRANK_DAILY_PROMPTS_ENABLED:"true",OMNIRANK_DAILY_PROMPTS_BRANDS:"b2, b1"})).toBe(true);
  });
  it("produces separate brand-aware research, asset and copy prompts, not fabricated evidence or published output",()=>{
    const batch=buildDailyPromptBatch(brand,"2026-12-27",[source],[account]);
    expect(batch.prompts).toHaveLength(1);
    const p=batch.prompts[0];
    expect(p.status).toBe("research_required");
    expect(p.publicationMode).toBe("manual");
    expect(p.copyPrompt).toContain("Electrical Lab");
    expect(p.copyPrompt).toContain("Technicians");
    expect(p.copyPrompt).toContain("Engr example");
    expect(p.researchPrompt).toContain("NOT VERIFIED EVIDENCE");
    expect(p.assetPrompt).toContain("no image has been generated");
  });
  it("keeps stable unique keys across retries and changes brand revision on updated Brand Brain",()=>{
    const a=buildDailyPromptBatch(brand,"2026-12-27",[source],[account]);
    const b=buildDailyPromptBatch({...brand,mission:"Updated"},"2026-12-27",[source],[account]);
    expect(a.prompts[0].key).toBe(b.prompts[0].key);
    expect(a.prompts[0].brandRevision).not.toBe(b.prompts[0].brandRevision);
  });
  it("deduplicates both fingerprints and canonical source URLs, and accounts",()=>{
    const b=buildDailyPromptBatch(brand,"2026-12-27",[source,{...source,fingerprint:"fp2",url:source.url+"#section"}],[account,account]);
    expect(b.prompts).toHaveLength(1);
  });
  it("rejects cross-scope sources and targets",()=>{
    expect(()=>buildDailyPromptBatch(brand,"2026-12-27",[{...source,brandId:"other"}],[account])).toThrow("Cross-brand");
    expect(()=>buildDailyPromptBatch(brand,"2026-12-27",[source],[{...account,organizationId:"other"}])).toThrow("Cross-brand");
  });
  it("does not include unsafe URLs, credential-like URLs or inactive accounts",()=>{
    expect(buildDailyPromptBatch(brand,"2026-12-27",[{...source,url:"file:///private"},{...source,url:"https://example.test/a?token=secret"}],[account]).prompts).toHaveLength(0);
    expect(buildDailyPromptBatch(brand,"2026-12-27",[source],[{...account,active:false}]).prompts).toHaveLength(0);
  });
  it("one source generates different account variants without pretending an actual post was sent",()=>{
    const b=buildDailyPromptBatch(brand,"2026-12-27",[source],[account,{...account,id:"a2",platform:"x"}]);
    expect(new Set(b.prompts.map(p=>p.key)).size).toBe(2);
  });
  it("maintains 30-day freshness, no undated/future lead padding",()=>{
    const b=buildDailyPromptBatch(brand,"2026-12-27",[
      {...source,publishedAt:"2026-11-25T00:00:00Z"},
      {...source,publishedAt:""},
      {...source,publishedAt:"2026-12-28T00:00:00Z"},
      source,
    ],[account]);
    expect(b.prompts).toHaveLength(1);
    expect(b.prompts[0].sourcePublishedAt).toBe("2026-12-26T07:00:00.000Z");
  });
  it("normalizes Pakistani midnight boundaries without ISO date ambiguity",()=>{
    expect(dailyPromptWindow("2026-12-26T20:00:00Z","Asia/Karachi")).toEqual({day:"2026-12-27",start:"2026-12-26T19:00:00.000Z",end:"2026-12-27T19:00:00.000Z"});
    expect(()=>dailyPromptWindow("2026-12-26T20:00:00Z","invalid")).toThrow("Unsupported");
  });
  it("rejects invalid days and bounds the number of sources and accounts",()=>{
    expect(()=>buildDailyPromptBatch(brand,"2026-02-30",[source],[account])).toThrow("Invalid");
    const s=Array.from({length:10},(_,i)=>({...source,fingerprint:"fp"+i,url:"https://example.test/"+i}));
    const a=Array.from({length:10},(_,i)=>({...account,id:"a"+i}));
    expect(buildDailyPromptBatch(brand,"2026-12-27",s,a,50).prompts).toHaveLength(25);
  });
});
