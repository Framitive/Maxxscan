"""Private, fixed-target Modal candidate. Default CLI invocation does not contact Modal."""
import argparse
import json
from pathlib import Path
import re

TARGET="https://example.com/"
MAX_REPORT=512*1024

def configuration(path):
    settings=json.loads(path.read_text(encoding="utf-8"))
    if set(settings)!={"app","image","target","timeout_seconds"} or settings["target"]!=TARGET:
        raise ValueError("Only the fixed HTTPS verification target is supported.")
    if type(settings["timeout_seconds"]) is not int or not 15<=settings["timeout_seconds"]<=150:
        raise ValueError("Specify a bounded timeout of 15 to 150 seconds.")
    return settings

def execute(settings, modal):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}",str(settings["app"])):
        raise ValueError("Name an approved existing Modal app.")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._:/-]+@sha256:[a-f0-9]{64}",str(settings["image"])):
        raise ValueError("Pin the scanner runtime image by digest.")
    app=modal.App.lookup(settings["app"],create_if_missing=False)
    driver=Path(__file__).with_name("scan_once.py")
    image=modal.Image.from_registry(settings["image"]).add_local_file(str(driver),"/tmp/maxxscan-scan-once.py")
    policy=modal.OutboundPolicy(allow_tls_decryption=False,routes=[
        modal.OutboundRoute.tls(domains=["example.com"]),modal.OutboundRoute.any().block()
    ])
    sandbox=modal.Sandbox.create("python","/tmp/maxxscan-scan-once.py",app=app,image=image,
        workdir="/app",timeout=settings["timeout_seconds"],cpu=1.0,memory=1024,outbound_policy=policy)
    try:
        sandbox.wait(raise_on_termination=True)
        if sandbox.returncode!=0:
            raise RuntimeError("The fixed-target sandbox failed.")
        raw=sandbox.stdout.read()
        if not isinstance(raw,str) or len(raw.encode())>MAX_REPORT:
            raise RuntimeError("Invalid sandbox report length.")
        report=json.loads(raw)
        if (report.get("schemaVersion")!="1.0" or report.get("requestedUrl")!=TARGET or
            report.get("status")!="complete" or set(report.get("engines",{}))!={"open-seo","geo-optimizer"} or
            not all(e.get("status")=="complete" for e in report["engines"].values())):
            raise RuntimeError("Native dual-engine report did not complete.")
        return report
    finally:
        sandbox.terminate()

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("config",type=Path)
    parser.add_argument("--execute",action="store_true",help="Use only after separate Modal authorization")
    args=parser.parse_args()
    settings=configuration(args.config)
    if args.execute:
        import modal
        print(json.dumps(execute(settings,modal)))
    else:
        print(json.dumps({"target":TARGET,"scope":"offline config validation","providerCalls":0,
             "outbound":["exact TLS SNI, example.com","deny all remaining traffic"],"tlsDecryption":False}))
