[CmdletBinding()]
param([string]$Tag="maxxscan-cloud-candidate:local")
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot "../../..")).Path
docker build --target cloudflare_candidate --tag $Tag --file (Join-Path $root 'ops/production/Dockerfile') $root
if($LASTEXITCODE -ne 0){throw 'Container candidate build failed'}
