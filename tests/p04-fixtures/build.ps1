param([string]$Tag = 'maxxscan-p04-fixture:b78ed74')
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$context = Join-Path ([IO.Path]::GetTempPath()) ('maxxscan-p04-build-' + [guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $context | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Dockerfile') -Destination $context
$lock = Get-Content -Raw -LiteralPath (Join-Path $repo 'upstreams.lock.json') | ConvertFrom-Json
foreach ($engine in $lock.engines) {
    $directory = if ($engine.name -eq 'open-seo') { 'open-seo' } else { 'geo-src' }
    $destination = Join-Path $context $directory
    New-Item -ItemType Directory -Path $destination | Out-Null
    $archive = Join-Path $context ($directory + '.tar')
    git -C (Join-Path $repo $engine.path) archive --format=tar --output=$archive $engine.commit
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    tar -xf $archive -C $destination
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Remove-Item -LiteralPath $archive
}
Copy-Item -Path (Join-Path $repo 'engines/open-seo-dependencies/*') -Destination (Join-Path $context 'open-seo')
$apiDir = Join-Path $context 'apps/engine_api'
New-Item -ItemType Directory -Path $apiDir | Out-Null
Get-ChildItem -LiteralPath (Join-Path $repo 'apps/engine_api') -File | Copy-Item -Destination $apiDir
@('engines/geo.windows-py311.requirements.txt','engines/geo.build.requirements.txt','apps/engine_api/requirements.windows-py311.txt') |
    ForEach-Object { Get-Content -LiteralPath (Join-Path $repo $_) } |
    Where-Object { $_ -match '^[a-zA-Z0-9_-]+==' } |
    ForEach-Object { ($_ -split ' ')[0] } |
    Sort-Object -Unique |
    Set-Content -LiteralPath (Join-Path $context 'python-pins.txt') -Encoding ascii
docker build --progress=plain --tag $Tag $context
exit $LASTEXITCODE
