# Verification commands

Run the self-hosted profile from the source root. Start with `docker compose config -q` and `docker compose up --build --wait`.

The repository contains dedicated browser tests in tests/browser and isolated security fixtures in tests/p12-isolated. Run `npm ci` in tests/browser and use installed Chrome for browser checks. For a fresh Compose scan, run `node tests/browser/p09-browser.mjs http://127.0.0.1:4307/`. This uses the authorized example.com demonstration target, captures two engine scores and verifies the downloaded JSON. Do not use public endpoints for load testing.

From Windows PowerShell, `pwsh -NoProfile -File tests/p12-isolated/run.ps1` creates and removes its own test-only internal bridges and measures admission, rate limits, timeouts and forbidden destinations. Verify Docker subnets are available. The runner uses the locally built images and writes reports to artifacts/verification/P12/. It never maps fixture ports to the host.

The full project checkout retains earlier stage and Windows service tests. See docs/gates for their original scopes and evidence. Run the P08 browser harness against the genuine P07 standalone Demo build when reproducing V01–V07.
