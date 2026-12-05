import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {chromium} from "playwright";
import AxeBuilder from "@axe-core/playwright";
import {Miniflare} from "../../apps/hosted/node_modules/miniflare/dist/src/index.js";
import {handleLead} from "../../apps/hosted/src/leads.mjs";

const output=process.argv[2];
assert.ok(output);
await mkdir(output,{recursive:true});
const scanner=process.env.LAUNCH_QA_SCANNER || "http://127.0.0.1:4310";
const local="http://127.0.0.1:4312";
const target="https://example.com/";
const fixture=new Miniflare({modules:true,script:"export default {fetch(){return new Response('ok')}}",
  compatibilityDate:"2026-07-22",d1Databases:{LEADS_DB:"lz-browser"}});
await fixture.ready;
const db=await fixture.getD1Database("LEADS_DB");
const sql=await readFile(new URL("../../apps/hosted/migrations/0001_launch_leads.sql",import.meta.url),"utf8");
await db.batch(sql.split(";").map(x=>x.trim()).filter(Boolean).map(x=>db.prepare(x)));
const cfg={LEADS_DB:db,RATE_KEY:crypto.randomUUID()+crypto.randomUUID()};
const eventNames=[];
let savedLeadRequests=0;
const relay=createServer(async(req,res)=>{
  try {
    const path=new URL(req.url,local).pathname;
    const headers=Object.fromEntries(Object.entries(req.headers).filter(([name])=>["authorization","content-type","origin","sec-fetch-site"].includes(name)));
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const buffer=Buffer.concat(chunks);
    let response;
    if(path==="/config.json") response=Response.json({launchMode:"local-test"});
    else if(path==="/api/leads") {
      savedLeadRequests++;
      response=await handleLead(new Request(local+path,{headers,method:req.method,body:buffer}),cfg,{local:true,verify:async()=>true});
    } else {
      if(headers.origin===local) headers.origin=scanner;
      response=await fetch(scanner+path,{method:req.method,headers,body:req.method==="POST"?buffer:undefined});
    }
    const returned=Object.fromEntries(response.headers);
    delete returned["content-encoding"];delete returned["content-length"];
    res.writeHead(response.status,returned).end(Buffer.from(await response.arrayBuffer()));
  } catch {res.writeHead(502).end();}
});
await new Promise(resolve=>relay.listen(4312,"127.0.0.1",resolve));
const browser=await chromium.launch({channel:"chrome",headless:true});
const faults=[];
const proof={target,viewports:[],events:[],share:{},lead:{},build:"local"};
try {
  const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true,
    permissions:["clipboard-read","clipboard-write"],...(process.env.LZ_RECORD==="1"?{recordVideo:{dir:output,size:{width:1280,height:900}}}:{})});
  await context.addInitScript(()=>{window.launchEvents=[];window.addEventListener("maxxscan:analytics",event=>window.launchEvents.push(event.detail));});
  const page=await context.newPage();
  page.on("pageerror",error=>faults.push(error.message));
  await page.goto(local+"/?utm_source=show_hn&utm_medium=organic&utm_campaign=launch_zero&utm_term=kept-local");
  assert.equal(await page.locator("#report").isVisible(),false);
  assert.equal(await page.locator("#allow-analytics").isChecked(),false);
  assert.equal(await page.evaluate(()=>localStorage.length),0);
  await page.locator("#allow-analytics").check();
  await page.goto(local+"/");
  let touch=await page.evaluate(()=>JSON.parse(localStorage.getItem("maxxscan:launch:official:v1")));
  assert.equal(touch.first.utm_source,"show_hn");
  assert.equal(touch.last.utm_source,"show_hn");
  await page.goto(local+"/?utm_source=reddit&utm_campaign=launch_zero");
  touch=await page.evaluate(()=>JSON.parse(localStorage.getItem("maxxscan:launch:official:v1")));
  assert.equal(touch.first.utm_source,"show_hn");
  assert.equal(touch.last.utm_source,"reddit");
  await page.locator("#url").fill("file:///invalid");
  await page.locator("#submit").click();
  await page.locator("#scan-error").waitFor();
  let posts=0;
  page.on("request",request=>{if(request.method()==="POST" && request.url().endsWith("/api/v1/scans"))posts++;});
  const terminal=page.waitForResponse(async response=>response.url().includes("/api/v1/scans/") && response.ok() &&
    (await response.json()).status==="complete",{timeout:36000});
  await page.locator("#url").fill(target);
  await page.locator("#url").press("Enter");
  await page.locator("#url").press("Enter");
  await page.locator("#stop").waitFor({state:"visible"});
  const report=await (await terminal).json();
  await page.getByText(/^Scan complete\./).waitFor();
  assert.equal(posts,1);
  assert.equal(report.requestedUrl,target);
  assert.equal(Object.values(report.engines).filter(engine=>engine.status==="complete").length,2);
  proof.engineScores=Object.fromEntries(Object.entries(report.engines).map(([key,value])=>[key,value.score]));
  const [download]=await Promise.all([page.waitForEvent("download"),page.locator("#download").click()]);
  const bytes=await readFile(await download.path());
  assert.deepEqual(JSON.parse(bytes),report);
  await writeFile(join(output,"real-report.json"),bytes);
  const canShare=await page.evaluate(()=>Boolean(navigator.share && navigator.canShare?.({files:[new File(["{}"],"a.json",{type:"application/json"})]})));
  if(!canShare){
    await page.locator("#share-file").click();
    await page.getByText(/File sharing is unavailable/).waitFor();
  }
  proof.share.nativeFilesAvailable=canShare;
  await page.locator("#copy-tool-link").click();
  await page.getByText(/Tool link copied/).waitFor();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),local+"/");
  proof.share.genericClipboard=true;
  assert.equal(await page.locator("[name=marketing]").isChecked(),false);
  await page.locator("#launch-business-type").selectOption("b2b_saas");
  await page.locator("#launch-email").fill("local-fixture@example.test");
  await page.locator("[name=waitlist]").check();
  const reject=route=>route.fulfill({status:503,contentType:"application/json",body:"{}"});
  await page.route("**/api/leads",reject);
  await page.locator("#launch-submit").click();
  await page.getByText(/Could not save/).waitFor();
  await page.unroute("**/api/leads",reject);
  await page.locator("#launch-submit").click();
  await page.getByText(/request to join the waitlist was received/).waitFor();
  await page.locator("#launch-submit").click();
  await page.getByText(/already submitted from this tab/).waitFor();
  const lead=await db.prepare("SELECT email,waitlist_joined,marketing_consent,icp_status,scan_score,first_touch,last_touch FROM leads").first();
  assert.equal(lead.email,"local-fixture@example.test");
  assert.equal(lead.icp_status,"CONFIRMED_ICP");
  assert.deepEqual([lead.waitlist_joined,lead.marketing_consent,lead.scan_score],[1,0,null]);
  assert.equal(JSON.parse(lead.first_touch).utm_source,"show_hn");
  assert.equal(JSON.parse(lead.last_touch).utm_source,"reddit");
  assert.equal(savedLeadRequests,1);
  proof.lead={saved:1,deduplicated:true,waitlist:true,marketing:false,icp:lead.icp_status,scoreOmitted:true};
  const collected=await page.evaluate(()=>window.launchEvents);
  eventNames.push(...collected.map(x=>x.event));
  for(const name of ["maxxscan_viewed","scan_started","scan_completed","report_viewed","report_downloaded","tool_link_copied","icp_classified","lead_form_viewed"])assert.ok(eventNames.includes(name),name);
  assert.ok(!eventNames.includes("share_completed"));
  await page.evaluate(()=>{
    Object.defineProperty(navigator,"canShare",{configurable:true,value:()=>true});
    Object.defineProperty(navigator,"share",{configurable:true,value:()=>Promise.reject(new DOMException("Cancelled","AbortError"))});
  });
  await page.locator("#share-file").click();
  await page.getByText("Sharing cancelled.",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.launchEvents.some(x=>x.event==="share_completed")),false);
  await page.evaluate(()=>Object.defineProperty(navigator,"share",{configurable:true,value:async payload=>{
    window.launchShareFixture={type:payload.files[0].type,body:await payload.files[0].text()};
  }}));
  await page.locator("#share-file").click();
  await page.getByText("Report handed to your device’s share interface.",{exact:true}).waitFor();
  const shareFixture=await page.evaluate(()=>window.launchShareFixture);
  assert.equal(shareFixture.type,"application/json");
  assert.deepEqual(JSON.parse(shareFixture.body),report);
  assert.equal(await page.evaluate(()=>window.launchEvents.filter(x=>x.event==="share_completed").length),1);
  proof.share.nativeCallbacks="fixture-cancel-and-success";

  assert.doesNotMatch(JSON.stringify(collected),/local-fixture|example\.com|kept-local|accessToken/);
  assert.equal(new Set(collected.map(x=>x.id)).size,collected.length);
  proof.events=eventNames;
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:width<500?844:1000});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`overflow ${width}`);
    const axe=await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();
    assert.deepEqual(axe.violations.map(x=>[x.id,x.nodes.map(n=>n.target)]),[],`axe ${width}`);
    proof.viewports.push(width);
  }
  await page.locator("#allow-analytics").uncheck();
  assert.equal(await page.evaluate(()=>localStorage.length),0);
  const oss=await context.newPage();
  await oss.goto(scanner);
  assert.equal(await oss.locator("#launch-analytics").isVisible(),false);
  assert.equal(await oss.locator("#launch-interest").isVisible(),false);
  assert.equal((await oss.request.get(scanner+"/api/leads")).status(),404);
  assert.deepEqual(faults,[]);
  const real=oss.waitForResponse(async response=>response.url().includes("/api/v1/scans/") && response.ok() &&
    (await response.json()).status==="complete",{timeout:36000});
  await oss.locator("#url").fill(target);
  await oss.locator("#url").press("Enter");
  await real;
  await oss.getByText(/^Scan complete\./).waitFor();
  for(const width of [1440,390]){
    await oss.setViewportSize({width,height:width<500?844:1000});
    await oss.locator("#report").screenshot({path:join(output,`real-report-${width}.png`)});
  }
  await oss.setViewportSize({width:1440,height:1000});
  const clip=await oss.locator("#report .report-inner > .section-top").boundingBox();
  await oss.screenshot({path:join(output,"launch-cover.png"),clip:{x:0,y:Math.max(0,Math.floor(clip.y)-24),width:1440,height:650}});
  const video=oss.video();
  await context.close();
  if(video) await video.saveAs(join(output,'real-demo.webm'));
  await writeFile(join(output,"browser-results.json"),JSON.stringify(proof,null,2)+"\n");
  console.log(JSON.stringify(proof));
} finally {await browser.close();relay.close();await fixture.dispose();}
