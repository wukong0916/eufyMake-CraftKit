<#
.SYNOPSIS
  eufyMake CraftKit Pro — 一键环境自检、配置与桥接启动向导 (NVIDIA RTX + 本机 Photoshop)
.DESCRIPTION
  面向普通用户的免手敲命令 Pro 扩展向导：
    1. 自动复用 CraftKit 的便携 Node.js 22（无需重复装 Node）
    2. 自动检测 NVIDIA 显卡与显存、本机 Photoshop、已有 ComfyUI / Python 环境与模型权重
    3. 支持一键复用 ComfyUI 目录、国内镜像建 venv 装依赖、hf-mirror 补齐模型权重，以及一键启动 Pro 桥接
  注：即使没有 NVIDIA 显卡，也可直接用本向导启动本机 Photoshop 原生分层桥接；
      Lite 模式的 13 个核心插件（含纯 2D 锁 Z 微切片）完全不需要本脚本即可开箱即用。
#>
param(
  [switch]$RunBridge,
  [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$ProDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DesktopDir = Split-Path -Parent $ProDir
$CfgFile = [System.IO.Path]::Combine($ProDir, ".pro-config.json")
$DefaultModelsDir = [System.IO.Path]::Combine($ProDir, "models")
$DefaultVenvPy = [System.IO.Path]::Combine($ProDir, ".venv\Scripts\python.exe")

function Safe-Combine([string]$a, [string]$b) {
  try {
    if (-not $a) { return $null }
    return [System.IO.Path]::Combine($a.Trim().Trim('"'), $b)
  } catch { return $null }
}

function Load-ProConfig {
  if (Test-Path -LiteralPath $CfgFile) {
    try { return (Get-Content -LiteralPath $CfgFile -Raw -Encoding UTF8 | ConvertFrom-Json) } catch {}
  }
  return [PSCustomObject]@{ python = ""; modelsDir = ""; photoshopExe = "" }
}

function Save-ProConfig($cfg) {
  $tmp = "$CfgFile.tmp"
  $cfg | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $tmp -Encoding UTF8
  Move-Item -LiteralPath $tmp -Destination $CfgFile -Force
}

function Test-OpenJsCodeSignature([string]$FilePath) {
  try {
    if (-not (Test-Path -LiteralPath $FilePath)) { return $false }
    $sig = Get-AuthenticodeSignature -LiteralPath $FilePath -ErrorAction Stop
    if (-not $sig -or $sig.Status -ne "Valid" -or -not $sig.SignerCertificate) { return $false }
    $subj = [string]$sig.SignerCertificate.Subject
    return ($subj -match 'OpenJS Foundation|Node\.js Foundation')
  } catch {
    return $false
  }
}

function Find-Node22 {
  $localPortable = Safe-Combine $DesktopDir ".node\node.exe"
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    foreach ($p in @(
      $localPortable,
      (Safe-Combine $env:ProgramFiles "nodejs\node.exe"),
      (Safe-Combine $env:LOCALAPPDATA "Programs\nodejs\node.exe")
    )) {
      if ($p -and (Test-Path -LiteralPath $p)) {
        # R01 / P1-4: 复用桌面缓存便携 node.exe 前强制校验 OpenJS Authenticode 数字签名
        if ($p -eq $localPortable -and -not (Test-OpenJsCodeSignature $p)) {
          Write-Host "[CraftKit Pro] 警告：缓存 .node\node.exe 数字签名校验未通过，已忽略。" -ForegroundColor Yellow
          continue
        }
        try {
          $v = (& $p -v 2>$null | Select-Object -First 1)
          if ($LASTEXITCODE -eq 0 -and $v -match '^v(\d+)' -and [int]$Matches[1] -ge 22) { return $p }
        } catch {}
      }
    }
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) {
      try {
        $v = (& $cmd.Source -v 2>$null | Select-Object -First 1)
        if ($LASTEXITCODE -eq 0 -and $v -match '^v(\d+)' -and [int]$Matches[1] -ge 22) { return $cmd.Source }
      } catch {}
    }
  } finally {
    $ErrorActionPreference = $prevEap
  }
  return $null
}

function Detect-NvidiaGpu {
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $out = & nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits 2>$null
    if ($LASTEXITCODE -eq 0 -and $out) {
      $line = ($out | Select-Object -First 1).ToString().Trim()
      $parts = $line -split ','
      $name = $parts[0].Trim()
      $vramGb = if ($parts.Length -ge 2) { [Math]::Round(([double]$parts[1].Trim()) / 1024.0, 1) } else { 0 }
      return [PSCustomObject]@{ Found = $true; Name = $name; VramGb = $vramGb }
    }
  } catch {} finally {
    $ErrorActionPreference = $prevEap
  }
  return [PSCustomObject]@{ Found = $false; Name = "未检测到 NVIDIA 独立显卡"; VramGb = 0 }
}

function Detect-Photoshop {
  param($cfg)
  if ($cfg.photoshopExe -and (Test-Path -LiteralPath $cfg.photoshopExe)) { return $cfg.photoshopExe }
  # 1. Windows 注册表（覆盖自定义盘符/安装路径，如 D:\Programs\Adobe Photoshop）
  try {
    $appPath = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Photoshop.exe' -ErrorAction SilentlyContinue).'(default)'
    if ($appPath) {
      $appPath = $appPath.Trim().Trim('"')
      if (Test-Path -LiteralPath $appPath) { return $appPath }
    }
  } catch {}
  try {
    $keys = Get-ChildItem -LiteralPath 'HKLM:\SOFTWARE\Adobe\Photoshop' -ErrorAction SilentlyContinue | Sort-Object {
      try { [double]$_.PSChildName } catch { 0 }
    } -Descending
    foreach ($k in $keys) {
      $ap = (Get-ItemProperty -LiteralPath $k.PSPath -ErrorAction SilentlyContinue).ApplicationPath
      if ($ap) {
        $exe = Safe-Combine $ap "Photoshop.exe"
        if ($exe -and (Test-Path -LiteralPath $exe)) { return $exe }
      }
    }
  } catch {}
  # 2. 扫描本机所有固定磁盘常见 Adobe 目录
  $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
  try {
    $drives = [System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -eq "Fixed" }
    foreach ($d in $drives) {
      $r = $d.RootDirectory.FullName
      $roots += (Safe-Combine $r "Program Files")
      $roots += $r
    }
  } catch {}
  $seen = @{}
  foreach ($r in $roots) {
    if (-not $r -or $seen.ContainsKey($r)) { continue }
    $seen[$r] = $true
    $adobe = Safe-Combine $r "Adobe"
    if ($adobe -and (Test-Path -LiteralPath $adobe)) {
      $dirs = Get-ChildItem -LiteralPath $adobe -Directory -Filter "Adobe Photoshop*" -ErrorAction SilentlyContinue | Sort-Object Name -Descending
      foreach ($d in $dirs) {
        $exe = Safe-Combine $d.FullName "Photoshop.exe"
        if ($exe -and (Test-Path -LiteralPath $exe)) { return $exe }
      }
    }
  }
  return $null
}

function Detect-Python($cfg) {
  if ($cfg.python -and (Test-Path -LiteralPath $cfg.python)) { return $cfg.python }
  if (Test-Path -LiteralPath $DefaultVenvPy) { return $DefaultVenvPy }
  # 优先尝试扫描常见 ComfyUI 便携包 Python，免重复装 8GB PyTorch
  try {
    $drives = [System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -eq "Fixed" }
    foreach ($d in $drives) {
      foreach ($rel in @(
        "ComfyUI\ComfyUI_windows_portable\python_embeded\python.exe",
        "ComfyUI_windows_portable\python_embeded\python.exe",
        "ComfyUI\python_embeded\python.exe",
        "ComfyUI\venv\Scripts\python.exe"
      )) {
        $p = Safe-Combine $d.RootDirectory.FullName $rel
        if ($p -and (Test-Path -LiteralPath $p)) { return $p }
      }
    }
  } catch {}
  $cmd = Get-Command python -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -and $cmd.Source -notmatch 'WindowsApps\\python\.exe$') { return $cmd.Source }
  return $null
}

function Test-PyTorchCuda([string]$py) {
  if (-not $py -or -not (Test-Path -LiteralPath $py)) { return [PSCustomObject]@{ Ok = $false; Info = "未配置 Python" } }
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    # F21 / P1-5: Windows PowerShell 5.1 下局部切回 Continue，避免 PyTorch/NumPy 正常 stderr UserWarning 被 2>$null 转为终止异常
    $out = & $py -W ignore -c "import torch, cv2, PIL; print(('CUDA ' + str(torch.version.cuda)) if torch.cuda.is_available() else 'CPU_ONLY')" 2>$null
    if ($LASTEXITCODE -eq 0 -and $out) {
      $s = ($out | Select-Object -Last 1).ToString().Trim()
      return [PSCustomObject]@{ Ok = ($s -like 'CUDA*'); Info = $s }
    }
  } catch {} finally {
    $ErrorActionPreference = $prevEap
  }
  return [PSCustomObject]@{ Ok = $false; Info = "缺少 torch/opencv/Pillow 依赖" }
}

function Resolve-ModelsDir($cfg, [string]$py) {
  if ($cfg.modelsDir -and (Test-Path -LiteralPath $cfg.modelsDir)) { return $cfg.modelsDir }
  # 若复用了 ComfyUI 便携 Python，同级往往已有 ComfyUI\models！
  if ($py -and $py -match 'python_embeded\\python\.exe$') {
    $parent = Split-Path -Parent (Split-Path -Parent $py)
    $cm = Safe-Combine $parent "ComfyUI\models"
    if ($cm -and (Test-Path -LiteralPath $cm)) { return $cm }
  }
  return $DefaultModelsDir
}

$MODEL_SPECS = @(
  @{
    Key = "upscale_anime"; Group = "超清"; Rel = "upscale_models\RealESRGAN_x4plus_anime_6B.pth"
    Label = "RealESRGAN 动漫4×超清 (17.1MB)"
    ExactBytes = 17938799L
    Sha256 = "f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da"
    Urls = @(
      "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth"
    )
  },
  @{
    Key = "upscale_photo"; Group = "超清"; Rel = "upscale_models\RealESRGAN_x4plus.pth"
    Label = "RealESRGAN 照片4×超清 (63.9MB)"
    ExactBytes = 67040989L
    Sha256 = "4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1"
    Urls = @(
      "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth"
    )
  },
  @{
    Key = "rembg"; Group = "浮雕"; Rel = "rembg\birefnet_lite.onnx"
    Label = "BiRefNet 主体抠图 (213.6MB)"
    ExactBytes = 224005088L
    Sha256 = "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333"
    Urls = @(
      "https://hf-mirror.com/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model.onnx",
      "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model.onnx"
    )
  },
  @{
    Key = "depth_da2"; Group = "浮雕"; Rel = "depthanything\depth_anything_v2_vitl.pth"
    Label = "DepthAnything V2 大模型 (1.25GB)"
    ExactBytes = 1341395338L
    Sha256 = "a7ea19fa0ed99244e67b624c72b8580b7e9553043245905be58796a608eb9345"
    Urls = @(
      "https://hf-mirror.com/depth-anything/Depth-Anything-V2-Large/resolve/main/depth_anything_v2_vitl.pth",
      "https://huggingface.co/depth-anything/Depth-Anything-V2-Large/resolve/main/depth_anything_v2_vitl.pth"
    )
  }
)

function Test-ModelIntegrity([string]$FilePath, $Spec, [switch]$VerifyHash) {
  # F21 / Tier-2: 拒绝仅按 >1MB 放行断点残片；必须核对精确字节数，下载后与严格校验时核对 SHA-256
  if (-not $FilePath -or -not (Test-Path -LiteralPath $FilePath)) { return [PSCustomObject]@{ Ok = $false; Reason = "missing" } }
  $len = (Get-Item -LiteralPath $FilePath).Length
  if ($Spec.ExactBytes -gt 0 -and $len -ne $Spec.ExactBytes) {
    return [PSCustomObject]@{ Ok = $false; Reason = "size_mismatch ($len != $($Spec.ExactBytes))" }
  }
  if ($VerifyHash -and $Spec.Sha256) {
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $FilePath).Hash.ToLowerInvariant()
    if ($actual -ne $Spec.Sha256.ToLowerInvariant()) {
      return [PSCustomObject]@{ Ok = $false; Reason = "sha256_mismatch" }
    }
  }
  return [PSCustomObject]@{ Ok = $true; Reason = "ok" }
}

function Show-Audit($cfg) {
  $node = Find-Node22
  $gpu  = Detect-NvidiaGpu
  $ps   = Detect-Photoshop $cfg
  $py   = Detect-Python $cfg
  $cuda = Test-PyTorchCuda $py
  $mdir = Resolve-ModelsDir $cfg $py
  $mParent = if ($mdir) { Split-Path -Parent $mdir } else { "" }
  $hasDepthAux = $false
  foreach ($auxCand in @(
    (Safe-Combine $mParent "custom_nodes\comfyui_controlnet_aux\src\custom_controlnet_aux"),
    (Safe-Combine $ProDir "custom_controlnet_aux")
  )) {
    if ($auxCand -and (Test-Path -LiteralPath $auxCand)) { $hasDepthAux = $true; break }
  }

  Write-Host ""
  Write-Host "============================================================" -ForegroundColor DarkCyan
  Write-Host "  eufyMake CraftKit Pro · 本机环境自检报告" -ForegroundColor Cyan
  Write-Host "============================================================" -ForegroundColor DarkCyan
  Write-Host ("  [Node.js 22+]  {0}" -f $(if ($node) { "✓ $node" } else { "✗ 未找到（请先运行一次 desktop\Start-CraftKit.cmd 自动配置）" })) -ForegroundColor $(if ($node) { "Green" } else { "Red" })
  Write-Host ("  [NVIDIA 显卡]  {0}" -f $(if ($gpu.Found) { "✓ $($gpu.Name) ($($gpu.VramGb) GB VRAM)" } else { "△ $($gpu.Name)（不影响 Lite 13 插件与 PS 桥接）" })) -ForegroundColor $(if ($gpu.Found) { "Green" } else { "Yellow" })
  Write-Host ("  [Photoshop ]   {0}" -f $(if ($ps) { "✓ $ps" } else { "△ 未检测到（常规 8-bit PSD 仍可用内置离线 JS 引擎）" })) -ForegroundColor $(if ($ps) { "Green" } else { "DarkGray" })
  Write-Host ("  [AI Python ]   {0}" -f $(if ($py) { "✓ $py ($($cuda.Info))" } else { "△ 未配置（选下方 [2] 复用 ComfyUI 或 [3] 一键安装）" })) -ForegroundColor $(if ($cuda.Ok) { "Green" } else { "Yellow" })
  Write-Host ("  [浮雕深度代码] {0}" -f $(if ($hasDepthAux) { "✓ 已检测到 custom_controlnet_aux" } else { "△ 缺少 custom_controlnet_aux（独立 .venv 需按 README_PRO.md 补齐 DepthAnything 代码）" })) -ForegroundColor $(if ($hasDepthAux) { "Green" } else { "Yellow" })
  Write-Host ("  [模型目录  ]   {0}" -f $mdir) -ForegroundColor DarkGray
  foreach ($m in $MODEL_SPECS) {
    $fp = Safe-Combine $mdir $m.Rel
    $chk = Test-ModelIntegrity -FilePath $fp -Spec $m
    $labelSt = if ($chk.Ok) { "✓ 完整就绪" } elseif ($chk.Reason -eq "missing") { "○ 未下载" } else { "✗ 文件不完整 ($($chk.Reason))" }
    Write-Host ("    - [{0}] {1,-36} {2}" -f $m.Group, $m.Label, $labelSt) -ForegroundColor $(if ($chk.Ok) { "Green" } elseif ($chk.Reason -eq "missing") { "DarkGray" } else { "Red" })
  }
  Write-Host "============================================================" -ForegroundColor DarkCyan
  return [PSCustomObject]@{ Node = $node; Gpu = $gpu; Ps = $ps; Py = $py; Cuda = $cuda; ModelsDir = $mdir; HasDepthAux = $hasDepthAux }
}

function Start-ProBridge($st, $cfg) {
  if (-not $st.Node) {
    Write-Host "[CraftKit Pro] 请先双击一次上一级目录的 Start-CraftKit.cmd 自动配好 Node.js 22。" -ForegroundColor Red
    return 1
  }
  if ($st.Py) {
    $env:CRAFTKIT_PYTHON = $st.Py
    $env:EM_VISION_PYTHON = $st.Py
  }
  if ($st.ModelsDir) {
    $env:CRAFTKIT_MODELS_DIR = $st.ModelsDir
    $env:EM_COMFY_MODELS = $st.ModelsDir
    $mParent = Split-Path -Parent $st.ModelsDir
    if ($mParent -and (Test-Path -LiteralPath (Safe-Combine $mParent "custom_nodes"))) {
      $env:EM_COMFY_ROOT = $mParent
    }
  }
  if ($st.Ps) { $env:CRAFTKIT_PHOTOSHOP_EXE = $st.Ps }
  Write-Host ""
  Write-Host "[CraftKit Pro] 正在启动本机桥接服务 http://127.0.0.1:17820 ..." -ForegroundColor Green
  Write-Host "               Studio 内插件会自动热检测并解锁 Pro 功能（按 Ctrl+C 停止）。" -ForegroundColor DarkGray
  Write-Host ""
  & $st.Node (Safe-Combine $ProDir "local-bridge.mjs")
  return [int]$LASTEXITCODE
}

function Configure-ReuseFolder($cfg) {
  Write-Host ""
  Write-Host "请把已有的 ComfyUI 根目录（或 python.exe）直接拖进此黑框后按回车:" -ForegroundColor Cyan -NoNewline
  $inPath = (Read-Host " ").Trim().Trim('"')
  if (-not $inPath -or -not (Test-Path -LiteralPath $inPath)) {
    Write-Host "[CraftKit Pro] 路径不存在，已取消。" -ForegroundColor Yellow
    return
  }
  $foundPy = ""
  $foundModels = ""
  if ((Get-Item -LiteralPath $inPath).PSIsContainer) {
    foreach ($cand in @("python_embeded\python.exe", "venv\Scripts\python.exe", ".venv\Scripts\python.exe", "python.exe")) {
      $p = Safe-Combine $inPath $cand
      if ($p -and (Test-Path -LiteralPath $p)) { $foundPy = $p; break }
    }
    foreach ($mcand in @("ComfyUI\models", "models")) {
      $m = Safe-Combine $inPath $mcand
      if ($m -and (Test-Path -LiteralPath $m)) { $foundModels = $m; break }
    }
  } elseif ($inPath -match 'python\.exe$') {
    $foundPy = $inPath
  }
  # F21: 若拖入目录既无 Python 也无模型目录，明确报错且不覆盖保存旧配置！
  if (-not $foundPy -and -not $foundModels) {
    Write-Host "[CraftKit Pro] 未在所选路径中找到 python.exe 或 models 目录，配置未修改。" -ForegroundColor Red
    return
  }
  if ($foundPy) { $cfg.python = $foundPy }
  if ($foundModels) { $cfg.modelsDir = $foundModels }
  Save-ProConfig $cfg
  Write-Host "[CraftKit Pro] ✓ 已保存自定义环境配置（python=$($cfg.python), models=$($cfg.modelsDir)）！" -ForegroundColor Green
}

function Install-VenvDeps($cfg) {
  $basePy = (Get-Command python -ErrorAction SilentlyContinue)
  if (-not $basePy -or $basePy.Source -match 'WindowsApps\\python\.exe$') {
    Write-Host "[CraftKit Pro] 未检测到系统 Python 3.10~3.12。正在打开 Python 官网，装好勾选 Add to PATH 后重进即可。" -ForegroundColor Yellow
    try { Start-Process "https://www.python.org/downloads/windows/" } catch {}
    return
  }
  $venvDir = Safe-Combine $ProDir ".venv"
  if (-not (Test-Path -LiteralPath $DefaultVenvPy)) {
    Write-Host "[CraftKit Pro] 正在创建独立虚拟环境 $venvDir ..." -ForegroundColor Cyan
    & $basePy.Source -m venv $venvDir
    if ($LASTEXITCODE -ne 0) {
      Write-Host "[CraftKit Pro] 创建 venv 失败 (exit=$LASTEXITCODE)。" -ForegroundColor Red
      return
    }
  }
  if (-not (Test-Path -LiteralPath $DefaultVenvPy)) {
    Write-Host "[CraftKit Pro] 创建 venv 失败。" -ForegroundColor Red
    return
  }
  # F21: 每步 pip 均严格校验 $LASTEXITCODE，失败时尝试官方源回退；任一步失败绝不写入配置或伪报成功！
  Write-Host "[CraftKit Pro] 第 1/3 步：升级 pip ..." -ForegroundColor Cyan
  & $DefaultVenvPy -m pip install --upgrade pip -i https://pypi.tuna.tsinghua.edu.cn/simple
  if ($LASTEXITCODE -ne 0) {
    Write-Host "           国内镜像失败，自动切换 PyPI 官方源重试..." -ForegroundColor DarkYellow
    & $DefaultVenvPy -m pip install --upgrade pip
    if ($LASTEXITCODE -ne 0) { Write-Host "[CraftKit Pro] pip 升级失败 (exit=$LASTEXITCODE)，安装已中止。" -ForegroundColor Red; return }
  }
  Write-Host "[CraftKit Pro] 第 2/3 步：安装 CUDA PyTorch（约 2.5GB，请耐心等待）..." -ForegroundColor Cyan
  & $DefaultVenvPy -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[CraftKit Pro] CUDA PyTorch 安装失败 (exit=$LASTEXITCODE)，安装已中止。" -ForegroundColor Red
    return
  }
  Write-Host "[CraftKit Pro] 第 3/3 步：安装视觉引擎基础依赖..." -ForegroundColor Cyan
  $reqFile = Safe-Combine $ProDir "requirements.txt"
  & $DefaultVenvPy -m pip install -r $reqFile -i https://pypi.tuna.tsinghua.edu.cn/simple
  if ($LASTEXITCODE -ne 0) {
    Write-Host "           国内镜像失败，自动切换 PyPI 官方源重试..." -ForegroundColor DarkYellow
    & $DefaultVenvPy -m pip install -r $reqFile
    if ($LASTEXITCODE -ne 0) { Write-Host "[CraftKit Pro] 基础依赖安装失败 (exit=$LASTEXITCODE)，安装已中止。" -ForegroundColor Red; return }
  }
  $verify = Test-PyTorchCuda $DefaultVenvPy
  if (-not $verify.Ok) {
    Write-Host "[CraftKit Pro] 警告：已安装基础依赖，但 CUDA 验证未通过 ($($verify.Info))；请确认 NVIDIA 驱动支持 CUDA 12.4。" -ForegroundColor Yellow
  }
  $cfg.python = $DefaultVenvPy
  Save-ProConfig $cfg
  Write-Host "[CraftKit Pro] ✓ 本地 AI 基础依赖安装并校验完成！（注：3D 浮雕 DepthAnything 需参考 README_PRO.md 补齐 custom_controlnet_aux）" -ForegroundColor Green
}

function Download-Models($st) {
  $mdir = $st.ModelsDir
  Write-Host ""
  Write-Host "选择要下载并执行 SHA-256 完整性校验的模型包：" -ForegroundColor Cyan
  Write-Host "  [A] 仅下载「AI 超清」模型（约 81MB，速度最快）"
  Write-Host "  [B] 下载「AI 超清 + 3D 浮雕基础」模型（约 1.5GB）"
  Write-Host "  [0] 返回"
  $pick = (Read-Host "请输入 A / B / 0").Trim().ToUpper()
  if ($pick -ne "A" -and $pick -ne "B") { return }

  foreach ($m in $MODEL_SPECS) {
    if ($pick -eq "A" -and $m.Group -ne "超清") { continue }
    $dst = Safe-Combine $mdir $m.Rel
    $existChk = Test-ModelIntegrity -FilePath $dst -Spec $m -VerifyHash
    if ($existChk.Ok) {
      Write-Host "  [跳过] $($m.Label) 已通过 SHA-256 校验" -ForegroundColor DarkGray
      continue
    }
    if (Test-Path -LiteralPath $dst) {
      Write-Host "  [重下] $($m.Label) 现有文件校验未通过 ($($existChk.Reason))，不会直接覆盖，将先下载至临时文件校验" -ForegroundColor Yellow
    }
    $dir = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $dir)) { $null = New-Item -ItemType Directory -Path $dir -Force }
    $part = "$dst.part"
    $ok = $false
    foreach ($u in $m.Urls) {
      Write-Host "  [下载] $($m.Label) <- $u ..." -ForegroundColor Cyan
      & curl.exe -fSL -C - --retry 3 --connect-timeout 15 -o $part $u
      if ($LASTEXITCODE -ne 0) {
        Write-Host "  [!] 下载源中断，尝试下一源..." -ForegroundColor DarkYellow
        continue
      }
      Write-Host "  [校验] 正在核对字节数与 SHA-256 摘要..." -ForegroundColor DarkCyan
      $partChk = Test-ModelIntegrity -FilePath $part -Spec $m -VerifyHash
      if ($partChk.Ok) {
        Move-Item -LiteralPath $part -Destination $dst -Force
        Write-Host "  [✓] SHA-256 校验通过并已原子落盘: $dst" -ForegroundColor Green
        $ok = $true
        break
      } else {
        Write-Host "  [✗] 文件完整性校验失败 ($($partChk.Reason))，已删除损坏临时文件" -ForegroundColor Red
        Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
      }
    }
    if (-not $ok) {
      Write-Host "  [!] $($m.Label) 下载或校验未完成（可再次运行断点续传）" -ForegroundColor Yellow
    }
  }
}

# ========== 主流程 ==========
$cfg = Load-ProConfig
$st = Show-Audit $cfg
if ($CheckOnly) { exit 0 }
if ($RunBridge) { $rc = Start-ProBridge $st $cfg; exit $rc }

while ($true) {
  Write-Host ""
  Write-Host "请选择操作：" -ForegroundColor White
  Write-Host "  [1] 一键启动 CraftKit Pro 本地桥接（127.0.0.1:17820 · 热解锁 RTX AI 与 Photoshop）" -ForegroundColor Green
  Write-Host "  [2] 复用已有 ComfyUI / Python 目录（免重复装 8GB 环境）"
  Write-Host "  [3] 自动创建 .venv 并用国内镜像安装 CUDA PyTorch 与依赖"
  Write-Host "  [4] 一键补齐缺失 AI 模型权重（带 SHA-256 完整性校验）"
  Write-Host "  [5] 重新运行环境自检"
  Write-Host "  [0] 退出"
  $ch = (Read-Host "请输入编号 [1-5 / 0]").Trim()
  if ($ch -eq "1") { $rc = Start-ProBridge $st $cfg; exit $rc }
  elseif ($ch -eq "2") { Configure-ReuseFolder $cfg; $st = Show-Audit $cfg }
  elseif ($ch -eq "3") { Install-VenvDeps $cfg; $st = Show-Audit $cfg }
  elseif ($ch -eq "4") { Download-Models $st; $st = Show-Audit $cfg }
  elseif ($ch -eq "5") { $st = Show-Audit $cfg }
  elseif ($ch -eq "0" -or $ch -eq "") { break }
}
