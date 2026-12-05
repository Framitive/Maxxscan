import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";
const root=process.env.MAXXSCAN_TEST_ROOT;
const base="http://127.0.0.1:4307";
function compose(...args){execFileSync("docker",["compose","-p","maxxscan-p12real",...args],{cwd:root,stdio:"ignore",windowsHide:true});}
function composeOutput(...args){
  const tolerate=args.at(-1)===true;
  if(tolerate)args.pop();
  try{return execFileSync("docker",["compose","-p","maxxscan-p12real",...args],{cwd:root,encoding:"utf8",windowsHide:true,stdio:["ignore","pipe","ignore"]});}
  catch(error){if(tolerate)return ""; throw error;}
}
const b=await chromium.launch({channel:"chrome",headless:true});
try{
  const p=await b.newPage();
  await p.goto(base+"/");
  async function submit(){
    await p.locator("#url").fill("https://example.com/");
    await p.locator("#url").press("Enter");
  }
  async function observed(state,regex){
    const reply=p.waitForResponse(async r=>r.url().includes("/api/v1/scans/")&&r.ok()&&(await r.json()).status===state);
    await submit();
    const result=await (await reply).json();
    await p.locator("#scan-status").filter({hasText:regex}).waitFor();
    assert.equal(await p.locator("#demo-label").isVisible(),false);
    return result;
  }
  compose("stop","geo-optimizer");
  const partial=await observed("partial",/Partial report/);
  assert.equal(partial.engines["geo-optimizer"].score,null);
  assert.equal(typeof partial.engines["open-seo"].score,"number");
  compose("stop","open-seo");
  const failed=await observed("failed",/Neither engine/);
  assert.ok(Object.values(failed.engines).every(x=>x.score===null));
  await p.context().setOffline(true);
  await submit();
  await p.locator("#scan-status").filter({hasText:/Connection unavailable/}).waitFor();
  assert.equal(await p.locator("#demo-label").isVisible(),false);
  await p.context().setOffline(false);
  compose("stop","api");
  const faultSource="import threading,time\nfrom socketserver import BaseRequestHandler,ThreadingTCPServer\nclass Hold(BaseRequestHandler):\n def handle(self): time.sleep(5)\nclass Server(ThreadingTCPServer):\n daemon_threads=True\n allow_reuse_address=True\nservers=[Server(('127.0.0.1',p),Hold) for p in (8411,8412)]\nfor srv in servers: threading.Thread(target=srv.serve_forever,daemon=True).start()\nprint('ready',flush=True)\ntime.sleep(25)";
  const faultProcess = spawn("docker",["compose","-p","maxxscan-p12real","exec","-T","web","python","-c",faultSource],{cwd:root,stdio:["ignore","pipe","pipe"],windowsHide:true});
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("Fault fixture readiness deadline")),4000);
    let output="";
    faultProcess.stderr.on("data",buf=>{output+=buf;});
    faultProcess.once("exit",()=>{clearTimeout(timer);reject(Error("Fault fixture exited: "+output.slice(-1500)));});
    faultProcess.stdout.on("data",buf=>{if(String(buf).includes("ready")){clearTimeout(timer);resolve();}});
  });
  compose("run","--no-deps","-d","--name","maxxscan-p12-timeout-api","--entrypoint","python","api","-m","apps.api","--engine-seconds","1","--scan-seconds","0.3");
  try{
    for(let attempt=0;attempt<25;attempt++){
      const status=composeOutput("exec","-T","web","python","-c","import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8400/healthz',timeout=0.5).status)",true);
      if(status.trim()==="200")break;
      await new Promise(resolve=>setTimeout(resolve,120));
    }
    const timed=await observed("failed",/Neither engine/);
    assert.ok(Object.values(timed.engines).every(x=>x.status==="timeout"&&x.score===null), JSON.stringify(Object.values(timed.engines).map(x=>[x.engine,x.status,x.errors[0]?.code])));
    await writeFile(new URL("p12-timeout-report.json",import.meta.url),JSON.stringify(timed,null,2)+"\n");
  }finally{
    execFileSync("docker",["stop","-t","1","maxxscan-p12-timeout-api"],{cwd:root,stdio:"ignore",windowsHide:true});
    execFileSync("docker",["rm","maxxscan-p12-timeout-api"],{cwd:root,stdio:"ignore",windowsHide:true});
    compose("restart","web");
    compose("start","api");
  }
  const result={testedAt:new Date().toISOString(),profile:"final hardened Compose",partial:partial.status,failed:failed.status,offline:true,timeout:true,demoFallback:false};
  await writeFile(new URL("p12-browser-faults.json",import.meta.url),JSON.stringify(result,null,2)+"\n");
  console.log(JSON.stringify(result));
}finally{
  await b.close();
  compose("start","open-seo","geo-optimizer");
}
