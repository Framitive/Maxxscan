# MAXXSCAN.

**Scan everything. Grow anywhere.**

Run a self-hosted, single-URL SEO and AI Search Readiness diagnostic. MAXXSCAN combines the original OpenSEO and GEO Optimizer engines, keeps their scores and rule evidence separate, and exports the report as JSON. The Sites-exported frontend runs independently of ChatGPT.

![Actual MAXXSCAN browser report for example.com](docs/images/real-report.png)

This is a real local diagnostic report. The separate Sample report control is labeled Demo.

## Quick start

You need Docker Engine with Linux containers, Docker Compose 2.33.1 or later with IPv6 bridge support, and an Internet connection to fetch the locked dependencies and scan public destinations. Windows users can run Docker Desktop in Linux-container mode. The tested release candidate is Linux/amd64 inside Docker Desktop.

For a Git checkout, fetch the pinned submodules first.

```sh
git -c core.longpaths=true submodule update --init --recursive
```

The `MAXXSCAN_v1.0.0_SOURCE.zip` asset in GitHub Releases contains both pinned upstream trees. Extract it and run from the directory with `compose.yaml`. GitHub-generated Source code archives omit submodule contents. Use the dedicated release asset or initialize the submodules in a Git checkout.

```sh
docker compose up --build --wait
```

Open [http://127.0.0.1:4307](http://127.0.0.1:4307/). Enter a public URL you are authorized to scan, select **Scan now**, and wait for the report. Use the filters to inspect source rules and **Download JSON** to export an exact copy. Reports are private to the tab and expire 30 minutes after completion. Restarting the API clears them.

Use `docker compose ps -a` for health, `docker compose logs guard api open-seo geo-optimizer web` for sanitized operational logs, and `docker compose down` to stop and remove this project's containers and networks.

## API

The web service exposes same-origin JSON routes. Start with the [v1 API guide](contracts/api-v1.md) and [OpenAPI contract](contracts/openapi.v1.json).

```sh
curl -sS http://127.0.0.1:4307/api/v1/scans \
  -H 'Content-Type: application/json' \
  --data '{"url":"https://example.com/"}'
```

The response includes a one-time access token. Use it in an Authorization Bearer header for `GET /api/v1/scans/{scanId}` and keep it out of screenshots, logs and shell history.

## Configuration and limits

- The Compose entry publishes only 127.0.0.1:4307. The engines and unified API stay inside the guarded network namespace. See [the security model](docs/security.md) for the port, resource and egress restrictions.
- The default limits are two active scans, ten queued, five admissions per minute and 128 active or retained reports. Rate limiting deliberately uses the trusted direct peer. Review the API command flags and guard before changing them.
- If Docker reports a subnet collision, copy `.env.example` to `.env` and choose unused network subnets in the two documented fields. If the network guard cannot install both rule sets, the app stays down. Do not bypass guard initialization.
- Edit `apps/web/config.json` to set approved HTTPS GitHub and business links. Omitted values hide the links. Rebuild after changes.
- HTML-only crawling can miss content that renders solely in JavaScript. Sites may throttle or block scanners. A missing or disabled signal is shown as unknown or not run. AI Search Readiness measures audit signals, not actual citations or rankings.
- The base scan needs no paid provider key. You still supply hosting and bandwidth. Never submit sensitive or authenticated URLs.

## Verification

Run `docker compose config -q` and check health. The independently built frontend can also be checked with `npm ci`, `npm run typecheck`, `npm run lint` and `npm run build` in `apps/web`. See [test instructions](docs/testing.md) and the [deployment guide](docs/deployment.md).

Built on [OpenSEO](https://github.com/alexsilver8/open-seo) by Alexander Silver and [GEO Optimizer](https://github.com/Auriti-Labs/geo-optimizer-skill) by Juan Camilo Auriti. Integrated and maintained by ORGANICMAXXING. ORGANICMAXXING BUSINESS handles paid growth workflows separately.

MAXXSCAN-authored code is licensed under the [MIT License](LICENSE), copyright 2026 Framitive. OpenSEO, GEO Optimizer and other third-party components retain their own licenses and notices. See [third-party notices](THIRD_PARTY_NOTICES.md).

## Launch Zero integration status

The free MAXXSCAN report uses two open-source engines and works without a FRAMITIVE account. Self-hosting keeps analytics and optional lead capture off. Report files can be shared explicitly where the device supports native file sharing. Copying the tool link shares the scanner address and keeps the report private.

The planned public address is [framitive.com/maxxscan](https://framitive.com/maxxscan). The [public GitHub repository](https://github.com/Framitive/Maxxscan) uses `main`. The [hosted profile](apps/hosted/README.md) has completed private Cloudflare scan validation. Hosted scanning is unavailable. The OSS release is for self-hosting.

See [deployment](docs/deployment.md) for environment variables and troubleshooting, [security](docs/security.md) for the trust boundaries, [contribution](CONTRIBUTING.md) for development, and [third-party notices](THIRD_PARTY_NOTICES.md) for dependency licenses.

## Availability

v1.0.0 runs locally with Docker Compose. Public hosted scanning remains unavailable. See the [release checklist](docs/release-checklist.md).
