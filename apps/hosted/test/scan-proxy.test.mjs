import test from "node:test";
import assert from "node:assert/strict";
import {handleScan} from "../src/scans.mjs";
const page="https://launch.example.test";
const env={LAUNCH_ORIGINS:page,SCAN_INGRESS_ORIGIN:"https://gateway.example.test",
  SCAN_ACCESS_CLIENT_ID:"test-fixture-id",SCAN_ACCESS_CLIENT_SECRET:"test-fixture-marker"};
const submit=origin=>new Request(page+"/api/v1/scans",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},
  body:JSON.stringify({url:"https://example.com/"})});
test("closed scanner ingress and fixed trusted route",async()=>{
  assert.equal((await handleScan(submit(page),{})).status,403);
  assert.equal((await handleScan(submit(page),{LAUNCH_ORIGINS:page})).status,503);
  assert.equal((await handleScan(submit("https://unauthorized.example"),env)).status,403);
  const result=await handleScan(submit(page),env,undefined,async(url,options)=>{
    assert.equal(url.href,"https://gateway.example.test/api/v1/scans");
    assert.equal(options.redirect,"manual");
    assert.deepEqual(JSON.parse(options.body),{url:"https://example.com/"});
    return Response.json({status:"queued"},{status:202});
  });
  assert.equal(result.status,202);
  const redirect=await handleScan(submit(page),env,undefined,async()=>Response.json(
    {status:"unexpected"},{status:302,headers:{Location:"https://example.invalid/"}}));
  assert.equal(redirect.status,503);
  const retrieval=new Request(page+"/api/v1/scans/report-a",{headers:{"Sec-Fetch-Site":"same-origin","Authorization":"Bearer test-fixture"}});
  const report=await handleScan(retrieval,env,"report-a",async(url,options)=>{
    assert.equal(url.href,"https://gateway.example.test/api/v1/scans/report-a");
    assert.equal(options.headers.Authorization,"Bearer test-fixture");
    return Response.json({status:"complete"});
  });
  assert.equal((await report.json()).status,"complete");
});
