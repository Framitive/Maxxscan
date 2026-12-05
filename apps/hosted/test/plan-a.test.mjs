import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
import {Coordinator} from "../../cloudflare/src/coordinator.mjs";
import {Slot} from "../../cloudflare/src/slot.mjs";
import {Miniflare} from "miniflare";
import {handleLeadV2} from "../src/lead-v2.mjs";
import {handleScan} from "../src/scans.mjs";

function testContext(){
  const db=new DatabaseSync(":memory:");
  const storage={
    sql:{exec:(sql,...params)=>{
      if(!params.length&&sql.includes(";")){db.exec(sql);return [];}
      return db.prepare(sql).all(...params);
    }},
    transactionSync(task){
      db.exec("BEGIN IMMEDIATE");
      try{const out=task();db.exec("COMMIT");return out;}
      catch(e){db.exec("ROLLBACK");throw e;}
    },
    setAlarm:async()=>{},deleteAlarm:async()=>{}
  };
  const pending=[];
  return {db,storage,pending,waitUntil:task=>pending.push(task)};
}

const origin="https://fixture.maxxscan.invalid";
const reportStore=new Map();
const wireHeaders={Origin:origin,"Content-Type":"application/json","CF-Connecting-IP":"203.0.113.8"};
const submit=(value="https://example.com/")=>new Request(origin+"/api/v1/scans",{method:"POST",headers:wireHeaders,body:JSON.stringify({url:value})});
const get=token=>new Request(origin+"/api/v1/scans/local",{headers:{Authorization:"Bearer "+token}});
function wired(ctx,run, extra={},staging=false){
  reportStore.clear();
  const env={
    LAUNCH_ORIGINS:origin,RATE_KEY:"only-a-local-test-key-not-for-production",
    EMERGENCY_KILL_SWITCH:"off",SCAN_TIMEOUT:"120",MAX_CONCURRENT_SCANS:"1",MAX_CONTAINER_INSTANCES:"1",
    SCAN_SLOTS:{getByName:name=>{assert.equal(name,"0");return {run};}},
    SCAN_REPORTS:{
      put:async(id,body)=>{reportStore.set(id,body);},
      get:async id=>reportStore.has(id)?{body:reportStore.get(id)}:null,
      delete:async id=>{reportStore.delete(id);}
    },
    ...extra
  };
  const coordinator=new Coordinator(ctx,env,extra.clock,staging);
  env.SCAN_GATEWAY={fetch:req=>coordinator.fetch(req)};
  return {env,coordinator};
}

test("Pages service binding maintains v1 status and fails closed on untrusted and unavailable inputs",async()=>{
  const ctx=testContext();
  let now=Date.now(), fail;
  const {env,coordinator}=wired(ctx,()=>new Promise((_,reject)=>{fail=reject;}),{clock:()=>now});
  try{
    assert.equal((await coordinator.fetch(new Request("https://scanner.service/api/v1/scans",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({url:"https://example.com/"})
    }))).status,403);
    assert.equal((await handleScan(submit("https://example.com/?api_key=synthetic"),env)).status,400);
    const accepted=await handleScan(submit(),env);
    assert.equal(accepted.status,202);
    const {scanId,accessToken}=await accepted.json();
    assert.equal((await handleScan(get("wrong"),env,scanId)).status,404);
    const waiting=await handleScan(get(accessToken),env,scanId);
    assert.equal(waiting.status,200);
    assert.equal(waiting.headers.get("Cache-Control"),"no-store");
    const pending=await waiting.json();
    assert.equal(pending.status,"running");
    assert.equal(pending.schemaVersion,"1.0");
    assert.equal(pending.engines["geo-optimizer"].engine,"geo-optimizer");
    assert.equal((await handleScan(submit(),env)).status,503);
    fail(Error("fixture failure"));
    await Promise.all(ctx.pending);
    const failed=await (await handleScan(get(accessToken),env,scanId)).json();
    assert.equal(failed.status,"failed");
    assert.equal(failed.requestedUrl,"https://example.com/");
    assert.equal(failed.engines["open-seo"].status,"not_run");
    assert.equal(failed.errors[0].code,"hosted_scan_unavailable");
    now+=31*60*1000;
    await coordinator.alarm();
    assert.equal((await handleScan(get(accessToken),env,scanId)).status,404);
  }finally{ctx.db.close();}
});

test("private www.example.com alias preserves the target and shares the apex quota",async()=>{
  const ctx=testContext();
  const dispatched=[];
  const {env}=wired(ctx,async url=>{dispatched.push(url);throw Error("isolated unit fixture");},
    {PER_DOMAIN_RATE_LIMIT:"1",clock:()=>60_000},true);
  try {
    const denied=await handleScan(submit("https://www.example.org/"),env);
    assert.equal(denied.status,403);
    assert.equal((await denied.json()).error.code,"staging_target_not_approved");
    const accepted=await handleScan(submit("https://www.example.com/"),env);
    assert.equal(accepted.status,202);
    await Promise.all(ctx.pending);
    assert.deepEqual(dispatched,["https://www.example.com/"]);
    const apex=await handleScan(submit("https://example.com/"),env);
    assert.equal(apex.status,429);
    assert.equal((await apex.json()).error.code,"rate_limited");
  } finally {ctx.db.close();}
});

test("terminal R2 outages remain retryable and recover without losing the accepted handle",async()=>{
  const fixture=JSON.parse(await readFile(new URL("../../../contracts/samples/example-com.real.v1.json",import.meta.url),"utf8"));
  const ctx=testContext();
  const {env}=wired(ctx,async()=>fixture);
  try{
    const admission=await handleScan(submit(),env);
    const {scanId,accessToken}=await admission.json();
    await Promise.all(ctx.pending);
    const read=()=>handleScan(get(accessToken),env,scanId);
    const lookup=env.SCAN_REPORTS.get;
    for (const temporary of [async()=>{throw Error("temporary test fixture");},async()=>null]){
      env.SCAN_REPORTS.get=temporary;
      const status=await read();
      assert.equal(status.status,503);
      assert.equal((await status.json()).error.code,"report_temporarily_unavailable");
    }
    env.SCAN_REPORTS.get=lookup;
    assert.deepEqual(await (await read()).json(),{...fixture,scanId});
  }finally{ctx.db.close();}
});

test("v1 report transport through Pages and coordinator using real local engines",{
  skip:!process.env.MAXXSCAN_REAL_LOCAL_ORIGIN,timeout:120000
},async()=>{
  const ctx=testContext();
  const actual=new URL(process.env.MAXXSCAN_REAL_LOCAL_ORIGIN);
  assert.equal(actual.hostname,"127.0.0.1");
  const slot=new Slot({
    running:true,
    getTcpPort:()=>({fetch:(url,options)=>{
      const path=new URL(url).pathname;
      return fetch(new URL(path==="/healthz"?"/":path,actual),options);
    }})
  },ctx.storage,{timeout:100000,idle:60000,bytes:524288});
  const {db,mf}=await leadDatabase();
  const {env}=wired(ctx,url=>slot.run(url),{LEADS_DB:db,LEAD_CAPTURE_V2:"1"});
  try {
    const reply=await handleScan(submitLead(key(),"real-run@example.test"),env,undefined,fetch,{verify:async()=>true});
    assert.equal(reply.status,202);
    const {scanId,accessToken}=await reply.json();
    assert.equal((await (await handleScan(get(accessToken),env,scanId)).json()).status,"running");
    await Promise.all(ctx.pending);
    const response=await handleScan(get(accessToken),env,scanId);
    assert.equal(response.status,200);
    const json=await response.text();
    assert.equal(json,reportStore.get(scanId));
    const complete=JSON.parse(json);
    assert.equal(complete.status,"complete");
    assert.equal(complete.scanId,scanId);
    assert.equal(complete.requestedUrl,"https://example.com/");
    assert.equal(Object.values(complete.engines).every(v=>v.status==="complete"&&v.findings.length>0),true);
    assert.ok(!json.includes(accessToken));
    console.log(JSON.stringify({source:"live local Compose through unified Pages scan, isolated D1, fixture Turnstile and candidate coordinator; test report storage",
      scores:Object.fromEntries(Object.entries(complete.engines).map(([id,v])=>[id,v.score])),
      findings:Object.values(complete.engines).reduce((n,v)=>n+v.findings.length,0)}));
  }finally{await mf.dispose();ctx.db.close();}
});

async function leadDatabase() {
  const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response()}}",
    compatibilityDate:"2026-07-22",d1Databases:{LEADS_DB:"strong-lead"}});
  const db=await mf.getD1Database("LEADS_DB");
  for(const file of ["0001_launch_leads.sql","0002_lead_capture_v2.sql","0003_turnstile_receipts.sql","0004_scan_submissions.sql"]) {
    const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
    await db.batch(sql.split(";").map(x=>x.trim()).filter(Boolean).map(x=>db.prepare(x)));
  }
  return {db,mf};
}

const key=()=>Date.now()+"-"+crypto.randomUUID();
function submitLead(id,email,challenge="fixture-token",touch,options={}) {
  return new Request(origin+"/api/v1/scans",{method:"POST",headers:{...wireHeaders,
    "Idempotency-Key":id,...(challenge?{"X-Maxxscan-Turnstile":challenge}:{})},body:JSON.stringify({
    url:"https://example.com/",email,attribution:touch,...options
  })});
}

test("hosted scan gates dispatch on email, verification and D1; retry uses one admission",async()=>{
  const ctx=testContext();
  const {db,mf}=await leadDatabase();
  const fixture=JSON.parse(await readFile(new URL("../../../contracts/samples/example-com.real.v1.json",import.meta.url),"utf8"));
  let jobs=0,redemptions=0;
  const {env}=wired(ctx,async()=>{jobs++;return fixture;},{LEADS_DB:db,LEAD_CAPTURE_V2:"1"});
  const options={verify:async(token,_request,_env,_fetch,action)=>{
    assert.equal(action,"maxxscan_scan");redemptions++;return token==="fixture-token";
  }};
  const send=(request)=>handleScan(request,env,undefined,fetch,options);
  const owner="owner@example.test";
  try {
    assert.equal((await send(submitLead(key()))).status,400);
    assert.equal((await send(submitLead(key(),"not-email"))).status,400);
    assert.equal((await send(submitLead(key(),owner,null))).status,403);
    env.LEADS_DB={prepare:db.prepare.bind(db),batch:async()=>{throw Error("injected atomic D1 write error");}};
    assert.equal((await send(submitLead(key(),owner))).status,503);
    assert.equal(jobs,0);
    assert.equal(await db.prepare("SELECT count(*) AS n FROM leads").first("n"),0);
    env.LEADS_DB=db;
    const visitor=crypto.randomUUID(),id=key(),gateway=env.SCAN_GATEWAY;
    const campaign=(last)=>({analyticsConsent:true,visitor,firstTouch:{utm_source:"github"},lastTouch:{utm_source:last}});
    env.SCAN_GATEWAY={fetch:async request=>{
      assert.deepEqual(await request.clone().json(),{url:"https://example.com/"});
      await gateway.fetch(request);
      throw Error("accepted upstream, response lost");
    }};
    const first=await send(submitLead(id," Owner@Example.test ","fixture-token",campaign("github")));
    assert.equal(first.status,503);
    await Promise.all(ctx.pending);
    assert.equal(jobs,1);
    env.SCAN_GATEWAY=gateway;
    const retry=await send(submitLead(id,owner,null,campaign("github")));
    assert.equal(retry.status,202);
    const accepted=await retry.json();
    assert.equal(redemptions,3);
    assert.equal((await send(submitLead(id,"other@example.test"))).status,409);
    assert.equal((await (await handleScan(get(accepted.accessToken),env,accepted.scanId)).json()).status,"complete");
    const duplicate=await send(submitLead(key(),owner,"fixture-token",campaign("show_hn")));
    assert.equal(duplicate.status,202);
    await Promise.all(ctx.pending);
    assert.equal(jobs,2);
    assert.equal(await db.prepare("SELECT count(*) AS n FROM leads").first("n"),1);
    const lead=await db.prepare("SELECT marketing_consent,first_touch,last_touch FROM leads").first();
    assert.equal(lead.marketing_consent,0);
    assert.equal(JSON.parse(lead.first_touch).utm_source,"github");
    assert.equal(JSON.parse(lead.last_touch).utm_source,"show_hn");
    const benefits=async token=>handleLeadV2(new Request(origin+"/api/leads",{method:"POST",headers:{
      ...wireHeaders,Authorization:"Bearer "+token
    },body:JSON.stringify({captureStage:"POST_SCAN",consentVersion:"launch-zero-v1",marketing:true,benefits:[]})}),
    env,{verify:()=>{throw Error("second challenge must not be redeemed");}});
    assert.equal((await benefits((await duplicate.json()).leadSession)).status,403);
    assert.equal((await benefits(accepted.leadSession)).status,202);
    assert.equal(await db.prepare("SELECT marketing_consent FROM leads").first("marketing_consent"),1);
    env.MAXXSCAN_PRE_SCAN_LEAD_MODE="OPTIONAL";
    assert.equal((await send(submitLead(key()))).status,202);
    await Promise.all(ctx.pending);
    assert.equal(await db.prepare("SELECT count(*) AS n FROM leads").first("n"),1);
  } finally {await mf.dispose();ctx.db.close();}
});
