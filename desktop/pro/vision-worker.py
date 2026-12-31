#!/usr/bin/env python3
"""
Local RTX GPU Vision Worker v3.0 for eufyMake Studio plugins.
Protocol: newline-delimited JSON requests on stdin -> newline-delimited JSON responses on stdout.
Capabilities:
  1. upscale      : Tiled Spandrel neural super-resolution on RTX 4080 (no size limit)
                    + RapidOCR DBNet exact text-polygon detection
                    + PDE Shock-Filter physical edge-steepening deblur for text (crisp, 0% warping!)
                    + True high-clarity faithful SR on picture regions (no neutering, anti-bokeh-noise).
  2. vectorize    : Two-stage industrial vectorization:
                    - 'ai_lineart'   : ControlNet Lineart (sk_model.pth) on GPU -> Rust VTracer spline SVG
                    - 'color_vector' : Rust VTracer color-cluster stacked spline SVG (Logo / badge / UV varnish)
                    - 'grid'         : OpenCV LSD collinear lines + circles
  3. corner_snap  : Cached camera-photo sub-pixel corner detection (Harris + cornerSubPix) in <5ms
                    for Pin & Pivot camera alignment.
  4. sam_segment  : Meta SAM ViT-B single-click object segmentation (optional advanced assist).
  5. extract_lines: OpenCV LSD direct endpoint.
"""
import base64
import gc
import hashlib
import io
import json
import math
import os
import re
import sys
import time
import traceback

import cv2
import numpy as np
from PIL import Image

def _detect_comfy_root():
    env = os.environ.get("EM_COMFY_ROOT")
    if env and os.path.isdir(env):
        return env
    here = os.path.dirname(os.path.abspath(__file__))
    cands = [os.path.join(here, "ComfyUI")]
    for drv in ("C:", "D:", "E:", "F:"):
        cands.append(os.path.join(drv + os.sep, "ComfyUI", "ComfyUI_windows_portable", "ComfyUI"))
        cands.append(os.path.join(drv + os.sep, "ComfyUI"))
    for cand in cands:
        if os.path.isdir(cand):
            return cand
    return here


COMFY_ROOT = _detect_comfy_root()
COMFY_MODELS = os.environ.get("CRAFTKIT_MODELS_DIR") or os.environ.get("EM_COMFY_MODELS") or (
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "models")
    if os.path.isdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), "models"))
    else os.path.join(COMFY_ROOT, "models")
)
UPSCALE_DIR = os.path.join(COMFY_MODELS, "upscale_models")
DEPTH_DIR = os.path.join(COMFY_MODELS, "depthanything")
DEPTHPRO_DIR = os.environ.get("EM_DEPTHPRO_DIR", os.path.join(COMFY_MODELS, "geometry_estimation", "DepthPro-hf"))
STABLENORMAL_SRC = os.environ.get("EM_STABLENORMAL_SRC", os.path.join(COMFY_MODELS, "geometry_estimation", "StableNormal_src"))
YOSO_NORMAL_DIR = os.environ.get("EM_YOSO_NORMAL_DIR", os.path.join(COMFY_MODELS, "geometry_estimation", "yoso-normal-v1-8-1"))
REMBG_DIR = os.path.join(COMFY_MODELS, "rembg")
SAM_DIR = os.path.join(COMFY_MODELS, "sams")
DWPOSE_DIR = os.path.join(COMFY_MODELS, "dwpose")
FACE_YOLO_PATH = os.path.join(COMFY_MODELS, "ultralytics", "bbox", "face_yolov8m.pt")
AUX_SRC = os.path.join(COMFY_ROOT, "custom_nodes", "comfyui_controlnet_aux", "src")
LINEART_CKPT_DIR = os.path.join(COMFY_ROOT, "custom_nodes", "comfyui_controlnet_aux", "ckpts", "em_lineart")

UPSCALE_MODELS = {
    "anime6b": ("RealESRGAN_x4plus_anime_6B.pth", "插画去锯齿 (Anime 6B)"),
    "animesharp": ("4x-AnimeSharp.pth", "插画锐线 (4x-AnimeSharp)"),
    "realesrgan": ("RealESRGAN_x4plus.pth", "自然保真 (RealESRGAN)"),
    "ultrasharp": ("4x-UltraSharp.pth", "高锐清晰 (4x-UltraSharp)"),
    "remacri": ("4x_foolhardy_Remacri.pth", "细腻纹理 (Remacri)"),
}

# Lazy caches
_torch = None
_device = None
_sr_key = None
_sr_model = None
_lineart_model = None
_lineart_anime_model = None
_ocr_engine = None
_yolox_sess = None
_face_yolo = None
_sam_predictor = None
_sam_embed_hash = None
_sam_img_shape = None
_corner_gray_hash = None
_corner_gray = None

# Modular 3-Layer Relief Engine (Stage A Float32 Cache + Stage B Sub-Second Solver + SAM + Varnish + Comfy2.5D)
_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)
import relief_engine  # noqa: E402


def _disable_windows_ecoqos():
    """Opt out of Windows 11 background Efficiency Mode / E-core throttling inherited
    when spawned headless by em-watch505.vbs -> em_inject5.mjs (fixes 35s->5s BiRefNet CPU stall)."""
    if sys.platform != "win32":
        return False
    try:
        import ctypes
        from ctypes import wintypes
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        h_proc = k32.GetCurrentProcess()
        class _PPT(ctypes.Structure):
            _fields_ = [("Version", wintypes.DWORD), ("ControlMask", wintypes.DWORD), ("StateMask", wintypes.DWORD)]
        k32.SetProcessInformation.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        k32.SetProcessInformation.restype = wintypes.BOOL
        # ProcessPowerThrottling = 4, ControlMask = 1 (EXECUTION_SPEED), StateMask = 0 (HighQoS / disable EcoQoS)
        st = _PPT(1, 1, 0)
        ok = bool(k32.SetProcessInformation(h_proc, 4, ctypes.byref(st), ctypes.sizeof(st)))
        try:
            # Ensure NORMAL_PRIORITY_CLASS (0x20) in case parent was BelowNormal/Idle
            k32.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            k32.SetPriorityClass.restype = wintypes.BOOL
            k32.SetPriorityClass(h_proc, 0x00000020)
        except Exception:
            pass
        return ok
    except Exception:
        return False


_disable_windows_ecoqos()


def emit_progress(job_id, pct, stage):
    if not job_id:
        return
    try:
        sys.stdout.write(json.dumps(
            {"progress": True, "jobId": str(job_id), "pct": int(max(0, min(100, pct))), "stage": str(stage)},
            ensure_ascii=False,
        ) + "\n")
        sys.stdout.flush()
    except Exception:
        pass


def get_torch():
    global _torch, _device
    if _torch is None:
        import torch
        _torch = torch
        _device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    return _torch, _device


def _unload_other_gpu_models(keep=None):
    """Manage 12GB RTX VRAM cleanly with ZERO PCIe shared-memory spill:
    - DepthPro (~2.1GB) + StableNormal (~3.2GB) stay co-resident when >=4.5GB free VRAM.
    - DA2-Large (keep='depth') ALWAYS runs solo on clean VRAM (prevents 12GB spill) and releases right after.
    - SAM ViT-B (~0.6GB) coexists with DepthPro+StableNormal only when >=4.0GB free VRAM."""
    global _sr_key, _sr_model, _lineart_model, _lineart_anime_model, _sam_predictor, _sam_embed_hash
    keep_set = {keep} if keep is not None else set()
    try:
        free_mb, _ = get_vram_info()
    except Exception:
        free_mb = 0
    if keep in ("depthpro", "stablenormal") and free_mb >= 4500:
        keep_set.update(("depthpro", "stablenormal"))
    elif keep == "sam" and free_mb >= 4000:
        keep_set.update(("depthpro", "stablenormal"))
    freed = False
    if "sr" not in keep_set and _sr_model is not None:
        _sr_model = None
        _sr_key = None
        freed = True
    if "lineart" not in keep_set and _lineart_model is not None:
        _lineart_model = None
        freed = True
    if "lineart_anime" not in keep_set and _lineart_anime_model is not None:
        _lineart_anime_model = None
        freed = True
    if relief_engine.unload_models(keep_set):
        freed = True
    if "sam" not in keep_set and _sam_predictor is not None:
        _sam_predictor = None
        _sam_embed_hash = None
        freed = True
    if freed:
        gc.collect()
        if _torch is not None and _torch.cuda.is_available():
            _torch.cuda.empty_cache()


def release_vram():
    _unload_other_gpu_models(keep=None)


def decode_image(b64_str):
    if "," in b64_str[:80]:
        b64_str = b64_str.split(",", 1)[1]
    raw = base64.b64decode(b64_str)
    img = Image.open(io.BytesIO(raw)).convert("RGBA")
    arr = np.array(img, dtype=np.uint8)
    return arr, raw


def encode_png(rgba_or_rgb):
    if rgba_or_rgb.ndim == 2:
        enc_in = rgba_or_rgb
    elif rgba_or_rgb.shape[2] == 4:
        enc_in = cv2.cvtColor(rgba_or_rgb, cv2.COLOR_RGBA2BGRA)
    else:
        enc_in = cv2.cvtColor(rgba_or_rgb, cv2.COLOR_RGB2BGR)
    ok, buf = cv2.imencode(".png", enc_in, [cv2.IMWRITE_PNG_COMPRESSION, 1])
    if ok:
        return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode("ascii")
    mode = "L" if rgba_or_rgb.ndim == 2 else ("RGBA" if rgba_or_rgb.shape[2] == 4 else "RGB")
    bio = io.BytesIO()
    Image.fromarray(rgba_or_rgb, mode=mode).save(bio, format="PNG", compress_level=1)
    return "data:image/png;base64," + base64.b64encode(bio.getvalue()).decode("ascii")


def list_available_models():
    out = []
    for key, (fname, label) in UPSCALE_MODELS.items():
        p = os.path.join(UPSCALE_DIR, fname)
        if os.path.isfile(p):
            out.append({"id": key, "file": fname, "label": label})
    sam_ok = os.path.isfile(os.path.join(SAM_DIR, "sam_vit_b_01ec64.pth"))
    lineart_ok = os.path.isfile(os.path.join(LINEART_CKPT_DIR, "sk_model.pth"))
    return out, sam_ok, lineart_ok


# ==============================================================================
# 1. SUPER-RESOLUTION + EXACT DBNET TEXT DETECTION + PDE SHOCK-FILTER DEBLUR
# ==============================================================================
def load_sr_model(model_id):
    global _sr_key, _sr_model
    torch, device = get_torch()
    if model_id not in UPSCALE_MODELS:
        model_id = "realesrgan"
    fname = UPSCALE_MODELS[model_id][0]
    fpath = os.path.join(UPSCALE_DIR, fname)
    if not os.path.isfile(fpath):
        for k, (fn, _) in UPSCALE_MODELS.items():
            cand = os.path.join(UPSCALE_DIR, fn)
            if os.path.isfile(cand):
                model_id, fpath = k, cand
                break
        else:
            raise FileNotFoundError(f"未找到本地超清模型目录: {UPSCALE_DIR}")

    if _sr_key == model_id and _sr_model is not None:
        return _sr_model, model_id

    _unload_other_gpu_models(keep=None)
    import spandrel
    if device.type == "cuda":
        torch.backends.cudnn.benchmark = True

    desc = spandrel.ModelLoader(device=device).load_from_file(fpath)
    desc.model.eval()
    if device.type == "cuda":
        desc.model.half()
    _sr_model = desc
    _sr_key = model_id
    return _sr_model, model_id


def get_ocr():
    global _ocr_engine
    if _ocr_engine is None:
        from rapidocr_onnxruntime import RapidOCR
        _ocr_engine = RapidOCR(use_cls=False, use_rec=False)
    return _ocr_engine


def _poly_iou(p1, p2):
    x1a, y1a = float(p1[:, 0].min()), float(p1[:, 1].min())
    x2a, y2a = float(p1[:, 0].max()), float(p1[:, 1].max())
    x1b, y1b = float(p2[:, 0].min()), float(p2[:, 1].min())
    x2b, y2b = float(p2[:, 0].max()), float(p2[:, 1].max())
    ix1, iy1 = max(x1a, x1b), max(y1a, y1b)
    ix2, iy2 = min(x2a, x2b), min(y2a, y2b)
    if ix2 <= ix1 or iy2 <= iy1:
        return 0.0
    inter = (ix2 - ix1) * (iy2 - iy1)
    a1 = max(1.0, (x2a - x1a) * (y2a - y1a))
    a2 = max(1.0, (x2b - x1b) * (y2b - y1b))
    return inter / min(a1, a2)


def detect_text_polygons(rgb, manual_boxes=None):
    """Multi-contrast + vertical-rotated DBNet text detection + manual ROI boxes.
    Reliably catches horizontal calligraphy AND vertical Chinese columns."""
    h, w = rgb.shape[:2]
    polys = []
    try:
        ocr = get_ocr()
        scale = min(1.0, 960.0 / float(max(h, w)))
        work = cv2.resize(rgb, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb
        wh, ww = work.shape[:2]
        inv = 1.0 / scale

        def _add_poly(poly):
            if not any(_poly_iou(poly, ex) > 0.55 for ex in polys):
                polys.append(poly)

        def _collect(img_rgb, rotated90=False):
            res, _ = ocr(img_rgb[:, :, ::-1], use_det=True, use_cls=False, use_rec=False, box_thresh=0.32, unclip_ratio=1.7)
            if not res:
                return
            for item in res:
                pts = item[0] if (isinstance(item, (list, tuple)) and len(item) >= 1 and isinstance(item[0], (list, tuple)) and len(item[0]) == 4) else item
                if isinstance(pts, (list, tuple)) and len(pts) >= 4:
                    if rotated90:
                        # np.rot90(img, k=1) maps (x_orig, y_orig) -> (x_rot = y_orig, y_rot = ww - 1 - x_orig)
                        # Inverse: x_orig = ww - 1 - y_rot, y_orig = x_rot
                        poly = np.array([[(ww - 1.0 - float(p[1])) * inv, float(p[0]) * inv] for p in pts], dtype=np.float32)
                    else:
                        poly = np.array([[float(p[0]) * inv, float(p[1]) * inv] for p in pts], dtype=np.float32)
                    _add_poly(poly)

        # Pass 1: Horizontal text on original RGB
        _collect(work, rotated90=False)
        # Pass 2: 90° rotated pass catches vertical Chinese/Japanese text columns!
        _collect(np.rot90(work, k=1), rotated90=True)
        # Pass 3: CLAHE luminance boost for low-contrast gold/white text on dark skies
        lab = cv2.cvtColor(work, cv2.COLOR_RGB2LAB)
        lab[:, :, 0] = cv2.createCLAHE(clipLimit=2.8, tileGridSize=(8, 8)).apply(lab[:, :, 0])
        _collect(cv2.cvtColor(lab, cv2.COLOR_LAB2RGB), rotated90=False)
    except Exception:
        pass

    if manual_boxes:
        for b in manual_boxes:
            x, y, bw, bh = float(b.get("x", 0)), float(b.get("y", 0)), float(b.get("w", 0)), float(b.get("h", 0))
            if bw >= 4 and bh >= 4:
                polys.append(np.array([[x, y], [x + bw, y], [x + bw, y + bh], [x, y + bh]], dtype=np.float32))
    return polys


def extract_and_reconstruct_text_crop(base_up_crop, sr_bg_crop, region_mask_u8):
    """True Separate-Text-Layer Extraction & Zero-Warp Stroke Reconstruction:
    1. Works purely on clean Lanczos4 upscaled original (0% GAN stroke warping!).
    2. Estimates clean local background under strokes via morphological open/close polarity check.
    3. Extracts continuous stroke opacity matte -> anti-aliased sigmoid steepening (razor-sharp strokes,
       100% original glyph geometry!).
    4. Recovers pure core ink color (no muddy JPEG halo) and returns:
       (reconstructed_composite_rgb, text_layer_rgba, inpainted_bg_rgb)."""
    ch, cw = base_up_crop.shape[:2]
    lab = cv2.cvtColor(base_up_crop, cv2.COLOR_RGB2LAB).astype(np.float32)
    L = lab[:, :, 0]
    a_ch = lab[:, :, 1]
    b_ch = lab[:, :, 2]

    # Adaptive morphological kernel sized slightly larger than stroke width
    k_sz = max(9, min(31, int(round(min(ch, cw) * 0.14)) | 1))
    kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_sz, k_sz))
    bg_open = cv2.morphologyEx(base_up_crop, cv2.MORPH_OPEN, kern)
    bg_close = cv2.morphologyEx(base_up_crop, cv2.MORPH_CLOSE, kern)

    lab_open = cv2.cvtColor(bg_open, cv2.COLOR_RGB2LAB).astype(np.float32)
    lab_close = cv2.cvtColor(bg_close, cv2.COLOR_RGB2LAB).astype(np.float32)

    # Distance from dark-background (bright text) vs light-background (dark text)
    d_bright = np.maximum(0.0, L - lab_open[:, :, 0]) + 0.45 * np.hypot(a_ch - lab_open[:, :, 1], b_ch - lab_open[:, :, 2])
    d_dark = np.maximum(0.0, lab_close[:, :, 0] - L) + 0.45 * np.hypot(a_ch - lab_close[:, :, 1], b_ch - lab_close[:, :, 2])

    roi_bool = region_mask_u8 > 20
    if not roi_bool.any():
        return sr_bg_crop.copy(), np.zeros((ch, cw, 4), dtype=np.uint8), sr_bg_crop.copy()

    # Determine dominant polarity inside text region (bright ink on dark bg vs dark ink on light bg)
    p95_b = float(np.percentile(d_bright[roi_bool], 95))
    p95_d = float(np.percentile(d_dark[roi_bool], 95))
    if p95_b >= p95_d:
        raw_dist = d_bright
        bg_est = bg_open
        peak = max(18.0, p95_b)
    else:
        raw_dist = d_dark
        bg_est = bg_close
        peak = max(18.0, p95_d)

    # Normalize continuous matte m in [0, 1] & remove JPEG grit without bending strokes
    m = np.clip(raw_dist / peak, 0.0, 1.0)
    m = cv2.GaussianBlur(m, (0, 0), 0.65)

    # Anti-aliased S-curve sigmoid steepening: turns blurry 4px ramp into silky 1.2px print-sharp edge
    # while keeping 100% original character topology (ZERO GAN warping!)
    mid = 0.36
    gain = 10.5
    alpha_f = 1.0 / (1.0 + np.exp(-gain * (m - mid)))
    alpha_f = np.clip((alpha_f - 0.06) / 0.88, 0.0, 1.0)

    # Gate strictly by feathered region mask so background outside text box is untouched
    reg_f = cv2.GaussianBlur(region_mask_u8.astype(np.float32) / 255.0, (0, 0), 1.8)
    alpha_f = alpha_f * reg_f

    # Recover pure crisp ink color from stroke cores (alpha > 0.68) so edges have ZERO muddy halo!
    core = (alpha_f > 0.68).astype(np.uint8)
    ink_rgb = base_up_crop.copy()
    if core.any():
        # Gently sharpen core ink color (no halo) and dilate 2px outward into anti-aliased fringe
        dil_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        fringe = ((alpha_f > 0.05) & (core == 0)).astype(np.uint8)
        if fringe.any():
            # Weighted nearest-core color propagation via normalized Gaussian blur of core pixels
            cf = core.astype(np.float32)[:, :, None]
            num = cv2.GaussianBlur(base_up_crop.astype(np.float32) * cf, (0, 0), 2.2)
            den = np.maximum(cv2.GaussianBlur(cf[:, :, 0], (0, 0), 2.2)[:, :, None], 1e-4)
            prop = np.clip(num / den, 0, 255).astype(np.uint8)
            use_prop = (fringe > 0) & (den[:, :, 0] > 0.05)
            ink_rgb[use_prop] = prop[use_prop]

    # Clean inpainted background (text cleanly removed from SR background!)
    inpaint_mask = cv2.dilate(((alpha_f > 0.14) & roi_bool).astype(np.uint8) * 255, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    if inpaint_mask.any():
        sr_bgr = cv2.cvtColor(sr_bg_crop, cv2.COLOR_RGB2BGR)
        bg_no_text = cv2.cvtColor(cv2.inpaint(sr_bgr, inpaint_mask, 4, cv2.INPAINT_TELEA), cv2.COLOR_BGR2RGB)
    else:
        bg_no_text = sr_bg_crop.copy()

    # Composite crisp reconstructed text layer right back onto clean SR background!
    a3 = alpha_f[:, :, None]
    comp = np.clip(bg_no_text.astype(np.float32) * (1.0 - a3) + ink_rgb.astype(np.float32) * a3 + 0.5, 0, 255).astype(np.uint8)

    # Standalone transparent text layer RGBA
    text_rgba = np.dstack([ink_rgb, np.clip(alpha_f * 255.0 + 0.5, 0, 255).astype(np.uint8)])
    return comp, text_rgba, bg_no_text


def dilate_transparent_rgb(rgba):
    alpha = rgba[:, :, 3]
    if int(alpha.min()) >= 254:
        return rgba[:, :, :3].copy(), False
    rgb = rgba[:, :, :3].copy()
    mask = (alpha == 0).astype(np.uint8)
    if mask.all():
        return rgb, True
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    dilated_fg = cv2.dilate((alpha > 0).astype(np.uint8), kernel)
    border = (mask & dilated_fg).astype(np.uint8)
    if border.any():
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        filled = cv2.inpaint(bgr, border, 3, cv2.INPAINT_TELEA)
        rgb = cv2.cvtColor(filled, cv2.COLOR_BGR2RGB)
    return rgb, True


def edge_preserving_deband(rgb, strength):
    s = float(max(0.0, min(100.0, strength)))
    if s <= 0.5:
        return rgb
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    sigma_color = 8.0 + (s / 100.0) * 34.0
    sigma_space = 5.0 + (s / 100.0) * 14.0
    d = 7 if s < 55 else 9
    smooth = cv2.bilateralFilter(bgr, d=d, sigmaColor=sigma_color, sigmaSpace=sigma_space)
    if s > 60:
        smooth = cv2.bilateralFilter(smooth, d=7, sigmaColor=sigma_color * 0.7, sigmaSpace=sigma_space * 0.7)
    blend = min(1.0, 0.35 + 0.65 * (s / 100.0))
    out = cv2.addWeighted(smooth, blend, bgr, 1.0 - blend, 0)
    return cv2.cvtColor(out, cv2.COLOR_BGR2RGB)


def _tile_starts(total, tile_size, overlap):
    if total <= tile_size:
        return [0]
    step = max(64, tile_size - overlap)
    n = max(2, int(math.ceil(float(total - overlap) / float(step))))
    return [int(round(i * float(total - tile_size) / float(n - 1))) for i in range(n)]


def run_tiled_sr(rgb, model_desc, tile_size=384, overlap=16, job_id=None, pct_start=18, pct_end=72):
    torch, device = get_torch()
    scale = int(getattr(model_desc, "scale", 4) or 4)
    h, w, _ = rgb.shape
    out_h, out_w = h * scale, w * scale

    if h <= tile_size and w <= tile_size:
        emit_progress(job_id, (pct_start + pct_end) // 2, "RTX GPU 超清推理 (1/1)…")
        t = torch.from_numpy(rgb).permute(2, 0, 1).unsqueeze(0).float().div(255.0).to(device)
        if device.type == "cuda":
            t = t.half()
        with torch.no_grad():
            y = model_desc(t).float().clamp(0.0, 1.0)
            out = y.squeeze(0).permute(1, 2, 0).mul(255.0).round().byte().cpu().numpy()
        return out, scale

    acc = np.zeros((out_h, out_w, 3), dtype=np.float32)
    weight_sum = np.zeros((out_h, out_w, 1), dtype=np.float32)

    ys = _tile_starts(h, tile_size, overlap)
    xs = _tile_starts(w, tile_size, overlap)
    total_tiles = len(ys) * len(xs)
    done_tiles = 0

    with torch.no_grad():
        for y0 in ys:
            y1 = min(h, y0 + tile_size)
            for x0 in xs:
                x1 = min(w, x0 + tile_size)
                patch = rgb[y0:y1, x0:x1]
                ph, pw = patch.shape[:2]
                t = torch.from_numpy(patch).permute(2, 0, 1).unsqueeze(0).float().div(255.0).to(device)
                if device.type == "cuda":
                    t = t.half()
                pred = model_desc(t).float().clamp(0.0, 1.0)
                pred_np = pred.squeeze(0).permute(1, 2, 0).cpu().numpy()
                del t, pred

                oh, ow = ph * scale, pw * scale
                wy = np.ones(oh, dtype=np.float32)
                wx = np.ones(ow, dtype=np.float32)
                ov = overlap * scale
                if y0 > 0 and ov > 0:
                    n = min(ov, oh)
                    wy[:n] = np.linspace(0.0, 1.0, n, dtype=np.float32)
                if y1 < h and ov > 0:
                    n = min(ov, oh)
                    wy[-n:] = np.minimum(wy[-n:], np.linspace(1.0, 0.0, n, dtype=np.float32))
                if x0 > 0 and ov > 0:
                    n = min(ov, ow)
                    wx[:n] = np.linspace(0.0, 1.0, n, dtype=np.float32)
                if x1 < w and ov > 0:
                    n = min(ov, ow)
                    wx[-n:] = np.minimum(wx[-n:], np.linspace(1.0, 0.0, n, dtype=np.float32))
                w2d = (wy[:, None] * wx[None, :])[:, :, None] + 1e-4

                acc[y0 * scale:y1 * scale, x0 * scale:x1 * scale] += pred_np * w2d
                weight_sum[y0 * scale:y1 * scale, x0 * scale:x1 * scale] += w2d
                done_tiles += 1
                pct = pct_start + int((pct_end - pct_start) * (done_tiles / float(max(1, total_tiles))))
                emit_progress(job_id, pct, f"RTX GPU 分块超清 ({done_tiles}/{total_tiles})…")

    out = np.empty((out_h, out_w, 3), dtype=np.uint8)
    for r0 in range(0, out_h, 512):
        r1 = min(out_h, r0 + 512)
        out[r0:r1] = np.clip((acc[r0:r1] / np.maximum(weight_sum[r0:r1], 1e-6)) * 255.0 + 0.5, 0, 255).astype(np.uint8)
    del acc, weight_sum
    return out, scale


def compose_faithful_picture_and_text(src_rgb, sr_rgb, fidelity=35.0, protect_text=True, scene="mixed", manual_boxes=None, text_mode="reconstruct", job_id=None):
    """v4.0 True Visible Picture Clarity + Separate Text-Layer Extraction & Zero-Warp Reconstruction."""
    out_h, out_w = sr_rgb.shape[:2]
    src_h, src_w = src_rgb.shape[:2]
    base_up = cv2.resize(src_rgb, (out_w, out_h), interpolation=cv2.INTER_LANCZOS4)

    # Pure Anime / Illustration Anti-Aliasing + Detail-Preserving mode:
    # Eliminates 2-4px pre-scaled staircases via Anime6B while using Structure-Tensor Coherency
    # to preserve 100% of fine non-staircase micro-details (eyes, sparkles, tiny corners)!
    if scene == "anime":
        gray = cv2.cvtColor(base_up, cv2.COLOR_RGB2GRAY).astype(np.float32)
        g_sm = cv2.GaussianBlur(gray, (0, 0), 2.0)
        gx = cv2.Sobel(g_sm, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(g_sm, cv2.CV_32F, 0, 1, ksize=3)
        Jxx = cv2.GaussianBlur(gx * gx, (0, 0), 2.8)
        Jyy = cv2.GaussianBlur(gy * gy, (0, 0), 2.8)
        Jxy = cv2.GaussianBlur(gx * gy, (0, 0), 2.8)
        coh = np.clip(np.sqrt((Jxx - Jyy) ** 2 + 4.0 * Jxy * Jxy) / (Jxx + Jyy + 1e-4), 0.0, 1.0)
        lw = max(16, out_w // 8)
        lh = max(16, out_h // 8)
        base_tint = cv2.resize(cv2.GaussianBlur(cv2.resize(base_up, (lw, lh), interpolation=cv2.INTER_AREA), (0, 0), 1.8), (out_w, out_h), interpolation=cv2.INTER_LINEAR)
        sr_tint = cv2.resize(cv2.GaussianBlur(cv2.resize(sr_rgb, (lw, lh), interpolation=cv2.INTER_AREA), (0, 0), 1.8), (out_w, out_h), interpolation=cv2.INTER_LINEAR)
        out_u8 = np.empty((out_h, out_w, 3), dtype=np.uint8)
        for r0 in range(0, out_h, 256):
            r1 = min(out_h, r0 + 256)
            sf = sr_rgb[r0:r1].astype(np.float32)
            bf = base_up[r0:r1].astype(np.float32)
            corr = (base_tint[r0:r1].astype(np.float32) - sr_tint[r0:r1].astype(np.float32)) * 0.20
            sf_c = np.clip(sf + corr, 0.0, 255.0)
            # Fine non-staircase details have LOW coherency (corners/dots/textures) + noticeable diff from SR
            diff_mag = np.linalg.norm(bf - sf_c, axis=2)
            keep_det = np.clip((1.0 - coh[r0:r1]) * np.clip((diff_mag - 8.0) / 22.0, 0.0, 1.0), 0.0, 0.85)[:, :, None]
            res = sf_c * (1.0 - keep_det) + bf * keep_det
            out_u8[r0:r1] = np.clip(res + 0.5, 0.0, 255.0).astype(np.uint8)
        del base_tint, sr_tint, coh
        return out_u8, 0, None

    fid = float(max(0.0, min(100.0, fidelity))) / 100.0
    lw = max(16, out_w // 4)
    lh = max(16, out_h // 4)
    base_lf_u8 = cv2.resize(cv2.GaussianBlur(cv2.resize(base_up, (lw, lh), interpolation=cv2.INTER_AREA), (0, 0), 1.6), (out_w, out_h), interpolation=cv2.INTER_LINEAR)
    sr_lf_u8 = cv2.resize(cv2.GaussianBlur(cv2.resize(sr_rgb, (lw, lh), interpolation=cv2.INTER_AREA), (0, 0), 1.6), (out_w, out_h), interpolation=cv2.INTER_LINEAR)

    src_gray = cv2.cvtColor(src_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    grad = cv2.magnitude(cv2.Sobel(src_gray, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(src_gray, cv2.CV_32F, 0, 1, ksize=3))
    gate_src = np.clip((cv2.GaussianBlur(grad, (0, 0), 1.2) - 1.5) / 8.0, 0.35, 1.0)
    gate_up = cv2.resize(gate_src, (out_w, out_h), interpolation=cv2.INTER_LINEAR)

    hf_scale = 1.0 - fid * 0.45
    lf_lock = 0.55 + fid * 0.35
    lf_sr_w = 1.0 - lf_lock
    out_u8 = np.empty((out_h, out_w, 3), dtype=np.uint8)
    for r0 in range(0, out_h, 256):
        r1 = min(out_h, r0 + 256)
        bf = base_up[r0:r1].astype(np.float32)
        sf = sr_rgb[r0:r1].astype(np.float32)
        blf = base_lf_u8[r0:r1].astype(np.float32)
        slf = sr_lf_u8[r0:r1].astype(np.float32)
        hfw = (hf_scale * gate_up[r0:r1])[:, :, None]
        res = (blf * lf_lock + slf * lf_sr_w) + (bf - blf) * (1.0 - hfw) + (sf - slf) * hfw
        out_u8[r0:r1] = np.clip(res + 0.5, 0.0, 255.0).astype(np.uint8)
    del base_lf_u8, sr_lf_u8, gate_up

    text_boxes_count = 0
    text_layer_rgba = None

    if scene == "text":
        emit_progress(job_id, 84, "纯文字无扭曲锐化重构…")
        full_mask = np.full((out_h, out_w), 255, dtype=np.uint8)
        comp, t_rgba, bg_clean = extract_and_reconstruct_text_crop(base_up, out_u8, full_mask)
        if text_mode == "remove":
            return bg_clean, -1, None
        if text_mode == "separate":
            return bg_clean, -1, t_rgba
        return comp, -1, None

    if protect_text or text_mode in ("separate", "remove"):
        emit_progress(job_id, 78, "检测并定位文字区域…")
        polys = detect_text_polygons(src_rgb, manual_boxes=manual_boxes)
        text_boxes_count = len(polys)
        if polys:
            emit_progress(job_id, 85, f"独立提取并清晰重构 {text_boxes_count} 处文字…")
            sx = out_w / float(max(1, src_w))
            sy = out_h / float(max(1, src_h))
            if text_mode == "separate":
                text_layer_rgba = np.zeros((out_h, out_w, 4), dtype=np.uint8)
            pad = max(6, int(round(min(out_w, out_h) * 0.008)) | 1)
            dil_kern = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (pad, pad))
            for poly in polys:
                scaled = np.round(poly * np.array([sx, sy], dtype=np.float32)).astype(np.int32)
                x0 = max(0, int(scaled[:, 0].min()) - pad - 10)
                y0 = max(0, int(scaled[:, 1].min()) - pad - 10)
                x1 = min(out_w, int(scaled[:, 0].max()) + pad + 11)
                y1 = min(out_h, int(scaled[:, 1].max()) + pad + 11)
                if x1 - x0 < 8 or y1 - y0 < 8:
                    continue
                local_mask = np.zeros((y1 - y0, x1 - x0), dtype=np.uint8)
                cv2.fillConvexPoly(local_mask, scaled - np.array([x0, y0], dtype=np.int32), 255)
                local_mask = cv2.dilate(local_mask, dil_kern)
                comp_c, t_rgba_c, bg_c = extract_and_reconstruct_text_crop(
                    base_up[y0:y1, x0:x1], out_u8[y0:y1, x0:x1], local_mask
                )
                if text_mode == "remove":
                    out_u8[y0:y1, x0:x1] = bg_c
                elif text_mode == "separate":
                    out_u8[y0:y1, x0:x1] = bg_c
                    # Alpha-over merge into standalone transparent text layer
                    dst_a = text_layer_rgba[y0:y1, x0:x1, 3:4].astype(np.float32) / 255.0
                    src_a = t_rgba_c[:, :, 3:4].astype(np.float32) / 255.0
                    out_a = np.maximum(dst_a, src_a)
                    pick = src_a >= dst_a
                    text_layer_rgba[y0:y1, x0:x1, :3] = np.where(pick, t_rgba_c[:, :, :3], text_layer_rgba[y0:y1, x0:x1, :3])
                    text_layer_rgba[y0:y1, x0:x1, 3:4] = np.clip(out_a * 255.0 + 0.5, 0, 255).astype(np.uint8)
                else:
                    out_u8[y0:y1, x0:x1] = comp_c

    return out_u8, text_boxes_count, text_layer_rgba


def handle_upscale(req):
    t0 = time.perf_counter()
    job_id = req.get("jobId")
    emit_progress(job_id, 6, "解码原图与透明通道…")
    rgba, _ = decode_image(req["image"])
    h, w = rgba.shape[:2]
    target_scale = int(req.get("scale", 2))
    if target_scale not in (1, 2, 4):
        target_scale = 2
    model_id = str(req.get("model", "realesrgan"))
    deband_strength = float(req.get("deband", 0) or 0)
    denoise_only = bool(req.get("denoiseOnly", False))
    sharpen = float(req.get("sharpen", 0) or 0)
    fidelity = float(req.get("fidelity", 35) if req.get("fidelity") is not None else 35)
    scene = str(req.get("scene", "mixed"))
    protect_text = bool(req.get("protectText", scene in ("mixed", "text")))
    text_mode = str(req.get("textMode", "reconstruct"))  # reconstruct | separate | remove
    manual_boxes = req.get("textBoxes") or None

    rgb, has_alpha = dilate_transparent_rgb(rgba)
    alpha = rgba[:, :, 3]
    src_orig = rgb.copy()

    if deband_strength > 0:
        emit_progress(job_id, 10, "保边平滑去纹…")
        rgb = edge_preserving_deband(rgb, deband_strength)

    used_model = "deband-only"
    text_boxes_count = 0
    text_layer_rgba = None
    if not denoise_only:
        emit_progress(job_id, 14, "加载本地 RTX GPU 模型…")
        model_desc, used_model = load_sr_model(model_id)
        native_scale = int(getattr(model_desc, "scale", 4) or 4)
        max_out_side = 6144 if target_scale == 4 else 4096
        desired_w = w * target_scale
        desired_h = h * target_scale
        if max(desired_w, desired_h) > max_out_side:
            cap_k = max_out_side / float(max(desired_w, desired_h))
            out_w = max(1, int(round(desired_w * cap_k)))
            out_h = max(1, int(round(desired_h * cap_k)))
        else:
            out_w, out_h = desired_w, desired_h

        # Do NOT crush high-res images down to 1024px (preserves fine details!)
        # For anime anti-aliasing at 1x/2x on large images with 2-4px pre-scaled jaggies:
        # 0.5x staircase collapse (capped at 2048px, NOT 1024px!) turns 2-4px stairs into 1px edges
        # so Anime 6B (4x faster 6-block RRDB) reconstructs razor-sharp curves, then coherency preserves fine details!
        if scene == "anime":
            sr_in = rgb
            if max(w, h) >= 640 and target_scale <= 2:
                # 0.5x collapses multi-pixel pre-scaled jaggies (2-4px) into 1px edges for Anime6B!
                k_aa = min(0.5, 2048.0 / float(max(w, h)))
                sr_in = cv2.resize(rgb, (max(64, int(round(w * k_aa))), max(64, int(round(h * k_aa)))), interpolation=cv2.INTER_AREA)
            elif max(w, h) > 2048:
                in_k = 2048.0 / float(max(w, h))
                sr_in = cv2.resize(rgb, (max(64, int(round(w * in_k))), max(64, int(round(h * in_k)))), interpolation=cv2.INTER_AREA)
        else:
            max_sr_in = 1792 if target_scale >= 2 else 1536
            sr_in = rgb
            if max(w, h) > max_sr_in:
                in_k = max_sr_in / float(max(w, h))
                sr_in = cv2.resize(rgb, (max(1, int(round(w * in_k))), max(1, int(round(h * in_k)))), interpolation=cv2.INTER_AREA)

        tile_sz = 512 if used_model == "anime6b" else 384
        rgb_4x, _ = run_tiled_sr(sr_in, model_desc, tile_size=tile_sz, overlap=16, job_id=job_id, pct_start=18, pct_end=72)
        torch_mod, dev = get_torch()
        if dev.type == "cuda":
            torch_mod.cuda.empty_cache()
        if out_w != rgb_4x.shape[1] or out_h != rgb_4x.shape[0]:
            interp = cv2.INTER_AREA if (out_w < rgb_4x.shape[1] or out_h < rgb_4x.shape[0]) else cv2.INTER_LANCZOS4
            sr_out = cv2.resize(rgb_4x, (out_w, out_h), interpolation=interp)
        else:
            sr_out = rgb_4x
        emit_progress(job_id, 75, "保真频率融合…")
        if scene == "relief":
            rgb_out, text_boxes_count, text_layer_rgba = compose_faithful_picture_and_text(
                rgb, sr_out, fidelity=max(50.0, fidelity), protect_text=False, scene="photo", text_mode="reconstruct", job_id=job_id
            )
        else:
            rgb_out, text_boxes_count, text_layer_rgba = compose_faithful_picture_and_text(
                src_orig if deband_strength < 35 else rgb,
                sr_out,
                fidelity=fidelity,
                protect_text=protect_text,
                scene=scene,
                manual_boxes=manual_boxes,
                text_mode=text_mode,
                job_id=job_id,
            )
    else:
        out_w, out_h = w, h
        rgb_out = rgb

    if sharpen > 0.5:
        amt = min(1.0, sharpen / 100.0 * 0.65)
        blur = cv2.GaussianBlur(rgb_out, (0, 0), 1.0)
        rgb_out = cv2.addWeighted(rgb_out, 1.0 + amt, blur, -amt, 0)

    emit_progress(job_id, 93, "编码高清 PNG 输出…")
    if has_alpha:
        alpha_out = cv2.resize(alpha, (out_w, out_h), interpolation=cv2.INTER_LANCZOS4) if (out_w != w or out_h != h) else alpha
        out_rgba = np.dstack([rgb_out, alpha_out])
    else:
        out_rgba = np.dstack([rgb_out, np.full((out_h, out_w), 255, dtype=np.uint8)])

    resp = {
        "ok": True,
        "image": encode_png(out_rgba),
        "width": out_w,
        "height": out_h,
        "srcWidth": w,
        "srcHeight": h,
        "scale": target_scale,
        "model": used_model,
        "scene": scene,
        "textMode": text_mode,
        "textBoxes": text_boxes_count,
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }
    if text_layer_rgba is not None and int(text_layer_rgba[:, :, 3].max()) > 10:
        resp["textLayerImage"] = encode_png(text_layer_rgba)
    emit_progress(job_id, 100, "完成")
    return resp


# ==============================================================================
# 2. TWO-STAGE AI LINEART (sk_model.pth on RTX 4080) + RUST VTRACER VECTORIZER
# ==============================================================================
def load_lineart_model():
    global _lineart_model
    if _lineart_model is not None:
        return _lineart_model
    _unload_other_gpu_models(keep="lineart")
    ckpt = os.path.join(LINEART_CKPT_DIR, "sk_model.pth")
    if not os.path.isfile(ckpt):
        raise FileNotFoundError(f"未找到 AI 线稿权重: {ckpt}")
    if AUX_SRC not in sys.path:
        sys.path.insert(0, AUX_SRC)
    torch, device = get_torch()
    from custom_controlnet_aux.lineart import Generator
    model = Generator(3, 1, 3)
    model.load_state_dict(torch.load(ckpt, map_location="cpu"))
    model.to(device)
    model.eval()
    _lineart_model = model
    return _lineart_model


def load_lineart_anime_model():
    global _lineart_anime_model
    if _lineart_anime_model is not None:
        return _lineart_anime_model
    ckpt_path = os.path.join(LINEART_CKPT_DIR, "netG.pth")
    if not os.path.isfile(ckpt_path):
        return None
    _unload_other_gpu_models(keep="lineart_anime")
    if AUX_SRC not in sys.path:
        sys.path.insert(0, AUX_SRC)
    import functools
    torch, device = get_torch()
    import torch.nn as nn
    from custom_controlnet_aux.lineart_anime import UnetGenerator
    norm_layer = functools.partial(nn.InstanceNorm2d, affine=False, track_running_stats=False)
    net = UnetGenerator(3, 1, 8, 64, norm_layer=norm_layer, use_dropout=False)
    ckpt = torch.load(ckpt_path, map_location="cpu")
    for key in list(ckpt.keys()):
        if "module." in key:
            ckpt[key.replace("module.", "")] = ckpt.pop(key)
    net.load_state_dict(ckpt)
    net.to(device)
    net.eval()
    _lineart_anime_model = net
    return _lineart_anime_model


def run_anime_lineart(rgb):
    """Run ControlNet Lineart Anime (netG.pth, 8-level UNet) on GPU.
    Produces ultra-fine, clean illustration ink lines (0 = black ink, 255 = pure white)."""
    net = load_lineart_anime_model()
    if net is None:
        return run_neural_lineart(rgb)
    torch, device = get_torch()
    h, w = rgb.shape[:2]
    # Resize smoothly to multiple of 256 (up to 1024) for 8-level UNet
    scale = min(1.0, 1024.0 / float(max(h, w)))
    tw = max(256, int(math.ceil((w * scale) / 256.0)) * 256)
    th = max(256, int(math.ceil((h * scale) / 256.0)) * 256)
    inp = cv2.resize(rgb, (tw, th), interpolation=cv2.INTER_CUBIC)
    t = torch.from_numpy(inp).float().to(device)
    t = (t / 127.5 - 1.0).permute(2, 0, 1).unsqueeze(0)
    with torch.no_grad():
        pred = net(t)[0, 0].clamp(-1.0, 1.0)
        pred = ((pred + 1.0) * 127.5).cpu().numpy().astype(np.uint8)
    # Resize back to exact ROI (w, h): netG outputs dark ink (0) on white (255)
    out = cv2.resize(pred, (w, h), interpolation=cv2.INTER_AREA)
    return out


def run_neural_lineart(rgb):
    """Run ControlNet Informative Drawings Lineart (sk_model.pth) on GPU.
    Returns uint8 2D map where 0 = black ink line, 255 = clean white background."""
    torch, device = get_torch()
    model = load_lineart_model()
    h, w = rgb.shape[:2]
    # Pad to multiple of 8 for clean convolutions
    ph = ((h + 7) // 8) * 8
    pw = ((w + 7) // 8) * 8
    if ph != h or pw != w:
        work = cv2.copyMakeBorder(rgb, 0, ph - h, 0, pw - w, cv2.BORDER_REPLICATE)
    else:
        work = rgb
    t = torch.from_numpy(work).float().div(255.0).permute(2, 0, 1).unsqueeze(0).to(device)
    with torch.no_grad():
        pred = model(t)[0][0].clamp(0.0, 1.0).cpu().numpy()
    # sk_model outputs dark lines on white background (0=line, 1=white)
    line_u8 = np.clip(pred[:h, :w] * 255.0 + 0.5, 0, 255).astype(np.uint8)
    return line_u8


_PATH_RE = re.compile(r'<path\b([^>]*)/?>', re.IGNORECASE)
_ATTR_RE = re.compile(r'([a-zA-Z0-9_-]+)\s*=\s*"([^"]*)"')


def _parse_vtracer_svg_paths(svg_str, ox=0.0, oy=0.0, override_fill=None, skip_white=False):
    """Parse VTracer <path> elements, apply ROI translation if needed, and return clean path list."""
    out = []
    for idx, m in enumerate(_PATH_RE.finditer(svg_str)):
        attrs = dict(_ATTR_RE.findall(m.group(1)))
        d = attrs.get("d", "").strip()
        if not d:
            continue
        fill = (attrs.get("fill") or "#000000").strip()
        if skip_white and fill.lower() in ("#ffffff", "#fff", "white", "#fefefe", "#fdfdfd"):
            continue
        tr = attrs.get("transform", "")
        tx, ty = 0.0, 0.0
        tm = re.search(r'translate\(\s*([-\d.]+)[,\s]+([-\d.]+)\s*\)', tr)
        if tm:
            tx, ty = float(tm.group(1)), float(tm.group(2))
        tx += ox
        ty += oy
        out.append({
            "id": f"V{idx}",
            "d": d,
            "tx": round(tx, 2),
            "ty": round(ty, 2),
            "fill": override_fill if override_fill else fill,
        })
    return out


def get_yolox_session():
    global _yolox_sess
    if _yolox_sess is not None:
        return _yolox_sess
    p = os.path.join(DWPOSE_DIR, "yolox_l.onnx")
    if not os.path.isfile(p):
        return None
    import onnxruntime as ort
    _yolox_sess = ort.InferenceSession(p, providers=["CPUExecutionProvider"])
    return _yolox_sess


def detect_person_boxes_yolox(rgb, score_thr=0.28):
    """Detect person/character bounding boxes using local YOLOX-L ONNX (class 0 = person)."""
    sess = get_yolox_session()
    if sess is None:
        return []
    h, w = rgb.shape[:2]
    inp_size = 640
    ratio = min(float(inp_size) / float(h), float(inp_size) / float(w))
    nw, nh = max(1, int(round(w * ratio))), max(1, int(round(h * ratio)))
    resized = cv2.resize(rgb[:, :, ::-1], (nw, nh), interpolation=cv2.INTER_LINEAR)  # BGR
    padded = np.full((inp_size, inp_size, 3), 114.0, dtype=np.float32)
    padded[:nh, :nw] = resized.astype(np.float32)
    blob = np.ascontiguousarray(padded.transpose(2, 0, 1)[None, :, :, :], dtype=np.float32)
    out = sess.run(None, {sess.get_inputs()[0].name: blob})[0][0]  # (8400, 85)

    # Decode YOLOX grids (strides 8, 16, 32)
    grids, expanded_strides = [], []
    for stride in (8, 16, 32):
        gs = inp_size // stride
        yv, xv = np.meshgrid(np.arange(gs), np.arange(gs), indexing="ij")
        g = np.stack((xv, yv), axis=2).reshape(-1, 2)
        grids.append(g)
        expanded_strides.append(np.full((g.shape[0], 1), stride, dtype=np.float32))
    grids = np.concatenate(grids, axis=0).astype(np.float32)
    expanded_strides = np.concatenate(expanded_strides, axis=0)

    cxcy = (out[:, :2] + grids) * expanded_strides
    wh = np.exp(np.clip(out[:, 2:4], -10.0, 10.0)) * expanded_strides
    obj_conf = out[:, 4]
    cls0_conf = out[:, 5]  # COCO class 0 = person
    scores = obj_conf * cls0_conf
    keep = scores >= score_thr
    if not keep.any():
        return []

    cxcy = cxcy[keep] / ratio
    wh = wh[keep] / ratio
    scores = scores[keep]
    x1 = np.clip(cxcy[:, 0] - wh[:, 0] * 0.5, 0, w - 1)
    y1 = np.clip(cxcy[:, 1] - wh[:, 1] * 0.5, 0, h - 1)
    x2 = np.clip(cxcy[:, 0] + wh[:, 0] * 0.5, 0, w - 1)
    y2 = np.clip(cxcy[:, 1] + wh[:, 1] * 0.5, 0, h - 1)

    # Simple greedy NMS
    order = np.argsort(-scores)
    boxes = []
    for i in order:
        bx1, by1, bx2, by2, sc = float(x1[i]), float(y1[i]), float(x2[i]), float(y2[i]), float(scores[i])
        if (bx2 - bx1) < 16 or (by2 - by1) < 16:
            continue
        area_i = (bx2 - bx1) * (by2 - by1)
        dup = False
        for ox1, oy1, ox2, oy2, _ in boxes:
            ix1, iy1 = max(bx1, ox1), max(by1, oy1)
            ix2, iy2 = min(bx2, ox2), min(by2, oy2)
            if ix2 > ix1 and iy2 > iy1:
                inter = (ix2 - ix1) * (iy2 - iy1)
                if inter / (area_i + (ox2 - ox1) * (oy2 - oy1) - inter + 1e-6) > 0.45:
                    dup = True
                    break
        if not dup:
            boxes.append((bx1, by1, bx2, by2, sc))
    return boxes


def get_face_yolo():
    global _face_yolo
    if _face_yolo is not None:
        return _face_yolo
    if not os.path.isfile(FACE_YOLO_PATH):
        return None
    try:
        from ultralytics import YOLO
        _face_yolo = YOLO(FACE_YOLO_PATH)
        return _face_yolo
    except Exception:
        return None


def detect_faces_yolo(rgb, conf=0.25):
    """Detect anime/human faces with local face_yolov8m.pt for rock-solid character localization."""
    ym = get_face_yolo()
    if ym is None:
        return []
    try:
        r = ym.predict(rgb[:, :, ::-1], conf=conf, device="cpu", verbose=False)[0]
        if r.boxes is None or len(r.boxes) == 0:
            return []
        xyxy = r.boxes.xyxy.cpu().numpy()
        confs = r.boxes.conf.cpu().numpy()
        out = []
        for b, c in zip(xyxy, confs):
            out.append((float(b[0]), float(b[1]), float(b[2]), float(b[3]), float(c)))
        out.sort(key=lambda x: (x[2] - x[0]) * (x[3] - x[1]), reverse=True)
        return out
    except Exception:
        return []


def segment_foreground_mask(rgb, fg_points=None):
    """Separate foreground character/subject from background using face_yolov8m + YOLOX-L + SAM ViT-B.
    Returns (mask_u8 [0/255], found_subject_bool)."""
    global _sam_embed_hash, _sam_img_shape
    h, w = rgb.shape[:2]
    max_side = 1024
    scale = min(1.0, float(max_side) / float(max(h, w)))
    ww, wh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    work = cv2.resize(rgb, (ww, wh), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb

    try:
        predictor = load_sam()
    except Exception:
        return None, False

    torch, _ = get_torch()
    img_hash = hashlib.sha256(work.tobytes()[:65536]).hexdigest()[:20] + f"_{ww}x{wh}"
    with torch.no_grad():
        if _sam_embed_hash != img_hash:
            predictor.set_image(work)
            _sam_embed_hash = img_hash
            _sam_img_shape = (ww, wh)

        combined = np.zeros((wh, ww), dtype=np.uint8)
        total = float(ww * wh)
        if fg_points:
            coords = np.array([[float(p[0]) * scale, float(p[1]) * scale] for p in fg_points], dtype=np.float32)
            labels = np.array([int(p[2]) if len(p) > 2 else 1 for p in fg_points], dtype=np.int32)
            masks, scores, _ = predictor.predict(point_coords=coords, point_labels=labels, multimask_output=True)
            best = int(np.argmax(scores))
            combined = np.maximum(combined, (masks[best].astype(np.uint8)) * 255)
        else:
            faces = detect_faces_yolo(work, conf=0.26)
            pboxes = detect_person_boxes_yolox(work, score_thr=0.28) if not faces else []
            if faces:
                for fx1, fy1, fx2, fy2, _ in faces[:3]:
                    fcx, fcy = (fx1 + fx2) * 0.5, (fy1 + fy2) * 0.5
                    fw, fh = max(12.0, fx2 - fx1), max(12.0, fy2 - fy1)
                    # Positive prompts: face center + hair/crown above + upper torso/shoulders below face
                    pts = [[fcx, fcy]]
                    lbls = [1]
                    if fcy - fh * 0.65 > 4:
                        pts.append([fcx, fcy - fh * 0.65]); lbls.append(1)
                    if fcy + fh * 1.45 < wh - 4:
                        pts.append([fcx, fcy + fh * 1.45]); lbls.append(1)
                    if fcy + fh * 2.6 < wh - 4:
                        pts.append([max(8.0, min(ww - 8.0, fcx - fw * 0.35)), fcy + fh * 2.6]); lbls.append(1)
                    # Negative prompts on the far opposite side of the canvas from the character
                    neg_x = ww * 0.06 if fcx > ww * 0.45 else ww * 0.94
                    pts.extend([[neg_x, wh * 0.08], [neg_x, wh * 0.42]])
                    lbls.extend([0, 0])
                    masks, scores, _ = predictor.predict(
                        point_coords=np.array(pts, dtype=np.float32),
                        point_labels=np.array(lbls, dtype=np.int32),
                        multimask_output=True,
                    )
                    # Pick the best coherent character mask (largest valid mask that includes the face and isn't whole image)
                    cands = []
                    for i in range(len(masks)):
                        cov = float(masks[i].sum()) / total
                        if 0.04 <= cov <= 0.72 and masks[i][int(min(wh - 1, fcy)), int(min(ww - 1, fcx))]:
                            cands.append((cov * 0.4 + float(scores[i]), i))
                    best = max(cands)[1] if cands else int(np.argmax(scores))
                    combined = np.maximum(combined, (masks[best].astype(np.uint8)) * 255)
            elif pboxes:
                for bx1, by1, bx2, by2, _ in pboxes[:3]:
                    box_arr = np.array([bx1, by1, bx2, by2], dtype=np.float32)
                    pt_c = np.array([[(bx1 + bx2) * 0.5, by1 + (by2 - by1) * 0.35]], dtype=np.float32)
                    pt_l = np.array([1], dtype=np.int32)
                    masks, scores, _ = predictor.predict(
                        point_coords=pt_c, point_labels=pt_l, box=box_arr[None, :], multimask_output=True
                    )
                    best = int(np.argmax(scores))
                    combined = np.maximum(combined, (masks[best].astype(np.uint8)) * 255)
            else:
                # Salient non-human subject fallback: center positive + 4-corner negative
                coords = np.array([
                    [ww * 0.5, wh * 0.5],
                    [ww * 0.04, wh * 0.04],
                    [ww * 0.96, wh * 0.04],
                    [ww * 0.04, wh * 0.96],
                    [ww * 0.96, wh * 0.96],
                ], dtype=np.float32)
                labels = np.array([1, 0, 0, 0, 0], dtype=np.int32)
                masks, scores, _ = predictor.predict(point_coords=coords, point_labels=labels, multimask_output=True)
                valid = [(float(scores[i]), i) for i in range(len(masks)) if 0.04 <= float(masks[i].sum()) / total <= 0.72]
                if valid:
                    valid.sort(reverse=True)
                    combined = (masks[valid[0][1]].astype(np.uint8)) * 255

    if scale < 1.0:
        combined = cv2.resize(combined, (w, h), interpolation=cv2.INTER_NEAREST)
    combined = cv2.morphologyEx(combined, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
    ratio = float((combined > 127).mean())
    if ratio < 0.025 or ratio > 0.85:
        return None, False
    return combined, True


def _catmull_rom_svg_path(pts, closed=False):
    """Convert ordered polyline points [(x,y),...] into silky smooth SVG Cubic Bezier path."""
    n = len(pts)
    if n < 2:
        return ""
    if n == 2:
        return f"M{pts[0][0]:.2f} {pts[0][1]:.2f}L{pts[1][0]:.2f} {pts[1][1]:.2f}"
    parts = [f"M{pts[0][0]:.2f} {pts[0][1]:.2f}"]
    tension = 0.25
    count = n if closed else (n - 1)
    for i in range(count):
        p0 = pts[(i - 1) % n] if closed else pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[(i + 1) % n] if closed else pts[min(n - 1, i + 1)]
        p3 = pts[(i + 2) % n] if closed else pts[min(n - 1, i + 2)]
        c1x = p1[0] + (p2[0] - p0[0]) * tension
        c1y = p1[1] + (p2[1] - p0[1]) * tension
        c2x = p2[0] - (p3[0] - p1[0]) * tension
        c2y = p2[1] - (p3[1] - p1[1]) * tension
        parts.append(f"C{c1x:.2f} {c1y:.2f} {c2x:.2f} {c2y:.2f} {p2[0]:.2f} {p2[1]:.2f}")
    if closed:
        parts.append("Z")
    return "".join(parts)


def trace_centerline_bezier(bin_ink, ox=0.0, oy=0.0, sx=1.0, sy=1.0, smooth=55.0, min_pts=5, layer="fg", stroke_color="#111111", id_prefix="S"):
    """Smooth Continuous Single-Stroke Centerline Vectorization (ZERO solid black blobs & NO choppy dashes!):
    1. Minimal 1-px morphological thinning (skimage.morphology.thin).
    2. Tangent-continuous greedy chain tracing through junctions so hair strands, eyes,
       folds, and frames stay long graceful single curves instead of micro-fragments!
    3. Douglas-Peucker simplify -> Catmull-Rom Cubic Bezier SVG paths."""
    fg = (bin_ink < 128).astype(np.uint8) * 255
    if not fg.any():
        return []
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, np.ones((2, 2), dtype=np.uint8))
    from skimage.morphology import thin
    sk = thin(fg > 0).astype(np.uint8)
    h, w = sk.shape

    kern = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
    deg = cv2.filter2D(sk, cv2.CV_8U, kern, borderType=cv2.BORDER_CONSTANT) * sk
    visited = np.zeros_like(sk, dtype=np.uint8)
    # Prefer cardinal neighbors before diagonal when tangent is equal (cleaner 1-px tracing)
    nbrs = [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)]

    def _walk_continuous(sy0, sx0):
        chain = [(sx0, sy0)]
        visited[sy0, sx0] = 1
        cy, cx = sy0, sx0
        while True:
            cands = []
            for dy, dx in nbrs:
                ny, nx = cy + dy, cx + dx
                if 0 <= ny < h and 0 <= nx < w and sk[ny, nx] and not visited[ny, nx]:
                    cands.append((ny, nx, dx, dy))
            if not cands:
                break
            if len(cands) == 1 or len(chain) < 2:
                ny, nx, _, _ = cands[0]
            else:
                # Pick neighbor aligned most closely with running stroke tangent (last ~4 pixels)
                ref = chain[max(0, len(chain) - 5)]
                tx, ty = cx - ref[0], cy - ref[1]
                tlen = math.hypot(tx, ty) + 1e-6
                tx /= tlen; ty /= tlen
                best_sc = -2.0
                ny, nx = cands[0][0], cands[0][1]
                for cy2, cx2, dx, dy in cands:
                    sl = math.hypot(dx, dy)
                    sc = (dx * tx + dy * ty) / sl
                    if sc > best_sc:
                        best_sc = sc
                        ny, nx = cy2, cx2
            cy, cx = ny, nx
            visited[cy, cx] = 1
            chain.append((cx, cy))
        return chain

    chains = []
    # 1. Start from degree-1 endpoints so open strokes trace cleanly end-to-end
    end_ys, end_xs = np.where((sk > 0) & (deg == 1))
    for ey, ex in zip(end_ys.tolist(), end_xs.tolist()):
        if not visited[ey, ex]:
            ch = _walk_continuous(ey, ex)
            if len(ch) >= min_pts:
                chains.append((ch, False))

    # 2. Trace remaining loops & junction branches
    rem_ys, rem_xs = np.where((sk > 0) & (visited == 0))
    for ry, rx in zip(rem_ys.tolist(), rem_xs.tolist()):
        if not visited[ry, rx]:
            ch = _walk_continuous(ry, rx)
            if len(ch) >= min_pts:
                closed = len(ch) >= 8 and math.hypot(ch[0][0] - ch[-1][0], ch[0][1] - ch[-1][1]) <= 2.5
                chains.append((ch, closed))

    eps = 0.75 + (float(smooth) / 100.0) * 1.45
    out = []
    for idx, (ch, closed) in enumerate(chains):
        arr = np.array(ch, dtype=np.float32).reshape(-1, 1, 2)
        simp = cv2.approxPolyDP(arr, eps, closed).reshape(-1, 2)
        if len(simp) < 2:
            continue
        pts = [(float(p[0]) * sx + ox, float(p[1]) * sy + oy) for p in simp]
        d = _catmull_rom_svg_path(pts, closed=closed)
        if not d:
            continue
        out.append({
            "id": f"{id_prefix}{idx}",
            "d": d,
            "tx": 0.0,
            "ty": 0.0,
            "fill": stroke_color,
            "kind": "stroke",
            "layer": layer,
        })
    return out


def _extract_anime_binary(rgb_patch, alpha_patch, detail, speckle):
    """Run Lineart-Anime (netG.pth) + valley stroke preservation -> crisp binary ink map."""
    line_map = run_anime_lineart(rgb_patch)
    th = int(round(186 + (detail / 100.0) * 58))
    local_bg = cv2.GaussianBlur(line_map, (0, 0), 5.0)
    valley_drop = max(4.0, 14.0 - (detail / 100.0) * 9.0)
    is_ink = (line_map < th) | (((local_bg.astype(np.float32) - line_map.astype(np.float32)) > valley_drop) & (line_map < 246))
    bin_line = np.where(is_ink & (alpha_patch > 20), 0, 255).astype(np.uint8)
    if speckle >= 4:
        inv = 255 - bin_line
        num_cc, cc, stats, _ = cv2.connectedComponentsWithStats(inv, connectivity=8)
        min_cc = max(3, int(speckle * 0.5))
        for ci in range(1, num_cc):
            if stats[ci, cv2.CC_STAT_AREA] < min_cc:
                inv[cc == ci] = 0
        bin_line = 255 - inv
    return bin_line


def handle_vectorize(req):
    t0 = time.perf_counter()
    job_id = req.get("jobId")
    mode = str(req.get("mode", "ai_lineart"))
    if mode == "grid":
        emit_progress(job_id, 40, "提取规则直线与几何结构…")
        res = handle_extract_lines(req)
        res["mode"] = "grid"
        res["paths"] = []
        emit_progress(job_id, 100, "完成")
        return res

    import vtracer

    emit_progress(job_id, 8, "解码画布原图…")
    rgba, _ = decode_image(req["image"])
    h, w = rgba.shape[:2]
    rgb = rgba[:, :, :3]
    alpha = rgba[:, :, 3]
    white_bg = np.full_like(rgb, 255)
    a_f = (alpha.astype(np.float32) / 255.0)[:, :, None]
    rgb_on_white = np.clip(rgb.astype(np.float32) * a_f + white_bg.astype(np.float32) * (1.0 - a_f), 0, 255).astype(np.uint8)

    rois = req.get("rois") or [{"x": 0, "y": 0, "w": w, "h": h}]
    detail = float(req.get("detail", 62))
    smooth = float(req.get("smooth", 55))
    stroke_color = str(req.get("strokeColor", "#111111"))
    num_colors = int(max(2, min(12, int(req.get("colors", 6) or 6))))
    skip_bg = bool(req.get("skipBg", True))
    split_layers = bool(req.get("splitLayers", True))
    line_style = str(req.get("lineStyle", "centerline"))  # centerline (single stroke) | ribbon (filled VTracer)
    fg_points = req.get("fgPoints") or None
    target_color = req.get("targetColor")
    color_tol = float(req.get("colorTol", 40))

    speckle = max(2, int(round((100.0 - detail) * 0.20 + 2)))
    corner_th = int(round(35 + smooth * 0.55))
    length_th = round(2.5 + smooth * 0.055, 2)
    splice_th = int(round(30 + smooth * 0.45))
    min_pts = max(4, int(round((100.0 - detail) * 0.10 + 4)))

    all_paths = []
    fg_count = 0
    bg_count = 0
    has_layers = False

    for ridx, roi in enumerate(rois):
        rx = max(0, min(w - 1, int(round(float(roi.get("x", 0))))))
        ry = max(0, min(h - 1, int(round(float(roi.get("y", 0))))))
        rw = max(8, min(w - rx, int(round(float(roi.get("w", w))))))
        rh = max(8, min(h - ry, int(round(float(roi.get("h", h))))))

        patch = rgb_on_white[ry:ry + rh, rx:rx + rw]
        p_alpha = alpha[ry:ry + rh, rx:rx + rw]

        if mode in ("ai_lineart", "lineart"):
            if isinstance(target_color, list) and len(target_color) == 3:
                emit_progress(job_id, 45, "按吸色提取单线轮廓…")
                tc = np.array(target_color, dtype=np.uint8).reshape(1, 1, 3)
                tc_lab = cv2.cvtColor(tc, cv2.COLOR_RGB2LAB).astype(np.float32)[0, 0]
                p_lab = cv2.cvtColor(patch, cv2.COLOR_RGB2LAB).astype(np.float32)
                dist = np.linalg.norm(p_lab - tc_lab, axis=2)
                bin_line = np.where((dist <= color_tol) & (p_alpha > 32), 0, 255).astype(np.uint8)
                paths_sub = trace_centerline_bezier(bin_line, ox=rx, oy=ry, smooth=smooth, min_pts=min_pts, layer="fg", stroke_color=stroke_color, id_prefix=f"F{ridx}_")
                fg_count += len(paths_sub)
                all_paths.extend(paths_sub)
            else:
                fg_mask, split_ok = (None, False)
                if split_layers and rw >= 96 and rh >= 96:
                    emit_progress(job_id, 18, "步骤 1/4：AI 自动分离人物主体与背景…")
                    local_pts = None
                    if fg_points:
                        local_pts = [[p[0] - rx, p[1] - ry, p[2] if len(p) > 2 else 1] for p in fg_points]
                    fg_mask, split_ok = segment_foreground_mask(patch, fg_points=local_pts)

                if split_ok and fg_mask is not None:
                    has_layers = True
                    # --- LAYER 1: Dedicated High-Res Subject/Character Extraction ---
                    emit_progress(job_id, 42, "步骤 2/4：人物/主体高精单独抽线…")
                    ys_fg, xs_fg = np.where(fg_mask > 127)
                    pad_x = max(12, int((xs_fg.max() - xs_fg.min()) * 0.08))
                    pad_y = max(12, int((ys_fg.max() - ys_fg.min()) * 0.08))
                    fx0 = max(0, int(xs_fg.min()) - pad_x)
                    fy0 = max(0, int(ys_fg.min()) - pad_y)
                    fx1 = min(rw, int(xs_fg.max()) + pad_x + 1)
                    fy1 = min(rh, int(ys_fg.max()) + pad_y + 1)
                    fg_crop = patch[fy0:fy1, fx0:fx1].copy()
                    fg_m_crop = fg_mask[fy0:fy1, fx0:fx1]
                    fg_a_crop = p_alpha[fy0:fy1, fx0:fx1]
                    # Put character cleanly on pure white so netG focuses 100% on character lines!
                    fg_crop[fg_m_crop < 128] = 255
                    # Upscale small character crops slightly before netG so facial features stay super crisp!
                    c_h, c_w = fg_crop.shape[:2]
                    up_k = 1.0
                    if max(c_h, c_w) < 768:
                        up_k = min(2.0, 896.0 / float(max(c_h, c_w)))
                        fg_work = cv2.resize(fg_crop, (int(round(c_w * up_k)), int(round(c_h * up_k))), interpolation=cv2.INTER_CUBIC)
                        fg_a_work = cv2.resize(fg_a_crop, (fg_work.shape[1], fg_work.shape[0]), interpolation=cv2.INTER_NEAREST)
                        fg_m_work = cv2.resize(fg_m_crop, (fg_work.shape[1], fg_work.shape[0]), interpolation=cv2.INTER_NEAREST)
                    else:
                        fg_work, fg_a_work, fg_m_work = fg_crop, fg_a_crop, fg_m_crop

                    bin_fg = _extract_anime_binary(fg_work, fg_a_work, min(95.0, detail + 6.0), max(2, speckle - 1))
                    # Add crisp 1px outer silhouette contour of character mask so light hair/fur edge is never missing
                    fg_edge = cv2.morphologyEx(fg_m_work, cv2.MORPH_GRADIENT, np.ones((3, 3), dtype=np.uint8))
                    bin_fg[fg_edge > 127] = 0

                    inv_k = 1.0 / up_k
                    if line_style == "ribbon":
                        buf = io.BytesIO()
                        Image.fromarray(cv2.cvtColor(bin_fg, cv2.COLOR_GRAY2RGB), mode="RGB").save(buf, format="PNG")
                        cfg = vtracer.Config(clustering="binary", mode="spline", filter_speckle=speckle, corner_threshold=corner_th, length_threshold=length_th, splice_threshold=splice_th, path_precision=2, optimize=1)
                        parsed_fg = _parse_vtracer_svg_paths(vtracer.convert_bytes(buf.getvalue(), cfg), ox=rx + fx0, oy=ry + fy0, override_fill=stroke_color, skip_white=True)
                        for p in parsed_fg:
                            p["id"] = f"F{ridx}_{p['id']}"; p["layer"] = "fg"; p["kind"] = "fill"
                            if up_k != 1.0:
                                p["scale"] = round(inv_k, 4)
                    else:
                        parsed_fg = trace_centerline_bezier(
                            bin_fg, ox=rx + fx0, oy=ry + fy0, sx=inv_k, sy=inv_k,
                            smooth=smooth, min_pts=min_pts, layer="fg", stroke_color=stroke_color, id_prefix=f"F{ridx}_"
                        )
                    fg_count += len(parsed_fg)
                    all_paths.extend(parsed_fg)

                    # --- LAYER 2: Clean Background & Decoration Extraction ---
                    emit_progress(job_id, 70, "步骤 3/4：背景与装饰独立抽线…")
                    bg_work = patch.copy()
                    # Smoothly fill character silhouette with median border color so no artificial seam appears
                    fg_dil = cv2.dilate(fg_mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
                    ring = (fg_dil > 127) & (fg_mask < 128)
                    fill_col = np.median(bg_work[ring], axis=0).astype(np.uint8) if ring.any() else np.array([240, 240, 240], dtype=np.uint8)
                    bg_work[fg_mask > 127] = fill_col
                    bin_bg = _extract_anime_binary(bg_work, p_alpha, max(15.0, detail - 4.0), speckle + 1)
                    # Clear anything inside the foreground silhouette so bg layer stays 100% clean behind character
                    bin_bg[fg_dil > 127] = 255

                    emit_progress(job_id, 88, "步骤 4/4：单线贝塞尔曲线矢量化…")
                    if line_style == "ribbon":
                        buf = io.BytesIO()
                        Image.fromarray(cv2.cvtColor(bin_bg, cv2.COLOR_GRAY2RGB), mode="RGB").save(buf, format="PNG")
                        cfg = vtracer.Config(clustering="binary", mode="spline", filter_speckle=speckle + 1, corner_threshold=corner_th, length_threshold=length_th, splice_threshold=splice_th, path_precision=2, optimize=1)
                        parsed_bg = _parse_vtracer_svg_paths(vtracer.convert_bytes(buf.getvalue(), cfg), ox=rx, oy=ry, override_fill=stroke_color, skip_white=True)
                        for p in parsed_bg:
                            p["id"] = f"B{ridx}_{p['id']}"; p["layer"] = "bg"; p["kind"] = "fill"
                    else:
                        parsed_bg = trace_centerline_bezier(
                            bin_bg, ox=rx, oy=ry, smooth=smooth, min_pts=min_pts + 1,
                            layer="bg", stroke_color=stroke_color, id_prefix=f"B{ridx}_"
                        )
                    bg_count += len(parsed_bg)
                    all_paths.extend(parsed_bg)
                else:
                    emit_progress(job_id, 48, "运行 Lineart-Anime 精细抽线…")
                    bin_line = _extract_anime_binary(patch, p_alpha, detail, speckle)
                    emit_progress(job_id, 84, "单线贝塞尔曲线矢量化…")
                    if line_style == "ribbon":
                        buf = io.BytesIO()
                        Image.fromarray(cv2.cvtColor(bin_line, cv2.COLOR_GRAY2RGB), mode="RGB").save(buf, format="PNG")
                        cfg = vtracer.Config(clustering="binary", mode="spline", filter_speckle=speckle, corner_threshold=corner_th, length_threshold=length_th, splice_threshold=splice_th, path_precision=2, optimize=1)
                        parsed = _parse_vtracer_svg_paths(vtracer.convert_bytes(buf.getvalue(), cfg), ox=rx, oy=ry, override_fill=stroke_color, skip_white=True)
                        for p in parsed:
                            p["id"] = f"L{ridx}_{p['id']}"; p["layer"] = "fg"; p["kind"] = "fill"
                    else:
                        parsed = trace_centerline_bezier(
                            bin_line, ox=rx, oy=ry, smooth=smooth, min_pts=min_pts,
                            layer="fg", stroke_color=stroke_color, id_prefix=f"L{ridx}_"
                        )
                    fg_count += len(parsed)
                    all_paths.extend(parsed)

        elif mode == "inkscape_trace":
            emit_progress(job_id, 45, "Inkscape 亮度截断纯净描摹…")
            gray = cv2.cvtColor(patch, cv2.COLOR_RGB2GRAY)
            if smooth >= 30:
                gray = cv2.GaussianBlur(gray, (3, 3), 0.6)
            cutoff = int(round(25 + (detail / 100.0) * 205))
            invert = bool(req.get("invert", False))
            if invert:
                bin_line = np.where((gray >= cutoff) & (p_alpha > 20), 0, 255).astype(np.uint8)
            else:
                bin_line = np.where((gray <= cutoff) & (p_alpha > 20), 0, 255).astype(np.uint8)
            buf = io.BytesIO()
            Image.fromarray(cv2.cvtColor(bin_line, cv2.COLOR_GRAY2RGB), mode="RGB").save(buf, format="PNG")
            cfg = vtracer.Config(
                clustering="binary", mode="spline", filter_speckle=speckle,
                corner_threshold=corner_th, length_threshold=length_th, splice_threshold=splice_th,
                path_precision=2, optimize=1,
            )
            parsed = _parse_vtracer_svg_paths(vtracer.convert_bytes(buf.getvalue(), cfg), ox=rx, oy=ry, override_fill=stroke_color, skip_white=True)
            for p in parsed:
                p["id"] = f"I{ridx}_{p['id']}"; p["layer"] = "fg"; p["kind"] = "fill"
            fg_count += len(parsed)
            all_paths.extend(parsed)

        elif mode in ("color_vector", "color_shapes"):
            emit_progress(job_id, 45, "VTracer 多色分层矢量化…")
            if smooth >= 25:
                bgr = cv2.cvtColor(patch, cv2.COLOR_RGB2BGR)
                sc = 14 + smooth * 0.35
                work_rgb = cv2.cvtColor(cv2.bilateralFilter(bgr, d=7, sigmaColor=sc, sigmaSpace=6), cv2.COLOR_BGR2RGB)
            else:
                work_rgb = patch
            buf = io.BytesIO()
            Image.fromarray(work_rgb, mode="RGB").save(buf, format="PNG")
            cfg = vtracer.Config(
                clustering="color-cluster", hierarchical="stacked", mode="spline",
                max_colors=num_colors, filter_speckle=max(3, speckle), color_precision=7,
                layer_difference=max(6, int(round(26 - detail * 0.20))),
                corner_threshold=corner_th, length_threshold=length_th, splice_threshold=splice_th,
                path_precision=2, optimize=1,
            )
            parsed = _parse_vtracer_svg_paths(vtracer.convert_bytes(buf.getvalue(), cfg), ox=rx, oy=ry, override_fill=None, skip_white=False)
            if skip_bg and len(parsed) > 1:
                first_fill = parsed[0]["fill"].lower()
                if first_fill in ("#ffffff", "#fefefe", "#fdfdfd", "#fcfcfc") or (
                    parsed[0]["tx"] == rx and parsed[0]["ty"] == ry and len(parsed[0]["d"]) < 120
                ):
                    parsed = parsed[1:]
            for p in parsed:
                p["id"] = f"C{ridx}_{p['id']}"; p["layer"] = "fg"; p["kind"] = "fill"
            fg_count += len(parsed)
            all_paths.extend(parsed)

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    if mode in ("ai_lineart", "lineart"):
        eng = "分层单线 (YOLOX+SAM+Lineart-Anime)" if has_layers else "单线中心线 (Lineart-Anime)"
    elif mode == "inkscape_trace":
        eng = "Inkscape纯净描摹"
    else:
        eng = "VTracer-Color"
    emit_progress(job_id, 100, "完成")
    return {
        "ok": True,
        "mode": mode,
        "paths": all_paths,
        "lines": [],
        "circles": [],
        "hasLayers": has_layers,
        "fgCount": fg_count,
        "bgCount": bg_count,
        "width": w,
        "height": h,
        "engine": eng,
        "elapsedMs": elapsed_ms,
    }


# ==============================================================================
# 3. MATERIAL-EDGE STRAIGHT-LINE INTERSECTION SNAP (< 8ms cached!)
# ==============================================================================
def _estimate_bed_lab_ext(roi_rgb, border_frac=0.05, bed_rgb_prior=None):
    """Four-side local-first background Lab estimator (zero forced black-bed override!).
    - Samples top/bottom/left/right bands separately (width 4..24px) so no single side dominates.
    - Merges adjacent 3D Lab bins (3x3x3 neighborhood) so shaded white paper never fractures into tiny bins.
    - Global bed_rgb_prior is ignored when local border hit rate <12%, used as a soft tie-breaker at 12..70%,
      and adopted directly only when >=70% of local border agrees with it.
    - Computes bed_noise strictly from winning peak inliers (never mixed-border MAD!)."""
    h, w = roi_rgb.shape[:2]
    lab = cv2.cvtColor(roi_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    b = int(np.clip(int(min(h, w) * border_frac), 4, 24))
    b = min(b, max(2, min(h, w) // 4))
    sides_px = [
        lab[:b, :, :].reshape(-1, 3),
        lab[-b:, :, :].reshape(-1, 3),
        lab[b:-b, :b, :].reshape(-1, 3) if h > 2 * b else lab[:, :b, :].reshape(-1, 3),
        lab[b:-b, -b:, :].reshape(-1, 3) if h > 2 * b else lab[:, -b:, :].reshape(-1, 3),
    ]
    border_px = np.concatenate([s for s in sides_px if len(s) > 0], axis=0)

    def _lab_dist(arr, ref):
        dL = np.abs(arr[:, 0] - ref[0])
        dAB = np.hypot(arr[:, 1] - ref[1], arr[:, 2] - ref[2])
        return np.hypot(dL, dAB * 1.15)

    # 1. Check local border agreement with optional global bed_rgb_prior (NEVER force when <12%!)
    prior_lab = None
    prior_hit_frac = 0.0
    if bed_rgb_prior is not None and len(bed_rgb_prior) >= 3:
        try:
            pr = np.array([[[int(np.clip(bed_rgb_prior[0], 0, 255)),
                             int(np.clip(bed_rgb_prior[1], 0, 255)),
                             int(np.clip(bed_rgb_prior[2], 0, 255))]]], dtype=np.uint8)
            prior_lab = cv2.cvtColor(pr, cv2.COLOR_RGB2LAB).astype(np.float32)[0, 0]
            bd_p = _lab_dist(border_px, prior_lab)
            prior_hit_frac = float((bd_p <= 30.0).mean())
        except Exception:
            prior_lab = None
            prior_hit_frac = 0.0

    # 2. Quantized 3D Lab histogram with adjacent-bin (3x3x3) merging across equal-weighted 4 sides
    BIN = 14.0
    side_maps = []
    all_keys = set()
    for spx in sides_px:
        if len(spx) == 0:
            side_maps.append({})
            continue
        q = np.floor(spx / BIN).astype(np.int32)
        u, cnts = np.unique(q, axis=0, return_counts=True)
        tot = float(len(spx))
        mp = {}
        for row, c in zip(u, cnts):
            k = (int(row[0]), int(row[1]), int(row[2]))
            mp[k] = float(c) / tot
            all_keys.add(k)
        side_maps.append(mp)

    # Merge each candidate bin with its 3x3x3 immediate neighbors to prevent shading-split peaks
    cands = []
    for k in all_keys:
        k0, k1, k2 = k
        side_fracs = []
        for mp in side_maps:
            sf = 0.0
            for d0 in (-1, 0, 1):
                for d1 in (-1, 0, 1):
                    for d2 in (-1, 0, 1):
                        sf += mp.get((k0 + d0, k1 + d1, k2 + d2), 0.0)
            side_fracs.append(sf)
        mean_frac = float(sum(side_fracs)) / max(1, len(side_fracs))
        sides_cov = sum(1 for sf in side_fracs if sf >= 0.25)
        center_lab = np.array([(k0 + 0.5) * BIN, (k1 + 0.5) * BIN, (k2 + 0.5) * BIN], dtype=np.float32)
        # Soft tie-break bonus ONLY when global prior genuinely matches 45..70% of local border
        prior_bonus = 0.0
        if prior_lab is not None and 0.45 <= prior_hit_frac < 0.70:
            if float(np.hypot(abs(center_lab[0] - prior_lab[0]), np.hypot(center_lab[1] - prior_lab[1], center_lab[2] - prior_lab[2]) * 1.15)) <= 24.0:
                prior_bonus = 0.06
        score = mean_frac + 0.05 * sides_cov + prior_bonus
        cands.append((score, mean_frac, sides_cov, center_lab))
    cands.sort(key=lambda x: x[0], reverse=True)

    bed_lab = None
    bed_noise = 12.0
    bed_reliable = False

    if prior_lab is not None and prior_hit_frac >= 0.70:
        bd_p = _lab_dist(border_px, prior_lab)
        inl = bd_p <= 30.0
        if int(inl.sum()) >= 32:
            bed_lab = np.median(border_px[inl], axis=0)
            bd_ref = _lab_dist(border_px[inl], bed_lab)
            bed_noise = max(float(np.percentile(bd_ref, 75.0)), 1.4826 * float(np.median(bd_ref)))
            bed_reliable = True

    if bed_lab is None and cands:
        _, top_frac, top_sides, top_center = cands[0]
        # Find strongest distinct runner-up peak (>= 28 Lab away) to detect split/mixed borders
        runner_frac = 0.0
        for _, mf, _, cl in cands[1:]:
            if float(np.hypot(abs(cl[0] - top_center[0]), np.hypot(cl[1] - top_center[1], cl[2] - top_center[2]) * 1.15)) >= 28.0:
                runner_frac = mf
                break
        bd0 = _lab_dist(border_px, top_center)
        inl = bd0 <= 26.0
        if int(inl.sum()) >= max(24, int(len(border_px) * 0.15)):
            bed_lab = np.median(border_px[inl], axis=0)
            bd_ref = _lab_dist(border_px[inl], bed_lab)
            bed_noise = max(float(np.percentile(bd_ref, 75.0)), 1.4826 * float(np.median(bd_ref)))
            # Reliable if dominant peak covers >= 45% across >= 2 sides (or >= 55% total) and isn't tied by a rival peak
            bed_reliable = bool((top_frac >= 0.45 and top_sides >= 2 and runner_frac < top_frac * 0.80) or (top_frac >= 0.62 and top_sides >= 2))
        else:
            bed_lab = np.median(border_px, axis=0)
            bd_ref = _lab_dist(border_px, bed_lab)
            bed_noise = float(np.percentile(bd_ref, 85.0))
            bed_reliable = False

    if bed_lab is None:
        bed_lab = np.median(border_px, axis=0)
        bed_noise = 16.0
        bed_reliable = False

    bed_noise = float(np.clip(bed_noise, 3.0, 18.0))
    dL_all = np.abs(lab[:, :, 0] - bed_lab[0])
    dAB_all = np.hypot(lab[:, :, 1] - bed_lab[1], lab[:, :, 2] - bed_lab[2])
    dist = np.hypot(dL_all, dAB_all * 1.15)
    return lab, bed_lab, bed_noise, dist, bed_reliable


def _estimate_bed_lab(roi_rgb, border_frac=0.05, bed_rgb_prior=None):
    lab, bed_lab, bed_noise, dist, _ = _estimate_bed_lab_ext(roi_rgb, border_frac=border_frac, bed_rgb_prior=bed_rgb_prior)
    return lab, bed_lab, bed_noise, dist


def _guarded_watershed_split(sub_mask, fg, art_area, tcx, tcy):
    """Split two touching same-color parts ONLY when the blob is genuinely oversized with a narrow neck.
    Uses multi-level distance-transform core separation + nearest-core Voronoi assignment (zero flood-leak!).
    Never cuts single non-convex die-cut shapes (returns sub_mask unchanged unless split strictly wins)."""
    area0 = float((sub_mask > 0).sum())
    if area0 < art_area * 1.42:
        return sub_mask
    cnts0, _ = cv2.findContours(sub_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts0:
        return sub_mask
    c0 = max(cnts0, key=cv2.contourArea)
    hull0 = cv2.convexHull(c0)
    sol0 = float(cv2.contourArea(c0)) / max(1.0, float(cv2.contourArea(hull0)))
    if sol0 >= 0.90:
        return sub_mask
    try:
        dt = cv2.distanceTransform((sub_mask > 0).astype(np.uint8), cv2.DIST_L2, 5)
        dt_max = float(dt.max())
        if dt_max < 10.0:
            return sub_mask
        # Sweep distance threshold to find clean separated cores (cut at narrowest neck!)
        cores_lbl = None
        n_cores = 0
        for frac in (0.35, 0.45, 0.55, 0.65, 0.72):
            seed_m = (dt >= dt_max * frac).astype(np.uint8)
            nc, cl, cs, _ = cv2.connectedComponentsWithStats(seed_m)
            big = [k for k in range(1, nc) if float(cs[k, cv2.CC_STAT_AREA]) >= max(24.0, art_area * 0.04)]
            if len(big) >= 2:
                cores_lbl = np.zeros(sub_mask.shape, dtype=np.int32)
                for idx_b, k in enumerate(big, start=1):
                    cores_lbl[cl == k] = idx_b
                n_cores = len(big)
                break
        if cores_lbl is None or n_cores < 2:
            return sub_mask
        # Assign every pixel inside sub_mask to its nearest separated core (exact geometric neck cut!)
        inv_cores = (cores_lbl == 0).astype(np.uint8)
        _, pix_lbl = cv2.distanceTransformWithLabels(inv_cores, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
        sy, sx = np.where(cores_lbl > 0)
        core_ids = cores_lbl[sy, sx]
        assigned = core_ids[np.clip(pix_lbl - 1, 0, len(core_ids) - 1)]
        assigned[sub_mask == 0] = 0

        best_m, best_sc = None, -1.0
        ov0 = float(np.logical_and(sub_mask > 0, fg > 0).sum()) / max(1.0, min(area0, art_area))
        sc0 = ov0 * 2.2 - abs(math.log(max(0.12, area0 / art_area))) * 0.55 + sol0 * 0.4
        for k in range(1, n_cores + 1):
            comp = (assigned == k)
            a_k = float(comp.sum())
            if a_k < art_area * 0.35 or a_k > area0 * 0.88:
                continue
            ov_k = float(np.logical_and(comp, fg > 0).sum()) / max(1.0, min(a_k, art_area))
            if ov_k < 0.25:
                continue
            ys_k, xs_k = np.where(comp)
            cd_k = math.hypot(float(xs_k.mean()) - tcx, float(ys_k.mean()) - tcy) / max(1.0, math.sqrt(art_area))
            cm_u8 = comp.astype(np.uint8) * 255
            ck, _ = cv2.findContours(cm_u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            if not ck:
                continue
            ck_big = max(ck, key=cv2.contourArea)
            sol_k = float(cv2.contourArea(ck_big)) / max(1.0, float(cv2.contourArea(cv2.convexHull(ck_big))))
            sc_k = ov_k * 2.2 - cd_k * 0.45 - abs(math.log(max(0.12, a_k / art_area))) * 0.55 + sol_k * 0.4
            if sc_k > best_sc:
                best_sc = sc_k
                best_m = cm_u8
        if best_m is not None and best_sc > sc0 + 0.12:
            return best_m
    except Exception:
        pass
    return sub_mask


def _extract_solid_substrate_mask(roi_rgb, tpl_alpha_u8, area_min_ratio=0.18, area_max_ratio=6.0, bed_rgb_prior=None):
    """Extract physical substrate top-face mask under/near template (robust to adjacent pieces, scratches, tape, & edge magnets)."""
    h, w = roi_rgb.shape[:2]
    fg = (tpl_alpha_u8 > 32).astype(np.uint8)
    ys, xs = np.where(fg > 0)
    if len(xs) < 25:
        return None
    tcx, tcy = float(xs.mean()), float(ys.mean())
    art_area = float(len(xs))

    lab, bed_lab, bed_noise, dist, bed_reliable = _estimate_bed_lab_ext(roi_rgb, border_frac=0.05, bed_rgb_prior=bed_rgb_prior)
    if not bed_reliable:
        return None

    p85_in = float(np.percentile(dist[fg > 0], 85.0)) if len(xs) > 50 else float(np.percentile(dist, 92.0))
    if p85_in < max(11.0, bed_noise * 2.0):
        return None

    p99 = max(1.0, float(np.percentile(dist, 99.2)))
    # Soft-cap dist before Otsu so a jet-black band (dE~115) on a two-tone/printed substrate
    # cannot pull the Otsu split above a moderate-contrast half (dE~35) of the same object!
    otsu_cap = min(p99, max(44.0, bed_noise * 3.2 + 12.0))
    norm_d = np.clip(dist / max(1.0, otsu_cap) * 255.0, 0, 255).astype(np.uint8)
    otsu_t, _ = cv2.threshold(norm_d, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    th_val = max(bed_noise * 2.1 + 4.5, (otsu_t / 255.0) * otsu_cap * 0.85)
    raw_mask = (dist >= th_val).astype(np.uint8) * 255

    # Open 5x5 BEFORE close to erase 1-3px flatbed scratch rails & dust specks before filling interior pinholes!
    raw_mask = cv2.morphologyEx(raw_mask, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    raw_mask = cv2.morphologyEx(raw_mask, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))

    num, lbl, stats, cents = cv2.connectedComponentsWithStats(raw_mask)
    roi_area = float(h * w)
    best_i, best_sc = -1, -1.0
    for i in range(1, num):
        area = float(stats[i, cv2.CC_STAT_AREA])
        roi_fill = area / max(1.0, roi_area)
        if roi_fill > 0.80:
            continue
        if area < art_area * area_min_ratio or area > art_area * area_max_ratio:
            continue
        comp = (lbl == i)
        ov = float(np.logical_and(comp, fg > 0).sum()) / max(1.0, min(area, art_area))
        cd = math.hypot(float(cents[i][0]) - tcx, float(cents[i][1]) - tcy) / max(1.0, math.sqrt(max(area, art_area)))
        if ov < 0.08 and cd > 0.72:
            continue
        bx, by, bw, bh = int(stats[i, 0]), int(stats[i, 1]), int(stats[i, 2]), int(stats[i, 3])
        border_hits = int(bx <= 1) + int(by <= 1) + int(bx + bw >= w - 1) + int(by + bh >= h - 1)
        if border_hits >= 2:
            continue
        # Reject single-side long border flush (likely outer paper sheet or neighboring cropped board)
        if border_hits == 1:
            t_run = int((comp[0, :]).sum()) / max(1.0, float(w))
            b_run = int((comp[-1, :]).sum()) / max(1.0, float(w))
            l_run = int((comp[:, 0]).sum()) / max(1.0, float(h))
            r_run = int((comp[:, -1]).sum()) / max(1.0, float(h))
            if max(t_run, b_run, l_run, r_run) > 0.42:
                continue
        b_pen = 0.30 * border_hits
        sc = ov * 2.2 - cd * 0.65 - abs(math.log(max(0.12, area / art_area))) * 0.20 - b_pen
        if sc > best_sc:
            best_sc = sc
            best_i = i
    if best_i < 0:
        return None
    sub = (lbl == best_i).astype(np.uint8) * 255

    # Guarded foreground-color coherence: ONLY if the substrate interior is a uniform solid color (IQR < 16 Lab),
    # strip touching foreign-color positioning magnets, dark bevel walls, or translucent tape without harming printed parts!
    core = cv2.erode(sub, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
    core_in = np.logical_and(core > 0, fg > 0)
    if int(core_in.sum()) < 64:
        core_in = (core > 0)
    if int(core_in.sum()) >= 64:
        c_lab = lab[core_in]
        fg_med = np.median(c_lab, axis=0)
        c_dist = np.hypot(np.abs(c_lab[:, 0] - fg_med[0]), np.hypot(c_lab[:, 1] - fg_med[1], c_lab[:, 2] - fg_med[2]) * 1.25)
        fg_iqr = float(np.percentile(c_dist, 75.0))
        if fg_iqr < 16.0:
            fg_all = np.hypot(np.abs(lab[:, :, 0] - fg_med[0]), np.hypot(lab[:, :, 1] - fg_med[1], lab[:, :, 2] - fg_med[2]) * 1.25)
            fg_thr = max(24.0, fg_iqr * 3.6 + 10.0)
            coh = np.where((sub > 0) & (fg_all <= fg_thr), 255, 0).astype(np.uint8)
            coh = cv2.morphologyEx(coh, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
            coh = cv2.morphologyEx(coh, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
            cn, cl, cs, _ = cv2.connectedComponentsWithStats(coh)
            best_c, best_cov = -1, -1.0
            for ci in range(1, cn):
                ca = float(cs[ci, cv2.CC_STAT_AREA])
                if ca < art_area * area_min_ratio * 0.7:
                    continue
                cov = float(np.logical_and(cl == ci, fg > 0).sum())
                if cov > best_cov:
                    best_cov = cov
                    best_c = ci
            if best_c > 0 and float(cs[best_c, cv2.CC_STAT_AREA]) >= float((sub > 0).sum()) * 0.55:
                sub = (cl == best_c).astype(np.uint8) * 255

    # Guarded watershed neck-cut ONLY if two same-color substrates fused into an oversized multi-peak blob
    sub = _guarded_watershed_split(sub, fg, art_area, tcx, tcy)

    cnts, _ = cv2.findContours(sub, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if cnts:
        out = np.zeros_like(sub)
        cv2.drawContours(out, [max(cnts, key=cv2.contourArea)], -1, 255, cv2.FILLED)
        return out
    return sub


def _adaptive_canny_gray(smooth_gray, valid_mask=None):
    """Brightness-invariant Canny thresholds derived from gradient noise floor (NOT luminance median).
    Works identically on black UV beds (L~15) and white paper/wood/acrylic (L~140)!"""
    gx = cv2.Sobel(smooth_gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(smooth_gray, cv2.CV_32F, 0, 1, ksize=3)
    mag = np.abs(gx) + np.abs(gy)
    vals = mag[valid_mask > 0] if (valid_mask is not None and int((valid_mask > 0).sum()) > 64) else mag.ravel()
    g_med = float(np.median(vals))
    g_p88 = float(np.percentile(vals, 88.0))
    lo = int(np.clip(g_med * 2.5 + 8.0, 12, 40))
    hi = int(np.clip(max(lo * 2.15, g_p88 * 1.15, 26.0), 26, 92))
    edges = cv2.Canny(smooth_gray, lo, hi)
    if valid_mask is not None:
        edges = cv2.bitwise_and(edges, valid_mask)
    return edges


def _adaptive_edge_map(roi_rgb, valid_mask=None):
    """Multi-channel brightness-invariant edge detector (Luma + Lab a/b chromaticity).
    Catches warm-white/ivory/beige/pastel blanks on white paper AND clear acrylic rims!"""
    gray = cv2.cvtColor(roi_rgb, cv2.COLOR_RGB2GRAY)
    med_g = cv2.medianBlur(gray, 3)
    sm_g = cv2.bilateralFilter(med_g, 7, 36, 7)
    e_l = _adaptive_canny_gray(sm_g, valid_mask=valid_mask)

    sm_rgb = cv2.bilateralFilter(roi_rgb, 5, 28, 5)
    lab = cv2.cvtColor(sm_rgb, cv2.COLOR_RGB2LAB)
    e_ch = np.zeros_like(e_l)
    for ch in (1, 2):
        c_u8 = lab[:, :, ch]
        cx = cv2.Sobel(c_u8, cv2.CV_32F, 1, 0, ksize=3)
        cy = cv2.Sobel(c_u8, cv2.CV_32F, 0, 1, ksize=3)
        cm = np.abs(cx) + np.abs(cy)
        cvals = cm[valid_mask > 0] if (valid_mask is not None and int((valid_mask > 0).sum()) > 64) else cm.ravel()
        c_med = float(np.median(cvals))
        clo = int(np.clip(c_med * 2.8 + 5.0, 7, 24))
        chi = int(np.clip(max(clo * 2.2, 16.0), 16, 52))
        e_ch = cv2.bitwise_or(e_ch, cv2.Canny(c_u8, clo, chi))

    edges = cv2.bitwise_or(e_l, e_ch)
    if valid_mask is not None:
        edges = cv2.bitwise_and(edges, valid_mask)
    return edges


def _strong_luma_canny(smooth_gray, valid_mask=None):
    """Tier-1 high-contrast crisp luminance Canny (brightness-invariant via gradient percentiles).
    Locks strictly onto sharp physical material edges with zero soft-shadow or chroma bleed."""
    gx = cv2.Sobel(smooth_gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(smooth_gray, cv2.CV_32F, 0, 1, ksize=3)
    mag = np.abs(gx) + np.abs(gy)
    vals = mag[valid_mask > 0] if (valid_mask is not None and int((valid_mask > 0).sum()) > 64) else mag.ravel()
    g_p90 = float(np.percentile(vals, 90.0))
    g_p96 = float(np.percentile(vals, 96.0))
    lo = int(np.clip(max(22.0, g_p90 * 0.55), 22, 58))
    hi = int(np.clip(max(lo * 2.2, g_p96 * 1.10, 52.0), 52, 145))
    edges = cv2.Canny(smooth_gray, lo, hi)
    if valid_mask is not None:
        edges = cv2.bitwise_and(edges, valid_mask)
    return edges


def _lab_chroma_edges(roi_rgb, valid_mask=None):
    """Tier-3 Lab a/b chromaticity edges (isoluminant warm-white on cool-white / pastel on paper)."""
    sm_rgb = cv2.bilateralFilter(roi_rgb, 5, 28, 5)
    lab = cv2.cvtColor(sm_rgb, cv2.COLOR_RGB2LAB)
    e_ch = np.zeros(roi_rgb.shape[:2], dtype=np.uint8)
    for ch in (1, 2):
        c_u8 = lab[:, :, ch]
        cx = cv2.Sobel(c_u8, cv2.CV_32F, 1, 0, ksize=3)
        cy = cv2.Sobel(c_u8, cv2.CV_32F, 0, 1, ksize=3)
        cm = np.abs(cx) + np.abs(cy)
        cvals = cm[valid_mask > 0] if (valid_mask is not None and int((valid_mask > 0).sum()) > 64) else cm.ravel()
        c_med = float(np.median(cvals))
        clo = int(np.clip(c_med * 2.8 + 5.0, 7, 24))
        chi = int(np.clip(max(clo * 2.2, 16.0), 16, 52))
        e_ch = cv2.bitwise_or(e_ch, cv2.Canny(c_u8, clo, chi))
    if valid_mask is not None:
        e_ch = cv2.bitwise_and(e_ch, valid_mask)
    return e_ch


def _extract_local_ring_substrate_mask(roi_rgb, tpl_alpha_u8, area_min_ratio=0.18, area_max_ratio=6.0):
    """Detector-2: Local inner-ring background mask (samples 1.08x..1.45x surround around artwork).
    Stays immune to outer ROI border splits when an item sits near the corner of a paper sheet or jig!"""
    h, w = roi_rgb.shape[:2]
    fg = (tpl_alpha_u8 > 32).astype(np.uint8)
    ys, xs = np.where(fg > 0)
    if len(xs) < 25:
        return None
    tcx, tcy = float(xs.mean()), float(ys.mean())
    art_area = float(len(xs))
    rx0, ry0, rx1, ry1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
    span = max(24.0, float(max(rx1 - rx0, ry1 - ry0)))
    r_in = int(np.clip(span * 0.14, 8, 36))
    r_out = int(np.clip(span * 0.42, 22, 92))
    ring = np.zeros((h, w), dtype=np.uint8)
    cv2.rectangle(ring, (max(0, rx0 - r_out), max(0, ry0 - r_out)), (min(w - 1, rx1 + r_out), min(h - 1, ry1 + r_out)), 255, -1)
    cv2.rectangle(ring, (max(0, rx0 - r_in), max(0, ry0 - r_in)), (min(w - 1, rx1 + r_in), min(h - 1, ry1 + r_in)), 0, -1)
    r_ys, r_xs = np.where(ring > 0)
    if len(r_xs) < 64:
        return None

    lab = cv2.cvtColor(roi_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    rpx = lab[r_ys, r_xs]
    # 3D Lab dominant mode inside local ring
    BIN = 14.0
    q = np.floor(rpx / BIN).astype(np.int32)
    u, cnts = np.unique(q, axis=0, return_counts=True)
    mp = {(int(row[0]), int(row[1]), int(row[2])): float(c) / float(len(rpx)) for row, c in zip(u, cnts)}
    best_k, best_f = None, -1.0
    for k in mp:
        k0, k1, k2 = k
        f = 0.0
        for d0 in (-1, 0, 1):
            for d1 in (-1, 0, 1):
                for d2 in (-1, 0, 1):
                    f += mp.get((k0 + d0, k1 + d1, k2 + d2), 0.0)
        if f > best_f:
            best_f, best_k = f, k
    if best_k is None or best_f < 0.45:
        return None
    top_c = np.array([(best_k[0] + 0.5) * BIN, (best_k[1] + 0.5) * BIN, (best_k[2] + 0.5) * BIN], dtype=np.float32)
    rd = np.hypot(np.abs(rpx[:, 0] - top_c[0]), np.hypot(rpx[:, 1] - top_c[1], rpx[:, 2] - top_c[2]) * 1.15)
    inl = rd <= 24.0
    if int(inl.sum()) < 48:
        return None
    bed_lab = np.median(rpx[inl], axis=0)
    bd_ref = np.hypot(np.abs(rpx[inl, 0] - bed_lab[0]), np.hypot(rpx[inl, 1] - bed_lab[1], rpx[inl, 2] - bed_lab[2]) * 1.15)
    bed_noise = float(np.clip(max(float(np.percentile(bd_ref, 75.0)), 1.4826 * float(np.median(bd_ref))), 3.0, 18.0))

    dist = np.hypot(np.abs(lab[:, :, 0] - bed_lab[0]), np.hypot(lab[:, :, 1] - bed_lab[1], lab[:, :, 2] - bed_lab[2]) * 1.15)
    p85_in = float(np.percentile(dist[fg > 0], 85.0))
    if p85_in < max(11.0, bed_noise * 2.0):
        return None
    p99 = max(1.0, float(np.percentile(dist, 99.2)))
    otsu_cap = min(p99, max(44.0, bed_noise * 3.2 + 12.0))
    norm_d = np.clip(dist / max(1.0, otsu_cap) * 255.0, 0, 255).astype(np.uint8)
    otsu_t, _ = cv2.threshold(norm_d, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    th_val = max(bed_noise * 2.1 + 4.5, (otsu_t / 255.0) * otsu_cap * 0.85)
    raw = (dist >= th_val).astype(np.uint8) * 255
    raw = cv2.morphologyEx(raw, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    raw = cv2.morphologyEx(raw, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))

    num, lbl, stats, cents = cv2.connectedComponentsWithStats(raw)
    roi_area = float(h * w)
    best_i, best_sc = -1, -1.0
    for i in range(1, num):
        area = float(stats[i, cv2.CC_STAT_AREA])
        if area / max(1.0, roi_area) > 0.75 or area < art_area * area_min_ratio or area > art_area * area_max_ratio:
            continue
        bx, by, bw, bh = int(stats[i, 0]), int(stats[i, 1]), int(stats[i, 2]), int(stats[i, 3])
        if int(bx <= 1) + int(by <= 1) + int(bx + bw >= w - 1) + int(by + bh >= h - 1) >= 1:
            continue
        comp = (lbl == i)
        ov = float(np.logical_and(comp, fg > 0).sum()) / max(1.0, min(area, art_area))
        cd = math.hypot(float(cents[i][0]) - tcx, float(cents[i][1]) - tcy) / max(1.0, math.sqrt(max(area, art_area)))
        if ov < 0.20 or cd > 0.60:
            continue
        sc = ov * 2.2 - cd * 0.7 - abs(math.log(max(0.15, area / art_area))) * 0.25
        if sc > best_sc:
            best_sc, best_i = sc, i
    if best_i < 0:
        return None
    sub = (lbl == best_i).astype(np.uint8) * 255
    cnts, _ = cv2.findContours(sub, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not cnts:
        return None
    out = np.zeros_like(sub)
    cv2.drawContours(out, [max(cnts, key=cv2.contourArea)], -1, 255, cv2.FILLED)
    return out


def _extract_edge_substrate_mask_from_edges(edges, fg, tcx, tcy, art_area):
    """Shared contour extractor from a given edge map (used by both Strong-Luma & Multi-Channel edge detectors)."""
    h, w = edges.shape[:2]
    raw_edge_support = cv2.dilate(edges, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    roi_area = float(h * w)
    best_cnt, best_sc = None, -1.0
    for ksz in (5, 7):
        closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ksz, ksz)))
        cnts, _ = cv2.findContours(closed, cv2.RETR_TREE, cv2.CHAIN_APPROX_NONE)
        for c in cnts:
            area = float(cv2.contourArea(c))
            roi_fill = area / max(1.0, roi_area)
            if roi_fill > 0.72 or area < art_area * 0.20 or area > art_area * 6.0:
                continue
            bx, by, bw, bh = cv2.boundingRect(c)
            if int(bx <= 1) + int(by <= 1) + int(bx + bw >= w - 1) + int(by + bh >= h - 1) >= 1:
                continue
            hull = cv2.convexHull(c)
            sol = area / max(1.0, float(cv2.contourArea(hull)))
            if sol < 0.56:
                continue
            pts_p = c.reshape(-1, 2)
            if len(pts_p) < 16:
                continue
            sup_ratio = float((raw_edge_support[pts_p[:, 1], pts_p[:, 0]] > 0).mean())
            if sup_ratio < 0.54:
                continue
            M = cv2.moments(c)
            if M["m00"] <= 1e-3:
                continue
            cx, cy = M["m10"] / M["m00"], M["m01"] / M["m00"]
            cd = math.hypot(cx - tcx, cy - tcy) / max(1.0, math.sqrt(max(area, art_area)))
            if cd > 0.55:
                continue
            mask_c = np.zeros((h, w), dtype=np.uint8)
            cv2.drawContours(mask_c, [c], -1, 255, cv2.FILLED)
            ov = float(np.logical_and(mask_c > 0, fg > 0).sum()) / max(1.0, min(area, art_area))
            if ov < 0.25:
                continue
            sc = ov * 2.0 + sol * 0.5 + sup_ratio * 0.6 - cd * 0.90 - abs(math.log(max(0.15, area / art_area))) * 0.35
            if sc > best_sc:
                best_sc = sc
                best_cnt = c
        if best_cnt is not None:
            break
    if best_cnt is None:
        return None
    out = np.zeros((h, w), dtype=np.uint8)
    cv2.drawContours(out, [best_cnt], -1, 255, cv2.FILLED)
    return out


def _extract_edge_substrate_mask(roi_rgb, tpl_alpha_u8, bed_rgb_prior=None, strong_only=False):
    """Edge contour extractor: strong_only=True runs crisp Tier-1 Luma (black-bed/high-contrast);
    strong_only=False runs brightness-invariant Multi-Channel (L + Lab a/b) for white-on-white & clear acrylic."""
    fg = (tpl_alpha_u8 > 32).astype(np.uint8)
    ys, xs = np.where(fg > 0)
    if len(xs) < 25:
        return None
    tcx, tcy = float(xs.mean()), float(ys.mean())
    art_area = float(len(xs))
    if strong_only:
        gray = cv2.cvtColor(roi_rgb, cv2.COLOR_RGB2GRAY)
        sm = cv2.bilateralFilter(cv2.medianBlur(gray, 3), 7, 36, 7)
        edges = _strong_luma_canny(sm)
    else:
        edges = _adaptive_edge_map(roi_rgb)
    return _extract_edge_substrate_mask_from_edges(edges, fg, tcx, tcy, art_area)


def _extract_poly_edge_angles(cnt, gray_f32=None):
    """Extract dominant straight physical edge orientations (deg in [0, 180)) and refined segments from a contour."""
    perim = float(cv2.arcLength(cnt, True))
    if perim < 24.0:
        return [], 0, 0.0
    approx = cv2.approxPolyDP(cnt, max(2.0, 0.018 * perim), True).reshape(-1, 2)
    n = len(approx)
    if n < 3:
        return [], n, 0.0
    edges = []
    straight_len = 0.0
    min_seg = max(14.0, perim * 0.07)
    for i in range(n):
        p1 = approx[i]
        p2 = approx[(i + 1) % n]
        x1, y1, x2, y2 = float(p1[0]), float(p1[1]), float(p2[0]), float(p2[1])
        ln = math.hypot(x2 - x1, y2 - y1)
        if ln < min_seg:
            continue
        if gray_f32 is not None and ln >= 22.0:
            ref = _refine_line_subpixel(gray_f32, x1, y1, x2, y2, n_samples=64, half_win=4)
            if ref is not None:
                rx1, ry1, rx2, ry2, _ = ref
                # Only accept refinement if it stayed close to rough polygon edge
                a0 = math.degrees(math.atan2(y2 - y1, x2 - x1)) % 180.0
                a1 = math.degrees(math.atan2(ry2 - ry1, rx2 - rx1)) % 180.0
                da = abs(a1 - a0)
                da = min(da, 180.0 - da)
                if da <= 5.0:
                    x1, y1, x2, y2 = rx1, ry1, rx2, ry2
        ang = math.degrees(math.atan2(y2 - y1, x2 - x1)) % 180.0
        edges.append((ang, ln, [round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)]))
        straight_len += ln
    return edges, n, straight_len / max(1.0, perim)


def _solve_minimal_edge_rotation(mat_edges, art_edges, max_deg=28.0):
    """Find minimal rigid rotation delta_deg (within [-max_deg, +max_deg]) aligning artwork straight sides
    with material straight sides. Resolves 60°/90°/45° polygon symmetry cleanly via minimal-rotation consensus."""
    if not mat_edges:
        return 0.0, 0.0
    if not art_edges:
        art_edges = [(0.0, 1.0, None), (90.0, 1.0, None)]
    cands = []
    total_mat_w = sum(e[1] for e in mat_edges)
    if total_mat_w <= 1e-3:
        return 0.0, 0.0
    for ma, ml, _ in mat_edges:
        best_d = None
        for aa, al, _ in art_edges:
            d = (ma - aa + 90.0) % 180.0 - 90.0
            if best_d is None or abs(d) < abs(best_d):
                best_d = d
        if best_d is not None and abs(best_d) <= max_deg:
            cands.append((best_d, ml))
    if not cands:
        return 0.0, 0.0
    # Mode consensus within ±2.5° window
    best_cluster_w = 0.0
    best_center = 0.0
    for d0, _ in cands:
        cw = sum(w for d, w in cands if abs(d - d0) <= 2.5)
        # Mild preference for smaller rotation when symmetric modes tie
        score = cw * (1.0 - 0.004 * abs(d0))
        if score > best_cluster_w:
            best_cluster_w = score
            best_center = d0
    inliers = [(d, w) for d, w in cands if abs(d - best_center) <= 2.5]
    w_sum = sum(w for _, w in inliers)
    conf = w_sum / max(1e-3, total_mat_w)
    if conf < 0.42:
        return 0.0, float(conf)
    delta = sum(d * w for d, w in inliers) / max(1e-6, w_sum)
    if abs(delta) < 0.05:
        delta = 0.0
    return float(delta), float(min(1.0, conf))


def _extract_chroma_substrate_mask(roi_rgb, tpl_alpha_u8, area_min_ratio=0.14, area_max_ratio=10.0):
    """Detector-5: Shading-immune pure Lab chromaticity (a/b) mask.
    LED overhead vignetting varies L by ±10 across white paper, while a/b stay flat within ±1.5!
    Cleanly isolates warm-white/ivory/beige/wood/pastel blanks even when L-shading or open Canny gaps break other detectors."""
    h, w = roi_rgb.shape[:2]
    fg = (tpl_alpha_u8 > 32).astype(np.uint8)
    ys, xs = np.where(fg > 0)
    if len(xs) < 25:
        return None
    tcx, tcy = float(xs.mean()), float(ys.mean())
    art_area = float(len(xs))
    roi_area = float(h * w)

    lab = cv2.cvtColor(cv2.bilateralFilter(roi_rgb, 7, 30, 7), cv2.COLOR_RGB2LAB).astype(np.float32)
    b = int(np.clip(int(min(h, w) * 0.06), 5, 22))
    bmask = np.zeros((h, w), dtype=bool)
    bmask[:b, :] = True; bmask[-b:, :] = True; bmask[:, :b] = True; bmask[:, -b:] = True
    ab_b = lab[bmask][:, 1:3]
    if len(ab_b) < 32:
        return None
    ab_med = np.median(ab_b, axis=0)
    dab_b = np.hypot(ab_b[:, 0] - ab_med[0], ab_b[:, 1] - ab_med[1])
    ab_noise = float(np.clip(max(float(np.percentile(dab_b, 75.0)), 1.4826 * float(np.median(dab_b))), 1.1, 6.0))
    dab = np.hypot(lab[:, :, 1] - ab_med[0], lab[:, :, 2] - ab_med[1])
    p85_in = float(np.percentile(dab[fg > 0], 85.0))
    th_ab = max(ab_noise * 2.5 + 1.8, 4.5)
    if p85_in < th_ab * 0.95:
        return None

    m_ab = (dab >= th_ab).astype(np.uint8) * 255
    m_ab = cv2.morphologyEx(m_ab, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    m_ab = cv2.morphologyEx(m_ab, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
    num, lbl, stats, cents = cv2.connectedComponentsWithStats(m_ab)
    best_i, best_sc = -1, -1.0
    for i in range(1, num):
        area = float(stats[i, cv2.CC_STAT_AREA])
        if area / max(1.0, roi_area) > 0.72 or area < art_area * area_min_ratio or area > art_area * area_max_ratio:
            continue
        bx, by, bw, bh = int(stats[i, 0]), int(stats[i, 1]), int(stats[i, 2]), int(stats[i, 3])
        if int(bx <= 1) + int(by <= 1) + int(bx + bw >= w - 1) + int(by + bh >= h - 1) >= 1:
            continue
        comp = (lbl == i)
        ov = float(np.logical_and(comp, fg > 0).sum()) / max(1.0, min(area, art_area))
        cd = math.hypot(float(cents[i][0]) - tcx, float(cents[i][1]) - tcy) / max(1.0, math.sqrt(max(area, art_area)))
        if ov < 0.25 or cd > 0.58:
            continue
        sc = ov * 2.1 - cd * 0.75 - abs(math.log(max(0.15, area / art_area))) * 0.25
        if sc > best_sc:
            best_sc, best_i = sc, i
    if best_i < 0:
        return None
    sub = (lbl == best_i).astype(np.uint8) * 255
    cnts, _ = cv2.findContours(sub, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not cnts:
        return None
    out = np.zeros_like(sub)
    cv2.drawContours(out, [max(cnts, key=cv2.contourArea)], -1, 255, cv2.FILLED)
    return out


def _analyze_substrate_geometry(roi_rgb, alpha, area_min_ratio=0.10, area_max_ratio=14.0, bed_rgb_prior=None, detect_mode="auto"):
    """Multi-Strategy Ensemble Substrate Analyzer (5 complementary detectors + manual mode override!):
    - detect_mode='auto': runs all 5 detectors (color, color_ring, chroma, edge_strong, edge_multich) and picks best!
    - detect_mode='color': color + color_ring (solid/two-tone/black-bed/uniform paper)
    - detect_mode='edge': edge_strong + edge_multich (acrylic/metallic/white-on-white/dark-on-dark rims)
    - detect_mode='chroma': chroma (shading-immune Lab a/b for warm-white/ivory/wood/pastel on white paper)"""
    h, w = roi_rgb.shape[:2]
    fg = (alpha > 32).astype(np.uint8)
    ys_f, xs_f = np.where(fg > 0)
    if len(xs_f) < 20:
        return None
    tcx, tcy = float(xs_f.mean()), float(ys_f.mean())
    art_area = float(len(xs_f))
    roi_area = float(h * w)
    mode = str(detect_mode or "auto").strip().lower()

    # Compute raw edge map once for objective perimeter-edge support scoring across ALL detectors!
    gray_ref = cv2.cvtColor(roi_rgb, cv2.COLOR_RGB2GRAY)
    sm_ref = cv2.bilateralFilter(cv2.medianBlur(gray_ref, 3), 7, 36, 7)
    strong_sup = cv2.dilate(_strong_luma_canny(sm_ref), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    multi_sup = cv2.dilate(_adaptive_edge_map(roi_rgb), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))

    raw_cands = []
    if mode in ("auto", "color"):
        raw_cands.append(("color",      0.16, _extract_solid_substrate_mask(roi_rgb, alpha, area_min_ratio=area_min_ratio, area_max_ratio=area_max_ratio, bed_rgb_prior=bed_rgb_prior)))
        raw_cands.append(("color_ring", 0.14, _extract_local_ring_substrate_mask(roi_rgb, alpha, area_min_ratio=area_min_ratio, area_max_ratio=area_max_ratio)))
    if mode in ("auto", "chroma"):
        raw_cands.append(("chroma",     0.13, _extract_chroma_substrate_mask(roi_rgb, alpha, area_min_ratio=area_min_ratio, area_max_ratio=area_max_ratio)))
    if mode in ("auto", "edge"):
        raw_cands.append(("edge_strong",  0.12, _extract_edge_substrate_mask(roi_rgb, alpha, bed_rgb_prior=bed_rgb_prior, strong_only=True)))
        raw_cands.append(("edge_multich", 0.09, _extract_edge_substrate_mask(roi_rgb, alpha, bed_rgb_prior=bed_rgb_prior, strong_only=False)))

    scored = []
    for name, bonus, m in raw_cands:
        if m is None:
            continue
        cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        if not cnts:
            continue
        c = max(cnts, key=cv2.contourArea)
        area = float(cv2.contourArea(c))
        if area < 64.0 or (area / max(1.0, roi_area)) > 0.76:
            continue
        hull_a = max(1.0, float(cv2.contourArea(cv2.convexHull(c))))
        sol = area / hull_a
        pts = c.reshape(-1, 2)
        sup_s = float((strong_sup[pts[:, 1], pts[:, 0]] > 0).mean())
        sup_m = float((multi_sup[pts[:, 1], pts[:, 0]] > 0).mean())
        Mm = cv2.moments(c)
        if Mm["m00"] <= 1e-3:
            continue
        cx, cy = float(Mm["m10"] / Mm["m00"]), float(Mm["m01"] / Mm["m00"])
        cd = math.hypot(cx - tcx, cy - tcy) / max(1.0, math.sqrt(max(area, art_area)))
        ov = float(np.logical_and(m > 0, fg > 0).sum()) / max(1.0, min(area, art_area))
        if ov < 0.20:
            continue
        (_, _), (rw_c, rh_c), _ = cv2.minAreaRect(c)
        rect_r = area / max(1.0, float(rw_c * rh_c))
        # Penalty if concave ragged streak while clean convex candidates exist
        sol_pen = -0.65 if sol < 0.76 else 0.0
        sc = ov * 1.9 + sol * 0.75 + sup_s * 0.45 + sup_m * 0.35 - cd * 0.75 - abs(math.log(max(0.15, area / art_area))) * 0.28 + bonus + sol_pen
        scored.append({"name": name, "mask": m, "area": area, "sol": sol, "rect": rect_r, "score": sc})

    if not scored:
        return None
    scored.sort(key=lambda x: x["score"], reverse=True)
    win = scored[0]
    # Two-tone / partial-blob enclosing guard: if another clean convex/rectangular candidate encloses >=75% of winner
    # and is 1.25x..2.75x larger (e.g. full two-tone tile vs its black half), prefer the full enclosing contour!
    for alt in scored[1:]:
        if alt["sol"] >= 0.88 and alt["rect"] >= 0.78 and (alt["area"] / max(1.0, roi_area)) <= 0.65:
            if 1.25 * win["area"] <= alt["area"] <= 2.75 * win["area"]:
                inter = float(np.logical_and(win["mask"] > 0, alt["mask"] > 0).sum())
                if (inter / max(1.0, win["area"])) >= 0.75:
                    win = alt
                    break
    sub = win["mask"]
    src_kind = win["name"]
    cnts, _ = cv2.findContours(sub, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not cnts:
        return None
    cnt = max(cnts, key=cv2.contourArea)
    area = float(cv2.contourArea(cnt))
    perim = float(cv2.arcLength(cnt, True))
    if area < 64.0 or perim < 16.0:
        return None
    hull_a = max(1.0, float(cv2.contourArea(cv2.convexHull(cnt))))
    solidity = area / hull_a

    M = cv2.moments(cnt)
    mx = float(M["m10"] / M["m00"]) if M["m00"] > 1e-3 else w * 0.5
    my = float(M["m01"] / M["m00"]) if M["m00"] > 1e-3 else h * 0.5

    (rcx, rcy), (rw_m, rh_m), rangle = cv2.minAreaRect(cnt)
    if rangle < -45.0:
        rangle += 90.0
        rw_m, rh_m = rh_m, rw_m
    elif rangle > 45.0:
        rangle -= 90.0
        rw_m, rh_m = rh_m, rw_m

    circ = 4.0 * math.pi * area / max(1.0, perim * perim)
    aspect = min(rw_m, rh_m) / max(1.0, max(rw_m, rh_m))
    rect_ratio = area / max(1.0, rw_m * rh_m)
    gray_f32 = cv2.GaussianBlur(cv2.cvtColor(roi_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32), (0, 0), 1.0)
    mat_edges, n_poly_verts, straight_cov = _extract_poly_edge_angles(cnt, gray_f32=gray_f32)

    # Extract artwork straight sides (for polygon/rect edge matching) without forcing material == artwork shape!
    art_edges = []
    fg_u8 = (alpha > 32).astype(np.uint8) * 255
    art_area = float((fg_u8 > 0).sum())
    a_cnts, _ = cv2.findContours(fg_u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if a_cnts:
        ac = max(a_cnts, key=cv2.contourArea)
        ae, _, a_cov = _extract_poly_edge_angles(ac, gray_f32=None)
        if a_cov >= 0.55:
            art_edges = ae

    (ccx, ccy), radius = cv2.minEnclosingCircle(cnt)
    # Distinguish smooth circles/ellipses from regular polygons (hexagons/octagons) via fine vertex count + ellipse radial RMS!
    fine_verts = len(cv2.approxPolyDP(cnt, max(1.0, 0.0055 * perim), True))
    pts_c = cnt.reshape(-1, 2).astype(np.float32)
    radial_dists = np.hypot(pts_c[:, 0] - mx, pts_c[:, 1] - my)
    radial_cv = float(radial_dists.std() / max(1.0, radial_dists.mean()))
    ellipse_cv = 1.0
    fit_el = None
    if len(cnt) >= 12:
        try:
            fit_el = cv2.fitEllipse(cnt)
            (ecx0, ecy0), (ew0, eh0), eang0 = fit_el
            if ew0 > 8.0 and eh0 > 8.0:
                th = math.radians(eang0)
                ct, st = math.cos(th), math.sin(th)
                dx_e = pts_c[:, 0] - ecx0
                dy_e = pts_c[:, 1] - ecy0
                u_e = (dx_e * ct + dy_e * st) / (0.5 * ew0)
                v_e = (-dx_e * st + dy_e * ct) / (0.5 * eh0)
                r_e = np.hypot(u_e, v_e)
                ellipse_cv = float(r_e.std())
        except Exception:
            fit_el = None

    is_circle = bool(circ >= 0.85 and aspect >= 0.89 and radial_cv < 0.020 and fine_verts >= 11)
    is_ellipse = bool((not is_circle) and fit_el is not None and circ >= 0.78 and aspect < 0.89 and ellipse_cv < 0.022 and fine_verts >= 11)
    n_sides = len(mat_edges)
    ang_conf = 0.0

    if is_circle:
        cx, cy = 0.5 * (mx + float(ccx)), 0.5 * (my + float(ccy))
        delta_angle = 0.0
        shape_kind = "circle"
        mat_w = mat_h = float(radius) * 2.0
        ang_conf = 1.0
    elif is_ellipse:
        (ecx, ecy), (ew, eh), eang = fit_el
        cx, cy = 0.6 * mx + 0.4 * float(ecx), 0.6 * my + 0.4 * float(ecy)
        # Minimal rotation aligning ellipse principal axis with 0°/90°
        d_el = ((eang + 45.0) % 90.0) - 45.0
        delta_angle = 0.0 if (abs(d_el) < 0.25 or abs(d_el) > 32.0) else float(d_el)
        shape_kind = "ellipse"
        mat_w, mat_h = float(max(ew, eh)), float(min(ew, eh))
        ang_conf = 0.85
    elif n_sides == 4 and rect_ratio >= 0.78 and straight_cov >= 0.68:
        cx, cy = 0.65 * mx + 0.35 * float(rcx), 0.65 * my + 0.35 * float(rcy)
        delta_angle, ang_conf = _solve_minimal_edge_rotation(mat_edges, art_edges, max_deg=30.0)
        if ang_conf < 0.45 and abs(rangle) <= 32.0:
            delta_angle = 0.0 if abs(rangle) < 0.25 else float(rangle)
            ang_conf = 0.75
        shape_kind = "rect"
        mat_w, mat_h = float(rw_m), float(rh_m)
    elif 3 <= n_sides <= 10 and straight_cov >= 0.65:
        cx, cy = mx, my
        delta_angle, ang_conf = _solve_minimal_edge_rotation(mat_edges, art_edges, max_deg=28.0)
        shape_kind = "polygon"
        mat_w, mat_h = float(rw_m), float(rh_m)
    else:
        cx, cy = 0.65 * mx + 0.35 * float(rcx), 0.65 * my + 0.35 * float(rcy)
        delta_angle = 0.0
        if mat_edges and straight_cov >= 0.45:
            delta_angle, ang_conf = _solve_minimal_edge_rotation(mat_edges, art_edges, max_deg=20.0)
        shape_kind = "irregular"
        mat_w, mat_h = float(rw_m), float(rh_m)

    approx = cv2.approxPolyDP(cnt, max(1.2, 0.0045 * perim), True).reshape(-1, 2)
    poly = [[round(float(p[0]), 2), round(float(p[1]), 2)] for p in approx]
    pts = cnt.reshape(-1, 2).astype(np.float32)
    dists = np.hypot(pts[:, 0] - cx, pts[:, 1] - cy)
    r_max = float(np.percentile(dists, 99.0))
    r_min = float(np.percentile(dists, 5.0))

    # Measure current overlap IoU between artwork alpha and substrate mask (for contour telemetry)
    inter = float(np.logical_and(sub > 0, fg_u8 > 0).sum())
    union = float(np.logical_or(sub > 0, fg_u8 > 0).sum()) + 1e-5
    iou = inter / union
    area_ratio = area / max(1.0, art_area)

    return {
        "sub": sub,
        "source": src_kind,
        "shape": shape_kind,
        "nSides": n_sides,
        "isCircle": is_circle,
        "cx": cx,
        "cy": cy,
        "deltaAngle": delta_angle,
        "angleConf": ang_conf,
        "matW": mat_w,
        "matH": mat_h,
        "rMax": r_max,
        "rMin": r_min,
        "poly": poly,
        "edges": mat_edges,
        "matEdges": [e[2] for e in mat_edges],
        "iou": iou,
        "areaRatio": area_ratio,
        "straightCov": straight_cov,
        "straightRatio": straight_cov,
        "solidity": solidity,
        "roiFill": area / max(1.0, float(h * w)),
    }


def handle_center_align(req):
    """Detect high-contrast closed material contour's true geometric center (PURE TRANSLATION ONLY, 0° rotation, 100% scale)."""
    t0 = time.perf_counter()
    roi_rgba, _ = decode_image(req["roi"])
    tpl_rgba, _ = decode_image(req["template"])
    bed_rgb_prior = req.get("bedRgb")
    roi_rgb = roi_rgba[:, :, :3]
    h, w = roi_rgb.shape[:2]
    if tpl_rgba.shape[:2] != (h, w):
        tpl_rgba = cv2.resize(tpl_rgba, (w, h), interpolation=cv2.INTER_AREA)
    alpha = tpl_rgba[:, :, 3]
    ys, xs = np.where(alpha > 32)
    if len(xs) < 20:
        return {"ok": False, "canApply": False, "rejected": True, "error": "图案有效像素不足"}
    tcx, tcy = float(xs.mean()), float(ys.mean())

    detect_mode = str(req.get("detectMode") or "auto").strip().lower()
    geo = _analyze_substrate_geometry(roi_rgb, alpha, area_min_ratio=0.10, area_max_ratio=14.0, bed_rgb_prior=bed_rgb_prior, detect_mode=detect_mode)
    if geo is None:
        return {
            "ok": False,
            "canApply": False,
            "rejected": True,
            "error": "未检测到清晰闭合外框，可切换上方「识别方式」（色差/轮廓边/色温）或直接拖①②锚点磁吸",
            "elapsedMs": int((time.perf_counter() - t0) * 1000),
        }
    if geo.get("roiFill", 0.0) > 0.78:
        return {
            "ok": False,
            "canApply": False,
            "rejected": True,
            "error": "轮廓过大或触及边缘（可能识别到外围纸张/治具），请改用锚点磁吸对位",
            "elapsedMs": int((time.perf_counter() - t0) * 1000),
        }
    if geo.get("solidity", 1.0) < 0.76:
        return {
            "ok": False,
            "canApply": False,
            "rejected": True,
            "error": "检测到凹形/异形件（如L型件/钳子），几何质心不唯一，请直接拖①②锚点磁吸对位",
            "elapsedMs": int((time.perf_counter() - t0) * 1000),
        }

    # P0: 居中仅负责平移定心（deltaAngle 恒为 0.0），绝不擅自掰动斜放件的角度！
    return {
        "ok": True,
        "canApply": True,
        "source": geo["source"],
        "shape": geo["shape"],
        "nSides": geo["nSides"],
        "isCircle": geo["isCircle"],
        "cx": round(geo["cx"], 2),
        "cy": round(geo["cy"], 2),
        "dx": round(geo["cx"] - tcx, 2),
        "dy": round(geo["cy"] - tcy, 2),
        "deltaAngle": 0.0,
        "angleConf": 0.0,
        "matW": round(geo["matW"], 2),
        "matH": round(geo["matH"], 2),
        "rMax": round(geo["rMax"], 2),
        "rMin": round(geo["rMin"], 2),
        "poly": geo["poly"],
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


def _project_similarity(M, cx, cy, lock_scale=False):
    """Exact Frobenius-closest 4-DOF Similarity (or 3-DOF Euclidean) matrix preserving center mapping (cx, cy).
    Guarantees aspect_err == 0.00000 and skew == 0.000 deg so UV artwork is never sheared or squashed!"""
    m00, m01, tx = float(M[0, 0]), float(M[0, 1]), float(M[0, 2])
    m10, m11, ty = float(M[1, 0]), float(M[1, 1]), float(M[1, 2])
    pcx = m00 * cx + m01 * cy + tx
    pcy = m10 * cx + m11 * cy + ty
    a = 0.5 * (m00 + m11)
    b = 0.5 * (m10 - m01)
    sc = math.hypot(a, b)
    if sc < 1e-6:
        return np.array([[1.0, 0.0, pcx - cx], [0.0, 1.0, pcy - cy]], dtype=np.float32)
    if lock_scale:
        a /= sc
        b /= sc
    ntx = pcx - (a * cx - b * cy)
    nty = pcy - (b * cx + a * cy)
    return np.array([[a, -b, ntx], [b, a, nty]], dtype=np.float32)


def _align_to_solid_mask(tpl_alpha_u8, sub_mask, lock_scale=False):
    h, w = sub_mask.shape[:2]
    fg = (tpl_alpha_u8 > 32).astype(np.uint8) * 255
    ys1, xs1 = np.where(fg > 0)
    ys2, xs2 = np.where(sub_mask > 0)
    if len(xs1) < 25 or len(xs2) < 25:
        return None, 0.0
    cx1, cy1 = float(xs1.mean()), float(ys1.mean())
    cx2, cy2 = float(xs2.mean()), float(ys2.mean())
    init_sc = 1.0 if lock_scale else float(np.clip(math.sqrt(len(xs2) / float(len(xs1))), 0.78, 1.28))

    ds = min(1.0, 180.0 / float(max(h, w)))
    dw, dh = max(32, int(round(w * ds))), max(32, int(round(h * ds)))
    fg_s = (cv2.resize(fg, (dw, dh), interpolation=cv2.INTER_AREA) > 127).astype(np.uint8)
    sb_s = (cv2.resize(sub_mask, (dw, dh), interpolation=cv2.INTER_AREA) > 127).astype(np.uint8)
    best = (-1.0, 0.0, init_sc)
    scales = [1.0] if lock_scale else [init_sc * 0.96, init_sc, init_sc * 1.04]
    for ang in range(-18, 19, 2):
        rad = math.radians(ang)
        for sc in scales:
            ca, sa = math.cos(rad) * sc, math.sin(rad) * sc
            M = np.array([
                [ca, -sa, cx2 * ds - (ca * cx1 * ds - sa * cy1 * ds)],
                [sa,  ca, cy2 * ds - (sa * cx1 * ds + ca * cy1 * ds)],
            ], dtype=np.float32)
            wf = cv2.warpAffine(fg_s, M, (dw, dh), flags=cv2.INTER_NEAREST, borderValue=0)
            inter = float(np.logical_and(wf > 0, sb_s > 0).sum())
            union = float(np.logical_or(wf > 0, sb_s > 0).sum()) + 1e-5
            iou = inter / union
            if iou > best[0]:
                best = (iou, float(ang), float(sc))

    iou0, ang0, sc0 = best
    rad = math.radians(ang0)
    ca, sa = math.cos(rad) * sc0, math.sin(rad) * sc0
    M_best = np.array([
        [ca, -sa, cx2 - (ca * cx1 - sa * cy1)],
        [sa,  ca, cy2 - (sa * cx1 + ca * cy1)],
    ], dtype=np.float32)

    try:
        t_blur = cv2.GaussianBlur(fg.astype(np.float32) / 255.0, (7, 7), 1.8)
        s_blur = cv2.GaussianBlur(sub_mask.astype(np.float32) / 255.0, (7, 7), 1.8)
        motion = cv2.MOTION_EUCLIDEAN if lock_scale else cv2.MOTION_AFFINE
        crit = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 70, 5e-5)
        _, M_ecc = cv2.findTransformECC(t_blur, s_blur, M_best.copy(), motion, crit, None, 5)
        M_sim = _project_similarity(M_ecc, cx1, cy1, lock_scale=lock_scale)
        sc_sim = math.hypot(float(M_sim[0, 0]), float(M_sim[1, 0]))
        if 0.78 <= sc_sim <= 1.28:
            wf = cv2.warpAffine(fg, M_sim, (w, h), flags=cv2.INTER_NEAREST, borderValue=0)
            iou_e = float(np.logical_and(wf > 0, sub_mask > 0).sum()) / (float(np.logical_or(wf > 0, sub_mask > 0).sum()) + 1e-5)
            if iou_e >= iou0 - 0.004:
                M_best = M_sim
                iou0 = max(iou0, iou_e)
    except Exception:
        pass
    return M_best, float(iou0)


def handle_smart_edge(req):
    """3D-print adaptive edge processing: full_wrap (0 white gap) or even_margin (uniform border) at lossless full res."""
    t0 = time.perf_counter()
    full_rgba, _ = decode_image(req["fullImage"])
    roi_rgba, _ = decode_image(req["roi"])
    tpl_rgba, _ = decode_image(req["template"])
    edge_mode = str(req.get("edgeMode") or "full_wrap")
    margin_mm = float(req.get("marginMm", 0.15))
    px_per_mm_full = max(0.5, float(req.get("pxPerMmFull", 12.0)))
    pad_x = max(0, min(256, int(req.get("padX", 0))))
    pad_y = max(0, min(256, int(req.get("padY", 0))))
    # Normalized ROI box corresponding to the expanded full canvas inside roi image: [rx0, ry0, rx1, ry1]
    roi_box = req.get("roiBox")

    nat_h, nat_w = full_rgba.shape[:2]
    out_w, out_h = nat_w + pad_x * 2, nat_h + pad_y * 2
    canvas = np.zeros((out_h, out_w, 4), dtype=np.uint8)
    canvas[pad_y:pad_y + nat_h, pad_x:pad_x + nat_w] = full_rgba

    art_alpha = canvas[:, :, 3]
    art_bin = (art_alpha > 24).astype(np.uint8) * 255
    margin_px = max(0, min(180, int(round(margin_mm * px_per_mm_full))))
    max_grow_px = max(margin_px + 4, min(220, int(round(max(1.8, margin_mm + 1.3) * px_per_mm_full))))

    # Extract physical substrate mask from camera ROI & map onto expanded full-res canvas
    sub_mask_roi = _extract_solid_substrate_mask(roi_rgba[:, :, :3], tpl_rgba[:, :, 3], bed_rgb_prior=req.get("bedRgb"))
    sub_found = sub_mask_roi is not None
    if sub_found and roi_box and len(roi_box) == 4:
        rh, rw = sub_mask_roi.shape[:2]
        rx0, ry0, rx1, ry1 = [float(v) for v in roi_box]
        # Map canvas pixel (x, y) -> ROI pixel (rx0 + x/out_w*(rx1-rx0), ry0 + y/out_h*(ry1-ry0))
        sx_r = (rx1 - rx0) / max(1.0, float(out_w))
        sy_r = (ry1 - ry0) / max(1.0, float(out_h))
        M_c2r = np.array([[sx_r, 0.0, rx0], [0.0, sy_r, ry0]], dtype=np.float32)
        sub_full = cv2.warpAffine(
            sub_mask_roi, M_c2r, (out_w, out_h),
            flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderValue=0
        )
        # Smooth camera staircasing into buttery physical curve
        k_s = max(3, int(round(px_per_mm_full * 0.12)) | 1)
        sub_full = cv2.GaussianBlur(sub_full, (k_s, k_s), 0)
        sub_bin = (sub_full > 127).astype(np.uint8) * 255
    else:
        sub_found = False
        sub_bin = art_bin.copy()

    k_m = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(1, margin_px * 2 + 1), max(1, margin_px * 2 + 1)))
    if edge_mode == "even_margin":
        target_bin = cv2.erode(sub_bin, k_m) if margin_px > 0 else sub_bin.copy()
        if int((target_bin > 0).sum()) < int((art_bin > 0).sum()) * 0.25:
            # Safety guard: margin too large for tiny artwork
            target_bin = cv2.erode(art_bin, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    else:
        sub_over = cv2.dilate(sub_bin, k_m) if margin_px > 0 else sub_bin.copy()
        k_cap = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(3, max_grow_px * 2 + 1), max(3, max_grow_px * 2 + 1)))
        allowed = cv2.dilate(art_bin, k_cap)
        target_bin = cv2.bitwise_or(art_bin, cv2.bitwise_and(sub_over, allowed))

    # Pure non-fringed nearest-opaque-pixel color extrusion (erode 1px inside opaque body so zero gray AA halo!)
    opaque_core = (art_alpha > 180).astype(np.uint8) * 255
    core_eroded = cv2.erode(opaque_core, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    if int((core_eroded > 0).sum()) < 25:
        core_eroded = (art_alpha > 64).astype(np.uint8) * 255
    inv_core = (core_eroded == 0).astype(np.uint8)
    _, labels = cv2.distanceTransformWithLabels(inv_core, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    src_ys, src_xs = np.where(inv_core == 0)
    out = canvas.copy()
    if len(src_xs) > 0:
        lbl_idx = np.clip(labels - 1, 0, len(src_xs) - 1)
        ext_rgb = canvas[src_ys[lbl_idx], src_xs[lbl_idx], :3]
        ext_smooth = cv2.GaussianBlur(ext_rgb, (5, 5), 1.0)
        # Only fill newly extruded gap pixels; leave 100% of original interior art pixels bit-for-bit untouched!
        gap = np.logical_and(target_bin > 0, art_alpha <= 180)
        out[:, :, :3] = np.where(gap[:, :, None], ext_smooth, canvas[:, :, :3])

    aa_alpha = cv2.GaussianBlur(target_bin.astype(np.float32), (3, 3), 0.7)
    if edge_mode == "even_margin":
        out[:, :, 3] = np.clip(aa_alpha, 0, 255).astype(np.uint8)
    else:
        out[:, :, 3] = np.maximum(art_alpha, np.clip(aa_alpha, 0, 255).astype(np.uint8))

    gap_px = int(np.logical_and(target_bin > 0, art_bin == 0).sum())
    art_px = max(1, int((art_bin > 0).sum()))
    return {
        "ok": True,
        "image": encode_png(out),
        "width": out_w,
        "height": out_h,
        "subFound": sub_found,
        "edgeMode": edge_mode,
        "marginMm": round(margin_mm, 3),
        "addedPct": round(gap_px / float(art_px) * 100.0, 2),
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


def _build_norm_grad(gray_u8):
    blur = cv2.GaussianBlur(gray_u8, (3, 3), 0.8)
    gx = cv2.Sobel(blur, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(blur, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
    p99 = float(np.percentile(mag, 99.0)) + 1e-5
    return np.clip(mag / p99, 0.0, 1.0).astype(np.float32)


def _masked_ncc(a, b, mask_f):
    w = float(mask_f.sum())
    if w < 16.0:
        return -1.0
    ma = float((a * mask_f).sum()) / w
    mb = float((b * mask_f).sum()) / w
    da = (a - ma) * mask_f
    db = (b - mb) * mask_f
    denom = math.sqrt(float((da * da).sum()) * float((db * db).sum())) + 1e-8
    return float((da * db).sum()) / denom


def _warp_align_score(M, tpl_grad, tpl_eq, roi_grad, roi_eq, mask_f, w_eq=0.35):
    h, w = roi_grad.shape[:2]
    wtg = cv2.warpAffine(tpl_grad, M, (w, h), flags=cv2.INTER_LINEAR, borderValue=0)
    wmk = cv2.warpAffine(mask_f, M, (w, h), flags=cv2.INTER_NEAREST, borderValue=0)
    if float(wmk.sum()) < float(mask_f.sum()) * 0.45:
        return -1.0
    s_g = _masked_ncc(wtg, roi_grad, wmk)
    if w_eq > 0.0:
        wte = cv2.warpAffine(tpl_eq, M, (w, h), flags=cv2.INTER_LINEAR, borderValue=0)
        s_e = _masked_ncc(wte, roi_eq, wmk)
        return (1.0 - w_eq) * s_g + w_eq * s_e
    return s_g


def handle_auto_align(req):
    t0 = time.perf_counter()
    tpl_rgba, _ = decode_image(req["template"])
    roi_rgba, _ = decode_image(req["roi"])
    lock_scale = bool(req.get("lockScale", False))

    roi_rgb = roi_rgba[:, :, :3]
    h, w = roi_rgb.shape[:2]
    if tpl_rgba.shape[:2] != (h, w):
        tpl_rgba = cv2.resize(tpl_rgba, (w, h), interpolation=cv2.INTER_AREA)
    alpha = tpl_rgba[:, :, 3]
    fg_u8 = (alpha >= 128).astype(np.uint8) * 255
    ys, xs = np.where(fg_u8 > 0)
    if len(xs) < 25:
        fg_u8 = (alpha > 32).astype(np.uint8) * 255
        ys, xs = np.where(fg_u8 > 0)
    if len(xs) < 25:
        return {"ok": False, "error": "图案有效像素不足"}
    tx0, tx1 = int(xs.min()), int(xs.max())
    ty0, ty1 = int(ys.min()), int(ys.max())
    tw, th = max(8, tx1 - tx0 + 1), max(8, ty1 - ty0 + 1)
    tcx, tcy = (tx0 + tx1) * 0.5, (ty0 + ty1) * 0.5

    tpl_gray = cv2.cvtColor(tpl_rgba[:, :, :3], cv2.COLOR_RGB2GRAY)
    roi_gray = cv2.cvtColor(roi_rgb, cv2.COLOR_RGB2GRAY)
    bg_med = int(np.median(roi_gray))
    af = alpha.astype(np.float32) / 255.0
    # True sub-pixel alpha compositing onto bed median (avoids +0.4px outward silhouette bias from hard alpha>32!)
    tpl_comp = np.clip(tpl_gray.astype(np.float32) * af + float(bg_med) * (1.0 - af), 0.0, 255.0).astype(np.uint8)
    clahe = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8))
    # Run CLAHE on background-composited template so transparent (0,0,0) margins never create artificial dark border halos!
    tpl_eq = clahe.apply(tpl_comp).astype(np.float32) / 255.0
    roi_eq = clahe.apply(roi_gray).astype(np.float32) / 255.0

    k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    fg_dil = cv2.dilate(fg_u8, k_dil, iterations=1)
    fg_dil_f = (fg_dil > 0).astype(np.float32)
    fg_f = (fg_u8 > 0).astype(np.float32)

    tpl_grad = _build_norm_grad(tpl_comp) * fg_dil_f
    roi_grad = _build_norm_grad(roi_gray)

    # Exact continuous sub-pixel alpha gradient (0.000px bias on anti-aliased PNGs, unlike binary alpha>32!)
    sil_edge = _build_norm_grad(alpha)

    max_shift = max(tw, th) * 0.48
    M_best = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], dtype=np.float32)
    method = "init"
    inliers = 0
    used_texture = False

    # Stage 1: Deterministic SIFT + RANSAC Similarity + Exact All-Inlier Least-Squares Refit
    try:
        cv2.setRNGSeed(42)
        sift_sc = min(1.0, 680.0 / float(max(w, h)))
        sw, sh_s = max(64, int(round(w * sift_sc))), max(64, int(round(h * sift_sc)))
        sift = cv2.SIFT_create(nfeatures=1400)
        tpl_eq_u8 = (tpl_eq * 255).astype(np.uint8)
        roi_eq_u8 = (roi_eq * 255).astype(np.uint8)
        if sift_sc < 0.99:
            t_sift = cv2.resize(tpl_eq_u8, (sw, sh_s), interpolation=cv2.INTER_AREA)
            r_sift = cv2.resize(roi_eq_u8, (sw, sh_s), interpolation=cv2.INTER_AREA)
            m_sift = (cv2.resize(fg_u8, (sw, sh_s), interpolation=cv2.INTER_NEAREST) > 127).astype(np.uint8) * 255
        else:
            t_sift, r_sift, m_sift = tpl_eq_u8, roi_eq_u8, fg_u8
        kp1, des1 = sift.detectAndCompute(t_sift, m_sift)
        kp2, des2 = sift.detectAndCompute(r_sift, None)
        if des1 is not None and des2 is not None and len(kp1) >= 8 and len(kp2) >= 8:
            bf = cv2.BFMatcher(cv2.NORM_L2)
            matches = bf.knnMatch(des1, des2, k=2)
            good = []
            inv_s = 1.0 / sift_sc
            for pair in matches:
                if len(pair) == 2 and pair[0].distance < 0.78 * pair[1].distance:
                    p1 = (kp1[pair[0].queryIdx].pt[0] * inv_s, kp1[pair[0].queryIdx].pt[1] * inv_s)
                    p2 = (kp2[pair[0].trainIdx].pt[0] * inv_s, kp2[pair[0].trainIdx].pt[1] * inv_s)
                    good.append((p1, p2))
            if len(good) >= 6:
                src = np.float32([g[0] for g in good]).reshape(-1, 1, 2)
                dst = np.float32([g[1] for g in good]).reshape(-1, 1, 2)
                M_est, inl = cv2.estimateAffinePartial2D(
                    src, dst, method=cv2.RANSAC, ransacReprojThreshold=3.2, maxIters=2000, confidence=0.995
                )
                if M_est is not None and inl is not None:
                    n_inl = int(inl.sum())
                    inl_ratio = float(n_inl) / max(1.0, float(len(good)))
                    # Strict SIFT geometric verification (inlier count, ratio, spatial spread, non-collinearity, rigid Procrustes fit!)
                    if n_inl >= 10 and inl_ratio >= 0.30:
                        sel = inl.reshape(-1) > 0
                        sp = src.reshape(-1, 2)[sel].astype(np.float64)
                        dp = dst.reshape(-1, 2)[sel].astype(np.float64)
                        # Check inlier spatial spread against active artwork bbox (prevents clustered single-corner false positives)
                        art_w_eff = max(1.0, float(tx1 - tx0))
                        art_h_eff = max(1.0, float(ty1 - ty0))
                        sp_span_x = float(sp[:, 0].max() - sp[:, 0].min()) / art_w_eff
                        sp_span_y = float(sp[:, 1].max() - sp[:, 1].min()) / art_h_eff
                        ms, md = sp.mean(axis=0), dp.mean(axis=0)
                        ds_p, dd_p = sp - ms, dp - md
                        cov = (ds_p.T @ ds_p) / max(1.0, float(len(sp)))
                        eigs = np.linalg.eigvalsh(cov)
                        non_collinear = bool(eigs[1] > 1e-4 and (eigs[0] / eigs[1]) >= 0.025)
                        denom = float((ds_p * ds_p).sum())
                        if max(sp_span_x, sp_span_y) >= 0.18 and non_collinear and denom > 1e-4:
                            c_num = float((ds_p[:, 0] * dd_p[:, 0] + ds_p[:, 1] * dd_p[:, 1]).sum())
                            s_num = float((ds_p[:, 0] * dd_p[:, 1] - ds_p[:, 1] * dd_p[:, 0]).sum())
                            if lock_scale:
                                # Exact closed-form rigid 2D Procrustes (strict unit scale = 1.0 solved jointly with translation!)
                                th_r = math.atan2(s_num, c_num)
                                a, b = math.cos(th_r), math.sin(th_r)
                            else:
                                a, b = c_num / denom, s_num / denom
                            tx = float(md[0] - (a * ms[0] - b * ms[1]))
                            ty = float(md[1] - (b * ms[0] + a * ms[1]))
                            M_est = np.array([[a, -b, tx], [b, a, ty]], dtype=np.float32)
                            # Verify median inlier reprojection error under the constrained model!
                            pred = (sp @ M_est[:, :2].T) + M_est[:, 2]
                            reproj_med = float(np.median(np.hypot(pred[:, 0] - dp[:, 0], pred[:, 1] - dp[:, 1])))
                            sc = math.hypot(float(M_est[0, 0]), float(M_est[1, 0]))
                            ang = math.degrees(math.atan2(float(M_est[1, 0]), float(M_est[0, 0])))
                            ncx = float(M_est[0, 0] * tcx + M_est[0, 1] * tcy + M_est[0, 2])
                            ncy = float(M_est[1, 0] * tcx + M_est[1, 1] * tcy + M_est[1, 2])
                            sh = math.hypot(ncx - tcx, ncy - tcy)
                            sc_ok = (abs(sc - 1.0) <= 1e-3) if lock_scale else (0.94 <= sc <= 1.06)
                            ang_ok = (abs(ang) <= 30.0) if n_inl < 14 else True
                            if reproj_med <= 2.4 and sc_ok and ang_ok and sh <= max_shift:
                                M_best = M_est.astype(np.float32)
                                inliers = n_inl
                                used_texture = True
                                method = "sift"
    except Exception:
        pass

    # P0: 二次套印只允许有真实纹理特征（SIFT 通过几何校验）的结果自动提交！
    # 不再把无纹理空白底材的 solid_mask / silhouette 放进自动改画布路径，彻底杜绝把原图乱拉 +33% 或乱转 -12°！
    if not used_texture or inliers < 10:
        return {
            "ok": False,
            "canApply": False,
            "rejected": True,
            "error": "未检测到已印图案的可信纹理特征（二次套印仅适用于已印图案；空白底材请直接拖①②锚点磁吸）",
            "inliers": inliers,
            "score": 0.0,
            "elapsedMs": int((time.perf_counter() - t0) * 1000),
        }

    base_score = _warp_align_score(M_best, tpl_grad, tpl_eq, roi_grad, roi_eq, fg_dil_f, w_eq=0.35)

    # Stage 3: Strict-Constrained Sub-Pixel Gradient-ECC Refinement + Rollback Guard (ECC may NEVER worsen SIFT!)
    try:
        motion = cv2.MOTION_EUCLIDEAN if lock_scale else cv2.MOTION_AFFINE
        warp_m = M_best.copy().astype(np.float32)
        ecc_tpl = (0.76 * tpl_grad + 0.24 * tpl_eq).astype(np.float32)
        ecc_roi = (0.76 * roi_grad + 0.24 * roi_eq).astype(np.float32)
        roi_mask = cv2.warpAffine(fg_dil, warp_m, (w, h), flags=cv2.INTER_NEAREST, borderValue=0)
        roi_mask = cv2.dilate(roi_mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
        crit_c = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 60, 1e-4)
        _, M_c = cv2.findTransformECC(ecc_tpl, ecc_roi, warp_m, motion, crit_c, roi_mask, 5)
        M_c = _project_similarity(M_c, tcx, tcy, lock_scale=lock_scale)
        try:
            crit_f = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 50, 2e-5)
            _, M_ecc = cv2.findTransformECC(ecc_tpl, ecc_roi, M_c.copy(), motion, crit_f, roi_mask, 3)
            M_sim = _project_similarity(M_ecc, tcx, tcy, lock_scale=lock_scale)
        except Exception:
            M_sim = M_c
        sc_sim = math.hypot(float(M_sim[0, 0]), float(M_sim[1, 0]))
        ang0 = math.degrees(math.atan2(float(M_best[1, 0]), float(M_best[0, 0])))
        ang1 = math.degrees(math.atan2(float(M_sim[1, 0]), float(M_sim[0, 0])))
        p0 = M_best @ np.array([tcx, tcy, 1.0])
        p1 = M_sim @ np.array([tcx, tcy, 1.0])
        sc_ok = (abs(sc_sim - 1.0) <= 1e-3) if lock_scale else (0.94 <= sc_sim <= 1.06)
        if sc_ok and math.hypot(float(p1[0] - p0[0]), float(p1[1] - p0[1])) <= 6.0 and abs(ang1 - ang0) <= 2.0:
            s0 = _warp_align_score(M_best, tpl_grad, tpl_eq, roi_grad, roi_eq, fg_dil_f, w_eq=0.24)
            s1 = _warp_align_score(M_sim, tpl_grad, tpl_eq, roi_grad, roi_eq, fg_dil_f, w_eq=0.24)
            if s1 > s0 + 0.005:
                M_best = M_sim
                base_score = max(base_score, s1)
                method = "sift+ecc"
    except Exception:
        pass

    if base_score < 0.28:
        return {
            "ok": False,
            "canApply": False,
            "rejected": True,
            "error": "二次套印匹配分数偏低，已保留原图不动（空白底材请用锚点磁吸对齐）",
            "inliers": inliers,
            "score": round(float(base_score), 4),
            "elapsedMs": int((time.perf_counter() - t0) * 1000),
        }

    sc = math.hypot(float(M_best[0, 0]), float(M_best[1, 0]))
    ang = math.degrees(math.atan2(float(M_best[1, 0]), float(M_best[0, 0])))
    ncx = float(M_best[0, 0] * tcx + M_best[0, 1] * tcy + M_best[0, 2])
    ncy = float(M_best[1, 0] * tcx + M_best[1, 1] * tcy + M_best[1, 2])
    return {
        "ok": True,
        "canApply": True,
        "method": method,
        "inliers": inliers,
        "score": round(float(base_score), 4),
        "dx": round(ncx - tcx, 3),
        "dy": round(ncy - tcy, 3),
        "angle": round(ang, 3),
        "scale": round(sc, 5),
        "matrix": [[round(float(v), 6) for v in row] for row in M_best.tolist()],
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


def _refine_line_subpixel(gray_f32, gx1, gy1, gx2, gy2, n_samples=96, half_win=4):
    """Sub-pixel directional-gradient peak line refitter (<0.015° repeatability, ZERO Canny staircase jitter).
    Samples continuous float32 grayscale across the rough line, locks onto dominant contrast polarity,
    fits 3-point parabolic gradient peaks, and runs 3-pass IRLS Huber weighted linear regression."""
    h, w = gray_f32.shape[:2]
    vx, vy = gx2 - gx1, gy2 - gy1
    ln = math.hypot(vx, vy)
    if ln < 20.0:
        return None
    ux, uy = vx / ln, vy / ln
    nx, ny = -uy, ux

    t_vals = np.linspace(ln * 0.08, ln * 0.92, n_samples, dtype=np.float32)
    ks = np.arange(-half_win - 1, half_win + 2, dtype=np.float32)
    cx = gx1 + ux * t_vals[:, None] + nx * ks[None, :]
    cy = gy1 + uy * t_vals[:, None] + ny * ks[None, :]

    valid_row = (cx.min(axis=1) >= 1.0) & (cx.max(axis=1) <= w - 2.0) & (cy.min(axis=1) >= 1.0) & (cy.max(axis=1) <= h - 2.0)
    if int(valid_row.sum()) < 16:
        return None
    t_v = t_vals[valid_row]
    mx = cx[valid_row].astype(np.float32)
    my = cy[valid_row].astype(np.float32)

    prof = cv2.remap(gray_f32, mx, my, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    grad = 0.5 * (prof[:, 2:] - prof[:, :-2])
    idx_abs = np.argmax(np.abs(grad), axis=1)
    peak_signed = grad[np.arange(len(grad)), idx_abs]
    pol = 1.0 if float(np.median(peak_signed)) >= 0.0 else -1.0
    sgrad = grad * pol

    inner = sgrad[:, 1:-1]
    if inner.shape[1] < 3:
        return None
    k0 = np.argmax(inner, axis=1) + 1
    rows = np.arange(len(sgrad))
    g_m = sgrad[rows, k0 - 1]
    g_0 = sgrad[rows, k0]
    g_p = sgrad[rows, k0 + 1]

    med_g = float(np.median(g_0))
    if med_g < 4.0:
        return None
    denom = g_m - 2.0 * g_0 + g_p
    safe_d = np.where(np.abs(denom) > 1e-4, denom, 1.0)
    delta = np.where(np.abs(denom) > 1e-4, 0.5 * (g_m - g_p) / safe_d, 0.0)
    delta = np.clip(delta, -0.5, 0.5)
    off = (k0.astype(np.float32) - float(half_win)) + delta

    good = (g_0 >= max(3.5, 0.35 * med_g)) & (np.abs(off) <= float(half_win) - 0.5)
    if int(good.sum()) < 16:
        return None
    tg = t_v[good].astype(np.float64)
    og = off[good].astype(np.float64)
    wg = np.clip(g_0[good].astype(np.float64), 1.0, 120.0)

    t_mean = float(np.average(tg, weights=wg))
    dt = tg - t_mean
    w_cur = wg.copy()
    slope, intercept = 0.0, float(np.median(og))
    for _ in range(3):
        w_sum = float(w_cur.sum())
        if w_sum < 1e-6:
            return None
        t_bar = float(np.sum(w_cur * dt) / w_sum)
        o_bar = float(np.sum(w_cur * og) / w_sum)
        dt_c = dt - t_bar
        var_t = float(np.sum(w_cur * dt_c * dt_c))
        if var_t < 1e-3:
            return None
        slope = float(np.sum(w_cur * dt_c * (og - o_bar)) / var_t)
        intercept = o_bar - slope * t_bar
        resid = np.abs(og - (slope * dt + intercept))
        mad = max(0.08, float(np.median(resid)) * 1.4826)
        huber_k = max(0.25, 1.6 * mad)
        w_cur = wg * np.where(resid <= huber_k, 1.0, huber_k / np.maximum(resid, 1e-6))

    off0 = intercept + slope * (0.0 - t_mean)
    off1 = intercept + slope * (ln - t_mean)
    return float(gx1 + nx * off0), float(gy1 + ny * off0), float(gx2 + nx * off1), float(gy2 + ny * off1), float(med_g)


def _valid_alpha_mask(roi_rgba, erode_px=5):
    """Mask out transparent out-of-bounds pixels outside the camera snapshot so photo borders are never detected as material edges."""
    if roi_rgba.ndim < 3 or roi_rgba.shape[2] < 4:
        return None
    alpha = roi_rgba[:, :, 3]
    if int(alpha.min()) >= 245:
        return None
    m = (alpha >= 245).astype(np.uint8) * 255
    k = max(3, int(erode_px) * 2 + 1)
    return cv2.erode(m, np.ones((k, k), dtype=np.uint8))


def handle_level_edge(req):
    """Full-length sub-pixel material edge leveling (<0.02° accuracy), supporting both straight & tilted (±40°) blanks!"""
    t0 = time.perf_counter()
    roi_rgba, _ = decode_image(req["roi"])
    roi_rgb = roi_rgba[:, :, :3]
    roi_gray = cv2.cvtColor(roi_rgb, cv2.COLOR_RGB2GRAY)
    valid_mask = _valid_alpha_mask(roi_rgba, erode_px=5)
    h, w = roi_gray.shape[:2]
    art_box = req.get("artBox") or [w * 0.2, h * 0.2, w * 0.8, h * 0.8]
    ax0, ay0, ax1, ay1 = [float(v) for v in art_box]
    aw, ah = max(20.0, ax1 - ax0), max(20.0, ay1 - ay0)
    pick_pt = req.get("pickPt")  # optional [px, py] when clicked from a specific watch lens
    bed_rgb_prior = req.get("bedRgb")
    bed_luma = (0.299 * float(bed_rgb_prior[0]) + 0.587 * float(bed_rgb_prior[1]) + 0.114 * float(bed_rgb_prior[2])) if (bed_rgb_prior and len(bed_rgb_prior) >= 3) else None

    gray_f32 = cv2.GaussianBlur(roi_gray.astype(np.float32), (0, 0), 1.0)

    # 1. Contour-first edge leveling (when not clicking a specific watch point):
    # Finds the ACTUAL physical substrate directly under artBox (even tilted +23°/-30° white-on-white blanks!)
    # instead of accidentally grabbing a far outer white-paper sheet edge!
    if not pick_pt:
        try:
            art_mask = np.zeros((h, w), dtype=np.uint8)
            cv2.rectangle(
                art_mask,
                (max(0, int(round(ax0))), max(0, int(round(ay0)))),
                (min(w - 1, int(round(ax1))), min(h - 1, int(round(ay1)))),
                255, -1,
            )
            detect_mode = str(req.get("detectMode") or "auto").strip().lower()
            geo = _analyze_substrate_geometry(roi_rgb, art_mask, area_min_ratio=0.14, area_max_ratio=6.0, bed_rgb_prior=bed_rgb_prior, detect_mode=detect_mode)
            if geo is not None and geo.get("roiFill", 1.0) <= 0.68 and not geo.get("isCircle") and geo.get("straightRatio", 0.0) >= 0.42:
                mat_edges = geo.get("edges") or []
                if mat_edges:
                    # Choose minimal rotation in [-45°, +45°] aligning artwork horizontal/vertical axes (0° / 90°) to dominant straight edges
                    best_delta = None
                    best_weight = -1.0
                    best_seg = None
                    for ang_m, ln_m, seg_m in mat_edges:
                        for target_ax in (0.0, 90.0):
                            d = (ang_m - target_ax) % 180.0
                            if d > 90.0:
                                d -= 180.0
                            if abs(d) > 45.0:
                                continue
                            # Accumulate support from all parallel/perpendicular material edges within ±2.5°
                            wt = 0.0
                            num_d = 0.0
                            for a2, l2, _ in mat_edges:
                                d2 = (a2 - target_ax) % 180.0
                                if d2 > 90.0:
                                    d2 -= 180.0
                                diff_para = abs(d2 - d)
                                diff_perp = abs(abs(d2 - d) - 90.0)
                                if diff_para <= 2.5:
                                    wt += l2
                                    num_d += d2 * l2
                                elif diff_perp <= 2.5:
                                    d2_eq = d2 - 90.0 if (d2 - d) > 45.0 else (d2 + 90.0 if (d2 - d) < -45.0 else d2)
                                    wt += l2 * 0.9
                                    num_d += d2_eq * l2 * 0.9
                            if wt > best_weight:
                                best_weight = wt
                                best_delta = num_d / max(1e-5, wt)
                                best_seg = seg_m
                    if best_delta is not None and best_weight >= min(aw, ah) * 0.45:
                        return {
                            "ok": True,
                            "canApply": True,
                            "side": "底材直边",
                            "sideKey": "contour",
                            "deltaAngle": round(float(best_delta), 3),
                            "len": round(float(best_weight), 1),
                            "line": best_seg,
                            "elapsedMs": int((time.perf_counter() - t0) * 1000),
                        }
        except Exception:
            pass

    full_edges = _adaptive_edge_map(roi_rgb, valid_mask=valid_mask)

    def scan_strip(sx0, sy0, sx1, sy1, expect_horiz, ref_y_or_x):
        ix0, iy0 = max(0, int(round(sx0))), max(0, int(round(sy0)))
        ix1, iy1 = min(w, int(round(sx1))), min(h, int(round(sy1)))
        sw, sh = ix1 - ix0, iy1 - iy0
        if sw < 20 or sh < 12:
            return None
        patch = full_edges[iy0:iy1, ix0:ix1]
        span = sw if expect_horiz else sh
        min_l = max(24, int(span * 0.28))
        raw = cv2.HoughLinesP(patch, 1.0, math.pi / 720.0, threshold=20, minLineLength=min_l, maxLineGap=16)
        if raw is None or len(raw) == 0:
            return None
        segs = []
        for l in raw.reshape(-1, 4):
            x1, y1, x2, y2 = float(l[0]), float(l[1]), float(l[2]), float(l[3])
            dx, dy = x2 - x1, y2 - y1
            ln = math.hypot(dx, dy)
            if ln < min_l * 0.7:
                continue
            ang = math.degrees(math.atan2(dy, dx))
            if expect_horiz:
                if ang > 90: ang -= 180
                if ang < -90: ang += 180
                if abs(ang) > 28.0:
                    continue
            else:
                if ang < 0: ang += 180
                if abs(ang - 90.0) > 28.0:
                    continue
            segs.append((x1, y1, x2, y2))
        if not segs:
            return None
        merged = _merge_collinear_lines(segs, angle_tol_deg=3.5, dist_tol=4.5, gap_tol=26.0)
        ey_pts, ex_pts = np.where(patch > 0)
        best = None
        for lx1, ly1, lx2, ly2, alen, _ in merged:
            vx0, vy0 = lx2 - lx1, ly2 - ly1
            ln0 = math.hypot(vx0, vy0)
            if ln0 < min_l * 0.75:
                continue
            ux0, uy0 = vx0 / ln0, vy0 / ln0
            dxp, dyp = ex_pts - lx1, ey_pts - ly1
            proj = dxp * ux0 + dyp * uy0
            perp = np.abs(-uy0 * dxp + ux0 * dyp)
            sel = (perp <= 2.5) & (proj >= -6.0) & (proj <= ln0 + 6.0)
            if int(sel.sum()) < 16:
                continue
            pts_fit = np.column_stack([ex_pts[sel], ey_pts[sel]]).astype(np.float32)
            lvx, lvy, px0, py0 = cv2.fitLine(pts_fit, cv2.DIST_HUBER, 0, 0.01, 0.01).reshape(-1)
            lvx, lvy, px0, py0 = float(lvx), float(lvy), float(px0), float(py0)
            t_vals = (pts_fit[:, 0] - px0) * lvx + (pts_fit[:, 1] - py0) * lvy
            t_lo, t_hi = float(t_vals.min()), float(t_vals.max())
            flen = t_hi - t_lo
            gx1, gy1 = ix0 + px0 + lvx * t_lo, iy0 + py0 + lvy * t_lo
            gx2, gy2 = ix0 + px0 + lvx * t_hi, iy0 + py0 + lvy * t_hi
            med_g = 12.0
            ref = _refine_line_subpixel(gray_f32, gx1, gy1, gx2, gy2)
            if ref is not None:
                gx1, gy1, gx2, gy2, med_g = ref
            ang = math.degrees(math.atan2(gy2 - gy1, gx2 - gx1))
            if expect_horiz:
                if ang > 90: ang -= 180
                if ang < -90: ang += 180
                delta = ang
                mid_coord = 0.5 * (gy1 + gy2)
            else:
                if ang < 0: ang += 180
                delta = ang - 90.0
                mid_coord = 0.5 * (gx1 + gx2)
            if abs(delta) > 28.0:
                continue
            dist_ref = abs(mid_coord - ref_y_or_x)
            step_wt, _, edge_kind = _score_line_step_vs_ridge(gray_f32, gx1, gy1, gx2, gy2, bed_luma=bed_luma)
            if edge_kind == "ridge" and dist_ref > 40.0:
                continue
            c_wt = min(1.55, max(0.35, (med_g / 16.0) ** 0.55)) * step_wt
            score = flen * c_wt / (1.0 + dist_ref * 0.032)
            if best is None or score > best["score"]:
                best = {
                    "score": score, "delta": delta, "len": flen, "dist": dist_ref,
                    "line": [round(gx1, 2), round(gy1, 2), round(gx2, 2), round(gy2, 2)],
                }
        return best

    cands = []
    if pick_pt and len(pick_pt) == 2:
        px, py = float(pick_pt[0]), float(pick_pt[1])
        band = max(28.0, min(aw, ah) * 0.18)
        ch = scan_strip(max(0, px - aw * 0.65), py - band, min(w, px + aw * 0.65), py + band, True, py)
        cv = scan_strip(px - band, max(0, py - ah * 0.65), px + band, min(h, py + ah * 0.65), False, px)
        if ch:
            ch["side"] = "水平边"; ch["sideKey"] = "horiz"
            cands.append(ch)
        if cv:
            cv["side"] = "竖直边"; cv["sideKey"] = "vert"
            cands.append(cv)
    else:
        px_per_mm_roi = float(req.get("pxPerMmRoi") or 0.0)
        max_out_px = (18.0 * px_per_mm_roi) if px_per_mm_roi > 0.2 else (0.48 * max(aw, ah))
        pad_x = aw * 0.12
        pad_y = ah * 0.12
        band_top_out = min(max_out_px, max(32.0, ay0 * 0.90))
        band_bot_out = min(max_out_px, max(32.0, (h - ay1) * 0.90))
        band_left_out = min(max_out_px, max(32.0, ax0 * 0.90))
        band_right_out = min(max_out_px, max(32.0, (w - ax1) * 0.90))
        band_y_in = min(ah * 0.32, max(24.0, ah * 0.24))
        band_x_in = min(aw * 0.32, max(24.0, aw * 0.24))
        strips = [
            ("bottom", "底边", ax0 - pad_x, ay1 - band_y_in,      ax1 + pad_x, ay1 + band_bot_out, True,  ay1, 1.15),
            ("top",    "顶边", ax0 - pad_x, ay0 - band_top_out,   ax1 + pad_x, ay0 + band_y_in,    True,  ay0, 1.05),
            ("left",   "左边", ax0 - band_left_out,  ay0 - pad_y, ax0 + band_x_in, ay1 + pad_y,    False, ax0, 1.0),
            ("right",  "右边", ax1 - band_x_in,      ay0 - pad_y, ax1 + band_right_out, ay1 + pad_y, False, ax1, 1.0),
        ]
        for skey, side, sx0, sy0, sx1, sy1, eh, ref_c, wt in strips:
            r = scan_strip(sx0, sy0, sx1, sy1, eh, ref_c)
            if r:
                r["side"] = side
                r["sideKey"] = skey
                r["score"] *= wt
                cands.append(r)

    if not cands:
        return {
            "ok": False,
            "canApply": False,
            "rejected": True,
            "error": "附近 18mm 内未检测到清晰的整段材料直边，可右键点在目标材料边上再点圆镜里的「平」或用锚点磁吸",
            "elapsedMs": int((time.perf_counter() - t0) * 1000),
        }
    cands.sort(key=lambda c: c["score"], reverse=True)
    win = cands[0]
    return {
        "ok": True,
        "canApply": True,
        "side": win["side"],
        "sideKey": win.get("sideKey"),
        "deltaAngle": round(float(win["delta"]), 3),
        "len": round(float(win["len"]), 1),
        "line": win["line"],
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


def _score_line_step_vs_ridge(gray_f32, x1, y1, x2, y2, bed_luma=None):
    """Classify a candidate edge segment as a true material face step-edge vs a 1-2px flatbed scratch ridge.
    Never hard-deletes ridges (so clear acrylic / dark-on-dark rim highlights remain usable if no step edge exists),
    instead returns soft weight + step_diff + kind ('step' | 'weak' | 'ridge')."""
    h, w = gray_f32.shape[:2]
    vx, vy = x2 - x1, y2 - y1
    ln = math.hypot(vx, vy)
    if ln < 8.0:
        return 0.5, 0.0, "weak"
    ux, uy = vx / ln, vy / ln
    nx, ny = -uy, ux
    ts = np.linspace(ln * 0.12, ln * 0.88, 16, dtype=np.float32)
    offsets = np.array([-6.0, -4.0, -1.0, 0.0, 1.0, 4.0, 6.0], dtype=np.float32)
    mx = (x1 + ux * ts[:, None] + nx * offsets[None, :]).astype(np.float32)
    my = (y1 + uy * ts[:, None] + ny * offsets[None, :]).astype(np.float32)
    valid = (mx.min(axis=1) >= 1.0) & (mx.max(axis=1) <= w - 2.0) & (my.min(axis=1) >= 1.0) & (my.max(axis=1) <= h - 2.0)
    if int(valid.sum()) < 5:
        return 0.75, 10.0, "weak"
    prof = cv2.remap(gray_f32, mx[valid], my[valid], interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    left_v = float(np.median(prof[:, 0:2]))
    mid_v = float(np.median(prof[:, 2:5]))
    right_v = float(np.median(prof[:, 5:7]))
    step_diff = abs(left_v - right_v)
    ridge_ex = abs(mid_v - 0.5 * (left_v + right_v))
    both_near_bed = (bed_luma is not None) and (abs(left_v - bed_luma) < 28.0) and (abs(right_v - bed_luma) < 28.0)
    is_ridge = (step_diff < 12.0) and (ridge_ex > 7.5) and (step_diff < 0.48 * ridge_ex)
    if is_ridge and (both_near_bed or step_diff < 7.0):
        return 0.22, step_diff, "ridge"
    if step_diff >= 18.0:
        wt = 1.55 + min(0.85, (step_diff - 18.0) / 85.0)
        return float(wt), float(step_diff), "step"
    return 0.82, float(step_diff), "weak"


def handle_align_metrics(req):
    """Fast (<35ms) universal alignment telemetry:
    - Decouples material shape from artwork shape (analyzes physical substrate contour when template is provided)
    - Strict geometric consistency gate for 4-side rect metrics (never auto-calibrates on contradictory scratch edges!)
    - Contour-based telemetry (centroid offset mm, minimal-rotation angle, fit IoU) for polygons/circles/irregulars!"""
    t0 = time.perf_counter()
    roi_rgba, _ = decode_image(req["roi"])
    roi_rgb = roi_rgba[:, :, :3]
    roi_gray = cv2.cvtColor(roi_rgb, cv2.COLOR_RGB2GRAY)
    valid_mask = _valid_alpha_mask(roi_rgba, erode_px=6)
    h, w = roi_gray.shape[:2]
    art_box = req.get("artBox") or [w * 0.2, h * 0.2, w * 0.8, h * 0.8]
    ax0, ay0, ax1, ay1 = [float(v) for v in art_box]
    aw, ah = max(20.0, ax1 - ax0), max(20.0, ay1 - ay0)
    px_per_mm = max(0.1, float(req.get("pxPerMmRoi", 2.0)))
    bed_rgb_prior = req.get("bedRgb")
    bed_luma = (0.299 * float(bed_rgb_prior[0]) + 0.587 * float(bed_rgb_prior[1]) + 0.114 * float(bed_rgb_prior[2])) if (bed_rgb_prior and len(bed_rgb_prior) >= 3) else None

    gray_f32 = cv2.GaussianBlur(roi_gray.astype(np.float32), (0, 0), 1.0)

    # 1. Fast material-shape probe (when template alpha is passed): decouples material shape from artwork shape!
    contour_info = None
    mat_shape = None
    if req.get("template"):
        try:
            tpl_rgba, _ = decode_image(req["template"])
            ds_m = min(1.0, 380.0 / float(max(w, h)))
            dw_m, dh_m = max(64, int(round(w * ds_m))), max(64, int(round(h * ds_m)))
            roi_sm = cv2.resize(roi_rgb, (dw_m, dh_m), interpolation=cv2.INTER_AREA) if ds_m < 0.99 else roi_rgb
            tpl_sm = cv2.resize(tpl_rgba, (dw_m, dh_m), interpolation=cv2.INTER_AREA) if tpl_rgba.shape[:2] != (dh_m, dw_m) else tpl_rgba
            alpha_sm = tpl_sm[:, :, 3]
            ys_t, xs_t = np.where(alpha_sm > 32)
            if len(xs_t) >= 20:
                tcx_s, tcy_s = float(xs_t.mean()), float(ys_t.mean())
                detect_mode = str(req.get("detectMode") or "auto").strip().lower()
                if detect_mode not in ("auto", "color", "edge", "chroma"):
                    detect_mode = "auto"
                geo = _analyze_substrate_geometry(roi_sm, alpha_sm, area_min_ratio=0.14, area_max_ratio=12.0, bed_rgb_prior=bed_rgb_prior, detect_mode=detect_mode)
                if geo is not None and (detect_mode != "auto" or geo["source"] in ("color", "color_ring", "chroma")):
                    mat_shape = geo["shape"]
                    # Only report contour telemetry if physical substrate is non-rectangular (circle/ellipse/polygon/irregular)
                    # OR if it's a clean non-rect shape so we NEVER confuse a hexagon/circle with a 4-sided rectangle!
                    if mat_shape in ("circle", "ellipse", "polygon", "irregular"):
                        inv_s = 1.0 / ds_m
                        dx_mm = (geo["cx"] - tcx_s) * inv_s / px_per_mm
                        dy_mm = (geo["cy"] - tcy_s) * inv_s / px_per_mm
                        off_mm = math.hypot(dx_mm, dy_mm)
                        contour_info = {
                            "shape": mat_shape,
                            "nSides": int(geo["nSides"]),
                            "isCircle": bool(geo["isCircle"]),
                            "dxMm": round(float(dx_mm), 2),
                            "dyMm": round(float(dy_mm), 2),
                            "offMm": round(float(off_mm), 2),
                            "angleDeg": round(float(geo["deltaAngle"]), 2),
                            "angleConf": round(float(geo["angleConf"]), 2),
                            "iouPct": round(float(geo["iou"]) * 100.0, 1),
                            "areaRatio": round(float(geo["areaRatio"]), 2),
                            "matWMm": round(float(geo["matW"] * inv_s / px_per_mm), 1),
                            "matHMm": round(float(geo["matH"] * inv_s / px_per_mm), 1),
                        }
                        return {
                            "ok": True,
                            "mode": "contour",
                            "hasEdges": True,
                            "rectConsistent": False,
                            "allowAutoCal": True,
                            "shape": mat_shape,
                            "contour": contour_info,
                            "globalAngleDeg": round(float(geo["deltaAngle"]), 3),
                            "plateSkewDeg": 0.0,
                            "angleSpreadDeg": 0.0,
                            "offXMm": round(float(-dx_mm), 2),
                            "offYMm": round(float(-dy_mm), 2),
                            "sides": {"top": None, "bottom": None, "left": None, "right": None},
                            "elapsedMs": int((time.perf_counter() - t0) * 1000),
                        }
        except Exception:
            pass

    metrics_edges = _adaptive_edge_map(roi_rgb, valid_mask=valid_mask)

    def detect_side(sx0, sy0, sx1, sy1, expect_horiz, art_coord, sign_inside):
        ix0, iy0 = max(0, int(round(sx0))), max(0, int(round(sy0)))
        ix1, iy1 = min(w, int(round(sx1))), min(h, int(round(sy1)))
        sw, sh = ix1 - ix0, iy1 - iy0
        if sw < 20 or sh < 12:
            return None
        patch = metrics_edges[iy0:iy1, ix0:ix1]
        span = sw if expect_horiz else sh
        min_l = max(24, int(span * 0.28))
        raw = cv2.HoughLinesP(patch, 1.0, math.pi / 720.0, threshold=18, minLineLength=min_l, maxLineGap=18)
        if raw is None or len(raw) == 0:
            return None
        segs = []
        for l in raw.reshape(-1, 4):
            x1, y1, x2, y2 = float(l[0]), float(l[1]), float(l[2]), float(l[3])
            dx, dy = x2 - x1, y2 - y1
            if math.hypot(dx, dy) < min_l * 0.7:
                continue
            ang = math.degrees(math.atan2(dy, dx))
            if expect_horiz:
                if ang > 90: ang -= 180
                if ang < -90: ang += 180
                if abs(ang) > 12.0: continue
            else:
                if ang < 0: ang += 180
                if abs(ang - 90.0) > 12.0: continue
            segs.append((x1, y1, x2, y2))
        if not segs:
            return None
        merged = _merge_collinear_lines(segs, angle_tol_deg=3.5, dist_tol=4.5, gap_tol=28.0)
        ey_pts, ex_pts = np.where(patch > 0)
        best = None
        for lx1, ly1, lx2, ly2, alen, _ in merged:
            vx0, vy0 = lx2 - lx1, ly2 - ly1
            ln0 = math.hypot(vx0, vy0)
            if ln0 < min_l * 0.75:
                continue
            ux0, uy0 = vx0 / ln0, vy0 / ln0
            dxp, dyp = ex_pts - lx1, ey_pts - ly1
            proj = dxp * ux0 + dyp * uy0
            perp = np.abs(-uy0 * dxp + ux0 * dyp)
            sel = (perp <= 2.5) & (proj >= -6.0) & (proj <= ln0 + 6.0)
            if int(sel.sum()) < 16:
                continue
            pts_fit = np.column_stack([ex_pts[sel], ey_pts[sel]]).astype(np.float32)
            lvx, lvy, px0, py0 = cv2.fitLine(pts_fit, cv2.DIST_HUBER, 0, 0.01, 0.01).reshape(-1)
            lvx, lvy, px0, py0 = float(lvx), float(lvy), float(px0), float(py0)
            t_vals = (pts_fit[:, 0] - px0) * lvx + (pts_fit[:, 1] - py0) * lvy
            t_lo, t_hi = float(t_vals.min()), float(t_vals.max())
            flen = t_hi - t_lo
            gx1, gy1 = ix0 + px0 + lvx * t_lo, iy0 + py0 + lvy * t_lo
            gx2, gy2 = ix0 + px0 + lvx * t_hi, iy0 + py0 + lvy * t_hi
            med_g = 12.0
            ref = _refine_line_subpixel(gray_f32, gx1, gy1, gx2, gy2)
            if ref is not None:
                gx1, gy1, gx2, gy2, med_g = ref
            ang = math.degrees(math.atan2(gy2 - gy1, gx2 - gx1))
            if expect_horiz:
                if ang > 90: ang -= 180
                if ang < -90: ang += 180
                delta = ang
                mid_x = 0.5 * (ax0 + ax1)
                mat_c = gy1 + ((mid_x - gx1) * (gy2 - gy1) / (gx2 - gx1)) if abs(gx2 - gx1) > 1e-3 else 0.5 * (gy1 + gy2)
            else:
                if ang < 0: ang += 180
                delta = ang - 90.0
                mid_y = 0.5 * (ay0 + ay1)
                mat_c = gx1 + ((mid_y - gy1) * (gx2 - gx1) / (gy2 - gy1)) if abs(gy2 - gy1) > 1e-3 else 0.5 * (gx1 + gx2)
            if abs(delta) > 10.0:
                continue
            gap_px = (mat_c - art_coord) * sign_inside
            gap_mm = gap_px / px_per_mm
            dist_abs = abs(gap_px)
            # Softly penalize flatbed scratch ridges so real substrate face step-edges ALWAYS win!
            step_wt, step_diff, edge_kind = _score_line_step_vs_ridge(gray_f32, gx1, gy1, gx2, gy2, bed_luma=bed_luma)
            if edge_kind == "ridge" and abs(gap_mm) > 12.0:
                continue
            c_wt = min(1.55, max(0.35, (med_g / 16.0) ** 0.55)) * step_wt
            score = flen * c_wt / (1.0 + dist_abs * 0.036)
            if best is None or score > best["score"]:
                best = {
                    "score": score,
                    "angle": round(float(delta), 3),
                    "gapMm": round(float(gap_mm), 2),
                    "shiftPx": round(float(mat_c - art_coord), 2),
                    "len": round(float(flen), 1),
                    "cov": round(float(flen / max(1.0, float(aw if expect_horiz else ah))), 2),
                    "grad": round(float(med_g), 1),
                    "kind": edge_kind,
                }
        return best

    pad_x, pad_y = aw * 0.14, ah * 0.14
    band_top_out = max(36.0, ay0 * 0.96)
    band_bot_out = max(36.0, (h - ay1) * 0.96)
    band_left_out = max(36.0, ax0 * 0.96)
    band_right_out = max(36.0, (w - ax1) * 0.96)
    band_y_in = min(ah * 0.38, max(28.0, ah * 0.28))
    band_x_in = min(aw * 0.38, max(28.0, aw * 0.28))
    sides = {
        "top":    detect_side(ax0 - pad_x, ay0 - band_top_out,   ax1 + pad_x, ay0 + band_y_in,    True,  ay0, -1.0),
        "bottom": detect_side(ax0 - pad_x, ay1 - band_y_in,      ax1 + pad_x, ay1 + band_bot_out, True,  ay1, +1.0),
        "left":   detect_side(ax0 - band_left_out,  ay0 - pad_y, ax0 + band_x_in, ay1 + pad_y,    False, ax0, -1.0),
        "right":  detect_side(ax1 - band_x_in,      ay0 - pad_y, ax1 + band_right_out, ay1 + pad_y, False, ax1, +1.0),
    }

    # Reject edges > 18mm away from artwork (never lock onto 50mm distant printer bed / white paper border!)
    for k in list(sides.keys()):
        if sides[k] and abs(sides[k]["gapMm"]) > 18.0:
            sides[k] = None

    best_angle = None
    best_side = None
    best_side_key = None
    best_sc = -1.0
    worst_angle = None
    worst_side = None
    worst_side_key = None
    name_map = {"top": "顶边", "bottom": "底边", "left": "左边", "right": "右边"}
    wt_map = {"bottom": 1.15, "top": 1.05, "left": 1.0, "right": 1.0}
    for k, v in sides.items():
        if not v:
            continue
        if v["score"] * wt_map[k] > best_sc:
            best_sc = v["score"] * wt_map[k]
            best_angle = v["angle"]
            best_side = name_map[k]
            best_side_key = k
        if worst_angle is None or abs(v["angle"]) > abs(worst_angle):
            worst_angle = v["angle"]
            worst_side = name_map[k]
            worst_side_key = k

    def _axis_angle(items):
        if len(items) == 1:
            return items[0]["angle"]
        a0, a1 = items[0], items[1]
        if abs(a0["gapMm"]) <= 1.5 and abs(a1["gapMm"]) > 6.0:
            return a0["angle"]
        if abs(a1["gapMm"]) <= 1.5 and abs(a0["gapMm"]) > 6.0:
            return a1["angle"]
        return 0.5 * (a0["angle"] + a1["angle"])

    h_list = [sides[k] for k in ("top", "bottom") if sides[k]]
    v_list = [sides[k] for k in ("left", "right") if sides[k]]
    all_list = h_list + v_list
    theta_h = _axis_angle(h_list) if h_list else None
    theta_v = _axis_angle(v_list) if v_list else None
    global_angle = None
    plate_skew = 0.0
    angle_spread = 0.0
    if all_list:
        angs = [x["angle"] for x in all_list]
        angle_spread = round(float(max(angs) - min(angs)), 3)
    if theta_h is not None and theta_v is not None:
        h_flush = min(abs(x["gapMm"]) for x in h_list) <= 1.5
        v_flush = min(abs(x["gapMm"]) for x in v_list) <= 1.5
        h_far = min(abs(x["gapMm"]) for x in h_list) > 6.0
        v_far = min(abs(x["gapMm"]) for x in v_list) > 6.0
        if h_flush and v_far:
            global_angle = round(float(theta_h), 3)
        elif v_flush and h_far:
            global_angle = round(float(theta_v), 3)
        else:
            global_angle = round(float(0.5 * (theta_h + theta_v)), 3)
        plate_skew = round(float(abs(theta_h - theta_v)), 3)
    elif theta_h is not None:
        global_angle = round(float(theta_h), 3)
    elif theta_v is not None:
        global_angle = round(float(theta_v), 3)

    # Strict geometric self-consistency gate ("宁可拒识，不可自信误校准"!)
    h_opp_diff = abs(sides["top"]["angle"] - sides["bottom"]["angle"]) if (sides["top"] and sides["bottom"]) else 0.0
    v_opp_diff = abs(sides["left"]["angle"] - sides["right"]["angle"]) if (sides["left"] and sides["right"]) else 0.0
    ridge_count = sum(1 for x in all_list if x.get("kind") == "ridge")
    rect_consistent = bool(
        len(all_list) >= 2
        and angle_spread <= 3.0
        and plate_skew <= 2.5
        and h_opp_diff <= 2.5
        and v_opp_diff <= 2.5
        and ridge_count <= max(0, len(all_list) - 2)
    )
    allow_auto_cal = bool(rect_consistent or (len(all_list) == 1 and all_list[0].get("kind") == "step" and all_list[0].get("cov", 0) >= 0.45))

    off_x_mm = None
    if sides["left"] and sides["right"]:
        off_x_mm = round(0.5 * (sides["left"]["gapMm"] - sides["right"]["gapMm"]), 2)
    off_y_mm = None
    if sides["top"] and sides["bottom"]:
        off_y_mm = round(0.5 * (sides["top"]["gapMm"] - sides["bottom"]["gapMm"]), 2)

    return {
        "ok": True,
        "mode": "rect",
        "shape": mat_shape or ("rect" if rect_consistent else "unknown"),
        "hasEdges": best_angle is not None,
        "rectConsistent": rect_consistent,
        "allowAutoCal": allow_auto_cal,
        "angleDeg": best_angle,
        "angleSide": best_side,
        "angleSideKey": best_side_key,
        "worstAngleDeg": worst_angle,
        "worstAngleSide": worst_side,
        "worstAngleSideKey": worst_side_key,
        "globalAngleDeg": global_angle,
        "plateSkewDeg": plate_skew,
        "angleSpreadDeg": angle_spread,
        "offXMm": off_x_mm,
        "offYMm": off_y_mm,
        "sides": {k: ({"gapMm": v["gapMm"], "angle": v["angle"], "shiftPx": v["shiftPx"], "kind": v["kind"], "cov": v["cov"]} if v else None) for k, v in sides.items()},
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


def handle_corner_snap(req):
    if req.get("mode") == "auto_align":
        return handle_auto_align(req)
    if req.get("mode") == "smart_edge":
        return handle_smart_edge(req)
    if req.get("mode") == "center_align":
        return handle_center_align(req)
    if req.get("mode") == "level_edge":
        return handle_level_edge(req)
    if req.get("mode") == "align_metrics":
        return handle_align_metrics(req)
    """1:1 Local Material-Edge & True-Corner Magnet Detector:
    - Supports 1:1 native-pixel local patch (`localPatch=True`) for 0.10mm/px precision (zero 1280px downsampling!)
    - Softly classifies step-edges vs flatbed scratch ridges (beats scratches 10:1 while keeping clear acrylic rims!)
    - Clusters parallel bevel double-edges and requires verified non-ridge edge endpoints for true corners."""
    global _corner_gray_hash, _corner_gray
    t0 = time.perf_counter()
    local_patch = bool(req.get("localPatch", False))
    px_per_mm = max(0.5, float(req.get("pxPerMm", 3.0)))
    bed_rgb_prior = req.get("bedRgb")
    bed_luma = (0.299 * float(bed_rgb_prior[0]) + 0.587 * float(bed_rgb_prior[1]) + 0.114 * float(bed_rgb_prior[2])) if (bed_rgb_prior and len(bed_rgb_prior) >= 3) else None

    patch_rgb = None
    if local_patch and req.get("image"):
        rgba, _ = decode_image(req["image"])
        patch_rgb = rgba[:, :, :3]
        patch = cv2.cvtColor(patch_rgb, cv2.COLOR_RGB2GRAY)
        ph, pw = patch.shape
        x = float(req.get("x", pw * 0.5))
        y = float(req.get("y", ph * 0.5))
        x0, y0 = 0, 0
        radius = int(max(24, min(pw, ph) * 0.5))
        img_key_ret = None
    else:
        x = float(req.get("x", 0))
        y = float(req.get("y", 0))
        radius = int(max(16, min(96, int(req.get("radius", 48)))))
        img_key = req.get("imageKey")
        if req.get("image"):
            rgba, raw = decode_image(req["image"])
            h_key = img_key or hashlib.sha256(raw).hexdigest()[:24]
            if _corner_gray_hash != h_key:
                _corner_gray = cv2.cvtColor(rgba[:, :, :3], cv2.COLOR_RGB2GRAY)
                _corner_gray_hash = h_key
        elif _corner_gray is None or (img_key and _corner_gray_hash != img_key):
            return {"ok": True, "needImage": True, "corners": []}
        gray = _corner_gray
        h, w = gray.shape
        cx, cy = int(round(x)), int(round(y))
        x0 = max(0, cx - radius)
        y0 = max(0, cy - radius)
        x1 = min(w, cx + radius + 1)
        y1 = min(h, cy + radius + 1)
        if x1 - x0 < 15 or y1 - y0 < 15:
            return {"ok": True, "corners": [], "edges": [], "elapsedMs": 0}
        patch = gray[y0:y1, x0:x1]
        img_key_ret = _corner_gray_hash

    ph, pw = patch.shape
    if pw < 16 or ph < 16:
        return {"ok": True, "corners": [], "edges": [], "elapsedMs": 0}

    smooth = cv2.bilateralFilter(patch, d=7, sigmaColor=36, sigmaSpace=7)
    gray_f32 = cv2.GaussianBlur(patch.astype(np.float32), (0, 0), 0.9)
    min_len = max(14, int(round(max(2.6 * px_per_mm, min(pw, ph) * 0.14))))
    max_gap = max(6, int(round(max(1.2 * px_per_mm, 8.0))))

    # 3-Tier Cascaded Multi-Detector (NEVER replaces strong crisp edges with noisy low-tier edges!):
    #   Tier 1: Strong crisp Luma Canny (high-contrast / black-bed / sharp tiles — zero shadow/chroma drift!)
    #   Tier 2: Brightness-invariant Adaptive Luma (supplements faint shadows / white-on-white / clear acrylic)
    #   Tier 3: Lab a/b Chromaticity (supplements ONLY when Tier 1+2 still found <2 distinct edge directions!)
    def _extract_tier_lines(edge_bin, tier_wt):
        raw_l = cv2.HoughLinesP(edge_bin, 1.0, math.pi / 720.0, threshold=max(14, int(min_len * 0.55)), minLineLength=min_len, maxLineGap=max_gap)
        if raw_l is None or len(raw_l) == 0:
            return []
        segs = [(float(l[0]), float(l[1]), float(l[2]), float(l[3])) for l in raw_l.reshape(-1, 4)]
        merged = _merge_collinear_lines(segs, angle_tol_deg=4.0, dist_tol=max(3.0, 0.55 * px_per_mm), gap_tol=max(10.0, 2.2 * px_per_mm))
        merged.sort(key=lambda s: s[4], reverse=True)
        ey_pts, ex_pts = np.where(edge_bin > 0)
        res_lines = []
        for ax1, ay1, ax2, ay2, alen, aang in merged[:14]:
            if len(ex_pts) >= 8 and alen >= min_len * 0.8:
                vx0, vy0 = ax2 - ax1, ay2 - ay1
                ln0 = math.hypot(vx0, vy0)
                if ln0 > 1e-4:
                    ux0, uy0 = vx0 / ln0, vy0 / ln0
                    dxp = ex_pts - ax1
                    dyp = ey_pts - ay1
                    proj = dxp * ux0 + dyp * uy0
                    perp = np.abs(-uy0 * dxp + ux0 * dyp)
                    sel = (perp <= max(2.2, 0.4 * px_per_mm)) & (proj >= -4.0) & (proj <= ln0 + 4.0)
                    if int(sel.sum()) >= 10:
                        pts_fit = np.column_stack([ex_pts[sel], ey_pts[sel]]).astype(np.float32)
                        lvx, lvy, lx0, ly0 = cv2.fitLine(pts_fit, cv2.DIST_HUBER, 0, 0.01, 0.01).reshape(-1)
                        lvx, lvy, lx0, ly0 = float(lvx), float(lvy), float(lx0), float(ly0)
                        t_vals = (pts_fit[:, 0] - lx0) * lvx + (pts_fit[:, 1] - ly0) * lvy
                        t_lo, t_hi = float(t_vals.min()), float(t_vals.max())
                        if t_hi - t_lo >= min_len * 0.75:
                            ax1, ay1 = lx0 + lvx * t_lo, ly0 + lvy * t_lo
                            ax2, ay2 = lx0 + lvx * t_hi, ly0 + lvy * t_hi
                            ref = _refine_line_subpixel(gray_f32, ax1, ay1, ax2, ay2, n_samples=48, half_win=3)
                            if ref is not None:
                                rx1, ry1, rx2, ry2, _ = ref
                                a_old = math.degrees(math.atan2(ay2 - ay1, ax2 - ax1)) % 180.0
                                a_new = math.degrees(math.atan2(ry2 - ry1, rx2 - rx1)) % 180.0
                                da = abs(a_new - a_old)
                                if min(da, 180.0 - da) <= 4.0:
                                    ax1, ay1, ax2, ay2 = rx1, ry1, rx2, ry2
                            alen = math.hypot(ax2 - ax1, ay2 - ay1)
                            aang = math.atan2(ay2 - ay1, ax2 - ax1)
                            if aang < 0: aang += math.pi
                            if aang >= math.pi: aang -= math.pi
            step_wt, step_diff, edge_kind = _score_line_step_vs_ridge(gray_f32, ax1, ay1, ax2, ay2, bed_luma=bed_luma)
            res_lines.append((ax1, ay1, ax2, ay2, alen, aang, step_wt * tier_wt, step_diff, edge_kind))
        return res_lines

    def _is_covered_by(cand, existing):
        ax1, ay1, ax2, ay2, _, aang = cand[:6]
        mx, my = 0.5 * (ax1 + ax2), 0.5 * (ay1 + ay2)
        for ex in existing:
            da = abs(aang - ex[5])
            da = min(da, math.pi - da)
            if da < math.radians(5.0):
                kvx, kvy = ex[2] - ex[0], ex[3] - ex[1]
                kln = max(1e-4, math.hypot(kvx, kvy))
                sep_mm = abs((-kvy * (mx - ex[0]) + kvx * (my - ex[1])) / kln) / px_per_mm
                if sep_mm < 2.2:
                    return True
        return False

    def _distinct_orient_count(lines):
        angs = []
        for l in lines:
            if not any(min(abs(l[5] - a), math.pi - abs(l[5] - a)) < math.radians(20.0) for a in angs):
                angs.append(l[5])
        return len(angs)

    top = _extract_tier_lines(_strong_luma_canny(smooth), 1.00)
    # Tier 2: Adaptive Luma supplements any edge missed by Tier 1 (without displacing crisp Tier-1 lines!)
    if _distinct_orient_count(top) < 3 or len(top) < 4:
        for cand in _extract_tier_lines(_adaptive_canny_gray(smooth), 0.85):
            if not _is_covered_by(cand, top):
                top.append(cand)
    # Tier 3: Lab chroma supplements any isoluminant warm-white/cool-white edge missed by Tier 1+2 (strictly deduped!)
    if patch_rgb is not None and _distinct_orient_count(top) < 3:
        for cand in _extract_tier_lines(_lab_chroma_edges(patch_rgb), 0.72):
            if not _is_covered_by(cand, top):
                top.append(cand)

    out = []
    edges_out = []
    if top:
        # 1) Rank edges by physical distance decay + step-edge priority (demotes scratches & clusters bevel double-edges!)
        lx_cur, ly_cur = x - x0, y - y0
        max_edge_dist_px = max(24.0, 9.5 * px_per_mm)
        edge_cands = []
        for idx_t, (ax1, ay1, ax2, ay2, alen, aang, step_wt, step_diff, edge_kind) in enumerate(top):
            vx, vy = ax2 - ax1, ay2 - ay1
            ln = math.hypot(vx, vy)
            if ln < min_len:
                continue
            ux, uy = vx / ln, vy / ln
            t_proj = (lx_cur - ax1) * ux + (ly_cur - ay1) * uy
            if t_proj < -max(16.0, 4.5 * px_per_mm) or t_proj > ln + max(16.0, 4.5 * px_per_mm):
                continue
            fx, fy = ax1 + ux * t_proj, ay1 + uy * t_proj
            d_perp = math.hypot(lx_cur - fx, ly_cur - fy)
            if d_perp > max_edge_dist_px:
                continue
            d_mm = d_perp / px_per_mm
            len_eff = min(alen / px_per_mm, 12.0)
            score = len_eff * step_wt / (1.0 + d_mm * 0.65)
            edge_cands.append((score, idx_t, ax1 + x0, ay1 + y0, ax2 + x0, ay2 + y0, alen, d_perp, d_mm, aang, step_wt, step_diff, edge_kind))
        edge_cands.sort(key=lambda c: c[0], reverse=True)

        kept_edges = []
        for item in edge_cands:
            _, idx_t, gx1, gy1, gx2, gy2, alen, d_perp, d_mm, aang, step_wt, step_diff, edge_kind = item
            dup = False
            for k in kept_edges:
                da = abs(aang - k[9])
                da = min(da, math.pi - da)
                if da < math.radians(3.5):
                    mx_i, my_i = 0.5 * (gx1 + gx2), 0.5 * (gy1 + gy2)
                    kvx, kvy = k[4] - k[2], k[5] - k[3]
                    kln = max(1e-4, math.hypot(kvx, kvy))
                    sep_mm = abs((-kvy * (mx_i - k[2]) + kvx * (my_i - k[3])) / kln) / px_per_mm
                    if sep_mm < 2.2 and d_mm > 0.75:
                        dup = True
                        break
            if dup:
                continue
            kept_edges.append(item)
            if len(kept_edges) >= 6:
                break

        for _, _, gx1, gy1, gx2, gy2, alen, d_perp, d_mm, _, _, step_diff, edge_kind in kept_edges[:4]:
            edges_out.append({
                "x1": round(gx1, 2), "y1": round(gy1, 2),
                "x2": round(gx2, 2), "y2": round(gy2, 2),
                "len": round(alen, 1), "dist": round(d_perp, 2),
                "kind": edge_kind, "step": round(step_diff, 1),
            })

        # 2) Verified two-edge intersection corners: soft-weight step vs bevel-seam edges (NEVER hard-delete
        #    a long physical material bevel seam whose two sides happen to have similar gray luminance!)
        cands = []
        max_corner_dist_px = max(28.0, 9.5 * px_per_mm)
        max_end_gap_px = max(18.0, 6.5 * px_per_mm)
        for i in range(len(kept_edges)):
            eA = kept_edges[i]
            # Only skip tiny faint scratch ridges (< 6mm); keep long material bevel seams!
            if eA[12] == "ridge" and (eA[6] / px_per_mm) < 6.0 and eA[10] < 0.45:
                continue
            ax1, ay1, ax2, ay2, alen, aang = eA[2] - x0, eA[3] - y0, eA[4] - x0, eA[5] - y0, eA[6], eA[9]
            adx, ady = ax2 - ax1, ay2 - ay1
            for j in range(i + 1, len(kept_edges)):
                eB = kept_edges[j]
                if eB[12] == "ridge" and (eB[6] / px_per_mm) < 6.0 and eB[10] < 0.45:
                    continue
                bx1, by1, bx2, by2, blen, bang = eB[2] - x0, eB[3] - y0, eB[4] - x0, eB[5] - y0, eB[6], eB[9]
                da = abs(aang - bang)
                da = min(da, math.pi - da)
                if da < math.radians(35.0) or da > math.radians(145.0):
                    continue
                bdx, bdy = bx2 - bx1, by2 - by1
                denom = adx * bdy - ady * bdx
                if abs(denom) < 1e-4:
                    continue
                t = ((bx1 - ax1) * bdy - (by1 - ay1) * bdx) / denom
                ix = ax1 + t * adx
                iy = ay1 + t * ady
                gx, gy = ix + x0, iy + y0
                d_cur = math.hypot(gx - x, gy - y)
                if d_cur > max_corner_dist_px:
                    continue
                da_seg = min(math.hypot(ix - ax1, iy - ay1), math.hypot(ix - ax2, iy - ay2))
                db_seg = min(math.hypot(ix - bx1, iy - by1), math.hypot(ix - bx2, iy - by2))
                if max(da_seg, db_seg) > max_end_gap_px:
                    continue
                wA = max(0.35, eA[10])
                wB = max(0.35, eB[10])
                score = (min(alen, 12.0 * px_per_mm) + min(blen, 12.0 * px_per_mm)) * (wA + wB) * math.sin(da) / (1.0 + (d_cur / px_per_mm) * 0.45)
                cands.append((score, gx, gy, d_cur))
        cands.sort(key=lambda c: c[0], reverse=True)
        min_c_sep = max(4.0, 1.2 * px_per_mm)
        for _, gx, gy, d_cur in cands:
            if not any(math.hypot(gx - o["x"], gy - o["y"]) < min_c_sep for o in out):
                out.append({"x": round(gx, 2), "y": round(gy, 2), "dist": round(d_cur, 2), "kind": "edge_corner"})
            if len(out) >= 4:
                break

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    res = {"ok": True, "corners": out, "edges": edges_out, "elapsedMs": elapsed_ms}
    if img_key_ret:
        res["imageKey"] = img_key_ret
    return res


# ==============================================================================
# 4. SAM SEGMENT & OPENCV LSD LINES (preserved for advanced / grid modes)
# ==============================================================================
def load_sam():
    global _sam_predictor
    if _sam_predictor is not None:
        return _sam_predictor
    _unload_other_gpu_models(keep="sam")
    torch, device = get_torch()
    from segment_anything import sam_model_registry, SamPredictor
    sam_path = os.path.join(SAM_DIR, "sam_vit_b_01ec64.pth")
    if not os.path.isfile(sam_path):
        raise FileNotFoundError(f"未找到 SAM 模型: {sam_path}")
    sam = sam_model_registry["vit_b"](checkpoint=sam_path)
    sam.to(device=device)
    sam.eval()
    _sam_predictor = SamPredictor(sam)
    return _sam_predictor


def handle_sam_segment(req):
    global _sam_embed_hash, _sam_img_shape
    t0 = time.perf_counter()
    rgba, raw_bytes = decode_image(req["image"])
    h, w = rgba.shape[:2]
    rgb = rgba[:, :, :3]
    points = req.get("points") or []
    if not points:
        raise ValueError("至少需要 1 个点击坐标")

    max_side = 1280
    scale = 1.0
    work_rgb = rgb
    if max(h, w) > max_side:
        scale = max_side / float(max(h, w))
        nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        work_rgb = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_AREA)
    wh, ww = work_rgb.shape[:2]

    img_hash = hashlib.sha256(raw_bytes).hexdigest()[:24] + f"_{ww}x{wh}"
    predictor = load_sam()
    torch, _ = get_torch()
    with torch.no_grad():
        if _sam_embed_hash != img_hash:
            predictor.set_image(work_rgb)
            _sam_embed_hash = img_hash
            _sam_img_shape = (ww, wh)
        coords = np.array([[float(p[0]) * scale, float(p[1]) * scale] for p in points], dtype=np.float32)
        labels = np.array([int(p[2]) if len(p) > 2 else 1 for p in points], dtype=np.int32)
        masks, scores, _ = predictor.predict(point_coords=coords, point_labels=labels, multimask_output=True)

    total_px = float(ww * wh)
    best_idx = int(np.argmax(scores))
    cands = [(float(scores[i]), float(masks[i].sum()) / total_px, i) for i in range(len(masks))
             if 0.0004 <= float(masks[i].sum()) / total_px <= 0.80]
    if cands:
        cands.sort(key=lambda x: x[0], reverse=True)
        best_idx = cands[0][2]

    mask_u8 = (masks[best_idx].astype(np.uint8)) * 255
    mask_u8 = cv2.morphologyEx(mask_u8, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    mask_u8 = cv2.morphologyEx(mask_u8, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    contours, _ = cv2.findContours(mask_u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not contours:
        raise RuntimeError("未检测到实物轮廓")
    cnt = max(contours, key=cv2.contourArea)
    area = float(cv2.contourArea(cnt))
    rect = cv2.minAreaRect(cnt)
    (rcx, rcy), (rw, rh), rangle = rect
    if rangle < -45.0:
        rangle += 90.0; rw, rh = rh, rw
    elif rangle > 45.0:
        rangle -= 90.0; rw, rh = rh, rw
    if abs(rangle) < 0.25:
        rangle = 0.0
    perim = float(cv2.arcLength(cnt, True))
    circ = (4.0 * math.pi * area / (perim * perim)) if perim > 1 else 0.0
    is_circle = bool(circ >= 0.85 and (min(rw, rh) / max(1.0, max(rw, rh))) >= 0.90)
    approx = cv2.approxPolyDP(cnt, max(1.0, 0.0025 * perim), True).reshape(-1, 2)
    inv = 1.0 / scale
    poly = [[round(float(pt[0]) * inv, 2), round(float(pt[1]) * inv, 2)] for pt in approx]
    return {
        "ok": True,
        "score": round(float(scores[best_idx]), 4),
        "isCircle": is_circle,
        "obb": {"cx": round(float(rcx) * inv, 2), "cy": round(float(rcy) * inv, 2), "w": round(float(rw) * inv, 2), "h": round(float(rh) * inv, 2), "angle": round(float(rangle), 3)},
        "poly": poly,
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


def _merge_collinear_lines(segments, angle_tol_deg=3.5, dist_tol=4.5, gap_tol=12.0):
    if not segments:
        return []
    items = []
    for x1, y1, x2, y2 in segments:
        dx, dy = x2 - x1, y2 - y1
        ln = math.hypot(dx, dy)
        if ln < 2.0:
            continue
        ang = math.atan2(dy, dx)
        if ang < 0:
            ang += math.pi
        if ang >= math.pi:
            ang -= math.pi
        items.append([x1, y1, x2, y2, ang, ln])
    items.sort(key=lambda s: s[5], reverse=True)
    used = [False] * len(items)
    ang_tol = math.radians(angle_tol_deg)
    merged = []
    for i in range(len(items)):
        if used[i]:
            continue
        used[i] = True
        x1, y1, x2, y2, ang, ln = items[i]
        ux, uy = math.cos(ang), math.sin(ang)
        nx, ny = -uy, ux
        c_off = ((x1 + x2) * 0.5) * nx + ((y1 + y2) * 0.5) * ny
        t_a, t_b = sorted((x1 * ux + y1 * uy, x2 * ux + y2 * uy))
        cluster = [(t_a, t_b, c_off, ln)]
        changed = True
        while changed:
            changed = False
            lo, hi = min(c[0] for c in cluster), max(c[1] for c in cluster)
            wsum = sum(c[3] for c in cluster)
            mean_c = sum(c[2] * c[3] for c in cluster) / wsum
            for j in range(len(items)):
                if used[j]:
                    continue
                jx1, jy1, jx2, jy2, jang, jln = items[j]
                da = abs(jang - ang)
                if min(da, math.pi - da) > ang_tol:
                    continue
                jc1, jc2 = jx1 * nx + jy1 * ny, jx2 * nx + jy2 * ny
                if max(abs(jc1 - mean_c), abs(jc2 - mean_c)) > dist_tol:
                    continue
                jt1, jt2 = sorted((jx1 * ux + jy1 * uy, jx2 * ux + jy2 * uy))
                if jt2 < lo - gap_tol or jt1 > hi + gap_tol:
                    continue
                used[j] = True
                cluster.append((jt1, jt2, (jc1 + jc2) * 0.5, jln))
                changed = True
        lo, hi = min(c[0] for c in cluster), max(c[1] for c in cluster)
        wsum = sum(c[3] for c in cluster)
        mean_c = sum(c[2] * c[3] for c in cluster) / wsum
        mx1, my1 = lo * ux + mean_c * nx, lo * uy + mean_c * ny
        mx2, my2 = hi * ux + mean_c * nx, hi * uy + mean_c * ny
        merged.append((mx1, my1, mx2, my2, math.hypot(mx2 - mx1, my2 - my1), ang))
    return merged


def _snap_angle_segment(x1, y1, x2, y2, snap_deg=4.5):
    cx, cy = (x1 + x2) * 0.5, (y1 + y2) * 0.5
    dx, dy = x2 - x1, y2 - y1
    ln = math.hypot(dx, dy)
    if ln < 1e-3:
        return x1, y1, x2, y2
    deg = math.degrees(math.atan2(dy, dx)) % 180.0
    for target in (0.0, 45.0, 90.0, 135.0, 180.0):
        if abs(deg - target) <= snap_deg:
            rad = math.radians(0.0 if target == 180.0 else target)
            ux, uy = math.cos(rad) * (ln * 0.5), math.sin(rad) * (ln * 0.5)
            return cx - ux, cy - uy, cx + ux, cy + uy
    return x1, y1, x2, y2


def handle_extract_lines(req):
    t0 = time.perf_counter()
    rgba, _ = decode_image(req["image"])
    h, w = rgba.shape[:2]
    rgb = rgba[:, :, :3]
    alpha = rgba[:, :, 3]
    rois = req.get("rois") or [{"x": 0, "y": 0, "w": w, "h": h}]
    min_len = float(req.get("minLen", 24))
    gap_tol = float(req.get("mergeGap", 14))
    angle_snap = bool(req.get("angleSnap", True))
    only_ortho = bool(req.get("onlyOrtho", True))
    gray_full = np.where(alpha > 20, cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY), 255).astype(np.uint8)
    lsd = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
    all_lines = []
    for roi in rois:
        rx = max(0, min(w - 1, int(round(float(roi.get("x", 0))))))
        ry = max(0, min(h - 1, int(round(float(roi.get("y", 0))))))
        rw = max(4, min(w - rx, int(round(float(roi.get("w", w))))))
        rh = max(4, min(h - ry, int(round(float(roi.get("h", h))))))
        patch = cv2.GaussianBlur(gray_full[ry:ry + rh, rx:rx + rw], (3, 3), 0.7)
        detected = lsd.detect(patch)[0]
        segs = []
        if detected is not None:
            for row in detected.reshape(-1, 4):
                x1, y1, x2, y2 = float(row[0]), float(row[1]), float(row[2]), float(row[3])
                if math.hypot(x2 - x1, y2 - y1) >= max(8.0, min_len * 0.35):
                    segs.append((x1, y1, x2, y2))
        for x1, y1, x2, y2, ln, ang in _merge_collinear_lines(segs, 3.5, 4.0, gap_tol):
            if ln < min_len:
                continue
            deg = math.degrees(ang) % 180.0
            if only_ortho and min(abs(deg), abs(deg - 90), abs(deg - 180), abs(deg - 45), abs(deg - 135)) > 6.5:
                continue
            if angle_snap:
                x1, y1, x2, y2 = _snap_angle_segment(x1, y1, x2, y2, 5.0)
            all_lines.append((clamp_f(x1, 0, rw) + rx, clamp_f(y1, 0, rh) + ry, clamp_f(x2, 0, rw) + rx, clamp_f(y2, 0, rh) + ry))
    out_lines = [
        {"id": f"L{i}", "x1": round(x1, 2), "y1": round(y1, 2), "x2": round(x2, 2), "y2": round(y2, 2)}
        for i, (x1, y1, x2, y2, ln, _) in enumerate(_merge_collinear_lines(all_lines, 3.0, 5.0, gap_tol * 0.7)) if ln >= min_len
    ]
    return {"ok": True, "lines": out_lines, "circles": [], "width": w, "height": h, "elapsedMs": int((time.perf_counter() - t0) * 1000)}


def clamp_f(v, lo, hi):
    return max(float(lo), min(float(hi), float(v)))


def get_vram_info():
    """Return (free_mb, total_mb) on CUDA GPU, or (0, 0) if unavailable."""
    try:
        torch, dev = get_torch()
        if dev.type == "cuda" and hasattr(torch.cuda, "mem_get_info"):
            free_b, total_b = torch.cuda.mem_get_info(0)
            return int(free_b // (1024 * 1024)), int(total_b // (1024 * 1024))
    except Exception:
        pass
    return 0, 0


def handle_health(_req):
    models, has_sam, has_lineart = list_available_models()
    gpu_name, cuda_ok = None, False
    vram_free_mb, vram_total_mb = 0, 0
    try:
        torch, _ = get_torch()
        cuda_ok = bool(torch.cuda.is_available())
        if cuda_ok:
            gpu_name = torch.cuda.get_device_name(0)
            vram_free_mb, vram_total_mb = get_vram_info()
    except Exception:
        pass
    re_st = relief_engine.get_engine_status()
    return {
        "ok": True, "version": "5.4.0", "reliefEngineVersion": "8.2", "cuda": cuda_ok, "gpu": gpu_name,
        "vramFreeMb": vram_free_mb, "vramTotalMb": vram_total_mb,
        "upscaleModels": models, "sam": has_sam, "aiLineart": has_lineart, "vtracer": True, "rapidocr": True,
        "depthPro": re_st["depthPro"],
        "da2Large": re_st["da2Large"],
        "stableNormal": re_st["stableNormal"],
        "birefnetProvider": re_st.get("birefnetProvider", "CPUExecutionProvider"),
        "comfy25d": re_st["comfy25d"],
        "cachedGeos": re_st["cachedGeos"],
        "opencv": cv2.__version__,
    }


# ==============================================================================
# 5. MODULAR 3-LAYER RELIEF ENGINE BINDING (relief_engine.py v7.0)
# ==============================================================================
def _init_relief_engine():
    relief_engine.init_env({
        "COMFY_ROOT": COMFY_ROOT,
        "COMFY_MODELS": COMFY_MODELS,
        "DEPTH_DIR": DEPTH_DIR,
        "DEPTHPRO_DIR": DEPTHPRO_DIR,
        "STABLENORMAL_SRC": STABLENORMAL_SRC,
        "YOSO_NORMAL_DIR": YOSO_NORMAL_DIR,
        "REMBG_DIR": REMBG_DIR,
        "FACE_YOLO_PATH": FACE_YOLO_PATH,
        "AUX_SRC": AUX_SRC,
        "get_torch": get_torch,
        "unload_other_gpu_models": _unload_other_gpu_models,
        "get_vram_info": get_vram_info,
        "emit_progress": emit_progress,
        "decode_image": decode_image,
        "encode_png": encode_png,
        "load_sam": load_sam,
    })


_init_relief_engine()


def handle_relief_gen(req):
    return relief_engine.handle_relief_gen(req)


def handle_relief_solve(req):
    return relief_engine.handle_relief_solve(req)


def handle_relief_sam_pick(req):
    return relief_engine.handle_relief_sam_pick(req)


def handle_relief_varnish(req):
    return relief_engine.handle_relief_varnish(req)


def handle_comfy_status(_req):
    return {"ok": True, **relief_engine.check_comfy_status(timeout=0.9)}


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            cmd = req.get("cmd")
            if cmd == "health":
                res = handle_health(req)
            elif cmd == "upscale":
                res = handle_upscale(req)
            elif cmd == "vectorize":
                res = handle_vectorize(req)
            elif cmd == "corner_snap":
                res = handle_corner_snap(req)
            elif cmd == "auto_align":
                res = handle_auto_align(req)
            elif cmd == "smart_edge":
                res = handle_smart_edge(req)
            elif cmd == "center_align":
                res = handle_center_align(req)
            elif cmd == "relief_gen":
                res = handle_relief_gen(req)
            elif cmd == "relief_solve":
                res = handle_relief_solve(req)
            elif cmd == "relief_sam_pick":
                res = handle_relief_sam_pick(req)
            elif cmd == "relief_varnish":
                res = handle_relief_varnish(req)
            elif cmd == "comfy_status":
                res = handle_comfy_status(req)
            elif cmd == "sam_segment":
                res = handle_sam_segment(req)
            elif cmd == "extract_lines":
                res = handle_extract_lines(req)
            elif cmd == "release_vram":
                release_vram()
                res = {"ok": True}
            else:
                res = {"ok": False, "error": f"未知命令: {cmd}"}
        except Exception as e:
            res = {"ok": False, "error": str(e), "trace": traceback.format_exc(limit=4)}
        res["id"] = req_id
        sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
