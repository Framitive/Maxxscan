import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
const base = process.argv[2] || "http://127.0.0.1:4307/";
const dest = new URL("./p08-evidence/", import.meta.url);
await mkdir(dest, {recursive:true});
const browser = await chromium.launch({channel:"chrome",headless:true});
const results = [];
try {
  for(const width of [390,768,1440]){
    const context = await browser.newContext({viewport:{width,height:1000},acceptDownloads:true});
    const page = await context.newPage();
    const failures=[];
    const otherOrigins=[];
    page.on("request", req=> {if(new URL(req.url()).origin!==new URL(base).origin && !req.url().startsWith("blob:")) otherOrigins.push(new URL(req.url()).origin);});
    page.on("pageerror", error=>failures.push(error.message));
    page.on("response", response=> {if(response.status()>=400) failures.push(`${response.status()} ${response.url()}`);});
    const response=await page.goto(base, {waitUntil:"networkidle"});
    assert.equal(response.status(),200);
    assert.match(await page.locator("h1").textContent(),/SCAN EVERYTHING/);
    assert.equal(await page.locator("#github").isVisible(),false);
    assert.equal(await page.locator("#business").isVisible(),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.screenshot({path:new URL(`home-${width}.png`, dest).pathname.replace(/^\/(?=[A-Z]:)/i,""),fullPage:true});
    const homeAxe=await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();
    assert.deepEqual(homeAxe.violations.map(x=>x.id),[]);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(":focus").textContent(),"Skip to content");
    await page.getByRole("button",{name:"SCAN NOW"}).click();
    await page.getByRole("alert").waitFor();
    assert.equal(await page.locator("#url").getAttribute("aria-invalid"),"true");
    await page.locator("#url").fill("https://example.com/");
    await page.locator("#url").press("Enter");
    await page.getByText(/Demo scan complete/).waitFor();
    assert.equal(await page.locator("#report-url").textContent(),"https://example.com/");
    assert.equal(await page.locator(".finding").count(),2);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.screenshot({path:new URL(`report-${width}.png`, dest).pathname.replace(/^\/(?=[A-Z]:)/i,""),fullPage:true});
    await page.locator("#source").selectOption("geo-optimizer");
    assert.equal(await page.locator(".finding").count(),1);
    await page.locator(".finding summary").press("Enter");
    assert.equal(await page.locator(".finding").getAttribute("open"),"");
    await page.locator("#severity").selectOption("high");
    assert.equal(await page.locator(".finding").count(),0);
    await page.locator("#severity").selectOption("");
    await page.locator("#status").selectOption("fail");
    assert.equal(await page.locator(".finding").count(),1);
    const reportAxe=await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();
    assert.deepEqual(reportAxe.violations.map(x=>x.id),[]);
    const wait=page.waitForEvent("download");
    await page.getByRole("button",{name:"Download JSON"}).click();
    const download=await wait;
    const data=JSON.parse(await readFile(await download.path(),"utf8"));
    assert.equal(data.mode,"demo");
    assert.equal(data.report.requestedUrl,"https://example.com/");
    assert.equal(data.report.schemaVersion,"1.0");
    await page.locator("#status").selectOption("");
    await page.locator("#source").selectOption("");
    for(const [scenario, message] of [["partial","Partial report"],["failed","The demo scan failed"],["empty","No findings are available"],["unknown","Demo scan complete"]]){
      await page.locator("#scenario").selectOption(scenario);
      await page.getByText(new RegExp(message)).first().waitFor();
      if(scenario==="partial" || scenario==="unknown") assert.ok(await page.getByText("Not available",{exact:true}).count());
      if(scenario==="failed"){
        await page.getByRole("button",{name:"Retry demo scan"}).click();
        await page.getByText(/The demo scan failed/).waitFor();
        await page.screenshot({path:new URL(`failed-${width}.png`,dest).pathname.replace(/^\/(?=[A-Z]:)/i,""),fullPage:true});
      }
    }
    assert.deepEqual(failures,[]);
    assert.deepEqual(otherOrigins,[]);
    assert.equal(await page.locator(".credits a").count(),4);
    results.push({width,homepage:200,viewportNoOverflow:true,states:5,keyboard:true,filters:true,export:true,consoleErrors:0});
    await context.close();
  }
}finally{await browser.close();}
await writeFile(new URL("browser-summary.json",dest),JSON.stringify({at:new Date().toISOString(),base,results},null,2)+"\n");
console.log(JSON.stringify(results));
