"""Independent P04 checks for production-default adapters."""
import concurrent.futures
import http.client
import json
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "artifacts/verification/P04"
ENGINE_PORTS = {"open-seo": 8411, "geo-optimizer": 8412}
TARGET = "https://example.com/"

def record(name, value):
    (EVIDENCE / name).write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

def request(port, route, payload=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=65)
    try:
        params = {} if payload is None else {"body": json.dumps(payload), "headers": {"Content-Type": "application/json"}}
        conn.request("GET" if payload is None else "POST", route, **params)
        response = conn.getresponse()
        return response.status, json.loads(response.read())
    finally:
        conn.close()

def scan(port, url=TARGET, budget=45000):
    return request(port, "/internal/audit", {"url": url, "budgetMs": budget})

def wait_ready(process, port, engine):
    end = time.monotonic() + 14
    while time.monotonic() < end and process.poll() is None:
        try:
            status, health = request(port, "/healthz")
            if status == 200 and health["engine"]["name"] == engine:
                return health
        except OSError:
            pass
        time.sleep(0.08)
    raise AssertionError(f"{engine} did not become ready.")

@contextmanager
def engine_process(engine, attempt):
    log_path = EVIDENCE / f"{engine}-{attempt}.log"
    with log_path.open("wb") as log:
        process = subprocess.Popen([sys.executable, "-m", "apps.engine_api", engine], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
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

def cancelled_client(port):
    payload = json.dumps({"url": TARGET, "budgetMs": 45000}).encode("ascii")
    req = ("POST /internal/audit HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n"
           f"Content-Length: {len(payload)}\r\nConnection: close\r\n\r\n").encode("ascii") + payload
    with socket.create_connection(("127.0.0.1", port),timeout=2) as client:
        client.sendall(req)
        time.sleep(0.2)

def assert_error(reply, http, code):
    status, payload = reply
    assert status == http and payload["error"]["code"] == code, (status, payload)
    assert payload.get("raw") is None

def actual_checks(engine, port):
    result = {"engine": engine}
    with engine_process(engine, "cold") as process:
        identity = wait_ready(process, port, engine)
        result["health"] = identity
        if sys.platform == "win32":
            tcp = subprocess.check_output(["netstat", "-ano", "-p", "tcp"], text=True)
            listeners = [
                parts[1] for line in tcp.splitlines() if len(parts := line.split()) >= 5
                and parts[1].endswith(f":{port}") and parts[3] == "LISTENING"
            ]
            assert listeners == [f"127.0.0.1:{port}"], listeners
            result["listen"] = listeners[0]
        status, report = scan(port)
        assert status == 200 and report["status"] == "complete"
        assert report["engine"] == identity["engine"] and isinstance(report["raw"]["score"], (int, float))
        score = report["raw"]["score"]
        assert all(value == "not_run" for value in report["coverage"]["optional"].values())
        record(f"{engine}-real.json", report)
        result["real"] = {"status": status, "score": score, "durationMs": report["durationMs"]}
        assert_error(scan(port, "not a URL"), 400, "unsafe_target")
        assert_error(scan(port, "http://127.0.0.1/"), 400, "unsafe_target")
        assert_error(scan(port, TARGET, 100), 504, "timeout")
        result["inputChecks"] = {"invalid": 400, "private": 400, "deadline": 504}

        cancelled_client(port)
        time.sleep(0.25)
        first = TARGET + "?maxxscan-verification=a"
        second = TARGET + "?maxxscan-verification=b"
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(scan, port, item) for item in (first, second)]
            replies = [job.result() for job in jobs]
        assert all(code == 200 and data["status"] == "complete" for code, data in replies), [code for code, _ in replies]
        outputs = [data["raw"] for _, data in replies]
        assert [item["url"] for item in outputs] == [first, second], [item["url"] for item in outputs]
        if engine == "open-seo":
            assert outputs[0]["id"] != outputs[1]["id"]
        record(f"{engine}-parallel.json", [data for _, data in replies])
        result["parallel"] = {"httpCodes": [code for code,_ in replies], "distinctUrls": True, "afterClientDisconnect": True}

    try:
        request(port, "/healthz")
        raise AssertionError("Stopped engine is still reachable.")
    except OSError:
        pass
    with engine_process(engine, "restart") as restart:
        result["restart"] = wait_ready(restart, port, engine)
    return result

def main():
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(actual_checks, key, port) for key, port in ENGINE_PORTS.items()]
        outcomes = [job.result() for job in jobs]
    record("live-default-checks.json", {"testedAt": datetime.now(timezone.utc).isoformat(), "candidate": "b78ed74", "results": outcomes})
    print(json.dumps(outcomes))

if __name__ == "__main__":
    main()
