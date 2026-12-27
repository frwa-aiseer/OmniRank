#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
: "${QA_BROWSER_MODULE_DIR:?Set isolated node_modules with @sparticuz/chromium@143.0.4 and playwright-core@1.58.2}"
./node_modules/.bin/esbuild scripts/tests/brand-discovery-browser-fixture.tsx --bundle --format=iife --jsx=automatic --define:import.meta.env='{}' --outfile="$tmp/fixture.js" --log-level=warning
QA_FIXTURE_JS="$tmp/fixture.js" node --input-type=module - <<'JS'
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const modules=process.env.QA_BROWSER_MODULE_DIR;
const {default:chromium}=await import(pathToFileURL(join(modules,'@sparticuz/chromium/build/esm/index.js')).href);
const {chromium:pw}=await import(pathToFileURL(join(modules,'playwright-core/index.mjs')).href);
const browser=await pw.launch({args:chromium.args,executablePath:await chromium.executablePath(),headless:true});
try {
  const page=await browser.newPage({viewport:{width:1100,height:870}});let requests=0;
  await page.route("**/*",route=>{requests++;return route.abort()});
  await page.setContent('<!doctype html><html><head><title>Synthetic discovery routing acceptance</title></head><body><div id="root"></div></body></html>');
  await page.addScriptTag({path:process.env.QA_FIXTURE_JS});
  const check=(ok,name)=>{if(!ok)throw Error(name);checks.push(name)},checks=[];
  const enabled=page.getByRole("checkbox",{name:/Enable existing/});
  check(!(await enabled.isChecked()),"new brand default disabled");
  check(await page.getByText("Existing legacy feeds: 1",{exact:false}).isVisible(),"legacy warning");
  await page.getByLabel("Niche",{exact:true}).fill("Synthetic test niche");
  await page.getByLabel("Relevant topic terms (one per line)",{exact:true}).fill("energy\ncontrols");
  await page.getByLabel("Excluded topics (one per line)",{exact:true}).fill("sponsored");
  await page.getByLabel("Family 1 name").fill("Primary");
  await page.getByLabel("Family 1 feeds").fill("https://primary.test/feed");
  await page.getByRole("button",{name:"Add source family"}).click();
  check(await page.getByLabel("Family 2 stage").inputValue()==="fallback","add family fallback default");
  await page.getByLabel("Family 2 name").fill("Backup");
  await page.getByLabel("Family 2 feeds").fill("https://127.0.0.1/private");
  await page.getByRole("button",{name:"Save discovery settings"}).click();
  await page.getByRole("status").waitFor();
  check((await page.getByRole("status").innerText()).includes("distinct public HTTPS"),"unsafe feed rejected");
  check(await page.locator("body").getAttribute("data-fixture-save-count")===null,"no invalid write");
  await page.getByLabel("Family 2 feeds").fill("https://backup.test/feed");
  await page.getByRole("button",{name:"Save discovery settings"}).click();
  await page.waitForFunction(()=>document.body.dataset.fixtureSaveCount==="1");
  const saved=JSON.parse(await page.locator("body").getAttribute("data-fixture-saved"));
  check(saved.enabled===false,"save disabled by default");
  check(saved.routing.niche==="Synthetic test niche"&&saved.routing.topicFilters.length===2,"niche and filters mapped");
  check(saved.routing.sourceFamilies[1].stage==="fallback"&&saved.routing.sourceFamilies[1].feedUrls[0]==="https://backup.test/feed","fallback mapped");
  await enabled.check();await page.getByRole("button",{name:"Save discovery settings"}).click();
  await page.waitForFunction(()=>document.body.dataset.fixtureSaveCount==="2");
  check(JSON.parse(await page.locator("body").getAttribute("data-fixture-saved")).enabled===true,"explicit enable only");
  check(requests===0,"no external network");
  console.log("PASS: "+checks.length+" actual Chromium "+await browser.version()+" discovery form checks");
}finally{await browser.close()}
JS
