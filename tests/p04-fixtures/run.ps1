$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$evidence = Join-Path $repo 'artifacts/verification/P04'
$image = 'maxxscan-p04-fixture:b78ed74'
$instance = [guid]::NewGuid().ToString('N').Substring(0,9)
$network = "maxxscan-p04-$instance"
$fixture = "maxxscan-p04-fixture-$instance"
docker network create --internal --subnet 10.249.216.0/28 $network | Out-Null
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
try {
    docker run -d --name $fixture --network $network --network-alias good.fixture.test --network-alias poor.fixture.test --mount "type=bind,source=$PSScriptRoot,target=/test,readonly" --cap-drop ALL --security-opt no-new-privileges $image python /test/server.py | Out-Null
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $identity = docker network inspect --format '{{.Name}} internal={{.Internal}} driver={{.Driver}}' $network
    $identity | Set-Content -LiteralPath "$evidence/fixture-network.txt"
    docker image inspect --format '{{.Id}}' $image | Add-Content -LiteralPath "$evidence/fixture-network.txt"
    docker run --rm --network $network --mount "type=bind,source=$PSScriptRoot,target=/test,readonly" --cap-drop ALL --security-opt no-new-privileges -e MAXXSCAN_ISOLATED_FIXTURE=p04 $image python /test/runner.py 2> "$evidence/fixture-runner.log" | Set-Content -LiteralPath "$evidence/fixture-results.json" -Encoding utf8NoBOM
    $testExit = $LASTEXITCODE
    docker logs $fixture *> "$evidence/fixture-server.log"
    Write-Output "$identity test runner exit $testExit"
    if ($testExit -ne 0) { Get-Content -LiteralPath "$evidence/fixture-runner.log" -Tail 26 }
    exit $testExit
} finally {
    docker stop -t 2 $fixture 2>$null | Out-Null
    docker rm $fixture 2>$null | Out-Null
    docker network rm $network 2>$null | Out-Null
}
