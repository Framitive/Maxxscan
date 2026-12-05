"""Run a single pinned GEO audit in an isolated process."""
import json
import socket
import sys
from urllib.parse import urlsplit

from address import AddressDenied, normalize_url, public_addresses, require_public_ip

def protect_connections():
    resolver = socket.getaddrinfo
    def checked_lookup(host, port, family=0, type=0, proto=0, flags=0):
        try:
            rows = resolver(host, port, socket.AF_UNSPEC, type, proto, flags)
            for row in rows:
                require_public_ip(row[4][0])
        except (AddressDenied, ValueError) as error:
            raise socket.gaierror("Connection denied by public address policy.") from error
        selected = [row for row in rows if not family or row[0] == family]
        if not selected:
            raise socket.gaierror("No addresses for the requested family.")
        return selected

    def checked_connect(event, args):
        if event != "socket.connect":
            return
        address = args[1]
        if not isinstance(address, tuple) or len(address) < 2 or address[1] not in (80, 443):
            raise PermissionError("Only standard public HTTP(S) destinations are allowed.")
        try:
            require_public_ip(address[0])
        except ValueError as error:
            raise PermissionError("Connection denied by public address policy.") from error

    socket.getaddrinfo = checked_lookup
    sys.addaudithook(checked_connect)

def main():
    sys.stdout.reconfigure(encoding='utf-8')
    protect_connections()

    import requests
    from geo_optimizer import __version__, audit
    from geo_optimizer.cli.formatters import format_audit_json
    from geo_optimizer.utils import http

    max_body = 5 * 1024 * 1024
    remaining = 48
    http.MAX_RESPONSE_SIZE = max_body
    http.TOTAL_DEADLINE_SECONDS = 10.0
    http._MAX_REDIRECTS = 5
    native_send = requests.adapters.HTTPAdapter.send

    def checked_send(self, request, **kwargs):
        nonlocal remaining
        normalize_url(request.url)
        if request.method not in ("GET", "HEAD") or remaining <= 0:
            raise requests.exceptions.RequestException("Audit request budget exceeded.")
        remaining -= 1
        timeout = kwargs.get("timeout")
        if isinstance(timeout,(int,float)):
            kwargs["timeout"] = min(timeout,10)
        elif isinstance(timeout,tuple):
            kwargs["timeout"] = tuple(min(value or 10,10) for value in timeout)
        else:
            kwargs["timeout"] = 10
        kwargs["verify"] = True
        kwargs["proxies"] = {}
        response = native_send(self, request, **kwargs)
        original_stream = response.raw.stream
        def bounded_stream(amount=8192, decode_content=None):
            size = 0
            for chunk in original_stream(min(amount or 8192,65536), decode_content=decode_content):
                size += len(chunk)
                if size > max_body:
                    response.close()
                    raise requests.exceptions.RequestException("Decoded audit response exceeded its budget.")
                yield chunk
        response.raw.stream = bounded_stream
        return response

    requests.adapters.HTTPAdapter.send = checked_send
    native_init = requests.Session.__init__
    def init_without_environment(self):
        native_init(self)
        self.trust_env = False
    requests.Session.__init__ = init_without_environment

    if "--health" in sys.argv:
        print(json.dumps({"version": __version__}))
        return

    url = normalize_url(json.load(sys.stdin)["url"])
    hostname = urlsplit(url).hostname
    try:
        public_addresses(hostname, 443 if url.startswith("https:") else 80)
    except AddressDenied:
        print(json.dumps({"errorCode": "unsafe_target"}))
        return
    except socket.gaierror:
        print(json.dumps({"errorCode": "target_unreachable"}))
        return
    report = audit(url, load_plugins=False, check_links=False)
    if report.error:
        print(json.dumps({"errorCode": "audit_failed"}))
        return
    print(json.dumps({"raw": json.loads(format_audit_json(report))}, ensure_ascii=False))

if __name__ == "__main__":
    main()
