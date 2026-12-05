"""Fresh local P03 smoke. Ports are loopback and target is P02's allowed example.com."""
import concurrent.futures
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "artifacts/verification/P03"
OPENER = build_opener(ProxyHandler({}))
ENGINES = {"open-seo": 8411, "geo-optimizer": 8412}

def call(port, endpoint, body=None):
    payload = None if body is None else json.dumps(body).encode()
    request = Request(f"http://127.0.0.1:{port}{endpoint}", payload, {"Content-Type": "application/json"})
    try:
        reply = OPENER.open(request, timeout=65)
    except HTTPError as error:
        reply = error
    with reply:
        return reply.status, json.load(reply)

def write(name, value):
    (EVIDENCE / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

def verify(engine, port):
    for _ in range(140):
        try:
            status, health = call(port, "/healthz")
        except URLError:
            time.sleep(0.1)
            continue
        if status == 200 and health["engine"]["name"] == engine:
            break
        time.sleep(0.1)
    else:
        raise RuntimeError(f"{engine} did not become ready.")
    status, refused = call(port, "/internal/audit", {"url": "http://127.0.0.1/"})
    assert status == 400 and refused["error"]["code"] == "unsafe_target"
    assert refused["raw"] is None
    status, invalid = call(port, "/internal/audit", {"url": "https://example.com/", "budgetMs": 1})
    assert status == 400 and invalid["error"]["code"] == "invalid_request"
    status, deadline = call(port, "/internal/audit", {"url": "https://example.com/", "budgetMs": 100})
    assert status == 504 and deadline["error"]["code"] == "timeout"
    status, report = call(port, "/internal/audit", {"url": "https://example.com/"})
    write(f"{engine}-report.json", report)
    assert status == 200 and report["status"] == "complete", (engine, status, report.get("error"))
    assert report["engine"] == health["engine"]
    assert type(report["raw"]["score"]) in (float, int)
    assert report["error"] is None and report["durationMs"] > 0
    assert set(report["coverage"]["optional"].values()) == {"not_run"}
    return {"engine": engine, "health": 200, "private": 400, "badBudget": 400,
            "deadline": 504, "realHttp": status, "score": report["raw"]["score"],
            "durationMs": report["durationMs"], "version": report["engine"]["version"]}

def main():
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    processes = []
    logs = []
    try:
        for engine in ENGINES:
            log = (EVIDENCE / f"{engine}-service.log").open("wb")
            logs.append(log)
            process = subprocess.Popen([sys.executable, "-m", "apps.engine_api", engine],
                                       cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
            processes.append(process)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            checks = [pool.submit(verify, name, port) for name, port in ENGINES.items()]
            outcomes = [check.result() for check in checks]
        write("smoke-summary.json", {"testedAt": datetime.now(timezone.utc).isoformat(), "results": outcomes})
        print(json.dumps(outcomes))
    finally:
        for process in processes:
            if process.poll() is None:
                process.terminate()
        for process in processes:
            try:
                process.wait(timeout=7)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        for log in logs:
            log.close()

if __name__ == "__main__":
    main()
