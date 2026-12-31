#Requires -Version 5.1
<#
.SYNOPSIS
  eufyMake CraftKit — Hardened Windows Bootstrap Installer (Lite Mode)
.DESCRIPTION
  Downloads eufyMake-CraftKit into a clean, unused target directory (or updates
  an already-verified clean git clone whose origin URL and branch match), validates
  archive integrity (anti-zip-slip, single root, entry/size caps, optional SHA-256),
  and launches desktop\Start-CraftKit.cmd. Never modifies Studio binaries.
.EXAMPLE
  # Recommended: download, inspect, pin a release tag/commit, then run:
  #   irm https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.0/install.ps1 -OutFile install.ps1
  #   notepad .\install.ps1
  #   .\install.ps1 -Repo "wukong0916/eufyMake-CraftKit" -Ref "v1.0.0" -ExpectedZipSha256 "<SHA256>"
#>
param(
  [string]$Repo = $(if ($env:CRAFTKIT_REPO) { $env:CRAFTKIT_REPO } else { 'wukong0916/eufyMake-CraftKit' }),
  [string]$Ref = $(if ($env:CRAFTKIT_REF) { $env:CRAFTKIT_REF } elseif ($env:CRAFTKIT_BRANCH) { $env:CRAFTKIT_BRANCH } else { 'main' }),
  [string]$InstallDir = $(if ($env:CRAFTKIT_DIR) { $env:CRAFTKIT_DIR } else { Join-Path $HOME 'eufyMake-CraftKit' }),
  [string]$ExpectedZipSha256 = $(if ($env:CRAFTKIT_ZIP_SHA256) { $env:CRAFTKIT_ZIP_SHA256 } else { '' }),
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$PlaceholderPrefix = '<O' + 'WNER>/'
if ([string]::IsNullOrWhiteSpace($Repo) -or $Repo.StartsWith($PlaceholderPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
  Write-Host '[CraftKit] ERROR: Specify the published GitHub repository via -Repo "owner/eufyMake-CraftKit" (or $env:CRAFTKIT_REPO).' -ForegroundColor Red
  exit 1
}
if ($Repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
  throw "Invalid repository slug: $Repo"
}
if ([string]::IsNullOrWhiteSpace($Ref) -or $Ref.StartsWith('-') -or $Ref -match '\.\.' -or $Ref -match '[\\:*?"<>|\s]' -or $Ref -notmatch '^[A-Za-z0-9._/-]{1,128}$') {
  throw "Invalid git ref/tag/branch: $Ref"
}
if ($ExpectedZipSha256 -and $ExpectedZipSha256 -notmatch '^[A-Fa-f0-9]{64}$') {
  throw "Invalid ExpectedZipSha256 (must be 64 hex chars): $ExpectedZipSha256"
}

function Test-IsReparsePoint([string]$p) {
  if (-not (Test-Path -LiteralPath $p)) { return $false }
  $item = Get-Item -LiteralPath $p -Force
  return [bool]($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
}

function Assert-NoSymlinkAncestors([string]$targetPath) {
  $full = [System.IO.Path]::GetFullPath($targetPath)
  $cur = $full
  while ($cur) {
    if (Test-Path -LiteralPath $cur) {
      if (Test-IsReparsePoint $cur) {
        throw "Refusing symlink/reparse point in path: $cur"
      }
    }
    $parent = Split-Path -Path $cur -Parent
    if (-not $parent -or $parent -eq $cur) { break }
    $cur = $parent
  }
}

$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
Assert-NoSymlinkAncestors $InstallDir
Write-Host "[CraftKit] Target directory: $InstallDir (repo=$Repo ref=$Ref)" -ForegroundColor Cyan

$expectedHttpsUrl = "https://github.com/$Repo.git"
$gitCmd = Get-Command git -ErrorAction SilentlyContinue
$gitWorks = $false
if ($gitCmd) {
  try {
    & git --version *> $null
    if ($LASTEXITCODE -eq 0) { $gitWorks = $true }
  } catch { $gitWorks = $false }
}

if (Test-Path -LiteralPath $InstallDir) {
  if (Test-IsReparsePoint $InstallDir) {
    throw "Refusing existing symlink/junction destination: $InstallDir"
  }
  $gitMeta = Join-Path $InstallDir '.git'
  if (-not $gitWorks -or -not (Test-Path -LiteralPath $gitMeta)) {
    throw "Destination already exists and is NOT a verified git checkout: $InstallDir. Remove it or pass a fresh -InstallDir."
  }
  # A5: Verify provenance (origin URL, cleanliness, branch) before trusting or updating an existing checkout
  $remoteUrl = (& git -C $InstallDir remote get-url origin 2>$null | Out-String).Trim()
  $normRemote = ($remoteUrl -replace '\.git$', '').ToLowerInvariant()
  $normExpected = ($expectedHttpsUrl -replace '\.git$', '').ToLowerInvariant()
  if ($normRemote -ne $normExpected) {
    throw "Existing git checkout origin mismatch (got '$remoteUrl', expected '$expectedHttpsUrl'). Refusing to trust or launch."
  }
  $dirty = (& git -C $InstallDir status --porcelain 2>$null | Out-String).Trim()
  if ($dirty) {
    throw "Existing git checkout has uncommitted changes ($InstallDir). Refusing to overwrite or launch unverified files."
  }
  $curBranch = (& git -C $InstallDir rev-parse --abbrev-ref HEAD 2>$null | Out-String).Trim()
  if ($curBranch -ne $Ref) {
    throw "Existing git checkout is on branch '$curBranch' (expected '$Ref'). Switch cleanly or pass a new -InstallDir."
  }
  if ($ExpectedZipSha256) {
    Write-Host '[CraftKit] Note: -ExpectedZipSha256 applies to ZIP download mode; verified existing clean git clone.' -ForegroundColor Yellow
  }
  Write-Host '[CraftKit] Verified clean matching git clone — pulling fast-forward updates...' -ForegroundColor Cyan
  & git -C $InstallDir pull --ff-only origin $Ref
  if ($LASTEXITCODE -ne 0) { throw "git pull failed (exit $LASTEXITCODE)" }
} elseif ($gitWorks -and -not $ExpectedZipSha256) {
  $parentDir = Split-Path -Path $InstallDir -Parent
  if (-not (Test-Path -LiteralPath $parentDir)) { New-Item -ItemType Directory -Path $parentDir -Force | Out-Null }
  $stageDir = Join-Path $parentDir ('.craftkit-stage-' + [Guid]::NewGuid().ToString('N'))
  try {
    Write-Host "[CraftKit] Cloning $expectedHttpsUrl (ref: $Ref)..." -ForegroundColor Cyan
    & git clone --depth 1 --branch $Ref -- $expectedHttpsUrl $stageDir
    if ($LASTEXITCODE -ne 0) { throw "git clone failed (exit $LASTEXITCODE)" }
    $stagedLauncher = Join-Path $stageDir 'desktop\Start-CraftKit.cmd'
    if (-not (Test-Path -LiteralPath $stagedLauncher -PathType Leaf) -or (Test-IsReparsePoint $stagedLauncher)) {
      throw "Staged repository missing regular launcher: $stagedLauncher"
    }
    Move-Item -LiteralPath $stageDir -Destination $InstallDir
  } finally {
    if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue }
  }
} else {
  # A6: Hardened ZIP download + optional SHA-256 + defensive extraction (anti-zip-slip, duplicate check, size/entry caps, exact 1 root)
  $zipUrl = if ($Ref -match '^[0-9a-f]{40}$') {
    "https://github.com/$Repo/archive/$Ref.zip"
  } elseif ($Ref -match '^v?\d+\.\d+') {
    "https://github.com/$Repo/archive/refs/tags/$Ref.zip"
  } else {
    "https://github.com/$Repo/archive/refs/heads/$Ref.zip"
  }
  $parentDir = Split-Path -Path $InstallDir -Parent
  if (-not (Test-Path -LiteralPath $parentDir)) { New-Item -ItemType Directory -Path $parentDir -Force | Out-Null }
  $tmpZip = Join-Path $parentDir ('.craftkit-dl-' + [Guid]::NewGuid().ToString('N') + '.zip')
  $stageDir = Join-Path $parentDir ('.craftkit-stage-' + [Guid]::NewGuid().ToString('N'))
  try {
    Write-Host "[CraftKit] Downloading archive: $zipUrl ..." -ForegroundColor Cyan
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $zipUrl -OutFile $tmpZip -UseBasicParsing
    if ($ExpectedZipSha256) {
      $gotHash = (Get-FileHash -LiteralPath $tmpZip -Algorithm SHA256).Hash
      if ($gotHash.ToLowerInvariant() -ne $ExpectedZipSha256.ToLowerInvariant()) {
        throw "Archive SHA-256 mismatch! expected=$ExpectedZipSha256 got=$gotHash"
      }
      Write-Host "[CraftKit] Verified archive SHA-256: $gotHash" -ForegroundColor Green
    }
    New-Item -ItemType Directory -Path $stageDir -Force | Out-Null
    $stageFull = [System.IO.Path]::GetFullPath($stageDir)
    $stagePrefix = $stageFull.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $archive = [System.IO.Compression.ZipFile]::OpenRead($tmpZip)
    try {
      $MAX_ENTRIES = 2000
      $MAX_BYTES = 120 * 1024 * 1024
      if ($archive.Entries.Count -gt $MAX_ENTRIES) {
        throw "Archive entry count exceeds safety limit ($($archive.Entries.Count) > $MAX_ENTRIES)"
      }
      $seenEntries = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
      $topRoots = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
      [long]$totalBytes = 0
      foreach ($entry in $archive.Entries) {
        $rawName = $entry.FullName
        if ([string]::IsNullOrWhiteSpace($rawName)) { continue }
        # Reject Unix symlinks stored in external attributes (0xA000 << 16)
        $unixMode = ($entry.ExternalAttributes -shr 16) -band 0xF000
        if ($unixMode -eq 0xA000) { throw "Archive contains symlink entry (rejected): $rawName" }
        $norm = $rawName.Replace('\', '/')
        if ($norm.StartsWith('/') -or $norm -match '^[A-Za-z]:' -or $norm -match '(^|/)\.\.(/|$)') {
          throw "Archive path traversal rejected: $rawName"
        }
        $trimNorm = $norm.TrimEnd('/')
        if ($trimNorm) {
          if (-not $seenEntries.Add($trimNorm)) {
            throw "Duplicate normalized archive entry rejected: $rawName"
          }
          $firstSeg = ($trimNorm -split '/')[0]
          [void]$topRoots.Add($firstSeg)
        }
        $totalBytes += [long]$entry.Length
        if ($totalBytes -gt $MAX_BYTES) {
          throw "Archive expanded size exceeds safety limit ($totalBytes > $MAX_BYTES bytes)"
        }
        $destPath = [System.IO.Path]::GetFullPath((Join-Path $stageFull ($norm -replace '/', [System.IO.Path]::DirectorySeparatorChar)))
        if (-not $destPath.StartsWith($stagePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
          throw "Archive entry escapes staging root: $rawName"
        }
        if ($norm.EndsWith('/')) {
          New-Item -ItemType Directory -Path $destPath -Force | Out-Null
        } else {
          $destDir = Split-Path -Path $destPath -Parent
          if (-not (Test-Path -LiteralPath $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
          [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $false)
        }
      }
      if ($topRoots.Count -ne 1) {
        throw "Archive must contain exactly 1 top-level root folder (found $($topRoots.Count))."
      }
    } finally {
      $archive.Dispose()
    }
    $extractedDirs = @(Get-ChildItem -LiteralPath $stageDir -Directory)
    if ($extractedDirs.Count -ne 1) {
      throw "Expected 1 extracted root directory, found $($extractedDirs.Count)."
    }
    $extractedRoot = $extractedDirs[0].FullName
    $stagedLauncher = Join-Path $extractedRoot 'desktop\Start-CraftKit.cmd'
    if (-not (Test-Path -LiteralPath $stagedLauncher -PathType Leaf) -or (Test-IsReparsePoint $stagedLauncher)) {
      throw "Extracted archive missing regular launcher: $stagedLauncher"
    }
    Move-Item -LiteralPath $extractedRoot -Destination $InstallDir
  } finally {
    if (Test-Path -LiteralPath $tmpZip) { Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $stageDir) { Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

$launcher = Join-Path $InstallDir 'desktop\Start-CraftKit.cmd'
if (-not (Test-Path -LiteralPath $launcher -PathType Leaf) -or (Test-IsReparsePoint $launcher)) {
  throw "Launcher missing or invalid after install: $launcher"
}

Write-Host "[CraftKit] Installed & verified -> $InstallDir" -ForegroundColor Green
if (-not $NoLaunch) {
  Write-Host '[CraftKit] Starting eufyMake CraftKit (Lite Mode)...' -ForegroundColor Green
  Start-Process -FilePath $launcher -WorkingDirectory (Split-Path -Path $launcher -Parent)
}
