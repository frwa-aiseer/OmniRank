import {createRoot} from "react-dom/client";
import {DiscoveryRoutingForm} from "../../src/components/views/DiscoveryRoutingPanel.tsx";
const settings={brandId:"synthetic-brand",enabled:false,dailyLimit:2,routing:null,legacyFeedCount:1,demo:false};
let count=0;
createRoot(document.getElementById("root")!).render(<DiscoveryRoutingForm settings={settings} busy={false} onSave={async body=>{
 document.body.dataset.fixtureSaved=JSON.stringify(body);document.body.dataset.fixtureSaveCount=String(++count);
}}/>);
