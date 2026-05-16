param(
    [string]$Out = "report.json",
    [string[]]$RandomizedSeeds = @("9999", "31415", "27182", "16180", "11235"),
    [int]$RandPeers = 5,
    [int]$RandOps = 150
)

$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$RunPy = Join-Path $Root "Anvil-P-E\bench-p01-crdt\run.py"
$ArgsList = @(
    $RunPy,
    "--adapter", "adapters.myteam:Engine",
    "--fk-policy", "tombstone",
    "--randomized-seeds"
)
$ArgsList += $RandomizedSeeds | ForEach-Object { $_ -split "," } | Where-Object { $_ -ne "" }
$ArgsList += @(
    "--rand-peers", [string]$RandPeers,
    "--rand-ops", [string]$RandOps,
    "--out", $Out
)

python @ArgsList

Write-Host "Benchmark report written to $Out"
