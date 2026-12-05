import assert from "node:assert/strict";
import {readFile,mkdir} from "node:fs/promises";
import {join} from "node:path";
import {chromium} from "playwright";

const out=process.argv[2];
assert.ok(out,"Set a screenshot output directory");
await mkdir(out,{recursive:true});
const origin="https://strong-lead.fixture.invalid";
const report=JSON.parse(await readFile("contracts/samples/example-com.real.v1.json","utf8"));
const browser=await chromium.launch({channel:"chrome"});
try {
  for (const mode of ["EMAIL_REQUIRED","OPTIONAL","OSS"]) {
    const context=await browser.newContext({viewport:mode==="OPTIONAL"?{width:390,height:844}:{width:1440,height:900},acceptDownloads:true});
    const page=await context.newPage();
    const errors=[],posts=[],events=[],widgets=[],benefits=[];
    page.on("pageerror",error=>errors.push(error.message));
    const hosted=mode!=="OSS";
    await context.route("https://challenges.cloudflare.com/**",route=>route.fulfill({contentType:"text/javascript",body:`
      window.turnstile={
        render(element,opts){window.dispatchEvent(new CustomEvent("fixture-widget",{detail:opts.action}));
          this.callback=opts.callback;this.reset();return "fixture";},
        reset(){queueMicrotask(()=>this.callback("fixture-token"));}
      };
    `}));
    await page.exposeFunction("recordWidget",action=>widgets.push(action));
    await page.addInitScript(()=>window.addEventListener("fixture-widget",e=>window.recordWidget(e.detail)));
    await context.route(origin+"/**",async route=>{
      const pathname=new URL(route.request().url()).pathname;
      if(pathname==="/api/launch-events"){
        events.push(route.request().postDataJSON());
        return route.fulfill({status:202,json:{status:"accepted"}});
      }
      if(pathname==="/api/leads"){
        benefits.push({body:route.request().postDataJSON(),auth:route.request().headers().authorization});
        return route.fulfill({status:202,json:{status:"accepted",session:"a".repeat(64)}});
      }
      if(pathname==="/api/v1/scans"){
        posts.push({body:route.request().postDataJSON(),id:route.request().headers()["idempotency-key"],
          token:route.request().headers()["x-maxxscan-turnstile"]});
        if(mode==="EMAIL_REQUIRED" && posts.length===1) return route.fulfill({status:503,json:{error:{code:"unavailable"}}});
        return route.fulfill({status:202,json:{scanId:report.scanId,accessToken:"fixture-only",status:"queued",
          leadSession:mode==="EMAIL_REQUIRED"?"a".repeat(64):undefined}});
      }
      if(pathname==="/api/v1/scans/"+report.scanId) return route.fulfill({json:report});
      const file=pathname==="/"?"index.html":pathname.slice(1);
      let body=await readFile(join(hosted?"apps/hosted/dist":"apps/web/dist",file));
      if(file==="index.html" && hosted) body=body.toString().replace('data-scan-lead-mode="EMAIL_REQUIRED"', 'data-scan-lead-mode="'+mode+'"');
      return route.fulfill({contentType:file.endsWith(".js")?"text/javascript":
        file.endsWith(".css")?"text/css":file.endsWith(".json")?"application/json":"text/html",body});
    });
    await page.goto(origin+"/?utm_source=github");
    const form=page.locator("#scan-form"), email=form.locator("#scan-email");
    await form.locator("#url").fill("https://example.com/");
    assert.equal(await email.isVisible(),hosted);
    assert.equal(await page.locator("#p2-pre").count(),0);
    if(mode==="EMAIL_REQUIRED") {
      await form.getByRole("button",{name:"GET MY FREE REPORT"}).click();
      await page.getByText("Enter a valid work email.",{exact:true}).waitFor();
      assert.equal(posts.length,0);
      await page.locator("#allow-analytics").check();
      await email.fill("fixture@example.test");
      await page.screenshot({path:join(out,"hosted-form.png")});
      await form.locator("#submit").click();
      await page.getByText("The scan request was not accepted. Try again.",{exact:true}).waitFor();
      assert.equal(await page.locator("#report").isVisible(),false);
    } else if(mode==="OPTIONAL") {
      assert.equal(await email.getAttribute("required"),null);
      await page.screenshot({path:join(out,"hosted-optional-mobile.png")});
    }
    await form.locator("#submit").click();
    await page.locator("#download").waitFor({state:"visible"});
    const downloaded=page.waitForEvent("download");
    await page.locator("#download").click();
    assert.deepEqual(JSON.parse(await readFile(await (await downloaded).path(),"utf8")),report);
    assert.equal(await page.locator("#p2-post").isVisible(),hosted);
    if(hosted) {
      assert.equal(await page.locator("#p2-marketing-post").isChecked(),false);
      assert.equal(await page.locator("[data-benefit]").count(),4);
      assert.deepEqual(widgets,["maxxscan_scan"]);
    }
    if(mode==="EMAIL_REQUIRED"){
      assert.equal(posts.length,2);
      assert.equal(posts[0].id,posts[1].id);
      assert.equal(posts[1].body.email,"fixture@example.test");
      assert.equal(posts[1].body.attribution.firstTouch.utm_source,"github");
      assert.equal(await page.locator("#p2-email-post").isVisible(),false);
      for(const expected of ["scan_form_viewed","email_submitted","scan_started","scan_completed"]) {
        assert.ok(events.some(item=>item.event===expected),expected);
      }
      assert.ok(!JSON.stringify(events).includes("fixture@example.test"));
      await page.locator('[data-benefit][value="early_access"]').check();
      await page.locator("#p2-save-post").click();
      await page.getByText("Request received. Monitoring and discounts are pending.").waitFor();
      assert.equal(benefits.length,1);
      assert.deepEqual(benefits[0].body.benefits,["early_access"]);
      assert.equal(benefits[0].body.marketing,false);
      assert.equal(benefits[0].auth,"Bearer "+"a".repeat(64));
      assert.deepEqual(widgets,["maxxscan_scan"]);
      await page.screenshot({path:join(out,"hosted-report-fixture.png"),fullPage:true});
    } else {
      assert.ok(!("email" in posts[0].body));
      assert.equal(events.length,0);
    }
    assert.deepEqual(errors,[]);
    await context.close();
    console.log(mode+" browser PASS (controlled API and Turnstile fixtures)");
  }
} finally {await browser.close();}
