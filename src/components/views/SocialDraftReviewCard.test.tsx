import {describe,expect,it,vi} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {SocialDraftReviewCard,matchingSocialAccounts,approvalMatches,type SocialOutputRow,type SocialAccount} from "./SocialDraftReviewCard.tsx";
const draft:SocialOutputRow={id:"post",brand_id:"b",platform:"linkedin",title:"Fixture",body:"<script>bad</script>",status:"approved",review_revision:3,approved_revision:3,approved_account_id:"a",approved_account_handle:"Account",approved_account_profile_url:"https://linkedin.com/company/a",approved_at:"2026-12-27",approved_by:"reviewer"};
const target:SocialAccount={id:"a",brandId:"b",platform:"linkedin",accountHandle:"Account",profileUrl:"https://linkedin.com/company/a",postingMode:"webhook_unverified",status:"active"};
describe("account-bound social draft card",()=>{
 it("shows only active same-brand, same-platform targets",()=>{
  expect(matchingSocialAccounts(draft,[target,{...target,id:"foreign",brandId:"other"},{...target,id:"wrong",platform:"x"},{...target,id:"disabled",status:"disabled"}])).toEqual([target]);
 });
 it("checks exact revision and account metadata before preparing",()=>{
  expect(approvalMatches(draft,target)).toBe(true);expect(approvalMatches({...draft,review_revision:4},target)).toBe(false);
  expect(approvalMatches(draft,{...target,profileUrl:"https://linkedin.com/company/changed"})).toBe(false);
 });
 it("renders manual review without an auto-post button and escapes unsafe text",()=>{
  const html=renderToStaticMarkup(<SocialDraftReviewCard draft={draft} accounts={[target]} busy={false} onApprove={vi.fn()} onSave={vi.fn()} onPrepare={vi.fn()}/>);
  expect(html).toContain("Choose an exact account");expect(html).toContain("Manual review only");
  expect(html).toContain("Approve exact revision");expect(html).toContain("Prepare manual draft");
  expect(html).not.toContain(">Post to");expect(html).not.toContain("<script>bad</script>");
  const foreign=renderToStaticMarkup(<SocialDraftReviewCard draft={draft} accounts={[{...target,brandId:"other"}]} busy={false} onApprove={vi.fn()} onSave={vi.fn()} onPrepare={vi.fn()}/>);
  expect(foreign).toContain("No active account for this platform.");
 });
 it.each(["claimed","delivery_unknown"] as const)("locks manual review when delivery is %s",dispatch_state=>{
  const pending={...draft,dispatch_state};
  expect(approvalMatches(pending,target)).toBe(false);
  const html=renderToStaticMarkup(<SocialDraftReviewCard draft={pending} accounts={[target]} busy={false} onApprove={vi.fn()} onSave={vi.fn()} onPrepare={vi.fn()}/>);
  expect(html).toContain("Delivery pending reconciliation");
  expect(html).toContain("Do not repost");expect(html).not.toContain("Prepare manual draft");
 });
 it("displays only authoritative platform confirmation",()=>{
  const html=renderToStaticMarkup(<SocialDraftReviewCard draft={{...draft,status:"platform_published",dispatch_state:"confirmed"}} accounts={[target]} busy={false} onApprove={vi.fn()} onSave={vi.fn()} onPrepare={vi.fn()}/>);
  expect(html).toContain("Platform-confirmed");expect(html).toContain("verified provider receipt");expect(html).not.toContain("Prepare manual draft");
 });
});
