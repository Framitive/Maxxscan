# MAXXSCAN frontend

This ChatGPT Sites project implements the P07 English ICE MAXXING interface. The private preview uses the labeled demo fixture. The real redacted example.com result is a contract reference in the source tree and is excluded from the deployed static assets.

Use Node.js 24. Run `npm ci`, `npm run typecheck`, `npm run lint`, `npm run build`, and `npm start`. The standalone frontend is served from dist/ at http://127.0.0.1:4307/. No Sites account, connector, secret or hosted runtime is needed. Configure the optional GitHub and business links in config.json. See config.example.json for the default.

The design uses the authored ICE MAXXING palette, system typography, a two-engine diagnostic summary, and progressively disclosed rule evidence. The v1 TypeScript contract follows the pinned OpenAPI and JSON Schema in contracts/. The imported frontend uses the frozen v1 API over a same-origin local proxy. Start both engines, the unified API and the web service with `powershell -NoProfile -File scripts/start-web-dev.ps1` from the repository root, or start the services individually. Use the separate Sample report control for labeled offline demo data.

## Optional links

Build-time `config.json` configures the distribution links. The GitHub link points to `https://github.com/Framitive/Maxxscan`. For the report CTA, set `businessUrl` and `verifiedBusinessUrl` to the same canonical HTTPS page after confirming it is the live ORGANICMAXXING BUSINESS landing page. Clear the verified value when the page is unavailable. See the repository deployment guide.
