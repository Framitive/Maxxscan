"""Private bridge to the dual-stack guarded Compose runtime."""
import json
import os
import subprocess
from urllib.error import HTTPError
from http.server import ThreadingHTTPServer
from urllib.request import Request

from cloud_probe import Bridge, opener
from address import AddressDenied, normalize_url

class PrivateBridge(Bridge):
    upstream_origin = "http://127.0.0.1:4307"

    def forward(self):
        if self.command=="GET" and self.path=="/healthz":
            try:
                with opener.open(self.upstream_origin+"/",timeout=3) as health:
                    code=health.status
            except OSError:
                code=503
            raw=json.dumps({"status":"ready" if code==200 else "unavailable"}).encode()
            self.send_response(code)
            self.send_header("Content-Type","application/json")
            self.send_header("Content-Length",str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        elif self.command=="POST" and self.path=="/api/v1/scans":
            try:
                length=int(self.headers.get("Content-Length","0"))
                if self.headers.get("Transfer-Encoding") or not 1<=length<=8192:
                    self.send_error(413)
                    return
                data=json.loads(self.rfile.read(length))
            except (ValueError,UnicodeError):
                self.send_error(400)
                return
            try:
                if not isinstance(data,dict) or set(data)!={"url"} or not isinstance(data["url"],str):
                    raise AddressDenied("Invalid scan request.")
                target=normalize_url(data["url"])
            except AddressDenied:
                self.send_response(400)
                self.send_header("Content-Type","application/json")
                self.send_header("Cache-Control","no-store")
                self.end_headers()
                self.wfile.write(b'{"error":{"code":"invalid_url","message":"Provide one public HTTP(S) URL.","engine":null}}')
                return
            request=Request(self.upstream_origin+self.path,data=json.dumps({"url":target}).encode(),
                headers={"Content-Type":"application/json"},method="POST")
            try:
                result=opener.open(request,timeout=8)
            except HTTPError as error:
                result=error
            except OSError:
                self.send_error(503)
                return
            with result:
                raw=result.read(4097)
                status=result.status
            if len(raw)>4096:
                self.send_error(502)
                return
            self.send_response(status)
            self.send_header("Content-Type","application/json")
            self.send_header("Cache-Control","no-store")
            self.send_header("Content-Length",str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        else:
            super().forward()

    do_GET=do_POST=forward

if __name__=="__main__":
    os.chdir("/proof")
    subprocess.run(["docker","load","-i","runtime.tar"],check=True,timeout=135)
    compose=["docker","compose","-p","hosted-dind","-f","compose.yaml"]
    subprocess.run(compose+["up","-d","--no-build","--pull","never","--wait","--wait-timeout","65"],check=True,timeout=95)
    control=('import urllib.request; '
             'assert urllib.request.urlopen("http://127.0.0.1:8400/internal/readiness",timeout=2).status==200')
    subprocess.run(compose+["exec","-T","api","python","-c",control],check=True,timeout=8)
    isolation=(
        'import os,socket,sys; from pathlib import Path; '
        'assert os.getuid()==int(sys.argv[1]); '
        'lines=Path("/proc/self/status").read_text().splitlines(); '
        'assert all(int(line.split()[1],16)==0 for line in lines if line.startswith(("CapEff:","CapPrm:","CapBnd:"))); '
        'assert any(line.split()[1]=="1" for line in lines if line.startswith("NoNewPrivs:")); '
        'assert not any(Path(path).exists() for path in ("/var/run/docker.sock","/run/maxxscan/docker.sock")); '
        's=socket.socket(); s.settimeout(2); assert s.connect_ex(("127.0.0.1",8400))!=0'
    )
    for engine,uid in (("open-seo","10002"),("geo-optimizer","10003")):
        subprocess.run(compose+["exec","-T",engine,"python","-c",isolation,uid],check=True,timeout=8)
    print("A2 runtime passed both independent UID isolation gates",flush=True)
    ThreadingHTTPServer(("0.0.0.0",8080),PrivateBridge).serve_forever()
