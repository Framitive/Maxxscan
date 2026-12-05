$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repo
$python = Join-Path $repo '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $python)) { throw 'Install the engine and API dependencies first. See contracts/api-v1.md.' }
Push-Location -LiteralPath 'apps/web'
try {
    npm ci
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    npm run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally { Pop-Location }
$tasks = @(
    @('-m','apps.engine_api','open-seo'),
    @('-m','apps.engine_api','geo-optimizer'),
    @('-m','apps.api')
)
$owned = @()
try {
    foreach ($command in $tasks) {
        $owned += Start-Process -FilePath $python -ArgumentList $command -WorkingDirectory $repo -WindowStyle Hidden -PassThru
    }
    Set-Location -LiteralPath 'apps/web'
    npm start
    exit $LASTEXITCODE
} finally {
    foreach ($process in $owned) {
        if (-not $process.HasExited) { Stop-Process -InputObject $process }
    }
}
