import { afterEach, describe, expect, it, vi } from "vitest";
import { workflowV3Router } from "../routes/workflow-v3.ts";
const {auth,dbFactory}=vi.hoisted(()=>({auth:vi.fn(),dbFactory:vi.fn()}));
vi.mock("../routes/v3-auth-helper.ts",async importOriginal=>({
  ...await importOriginal<typeof import("../routes/v3-auth-helper.ts")>(),
  resolveBrandRouteAuth:auth,createScopedUserSupabaseClient:dbFactory,
}));
const scope={organization_id:"org",brand_id:"brand"};
const post={...scope,id:"output",platform:"linkedin",title:"Draft",body:"Draft",hashtags:[],status:"approved",review_revision:2,approved_revision:2,approved_account_id:"account",approved_account_handle:"Fixture",approved_account_profile_url:"https://linkedin.com/company/fixture",approved_by:"reviewer",approved_at:"2026-12-27T00:00:00Z"};
const account={...scope,id:"account",status:"active",type:"custom_webhook",config:{category:"social_account",platform:"linkedin",accountHandle:"Fixture",profileUrl:"https://linkedin.com/company/fixture"}};
function allow(isDemo=false){auth.mockResolvedValue({allowed:true,status:200,isDemo,organizationId:"org",userId:"reviewer",token:"synthetic"});}
async function invoke(path:string,method:"post"|"patch"|"delete",body:unknown) {
  const layer=(workflowV3Router as any).stack.find((x:any)=>x.route?.path===path&&x.route.methods[method]);
  if(!layer)throw Error("Missing actual route "+path);
  let status=200;let output:any;
  const res={status:(code:number)=>{status=code;return res;},json:(v:any)=>{output=v;return res;}};
  await layer.route.stack[0].handle({params:{brandId:"brand",outputId:"output",accountId:"account"},body},res);
  return {status,output};
}
afterEach(()=>{vi.unstubAllGlobals();vi.resetAllMocks();});
describe("actual social review HTTP handlers with isolated auth and RPC fixtures",()=>{
  it.each([true,false])("never dispatches a generic webhook or reports published, demo=%s",async demo=>{
    allow(demo); const remote=vi.fn();vi.stubGlobal("fetch",remote);
    const r=await invoke("/social/:brandId/:outputId/publish","post",{accountId:"wrong"});
    expect(r.status).toBe(409);expect(r.output.published).toBe(false);
    expect(remote).not.toHaveBeenCalled();expect(dbFactory).not.toHaveBeenCalled();
  });
  it("uses scoped approval RPC and passes exact account/revision and displayed account data",async()=>{
    allow();const rpc=vi.fn().mockResolvedValue({data:post,error:null});dbFactory.mockReturnValue({rpc});
    const r=await invoke("/social/:brandId/:outputId/approve","post",{accountId:"account",expectedRevision:2,platform:"linkedin",accountHandle:"Fixture",profileUrl:account.config.profileUrl});
    expect(r.output).toMatchObject({published:false,output:post});
    expect(auth).toHaveBeenCalledWith(expect.anything(),"brand",["strategist","reviewer"]);
    expect(rpc).toHaveBeenCalledWith("approve_social_draft",{p_brand_id:"brand",p_output_id:"output",p_account_id:"account",p_expected_revision:2,p_expected_platform:"linkedin",p_expected_handle:"Fixture",p_expected_profile_url:account.config.profileUrl});
  });
  it("rejects forged published status via ordinary PATCH and missing exact approval",async()=>{
    allow();
    expect((await invoke("/social/:brandId/:outputId","patch",{status:"published",body:"draft",expectedRevision:2})).status).toBe(400);
    expect((await invoke("/social/:brandId/:outputId/approve","post",{accountId:"account"})).status).toBe(400);
    expect(dbFactory).not.toHaveBeenCalled();
  });
  it("only returns manual-ready after coherent approved read; rejects stale scope and role",async()=>{
    allow();const rpc=vi.fn().mockResolvedValue({data:{post,account},error:null});dbFactory.mockReturnValue({rpc});
    expect((await invoke("/social/:brandId/:outputId/prepare-manual","post",{accountId:"account",expectedRevision:2})).output).toMatchObject({published:false,mode:"manual_ready"});
    rpc.mockResolvedValue({data:{post:{...post,review_revision:3},account},error:null});
    expect((await invoke("/social/:brandId/:outputId/prepare-manual","post",{accountId:"account",expectedRevision:2})).status).toBe(409);
    rpc.mockResolvedValue({data:null,error:{message:"Forbidden: social draft preparation"}});
    expect((await invoke("/social/:brandId/:outputId/prepare-manual","post",{accountId:"account",expectedRevision:2})).status).toBe(403);
  });
  it("disconnect disables exact brand account without deleting immutable receipt history",async()=>{
    allow();
    const chain={update:vi.fn(),eq:vi.fn(),select:vi.fn(),maybeSingle:vi.fn()};
    chain.update.mockReturnValue(chain);chain.eq.mockReturnValue(chain);chain.select.mockReturnValue(chain);
    chain.maybeSingle.mockResolvedValue({data:{id:"account"},error:null});
    const from=vi.fn().mockReturnValue(chain);dbFactory.mockReturnValue({from});
    const r=await invoke("/social-accounts/:brandId/:accountId","delete",{});
    expect(r).toMatchObject({status:200,output:{deleted:true}});expect(from).toHaveBeenCalledWith("integrations");
    expect(chain.update).toHaveBeenCalledWith({status:"disabled",updated_at:expect.any(String)});
    expect(chain.eq.mock.calls).toEqual([["id","account"],["brand_id","brand"],["organization_id","org"],["type","custom_webhook"],["config->>category","social_account"]]);
    chain.maybeSingle.mockResolvedValue({data:null,error:null});
    expect((await invoke("/social-accounts/:brandId/:accountId","delete",{})).status).toBe(404);
  });
});
