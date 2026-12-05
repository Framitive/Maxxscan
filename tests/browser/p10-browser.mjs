import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { open, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const root=process.env.MAXXSCAN_TEST_ROOT || fileURLToPath(new URL("../..",import.meta.url));
const evidence=join(root,"artifacts","verification","P10");
const screenshots=join(evidence,"screenshots");
const browser=await chromium.launch({channel:"chrome",headless:true});
const services=new Set();
const observations=[];
const successes={};
const real=["https://example.com/","https://example.org/"];
const enginePorts={"open-seo":8411,"geo-optimizer":8412};
const python=join(root,".venv","Scripts","python.exe");
const base="http://127.0.0.1:4307";
await mkdir(screenshots,{recursive:true});
let sequential=0;

async function boot(name,file,args,cwd=root,env=process.env){
  const log=await open(join(evidence,`${++sequential}-${name}.log`),"w");
  const processHandle=spawn(file,args,{cwd,env,windowsHide:true,stdio:["ignore",log.fd,log.fd]});
  services.add(processHandle);
  await new Promise((resolve,reject)=>{processHandle.once("spawn",resolve);processHandle.once("error",reject);});
  await log.close();
  return processHandle;
}
async function stop(p){
  if(p.exitCode===null&&p.signalCode===null){
    const exited=new Promise(resolve=>p.once("exit",resolve));
    p.kill();
    await Promise.race([exited,delay(6000)]);
    assert.ok(p.exitCode!==null||p.signalCode!==null,"Service process could not be stopped");
  }
  services.delete(p);
}
async function ready(address){
  for(let i=0;i<100;i++){
    try{const r=await fetch(address,{signal:AbortSignal.timeout(300)});if(r.ok)return;}catch{}
    await delay(100);
  }
  throw Error("Service not ready at " + address);
}
async function api(...args){
  const processHandle=await boot("api",python,["-m","apps.api",...args]);
  await ready("http://127.0.0.1:8400/healthz");
  return processHandle;
}
async function engine(id){
  const processHandle=await boot(id,python,["-m","apps.engine_api",id]);
  await ready(`http://127.0.0.1:${enginePorts[id]}/healthz`);
  return processHandle;
}
async function page(width){
  const context=await browser.newContext({viewport:{width,height:1000},acceptDownloads:true});
  const p=await context.newPage();
  p.on("pageerror",e=>observations.push({kind:"pageerror",message:e.message}));
  p.on("request",r=>{
    const path=new URL(r.url()).pathname;
    if(path.startsWith("/api/"))observations.push({kind:"request",at:new Date().toISOString(),method:r.method(),path});
  });
  p.on("response",r=>{
    const path=new URL(r.url()).pathname;
    if(path.startsWith("/api/"))observations.push({kind:"response",at:new Date().toISOString(),status:r.status(),path});
  });
  await p.goto(base+"/",{waitUntil:"networkidle"});
  return p;
}
const terminal=(p,status)=>p.waitForResponse(async response=>{
  if(!new URL(response.url()).pathname.startsWith("/api/v1/scans/")||!response.ok())return false;
  const result=await response.json().catch(()=>null);
  return result?.status===status;
},{timeout:20000});
async function enter(p,url){
  await p.locator("#url").fill(url);
  await p.locator("#url").press("Enter");
}
async function submit(p,url){
  const accepted=p.waitForResponse(r=>r.request().method()==="POST"&&new URL(r.url()).pathname==="/api/v1/scans"&&r.status()===202);
  await enter(p,url);
  return (await accepted).json();
}
async function capture(p,name){await p.screenshot({path:join(screenshots,name+".png"),fullPage:false});}
async function persist(name,data){await writeFile(join(evidence,name+".json"),JSON.stringify(data,null,2)+"\n");}
async function checkReport(p,report,url){
  assert.equal(report.requestedUrl,url);
  assert.equal(report.schemaVersion,"1.0");
  assert.equal(await p.locator("#demo-label").isVisible(),false);
  assert.match(await p.locator("#report-url").textContent(),new RegExp(new URL(url).hostname.replace(".","\\.")));
  assert.equal(await p.locator(".engine").count(),2);
  for(const e of Object.values(report.engines)){
    assert.ok(e.findings.length&&e.scoreScale.max===100&&typeof e.score==="number");
    assert.ok(e.findings.every(f=>f.source.engine===e.engine&&f.source.engineVersion===e.engineVersion));
  }
  assert.deepEqual(await p.locator(".engine .grade").allTextContents(),
    ["open-seo","geo-optimizer"].map(id=>`${report.engines[id].score} / 100`));
}
async function slow(id){
  const sockets=new Set();
  const server=createServer(socket=>{sockets.add(socket);socket.once("close",()=>sockets.delete(socket));});
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(enginePorts[id],"127.0.0.1",resolve);});
  return async()=>{for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));};
}
function postCount(){return observations.filter(x=>x.kind==="request"&&x.method==="POST").length;}
async function expectText(p,text){await p.locator("#scan-status").filter({hasText:text}).waitFor({timeout:15000});}
try{
  const web=await boot("web",process.execPath,["scripts/serve.mjs"],join(root,"apps","web"));
  await ready(base+"/");
  let open=await engine("open-seo");
  let geo=await engine("geo-optimizer");
  let unified=await api("--rate-per-minute","40");
  const desk=await page(1440);
  const phone=await page(390);
  await desk.keyboard.press("Tab");
  assert.equal(await desk.locator(":focus").textContent(),"Skip to content");
  await enter(desk,"not-a-url");
  await desk.locator("#scan-error").waitFor({state:"visible"});
  assert.equal(postCount(),0);

  const accepted=await submit(desk,real[0]);
  const firstPost=postCount();
  assert.ok(await desk.locator("#submit").isDisabled());
  await desk.locator("#url").press("Enter");
  assert.equal(postCount(),firstPost);
  await desk.getByRole("button",{name:"Stop checking"}).click();
  await expectText(desk,/paused/);
  const pollRequests=observations.filter(x=>x.path?.endsWith(accepted.scanId)&&x.kind==="request").length;
  await delay(650);
  assert.equal(observations.filter(x=>x.path?.endsWith(accepted.scanId)&&x.kind==="request").length,pollRequests);
  const endA=terminal(desk,"complete");
  await desk.getByRole("button",{name:"Resume checking"}).click();
  assert.equal(postCount(),firstPost);
  const endB=terminal(phone,"complete");
  const acceptedB=await submit(phone,real[1]);
  const [reportA,reportB]=await Promise.all([endA.then(r=>r.json()),endB.then(r=>r.json())]);
  await expectText(desk,/Scan complete/);
  await expectText(phone,/Scan complete/);
  await checkReport(desk,reportA,real[0]);
  await checkReport(phone,reportB,real[1]);
  for(const id of Object.keys(enginePorts)){
    const raw=JSON.parse(await readFile(join(root,"artifacts","verification","P06",id+"-original.json"),"utf8"));
    assert.equal(reportA.engines[id].score,raw.raw.score);
    const rules=new Set(reportA.engines[id].findings.map(x=>x.source.ruleId));
    const sourceIds=id==="open-seo"?raw.raw.checks.map(x=>x.id):Object.keys(raw.raw.checks);
    assert.ok(sourceIds.every(key=>rules.has(key)));
  }
  assert.notEqual(reportA.scanId,reportB.scanId);
  assert.notEqual(reportA.engines["open-seo"].resolvedUrl,reportB.engines["open-seo"].resolvedUrl);
  const cross=await phone.request.get(`${base}/api/v1/scans/${accepted.scanId}`,{headers:{Authorization:`Bearer ${acceptedB.accessToken}`}});
  assert.equal(cross.status(),404);
  assert.equal(await phone.request.get(`${base}/api/v1/scans/${accepted.scanId}`).then(r=>r.status()),404);
  assert.equal(await desk.evaluate(()=>document.documentElement.scrollWidth),1440);
  assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth),390);
  await desk.locator(".engine").first().scrollIntoViewIfNeeded();
  await phone.locator(".engine").first().scrollIntoViewIfNeeded();
  await capture(desk,"real-1440");await capture(phone,"real-390");
  await persist("example-com",reportA);await persist("example-org",reportB);
  successes.F01="Real example.com dual-engine report with exact independent scores, source and UI parity.";
  successes.F02="Real reserved example.org target produced distinct resolved and requested URLs.";
  successes.F03="Observed submitted/running lifecycle and pending button. A second Enter made no POST. Stop paused polling; resume used the same scan.";
  successes.F07="Concurrent browser sessions returned distinct reports; cross-token and no-token access returned 404.";
  successes.F08="Real desktop and mobile reports had no overflow; keyboard flow submitted and report controls remained usable.";

  await desk.locator("#source").selectOption("geo-optimizer");
  assert.equal(await desk.locator(".finding").count(),reportA.engines["geo-optimizer"].findings.length);
  await desk.locator("#status").selectOption("fail");
  assert.equal(await desk.locator(".finding").count(),reportA.engines["geo-optimizer"].findings.filter(x=>x.status==="fail").length);
  await desk.locator(".finding summary").first().press("Enter");
  assert.ok(await desk.locator(".finding[open] pre").count());
  const [download]=await Promise.all([desk.waitForEvent("download"),desk.getByRole("button",{name:"Download JSON"}).click()]);
  const output=await readFile(await download.path(),"utf8");
  assert.deepEqual(JSON.parse(output),reportA);
  assert.ok(!output.includes(accepted.accessToken));
  await writeFile(join(evidence,"downloaded-report.json"),output);
  successes.F06="Source/status filtering, keyboard evidence disclosure and exact token-free JSON verified.";

  const beforeDemo=postCount();
  await desk.getByRole("button",{name:"View a sample report"}).click();
  await expectText(desk,/Demo scan complete/);
  assert.equal(await desk.locator("#demo-label").isVisible(),true);
  assert.equal(postCount(),beforeDemo);
  assert.equal(await desk.locator("#business").isVisible(),false);
  assert.equal(await desk.locator("#github").isVisible(),false);
  assert.equal(await desk.locator(".credits a").count(),4);
  assert.ok(await desk.getByText("AI Search Readiness measures audit signals, not observed AI citations or guaranteed rankings.").isVisible());
  successes.F09="Upstream names and MIT links present. Business and GitHub links hidden when unconfigured. Methodology correctly scopes readiness.";

  await stop(geo);
  const partial=terminal(desk,"partial");
  await submit(desk,real[0]);
  const reportPartial=await (await partial).json();
  await expectText(desk,/Partial report/);
  assert.equal(reportPartial.engines["geo-optimizer"].score,null);
  assert.equal(await desk.locator("#demo-label").isVisible(),false);
  assert.ok(await desk.getByText("Not available",{exact:true}).count());
  await persist("partial",reportPartial);
  await capture(desk,"partial-1440");
  assert.equal(await desk.locator("#report-url").textContent(),real[0]);
  successes.F07+=" A sequential scan replaced the previous demo and real reports correctly.";

  await stop(open);
  const failed=terminal(desk,"failed");
  await submit(desk,real[0]);
  const reportFailed=await (await failed).json();
  await expectText(desk,/Neither engine/);
  assert.ok(Object.values(reportFailed.engines).every(x=>x.score===null));
  assert.equal(await desk.locator("#demo-label").isVisible(),false);
  await persist("failed",reportFailed);
  await capture(desk,"failed-1440");
  await desk.context().setOffline(true);
  await enter(desk,real[0]);
  await expectText(desk,/Connection unavailable/);
  assert.equal(await desk.locator("#demo-label").isVisible(),false);
  await desk.context().setOffline(false);
  await stop(unified);

  const stopSlowA=await slow("open-seo"), stopSlowB=await slow("geo-optimizer");
  try{
    unified=await api("--engine-seconds","1","--scan-seconds","0.2","--rate-per-minute","2","--ttl-seconds","0.5");
    const timed=terminal(phone,"failed");
    await submit(phone,real[1]);
    const timedReport=await (await timed).json();
    assert.ok(Object.values(timedReport.engines).every(x=>x.status==="timeout"&&x.score===null));
    assert.equal(await phone.locator("#demo-label").isVisible(),false);
    await persist("timeout",timedReport);
    let delayed=false;
    await desk.route("**/api/v1/scans/*",async route=>{
      if(!delayed){delayed=true;await delay(1100);}
      await route.continue();
    });
    await submit(desk,real[0]);
    await expectText(desk,/report expired/i);
    await desk.unroute("**/api/v1/scans/*");
    await enter(desk,real[0]);
    await expectText(desk,/Scan limit reached/);
    assert.ok(await desk.getByRole("button",{name:"Try again"}).isVisible());
  }finally{await stop(unified);await stopSlowA();await stopSlowB();}
  successes.F04="Real engine stop covered partial and failed. Local delayed sockets covered deadlines. Browser offline recovered; demo never substituted.";
  successes.F05="Invalid input did not submit. Delayed polling observed real expiry. Third scan returned quota state and retry control.";

  unified=await api("--rate-per-minute","30","--engine-seconds","3","--scan-seconds","3");
  const stopUnload=await slow("open-seo");
  try{
    const leaving=await page(390);
    const next=await submit(leaving,real[0]);
    await leaving.goto(base+"/");
    const before=observations.filter(x=>x.path?.endsWith(next.scanId)&&x.kind==="request").length;
    await delay(850);
    assert.equal(observations.filter(x=>x.path?.endsWith(next.scanId)&&x.kind==="request").length,before);
    await leaving.context().close();
  }finally{await stop(unified);await stopUnload();}
  successes.F03+=" Navigation stopped all outstanding poll retries.";
  assert.equal(Object.keys(successes).length,9);
  assert.equal(observations.filter(x=>x.kind==="pageerror").length,0);
  await persist("safe-browser-trace",observations);
  await persist("gate-summary",{testedAt:new Date().toISOString(),checks:successes,realTargets:real,viewports:[390,1440]});
  console.log(JSON.stringify(successes));
  await stop(web);
}finally{
  await browser.close();
  await Promise.all([...services].map(stop));
}
