# MAXXSCAN security model

The supported self-hosted profile publishes only the web entry on 127.0.0.1:4307. Internal API and engine listeners use loopback inside the application network namespace. The project does not authorize wider exposure.

## Trust boundaries

- Unauthenticated visitors submit one public HTTP or HTTPS URL. URL credentials and common authentication query parameters are rejected. The browser can submit only to the same origin. The local web server allows only the expected host/port and scan routes and never accepts a visitor-supplied upstream.
- The initial destination, redirects and links are untrusted. The Node and Python transports validate address families and every answer, reject special-use and mixed DNS answers, and connect with the verified address while preserving the requested host and TLS verification. URLs, fetched evidence, HTML and structured data are always displayed as text.
- A one-shot initialization service installs UID-specific IPv4/IPv6 rules only in the dedicated MAXXSCAN network namespace. Its sole added capability is NET_ADMIN. Web, API, engine and network holder run non-root, on read-only filesystems, without capabilities or Docker socket. Scanner UIDs may initiate only public TCP 80/443 and queries to the Docker DNS stub. Established API reply traffic is allowed. Scanner processes cannot initiate local service connections. Only the web port is mapped to the host.
- Scanner subprocesses receive an allowlisted environment, bounded input/output and a disposable working directory. There is no upstream results-history API or durable report store. The only writable operational storage is size-limited container tmpfs. There is no cache, telemetry, or paid API requirement.

## Egress inventory

| Runtime | Network path | Controls |
|---|---|---|
| OpenSEO | Initial document and redirects, robots, sitemap, llms.txt, styles/scripts/fonts/images, metadata images, links | Guarded Undici connector, all-address resolution, manual redirect validation, request/read limits, UID firewall |
| OpenSEO | Certificate probe, DNS records and Cloudflare DNS fallback | Pinned Node TLS lookup with TLS verification, system DNS stub, same bounded fetch for DoH |
| OpenSEO | Optional PageSpeed Insights | Disabled, marked not_run |
| GEO Optimizer | Initial document, redirects, robots, sitemap, llms.txt, discovery and crawler/CDN probes | Pinned Requests adapter, guarded prepared requests and sockets, response/redirect caps, UID firewall |
| GEO Optimizer | Link crawl, plugin hooks, provider citation sampling and brand sentiment | Additional link checking, plugins and model sampling disabled. No keys or operator config inherited. |
| Browser | Site HTML/CSS/JS/demo and same-origin API | CSP, no third-party resource loading, restrictive routes and trust boundary. Attribution links require an explicit user action. |

## Budgets and privacy

The default application admits two concurrent scans, ten queued scans, 128 retained or active entries, and five submissions per minute per directly connected source. The same-origin proxy deliberately shares one trusted loopback admission bucket and ignores forwarded headers. Individual engines receive 45 seconds; the total engine phase receives 50 seconds. Requests accept at most 8 KiB JSON. Engine responses are limited to 5 MiB decoded per fetch, 4 MiB raw worker output, 5 redirect hops, and bounded request count. Workers stop on deadline or when the caller disconnects. Node uses at most 40 measured resources and 20 checked links. GEO's base path uses 48 HTTP requests at most. These are configured limits; throughput is determined by independent verification.

Token hashes use constant-time verification. Bearer tokens exist in browser memory, never in report JSON, URLs or the log. Expired, missing or unauthorized reports have the same 404 behavior. Reports expire 30 minutes after completion and disappear on restart. Rendered evidence is a structured summary rather than a stored copy of the original document. Never use the tool to inspect authenticated or sensitive URLs.

## Verification

P12 independently verifies the release-like profile, including denied destinations and observed network behavior, resource bounds, report access and full browser regression. P11 smoke uses the same Compose image and owner policy. This application depends on working Linux network capability initialization in Docker; failure prevents the application processes from starting.

## Launch Zero profiles

The default self-hosted build has no telemetry or lead route. Report sharing is explicit through the browser’s file sharing capability or a manually shared JSON export. The tool URL contains no report identifier. Lists and suggestions continue to render as text.

The optional Pages Functions profile uses a separate D1 binding. Verified-email deletion is an operator-only action. Rate limiting stores short-lived keyed hashes rather than raw IP addresses. Consent, waitlist, and marketing are distinct. The protected scanner ingress uses a configured HTTPS endpoint; it never accepts an inbound target for proxy routing. Pin access settings and verify the deployment boundary separately before public use.
