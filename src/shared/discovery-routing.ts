/** Optional versioned per-brand routing. The existing registry, scheduler and
 * Brand Brain remain authoritative; the absence of this config is legacy mode. */
export type SourceFamily = {label:string;stage:"primary"|"fallback";feedUrls:string[]};
export type DiscoveryRouting = {version:1;niche:string;topicFilters:string[];excludedTopics:string[];sourceFamilies:SourceFamily[]};
const badKeys=/token|secret|password|signature|api[_-]?key|auth|credential/i;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
function exactKeys(v:Record<string,unknown>,keys:string[]){if(Object.keys(v).some(k=>!keys.includes(k)))throw Error("Unknown discovery configuration field");}
function boundedText(v:unknown,name:string,max:number):string{if(typeof v!=="string"||!v.trim()||v.trim().length>max)throw Error(name+" must be 1–"+max+" characters");return v.trim()}
function topics(v:unknown,name:string,required=false):string[]{
  if(!Array.isArray(v)||v.length>12||(required&&!v.length))throw Error(name+" must contain "+(required?"1–12":"0–12")+" terms");
  const out=v.map(x=>boundedText(x,name,100));
  if(new Set(out.map(x=>x.toLowerCase())).size!==out.length)throw Error(name+" contains duplicate terms");
  return out;
}
export function safeDiscoveryUrl(raw:unknown,removeTracking=false):string|null{
 try{
  if(typeof raw!=="string"||raw.trim().length>2048)return null;
  const u=new URL(raw.trim());
  const host=u.hostname.toLowerCase();
  // Feed configuration accepts only ordinary public HTTPS hostnames, not
  // literal IPs, loopback, metadata, private local names, or credentials.
  if(u.protocol!=="https:"||u.username||u.password||u.port||!host.includes(".")||
    /^\d+(?:\.\d+)+$/.test(host)||host.includes(":")||host==="localhost"||host.endsWith(".local")||
    host.endsWith(".localhost")||host.endsWith(".internal")||host==="metadata.google.internal"||
    [...u.searchParams.keys()].some(k=>badKeys.test(k)))return null;
  u.hash="";
  if(removeTracking){for(const k of [...u.searchParams.keys()])if(/^utm_/i.test(k)||/^(fbclid|gclid|mc_cid|mc_eid)$/i.test(k))u.searchParams.delete(k);}
  return u.href;
 }catch{return null}
}
export function parseDiscoveryRouting(raw:unknown):DiscoveryRouting{
 if(!object(raw))throw Error("Routing must be a versioned object");
 exactKeys(raw,["version","niche","topicFilters","excludedTopics","sourceFamilies"]);
 if(raw.version!==1)throw Error("Unsupported discovery routing version");
 const niche=boundedText(raw.niche,"Niche",150);
 const topicFilters=topics(raw.topicFilters,"Topic filters",true);
 const excludedTopics=topics(raw.excludedTopics,"Excluded topics");
 if(!Array.isArray(raw.sourceFamilies)||raw.sourceFamilies.length<1||raw.sourceFamilies.length>6)throw Error("Configure 1–6 source families");
 const seenFeeds=new Set<string>();const seenLabels=new Set<string>();
 const sourceFamilies=raw.sourceFamilies.map((v):SourceFamily=>{
  if(!object(v))throw Error("Invalid source family");
  exactKeys(v,["label","stage","feedUrls"]);
  const label=boundedText(v.label,"Source family label",80);
  if(seenLabels.has(label.toLowerCase()))throw Error("Source family names must be unique");seenLabels.add(label.toLowerCase());
  if(v.stage!=="primary"&&v.stage!=="fallback")throw Error("Choose primary or fallback");
  if(!Array.isArray(v.feedUrls)||!v.feedUrls.length||v.feedUrls.length>5)throw Error("Each source family needs 1–5 feeds");
  const feedUrls=v.feedUrls.map(x=>{
   const url=safeDiscoveryUrl(x);
   if(!url||seenFeeds.has(url))throw Error("Feeds must be distinct public HTTPS URLs without credentials");
   seenFeeds.add(url);return url;
  });
  return {label,stage:v.stage,feedUrls};
 });
 if(!sourceFamilies.some(f=>f.stage==="primary"))throw Error("At least one primary source family required");
 if(seenFeeds.size>10)throw Error("At most 10 total feeds per brand");
 return {version:1,niche,topicFilters,excludedTopics,sourceFamilies};
}
export function parseDiscoverySettings(raw:unknown):{enabled:boolean;dailyLimit:number;routing:DiscoveryRouting}{
 if(!object(raw))throw Error("Invalid discovery settings");exactKeys(raw,["enabled","dailyLimit","routing"]);
 if(typeof raw.enabled!=="boolean"||!Number.isInteger(raw.dailyLimit)||Number(raw.dailyLimit)<1||Number(raw.dailyLimit)>10)
  throw Error("Choose whether discovery is enabled and a 1–10 candidate limit");
 return {enabled:raw.enabled,dailyLimit:Number(raw.dailyLimit),routing:parseDiscoveryRouting(raw.routing)};
}
