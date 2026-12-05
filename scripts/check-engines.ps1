$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
& '.venv/Scripts/python.exe' -m pip check
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& '.venv/Scripts/python.exe' -c "from importlib.metadata import version; from geo_optimizer import audit; assert callable(audit); assert version('geo-optimizer-skill') == '4.30.4'; print('GEO Optimizer 4.30.4 import OK')"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& '.venv/Scripts/geo.exe' audit --help
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Push-Location -LiteralPath '.runtime/open-seo'
try {
    & './node_modules/.bin/tsx.cmd' -e "import { runAudit } from './src/server/audit/index.ts'; if (typeof runAudit !== 'function') process.exit(1); console.log('OpenSEO runAudit import OK')"
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
