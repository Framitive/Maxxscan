"""Add a fixed-target restriction after installing the unchanged Compose guard."""
import runpy
import subprocess

runpy.run_path("/opt/maxxscan/firewall.py")
for command,addresses in (
    ("iptables",("104.20.23.154","172.66.147.243")),
    ("ip6tables",("2606:4700:10::6814:179a","2606:4700:10::ac42:93f3")),
):
    def rule(*args):
        subprocess.run([command,"-w","5",*args],check=True)
    chain="MAXXSCAN_FIXED_TARGET"
    rule("-N",chain)
    # Ordinary established replies keep their existing semantics.
    rule("-A",chain,"-m","conntrack","--ctstate","ESTABLISHED,RELATED","-j","RETURN")
    # Resolver and nonstandard ports still fall through to the original guard.
    for addr in addresses:
        rule("-A",chain,"-d",addr,"-j","RETURN")
    rule("-A",chain,"-p","tcp","-m","multiport","--dports","80,443","-j","REJECT")
    for uid in ("10002","10003"):
        rule("-I","OUTPUT","1","-m","owner","--uid-owner",uid,"-j",chain)
print("Installed fixed-target dual-family restrictions",flush=True)
