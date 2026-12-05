FROM node@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS node_runtime
FROM python@sha256:7fbad8e4652eae0186429a6f26cf5b23e27e8c6fd7ac4d0cfd7a6988cdeea1e1 AS network_guard
RUN apk add --no-cache iptables=1.8.13-r0 krb5-libs=1.22.3-r0 busybox=1.37.0-r32 busybox-binsh=1.37.0-r32 ssl_client=1.37.0-r32 libcrypto3=3.5.10-r0 libssl3=3.5.10-r0 && python -m pip uninstall -y setuptools wheel pip
COPY apps/engine_api/address-policy.json /opt/maxxscan/address-policy.json
COPY ops/production/firewall.py /opt/maxxscan/firewall.py
ENTRYPOINT ["python", "/opt/maxxscan/firewall.py"]

FROM python@sha256:7fbad8e4652eae0186429a6f26cf5b23e27e8c6fd7ac4d0cfd7a6988cdeea1e1 AS build
RUN apk add --no-cache libstdc++=15.2.0-r5 krb5-libs=1.22.3-r0 busybox=1.37.0-r32 busybox-binsh=1.37.0-r32 ssl_client=1.37.0-r32 libcrypto3=3.5.10-r0 libssl3=3.5.10-r0
COPY --from=node_runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=node_runtime /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
WORKDIR /app
COPY ops/production/python-linux-py311.lock /tmp/python.lock
RUN python -m venv /opt/venv && /opt/venv/bin/python -m pip --isolated install --no-cache-dir --index-url https://pypi.org/simple --require-hashes --only-binary=:all: -r /tmp/python.lock
COPY engines/geo-optimizer-skill/pyproject.toml engines/geo-optimizer-skill/LICENSE engines/geo-optimizer-skill/README.md /tmp/geo/
COPY engines/geo-optimizer-skill/src/ /tmp/geo/src/
RUN /opt/venv/bin/python -m pip --isolated install --no-deps --no-build-isolation /tmp/geo && /opt/venv/bin/python -m pip check && /opt/venv/bin/python -m pip uninstall -y setuptools wheel pip
COPY engines/open-seo-dependencies/ /app/.runtime/open-seo/
COPY engines/open-seo/src/ /app/.runtime/open-seo/src/
COPY engines/open-seo/LICENSE engines/open-seo/tsconfig.json /app/.runtime/open-seo/
COPY ops/production/patch_open_seo.py /tmp/patch_open_seo.py
WORKDIR /app/.runtime/open-seo
RUN python /tmp/patch_open_seo.py . && npm exec --yes --package=pnpm@12.10.1 -- pnpm install --frozen-lockfile --ignore-scripts
WORKDIR /app/apps/web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --ignore-scripts
COPY apps/web/ ./
RUN npm run typecheck && npm run lint && npm run build

FROM python@sha256:7fbad8e4652eae0186429a6f26cf5b23e27e8c6fd7ac4d0cfd7a6988cdeea1e1 AS application
RUN apk add --no-cache libstdc++=15.2.0-r5 krb5-libs=1.22.3-r0 busybox=1.37.0-r32 busybox-binsh=1.37.0-r32 ssl_client=1.37.0-r32 libcrypto3=3.5.10-r0 libssl3=3.5.10-r0 && python -m pip uninstall -y setuptools wheel pip
WORKDIR /app
COPY --from=node_runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=build /opt/venv /opt/venv
COPY --from=build /app/.runtime/open-seo /app/.runtime/open-seo
COPY --from=build /app/apps/web/dist /app/apps/web/dist
COPY --from=build /app/apps/web/scripts/serve.mjs /app/apps/web/scripts/serve.mjs
COPY apps/api /app/apps/api
COPY apps/engine_api /app/apps/engine_api
ENV PATH="/opt/venv/bin:${PATH}" PYTHONDONTWRITEBYTECODE=1
RUN addgroup -g 10003 maxxscan-geo && adduser -D -H -u 10003 -G maxxscan-geo -h /nonexistent maxxscan-geo
USER 10000:10000

FROM application AS cloudflare_candidate
USER 0:0
COPY ops/production/cloud_probe.py /app/cloud_probe.py
EXPOSE 8080
ENTRYPOINT ["python","/app/cloud_probe.py"]
