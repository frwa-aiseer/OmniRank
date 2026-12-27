import {describe,expect,it,vi} from "vitest";
import {SupabaseDispatchLedger,TrustedSocialDispatcher,type DispatchLedger,type DispatchScope,type LedgerEntry,type ProviderReceipt,type TrustedSocialProvider} from "./social-dispatch-ledger.ts";
const scope:DispatchScope={organizationId:"org",brandId:"brand",outputId:"draft",accountId:"acct",revision:3,platform:"linkedin",accountHandle:"Test",profileUrl:"https://linkedin.com/company/test"};
const base:LedgerEntry={id:"dispatch-key",organization_id:"org",brand_id:"brand",output_id:"draft",account_id:"acct",revision:3,platform:"linkedin",provider_id:"synthetic",provider_account_id:"remote-123",content_digest:"a".repeat(64),content_snapshot:{title:"Fixture",body:"Example",hashtags:[],platform:"linkedin",accountHandle:"Test",profileUrl:scope.profileUrl},state:"claimed",provider_post_id:null,provider_post_url:null};
const receipt:ProviderReceipt={providerId:"synthetic",providerAccountId:"remote-123",idempotencyKey:base.id,platform:"linkedin",contentDigest:base.content_digest,postId:"verified-123",postUrl:"https://linkedin.com/posts/fixture"};
function fixture(){
 let persisted:LedgerEntry|undefined;
 const ledger:DispatchLedger={
   claim:vi.fn(async()=>{if(persisted)return {claimed:false,entry:{...persisted}};persisted={...base};return {claimed:true,entry:{...persisted}};}),
   record:vi.fn(async(e,r)=>{if(!persisted||e.id!==persisted.id)throw Error("bad key");
     persisted=persisted.state==="confirmed"?persisted:r?{...persisted,state:"confirmed",provider_post_id:r.postId,provider_post_url:r.postUrl}:{...persisted,state:"delivery_unknown"};return {...persisted};}),
 };
 const provider:TrustedSocialProvider={
   id:"synthetic",verifyAccount:vi.fn(async()=>({providerAccountId:"remote-123",platform:"linkedin" as const,accountHandle:"Test",profileUrl:scope.profileUrl})),
   submit:vi.fn(async()=>{}),lookupVerifiedReceipt:vi.fn(async()=>null),
 };
 const map=new Map([[provider.id,provider]]);
 return {ledger,provider,map};
}
describe("trusted provider delivery ledger",()=>{
 it("default off and rejects unregistered providers without any I/O",async()=>{
  const {ledger,provider,map}=fixture();
  await expect(new TrustedSocialDispatcher(ledger,map).run(scope,provider.id)).rejects.toThrow("disabled");
  await expect(new TrustedSocialDispatcher(ledger,map,true).run(scope,"generic_webhook")).rejects.toThrow("disabled");
  expect(provider.verifyAccount).not.toHaveBeenCalled();expect(ledger.claim).not.toHaveBeenCalled();
 });
 it("unverified account prevents claim and submit",async()=>{
  const {ledger,provider,map}=fixture();vi.mocked(provider.verifyAccount).mockResolvedValue(null);
  await expect(new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).rejects.toThrow("does not match");
  expect(ledger.claim).not.toHaveBeenCalled();expect(provider.submit).not.toHaveBeenCalled();
 });
 it("manual-only profile without a verified URL cannot enable dispatch",async()=>{
  const {ledger,provider,map}=fixture();
  vi.mocked(provider.verifyAccount).mockResolvedValue({providerAccountId:"remote-123",platform:"linkedin",accountHandle:"Test",profileUrl:""});
  await expect(new TrustedSocialDispatcher(ledger,map,true).run({...scope,profileUrl:""},provider.id)).rejects.toThrow("does not match");
  expect(ledger.claim).not.toHaveBeenCalled();expect(provider.submit).not.toHaveBeenCalled();
 });
 it("parallel attempts share one claim; both reconcile without resending",async()=>{
  const {ledger,provider,map}=fixture();
  vi.mocked(provider.lookupVerifiedReceipt).mockResolvedValue(receipt);
  const dispatcher=new TrustedSocialDispatcher(ledger,map,true);
  const results=await Promise.all([dispatcher.run(scope,provider.id),dispatcher.run(scope,provider.id)]);
  expect(results.every(r=>r.published&&r.dispatchId===base.id)).toBe(true);expect(provider.submit).toHaveBeenCalledTimes(1);
 });
 it("durable claim error prevents all external side effects",async()=>{
  const {ledger,provider,map}=fixture();vi.mocked(ledger.claim).mockRejectedValue(Error("offline"));
  await expect(new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).rejects.toThrow("offline");
  expect(provider.submit).not.toHaveBeenCalled();expect(provider.lookupVerifiedReceipt).not.toHaveBeenCalled();
 });
 it("rejects a foreign returned ledger snapshot",async()=>{
  const {ledger,provider,map}=fixture();vi.mocked(ledger.claim).mockResolvedValue({claimed:true,entry:{...base,brand_id:"foreign"}});
  await expect(new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).rejects.toThrow("scope");
  expect(provider.submit).not.toHaveBeenCalled();
 });
 it("HTTP transport success is UNKNOWN; restart reconciles without a duplicate submit",async()=>{
  const {ledger,provider,map}=fixture();
  expect(await new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).toEqual({published:false,state:"delivery_unknown",dispatchId:base.id});
  expect(provider.submit).toHaveBeenCalledTimes(1);
  vi.mocked(provider.lookupVerifiedReceipt).mockResolvedValue(receipt);
  expect(await new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).toEqual({published:true,state:"confirmed",dispatchId:base.id});
  expect(provider.submit).toHaveBeenCalledTimes(1);
  expect(await new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).toMatchObject({published:true,state:"confirmed"});
  expect(provider.lookupVerifiedReceipt).toHaveBeenCalledTimes(2);
 });
 it("timeout from submit never triggers a retry and can reconcile the sent post",async()=>{
  const {ledger,provider,map}=fixture();vi.mocked(provider.submit).mockRejectedValue(Error("lost reply"));
  vi.mocked(provider.lookupVerifiedReceipt).mockResolvedValue(receipt);
  expect(await new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).toMatchObject({published:true});
  await new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id);
  expect(provider.submit).toHaveBeenCalledTimes(1);
 });
 it.each([{...receipt,providerId:"other"},{...receipt,providerAccountId:"other"},{...receipt,idempotencyKey:"other"},{...receipt,contentDigest:"different"},{...receipt,platform:"x" as const},{...receipt,postUrl:"https://linkedin.com/company/test"},{...receipt,postUrl:"https://linkedin.com.evil.test/posts/fixture"},{...receipt,postId:""}])("mismatched receipt remains unknown: %j",async candidate=>{
  const {ledger,provider,map}=fixture();vi.mocked(provider.lookupVerifiedReceipt).mockResolvedValue(candidate);
  expect(await new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).toMatchObject({published:false,state:"delivery_unknown"});
  expect(ledger.record).toHaveBeenCalledWith(base,null);
 });
 it("durable receipt failure never reports confirmed and does not resend on restarting",async()=>{
  const {ledger,provider,map}=fixture();vi.mocked(provider.lookupVerifiedReceipt).mockResolvedValue(receipt);
  vi.mocked(ledger.record).mockRejectedValueOnce(Error("database lost"));
  await expect(new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).rejects.toThrow("database lost");
  expect(await new TrustedSocialDispatcher(ledger,map,true).run(scope,provider.id)).toMatchObject({published:true,state:"confirmed"});
  expect(provider.submit).toHaveBeenCalledTimes(1);
 });
 it("RPC transport mapping binds exact scope and rejects false database confirmation",async()=>{
  const rpc=vi.fn().mockResolvedValueOnce({data:{claimed:true,entry:base},error:null}).mockResolvedValueOnce({data:{...base,state:"delivery_unknown"},error:null});
  const ledger=new SupabaseDispatchLedger({rpc});
  expect(await ledger.claim(scope,"synthetic","remote-123")).toMatchObject({claimed:true,entry:base});
  expect(rpc).toHaveBeenCalledWith("claim_social_dispatch",{p_organization_id:"org",p_brand_id:"brand",p_output_id:"draft",p_account_id:"acct",p_expected_revision:3,p_provider_id:"synthetic",p_provider_account_id:"remote-123",p_platform:"linkedin",p_handle:"Test",p_profile_url:scope.profileUrl});
  await expect(ledger.record(base,receipt)).rejects.toThrow("could not be recorded");
 });
});
