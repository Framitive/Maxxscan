import argparse
import hashlib
import io
import json
import subprocess
import sys
import zipfile
from pathlib import Path

root=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument("target",type=Path)
parser.add_argument("--revision",help="Export an explicit local candidate commit")
args=parser.parse_args()
target=args.target.resolve()
roots=[
    ".dockerignore",".env.example",".gitignore",".gitmodules","README.md","CHANGELOG.md",
    "CONTRIBUTING.md","SECURITY.md","LICENSE","THIRD_PARTY_NOTICES.md",
    "compose.yaml","upstreams.lock.json","apps","contracts","engines/open-seo-dependencies",
    "engines/geo.windows-py311.requirements.txt","engines/geo.build.requirements.txt",
    "ops/production","scripts/install-engines.ps1","scripts/check-engines.ps1",
    "scripts/start-web-dev.ps1","scripts/start-local.ps1","scripts/export_api_contracts.py","scripts/export-release-candidate.py",
    "tests","licenses","docs/architecture.md","docs/security.md","docs/deployment.md","docs/testing.md",
    "docs/release-checklist.md","docs/launch-distribution.csv","docs/dependency-license-review.md","docs/images/real-report.png","docs/upstream-interfaces.md",
]

def git(directory,*args):
    return subprocess.check_output(["git","-c","core.autocrlf=false","-C",str(directory),*args])

revision=git(root,"rev-parse","--verify",(args.revision or "HEAD")+"^{commit}").decode().strip()
if args.revision is None:
    status=git(root,"status","--porcelain","--",*roots)
    if status.strip():
        raise SystemExit("Candidate source paths must be committed before exporting.")
entries={}
def collect(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        assert z.testzip() is None
        for name in z.namelist():
            if not name.endswith("/"):
                assert name not in entries
                entries[name]=z.read(name)
collect(git(root,"archive","--format=zip",revision,"--",*roots))
locked=json.loads(entries["upstreams.lock.json"])["engines"]
for engine in locked:
    engine_path=root/engine["path"]
    assert git(engine_path,"rev-parse","HEAD").decode().strip()==engine["commit"]
    collect(git(engine_path,"archive","--format=zip",f"--prefix={engine['path']}/",engine["commit"]))
entries["SOURCE_INFO.json"]=(json.dumps({"candidate":revision,"scope":"Private local candidate", "upstreams":[{"path":e["path"],"commit":e["commit"]} for e in locked]},indent=2)+"\n").encode()
entries["SOURCE_SHA256SUMS.txt"]="".join(f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name,data in sorted(entries.items())).encode()
with zipfile.ZipFile(target,"x",compression=zipfile.ZIP_DEFLATED,compresslevel=8) as archive:
    for name,data in sorted(entries.items()):
        archive.writestr(name,data)
with zipfile.ZipFile(target) as archive:
    assert archive.testzip() is None and set(archive.namelist())==set(entries)
    assert all(archive.read(name)==data for name,data in entries.items())
digest=hashlib.sha256(target.read_bytes()).hexdigest()
target.with_suffix(".zip.sha256").write_text(f"{digest}  {target.name}\n",encoding="ascii")
print(json.dumps({"path":str(target),"candidate":revision,"files":len(entries),"sha256":digest,"bytes":target.stat().st_size}))
