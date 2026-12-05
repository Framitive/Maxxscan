$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
git -c core.longpaths=true submodule update --init --recursive
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$sourceCommit = 'cc7b9e6f85c613c146d45d63486d246d8497e620'
$upstreamHead = git -C engines/open-seo rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $upstreamHead -ne $sourceCommit) {
    throw 'OpenSEO source checkout does not match the pinned commit.'
}
$runtime = Join-Path (Get-Location) '.runtime/open-seo'
New-Item -ItemType Directory -Force -Path $runtime | Out-Null
$archive = Join-Path ([IO.Path]::GetTempPath()) ("maxxscan-open-seo-" + [guid]::NewGuid() + ".tar")
try {
    git -C engines/open-seo archive --format=tar --output=$archive $sourceCommit
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    tar -xf $archive -C $runtime
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
}
foreach ($name in @('package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml')) {
    Copy-Item -LiteralPath (Join-Path 'engines/open-seo-dependencies' $name) -Destination $runtime
}

python ops/production/patch_open_seo.py $runtime
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Push-Location -LiteralPath $runtime
try {
    npm exec --yes --package=pnpm@12.10.1 -- pnpm install --frozen-lockfile --ignore-scripts
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

if (-not (Test-Path -LiteralPath '.venv/Scripts/python.exe')) {
    python -m venv .venv
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
& '.venv/Scripts/python.exe' -m pip --isolated install --index-url https://pypi.org/simple --require-hashes --only-binary=:all: -r engines/geo.windows-py311.requirements.txt
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& '.venv/Scripts/python.exe' -m pip --isolated install --index-url https://pypi.org/simple --require-hashes --only-binary=:all: -r engines/geo.build.requirements.txt
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& '.venv/Scripts/python.exe' -m pip --isolated install --no-deps --no-build-isolation ./engines/geo-optimizer-skill
exit $LASTEXITCODE
