param(
  [string]$EvidenceRun = $(if ($env:DSH_EVIDENCE_RUN) { $env:DSH_EVIDENCE_RUN } else { "linux-container-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))" }),
  [string]$Image = 'dsh-build-full-2012-current:latest',
  [string]$OutputRoot = ''
)

$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ([string]::IsNullOrWhiteSpace($OutputRoot)) {
  $OutputRoot = Join-Path $workspace "bench/$EvidenceRun"
}
$output = [IO.Path]::GetFullPath($OutputRoot)
if (-not $output.StartsWith($workspace, [StringComparison]::OrdinalIgnoreCase)) {
  throw "OutputRoot must stay inside the workspace"
}
New-Item -ItemType Directory -Force -Path $output | Out-Null

& docker image inspect $Image *> $null
if ($LASTEXITCODE -ne 0) {
  throw "Docker image '$Image' is unavailable. Build or select the project Linux GUI image first."
}

$mount = "$workspace`:/workspace"
function Invoke-LinuxProbe([string]$Command) {
  & docker run --rm --network none -e "DSH_EVIDENCE_RUN=$EvidenceRun" -v $mount -w /workspace $Image bash -lc $Command
  if ($LASTEXITCODE -ne 0) { throw "Linux probe failed with exit code $LASTEXITCODE" }
}

$root = "/workspace/bench/$EvidenceRun"
Invoke-LinuxProbe "mkdir -p '$root/cross-platform-real-apps/linux' '$root/taint-persistence-restart' '$root/long-horizon-recovery-chain'"
Invoke-LinuxProbe "node bench/probe-cross-platform-real-apps.mjs '$root/cross-platform-real-apps/report.json' && node scripts/verify_cross_platform_real_apps_report.mjs '$root/cross-platform-real-apps/report.json'"
Invoke-LinuxProbe "node bench/probe-linux-native-editor-matrix.mjs '$root/cross-platform-real-apps/linux/editor-matrix.json' && node scripts/verify_linux_native_editor_matrix_report.mjs '$root/cross-platform-real-apps/linux/editor-matrix.json'"
Invoke-LinuxProbe "node bench/probe-real-app-repetitions.mjs '$root/cross-platform-real-apps/linux/editor-current-repeats.jsonl' linux-editor-matrix linux 5 '$root/cross-platform-real-apps/linux/editor-matrix.json' && node scripts/verify_real_app_repetitions.mjs '$root/cross-platform-real-apps/linux/editor-current-repeats.jsonl' linux-editor-matrix linux 5 '$root/cross-platform-real-apps/linux/editor-matrix.json'"
Invoke-LinuxProbe "node bench/probe-taint-persistence-restart.mjs '$root/taint-persistence-restart/report.json' && node scripts/verify_taint_persistence_restart_report.mjs '$root/taint-persistence-restart/report.json'"
Invoke-LinuxProbe "node bench/probe-long-horizon-recovery-chain.mjs '$root/long-horizon-recovery-chain/report.json' && node scripts/verify_long_horizon_recovery_chain_report.mjs '$root/long-horizon-recovery-chain/report.json'"
Invoke-LinuxProbe "node bench/probe-real-app-repetitions.mjs '$root/long-horizon-recovery-chain/long-horizon-repeats.jsonl' long-horizon linux 2 '$root/long-horizon-recovery-chain/report.json' && node scripts/verify_real_app_repetitions.mjs '$root/long-horizon-recovery-chain/long-horizon-repeats.jsonl' long-horizon linux 2 '$root/long-horizon-recovery-chain/report.json'"

Write-Output "Linux container evidence completed at $output"
Write-Output "This is an isolated Linux GUI runner under Docker/WSL. It does not provide Windows or macOS evidence."
