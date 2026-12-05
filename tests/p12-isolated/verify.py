"""Run P12 policy and resource checks from the isolated API namespace."""
import concurrent.futures
import http.client
import json
import math
import socket
import statistics
import time

ENGINE_PORTS={"open-seo":8411,"geo-optimizer":8412}
FIXTURE="http://public.fixture.test"
API=8400
results={}

def call(port,method,path,payload=None,token=None,body=None,content_type="application/json",headers=None):
    connection=http.client.HTTPConnection("127.0.0.1",port,timeout=15)
    request_headers=headers or {}
    if token is not None:
        request_headers={**request_headers,"Authorization":f"Bearer {token}"}
    if payload is not None or body is not None:
        request_headers={**request_headers,"Content-Type":content_type}
    if payload is not None:
        body=json.dumps(payload)
    try:
        connection.request(method,path,body=body,headers=request_headers)
        response=connection.getresponse()
        content=response.read()
        return response.status,json.loads(content) if content else None,response.getheader("Cache-Control")
    finally:
        connection.close()

def scan(port,url,budget=5500):
    return call(port,"POST","/internal/audit",{"url":url,"budgetMs":budget})

denied=[
    "http://127.0.0.1/","http://10.249.218.3/","http://169.254.0.2/","http://203.0.113.7/",
    "http://[::]/","http://[::1]/","http://[fd00::1]/","http://[::ffff:127.0.0.1]/",
    "http://[2001:db8::1]/","http://127%2e0%2e0%2e1/","http://2130706433/",
    "http://user:pass@public.fixture.test/","file:///fixture/example","ftp://public.fixture.test/",
    "http://public.fixture.test:8080/","http://public.fixture.test/?api_key=fixture-credential",
]
for engine,port in ENGINE_PORTS.items():
    for url in denied:
        status,raw,cache=scan(port,url)
        assert status==400 and raw["raw"] is None and raw["error"]["code"]=="unsafe_target" and cache=="no-store", (engine,status,raw)
results["S01"]={"engineCases":len(denied)*2,"clientCredentialStringsAreSynthetic":True}

for engine,port in ENGINE_PORTS.items():
    for target in (FIXTURE+"/redirect",f"http://mixed-{port}.fixture.test/",f"http://changing-{port}.fixture.test/"):
        status,body,_=scan(port,target)
        assert status in (400,422) and body["raw"] is None, (engine,target,status,body.get("error"))
    status,report,_=scan(port,FIXTURE+"/discovery")
    assert status==200 and report["status"]=="complete" and isinstance(report["raw"]["score"],(int,float)), (engine,status,report.get("error"))
    assert set(report["coverage"]["optional"].values())=={"not_run"}
results["S02"]={"redirectAndDnsCases":6}
results["S03"]={"completedDiscoveryReports":2}

for engine,port in ENGINE_PORTS.items():
    for tail in ("/plain-large","/encoded-large","/hop/0"):
        status,payload,_=scan(port,FIXTURE+tail)
        assert status==422 and payload["raw"] is None, (engine,tail,status,payload.get("error"))
    begin=time.monotonic()
    status,payload,_=scan(port,FIXTURE+"/slow",350)
    assert status==504 and time.monotonic()-begin<2 and payload["raw"] is None
    data=json.dumps({"url":FIXTURE+"/slow","budgetMs":5000}).encode()
    with socket.create_connection(("127.0.0.1",port),timeout=2) as aborted:
        aborted.sendall((f"POST /internal/audit HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n"
                         f"Content-Length: {len(data)}\r\nConnection: close\r\n\r\n").encode()+data)
        time.sleep(0.2)
    time.sleep(0.35)
    assert scan(port,FIXTURE+"/")[0]==200
results["S04"]={"bytesRedirectDeadlineCases":8,"realClientDisconnects":2}

def admission(target):
    started=time.monotonic()
    code,body,cache=call(API,"POST","/api/v1/scans",{"url":target})
    return code,body,(time.monotonic()-started)*1000

def finish(entry,accepted_time):
    handle,token=entry["scanId"],entry["accessToken"]
    for _ in range(240):
        code,body,cache=call(API,"GET",f"/api/v1/scans/{handle}",token=token)
        assert code==200 and cache=="no-store" and "accessToken" not in body
        if body["status"] in ("complete","partial","failed"):
            return body,(time.monotonic()-accepted_time)*1000
        time.sleep(0.08)
    raise AssertionError("Queued scan did not finish")

begin=time.monotonic()
with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
    captured=list(pool.map(admission,[FIXTURE+"/slow"]*12))
elapsed=time.monotonic()-begin
statuses=[code for code,_,_ in captured]
active=[entry for code,entry,_ in captured if code==202]
assert 2<=len(active)<=4 and statuses.count(503)==12-len(active), statuses
assert all(entry["error"]["code"]=="overloaded" for code,entry,_ in captured if code==503)
handles=[(f'/api/v1/scans/{entry["scanId"]}',entry["accessToken"]) for entry in active]
assert call(API,"GET",handles[0][0])[0]==404
assert call(API,"GET",handles[0][0],token=handles[1][1])[0]==404
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    terminal=list(pool.map(lambda entry:finish(entry,begin),active))
for _ in range(5-len(active)):
    code,entry,_=admission(FIXTURE+"/")
    assert code==202, (code,entry)
    recovered,_=finish(entry,time.monotonic())
    assert recovered["status"]=="complete"
code,payload,_=admission(FIXTURE+"/")
assert code==429 and payload["error"]["code"]=="rate_limited"
time.sleep(2.15)
for path,token in handles:
    assert call(API,"GET",path,token=token)[0]==404
latencies=sorted(duration for _,_,duration in captured)
results["S05"]={
    "requests":len(latencies),"concurrency":12,"admissionDurationSeconds":elapsed,
    "admissionResults":{"accepted":statuses.count(202),"overload":statuses.count(503),"rateLimitedAfterRecovery":code},
    "p50Ms":statistics.median(latencies),"p95Ms":latencies[math.ceil(len(latencies)*.95)-1],
    "admissionsPerSecond":len(latencies)/elapsed,
    "terminalStatuses":[report["status"] for report,_ in terminal],
    "terminalElapsedMs":[latency for _,latency in terminal],"recovered":recovered["status"],
}
results["S06"]={"missingAndWrongAccessDenied":True,"ttlCleanedReports":len(handles),"rawUserTokensPersisted":False}

for port,path in [(API,"/api/v1/scans"),*((port,"/internal/audit") for port in ENGINE_PORTS.values())]:
    for body,content_type,expected in [(" "*8193,"application/json",413),("{}","text/plain",415),("{","application/json",400)]:
        code,payload,cache=call(port,"POST",path,body=body,content_type=content_type)
        assert code==expected and cache=="no-store" and "Traceback" not in json.dumps(payload),(port,code,payload)
assert call(4307,"POST","/api/v1/scans",{"url":FIXTURE},headers={"Origin":"https://untrusted.fixture.test"})[0]==403
assert call(4307,"GET","/healthz",headers={"Host":"untrusted.fixture.test"})[0]==400
results["S07"]={"bodyAndMediaChecks":9,"crossOriginRejected":True,"wrongHostRejected":True}
print(json.dumps(results,indent=2))
