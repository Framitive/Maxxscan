"""Run the unchanged API and both engine adapters for one fixed local job."""
from contextlib import ExitStack
import json
import subprocess
import sys
import time
import urllib.error
import urllib.request

TARGET="https://example.com/"
API="http://127.0.0.1:8400"
OPEN=urllib.request.build_opener(urllib.request.ProxyHandler({}))

def call(path, body=None, token=None):
    headers={"Content-Type":"application/json"}
    if token:
        headers["Authorization"]="Bearer "+token
    request=urllib.request.Request(API+path,data=json.dumps(body).encode() if body is not None else None,headers=headers)
    with OPEN.open(request,timeout=5) as reply:
        payload=reply.read(524289)
        if len(payload)>524288:
            raise ValueError("Report exceeds the established bound.")
        return json.loads(payload)

def stop(task):
    if task.poll() is None:
        task.terminate()
        try: task.wait(timeout=3)
        except subprocess.TimeoutExpired:
            task.kill()
            task.wait()

def main():
    with ExitStack() as stack:
        for args in (("apps.engine_api","open-seo"),("apps.engine_api","geo-optimizer"),("apps.api","--concurrency","1")):
            process=subprocess.Popen([sys.executable,"-m",*args],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            stack.callback(stop,process)
        deadline=time.monotonic()+35
        while time.monotonic()<deadline:
            try:
                if call("/internal/readiness")["status"]=="ready":
                    break
            except (OSError,urllib.error.URLError): pass
            time.sleep(.4)
        else: raise RuntimeError("Native engines did not reach readiness.")
        handle=call("/api/v1/scans",{"url":TARGET})
        deadline=time.monotonic()+55
        while time.monotonic()<deadline:
            report=call("/api/v1/scans/"+handle["scanId"],token=handle["accessToken"])
            if report["status"] in ("complete","partial","failed"):
                print(json.dumps(report))
                return
            time.sleep(.5)
        raise RuntimeError("Native scan deadline exceeded.")

if __name__=="__main__":
    main()
