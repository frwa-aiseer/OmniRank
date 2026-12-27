// Synthetic local browser test; this is not an authenticated hosted acceptance.
import {useEffect,useState} from "react";
import {createRoot} from "react-dom/client";
import {SocialDraftReviewCard,type SocialOutputRow,type SocialAccount} from "../../src/components/views/SocialDraftReviewCard.tsx";
const base:SocialOutputRow={id:"draft",brand_id:"synthetic-brand",platform:"linkedin",title:"Fixture",body:"Example",hashtags:[],status:"approved",review_revision:1,approved_revision:1,approved_account_id:"synthetic-acct",approved_account_handle:"Example",approved_account_profile_url:"https://linkedin.com/company/example",approved_at:"2026-12-27",approved_by:"fixture"};
const target:SocialAccount={id:"synthetic-acct",brandId:"synthetic-brand",platform:"linkedin",accountHandle:"Example",profileUrl:"https://linkedin.com/company/example",postingMode:"profile_linked",status:"active"};
const get=(s:string)=>document.querySelector(s) as HTMLElement|null;
const check=(ok:unknown,name:string)=>{if(!ok)throw new Error(name);checks.push(name);};
const checks:string[]=[];
function Fixture(){
 const [draft,setDraft]=useState(base);
 useEffect(()=>{
  const delay=()=>new Promise(r=>setTimeout(r,30));
  async function run(){
   try{
    await delay();
    const select=get('select[aria-label="Target account"]') as HTMLSelectElement;
    check(select,"target available");select.value=target.id;select.dispatchEvent(new Event("change",{bubbles:true}));
    await delay();
    const prep=[...document.querySelectorAll("button")].find(x=>x.textContent==="Prepare manual draft") as HTMLButtonElement;
    check(prep&&!prep.disabled,"approved manual prepare enabled");prep.click();await delay();
    check(get('textarea[aria-label="Prepared manual draft"]'),"prepared content rendered");
    setDraft({...base,dispatch_state:"claimed"});await delay();
    check(!get('textarea[aria-label="Prepared manual draft"]'),"old prepared text cleared");check(!get("select"),"manual choice hidden on claim");
    check((get('textarea[aria-label="Draft text"]') as HTMLTextAreaElement).readOnly,"claimed draft immutable UI");
    setDraft({...base,dispatch_state:"delivery_unknown"});await delay();
    check(document.body.textContent?.includes("Do not repost"),"unknown caution visible");
    setDraft({...base,status:"platform_published",dispatch_state:"confirmed"});await delay();
    check(document.body.textContent?.includes("Platform-confirmed"),"confirmed label visible");
    check(document.body.textContent?.includes("A verified provider receipt is recorded"),"receipt explanation");
    check(document.querySelectorAll("button").length===0,"confirmed controls hidden");
    document.body.dataset.testResult="PASS";document.body.dataset.checkCount=String(checks.length);
   }catch(e){document.body.dataset.testResult="FAIL";document.body.dataset.error=String(e);}
  }
  void run();
 },[]);
 return <SocialDraftReviewCard draft={draft} accounts={[target]} busy={false} onSave={async()=>{}} onApprove={async()=>{}} onPrepare={async()=>({published:false,mode:"manual_ready",accountHandle:"Example",profileUrl:target.profileUrl,revision:1,text:"Example",message:"Nothing posted"})}/>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
