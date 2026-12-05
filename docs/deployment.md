# Local deployment

Run `docker compose up --build --wait` from the root after obtaining the pinned source. The only host mapping is 127.0.0.1:4307. The network keeper shares its isolated namespace with the web, API and engine services. The one-shot guard installs IPv4 and IPv6 egress controls before they start. Linux containers and functioning Docker firewall support are required.

Readiness probes check both genuine engines. Inspect `docker compose ps -a`; the guard should show exit 0. If the web port is already occupied, stop the conflicting local process or explicitly adjust the web and host ports in your local Compose configuration. If Docker rejects the subnet, use unused values in the supplied sample configuration.

Use `docker compose restart api` to restart the report service. This clears all reports. Use `docker compose down` to stop the stack. No report volume is created.

Public operation requires a separate release decision, target-specific abuse controls and traffic policy, disclosure contact, ownership approval and end-to-end testing of that environment. Keep the current candidate loopback-only.

## Optional distribution links

The MAXXSCAN GitHub link defaults to `https://github.com/Framitive/Maxxscan`. Use `MAXXSCAN_GITHUB_URL` to override the repository link with a canonical HTTPS URL. The business link stays hidden until configured and verified.

Set `MAXXSCAN_BUSINESS_URL` to the canonical ORGANICMAXXING BUSINESS landing page. Before enabling the link, open that exact HTTPS URL as a signed-out visitor and confirm it loads successfully and shows the intended page. Set `MAXXSCAN_VERIFIED_BUSINESS_URL` to the same URL only after that check. If it is unavailable, returns an error, or points at an interim page, leave the verified value unset. Recheck the page when the destination changes or before a release. Clear the verified value and recreate the web service to hide a withdrawn or unavailable destination. The app does not probe external links from its runtime. Both values are empty by default and the CTA is limited to real terminal reports with available results.

To run a second local copy, supply an unused `MAXXSCAN_HOST_PORT` and unused IPv4/IPv6 subnets. The host port remains loopback-only.

## Launch Zero local operation

Run `pwsh -NoProfile -File scripts/start-local.ps1` from the source tree on Windows. For a Git checkout, initialize the pinned submodules before running the script. A verified source ZIP already includes both engines. For another local instance choose a free host port and unused Docker IPv4/IPv6 subnets. Both options preserve the loopback-only binding.

If startup stalls, inspect `docker compose ps -a` and the guard and network logs. Ensure Docker runs Linux containers and that the configured port and subnets are free. If a scan shows a partial report, inspect per-engine status and try a permitted public URL after checking DNS and outbound access. The report remains in the current browser tab while that page stays loaded.

Hosted integration variables live in [the hosted profile](../apps/hosted/README.md). The official dashboard and production gateways are separate deployment steps.

## Production path

The approved public entry is `https://framitive.com/maxxscan`. The current site sends visitors to the `www.framitive.com` origin. The production template uses that exact origin. Keep staging's own origin and provider bindings in its separate configuration.

Serve the application at `/maxxscan/`. The canonical bare path must route there with its UTM query retained. Mount the scanner, lead and analytics endpoints beneath `/maxxscan/api/` and preserve the original public request origin through the approved edge integration. Browser assets and API calls resolve under the same mount. The self-hosted and private staging builds can continue to use a root mount.

The public route, Turnstile, PostHog and cloud security gates require fresh verification before publication.
### Launch verification

- Configure only the existing MAXXSCAN path and its asset and API subtree. Preserve the rest of the site and demonstrate that the edge path forwards the exact public origin through the approved private scanner binding.
- Verify apex and www behavior and query preservation. The configured canonical is `https://framitive.com/maxxscan`. Publish the sitemap entry only after the final HTTPS canonical URL serves HTTP 200. If the site must keep a redirect to a different final canonical URL, obtain approval for the canonical change and update the sitemap and distribution registry together.
- Confirm report polling and JSON download, then check the seven campaign URLs and opt-in/opt-out behavior. Public DNS, route and sitemap changes require release approval.
