# MAXXSCAN diagnostic API v1

Start the two engine adapters described in [engine-api.md](engine-api.md) and install `apps/api/requirements.txt` with `python -m pip --require-hashes` in the same environment. Then run `.venv/Scripts/python.exe -m apps.api` from the repository root. The unified service listens on `http://127.0.0.1:8400`. `GET /healthz` reports process liveness. The separate local `GET /internal/readiness` probes the exact engine versions.

## Submit and read a scan

`POST /api/v1/scans` accepts one JSON object such as `{"url":"https://example.com/"}`. The response is HTTP 202 and includes `scanId`, `accessToken` and `status`. Retain the token only in caller memory. `GET /api/v1/scans/{scanId}` needs `Authorization: Bearer <accessToken>`. Poll until `complete`, `partial` or `failed`. The report JSON is suitable for direct download. Neither response may be cached. Refreshing a browser session that holds only an in-memory token will lose access.

An invalid body or URL returns 400. An exhausted source limit returns 429. Full storage or waiting queue returns 503. Missing, unauthorized, expired or unknown scans return the same 404. API errors contain a stable code and a public message. The unsuccessful engine has a null score and its own error. A scan can still report the successful side.

Default capacity is two active scans, ten queued, 128 total retained or active report entries, and five accepted scans per directly connected source per minute. Reports expire 30 minutes after terminal completion and restart clears them. Each engine gets a 45-second deadline within the 50-second total execution deadline. Queue time is separate. All defaults can be adjusted with the start command's local flags. The API does not trust forwarded addresses or caller-provided engine settings.

## Interpretation

OpenSEO score and grade retain their original scale and categories. GEO Optimizer contributes AI Search Readiness on its native 0–100 scale and its native band and category maxima. This measures audit signals, not observed AI citations or guaranteed rankings. Missing upstream signals remain unknown or not run. Independent rules retain their engine, revision, identity, status and original evidence, even when they describe similar signals. No composite growth score is computed. A resolved URL appears only when an engine can identify it without a known conflict.

[OpenAPI](openapi.v1.json) and the [report schema](scan-report.v1.schema.json) are generated from the runtime types. [Demo fixture](fixtures/demo-report.v1.json) has an explicit demo label and is available for standalone previews. Real results are saved separately in P05 and P06 verification evidence.


## Official hosted submission

The official Pages endpoint accepts `email` and optional consented
`attribution` alongside `url` on `POST /api/v1/scans`. It requires
`Idempotency-Key` with the client-generated format `<unix-ms>-<uuid>`
and a fresh `X-Maxxscan-Turnstile` response for initial admission. The
same key and normalized input can be retried for 15 minutes. Once D1
has accepted the submission, retries reuse the verified state and the
same scanner job. A new scan requires a new key and challenge.

Hosted defaults to `EMAIL_REQUIRED`. `OPTIONAL` permits omission of
email. When email is supplied, a 202 includes an opaque `leadSession`
for post-report requests. The session is independent of the report
access token. Duplicate email submissions do not confer access to an
existing lead. Keep both tokens out of logs and analytics. The OSS API
continues to accept `{ "url": "..." }` with its existing contract.
