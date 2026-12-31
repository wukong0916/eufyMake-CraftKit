<#
.SYNOPSIS
  One-click launcher for eufyMake Studio + CraftKit plugins (silent background daemon).
.DESCRIPTION
  1. Automatically provisions portable Node.js 22 if missing (zero prompts, zero admin rights).
  2. Auto-detects eufyMake Studio (with drag-and-drop fallback if installed in a custom path).
  3. Launches Studio with local CDP port 9230 and spawns the CraftKit daemon HIDDEN in the background.
  4. Closes this terminal window automatically; the hidden daemon auto-exits when you close Studio.
#>
param(
  [string]$StudioExe = "",
  [int]$CdpPort = 9230,
  [switch]$Foreground
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$SavedExeFile = [System.IO.Path]::Combine($Root, ".studio-path.txt")
$PidFile = [System.IO.Path]::Combine($Root, ".craftkit.pid")
$SpritePort = 17821

function Test-LocalPort([int]$Port) {
  $tcp = $null
  try {
    $tcp = New-Object System.Net.Sockets.TcpClient
    $ar = $tcp.BeginConnect("127.0.0.1", $Port, $null, $null)
    if ($ar.AsyncWaitHandle.WaitOne(350, $false)) {
      $tcp.EndConnect($ar)
      return $true
    }
  } catch {} finally {
    if ($tcp) { try { $tcp.Close() } catch {} }
  }
  return $false
}

function Safe-Combine([string]$a, [string]$b) {
  try {
    if (-not $a) { return $null }
    return [System.IO.Path]::Combine($a.Trim().Trim('"'), $b)
  } catch { return $null }
}

function Resolve-LnkTarget([string]$lnkPath) {
  try {
    $sh = New-Object -ComObject WScript.Shell
    $sc = $sh.CreateShortcut($lnkPath)
    if ($sc -and $sc.TargetPath -and (Test-Path -LiteralPath $sc.TargetPath)) { return $sc.TargetPath }
  } catch {}
  return $null
}

function Find-StudioExe {
  if ($StudioExe -and (Test-Path -LiteralPath $StudioExe)) { return $StudioExe }
  if (Test-Path -LiteralPath $SavedExeFile) {
    try {
      $saved = (Get-Content -LiteralPath $SavedExeFile -Raw -ErrorAction SilentlyContinue).Trim().Trim('"')
      if ($saved -and (Test-Path -LiteralPath $saved)) { return $saved }
    } catch {}
  }

  $candidates = New-Object System.Collections.Generic.List[string]
  foreach ($p in @(
    (Safe-Combine $env:LOCALAPPDATA "Programs\eufyMake Studio\eufymake studio.exe"),
    (Safe-Combine $env:ProgramFiles "eufyMake Studio\eufymake studio.exe"),
    (Safe-Combine ${env:ProgramFiles(x86)} "eufyMake Studio\eufymake studio.exe"),
    (Safe-Combine $env:LOCALAPPDATA "Programs\AnkerMake Studio\AnkerMake Studio.exe"),
    (Safe-Combine $env:ProgramFiles "AnkerMake Studio\AnkerMake Studio.exe")
  )) { if ($p) { $candidates.Add($p) } }

  try {
    $drives = [System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -eq "Fixed" }
    foreach ($d in $drives) {
      foreach ($sub in @("eufyMake Studio\eufymake studio.exe", "AnkerMake Studio\AnkerMake Studio.exe")) {
        $p = Safe-Combine $d.RootDirectory.FullName $sub
        if ($p) { $candidates.Add($p) }
      }
    }
  } catch {}

  foreach ($p in $candidates) {
    try { if ($p -and (Test-Path -LiteralPath $p)) { return $p } } catch {}
  }

  $shortcutDirs = @(
    [Environment]::GetFolderPath("Desktop"),
    [Environment]::GetFolderPath("CommonDesktopDirectory"),
    (Safe-Combine $env:APPDATA "Microsoft\Windows\Start Menu\Programs"),
    (Safe-Combine $env:ProgramData "Microsoft\Windows\Start Menu\Programs")
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
  foreach ($dir in $shortcutDirs) {
    try {
      $lnks = Get-ChildItem -LiteralPath $dir -Filter "*.lnk" -Recurse -Depth 2 -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match "eufyMake|AnkerMake|Anker Make" }
      foreach ($l in $lnks) {
        $t = Resolve-LnkTarget $l.FullName
        if ($t -and $t -match '\.exe$') { return $t }
      }
    } catch {}
  }

  $regPaths = @(
    "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
    "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*"
  )
  foreach ($rp in $regPaths) {
    try {
      $items = Get-ItemProperty $rp -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match "eufyMake|AnkerMake|Anker Make" }
      foreach ($it in $items) {
        if ($it.InstallLocation) {
          foreach ($nm in @("eufymake studio.exe", "AnkerMake Studio.exe", "Anker Make Studio.exe")) {
            $exe = Safe-Combine $it.InstallLocation $nm
            if ($exe -and (Test-Path -LiteralPath $exe)) { return $exe }
          }
        }
        if ($it.DisplayIcon) {
          $ico = ($it.DisplayIcon -replace ',\d+$', '').Trim().Trim('"')
          if ($ico -match '\.exe$' -and (Test-Path -LiteralPath $ico)) { return $ico }
        }
      }
    } catch {}
  }
  return $null
}

function Test-OpenJsCodeSignature([string]$FilePath) {
  try {
    if (-not (Test-Path -LiteralPath $FilePath)) { return $false }
    if ((Get-Item -LiteralPath $FilePath).Length -lt 20MB) { return $false }
    $sig = Get-AuthenticodeSignature -LiteralPath $FilePath -ErrorAction Stop
    if (-not $sig -or $sig.Status -ne 'Valid') { return $false }
    $subj = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { "" }
    # R01: 严格核对签名发布者为 OpenJS Foundation / Node.js Foundation
    if ($subj -notmatch 'OpenJS Foundation|Node\.js Foundation') { return $false }
    return $true
  } catch {
    return $false
  }
}

function Find-NodeExe {
  $localPortable = Safe-Combine $Root ".node\node.exe"
  if ($localPortable -and (Test-Path -LiteralPath $localPortable)) {
    # R01: 复用本地缓存便携 node.exe 前同样核验 OpenJS 数字签名，防缓存篡改
    if (Test-OpenJsCodeSignature $localPortable) { return $localPortable }
    Write-Host "[CraftKit] 警告：本地缓存 .node\node.exe 签名校验未通过，将忽略并重新获取可信版本。" -ForegroundColor Yellow
  }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source)) { return $cmd.Source }
  foreach ($p in @(
    (Safe-Combine $env:ProgramFiles "nodejs\node.exe"),
    (Safe-Combine ${env:ProgramFiles(x86)} "nodejs\node.exe"),
    (Safe-Combine $env:LOCALAPPDATA "Programs\nodejs\node.exe"),
    (Safe-Combine $env:NVM_SYMLINK "node.exe")
  )) {
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
  }
  return $null
}

function Get-NodeMajor([string]$nodeExe) {
  if (-not $nodeExe) { return @{ Raw = ""; Major = 0 } }
  $raw = ""
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $out = & $nodeExe -v 2>$null
    if ($LASTEXITCODE -eq 0 -and $out) { $raw = ($out | Select-Object -First 1).ToString().Trim() }
  } catch {} finally {
    $ErrorActionPreference = $prevEap
  }
  $maj = 0
  if ($raw -match '^v(\d+)') { $maj = [int]$Matches[1] }
  return @{ Raw = $raw; Major = $maj }
}

function Test-TrustedNodeBinary([string]$FilePath, [string]$ShasumsUrl, [string]$RelEntry) {
  # R01: 执行下载的 node.exe 之前必须先完成 SHA-256 清单核验 + Windows Authenticode (OpenJS) 数字签名校验
  try {
    if (-not (Test-OpenJsCodeSignature $FilePath)) {
      Write-Host "           [安全校验] node.exe 数字签名无效或发布者非 OpenJS Foundation，已拒绝执行" -ForegroundColor Red
      return $false
    }
    $wc = New-Object System.Net.WebClient
    $wc.Encoding = [System.Text.Encoding]::UTF8
    $wc.Headers.Add("User-Agent", "eufyMake-CraftKit/1.0")
    $sums = $wc.DownloadString($ShasumsUrl)
    $expected = ""
    foreach ($ln in ($sums -split "`r?`n")) {
      if ($ln -match ("^([0-9a-fA-F]{64})\s+" + [regex]::Escape($RelEntry) + "\s*$")) {
        $expected = $Matches[1].ToLowerInvariant()
        break
      }
    }
    if (-not $expected) {
      Write-Host "           [安全校验] 未在 SHASUMS256.txt 中找到 $RelEntry 校验项，已拒绝执行" -ForegroundColor Red
      return $false
    }
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $FilePath).Hash.ToLowerInvariant()
    if ($actual -ne $expected) {
      Write-Host "           [安全校验] SHA-256 不匹配 (expected=$expected actual=$actual)，已拒绝执行" -ForegroundColor Red
      return $false
    }
    Write-Host "           [安全校验] ✓ SHA-256 与 OpenJS 数字签名校验通过" -ForegroundColor DarkGreen
    return $true
  } catch {
    Write-Host "           [安全校验] 校验失败：$($_.Exception.Message)" -ForegroundColor Red
    return $false
  }
}

function Download-PortableNode {
  $nodeDir = Safe-Combine $Root ".node"
  $target  = Safe-Combine $nodeDir "node.exe"
  $tmpFile = Safe-Combine $nodeDir "node.exe.tmp"
  if (-not (Test-Path -LiteralPath $nodeDir)) { $null = New-Item -ItemType Directory -Path $nodeDir -Force }
  $arch = if ([Environment]::Is64BitOperatingSystem) { "win-x64" } else { "win-x86" }
  $relEntry = "$arch/node.exe"
  $urls = @(
    @{ Name = "阿里云国内镜像"; Base = "https://npmmirror.com/mirrors/node/latest-v22.x" },
    @{ Name = "清华校园镜像";   Base = "https://mirrors.tuna.tsinghua.edu.cn/nodejs-release/latest-v22.x" },
    @{ Name = "Node.js 官方源"; Base = "https://nodejs.org/dist/latest-v22.x" }
  )
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
  foreach ($src in $urls) {
    $binUrl = "$($src.Base)/$relEntry"
    $sumUrl = "$($src.Base)/SHASUMS256.txt"
    Write-Host "[CraftKit] 正在自动准备 Node.js 22 独立运行环境（$($src.Name)，约 77MB，免安装、仅首次需要）..." -ForegroundColor Cyan
    try {
      if (Test-Path -LiteralPath $tmpFile) { Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue }
      $req = [System.Net.HttpWebRequest]::Create($binUrl)
      $req.Timeout = 15000
      $req.ReadWriteTimeout = 30000
      $req.UserAgent = "eufyMake-CraftKit/1.0"
      $resp = $req.GetResponse()
      $total = $resp.ContentLength
      $inStream = $resp.GetResponseStream()
      $outStream = [System.IO.File]::Create($tmpFile)
      $buf = New-Object byte[] 131072
      $done = 0L
      $lastPct = -1
      try {
        while (($n = $inStream.Read($buf, 0, $buf.Length)) -gt 0) {
          $outStream.Write($buf, 0, $n)
          $done += $n
          if ($total -gt 0) {
            $pct = [int][Math]::Floor(($done * 100.0) / $total)
            if ($pct -ne $lastPct -and ($pct % 5 -eq 0 -or $pct -eq 100)) {
              $lastPct = $pct
              $bars = [int][Math]::Floor($pct / 5)
              $barStr = ("#" * $bars) + ("-" * (20 - $bars))
              $mbDone = [Math]::Round($done / 1MB, 1)
              $mbTot  = [Math]::Round($total / 1MB, 1)
              Write-Host ("`r           [{0}] {1,3}% ({2} / {3} MB)   " -f $barStr, $pct, $mbDone, $mbTot) -NoNewline -ForegroundColor DarkCyan
            }
          }
        }
        Write-Host ""
      } finally {
        $outStream.Dispose()
        $inStream.Dispose()
        $resp.Dispose()
      }
      if (Test-TrustedNodeBinary -FilePath $tmpFile -ShasumsUrl $sumUrl -RelEntry $relEntry) {
        Move-Item -LiteralPath $tmpFile -Destination $target -Force
        $chk = Get-NodeMajor $target
        if ($chk.Major -ge 22) { return $target }
      }
    } catch {
      Write-Host ""
      Write-Host "           $($src.Name) 连接超时或失败，自动切换下一个源..." -ForegroundColor DarkYellow
    } finally {
      if (Test-Path -LiteralPath $tmpFile) { Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue }
    }
  }
  return $null
}

function Stop-ExistingDaemon {
  if (Test-Path -LiteralPath $PidFile) {
    try {
      $oldPid = [int](Get-Content -LiteralPath $PidFile -Raw -ErrorAction SilentlyContinue).Trim()
      if ($oldPid -gt 0) {
        # R02: 停止前核对进程名与完整规范脚本路径确实属于本目录 CraftKit em_inject.mjs，防止 PID 复用误杀无关 node 进程
        $expectedInject = [System.IO.Path]::GetFullPath((Safe-Combine $Root "host\em_inject.mjs"))
        $wmi = Get-CimInstance Win32_Process -Filter "ProcessId=$oldPid" -ErrorAction SilentlyContinue
        if ($wmi -and $wmi.Name -match '^node' -and $wmi.CommandLine -like "*$expectedInject*") {
          Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
          Start-Sleep -Milliseconds 300
        }
      }
    } catch {}
    Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
  }
}

# 1. Zero-prompt automatic Node.js 22 provisioning
$node = Find-NodeExe
$nv = Get-NodeMajor $node
if (-not $node -or $nv.Major -lt 22) {
  Write-Host ""
  $node = Download-PortableNode
  $nv = Get-NodeMajor $node
  if (-not $node -or $nv.Major -lt 22) {
    Write-Host "[CraftKit] 3 个镜像源均无法连接（请检查网络/防火墙），正在打开 Node.js 官网..." -ForegroundColor Red
    Write-Host "           请下载绿色 LTS 安装包一路「下一步」装完后，重新双击 Start-CraftKit 即可。" -ForegroundColor Yellow
    try { Start-Process "https://nodejs.org/" } catch {}
    exit 1
  }
  Write-Host "[CraftKit] ✓ Node.js $($nv.Raw) 独立环境已自动配置完成！" -ForegroundColor Green
}
$nodeVerRaw = $nv.Raw

# 2. Locate eufyMake Studio (drag-and-drop fallback if custom install folder)
$exe = Find-StudioExe
if (-not $exe) {
  Write-Host ""
  Write-Host "[CraftKit] 未能自动定位 eufyMake Studio 安装路径。" -ForegroundColor Yellow
  Write-Host "           请直接把桌面的「eufyMake Studio」图标拖进此黑框后按回车:" -ForegroundColor Cyan -NoNewline
  $manual = (Read-Host " ").Trim().Trim('"')
  if ($manual -match '\.lnk$' -and (Test-Path -LiteralPath $manual)) {
    $manual = Resolve-LnkTarget $manual
  }
  if ($manual -and (Test-Path -LiteralPath $manual) -and $manual -match '\.exe$') {
    $exe = $manual
    try { Set-Content -LiteralPath $SavedExeFile -Value $exe -Encoding UTF8 } catch {}
  } else {
    Write-Host "[CraftKit] 未识别到有效的 Studio 程序路径，已退出。" -ForegroundColor Red
    exit 1
  }
}

Write-Host "[CraftKit] 运行环境: Node $nodeVerRaw" -ForegroundColor DarkGray
Write-Host "[CraftKit] 目标程序: $exe" -ForegroundColor Green
Write-Host "[CraftKit] 正在打包最新插件..." -ForegroundColor Cyan
& $node (Safe-Combine $Root "host\build-bundle.mjs")
# R03: 打包失败立即中止，不带坏包继续启动
if ($LASTEXITCODE -ne 0) {
  Write-Host "[CraftKit] 插件打包失败 (exit=$LASTEXITCODE)，已停止启动。" -ForegroundColor Red
  exit 1
}

# 3. Launch or attach to Studio on CDP port 9230
$cdpAlive = Test-LocalPort $CdpPort
if (-not $cdpAlive) {
  $running = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'eufymake|ankermake' }
  if ($running) {
    Write-Host ""
    Write-Host "[CraftKit] 检测到 eufyMake Studio 已在运行，但未开启插件调试端口 $CdpPort。" -ForegroundColor Yellow
    # R02: 默认取消，仅在用户显式输入 Y 后才重启，保护未保存画布
    Write-Host "           请先保存当前作品；输入 Y 并回车自动重启载入插件（直接回车或 N 取消）:" -ForegroundColor Cyan -NoNewline
    $ans = (Read-Host " ").Trim()
    if ($ans -notmatch '^[Yy]') {
      Write-Host "[CraftKit] 已取消重启，未关闭正在运行的 Studio。" -ForegroundColor Yellow
      exit 0
    }
    Write-Host "[CraftKit] 正在请求 eufyMake Studio 优雅退出..." -ForegroundColor Cyan
    foreach ($proc in $running) { try { $null = $proc.CloseMainWindow() } catch {} }
    Start-Sleep -Seconds 4
    $still = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'eufymake|ankermake' }
    if ($still) {
      Write-Host "[CraftKit] Studio 仍在等待关闭（可能存在未保存弹窗），输入 F 强制结束，直接回车取消:" -ForegroundColor Yellow -NoNewline
      $forceAns = (Read-Host " ").Trim()
      if ($forceAns -notmatch '^[Ff]') { exit 0 }
      $still | Stop-Process -Force -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 2
    }
  }
  Write-Host "[CraftKit] 正在启动 eufyMake Studio..." -ForegroundColor Cyan
  Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) -ArgumentList "--remote-debugging-port=$CdpPort"
  for ($i = 0; $i -lt 18; $i++) {
    Start-Sleep -Seconds 1
    if (Test-LocalPort $CdpPort) { $cdpAlive = $true; break }
  }
  if (-not $cdpAlive) {
    Write-Host "[CraftKit] 警告：等待 18 秒未检测到调试端口 $CdpPort 就绪，后台守护将继续等待注入（可查看 desktop\craftkit.log）。" -ForegroundColor Yellow
  }
}

# 4. Start CraftKit injector (silent background daemon by default, auto-exits when Studio closes!)
Stop-ExistingDaemon
$injectJs = Safe-Combine $Root "host\em_inject.mjs"
if ($Foreground) {
  Write-Host "[CraftKit] 前台调试模式运行中（Ctrl+C 退出）..." -ForegroundColor Green
  & $node $injectJs --port $CdpPort --watch
  exit $LASTEXITCODE
}

Write-Host "[CraftKit] 正在启动后台静默守护进程..." -ForegroundColor Cyan
$argList = @("`"$injectJs`"", "--port", "$CdpPort", "--watch", "--auto-exit", "--log-file")
$daemon = Start-Process -FilePath $node -ArgumentList $argList -WorkingDirectory $Root -WindowStyle Hidden -PassThru

$ok = $false
for ($i = 0; $i -lt 12; $i++) {
  Start-Sleep -Milliseconds 300
  if ($daemon.HasExited) { break }
  if (Test-LocalPort $SpritePort) { $ok = $true; break }
}

if ($ok -or (-not $daemon.HasExited)) {
  Write-Host ""
  Write-Host "[CraftKit] ✓ 插件已成功载入，并在后台静默守护（无需保留黑框）！" -ForegroundColor Green
  Write-Host "[CraftKit]   · 本窗口将在 2 秒后自动关闭；" -ForegroundColor DarkGray
  Write-Host "[CraftKit]   · 关闭 eufyMake Studio 后，插件后台会在 15 秒内自动退出不占内存。" -ForegroundColor DarkGray
  Start-Sleep -Seconds 2
  exit 0
} else {
  Write-Host "[CraftKit] 后台守护进程启动异常，请查看 desktop\craftkit.log 排查。" -ForegroundColor Red
  exit 1
}
