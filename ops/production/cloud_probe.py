"""Assemble the existing loopback services for private container parity probes."""
import json
import os
import re
import signal
import subprocess
import sys
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

children = []
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
identity = ((10002, ["apps.engine_api", "open-seo"]), (10003, ["apps.engine_api", "geo-optimizer"]),
            (10001, ["apps.api", "--concurrency", "1", "--queue-size", "1"]))
def shutdown(*_):
    for child in children:
        if child.poll() is None:
            child.terminate()
    raise SystemExit(0)

class Bridge(BaseHTTPRequestHandler):
    upstream_origin = "http://127.0.0.1:8400"
    health_path = "/internal/readiness"

    def log_message(self, *_): pass

    def forward(self):
        if self.command == "GET" and self.path == "/healthz":
            path = self.health_path
        elif self.command == "POST" and self.path == "/api/v1/scans":
            path = self.path
        elif self.command == "GET" and re.fullmatch(r"/api/v1/scans/[A-Za-z0-9_-]{1,64}", self.path):
            path = self.path
        else:
            self.send_error(404)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_error(400)
            return
        if not 0 <= size <= 8192 or self.headers.get("Transfer-Encoding"):
            self.send_error(413)
            return
        data = self.rfile.read(size) if self.command == "POST" else None
        headers = {"Content-Type":"application/json"}
        if path.startswith("/api/v1/scans/") and self.headers.get("Authorization"):
            headers["Authorization"] = self.headers["Authorization"]
        request = urllib.request.Request(self.upstream_origin+path,data=data,headers=headers,method=self.command)
        try:
            response = opener.open(request,timeout=8)
        except urllib.error.HTTPError as error:
            response = error
        except (OSError, TimeoutError):
            self.send_error(503)
            return
        with response:
            body = response.read(1048577)
            code = response.status
        if len(body) > 1048576:
            self.send_error(502)
            return
        self.send_response(code)
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Type","application/json")
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = forward

if __name__ == "__main__":
    signal.signal(signal.SIGTERM,shutdown)
    signal.signal(signal.SIGINT,shutdown)
    try:
        for uid, args in identity:
            children.append(subprocess.Popen([sys.executable,"-m",*args], user=uid, group=uid, extra_groups=[]))
        server = ThreadingHTTPServer(("0.0.0.0",8080),Bridge)
        server.timeout = .5
        while all(v.poll() is None for v in children):
            server.handle_request()
        raise SystemExit(1)
    finally:
        for child in children:
            if child.poll() is None:
                child.terminate()
