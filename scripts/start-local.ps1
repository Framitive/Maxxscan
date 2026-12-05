[CmdletBinding()]
param([ValidateRange(1,65535)][int]$Port=4307, [string]$Project="maxxscan",
      [string]$IPv4Subnet="10.249.217.0/28",[string]$IPv6Subnet="fd2b:9de5:7314:217::/64")
$ErrorActionPreference="Stop"
$repo=Split-Path -Parent $PSScriptRoot
foreach($file in "engines/open-seo/package.json","engines/geo-optimizer-skill/pyproject.toml"){
    if(!(Test-Path -LiteralPath (Join-Path $repo $file))){throw "Missing $file. Initialize pinned Git submodules or use the source ZIP."}
}
$env:MAXXSCAN_HOST_PORT="$Port"
$env:MAXXSCAN_NETWORK_SUBNET=$IPv4Subnet
$env:MAXXSCAN_NETWORK_IPV6_SUBNET=$IPv6Subnet
docker compose --project-directory $repo -p $Project config -q
if($LASTEXITCODE -ne 0){throw "Invalid Compose settings"}
docker compose --project-directory $repo -p $Project up -d --build --wait
if($LASTEXITCODE -ne 0){throw "Compose could not start the scanner"}
docker compose --project-directory $repo -p $Project port network 4307
