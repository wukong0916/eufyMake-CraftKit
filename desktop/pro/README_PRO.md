# CraftKit Pro — Optional Local NVIDIA GPU Vision Engine / 本地显卡视觉引擎指南

> **Note / 说明**: Lite Mode works with **zero Python and zero GPU** (alignment, real-edge snap & dust trim, magic eraser, snapshot vault v1.8.2 via IndexedDB, 8-color canvas backdrop, HD export, offline PSD layers, global hub & lenticular lab, Anko Live2D Buddy v1.7.3, plus opt-in experimental heightmap sculpting).  
> Set up Pro Mode only if you have an **NVIDIA CUDA GPU (8GB+ VRAM recommended)** or want **Native Photoshop Bridge**. Note that experimental 3D Relief plugins (`craft-forge.js` / `magic-height.js`) are **OFF by default** and require explicit risk acknowledgment in `Console → Tools → 🧪 Labs` before enabling.

## 0. One-Click Guided Wizard / 一键配置与启动向导（普通用户推荐）

Double-click **[`Start-CraftKit-Pro.cmd`](./Start-CraftKit-Pro.cmd)** inside `desktop/pro/`:
- Automatically detects NVIDIA GPU / VRAM, installed Adobe Photoshop, existing ComfyUI portable Python (zero duplicate 8GB downloads!), and model weights.
- Supports 1-click `.venv` creation via China PyPI mirrors (with automatic official PyPI fallback), `.part` atomic model downloads verified against **pinned upstream byte sizes & SHA-256 digests**, and 1-click bridge startup (`127.0.0.1:17820`, hot-unlocked inside Studio without restarting).
- No NVIDIA GPU? You can still press `[1]` to unlock native local Photoshop layer bridging on Windows!

---

## 1. Manual Python Setup / 手动安装 Python 环境（高级用户）

```bash
cd desktop/pro
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1

# 1. Install CUDA PyTorch (example: CUDA 12.4)
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124

# 2. Install base Vision Worker packages (permissive licenses)
pip install -r requirements.txt

# 3. (Optional — AGPL-3.0) Only if you want YOLO face refinement for portrait relief:
# pip install -r requirements-face-optional.txt
```

*(Already have a ComfyUI portable Python environment? Set `CRAFTKIT_PYTHON` and `CRAFTKIT_MODELS_DIR` to reuse it without duplicate downloads. Note: for DepthAnything V2 fallback inside a standalone `.venv`, `relief_engine.py` also needs `custom_controlnet_aux` from `comfyui_controlnet_aux` on `PYTHONPATH` — or install Apple `DepthPro-hf` / reuse a ComfyUI environment that already includes `comfyui_controlnet_aux`. `/v1/vision/health` reports per-capability readiness for `upscale`, `relief`, `depthModel`, `depthCodeAux`, `rembg`, `sam`, and `opencv`.)*

## 2. Models Folder Layout / 模型目录结构

Place weights inside `desktop/pro/models/` (or point `CRAFTKIT_MODELS_DIR` to an existing models folder):

```
models/
├── upscale_models/
│   ├── RealESRGAN_x4plus_anime_6B.pth   # 2D anime / illustration anti-aliasing (default)
│   ├── 4x-AnimeSharp.pth                # Crisp lineart upscale
│   └── RealESRGAN_x4plus.pth            # Natural photo upscale
├── geometry_estimation/
│   ├── yoso-normal-v1-8-1/              # StableNormal YOSO v1.8.2 (Stable-X/yoso-normal-v1-8-1)
│   ├── StableNormal_src/                # Stable-X/StableNormal pipeline scripts
│   └── DepthPro-hf/                     # Apple DepthPro 1536px (apple/DepthPro-hf)
├── depthanything/
│   └── depth_anything_v2_vitl.pth       # Fallback depth backbone when DepthPro is absent
├── rembg/
│   └── birefnet_lite.onnx               # Foreground matting
└── ultralytics/bbox/
    └── face_yolov8m.pt                  # Optional: facial relief sculpting
```

## 3. Start Pro Bridge / 启动本地桥接

```powershell
# Auth token is automatically generated per session into desktop/.bridge-token (0600)
# ONLY after the loopback server binds, and synced into Studio while em_inject.mjs --watch
# is running. Set CRAFTKIT_BRIDGE_TOKEN manually if running without watcher auto-sync:
# $env:CRAFTKIT_BRIDGE_TOKEN = "your-random-hex-token"
# Optional: use a custom loopback port (set the same value when starting Studio/injector):
# $env:CRAFTKIT_BRIDGE_PORT = "17820"

# Optional: reuse existing Python & models
# $env:CRAFTKIT_PYTHON = "C:\Path\To\python.exe"
# $env:CRAFTKIT_MODELS_DIR = "C:\Path\To\models"

# Optional: point to a custom Photoshop executable for native PSD/PSB layer export
# (Not required for regular 8-bit PSDs — built-in offline JS engine works without Photoshop;
#  note that portable/repack PS builds without COM registration may not support native export.)
# $env:CRAFTKIT_PHOTOSHOP_EXE = "C:\Program Files\Adobe\Adobe Photoshop 2025\Photoshop.exe"

# If you are already inside desktop/pro/ (e.g. right after Section 1 above):
node .\local-bridge.mjs

# Or from the repository root:
# node .\desktop\pro\local-bridge.mjs
```

Once listening on `http://127.0.0.1:17820` (with `em_inject.mjs --watch` syncing `desktop/.bridge-token`, or a matching `CRAFTKIT_BRIDGE_TOKEN`), CraftKit plugins automatically detect the Pro bridge (no restart required).
> **Operational Notes / 运行说明**：
> - **Photoshop Bridge Compatibility / 本机 PS 桥兼容性**：`ps-bridge.mjs` 自动扫描 Windows (`Program Files\Adobe\Adobe Photoshop *`) 与 macOS (`/Applications/Adobe Photoshop *`)。由于不同版本、绿色精简版（缺少 COM 注册）或 macOS 自动化授权策略差异，并非所有本机 PS 都能直接脚本导出；当原生 PS 导出失败时，`psd-layers.js` 的「自动」模式会自动无缝回退到离线 JS 引擎。活跃未超时的 PS 导出任务期间，`/v1/psd/reset` 会返回 `409` 拒绝误解锁。
> - **Vision Worker Queue / 视觉任务队列**：`vision-bridge.mjs` 对并发请求实行有界队列限制（最多 12 个待处理任务 / 260MB 排队负载），并支持按任务取消而不误杀其他活跃任务。
