import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

target = "https://example.com/"
repo = Path(sys.argv[1])
output = Path(sys.argv[2])
output.mkdir(parents=True, exist_ok=True)
environment = {key: value for key, value in os.environ.items()
               if not any(word in key.upper() for word in ("KEY", "TOKEN", "SECRET", "PASSWORD", "PROXY"))}
environment["OPENSEO_ALLOW_PRIVATE"] = "false"
environment["PYTHONIOENCODING"] = "utf-8"
environment["NO_COLOR"] = "1"
jobs = [
    ("open-seo", ["node", "--import", "tsx", "--eval",
      """import { runAudit } from './src/server/audit/index.ts';
const result = await runAudit(process.argv[1], { source: 'cli', brokenLinkLimit: 0, pagespeed: {enabled: false} });
console.log(JSON.stringify(result));""", target], repo / ".runtime/open-seo"),
    ("geo-optimizer", [str(repo / ".venv/Scripts/python.exe"), "-c",
      """import dataclasses,json,sys
from geo_optimizer import audit
result = audit(sys.argv[1], load_plugins=False)
print(json.dumps(dataclasses.asdict(result), ensure_ascii=False))
sys.exit(1 if result.error else 0)""", target], repo),
]
results = []
for engine, command, cwd in jobs:
    started = datetime.now(timezone.utc)
    try:
        run = subprocess.run(command, cwd=cwd, env=environment, capture_output=True, encoding="utf-8", errors="replace", timeout=150)
        result = json.loads(run.stdout) if run.stdout.strip() else None
        score = result.get("score") if isinstance(result, dict) else None
        passed = run.returncode == 0 and isinstance(score, (int, float))
        if isinstance(result, dict):
            (output / f"{engine}-example-com.json").write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        results.append({"engine": engine, "target": target, "exitCode": run.returncode, "passed": passed, "score": score, "engineError": result.get("error") if isinstance(result, dict) else None, "stderr": run.stderr[-4500:], "startedAt": started.isoformat(), "elapsedSeconds": (datetime.now(timezone.utc)-started).total_seconds()})
    except (subprocess.TimeoutExpired, ValueError) as error:
        results.append({"engine": engine, "target": target, "passed": False, "error": str(error), "startedAt": started.isoformat()})
(output / "public-http-summary.json").write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
print(json.dumps([{k: v for k,v in r.items() if k not in {"stderr", "engineError"}} for r in results]))
sys.exit(0 if all(r["passed"] for r in results) else 1)
