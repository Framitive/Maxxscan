import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {chromium} from "playwright";
import AxeBuilder from "@axe-core/playwright";
import {Miniflare} from "../../apps/hosted/node_modules/miniflare/dist/src/index.js";
import {handleLeadV2} from "../../apps/hosted/src/lead-v2.mjs";
const base="http://127.0.0.1:4384", scanner=process.env.P2_SCANNER || "http://127.0.0.1:4314";
const dir=process.argv[2];
assert.ok(dir);await mkdir(dir,{recursive:true});
const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('fixture')}}",
  compatibilityDate:"2026-07-22",d1Databases:{LEADS_DB:"p2-browser"}});
await mf.ready;
const db=await mf.getD1Database("LEADS_DB");
for(const name of ["0001_launch_leads.sql","0002_lead_capture_v2.sql"]){
 const sql=await readFile(new URL("../../apps/hosted/migrations/"+name,import.meta.url),"utf8");
 await db.batch(sql.split(";").map(x=>x.trim()).filter(Boolean).map(x=>db.prepare(x)));
}
const cfg={LEADS_DB:db,RATE_KEY:crypto.randomUUID()+crypto.randomUUID()};
const dist=new URL("../../apps/web/dist/",import.meta.url);
const server=createServer(async(req,res)=>{
 try {
 const path=new URL(req.url,base).pathname;
 const hosting=req.headers.cookie==="p2_oss=1"?{}:{launchMode:"local-test",leadCaptureVersion:2};
 if(path==="/config.json"){res.setHeader("Content-Type","application/json");res.end(JSON.stringify(hosting));return;}
 const headers=Object.fromEntries(Object.entries(req.headers).filter(([key])=>["authorization","origin","content-type","sec-fetch-site"].includes(key)));
 const chunks=[];for await(const chunk of req)chunks.push(chunk);
 let response;
 if(path==="/api/leads"){
   response=await handleLeadV2(new Request(base+path,{headers,method:req.method,body:Buffer.concat(chunks)}),cfg,
     {local:true,verify:async()=>true});
 }else if(/^\/api\/v1\/scans(?:\/[A-Za-z0-9_-]+)?$/.test(path)){
   if(headers.origin===base)headers.origin=scanner;
   response=await fetch(scanner+path,{method:req.method,headers,body:req.method==="POST"?Buffer.concat(chunks):undefined});
 }else {
   const file=path==="/"?"index.html":path.slice(1);
   assert.ok(file==="index.html" || file==="demo-report.v1.json" || /^assets\/[a-z0-9-]+\.(css|js)$/.test(file));
   const body=await readFile(new URL(file,dist));
   const type=file.endsWith("html")?"text/html":file.endsWith("css")?"text/css":file.endsWith("js")?"text/javascript":"application/json";
   response=new Response(body,{headers:{"Content-Type":type}});
 }
 res.writeHead(response.status,{"Content-Type":response.headers.get("content-type")||"text/plain"}).end(Buffer.from(await response.arrayBuffer()));
 } catch{res.writeHead(502).end();}
});
await new Promise(resolve=>server.listen(4384,"127.0.0.1",resolve));
const browser=await chromium.launch({channel:"chrome",headless:true});
try{
 const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});
 await context.addInitScript(()=>{window.p2=[];addEventListener("maxxscan:analytics",e=>window.p2.push(e.detail));});
 const page=await context.newPage();
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 async function run(){
  const complete=page.waitForResponse(async r=>r.url().includes("/api/v1/scans/")&&r.ok()&&(await r.json()).status==="complete",{timeout:45000});
  await page.locator("#submit").click();
  const report=await (await complete).json();
  await page.getByText(/^Scan complete\./).waitFor();
  return report;
 }
 await page.goto(base+"/?utm_source=github&utm_medium=organic");
 await page.locator("#p2-pre").waitFor();
 await page.locator("#allow-analytics").check();
 await page.locator("#url").fill("https://example.com/");
 await run();
 assert.equal(await db.prepare("SELECT COUNT(*) n FROM leads").first("n"),0);
 assert.ok((await page.evaluate(()=>window.p2)).some(x=>x.event==="pre_scan_lead_skipped"));
 await page.locator("#p2-show-plan").click();
 assert.ok(await page.locator("#p2-plan li").count()>1);
 assert.ok((await page.locator("#p2-plan").innerText()).includes("geo-optimizer"));
 await page.goto(base+"/?utm_source=reddit");
 await page.locator("#p2-pre").waitFor();
 assert.equal(await page.locator("#p2-marketing-pre").isChecked(),false);
 await page.locator("#url").fill("https://example.com/");
 await page.locator("#p2-email-pre").fill("owner@p2-fixture.test");
 await page.locator("#p2-save-pre").click();
 await page.getByText(/Request received. You can start/).waitFor();
 const report=await run();
 const [download]=await Promise.all([page.waitForEvent("download"),page.locator("#download").click()]);
 const json=await readFile(await download.path());
 assert.deepEqual(JSON.parse(json),report);
 await writeFile(join(dir,"real-report.json"),json);
 assert.equal(await page.locator("#p2-email-post-row").isVisible(),false);
 for(const control of await page.locator("[data-benefit]").all())await control.check();
 await page.locator("#p2-business-type").selectOption("b2b_saas");
 await page.locator("#p2-save-post").click();
 await page.getByText(/Request received. Monitoring/).waitFor();
 const row=await db.prepare("SELECT * FROM leads").first();
 assert.equal(row.marketing_consent,0);
 assert.equal(row.waitlist_joined,1);
 assert.equal(row.icp_status,"CONFIRMED_ICP");
 assert.equal(await db.prepare("SELECT COUNT(*) n FROM leads").first("n"),1);
 assert.equal(await db.prepare("SELECT COUNT(*) n FROM launch_lead_benefits").first("n"),4);
 await page.locator("#p2-cancel").click();
 await page.getByText("Cancellation request received.",{exact:true}).waitFor();
 assert.equal(await db.prepare("SELECT benefit_status FROM launch_lead_benefits WHERE benefit_type='rescan_alert'").first("benefit_status"),"cancelled");
 await page.locator("#p2-show-plan").click();
 const widths=[320,390,768,1440];
 for(const width of widths){
  await page.setViewportSize({width,height:1000});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`overflow ${width}`);
  const axe=await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();
  assert.deepEqual(axe.violations.map(x=>x.id),[]);
  if([390,1440].includes(width))await page.locator("#p2-post").screenshot({path:join(dir,`benefits-${width}.png`)});
 }
 await context.addCookies([{name:"p2_oss",value:"1",url:base}]);
 await page.goto(base);
 assert.equal(await page.locator("#p2-pre").isVisible(),false);
 assert.equal(await page.locator("#allow-analytics").isVisible(),false);
 assert.deepEqual(errors,[]);
 const result={scores:Object.fromEntries(Object.entries(report.engines).map(([k,v])=>[k,v.score])), widths,
   emailSkipped:true,preCapture:true,fourBenefits:true,rescanCancelled:true,marketingDefaultOff:true,dedup:true,exportParity:true,
   browserEvents:"local-test",ossHidden:true};
 await writeFile(join(dir,"browser-v2.json"),JSON.stringify(result,null,2)+"\n");
 console.log(JSON.stringify(result));
}finally{await browser.close();server.close();await mf.dispose();}
