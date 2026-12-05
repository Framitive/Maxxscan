import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Miniflare} from "miniflare";
import {handleLeadV2,exportVerifiedLead,readRescanWaitlist} from "../src/lead-v2.mjs";
import {removeLeadByVerifiedEmail} from "../src/leads.mjs";
import {verifyTurnstile} from "../src/security.mjs";
const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('isolate')}}",
  compatibilityDate:"2026-07-22",d1Databases:{LEADS_DB:"p2-lead"}});
await mf.ready;
const db=await mf.getD1Database("LEADS_DB");
for(const file of ["0001_launch_leads.sql","0002_lead_capture_v2.sql"]){
 const text=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
 await db.batch(text.split(";").map(x=>x.trim()).filter(Boolean).map(x=>db.prepare(x)));
}
const origin="http://127.0.0.1:4384";
const env={LEADS_DB:db,RATE_KEY:crypto.randomUUID()+crypto.randomUUID(),POSTHOG_PROJECT_TOKEN:"isolated-test-marker"};
const events=[];
const sender=async(_,args)=>{
 const body=JSON.parse(args.body);assert.doesNotMatch(args.body,/example\\.test|example\\.com|"captureStage"|"scanId"|"lead_id"|"authorization"/i);
 events.push(...body.batch);
 return Response.json({results:Object.fromEntries(body.batch.map(event=>[event.uuid,{result:"ok"}]))});
};
const opts={local:true,verify:async()=>true,fetcher:sender};
const base={captureStage:"PRE_SCAN",email:" Owner@Example.test ",website:"https://example.com/",
  marketing:false,consentVersion:"launch-zero-v1",analyticsConsent:true,visitor:crypto.randomUUID(),
  firstTouch:{utm_source:"github"},lastTouch:{utm_source:"github"}};
const request=(body,token,method="POST",same=origin)=>new Request(origin+"/api/leads",{method,headers:{
  Origin:same,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},
  ...(method==="POST"?{body:JSON.stringify(body)}:{})});
try {
 await test("V2 preserves v1 migration and scopes four benefits to the original session",async()=>{
  const pre=await handleLeadV2(request(base),env,opts);
  assert.equal(pre.status,202);
  const {session}=await pre.json();
  const {session:impostor}=await (await handleLeadV2(request({...base,marketing:true}),env,opts)).json();
  const benefits=["action_plan","rescan_alert","early_access","early_discount"];
  const post={...base,email:undefined,captureStage:"POST_SCAN",benefits,rescanConsent:true,
    marketing:true,businessType:"b2b_saas",scanId:"fixture-scan",lastTouch:{utm_source:"show_hn"}};
  assert.equal((await handleLeadV2(request(post,impostor),env,opts)).status,403);
  assert.equal((await handleLeadV2(request(post,session),env,opts)).status,202);
  assert.equal((await handleLeadV2(request(post,session),env,opts)).status,202);
  const original=await db.prepare("SELECT * FROM leads").first();
  assert.equal(original.email,"owner@example.test");
  assert.equal(original.waitlist_joined,1);
  assert.equal(original.marketing_consent,1);
  assert.equal(JSON.parse(original.first_touch).utm_source,"github");
  assert.equal(JSON.parse(original.last_touch).utm_source,"show_hn");
  const exported=await exportVerifiedLead(db,original.lead_id);
  assert.deepEqual([exported[1].results[0].capture_stage,exported[1].results[0].last_stage,
    exported[1].results[0].email_verification_status],["PRE_SCAN","POST_SCAN","UNVERIFIED"]);
  assert.equal(exported[2].results.length,4);
  assert.equal(exported[3].results.length,1);
  assert.deepEqual((await readRescanWaitlist(db)).results.map(x=>[x.lead_id,x.website]),[[original.lead_id,"https://example.com"]]);
  await assert.rejects(()=>readRescanWaitlist(db,0),RangeError);
  assert.equal(events.filter(e=>e.event==="benefit_claimed").length,4);
  assert.equal(events.filter(e=>e.event==="pre_scan_lead_captured").length,1);
  assert.equal(events.filter(e=>e.event==="marketing_consent_granted").length,1);
  assert.equal(new Set(events.map(e=>e.uuid)).size,events.length);
  assert.equal((await handleLeadV2(request({...post,benefits:[],cancelRescan:true,revokeMarketing:true,marketing:false},session),env,opts)).status,202);
  const cancelled=await db.prepare("SELECT benefit_status,alert_authorized FROM launch_lead_benefits WHERE benefit_type='rescan_alert'").first();
  assert.deepEqual(cancelled,{benefit_status:"cancelled",alert_authorized:0});
  assert.equal((await readRescanWaitlist(db)).results.length,0);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM launch_consent_events").first("n"),2);
  await removeLeadByVerifiedEmail(db,"owner@example.test");
  for(const table of ["leads","launch_lead_state","launch_lead_benefits","launch_consent_events"])
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM "+table).first("n"),0);
 });
 await test("V2 denies off-origin and public reads; production dummy keys denied",async()=>{
  assert.equal((await handleLeadV2(request(base,null,"POST","https://else.test"),env,opts)).status,403);
  assert.equal((await handleLeadV2(request(null,null,"GET"),env,opts)).status,405);
  assert.equal((await handleLeadV2(request(base),env)).status,403);
  let called=false;
  const fake=async()=>{called=true;return Response.json({success:true});};
  assert.equal(await verifyTurnstile("fixture",request(base),{TURNSTILE_SECRET:"1x0000000000000000000000000000000AA"},fake),false);
  assert.equal(called,false);
 });
} finally {await mf.dispose();}
