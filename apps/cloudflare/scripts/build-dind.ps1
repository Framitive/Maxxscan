[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$BuildContext,
      [string]$Tag="maxxscan-plan-a-dind:local")
$ErrorActionPreference='Stop'
$repo=(Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
$dir=(New-Item -ItemType Directory -Path $BuildContext).FullName
foreach($file in @("compose.yaml","ops/production/cloud_probe.py","ops/production/dind_hosted.py","apps/engine_api/address.py","apps/engine_api/address-policy.json")){
    Copy-Item -LiteralPath (Join-Path $repo $file) -Destination $dir
}
@'
#!/bin/sh
set -eu
unset DOCKER_TLS_CERTDIR
export DOCKER_HOST=unix:///run/maxxscan/docker.sock
mkdir -m 700 -p /run/maxxscan
dockerd-entrypoint.sh dockerd --host="$DOCKER_HOST" >/run/maxxscan/daemon.log 2>&1 &
for second in $(seq 1 42); do
  if docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then
    exec python3 /proof/dind_hosted.py
  fi
  sleep 1
done
exit 1
'@ -replace "`r`n","`n" | Set-Content -LiteralPath (Join-Path $dir 'entry.sh') -Encoding utf8NoBOM -NoNewline
@'
FROM docker@sha256:788c403e819858c41171119a6fa32ac79431d3ea5b50596a9712a5a7db5a1679
RUN apk add --no-cache python3
WORKDIR /proof
COPY runtime.tar ./
COPY compose.yaml entry.sh cloud_probe.py dind_hosted.py address.py address-policy.json ./
EXPOSE 8080
ENTRYPOINT ["sh","/proof/entry.sh"]
'@ | Set-Content -LiteralPath (Join-Path $dir 'Dockerfile') -Encoding utf8NoBOM
docker save -o (Join-Path $dir 'runtime.tar') maxxscan-local:runtime maxxscan-local:network-guard
if($LASTEXITCODE){throw 'Required local Compose images are unavailable'}
docker build --platform linux/amd64 --tag $Tag $dir
if($LASTEXITCODE){throw 'DinD private candidate build failed'}
