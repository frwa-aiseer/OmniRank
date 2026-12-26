import { createHash } from "node:crypto";

export type SocialPlatform = "linkedin"|"x"|"facebook"|"instagram";
type Scope = { organization_id: string; brand_id: string };
export type SocialReviewRow = Scope & {
  id:string; platform:string; title:string; body:string; hashtags:unknown;
  status:string; review_revision:number; approved_revision:number|null;
  approved_account_id:string|null; approved_account_handle:string|null;
  approved_account_profile_url:string|null; approved_by:string|null; approved_at:string|null;
};
export type SocialAccountRow = Scope & {
  id:string; status:string; type:string; config:unknown;
};
const allowedHosts:Record<SocialPlatform,string[]> = {
  linkedin:["linkedin.com","www.linkedin.com"],
  x:["x.com","www.x.com","twitter.com","www.twitter.com"],
  facebook:["facebook.com","www.facebook.com","m.facebook.com"],
  instagram:["instagram.com","www.instagram.com"],
};
export class SocialReviewError extends Error {
  constructor(message:string,public status=409){super(message);}
}
export function safeSocialProfileUrl(raw:unknown,platform:string):string {
  if(typeof raw!=="string"||!raw)return "";
  try {
    const u=new URL(raw);
    return u.protocol==="https:"&&!u.port&&!u.username&&!u.password&&allowedHosts[platform as SocialPlatform]?.includes(u.hostname)&&u.pathname!=="/" ? u.href : "";
  } catch { return ""; }
}
export function readApprovedManualDraft(post:SocialReviewRow,account:SocialAccountRow,expectedRevision:number) {
  if (post.organization_id!==account.organization_id||post.brand_id!==account.brand_id||
      account.type!=="custom_webhook"||account.status!=="active") throw new SocialReviewError("Approved account is no longer available");
  const c=account.config && typeof account.config==="object"?account.config as Record<string,unknown>:{};
  if(c.category!=="social_account"||c.platform!==post.platform||!allowedHosts[post.platform as SocialPlatform]||
      post.approved_account_id!==account.id||post.approved_account_handle!==c.accountHandle||
      (post.approved_account_profile_url??"")!==(c.profileUrl??""))
    throw new SocialReviewError("Account/platform changed; approve this exact draft again");
  if(post.status!=="approved"||!post.approved_by||!post.approved_at||!Number.isFinite(Date.parse(post.approved_at))||
      post.approved_revision!==post.review_revision||post.review_revision!==expectedRevision||!post.body.trim())
    throw new SocialReviewError("Draft approval missing or stale; review and approve again");
  return {published:false as const,mode:"manual_ready" as const,accountHandle:post.approved_account_handle,
    profileUrl:safeSocialProfileUrl(c.profileUrl,post.platform),revision:post.review_revision,
    text:[post.body,Array.isArray(post.hashtags)?post.hashtags.filter(x=>typeof x==="string").join(" "):""].filter(Boolean).join("\n"),
    message:"Approved draft ready for manual use. Nothing has been posted."};
}

// Future dispatch protocol, not exposed by routes and never calls a provider.
// A production adapter must prove provider capabilities and persist/claim the key atomically.
export type DispatchIdentity = Scope & { outputId:string; accountId:string; platform:SocialPlatform; providerId:string; revision:number; contentDigest:string };
type DispatchState = "reserved"|"delivery_unknown"|"confirmed";
export type DispatchRecord = {identity:DispatchIdentity; key:string; state:DispatchState; receipt?:VerifiedReceipt};
export type VerifiedReceipt = { provider:string; key:string; accountId:string; platform:SocialPlatform; contentDigest:string; postId:string; postUrl:string };
const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function reviewContentDigest(post:Pick<SocialReviewRow,"title"|"body"|"hashtags"|"platform">){return hash([post.title,post.body,post.hashtags,post.platform]);}
export function reserveSyntheticDispatch(identity:DispatchIdentity, capabilityVerified:boolean, approvalExact:boolean, previous?:DispatchRecord):DispatchRecord{
  if(!capabilityVerified||!approvalExact)throw new SocialReviewError("Automatic provider dispatch is not authorized or verified");
  if(!identity.organization_id||!identity.brand_id||!identity.outputId||!identity.accountId||!identity.providerId||!allowedHosts[identity.platform]||!Number.isInteger(identity.revision)||identity.revision<1||!/^[a-f0-9]{64}$/.test(identity.contentDigest))throw new SocialReviewError("Invalid dispatch identity");
  // Block new revision as well when a prior send is reserved/ambiguous/confirmed:
  // the caller must reconcile previous external effects, never silently create another.
  if(previous)throw new SocialReviewError("Prior dispatch exists; reconcile before any new delivery");
  const key=hash(["social-dispatch.v1",identity.organization_id,identity.brand_id,identity.outputId,identity.accountId,identity.platform,identity.providerId,identity.revision,identity.contentDigest]);
  return {identity,key,state:"reserved"};
}
export function reconcileSyntheticReceipt(record:DispatchRecord, receipt:unknown, adapterAttestation?:{verified:true;providerId:string}):DispatchRecord {
  if(record.state==="confirmed")return record;
  const r=receipt && typeof receipt==="object"?receipt as Partial<VerifiedReceipt>:{};
  // HTTP 200, arbitrary submitted URL, provider profile or mismatched receipt cannot prove publication.
  const url=safeSocialProfileUrl(r.postUrl,record.identity.platform);
  const path=url?new URL(url).pathname:"";
  const postPath:Record<SocialPlatform,RegExp>={
    linkedin:/^\/(feed\/update\/|posts\/)/,
    x:/^\/[^/]+\/status\/[^/]+/,
    facebook:/^\/(?:[^/]+\/posts\/|permalink\.php)/,
    instagram:/^\/(p|reel)\/[^/]+/,
  };
  if(adapterAttestation?.verified!==true||adapterAttestation.providerId!==record.identity.providerId||r.provider!==record.identity.providerId||typeof r.postId!=="string"||!r.postId.trim()||
      r.key!==record.key||r.accountId!==record.identity.accountId||r.platform!==record.identity.platform||
      r.contentDigest!==record.identity.contentDigest||!url||!postPath[record.identity.platform].test(path))
    return {...record,state:"delivery_unknown"};
  return {...record,state:"confirmed",receipt:{...r,postUrl:url} as VerifiedReceipt};
}
