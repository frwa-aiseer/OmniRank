import { describe,expect,it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DailyContentPromptPanel,selectDailyPromptBatches } from "./DailyContentPromptPanel.tsx";
import { buildDailyPromptBatch } from "../../server/automation/daily-content-prompts.ts";
const scope={brandId:"b1",organizationId:"o1"};
const batch=buildDailyPromptBatch({...scope,brandName:"Safety Brand",mission:"Research",industry:"Power",positioning:"Plain English",tone:["clear"],styleGuidelines:"",products:[],audiences:[]},
"2026-12-27",[{...scope,fingerprint:"f1",title:"<script>untrusted</script>",url:"https://example.test",publishedAt:"2026-12-26"}],
[{...scope,id:"target",platform:"linkedin",handle:"Engineer channel",active:true}]);
const run={brand_id:"b1",status:"succeeded",created_at:"2026-12-27",result_summary:{dailyContentPromptBatch:batch,retrievalStatus:"candidates_found",feedsChecked:1,feedErrors:0,freshnessExcluded:3}};
describe("Daily content prompt review panel",()=>{
  it("renders real prompt fields and explicit review state, not live posting",()=>{
    const html=renderToStaticMarkup(<DailyContentPromptPanel runs={[run]} brandId="b1" />);
    expect(html).toContain("Manual review only");
    expect(html).toContain("Visual asset brief");
    expect(html).toContain("Platform copy prompt");
    expect(html).toContain("&lt;script&gt;untrusted&lt;/script&gt;");
    expect(html).not.toContain("<script>untrusted</script>");
  });
  it("does not leak prior-brand or failed workflow results and deduplicates retry keys",()=>{
    expect(selectDailyPromptBatches([run],"other")).toHaveLength(0);
    expect(selectDailyPromptBatches([{...run,status:"failed"}],"b1")).toHaveLength(0);
    expect(selectDailyPromptBatches([run,run],"b1").flatMap(b=>b.prompts)).toHaveLength(1);
  });
  it("explains empty state honestly",()=>{
    const html=renderToStaticMarkup(<DailyContentPromptPanel runs={[]} brandId="b1" />);
    expect(html).toContain("No completed prompt batch");
  });
});
