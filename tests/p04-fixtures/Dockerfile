FROM node@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS node_runtime
FROM python@sha256:ef56ae98435cc40d8a27020b0b32a9941515acd5840f0fba34858bb34dd362d1
COPY --from=node_runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=node_runtime /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
WORKDIR /maxxscan
COPY python-pins.txt /tmp/python-pins.txt
RUN python -m pip --isolated install --index-url https://pypi.org/simple --only-binary=:all: --report /maxxscan/python-install.json -r /tmp/python-pins.txt
COPY geo-src/ /tmp/geo-src/
RUN python -m pip --isolated install --no-deps --no-build-isolation /tmp/geo-src
COPY open-seo/ /maxxscan/.runtime/open-seo/
WORKDIR /maxxscan/.runtime/open-seo
RUN npm exec --yes --package=pnpm@12.10.1 -- pnpm install --frozen-lockfile --ignore-scripts
WORKDIR /maxxscan
COPY apps/ /maxxscan/apps/
