import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {boundedPayload,ledger,policy} from "../src/ledger.mjs";
import {Slot} from "../src/slot.mjs";

test("real SQLite transaction enforces shared admission, cost, time windows and emergency gate",()=>{
 const db=new DatabaseSync(":memory:");
 const storage={exec:(sql,...v)=>{if(!v.length && sql.includes(";")){db.exec(sql);return [];} return db.prepare(sql).all(...v);}};
 const l=ledger(storage,task=>{db.exec("BEGIN IMMEDIATE");try{const r=task();db.exec("COMMIT");return r;}catch(e){db.exec("ROLLBACK");throw e;}});
 const p=policy({EMERGENCY_KILL_SWITCH:"off",DAILY_SCAN_LIMIT:"3",PER_IP_RATE_LIMIT:"1",PER_DOMAIN_RATE_LIMIT:"1",
    MAX_CONCURRENT_SCANS:"2",MAX_CONTAINER_INSTANCES:"1",ESTIMATED_COST_LIMIT:"1",ESTIMATED_SCAN_MICRO_USD:"500000"});
 const now=Date.parse("2026-12-03T18:00:00Z");
 const row=(id,ip=id,domain=id)=>({id,token:"digest",url:"https://example.com/",ip,domain});
 assert.deepEqual(l.admit(row("disabled"),policy(),now),{error:"paused"});
 assert.deepEqual(l.admit(row("a"),p,now),{slot:0});
 assert.deepEqual(l.admit(row("b"),p,now),{error:"overloaded"});
 l.finish("a","complete",now+10000);
 assert.deepEqual(l.admit(row("b","a"),p,now),{error:"rate_limited"});
 assert.deepEqual(l.admit(row("b","b","a"),p,now),{error:"rate_limited"});
 assert.deepEqual(l.admit(row("b"),p,now),{slot:0});
 l.finish("b","partial",now+10000);
 assert.deepEqual(l.admit(row("c"),p,now),{error:"budget_limit"});
 const after=Date.parse("2027-01-01T00:00:00Z");
 const daily={...p,daily:1};
 assert.deepEqual(l.admit(row("d"),daily,after),{slot:0});
 l.finish("d","complete",after+10000);
 assert.deepEqual(l.admit(row("e"),daily,after+61000),{error:"rate_limited"});
 assert.equal(l.get("a").stage,"complete");
 assert.equal(l.get("a").url,"");
 assert.throws(()=>policy({SCAN_TIMEOUT:"-1"}),/Invalid/);
 const staging=policy({EMERGENCY_KILL_SWITCH:"off",STAGING_SCAN_ENABLED:"on",
    STAGING_TOTAL_SCAN_LIMIT:"1"});
 assert.deepEqual(l.admit(row("staging-first"),staging,after+61000),{slot:0});
 l.finish("staging-first","complete",after+71000);
 const followingMonth=Date.parse("2027-02-01T00:00:00Z");
 assert.deepEqual(l.admit(row("staging-next"),staging,followingMonth),{error:"rate_limited"});
 assert.throws(()=>policy({STAGING_SCAN_ENABLED:"on",STAGING_TOTAL_SCAN_LIMIT:"21"}),/Invalid/);
 db.close();
});

test("container adapter cold boots closed, reuses, never sleeps while busy, and restarts",async()=>{
 let starts=0,stops=0,now=0,wake,calls=0;
 const svc={running:false,start:opts=>{assert.deepEqual(opts,{enableInternet:false});starts++;svc.running=true;},
  destroy:async()=>{stops++;svc.running=false;},
  getTcpPort(port){assert.equal(port,8080);return {fetch:async(url,options)=>{
    calls++;
    if(url.endsWith("/healthz"))return Response.json({ready:true});
    if(options.method==="POST")return Response.json({scanId:"test-id",accessToken:"synthetic"},{status:202});
    return Response.json({status:"complete",engines:{fixture:"local adapter"}});
  }};}};
 const timers={deleteAlarm:async()=>{},setAlarm:async t=>{wake=t;}};
 const cfg=policy();
 const s=new Slot(svc,timers,cfg,()=>now,async ms=>{now+=ms;});
 const first=s.run("https://example.com/");
 await assert.rejects(s.run("https://example.net/"),/slot_busy/);
 await s.sleep();assert.equal(stops,0);
 assert.equal((await first).status,"complete");
 assert.equal(starts,1);
 await s.run("https://example.com/");assert.equal(starts,1);
 assert.equal(wake,60000);
 now=60000;await s.sleep();assert.equal(stops,1);
 await s.run("https://example.com/");assert.equal(starts,2);assert.equal(calls,9);
 const broken={...svc,running:false,getTcpPort:()=>({fetch:async()=>Response.json({ready:false},{status:503})})};
 const scenario=new Slot(broken,timers,{...cfg,timeout:700},()=>now,async ms=>{now+=ms;});
 await assert.rejects(scenario.run("https://example.com/"),/startup_timeout/);
 await assert.rejects(boundedPayload(new Response("x".repeat(105)),100),/response_bound/);
});
