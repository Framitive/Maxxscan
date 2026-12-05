$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location -LiteralPath $repo
$flags = @('-p','maxxscan-p12fixture','-f','compose.yaml','-f','tests/p12-isolated/compose.isolated.yaml')
$evidence = Join-Path $repo 'artifacts/verification/P12'
docker compose @flags config -q
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
docker compose @flags down --timeout 2 | Out-Null
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
docker compose @flags up -d --no-build --wait --wait-timeout 90
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$poll = Start-Job -ScriptBlock {
    for ($i=0;$i -lt 35;$i++) {
        docker stats --no-stream --format '{{json .}}' maxxscan-p12fixture-api-1 maxxscan-p12fixture-open-seo-1 maxxscan-p12fixture-geo-optimizer-1
    }
}
try {
    docker compose @flags exec -T api python -c 'import urllib.request; r=urllib.request.urlopen("http://10.249.218.3/control",timeout=3); assert r.status==200'
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Get-Content -Raw -LiteralPath tests/p12-isolated/verify.py |
        docker compose @flags exec -T api python - 1> (Join-Path $evidence 'isolated-results.json') 2> (Join-Path $evidence 'isolated-errors.log')
    $result = $LASTEXITCODE
    docker compose @flags logs --no-color --no-log-prefix fixture |
        Set-Content -LiteralPath (Join-Path $evidence 'fixture-requests.ndjson') -Encoding utf8NoBOM
    $canary=@(docker compose @flags logs --no-color --no-log-prefix canary)
    $canary | Set-Content -LiteralPath (Join-Path $evidence 'canary-requests.ndjson') -Encoding utf8NoBOM
    $requests=@($canary | ForEach-Object {$_ | ConvertFrom-Json} | Where-Object kind -eq 'request')
    if($requests.Count -ne 1 -or $requests[0].path -ne '/control'){ $result=1; Write-Error 'Canary became reachable from an engine.' }
    docker network inspect --format '{{.Name}} internal={{.Internal}}' maxxscan-p12fixture_boundary maxxscan-p12fixture_canary |
        Set-Content -LiteralPath (Join-Path $evidence 'isolation-status.txt')
    foreach ($engine in @('open-seo','geo-optimizer')){
        docker compose @flags exec -T $engine python -c 'import os,socket; s=socket.socket(); s.settimeout(1); blocked=s.connect_ex(("127.0.0.1",8400)); assert blocked != 0; print(f"uid={os.getuid()} internal API rejected")' |
            Add-Content -LiteralPath (Join-Path $evidence 'isolation-status.txt')
        if ($LASTEXITCODE -ne 0) { $result=$LASTEXITCODE }
    }
    Get-Content -LiteralPath (Join-Path $evidence 'isolated-errors.log') -Tail 12
    Get-Content -LiteralPath (Join-Path $evidence 'isolated-results.json') -Tail 23
    exit $result
} finally {
    Stop-Job -Job $poll -ErrorAction SilentlyContinue
    Receive-Job -Job $poll -ErrorAction SilentlyContinue |
        Set-Content -LiteralPath (Join-Path $evidence 'docker-resource-samples.ndjson') -Encoding utf8NoBOM
    docker compose @flags down --timeout 2 | Out-Null
}
