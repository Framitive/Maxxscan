# Internal engine API v0

Start from the MAXXSCAN root. Run the engine installer and install `apps/engine_api/requirements.windows-py311.txt` with `python -m pip --require-hashes` in the project virtual environment. Start one process per engine.

```powershell
.venv/Scripts/python.exe -m apps.engine_api open-seo
.venv/Scripts/python.exe -m apps.engine_api geo-optimizer
```

OpenSEO listens at `127.0.0.1:8411`. GEO Optimizer listens at `127.0.0.1:8412`. These ports are internal process boundaries. No engine-native HTTP or report history endpoints are mounted.

- `GET /healthz` returns ready and engine identity only after a real engine import and version probe. Unavailable engines return HTTP 503.
- `POST /internal/audit` accepts JSON with a single absolute `url` and optional integer `budgetMs` from 100 to 60000. The default is 45000. The result includes `engine` (name, version and pinned commit), `status`, `durationMs`, `coverage`, `raw` (native report or null), and `error` (null or stable code and message). Upstream scores are untouched. Disabled paid and model signals are explicitly marked.
- HTTP 400 represents invalid inputs or addresses rejected by policy. HTTP 422 means the engine could not complete the audit. HTTP 502 means invalid native output. HTTP 503 means unavailable or at capacity. HTTP 504 means deadline exceeded. The worker is terminated on client disconnect.

An audit has its own process and does not store reports. The Python worker calls the original GEO library with plugins and model options disabled and uses the original JSON formatter. The Node worker invokes OpenSEO's original `runAudit` entry point without the report store or optional PageSpeed.

Targets must use HTTP(S) with the corresponding standard port and resolve solely to public addresses. Redirect and connection enforcement uses the guarded native transports. The address policy uses deliberately conservative special-use exclusions based on the IANA registries. This is a loopback development boundary. The full container isolation, network egress and resource limits remain P11 and P12 checks.
