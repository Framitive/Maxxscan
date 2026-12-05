import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const source=JSON.parse(await readFile(new URL("../../artifacts/verification/P12/report.json",import.meta.url),"utf8"));
const browser=await chromium.launch({channel:"chrome",headless:true});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const finding=source.engines["open-seo"].findings[0];
  finding.title='<strong data-qa-literal="safe">This is literal evidence</strong>';
  source.scanId="synthetic-output-fixture";
  const base="http://127.0.0.1:4307";
  await page.route("**/api/v1/scans",route=>route.fulfill({status:202,json:{scanId:source.scanId,accessToken:"synthetic-test",status:"queued"}}));
  await page.route("**/api/v1/scans/synthetic-output-fixture",route=>route.fulfill({status:200,json:source}));
  const response=await page.goto(base+"/");
  assert.match(response.headers()["content-security-policy"],/default-src 'none'/);
  assert.equal(response.headers()["x-content-type-options"],"nosniff");
  assert.equal(response.headers()["x-frame-options"],"DENY");
  await page.locator("#url").fill("https://example.com/");
  await page.locator("#url").press("Enter");
  const row=page.locator(".finding summary").first();
  await row.waitFor();
  assert.match(await row.textContent(),/<strong data-qa-literal="safe">This is literal evidence<\/strong>/);
  assert.equal(await row.locator("[data-qa-literal]").count(),0);
  const result={at:new Date().toISOString(),mode:"synthetic output fixture",literalText:true,noInjectedDom:true,csp:response.headers()["content-security-policy"],nosniff:true,frameDenied:true};
  await writeFile(new URL("p12-markup-proof.json",import.meta.url),JSON.stringify(result,null,2)+"\n");
  console.log(JSON.stringify(result));
}finally{await browser.close();}
