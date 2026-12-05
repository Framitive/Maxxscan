"""Run P05 against the real unified API and actual loopback engine processes."""
import http.client
import json
import subprocess
import sys
import time
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "artifacts/verification/P05"
TARGET = "https://example.com/"
PORT = 8400
ENGINE_PORTS = {"open-seo":8411, "geo-optimizer":8412}

def call(port, method, endpoint, value=None, bearer=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    headers = {"Content-Type":"application/json"}
    if bearer is not None:
        headers["Authorization"] = f"Bearer {bearer}"
    try:
        conn.request(method, endpoint, body=json.dumps(value) if value is not None else None, headers=headers)
        response = conn.getresponse()
        return response.status, json.loads(response.read()), response.getheader("Cache-Control")
    finally:
        conn.close()

@contextmanager
def service(module, *args, evidence=EVIDENCE):
    with (evidence / ("-".join([module.replace(".", "-"), *args[:1]]) + ".log")).open("wb") as log:
        process = subprocess.Popen([sys.executable,"-m",module,*args], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
        try:
            yield process
        finally:
            if process.poll() is None:
                process.terminate()
            try:
                process.wait(8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(8)

def ready(port, path="/healthz", expected=200):
    for _ in range(175):
        try:
            status, body, _ = call(port, "GET", path)
            if status == expected:
                return body
        except OSError:
            pass
        time.sleep(0.08)
    raise AssertionError(f"{port}{path} never returned {expected}")

def submit(port=PORT, url=TARGET):
    status, submitted, cache = call(port,"POST","/api/v1/scans",{"url":url})
    assert status == 202 and cache == "no-store", (status, submitted)
    assert set(submitted) == {"scanId","accessToken","status"}
    assert len(submitted["accessToken"]) >= 43
    return "/api/v1/scans/" + submitted["scanId"], submitted["accessToken"]

def terminal(path, token, port=PORT, timeout=65):
    end = time.monotonic() + timeout
    states = []
    while time.monotonic() < end:
        status, report, cache = call(port,"GET",path,bearer=token)
        assert status == 200 and cache == "no-store" and "accessToken" not in report
        if not states or states[-1] != report["status"]:
            states.append(report["status"])
        if report["status"] in ("complete","partial","failed"):
            return report, states
        time.sleep(0.06)
    raise AssertionError("Scan did not reach a terminal state before the test deadline")

def run_case(name, engine_count):
    path, token = submit()
    assert call(PORT,"GET",path)[0] == 404
    assert call(PORT,"GET",path,bearer="invalid")[0] == 404
    report, status_history = terminal(path, token)
    assert report["schemaVersion"] == "1.0" and report["status"] == name, report["status"]
    assert report["requestedUrl"] == TARGET and report["completedAt"]
    assert sum(row["status"] == "complete" for row in report["engines"].values()) == engine_count
    for engine in report["engines"].values():
        if engine["status"] == "complete":
            assert isinstance(engine["score"],(int,float)) and engine["findings"]
            assert all(row["source"]["engine"] == engine["engine"] for row in engine["findings"])
        else:
            assert engine["score"] is None and engine["errors"]
        assert set(engine["coverage"]["optional"].values()) == {"not_run"}
    (EVIDENCE / f"{name}-report.json").write_text(json.dumps(report,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
    return {"status":name,"engineCount":engine_count,"observedStates":status_history,"scanId":report["scanId"]}

def main():
    EVIDENCE.mkdir(parents=True,exist_ok=True)
    with service("apps.api","--rate-per-minute","20"):
        ready(PORT)
        results = []
        with service("apps.engine_api","open-seo"):
            ready(ENGINE_PORTS["open-seo"])
            with service("apps.engine_api","geo-optimizer"):
                ready(ENGINE_PORTS["geo-optimizer"])
                assert ready(PORT,"/internal/readiness")["status"] == "ready"
                results.append(run_case("complete",2))
            assert ready(PORT,"/internal/readiness",503)["error"]["code"] == "engines_unavailable"
            results.append(run_case("partial",1))
        results.append(run_case("failed",0))
    (EVIDENCE/"report-summary.json").write_text(json.dumps({"testedAt":datetime.now(timezone.utc).isoformat(),"cases":results},indent=2)+"\n")
    print(json.dumps(results))

if __name__ == "__main__":
    main()
