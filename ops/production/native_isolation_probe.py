"""Offline Cloudflare single-container capability preflight, no scanner traffic."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import runpy
import socket
import subprocess
import sys

def read_resolvers(path=Path("/etc/resolv.conf")):
    resolvers=[]
    for line in path.read_text(encoding="utf-8").splitlines():
        fields=line.split()
        if len(fields)>=2 and fields[0]=="nameserver":
            resolvers.append(str(ipaddress.ip_address(fields[1])))
    return sorted(set(resolvers))

def firewall_capability(command):
    """Exercise a UID match without creating a rule or opening any traffic."""
    try:
        probe=subprocess.run([command,"-w","3","-C","OUTPUT","-m","owner",
                              "--uid-owner","10002","-j","DROP"],capture_output=True,text=True,timeout=7)
    except (OSError,subprocess.TimeoutExpired) as exc:
        return {"ok":False,"error":type(exc).__name__}
    result=probe.stderr.strip()
    return {"ok":probe.returncode==0 or ("Bad rule" in result and probe.returncode==1),
            "exit":probe.returncode,"detail":result}

def pin_dns(resolver, observed):
    address=ipaddress.ip_address(resolver)
    if str(address) not in observed or address.is_unspecified or address.is_multicast:
        raise ValueError("The explicitly approved resolver must match resolv.conf.")
    if str(address)=="127.0.0.11":
        return
    command="iptables" if address.version==4 else "ip6tables"
    for transport in ("udp","tcp"):
        rule=["MAXXSCAN_AUDITS","-d",str(address),"-p",transport,"-m","conntrack",
              "--ctorigdst",str(address),"--ctorigdstport","53","-j","RETURN"]
        subprocess.run([command,"-w","5","-I",*rule],check=True,timeout=7)
        subprocess.run([command,"-w","5","-C",*rule],check=True,timeout=7)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--exercise",action="store_true")
    parser.add_argument("--approved-resolver")
    args=parser.parse_args()
    resolvers=read_resolvers()
    if args.approved_resolver and not args.exercise:
        parser.error("An approved resolver requires the isolated guard exercise.")
    isolated={}
    if args.exercise:
        runpy.run_path("/opt/maxxscan/firewall.py")
        if args.approved_resolver:
            pin_dns(args.approved_resolver,resolvers)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1",0))
            listener.listen()
            port=listener.getsockname()[1]
            with socket.create_connection(("127.0.0.1",port),timeout=1):
                isolated["controlReachable"]=True
            check=('import socket,sys; s=socket.socket(); s.settimeout(1); '
                   'sys.exit(s.connect_ex(("127.0.0.1",int(sys.argv[1])))==0)')
            for uid in (10002,10003):
                child=subprocess.run([sys.executable,"-c",check,str(port)],user=uid,group=uid,
                                    extra_groups=[],timeout=5)
                isolated[str(uid)]=child.returncode==0
    checks={tool:firewall_capability(tool) for tool in ("iptables","ip6tables")}
    print(json.dumps({"uid":os.getuid(),"resolvers":resolvers,"pinnedResolver":args.approved_resolver,"netfilterUidChecks":checks,
      "loopbackIsolation":isolated,"dnsQueriesSent":0,"acceptance":"offline capability proof only"},indent=2))
    raise SystemExit(0 if all(x["ok"] for x in checks.values()) and all(isolated.values()) else 3)
