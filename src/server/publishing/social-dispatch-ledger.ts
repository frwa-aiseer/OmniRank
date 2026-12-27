import { SocialReviewError, safeSocialProfileUrl, type SocialPlatform } from "./social-review-safety.ts";

// No provider is registered or enabled by this module. Only a trusted background
// entry point may construct the dispatcher, with explicit real-provider permission.
export type DispatchScope = {
  organizationId:string; brandId:string; outputId:string; accountId:string;
  revision:number; platform:SocialPlatform; accountHandle:string; profileUrl:string;
};
type VerifiedProviderAccount = {providerAccountId:string;platform:SocialPlatform;accountHandle:string;profileUrl:string};
export type LedgerEntry = {
  id:string;output_id:string;organization_id:string;brand_id:string;account_id:string;
  provider_id:string;provider_account_id:string;platform:SocialPlatform;revision:number;
  content_digest:string;content_snapshot:{title:string;body:string;hashtags:unknown;platform:SocialPlatform;accountHandle:string;profileUrl:string};
  state:"claimed"|"delivery_unknown"|"confirmed";provider_post_id:string|null;provider_post_url:string|null;
};
export type ProviderReceipt = {
  providerId:string;providerAccountId:string;idempotencyKey:string;platform:SocialPlatform;
  contentDigest:string;postId:string;postUrl:string;
};
export interface TrustedSocialProvider {
  readonly id:string;
  // Implementations must obtain the exact provider-owned identity independently of
  // editable user metadata. A transport URL or ordinary HTTP 200 is not capability.
  verifyAccount(scope:DispatchScope):Promise<VerifiedProviderAccount|null>;
  // Submit at most once with the immutable ledger ID as provider idempotency key.
  // This method's response is intentionally not treated as a publication receipt.
  submit(entry:Readonly<LedgerEntry>):Promise<void>;
  // Must independently retrieve/verify the actual remote post, author/account,
  // key and content. Unknown or unverifiable result is null; never synthesize it.
  lookupVerifiedReceipt(entry:Readonly<LedgerEntry>):Promise<ProviderReceipt|null>;
}
interface RpcClient {
  rpc(name:string,args:Record<string,unknown>):PromiseLike<{data:unknown;error:{message:string}|null}>;
}
export interface DispatchLedger {
  claim(scope:DispatchScope,providerId:string,providerAccountId:string):Promise<{claimed:boolean;entry:LedgerEntry}>;
  record(entry:LedgerEntry,receipt:ProviderReceipt|null):Promise<LedgerEntry>;
}
function isEntry(v:unknown):v is LedgerEntry {
  const x=v as Partial<LedgerEntry>|null;
  return !!x&&typeof x.id==="string"&&!!x.id&&typeof x.output_id==="string"&&
    typeof x.organization_id==="string"&&typeof x.brand_id==="string"&&typeof x.account_id==="string"&&
    typeof x.provider_id==="string"&&typeof x.provider_account_id==="string"&&
    Number.isInteger(x.revision)&&typeof x.content_digest==="string"&&/^[a-f0-9]{64}$/.test(x.content_digest)&&
    !!x.content_snapshot&&typeof x.content_snapshot.body==="string"&&
    ["claimed","delivery_unknown","confirmed"].includes(x.state??"");
}
export class SupabaseDispatchLedger implements DispatchLedger {
  constructor(private readonly trustedServerClient:RpcClient){}
  async claim(s:DispatchScope,providerId:string,providerAccountId:string) {
    const {data,error}=await this.trustedServerClient.rpc("claim_social_dispatch",{
      p_organization_id:s.organizationId,p_brand_id:s.brandId,p_output_id:s.outputId,p_account_id:s.accountId,
      p_expected_revision:s.revision,p_provider_id:providerId,p_provider_account_id:providerAccountId,
      p_platform:s.platform,p_handle:s.accountHandle,p_profile_url:s.profileUrl,
    });
    if(error)throw new SocialReviewError("Dispatch could not be securely claimed");
    const r=data as {claimed?:unknown;entry?:unknown}|null;
    if(typeof r?.claimed!=="boolean"||!isEntry(r.entry))throw new SocialReviewError("Invalid durable claim response");
    return {claimed:r.claimed,entry:r.entry};
  }
  async record(entry:LedgerEntry,receipt:ProviderReceipt|null){
    const {data,error}=await this.trustedServerClient.rpc("record_social_dispatch_receipt",{
      p_organization_id:entry.organization_id,p_brand_id:entry.brand_id,p_dispatch_id:entry.id,
      p_provider_id:entry.provider_id,p_provider_account_id:entry.provider_account_id,
      p_content_digest:entry.content_digest,p_post_id:receipt?.postId??null,p_post_url:receipt?.postUrl??null,
    });
    if(error||!isEntry(data)||data.id!==entry.id||data.output_id!==entry.output_id||
      data.organization_id!==entry.organization_id||data.brand_id!==entry.brand_id||
      data.account_id!==entry.account_id||data.provider_id!==entry.provider_id||
      data.provider_account_id!==entry.provider_account_id||data.content_digest!==entry.content_digest||
      data.platform!==entry.platform||data.revision!==entry.revision||
      (receipt&&(data.state!=="confirmed"||data.provider_post_id!==receipt.postId||data.provider_post_url!==receipt.postUrl)))
      throw new SocialReviewError("Durable provider receipt could not be recorded");
    return data;
  }
}

const platformPostPath:Record<SocialPlatform,RegExp>={
  linkedin:/^\/(feed\/update\/|posts\/)[^/?#]+/,
  x:/^\/[^/?#]+\/status\/[^/?#]+/,
  facebook:/^\/(?:[^/?#]+\/posts\/[^/?#]+|permalink\.php$)/,
  instagram:/^\/(p|reel)\/[^/?#]+/,
};
function validateReceipt(receipt:ProviderReceipt|null,entry:LedgerEntry):ProviderReceipt|null{
  if(!receipt||receipt.providerId!==entry.provider_id||receipt.providerAccountId!==entry.provider_account_id||
    receipt.idempotencyKey!==entry.id||receipt.platform!==entry.platform||receipt.contentDigest!==entry.content_digest||
    typeof receipt.postId!=="string"||!receipt.postId.trim()||receipt.postId.length>250||typeof receipt.postUrl!=="string"||
    receipt.postUrl.length>2048)return null;
  const url=safeSocialProfileUrl(receipt.postUrl,entry.platform);
  if(!url||!platformPostPath[entry.platform]?.test(new URL(url).pathname))return null;
  if(entry.platform==="facebook"&&new URL(url).pathname==="/permalink.php"&&!new URL(url).searchParams.has("story_fbid"))return null;
  return {...receipt,postUrl:url};
}
function matchesVerifiedAccount(scope:DispatchScope,a:VerifiedProviderAccount|null):a is VerifiedProviderAccount {
  return !!a&&typeof a.providerAccountId==="string"&&!!a.providerAccountId.trim()&&
    a.platform===scope.platform&&a.accountHandle===scope.accountHandle&&a.profileUrl===scope.profileUrl&&
    Boolean(safeSocialProfileUrl(scope.profileUrl,scope.platform));
}
function matchesClaim(scope:DispatchScope,entry:LedgerEntry,providerId:string,remoteAccount:string){
  return entry.organization_id===scope.organizationId&&entry.brand_id===scope.brandId&&entry.output_id===scope.outputId&&
    entry.account_id===scope.accountId&&entry.revision===scope.revision&&entry.platform===scope.platform&&
    entry.provider_id===providerId&&entry.provider_account_id===remoteAccount&&
    entry.content_snapshot.platform===scope.platform&&entry.content_snapshot.accountHandle===scope.accountHandle&&
    entry.content_snapshot.profileUrl===scope.profileUrl;
}
export class TrustedSocialDispatcher {
  constructor(private readonly ledger:DispatchLedger,private readonly providers:ReadonlyMap<string,TrustedSocialProvider>,
    private readonly enabled=false){}
  async run(scope:DispatchScope,providerId:string):Promise<{published:boolean;state:LedgerEntry["state"];dispatchId:string}>{
    const provider=this.enabled?this.providers.get(providerId):undefined;
    if(!provider||provider.id!==providerId)throw new SocialReviewError("Automatic dispatch remains disabled without a verified provider");
    const account=await provider.verifyAccount(scope);
    if(!matchesVerifiedAccount(scope,account))throw new SocialReviewError("Verified provider account does not match the approved account");
    const {claimed,entry}=await this.ledger.claim(scope,providerId,account.providerAccountId);
    if(!matchesClaim(scope,entry,providerId,account.providerAccountId)||(!claimed&&entry.state==="confirmed"&&(!entry.provider_post_id||!entry.provider_post_url)))
      throw new SocialReviewError("Durable dispatch does not match exact reviewed scope");
    if(entry.state==="confirmed")return {published:true,state:"confirmed",dispatchId:entry.id};
    if(claimed&&entry.state!=="claimed")throw new SocialReviewError("Invalid new claim state");
    if(claimed){
      // Once a claim is durable, a timeout or process loss must never cause
      // another submit. Even a reported error may have followed remote delivery.
      try{await provider.submit(entry);}catch{/* independently reconcile below */}
    }
    let receipt:ProviderReceipt|null=null;
    try{receipt=validateReceipt(await provider.lookupVerifiedReceipt(entry),entry);}catch{/* unknown */}
    const recorded=await this.ledger.record(entry,receipt);
    return {published:recorded.state==="confirmed",state:recorded.state,dispatchId:entry.id};
  }
}
