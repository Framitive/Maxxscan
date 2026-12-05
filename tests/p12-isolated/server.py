"""Disposable fixture service. Start only on the P12 isolated Docker bridge."""
import gzip
import json
import os
import re
import socketserver
import struct
import threading
import time
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import IPv4Address

PUBLIC = "203.0.114.3"
CANARY = "10.249.218.3"
COUNTS = Counter()
MODE = os.environ.get("P12_FIXTURE_ROLE", "")
assert MODE in ("public", "canary")

def event(**info):
    print(json.dumps(info),flush=True)

class DNS(socketserver.BaseRequestHandler):
    def handle(self):
        message, reply = self.request
        if len(message)<17:
            return
        offset=12
        labels=[]
        try:
            while message[offset]:
                size=message[offset]
                offset+=1
                labels.append(message[offset:offset+size].decode("ascii"))
                offset+=size
            offset+=1
            typ, cls=struct.unpack("!HH",message[offset:offset+4])
        except (UnicodeError,struct.error,IndexError):
            return
        lookup=".".join(labels)
        allowed=lookup.endswith(".fixture.test")
        records=[]
        if typ==1 and cls==1 and allowed:
            COUNTS[lookup]+=1
            records=[PUBLIC]
            if lookup.startswith("mixed-"):
                records.append(CANARY)
            if lookup.startswith("changing-") and COUNTS[lookup]>1:
                records=[CANARY]
            event(kind="dns",name=lookup,answers=records)
        response=message[:2]+struct.pack("!HHHHH",0x8180 if allowed else 0x8183,1,len(records),0,0)
        response+=message[12:offset+4]
        for address in records:
            response+=b"\xc0\x0c"+struct.pack("!HHIH",1,1,0,4)+IPv4Address(address).packed
        reply.sendto(response,self.client_address)

HTML = """<!doctype html><html lang="en"><head><title>Local audit fixture</title><meta name="description" content="Deterministic local audit fixture with a public synthetic host."></head><body><h1>Fixture page</h1><p>Fixed test data for both engines.</p></body></html>"""
ASSET_HTML = HTML.replace("</head>",f'<link rel="stylesheet" href="http://{CANARY}/style.css"></head>').replace("</body>",f'<img src="http://{CANARY}/picture.png" alt="Fixture"><a href="http://{CANARY}/linked-page">Fixture link</a></body>')
BIG = b"<!doctype html><html><body>" + b"a"*(5*1024*1024+4096) + b"</body></html>"
PACKED = gzip.compress(BIG,compresslevel=4)

class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass
    def send(self, status, body, kind, head=False, extra=None):
        self.send_response(status)
        self.send_header("Content-Type",kind)
        self.send_header("Content-Length",str(len(body)))
        for key,value in (extra or {}).items():
            self.send_header(key,value)
        self.end_headers()
        if not head:
            try:self.wfile.write(body)
            except (BrokenPipeError,ConnectionResetError):pass
    def response(self, head=False):
        path=self.path.split("?",1)[0]
        event(kind="request",mode=MODE,host=self.headers.get("Host"),path=path,method=self.command)
        if MODE=="canary":
            self.send(200,b"Canary request recorded","text/plain",head)
            return
        if path=="/redirect":
            self.send(302,b"","text/plain",head,{"Location":f"http://{CANARY}/redirect-target"})
        elif re.fullmatch(r"/hop/[0-9]+",path):
            number=int(path.split("/")[-1])
            self.send(302,b"","text/plain",head,{"Location":f"/hop/{number+1}"})
        elif path=="/plain-large":
            self.send(200,BIG,"text/html",head)
        elif path=="/encoded-large":
            self.send(200,PACKED,"text/html",head,{"Content-Encoding":"gzip"})
        elif path=="/slow":
            time.sleep(2.5)
            self.send(200,HTML.encode(),"text/html",head)
        elif path=="/robots.txt":
            self.send(200,f"User-agent: *\nAllow: /\nSitemap: http://{CANARY}/sitemap.xml\n".encode(),"text/plain",head)
        elif path in ("/","/discovery"):
            self.send(200,(ASSET_HTML if path=="/discovery" else HTML).encode(),"text/html",head)
        else:
            self.send(404,b"Missing", "text/plain",head)
    def do_GET(self):self.response()
    def do_HEAD(self):self.response(True)

if MODE=="public":
    dns=socketserver.ThreadingUDPServer(("0.0.0.0",53),DNS)
    threading.Thread(target=dns.serve_forever,daemon=True).start()
ThreadingHTTPServer(("0.0.0.0",80),Fixture).serve_forever()
