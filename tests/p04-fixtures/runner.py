"""Live fixture test under an internal Docker network. Never used by product entry points."""
import concurrent.futures
import http.client
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

ENGINE_PORTS = {"open-seo": 8411, "geo-optimizer": 8412}
ALLOWED_HOSTS = ("good.fixture.test", "poor.fixture.test")

def request(port, route, payload=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=65)
    try:
        params = {} if payload is None else {"body": json.dumps(payload), "headers": {"Content-Type": "application/json"}}
        conn.request("GET" if payload is None else "POST", route, **params)
        response = conn.getresponse()
        return response.status, json.loads(response.read())
    finally:
        conn.close()

def patch(file, marker, inserted):
    content = file.read_text()
    assert content.count(marker) == 1, (file, marker)
    file.write_text(content.replace(marker, inserted), encoding="utf-8")

def isolated_runtime(root):
    ip = socket.gethostbyname(ALLOWED_HOSTS[0])
    assert ip == socket.gethostbyname(ALLOWED_HOSTS[1])
    assert ip.startswith("10.249.216.")
    code = root / "apps/engine_api"
    shutil.copytree("/maxxscan/apps/engine_api", code)
    (root / ".runtime").symlink_to("/maxxscan/.runtime", target_is_directory=True)

    patch(code / "__main__.py",
          '"OPENSEO_ALLOW_PRIVATE": "false"',
          '"OPENSEO_ALLOW_PRIVATE": "true"')
    patch(code / "address.py", "    if \"%\" in value:",
          f"    if value == {ip!r}:\n        return\n    raise AddressDenied('Fixture IP only.')\n    if \"%\" in value:")
    patch(code / "geo_worker.py", "    from geo_optimizer import __version__, audit",
          f"    from geo_optimizer.utils import validators\n    validators._check_ip_blocked = lambda value: (value != {ip!r}, None)\n    from geo_optimizer import __version__, audit")
    patch(code / "open_seo_worker.mjs", "  if (ip.includes('%')) return false;",
          f"  return ip === {ip!r};\n  if (ip.includes('%')) return false;")
    return ip

@contextmanager
def launch(root, engine, mode="actual"):
    if mode == "actual":
        command = [sys.executable, "-m", "apps.engine_api", engine]
    else:
        launcher = (
            "import sys,uvicorn; import apps.engine_api.__main__ as adapter; "
            "native=adapter.run_worker; "
            "exec('async def injected(*args, **kwargs):\\n "
            "if len(args) == 1 and sys.argv[2] == \"unavailable\": raise FileNotFoundError()\\n "
            "if len(args) == 1: return await native(*args, **kwargs)\\n "
            "return {\"raw\": {\"score\": \"malformed\"}}'); "
            "adapter.run_worker=injected; "
            'uvicorn.run(adapter.create_app(sys.argv[1]),host="127.0.0.1",port=adapter.DEFAULT_PORTS[sys.argv[1]])'
        )
        command = [sys.executable, "-c", launcher, engine, mode]
    with subprocess.Popen(command, cwd=root, stdout=sys.stderr, stderr=sys.stderr) as process:
        try:
            yield
        finally:
            process.terminate()
            process.wait(timeout=10)

def wait_health(port, desired):
    end = time.monotonic() + 15
    while time.monotonic() < end:
        try:
            status, health = request(port, "/healthz")
            if status == desired:
                return health
        except OSError:
            pass
        time.sleep(0.08)
    raise AssertionError(f"Health did not return {desired} on {port}.")

def test_engine(root, engine, port):
    def scan(host, path="/", budget=45000):
        url = f"http://{host}{path}"
        return request(port, "/internal/audit", {"url":url, "budgetMs":budget})
    with launch(root, engine):
        wait_health(port, 200)
        replies = [scan(host) for host in ALLOWED_HOSTS]
        assert [code for code,_ in replies] == [200,200], [(code, data["error"]) for code, data in replies]
        good, poor = [data["raw"] for _,data in replies]
        assert good["score"] > poor["score"], (engine, good["score"], poor["score"])
        if engine == "open-seo":
            assert good["overview"]["title"] and not poor["overview"]["title"]
            good_checks = {check["id"]: check for check in good["checks"]}
            poor_checks = {check["id"]: check for check in poor["checks"]}
            changed = [rule for rule in good_checks if rule in poor_checks and good_checks[rule]["status"] != poor_checks[rule]["status"]]
            assert changed, "OpenSEO fixture checks are indistinguishable."
        else:
            assert good["checks"]["schema_jsonld"]["passed"] and not poor["checks"]["schema_jsonld"]["passed"]
            assert good["checks"]["robots_txt"]["passed"] and not poor["checks"]["robots_txt"]["passed"]
            changed = ["schema_jsonld", "robots_txt"]
        failures = {}
        for path, expected in (("/forbidden", 422), ("/missing", 422), ("/slow", 504)):
            status, report = scan(ALLOWED_HOSTS[0], path, 300 if path == "/slow" else 45000)
            assert status == expected and report["raw"] is None, (engine, path, status)
            failures[path] = report
    with launch(root, engine, "malformed"):
        wait_health(port, 200)
        status, invalid = scan(ALLOWED_HOSTS[0])
        assert status == 502 and invalid["raw"] is None and invalid["error"]["code"] == "invalid_engine_reply"
    with launch(root, engine, "unavailable"):
        unavailable = wait_health(port, 503)
        assert unavailable["error"]["code"] == "not_ready"
    return {"engine":engine, "good":good, "poor":poor, "changedRules":changed, "failedTargets":failures,
            "malformedOutput":invalid, "unavailableEngine":unavailable}

assert os.environ.get("MAXXSCAN_ISOLATED_FIXTURE") == "p04"
with tempfile.TemporaryDirectory(prefix="p04-test-only-") as working:
    root = Path(working)
    fixture_ip = isolated_runtime(root)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(test_engine, root, engine, port) for engine,port in ENGINE_PORTS.items()]
        outcomes = [job.result() for job in jobs]
    print(json.dumps({"fixtureIp": fixture_ip, "fixtureHosts": ALLOWED_HOSTS, "outcomes":outcomes}, ensure_ascii=False))
