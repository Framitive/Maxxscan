# MAXXSCAN hosted profile

The default Compose appliance does not enable FRAMITIVE lead capture, analytics storage, PostHog, or Turnstile. This separate Pages application is the hosted integration candidate. The FRAMITIVE website retains its existing intake and storage.

## Config and local tests

Install dependencies in the web and hosted folders using their committed npm locks. Run `npm test` here. The test harness uses a local D1 runtime and injects a verifier into the same submission handler over a loopback test surface. The Pages handlers never select that verifier from configuration, headers, or body data.

Build with `node scripts/build.mjs` and the approved public `MAXXSCAN_TURNSTILE_SITEKEY`. This creates a dedicated `dist` with a scoped CSP and official-mode JSON configuration. The local scanner's standalone output is built independently and has no provider path. Use `wrangler.example.jsonc` as a template, with an owner-approved project, exact HTTPS origin and dedicated database. Apply `migrations/0001_launch_leads.sql` through the approved migration process. Never paste secrets into Git or the public configuration.

The production Turnstile callback verifies the fixed action `maxxscan_lead` and the exact page hostname. A Cloudflare-issued client IP and secret HMAC key are required for bounded submissions. D1 writes use parameter bindings; raw client addresses are not stored. POST rejects wrong origins, overlarge bodies, invalid input, and unavailable verification. Duplicate submit responses outside the original browser are deliberately indistinguishable. The database is private.

## Privacy and analytics

FRAMITIVE contact, waitlist and marketing choices are separate. Marketing is unchecked. Phase 01 sends no mail. Treat self-reported consent as a recorded request and verify email control before using it to deliver notifications. Optional scan scores are user-submitted metadata and must not be used as independently verified business facts. The scan URL is never copied automatically into a lead. The optional website is saved as an origin. Operators may delete via `removeLeadByVerifiedEmail` in a private approved D1 admin binding after verifying control of the email. No data-reading or deletion route is exposed.

Hosted analytics starts only after a separate opt-in. The browser retains attribution and an anonymous identifier for up to 30 days and clears that storage on opt-out. The adapter forwards approved event names, a per-event UUID, an anonymous visitor identifier and coarse campaign/outcome fields. The scanner’s report, scanned URL, emails, referrer path, consent token and raw URL parameters are excluded from PostHog. The production PostHog credential belongs only to the server and must point to the dedicated instance. With no token, the local browser adapter records events in memory for test inspection. Browser download tracking means file dispatch to the browser, and share completion means the native API resolved. Neither confirms downstream receipt.

## Phase 02 dependencies

Approve the protected hosted scanner ingress, D1 project/binding, production Turnstile credentials, analytics project and consent text, disclosure owner, retention policy, public links, and release/license decisions. The approved public URL is `https://framitive.com/maxxscan` and the repository is `https://github.com/Framitive/Maxxscan`. The current apex redirects to `www.framitive.com`, so the production example uses the final page origin for `LAUNCH_ORIGINS`. Keep that configuration separate from the private Pages origin. Read the [path integration handoff](../../docs/deployment.md#production-path) before attaching the route.

Set `SCAN_INGRESS_ORIGIN` to the approved scanner gateway origin, and bind scoped `SCAN_ACCESS_CLIENT_ID` and `SCAN_ACCESS_CLIENT_SECRET`. The ingress must enforce its access policy and forward only the two private scanner operations. Verify exact hostname/TLS, upstream host and loopback boundary with the infrastructure owner before deployment. The Pages proxy never uses a customer-submitted URL as its upstream address.

## OSS-first static build

Run `node scripts/build-oss-first.mjs <new-output-directory>` from this directory. Deploy the generated static files from a separate directory that contains no Pages Functions or provider bindings, after publication approval. The static edition displays the online scanning availability message and local Compose instructions.

Set `MAXXSCAN_OSS_REPOSITORY_URL=https://github.com/Framitive/Maxxscan` for the release draft. Set `MAXXSCAN_OSS_RELEASE_URL` only to a tag page under that repository. Leave both unset in the private draft. These links are public URLs, not secrets. The hosted lead and PostHog candidate is built and tested separately.
