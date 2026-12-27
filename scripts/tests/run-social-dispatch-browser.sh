#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
: "${QA_BROWSER_MODULE_DIR:?Set QA_BROWSER_MODULE_DIR to isolated node_modules with @sparticuz/chromium@143.0.4 and playwright-core@1.58.2}"
./node_modules/.bin/esbuild scripts/tests/social-dispatch-browser-fixture.tsx --bundle --format=iife --jsx=automatic --outfile="$tmp/fixture.js" --log-level=warning
QA_FIXTURE_JS="$tmp/fixture.js" node --input-type=module - <<'JS'
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const modules=process.env.QA_BROWSER_MODULE_DIR;
const {default:chromium}=await import(pathToFileURL(join(modules,'@sparticuz/chromium/build/esm/index.js')).href);
const {chromium:pw}=await import(pathToFileURL(join(modules,'playwright-core/index.mjs')).href);
const browser=await pw.launch({args:chromium.args,executablePath:await chromium.executablePath(),headless:true});
try {
  const page=await browser.newPage({viewport:{width:1000,height:850}});
  await page.setContent('<!doctype html><html><head><title>Synthetic OmniRank social review acceptance</title></head><body><div id="root"></div></body></html>');
  await page.addScriptTag({path:process.env.QA_FIXTURE_JS});
  await page.waitForFunction(()=>document.body.dataset.testResult,{timeout:10000});
  const result=await page.locator('body').evaluate(el=>({result:el.dataset.testResult,count:el.dataset.checkCount,error:el.dataset.error}));
  if(result.result!=='PASS'||result.count!=='10')throw Error(JSON.stringify(result));
  console.log('PASS: 10 actual Chromium '+await browser.version()+' review/claim/uncertainty/confirmation UI assertions');
}finally{await browser.close();}
JS
