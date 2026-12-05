"""Independent C01–C09 verification of the frozen unified API."""
import importlib.util
import json
import re
import socketserver
import sys
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from apps.api.mapping import normalize_report
from scripts.export_api_contracts import schema_documents

spec = importlib.util.spec_from_file_location("p05_live_helpers", ROOT / "tests/check-unified-api.py")
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)
EVIDENCE = ROOT / "artifacts/verification/P06"
PORT, TARGET = live.PORT, live.TARGET
CAUSES = {}

def save(name, payload):
    (EVIDENCE / name).write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

def load(name):
    return json.loads((EVIDENCE / name).read_text(encoding="utf-8-sig"))

@contextmanager
def services(*engines):
    from contextlib import ExitStack
    with ExitStack() as scope:
        for engine in engines:
            scope.enter_context(live.service("apps.engine_api",engine,evidence=EVIDENCE))
            live.ready(live.ENGINE_PORTS[engine])
        yield

class SlowFault(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.settimeout(5)
        self.request.recv(4096)
        time.sleep(4)

class FaultServer(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True

@contextmanager
def slow_engine(engine):
    with FaultServer(("127.0.0.1",live.ENGINE_PORTS[engine]),SlowFault) as listener:
        thread = threading.Thread(target=listener.serve_forever)
        thread.start()
        try:
            yield
        finally:
            listener.shutdown()
            thread.join(5)

def scan(name, engines):
    path, secret = live.submit()
    report, history = live.terminal(path, secret)
    assert report["status"] == name
    assert len([e for e in report["engines"].values() if e["status"]=="complete"]) == engines
    save(f"{name}-report.json",report)
    return report, history

def assert_failure(row, code):
    assert row["score"] is None and row["scoreScale"] is None
    assert row["errors"][0]["code"] == code, row["errors"]
    assert row["status"] in ("failed","timeout")

def verify_real():
    raw = {}
    with services("open-seo","geo-optimizer"):
        with live.service("apps.api", "--rate-per-minute", "20", evidence=EVIDENCE):
            live.ready(PORT)
            for engine, port in live.ENGINE_PORTS.items():
                status, output, _ = live.call(port,"POST","/internal/audit",{"url":TARGET})
                assert status == 200 and output["status"] == "complete"
                raw[engine] = output
                save(f"{engine}-original.json",output)
            report, history = scan("complete",2)
            assert "running" in history and report["resolvedUrl"] == raw["open-seo"]["raw"]["finalUrl"]
            for engine, item in report["engines"].items():
                source = raw[engine]["engine"]
                assert item["engineVersion"] == source["version"] and item["engineCommit"] == source["upstreamCommit"]
                assert item["score"] == raw[engine]["raw"]["score"]
                assert item["scoreScale"] == {"min":0.0,"max":100.0}
                assert item["coverage"]["optional"] == raw[engine]["coverage"]["optional"]
                native = raw[engine]["raw"]["checks"]
                ids = {entry["id"] for entry in native} if engine=="open-seo" else set(native)
                normalized = {item["source"]["ruleId"] for item in item["findings"]}
                assert ids <= normalized
                assert all(value == "not_run" for value in item["coverage"]["optional"].values())
    text = (EVIDENCE/"apps-api---rate-per-minute.log").read_text()
    intervals = {}
    for phase, instant, handle, engine in re.findall(r"engine_(start|finish) t=(\S+) scan=(\S+) engine=(\S+)", text):
        if handle == report["scanId"]:
            intervals.setdefault(engine,{})[phase] = instant
    assert set(intervals) == set(live.ENGINE_PORTS)
    overlap = (min(datetime.fromisoformat(i["finish"]) for i in intervals.values())
               - max(datetime.fromisoformat(i["start"]) for i in intervals.values())).total_seconds()
    assert overlap > 0
    save("parallel-intervals.json",{"overlapSeconds":overlap,"intervals":intervals})
    CAUSES.update(C01="Live path returned a dual-engine complete report", C02="Scores, scales, versions and rule IDs match independent native calls",
                  C06=f"{overlap:.3f}s observed overlap",C09="Both engines run without paid keys and mark optional signals not_run")
    return raw

def verify_mapping(raw):
    source_open, source_geo = raw["open-seo"], raw["geo-optimizer"]
    source_open["raw"]["checks"] = [
        {"id":"shared-signal","category":"content","title":"Shared signal","status":"pass"},
        {"id":"no-measurement","category":"content","title":"No measurement","status":"info"},
    ]
    source_geo["raw"]["checks"] = {"shared-signal":{"passed":False,"details":{"scope":"fixture"}},"unmeasured":{"passed":None}}
    a = normalize_report("open-seo",source_open,TARGET,1)
    b = normalize_report("geo-optimizer",source_geo,TARGET,1)
    shared = [x for x in [*a.findings,*b.findings] if x.source.ruleId=="shared-signal"]
    assert {x.status for x in shared} == {"pass","fail"}
    assert len({x.id for x in shared}) == len({x.source.engine for x in shared}) == 2
    assert all(next(x for x in report.findings if x.source.ruleId==key).status=="unknown"
               for report,key in [(a,"no-measurement"),(b,"unmeasured")])
    save("mapping-boundary.json", {"case":"edited native copies, local mapping only","findings":[x.model_dump() for x in [*a.findings,*b.findings]]})
    CAUSES["C03"]="Both conflicting rules and both unknown signals preserved"

def verify_failures():
    with services("open-seo"):
        with live.service("apps.api", "--engine-seconds","2.5","--scan-seconds","3.5",evidence=EVIDENCE):
            live.ready(PORT)
            report,_=scan("partial",1)
            assert_failure(report["engines"]["geo-optimizer"],"not_ready")
            with slow_engine("geo-optimizer"):
                report,_=scan("partial",1)
                assert_failure(report["engines"]["geo-optimizer"],"timeout")
                save("partial-timeout.json",report)
    CAUSES["C04"]="Stopped and slow GEO both yielded partial with null failed side"
    with live.service("apps.api","--engine-seconds","3","--scan-seconds","0.25",evidence=EVIDENCE):
        live.ready(PORT)
        with slow_engine("geo-optimizer"), slow_engine("open-seo"):
            report,_=scan("failed",0)
            assert len(report["errors"]) == 2
            for item in report["engines"].values():
                assert_failure(item,"scan_deadline")
        report,_=scan("failed",0)
        assert len(report["errors"]) == 2 and all(item["score"] is None for item in report["engines"].values())
    CAUSES["C05"]="Stopped both real engines and verified two null scores and two errors"

def verify_lifetime():
    with live.service("apps.api","--ttl-seconds","1","--max-reports","2","--rate-per-minute","30",evidence=EVIDENCE):
        live.ready(PORT)
        path_a, token_a = live.submit()
        path_b, token_b = live.submit()
        assert token_a != token_b and path_a != path_b
        for path, wrong in ((path_a,token_b),(path_b,token_a),(path_a,"bad")):
            code, payload, cache = live.call(PORT,"GET",path,bearer=wrong)
            assert code==404 and payload["error"]["code"]=="scan_not_found" and cache=="no-store"
        assert live.call(PORT,"GET",path_b)[0]==404
        for path,token in [(path_a,token_a),(path_b,token_b)]:
            live.terminal(path,token)
        time.sleep(1.15)
        assert live.call(PORT,"GET",path_a,bearer=token_a)[0]==404
        assert live.call(PORT,"GET",path_b,bearer=token_b)[0]==404
        next_path,next_token=live.submit()
        live.terminal(next_path,next_token)
    with live.service("apps.api","--ttl-seconds","300",evidence=EVIDENCE):
        live.ready(PORT)
        persistent_path,persistent_token=live.submit()
        live.terminal(persistent_path,persistent_token)
    with live.service("apps.api","--ttl-seconds","300",evidence=EVIDENCE):
        live.ready(PORT)
        assert live.call(PORT,"GET",persistent_path,bearer=persistent_token)[0]==404
    CAUSES["C07"]="Access scoped to one token; expiry freed capacity; API restart discarded valid report"

def verify_limits():
    with live.service("apps.api","--rate-per-minute","1","--engine-seconds","2",evidence=EVIDENCE):
        live.ready(PORT)
        for invalid in ({"url":"http://127.0.0.1/"},{"url":TARGET,"arbitraryOption":True},{"url":0}):
            status, output, _ = live.call(PORT,"POST","/api/v1/scans",invalid)
            assert status==400 and set(output["error"])=={"code","message","engine"}
        live.submit()
        status,output,_=live.call(PORT,"POST","/api/v1/scans",{"url":TARGET})
        assert status==429 and output["error"]["code"]=="rate_limited"
    with slow_engine("geo-optimizer"),slow_engine("open-seo"):
        with live.service("apps.api","--concurrency","1","--queue-size","1","--engine-seconds","3",evidence=EVIDENCE):
            live.ready(PORT)
            path,token=live.submit()
            for _ in range(35):
                status,entry,_=live.call(PORT,"GET",path,bearer=token)
                if status==200 and entry["status"]=="running":
                    break
                time.sleep(0.025)
            else:
                raise AssertionError("First scan did not enter running")
            live.submit()
            status,body,_=live.call(PORT,"POST","/api/v1/scans",{"url":TARGET})
            assert status==503 and body["error"]["code"]=="overloaded"
    CAUSES["C08"]="Invalid body/URL 400, rate limit 429 and bounded backlog 503 were observed"

def main():
    EVIDENCE.mkdir(parents=True,exist_ok=True)
    for name,value in schema_documents().items():
        assert json.loads((ROOT/"contracts"/name).read_text()) == value
    raw=verify_real()
    verify_mapping(raw)
    verify_failures()
    verify_lifetime()
    verify_limits()
    assert len(CAUSES)==9
    save("verification-summary.json",{"testedAt":datetime.now(timezone.utc).isoformat(),"checks":dict(sorted(CAUSES.items()))})
    print(json.dumps(CAUSES))

if __name__=="__main__":
    main()
