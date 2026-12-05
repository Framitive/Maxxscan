"""Public HTTP(S) address policy for diagnostic subprocesses."""
import ipaddress
import json
import re
import socket
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit, urlunsplit

class AddressDenied(ValueError):
    pass

# A single address policy is shared by the two guarded transports.
policy = json.loads(Path(__file__).with_name("address-policy.json").read_text(encoding="utf-8"))
IPV4_DENIED = tuple(map(ipaddress.ip_network, policy["ipv4Denied"]))
IPV6_PUBLIC = tuple(map(ipaddress.ip_network, policy["ipv6Public"]))
IPV6_DENIED = tuple(map(ipaddress.ip_network, policy["ipv6Denied"]))

def require_public_ip(value):
    if "%" in value:
        raise AddressDenied("Scoped addresses are not allowed.")
    address = ipaddress.ip_address(value)
    if address.version == 4:
        allowed = address.is_global and not any(address in network for network in IPV4_DENIED)
    else:
        allowed = any(address in network for network in IPV6_PUBLIC) and not any(address in network for network in IPV6_DENIED)
    if not allowed:
        raise AddressDenied("The target does not resolve exclusively to public addresses.")

def normalize_url(value):
    if not value or len(value) > 2048 or re.search(r"[\\\x00-\x20\x7f]", value):
        raise AddressDenied("Provide a valid absolute HTTP(S) URL.")
    try:
        parts = urlsplit(value)
        host = parts.hostname
        if parts.scheme not in ("http", "https") or not host or "@" in parts.netloc or "%" in parts.netloc:
            raise AddressDenied("Provide an HTTP(S) URL without credentials.")
        sensitive = policy["sensitiveQueryKeys"]
        if any(key.lower() in sensitive for key, _ in parse_qsl(parts.query, max_num_fields=64)):
            raise AddressDenied("URLs with authentication parameters are not allowed.")
        expected_port = 443 if parts.scheme == "https" else 80
        if parts.port not in (None, expected_port):
            raise AddressDenied("Use the standard port for the URL scheme.")
        try:
            literal = ipaddress.ip_address(host)
        except ValueError:
            hostname = host.rstrip(".").encode("idna").decode("ascii").lower()
            labels = hostname.split(".")
            if (len(labels) < 2 or labels[-1].isdigit() or labels[-1].startswith("0x")
                    or labels[-1] in ("localhost", "local", "internal")
                    or len(hostname) > 253
                    or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels)):
                raise AddressDenied("Use a public hostname.")
        else:
            require_public_ip(host)
            hostname = f"[{literal.compressed}]" if literal.version == 6 else str(literal)
        return urlunsplit((parts.scheme, hostname, parts.path or "/", parts.query, ""))
    except (UnicodeError, ValueError) as error:
        if isinstance(error, AddressDenied):
            raise
        raise AddressDenied("Provide a valid absolute HTTP(S) URL.") from error

def public_addresses(host, port, resolver=socket.getaddrinfo):
    rows = resolver(host, port, type=socket.SOCK_STREAM)
    if not rows:
        raise socket.gaierror("No addresses returned.")
    for row in rows:
        require_public_ip(row[4][0])
    return rows
