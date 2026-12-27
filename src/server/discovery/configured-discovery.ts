import {createHash} from "node:crypto";
import {parseDiscoveryRouting,safeDiscoveryUrl} from "../../shared/discovery-routing.ts";
import {buildIdeaFingerprint,runAutomatedFeedDiscovery,type BrandDiscoveryContext} from "./idea-agent.ts";

/** Shared entry point for both existing manual discovery and recurring worker.
 * Configured fallback never broadens scope, topics, freshness or evidence rules. */
export async function discoverForBrand(input:{
 brandId:string; config:unknown; legacyFeeds:string[]; dailyLimit:number; existingFingerprints:ReadonlySet<string>;
 existingUrls?:string[]; brandContext:BrandDiscoveryContext; asOf:string; legacyFreshness?:boolean;
}){
 const scoped={brandId:input.brandId,dailyLimit:input.dailyLimit,existingFingerprints:input.existingFingerprints,brandContext:input.brandContext};
 const freshness={maxAgeDays:30,asOf:input.asOf};
 if(input.config===null||input.config===undefined){
   return {...await runAutomatedFeedDiscovery({...scoped,feedUrls:input.legacyFeeds,...(input.legacyFreshness?{freshness}:{})}),
     configuredFeeds:input.legacyFeeds.length,routingMode:"legacy" as const,fallbackAttempted:false,niche:undefined,primaryFeedsChecked:undefined,fallbackFeedsChecked:undefined,routingRevision:undefined};
 }
 const config=parseDiscoveryRouting(input.config);
 const routingRevision=createHash("sha256").update(JSON.stringify(config)).digest("hex");
 if(!Number.isInteger(input.dailyLimit)||input.dailyLimit<1||input.dailyLimit>10)throw Error("Configured discovery daily limit must be 1–10");
 const seen=new Set(input.existingFingerprints);
 for(const url of input.existingUrls??[]){const normalized=safeDiscoveryUrl(url,true);if(normalized)seen.add(buildIdeaFingerprint(input.brandId,normalized));}
 const context={...input.brandContext,industry:[input.brandContext.industry,config.niche].filter(Boolean).join(" — "),
   excludedTopics:[...(input.brandContext.excludedTopics??[]),...config.excludedTopics]};
 const stage=async(mode:"primary"|"fallback")=>{
   const families=config.sourceFamilies.filter(f=>f.stage===mode);
   return runAutomatedFeedDiscovery({...scoped,brandContext:context,existingFingerprints:seen,
     feedUrls:families.flatMap(f=>f.feedUrls),freshness,routing:{topicFilters:config.topicFilters,excludedTopics:context.excludedTopics,families}});
 };
 const primary=await stage("primary");
 const fallbackAttempted=!primary.candidates.length&&config.sourceFamilies.some(f=>f.stage==="fallback");
 const fallback=fallbackAttempted?await stage("fallback"):null;
 return {
   candidates:primary.candidates.length?primary.candidates:fallback?.candidates??[],
   errors:[...primary.errors,...(fallback?.errors??[])],
   feedsChecked:primary.feedsChecked+(fallback?.feedsChecked??0),
   freshnessExcluded:primary.freshnessExcluded+(fallback?.freshnessExcluded??0),
   routingExcluded:primary.routingExcluded+(fallback?.routingExcluded??0),
   configuredFeeds:config.sourceFamilies.reduce((n,f)=>n+f.feedUrls.length,0),routingMode:"configured_families" as const,
   fallbackAttempted,niche:config.niche,routingRevision,primaryFeedsChecked:primary.feedsChecked,fallbackFeedsChecked:fallback?.feedsChecked??0,
 };
}
