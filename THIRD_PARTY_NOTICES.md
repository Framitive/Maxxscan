# Third-party notices

MAXXSCAN incorporates [OpenSEO by Alexander Silver](https://github.com/alexsilver8/open-seo) and [GEO Optimizer by Juan Camilo Auriti](https://github.com/Auriti-Labs/geo-optimizer-skill). The repository tracks upstream commits through Git submodules without source patches.

| Component | License and notice location | Review item |
|---|---|---|
| OpenSEO | MIT. Original text at `engines/open-seo/LICENSE`. | Preserve Fontsource font notices if any fonts are redistributed. Review the lockfile dependency inventory. |
| GEO Optimizer | MIT. Original text at `engines/geo-optimizer-skill/LICENSE`. | Preserve bundled OFL notice at `src/geo_optimizer/cli/report_assets/OFL.txt`. Respect upstream name and logo policy. |
| GEO Python wheel dependencies | Distribution notices installed with the corresponding package. | Review certificate bundle MPL-2.0 and lxml's own and bundled native library notices. |
| Upstream trademarks and UI assets | Refer to original upstream sources. | Use attribution without implying endorsement. Upstream logos and product artwork are excluded from MAXXSCAN branding. |

Dependency-by-dependency verification is part of P02. The [first-party MIT license](LICENSE) covers MAXXSCAN-authored code.

P02 verified the installed Windows dependency license inventories in `artifacts/verification/P02/final-node-licenses.json` and `python-licenses.json`. Package-level notices are retained by installation. Note the CC BY 4.0 attribution for caniuse-lite and the MPL-2.0 certificate bundle and other MPL packages. The optional Next image optimizer and its LGPL-bearing native Windows binary were excluded from the effective lock. No diagnostic checks were removed. Packaging must carry applicable notices and independently verify the release platform.

## Delivery inventory

- Locked source and hash details are in upstreams.lock.json. Each original engine LICENSE is retained in its source tree. GEO Optimizer name and logo policy is in its original TRADEMARKS.md. MAXXSCAN's wordmark and CSS are original interface assets.
- OpenSEO uses its original diagnostic module. The dependency overlay updates Next, Nodemailer and Undici and excludes an unused optional image processor. The guarded runtime patch caps redirect count, resources and sitemap decompression. Upstream submodule commits are unchanged. GEO Optimizer uses its original audit and JSON report formatter behind a bounded adapter.
- licenses/THIRD_PARTY_LICENSES.zip retains original dependency and font notice text and a manifest of installed package versions. The manifest identifies packages that inherit an original parent notice. The attached Node license is from v24.22.3. Python and Alpine runtime notices are included where available in the original image. Docker base images are built from separately pinned upstream references.
- MAXXSCAN uses the upstream names for attribution. See the [V1.0 dependency license review](docs/dependency-license-review.md) for source and binary distribution boundaries.
