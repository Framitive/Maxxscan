import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {DatabaseSync} from "node:sqlite";
import {Coordinator} from "../../apps/cloudflare/src/coordinator.mjs";
import {Slot} from "../../apps/cloudflare/src/slot.mjs";
import {handleScan} from "../../apps/hosted/src/scans.mjs";

const backend=new URL(process.env.MAXXSCAN_REAL_LOCAL_ORIGIN||"http://127.0.0.1:4314");
assert.equal(backend.hostname,"127.0.0.1");
const fakePagesOrigin="https://browser.maxxscan.invalid";
const db=new DatabaseSync(":memory:");
const records=new Map();
const pending=new Set();
const storage={
  sql:{exec:(sql,...params)=>{
    if(!params.length&&sql.includes(";")){db.exec(sql);return [];}
    return db.prepare(sql).all(...params);
  }},
  transactionSync(task){
    db.exec("BEGIN IMMEDIATE");
    try{const result=task();db.exec("COMMIT");return result;}
    catch(error){db.exec("ROLLBACK");throw error;}
  },
  setAlarm:async()=>{},deleteAlarm:async()=>{}
};
const slot=new Slot({running:true,getTcpPort:()=>({fetch:(url,options)=>{
  const path=new URL(url).pathname;
  return fetch(new URL(path==="/healthz"?"/":path,backend),options);
}})},storage,{idle:60000,timeout:40000,bytes:524288});
const env={LAUNCH_ORIGINS:fakePagesOrigin,RATE_KEY:"isolated-browser-test-value-not-a-secret",
  EMERGENCY_KILL_SWITCH:"off",MAX_CONCURRENT_SCANS:"1",MAX_CONTAINER_INSTANCES:"1",
  SCAN_SLOTS:{getByName:id=>{assert.equal(id,"0");return slot;}},
  SCAN_REPORTS:{put:async(id,body)=>records.set(id,body),
    get:async id=>records.has(id)?{body:records.get(id)}:null,
    delete:async id=>records.delete(id)}
};
const gateway=new Coordinator({storage,waitUntil(task){
  pending.add(task);
  task.then(()=>pending.delete(task),()=>pending.delete(task));
}},env);
env.SCAN_GATEWAY={fetch:req=>gateway.fetch(req)};
const server=createServer(async(req,res)=>{
  try {
    const route=/^\/api\/v1\/scans(?:\/([a-zA-Z0-9_-]{1,64}))?$/.exec(req.url);
    if(!route){res.writeHead(404).end();return;}
    const headers=new Headers();
    for(const name of ["content-type","authorization","sec-fetch-site"])
      if(req.headers[name])headers.set(name,req.headers[name]);
    if(req.method==="POST"){
      headers.set("Origin",fakePagesOrigin);
      headers.set("CF-Connecting-IP","203.0.113.8");
    }
    const chunks=[];
    let bytes=0;
    for await(const chunk of req){
      bytes+=chunk.length;
      if(bytes>8192){res.writeHead(413).end();return;}
      chunks.push(chunk);
    }
    const request=new Request(fakePagesOrigin+req.url,{method:req.method,headers,
      body:req.method==="POST"?Buffer.concat(chunks):undefined});
    const response=await handleScan(request,env,route[1]);
    res.writeHead(response.status,Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
  }catch{res.writeHead(502).end();}
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
try{
  const child=spawn(process.execPath,["tests/browser/launch-zero-phase2.mjs",process.argv[2]],{
    env:{...process.env,P2_SCANNER:"http://127.0.0.1:"+server.address().port},stdio:"inherit"
  });
  const exit=await new Promise((resolve,reject)=>{child.once("error",reject);child.once("exit",resolve);});
  assert.equal(exit,0);
  assert.equal(records.size,2);
  console.log(JSON.stringify({realCompleteReports:records.size,pagesServiceBinding:true,
    hostedQuota:"real local SQLite",reportStorage:"test in-memory object store",providerTraffic:0}));
}finally{
  await new Promise(resolve=>server.close(resolve));
  await Promise.allSettled([...pending]);
  db.close();
}
