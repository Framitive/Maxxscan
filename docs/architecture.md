# MAXXSCAN architecture

MAXXSCAN provides a single-URL SEO and AI Search Readiness diagnostic. It presents each engine's own score and rule evidence and exports a JSON report. The base diagnostic requires no account or paid API key. ORGANICMAXXING BUSINESS owns paid growth execution.

The portable ChatGPT Sites frontend uses a same-origin proxy to the unified API. The API controls admission, concurrent engine deadlines, report access and schema normalization. OpenSEO runs on Node.js and GEO Optimizer runs on Python. Compose exposes only 127.0.0.1:4307. A one-shot firewall service restricts worker egress on IPv4 and IPv6.

| Step | Implementation | Independent gate |
|---|---|---|
| 01 Upstreams | P01 | P02 |
| 02 Engine APIs | P03 | P04 |
| 03 Unified API | P05 | P06 |
| 04 Sites export | P07 | P08 |
| 05 Browser-to-engine flow | P09 | P10 |
| 06 Security and load | P11 | P12 |
| 07 Release packaging | P13 | P14 |

P15 independently verifies the final candidate and records separate local and release decisions.

The release candidate includes the portable frontend, locked engines, v1 report API, and hardened local self-hosting profile. See [upstream interfaces](upstream-interfaces.md) and [licenses](../THIRD_PARTY_NOTICES.md).
