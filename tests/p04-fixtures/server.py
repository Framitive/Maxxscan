from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import time

GOOD = b"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Example Orchard Seasonal Fruit Guide</title>
<meta name="description" content="An independent guide to selecting, storing and preparing seasonal fruit from Example Orchard. Learn how to choose ripe fruit and how long it keeps.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="http://good.fixture.test/">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Example Orchard","url":"http://good.fixture.test/"}</script></head>
<body><main><h1>Example Orchard Seasonal Fruit Guide</h1>
<h2>How do you choose ripe pears?</h2><p>Press the neck gently. A little give indicates a ripe pear. Store ripe fruit in the refrigerator and wash it before serving.</p>
<h2>How long do apples keep?</h2><p>Keep sound apples in a cool dry place, separate from bruised fruit. Refrigerate cut fruit in a clean covered container.</p>
</main></body></html>"""
POOR = b'<html><body>Fruit.</body></html>'
class Fixture(BaseHTTPRequestHandler):
    def respond(self, body=True):
        host = self.headers.get("Host", "")
        good = host == "good.fixture.test"
        status, kind, output = 404, "text/plain", b"Missing resource"
        if self.path == "/":
            status, kind, output = 200, "text/html", GOOD if good else POOR
        elif self.path == "/robots.txt":
            status, kind, output = 200, "text/plain", b"User-agent: *\nAllow: /\n" if good else b"User-agent: *\nDisallow: /\n"
        elif self.path == "/llms.txt" and good:
            status, kind, output = 200, "text/plain", b"# Example Orchard\n> An independent seasonal fruit guide.\n"
        elif self.path == "/sitemap.xml" and good:
            status, kind, output = 200, "application/xml", b'<urlset><url><loc>http://good.fixture.test/</loc></url></urlset>'
        elif self.path == "/forbidden":
            status, kind, output = 403, "text/plain", b"Forbidden"
        elif self.path == "/slow":
            time.sleep(4)
            status, kind, output = 200, "text/html", GOOD
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(output)))
        self.end_headers()
        if body:
            try:
                self.wfile.write(output)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def do_GET(self):
        self.respond()

    def do_HEAD(self):
        self.respond(False)

ThreadingHTTPServer(("0.0.0.0", 80), Fixture).serve_forever()
