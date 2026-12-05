import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createServer} from "node:http";
import {join,resolve} from "node:path";
import {execFileSync, spawnSync} from "node:child_process";
import {chromium} from "playwright";

const evidence=resolve(process.argv[2]);
await fs.mkdir(evidence,{recursive:true});
const dir=await fs.mkdtemp(join(evidence,"sandbox-"));
const build=resolve("apps/hosted/scripts/build-oss-first.mjs");
const clean={...process.env,MAXXSCAN_OSS_REPOSITORY_URL:"",MAXXSCAN_OSS_RELEASE_URL:""};
const repository="https://github.com/local-fixture/maxxscan-offline-test";
execFileSync(process.execPath,[build,join(dir,"default")],{env:clean});
execFileSync(process.execPath,[build,join(dir,"configured")],{env:{...clean,
  MAXXSCAN_OSS_REPOSITORY_URL:repository,MAXXSCAN_OSS_RELEASE_URL:repository+"/releases/tag/local-fixture"}});
assert.notEqual(spawnSync(process.execPath,[build,join(dir,"invalid")],{env:{...clean,
  MAXXSCAN_OSS_REPOSITORY_URL:repository,MAXXSCAN_OSS_RELEASE_URL:"https://example.invalid/release"}}).status,0);
assert.notEqual(spawnSync(process.execPath,[build,join(dir,"dot-path")],{env:{...clean,
  MAXXSCAN_OSS_REPOSITORY_URL:"https://github.com/local-fixture/.."}}).status,0);
assert.deepEqual((await fs.readdir(join(dir,"default"))).sort(),["404.html","_headers","index.html","styles.css"]);
let profile="default";
const requests=[];
const server=createServer(async (req,res)=>{
  const path=new URL(req.url,"http://localhost").pathname;
  requests.push(path);
  const headers=Object.fromEntries((await fs.readFile(join(dir,profile,"_headers"),"utf8")).split("\n").slice(1)
    .filter(Boolean).map(line=>{const index=line.indexOf(":");return [line.slice(0,index).trim(),line.slice(index+1).trim()];}));
  const status=path==="/" || path==="/styles.css"?200:404;
  const filename=path==="/styles.css"?"styles.css":path==="/"?"index.html":"404.html";
  res.writeHead(status,{...headers,"Content-Type":filename.endsWith(".css")?"text/css":"text/html; charset=utf-8"});
  res.end(await fs.readFile(join(dir,profile,filename)));
});
await new Promise(done=>server.listen(0,"127.0.0.1",done));
const origin="http://127.0.0.1:"+server.address().port;
const browser=await chromium.launch({channel:"chrome"});
try {
  const context=await browser.newContext();
  const page=await context.newPage();
  const errors=[];
  page.on("pageerror",e=>errors.push(String(e)));
  let external=0;
  await context.route("https://**/*",route=>{external++;return route.fulfill({body:"Local external-link routing fixture"});});
  const widths=[320,390,768,1440];
  for(const width of widths) {
    await page.setViewportSize({width,height:900});
    await page.goto(origin);
    await page.getByRole("heading",{name:"Website diagnostics you can self-host."}).waitFor();
    await page.getByText("Online scanning is not available.").waitFor();
    assert.equal(await page.locator("form, script, input, iframe, nav").count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(width===390 || width===1440)await page.screenshot({path:join(evidence,"oss-first-"+width+".png"),fullPage:true});
  }
  assert.equal(external,0);
  assert.ok(requests.every(v=>["/","/styles.css","/favicon.ico"].includes(v)));
  for(const path of ["/api/v1/scans","/api/leads","/api/events"]){
    const response=await page.request.post(origin+path,{data:{fixture:true}});
    assert.equal(response.status(),404);
  }
  profile="configured";
  await page.goto(origin);
  assert.equal(await page.getByRole("link",{name:"View repository"}).getAttribute("href"),repository);
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(()=>document.activeElement.textContent.trim()),"Get the release ↗");
  await page.keyboard.press("Enter");
  await page.waitForURL(repository+"/releases/tag/local-fixture");
  assert.equal(external,1);
  assert.deepEqual(errors,[]);
  const result={widths,offlineState:true,fixtureNavigation:true,scriptRequests:0,defaultExternalRequests:0,apiRoutesStatus:404,rejectedMismatchedRelease:true};
  await fs.writeFile(join(evidence,"browser.json"),JSON.stringify(result,null,2)+"\n");
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
  await new Promise(done=>server.close(done));
}
