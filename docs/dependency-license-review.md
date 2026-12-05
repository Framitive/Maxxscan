# V1.0 dependency license review

The source candidate keeps the existing MIT text for MAXXSCAN-authored code. OpenSEO and GEO Optimizer have separate MIT notices at their pinned source revisions. The original upstream notices, third-party inventory, and bundled font notices travel with the candidate.

- The Linux notice archive has 114 inventory entries, each with at least one existing original notice. The two Python records without SPDX metadata, markdown-it-py and mdurl, contain MIT texts. The review also checks the frontend, browser QA and local hosted test lockfiles.
- MPL-2.0 applies to the affected files and components, including certifi and Lightning CSS. If distributing their executable form, provide the corresponding MPL-covered source or a compliant source location. [Mozilla MPL distribution guidance](https://www.mozilla.org/en-US/MPL/2.0/FAQ/)
- Fontsource and upstream OFL fonts keep their OFL notices. The caniuse-lite dataset keeps its CC BY attribution. [SIL OFL](https://openfontlicense.org/ofl-faq/) · [Creative Commons BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- The local hosted test dependency graph includes sharp/libvips variants under LGPL. Those packages are fetched for testing and excluded from the source candidate's installed artifacts. The base OS and container tooling are separately licensed. An OCI image, bundled dependency tree, or redistributable executable needs its own inventory and corresponding-source checks.
- The source archive retains the locked manifests and upstream trees. It excludes installed npm packages, Python wheels, OCI layers and browser binaries. The source redistribution review found no license conflict in this scope. Launch security and any binary-distribution acceptance are separate gates.
