# Upstream integration

The exact versions in [upstreams.lock.json](../upstreams.lock.json) are public Git submodules. This preserves upstream history and license files without duplicating their source. After cloning MAXXSCAN, use `git submodule update --init --recursive`.

| Engine | Runtime | Read-only entry points | Persistence and network |
|---|---|---|---|
| OpenSEO 0.3.0 | Node 22.12+, pnpm 12.10.1 | `runAudit` from `src/server/audit/index.ts`. `pnpm scan URL --json`. Upstream Next.js accepts `POST /api/audit` with `stream: false` for a JSON result. | Native HTTP route persists results in `OPENSEO_DATA_DIR` or local `data`. CLI directly calls the engine. The engine checks document and auxiliary URLs and can query a Cloudflare DoH fallback. PageSpeed Insights is optional. |
| GEO Optimizer 4.30.4 | Python 3.10+ upstream, 3.11 Windows baseline | `geo audit --url URL --format json`. Python `geo_optimizer.audit(url, use_cache=False, project_config=None, on_step=None, score_version=5, load_plugins=True, check_links=False)`. | CLI history requires a history or regression option. The base engine requests the target and discovery endpoints. Provider-backed citation or brand analysis is outside the base run. |

Neither native service is part of the public MAXXSCAN interface. OpenSEO's audited paths include document/resource/link fetching, DNS, TLS, redirect handling and robots/sitemap reads. GEO keeps synchronous HTTP under `utils/http.py`, with separate code for asynchronous HTTP and specialized checks. These paths and optional capabilities need individual egress verification before exposure. Use the GEO library with plugin loading disabled in a server adapter and leave project-controlled or provider credentials unset.

## Local commands

On Windows x64 with Node 24 and CPython 3.11, run `powershell -NoProfile -File scripts/install-engines.ps1` and then `powershell -NoProfile -File scripts/check-engines.ps1`. The installer uses the checked-out OpenSEO lockfile and a hashed Windows lock for GEO runtime wheels. GEO builds from its pinned source with hash-locked build tools. OpenSEO runs from a Git archive in `.runtime/open-seo`, with a patch-level dependency overlay for Next, Nodemailer and Undici and without the unused optional Next image optimizer. The OpenSEO source submodule stays at the original published commit. The smoke command loads the actual engines without initiating a scan. P02 owns the first independent dependency, license and HTTP verification.
