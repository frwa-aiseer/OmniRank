import { describe, expect, it } from "vitest";
import { readApprovedManualDraft, reserveSyntheticDispatch, reconcileSyntheticReceipt, reviewContentDigest, safeSocialProfileUrl, type SocialReviewRow, type SocialAccountRow, type DispatchIdentity } from "./social-review-safety.ts";
const post:SocialReviewRow={id:"post",organization_id:"org",brand_id:"brand",platform:"linkedin",title:"Draft",body:"Verified factual draft",hashtags:["#power"],status:"approved",review_revision:2,approved_revision:2,approved_account_id:"account",approved_account_handle:"Fictional account",approved_account_profile_url:"https://www.linkedin.com/company/example/",approved_by:"reviewer",approved_at:"2026-12-27T00:00:00Z"};
const account:SocialAccountRow={id:"account",organization_id:"org",brand_id:"brand",status:"active",type:"custom_webhook",config:{category:"social_account",platform:"linkedin",accountHandle:"Fictional account",profileUrl:"https://www.linkedin.com/company/example/",webhookUrl:"https://example.test/not-a-capability"}};
const identity:DispatchIdentity={organization_id:"org",brand_id:"brand",outputId:"post",accountId:"account",platform:"linkedin",providerId:"fixture-provider",revision:2,contentDigest:reviewContentDigest(post)};
const attestation={verified:true as const,providerId:"fixture-provider"};
describe("sealed social review and receipt protocol",()=>{
  it("returns manual-ready exact content and never marks published",()=>{
    const ready=readApprovedManualDraft(post,account,2);
    expect(ready).toMatchObject({published:false,mode:"manual_ready",revision:2,accountHandle:"Fictional account",text:"Verified factual draft\n#power"});
    expect(JSON.stringify(ready)).not.toContain("not-a-capability");
  });
  it.each([{...post,approved_revision:1},{...post,review_revision:3},{...post,status:"draft"},{...post,approved_by:null},{...post,approved_account_id:"wrong"}])("rejects stale or missing approval",draft=>expect(()=>readApprovedManualDraft(draft,account,2)).toThrow());
  it.each([{...account,brand_id:"other"},{...account,organization_id:"other"},{...account,status:"disabled"},{...account,config:{...account.config as object,platform:"x"}},{...account,config:{...account.config as object,accountHandle:"Changed"}},{...account,config:{...account.config as object,profileUrl:"https://www.linkedin.com/company/changed"}}])("rejects changed/cross-scope account",a=>expect(()=>readApprovedManualDraft(post,a,2)).toThrow());
  it("rejects unsafe profile URLs even when input is preexisting",()=>{
    expect(safeSocialProfileUrl("https://www.linkedin.com.evil.test/company/a","linkedin")).toBe("");
    expect(safeSocialProfileUrl("javascript:alert(1)","linkedin")).toBe("");
    expect(safeSocialProfileUrl("https://www.linkedin.com:8080/company/a","linkedin")).toBe("");
    expect(safeSocialProfileUrl("https://x.com/user","linkedin")).toBe("");
  });
  it("default-off provider gate and exact revision/content digest",()=>{
    expect(()=>reserveSyntheticDispatch(identity,false,true)).toThrow();
    expect(()=>reserveSyntheticDispatch(identity,true,false)).toThrow();
    const a=reserveSyntheticDispatch(identity,true,true),b=reserveSyntheticDispatch(identity,true,true);
    expect(a.key).toBe(b.key);
    expect(reserveSyntheticDispatch({...identity,revision:3},true,true).key).not.toBe(a.key);
    expect(reviewContentDigest({...post,body:"changed"})).not.toBe(identity.contentDigest);
  });
  it("HTTP 200, fabricated receipt, profile URL and mismatched receipt never confirm; ambiguous retries blocked",()=>{
    const job=reserveSyntheticDispatch(identity,true,true);
    const valid={provider:"fixture-provider",key:job.key,accountId:"account",platform:"linkedin",contentDigest:identity.contentDigest,postId:"remote-post",postUrl:"https://www.linkedin.com/feed/update/urn:li:activity:123"};
    for(const r of [{status:200},{...valid,accountId:"other"},{...valid,postUrl:"https://www.linkedin.com/company/example/"},{...valid,contentDigest:"wrong"}]){
      const unknown=reconcileSyntheticReceipt(job,r,attestation);
      expect(unknown.state).toBe("delivery_unknown");
      expect(()=>reserveSyntheticDispatch(identity,true,true,unknown)).toThrow();
    }
    expect(reconcileSyntheticReceipt(job,{...valid,providerVerified:true}).state).toBe("delivery_unknown");
    const unknown=reconcileSyntheticReceipt(job,{status:200});
    const confirmed=reconcileSyntheticReceipt(unknown,valid,attestation);
    expect(confirmed.state).toBe("confirmed");
    expect(reconcileSyntheticReceipt(confirmed,{})).toEqual(confirmed);
    expect(()=>reserveSyntheticDispatch({...identity,revision:3},true,true,confirmed)).toThrow();
  });
});
