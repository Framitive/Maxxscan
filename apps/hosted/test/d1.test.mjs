import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare} from "miniflare";
import {handleLead,removeLeadByVerifiedEmail,validateLead} from "../src/leads.mjs";
import {handleEvents,relayEvents} from "../src/events.mjs";
import {verifyTurnstile} from "../src/security.mjs";
const fixture="https://launch.example.test";
const local="http://127.0.0.1:4312";
const base={email:" Fixture@Example.test ",website:"https://example.test/path?extra=hidden",
  businessType:"b2b_saas",waitlist:false,marketing:false,consentVersion:"launch-zero-v1"};
const request=(url,data,origin=url,method="POST")=>new Request(url+"/api/leads",{method,
  headers:{"Origin":origin,"Content-Type":"application/json","CF-Connecting-IP":"2001:db8::1"},
  ...(method==="POST"?{body:JSON.stringify(data)}:{})});
const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('ready')}}",
  compatibilityDate:"2026-07-22",d1Databases:{LEADS_DB:"launch-zero-local"}});
await mf.ready;
const db=await mf.getD1Database("LEADS_DB");
for(const file of ["0001_launch_leads.sql","0003_turnstile_receipts.sql"]) {
  const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
  await db.batch(sql.split(";").map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s)));
}
const env={LEADS_DB:db,RATE_KEY:crypto.randomUUID()+crypto.randomUUID(),LAUNCH_ORIGINS:fixture};
try {
  await test("validation, origins, real SQLite migration and private reads",async()=>{
    assert.equal((await handleLead(request(local,null,local,"GET"),env,{local:true})).status,405);
    assert.equal((await handleLead(request(local,base,"https://other.example"),env,{local:true})).status,403);
    assert.equal((await handleLead(request(local,base),env)).status,403);
    assert.equal((await handleLead(request(local,{...base,website:"file:///not-a-site"}),env,{local:true})).status,400);
    assert.equal((await handleLead(request(local,{...base,website:"https://example.test/"+ "a".repeat(8300)}),env,{local:true})).status,400);
    assert.equal((await handleLead(request(fixture,base),env)).status,403);
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM leads").first("n"),0);
    assert.equal(validateLead({...base,businessType:""}).icp,"UNKNOWN");
    assert.equal(validateLead({...base,businessType:"other"}).icp,"NON_ICP");
  });
  await test("dedupe, explicit permissions, campaign minimum and verified deletion",async()=>{
    const recorded=[];
    const inspectFetch=async (url,options)=>{
      assert.equal(url,"https://us.i.posthog.com/i/v1/analytics/events");
      const packet=JSON.parse(options.body);
      for(const event of packet.batch) assert.deepEqual(Object.keys(event.properties).sort(),["mode","tool_source"]);
      assert.doesNotMatch(options.body,/Fixture@|fixture@example|utm_|scanScores|challenge/);
      recorded.push(...packet.batch.map(e=>e.event));
      return Response.json({results:Object.fromEntries(packet.batch.map(e=>[e.uuid,{result:"ok"}]))});
    };
    const options={local:true,verify:async()=>true,fetcher:inspectFetch};
    const cfg={...env,POSTHOG_PROJECT_TOKEN:"non-production-test-marker"};
    const consent={...base,analyticsConsent:true,visitor:crypto.randomUUID(),firstTouch:{utm_source:"show_hn",utm_term:"pii@example.test"},
      lastTouch:{utm_source:"reddit",referrer:"https://ref.example.test/?sensitive=1"},scanScores:{seo:69,geo:36}};
    assert.equal((await handleLead(request(local,consent),cfg,options)).status,202);
    assert.equal((await handleLead(request(local,{...consent,waitlist:true}),cfg,options)).status,202);
    assert.equal((await handleLead(request(local,{...consent,waitlist:true}),cfg,options)).status,202);
    assert.deepEqual(recorded,["lead_captured","waitlist_joined"]);
    const {results}=await db.prepare("SELECT * FROM leads").all();
    assert.equal(results.length,1);
    const [row]=results;
    assert.equal(row.email,"fixture@example.test");
    assert.equal(row.website,"https://example.test");
    assert.equal(row.icp_status,"CONFIRMED_ICP");
    assert.equal(row.waitlist_joined,1);
    assert.equal(row.marketing_consent,0);
    assert.equal(row.marketing_consent_timestamp,null);
    assert.equal(row.consent_version,"launch-zero-v1");
    assert.deepEqual(JSON.parse(row.first_touch),{utm_source:"show_hn"});
    assert.deepEqual(JSON.parse(row.last_touch),{utm_source:"reddit",referrer:"https://ref.example.test"});
    assert.equal((await handleLead(request(local,{...base,email:"marketing@example.test",marketing:true}),env,options)).status,202);
    const marketing=await db.prepare("SELECT * FROM leads WHERE email=?").bind("marketing@example.test").first();
    assert.equal(marketing.marketing_consent,1);
    assert.equal(marketing.waitlist_joined,0);
    assert.equal(marketing.marketing_consent_version,"launch-zero-v1");
    assert.ok(marketing.marketing_consent_timestamp);
    await removeLeadByVerifiedEmail(db," FIXTURE@example.test ");
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM leads WHERE email=?").bind("fixture@example.test").first("n"),0);
  });
  await test("Capture v1 checks per-event status and never sends a redirect or opt-out",async()=>{
    const id=crypto.randomUUID();
    const event={id,event:"scan_started",visitor:crypto.randomUUID(),timestamp:new Date().toISOString(),first_source:"github"};
    const configured={...env,POSTHOG_PROJECT_TOKEN:"isolated-test-marker",POSTHOG_HOST:"https://eu.i.posthog.com"};
    const seen=[];
    const sender=async(url,options)=>{
      const body=JSON.parse(options.body);
      seen.push({url,method:options.method,redirect:options.redirect,sdk:options.headers["PostHog-Sdk-Info"],userAgent:options.headers["User-Agent"],properties:body.batch[0].properties});
      return Response.json({results:{[id]:{result:"drop",details:"fixture"}}});
    };
    const no=await handleEvents(request(local,{...event,consent:false}),configured,{local:true,fetcher:sender});
    assert.equal(no.status,400);
    assert.deepEqual(seen,[]);
    const staged=await handleEvents(request(local,{...event,consent:true,email:"never-forward@example.test",
      campaign:"staging-e2e",medium:"never-forward@example.test",environment:"production"}),{
      ...configured,POSTHOG_ENVIRONMENT:"staging",
    },{local:true,fetcher:async(_url,init)=>{
      const payload=JSON.parse(init.body).batch[0];
      assert.deepEqual(payload.options,{process_person_profile:false});
      assert.deepEqual(payload.properties,{tool_source:"maxxscan",mode:"official",environment:"staging",
        first_source:"github",campaign:"staging-e2e"});
      return Response.json({results:{[id]:{result:"ok"}}});
    }});
    assert.equal(staged.status,202);
    const production=await handleEvents(request(local,{...event,consent:true,environment:"staging",email:"never-forward@example.test"}),{
      ...configured,POSTHOG_ENVIRONMENT:"production",
    },{local:true,fetcher:async(_url,init)=>{
      const payload=JSON.parse(init.body).batch[0];
      assert.deepEqual(payload.options,{process_person_profile:false});
      assert.deepEqual(payload.properties,{tool_source:"maxxscan",mode:"official",environment:"production",first_source:"github"});
      return Response.json({results:{[id]:{result:"ok"}}});
    }});
    assert.equal(production.status,202);
    assert.equal(await relayEvents(configured,[event],sender),"unavailable");
    assert.deepEqual(seen,[{url:"https://eu.i.posthog.com/i/v1/analytics/events",method:"POST",redirect:"manual",
      sdk:"maxxscan/1.0.0",userAgent:"maxxscan/1.0",properties:{tool_source:"maxxscan",mode:"official",first_source:"github"}}]);
    assert.equal(await relayEvents(configured,[event],async()=>new Response(null,{status:302})),"unavailable");
    assert.equal(await relayEvents(configured,[event],async()=>Response.json({results:{[id]:{result:"ok"}}})),"accepted");
  });
  await test("rate ceilings and Turnstile response fail closed",async()=>{
    const options={local:true,verify:async()=>false};
    const observed=[];
    for(let i=0;i<8;i++) observed.push((await handleLead(request(local,base),env,options)).status);
    assert.ok(observed.includes(403) && observed.includes(429) && !observed.includes(202));
    const req=request(fixture,base);
    const secret={LEADS_DB:db,TURNSTILE_SECRET:"non-production-test-marker"};
    assert.equal(await verifyTurnstile("sample",req,secret,async()=>Response.json({success:true,challenge_ts:new Date().toISOString(),action:"maxxscan_lead",hostname:"launch.example.test"})),true);
    assert.equal(await verifyTurnstile("sample",req,secret,async()=>Response.json({success:true,challenge_ts:new Date().toISOString(),action:"other",hostname:"launch.example.test"})),false);
    assert.equal(await verifyTurnstile("sample",req,secret,async()=>Response.json({success:true,challenge_ts:new Date().toISOString(),action:"maxxscan_lead",hostname:"other.example"})),false);
    assert.equal(await verifyTurnstile("sample",req,secret,async()=>{throw Error("unavailable");}),false);
    let redirectMode;
    const redirectResult=await verifyTurnstile("redirect-fixture",req,secret,async(_url,opts)=>{
      redirectMode=opts.redirect;
      return new Response(null,{status:302,headers:{Location:"https://example.invalid/"}});
    });
    assert.equal(redirectMode,"manual");
    assert.equal(redirectResult,false);
    const racing=()=>verifyTurnstile("concurrent-fixture",req,secret,async()=>Response.json({success:true,challenge_ts:new Date().toISOString(),action:"maxxscan_scan",hostname:"launch.example.test"}),"maxxscan_scan");
    assert.deepEqual((await Promise.all([racing(),racing()])).sort(),[false,true]);
    assert.equal(await verifyTurnstile("expired-fixture",req,secret,async()=>Response.json({success:true,challenge_ts:new Date(Date.now()-301000).toISOString(),action:"maxxscan_lead",hostname:"launch.example.test"})),false);
    assert.equal((await handleEvents(request(local,{event:"lead_captured",id:crypto.randomUUID(),visitor:crypto.randomUUID(),consent:true}),env,{local:true})).status,400);
    assert.equal((await handleEvents(request(local,{event:"scan_started",id:crypto.randomUUID(),visitor:crypto.randomUUID(),consent:true}),env,{local:true})).status,202);
  });
} finally { await mf.dispose(); }
