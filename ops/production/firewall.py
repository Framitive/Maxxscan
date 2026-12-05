"""Install the scanner UID egress rules inside the dedicated Compose network namespace."""
import json
import subprocess
from pathlib import Path

policy = json.loads(Path(__file__).with_name("address-policy.json").read_text(encoding="utf-8"))
workers = ("10002", "10003")
chain = "MAXXSCAN_AUDITS"

def configure(command, excluded, public=None, docker_dns=False):
    def rule(*args, check=True):
        return subprocess.run([command, "-w", "5", *args], check=check,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL if not check else None)
    if rule("-L",chain,check=False).returncode != 0:
        rule("-N",chain)
    else:
        rule("-F",chain)
    rule("-A",chain,"-m","conntrack","--ctstate","ESTABLISHED,RELATED","-j","RETURN")
    if docker_dns:
        for transport in ("udp","tcp"):
            rule("-A",chain,"-d","127.0.0.11/32","-p",transport,"-m","conntrack",
                 "--ctorigdst","127.0.0.11","--ctorigdstport","53","-j","RETURN")
    for cidr in excluded:
        rule("-A",chain,"-d",cidr,"-j","REJECT")
    allow_target = ("-d",public) if public else ()
    rule("-A",chain,*allow_target,"-p","tcp","-m","multiport","--dports","80,443","-j","RETURN")
    rule("-A",chain,"-j","REJECT")
    for uid in workers:
        owner = ("-m","owner","--uid-owner",uid,"-j",chain)
        if rule("-C","OUTPUT",*owner,check=False).returncode != 0:
            rule("-I","OUTPUT","1",*owner)

configure("iptables",policy["ipv4Denied"],docker_dns=True)
assert len(policy["ipv6Public"]) == 1
configure("ip6tables",policy["ipv6Denied"],public=policy["ipv6Public"][0])
print("Installed IPv4/IPv6 worker egress filtering in the shared application namespace.",flush=True)
