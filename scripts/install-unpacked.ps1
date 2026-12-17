# Installs release/win-unpacked over the current per-user installation, keeping the previous runtime as a backup.
# Use when NSIS is not available to build the Setup.exe. Run: powershell -ExecutionPolicy Bypass -File scripts\install-unpacked.ps1
# Check the build without writing anything (works while Pi Desktop is running): add -CheckOnly or -WhatIf.
# Backups are retained unless -PruneOldBackups is requested. The app is never started automatically.
[CmdletBinding(SupportsShouldProcess = $true)]
param([switch]$CheckOnly, [string]$Source, [switch]$PruneOldBackups)
$ErrorActionPreference = 'Stop'
$validateOnly = $CheckOnly -or $WhatIfPreference
$source = if ($Source) { [IO.Path]::GetFullPath($Source) } else { [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\release\win-unpacked')) }
$target = Join-Path $env:LOCALAPPDATA 'Programs\Pi Desktop'
$runtime = Join-Path $target 'runtime'
$exeName = 'Pi Desktop.exe'
$pkgRel = 'resources\app\package.json'

function Test-AppRunning {
  if (Get-Process -Name 'Pi Desktop' -ErrorAction SilentlyContinue) { return $true }
  # Also catch any process whose executable lives inside the install folder (renamed exe, helpers).
  $prefix = $target.TrimEnd('\') + '\'
  foreach ($p in (Get-Process -ErrorAction SilentlyContinue)) {
    try { $path = $p.Path } catch { $path = $null }
    if ($path -and $path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}

function Get-TreeSummary([string]$root) {
  $files = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction Stop)
  $bytes = 0L; foreach ($f in $files) { $bytes += $f.Length }
  return [pscustomobject]@{ Count = $files.Count; Bytes = $bytes }
}

function Get-BuildVersion([string]$root) {
  $pkg = Join-Path $root $pkgRel
  if (-not (Test-Path -LiteralPath $pkg -PathType Leaf)) { throw "Missing $pkgRel in $root." }
  $version = (Get-Content -LiteralPath $pkg -Raw | ConvertFrom-Json).version
  if (-not $version) { throw "No version field in $pkg." }
  return [string]$version
}

function Assert-Build([string]$root) {
  $exe = Join-Path $root $exeName
  if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "Missing $exeName in $root." }
  if ((Get-Item -LiteralPath $exe).Length -le 0) { throw "$exeName in $root is empty." }
  foreach ($relative in @('desktop\main.cjs','desktop\engine.mjs','build\index.html','build\app.js','build\app.css')) {
    $file = Join-Path $root ('resources\app\' + $relative)
    if (-not (Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Item -LiteralPath $file).Length -le 0) { throw "Missing or empty: $file" }
  }
  return (Get-BuildVersion $root)
}

# --- Source checks (read-only) ---
if (-not (Test-Path -LiteralPath (Join-Path $source $exeName) -PathType Leaf)) { throw "No build found at $source. Run npm run dist:win first." }
$version = Assert-Build $source
$sourceSummary = Get-TreeSummary $source
if ($sourceSummary.Count -eq 0) { throw "Build at $source contains no files." }
Write-Host "Source OK: version $version, $($sourceSummary.Count) files, $($sourceSummary.Bytes) bytes at $source"
$running = Test-AppRunning

if ($validateOnly) {
  Write-Host "Target: $runtime (exists: $(Test-Path -LiteralPath $runtime))"
  if ($running) { Write-Host 'Pi Desktop is running; a real install would be refused until it is closed.' }
  if (-not (Get-Command robocopy -ErrorAction SilentlyContinue)) { Write-Host 'Warning: robocopy not found; a real install would fail.' }
  Write-Host 'Check only: nothing was written.'
  exit 0
}

if ($running) { Write-Host 'Pi Desktop is running. Close it, then run this again.'; exit 1 }
if (-not $PSCmdlet.ShouldProcess($runtime, "Install Pi Desktop $version")) { exit 0 }
if (-not (Get-Command robocopy -ErrorAction SilentlyContinue)) { throw 'robocopy was not found.' }

# --- Stage a fresh copy next to the runtime (same volume, so the swap is a rename) ---
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$staging = Join-Path $target ('runtime-staging-' + $stamp)
$backup = Join-Path $target ('runtime-backup-' + $stamp)
$n = 1
while ((Test-Path -LiteralPath $staging) -or (Test-Path -LiteralPath $backup)) {
  $staging = Join-Path $target ("runtime-staging-$stamp-$n"); $backup = Join-Path $target ("runtime-backup-$stamp-$n"); $n++
}
New-Item -ItemType Directory -Force -Path $target | Out-Null

function Remove-Staging { if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue } }

robocopy $source $staging /E /COPY:DAT /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
$rc = $LASTEXITCODE
if ($rc -ge 8) { Remove-Staging; throw "Staging copy failed (robocopy $rc). The installed version was not touched." }
$global:LASTEXITCODE = 0

# --- Validate the staged copy before touching the runtime ---
try {
  $stagedVersion = Assert-Build $staging
  if ($stagedVersion -ne $version) { throw "Staged version $stagedVersion does not match source $version." }
  $stagedSummary = Get-TreeSummary $staging
  if ($stagedSummary.Count -ne $sourceSummary.Count -or $stagedSummary.Bytes -ne $sourceSummary.Bytes) {
    throw "Staged copy differs from source ($($stagedSummary.Count) files/$($stagedSummary.Bytes) bytes vs $($sourceSummary.Count)/$($sourceSummary.Bytes))."
  }
} catch {
  Remove-Staging
  throw "Staged copy failed validation: $($_.Exception.Message) The installed version was not touched."
}

# --- Swap: runtime -> backup, staging -> runtime; restore on failure ---
if (Test-AppRunning) { Remove-Staging; Write-Host 'Pi Desktop was started during staging. Close it, then run this again.'; exit 1 }
$hadRuntime = Test-Path -LiteralPath $runtime
if ($hadRuntime) {
  try { Move-Item -LiteralPath $runtime -Destination $backup }
  catch { Remove-Staging; throw "Could not move the current runtime aside (files may be in use): $($_.Exception.Message) Nothing was changed." }
}
try {
  Move-Item -LiteralPath $staging -Destination $runtime
  $null = Assert-Build $runtime
} catch {
  $swapError = $_.Exception.Message
  if ($hadRuntime) {
    $restoreError = $null
    try {
      if (Test-Path -LiteralPath $runtime) {
        # The failed new runtime is moved aside, never deleted blindly.
        Move-Item -LiteralPath $runtime -Destination ($staging + '-failed')
      }
      Move-Item -LiteralPath $backup -Destination $runtime
    } catch { $restoreError = $_.Exception.Message }
    if ($restoreError) { throw "Swap failed: $swapError Restore also failed: $restoreError The previous version is kept at $backup." }
    throw "Swap failed: $swapError The previous version was restored."
  }
  throw "Swap failed: $swapError"
}

$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PiDesktop'
if (Test-Path $key) {
  try { Set-ItemProperty $key -Name DisplayVersion -Value $version }
  catch { Write-Warning "Installed, but could not update the uninstall entry version: $($_.Exception.Message)" }
}
Write-Host "Installed $version to $runtime"
if ($hadRuntime) {
  Write-Host "Previous version kept at $backup"
  $old = @(Get-ChildItem -LiteralPath $target -Directory -Filter 'runtime-backup-*' | Where-Object { $_.Name -match '^runtime-backup-\d{8}-\d{6}(-\d+)?$' -and $_.FullName -ne $backup -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } | Sort-Object Name -Descending | Select-Object -Skip 1)
  if ($old.Count) {
    Write-Host "$($old.Count) older backups. The two latest are retained. Review: $target"
    if ($PruneOldBackups) { foreach ($dir in $old) { if ($PSCmdlet.ShouldProcess($dir.FullName,'Remove older runtime backup')) { Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction Continue } } }
  }
}
Write-Host 'Pi Desktop was not started. Launch it when ready.'
exit 0
