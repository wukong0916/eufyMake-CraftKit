#!/usr/bin/env python3
"""
Unified v8.0 Float32 3D Sculptural Relief Engine for eufyMake Studio
--------------------------------------------------------------------
Layer 1 (Stage A — Unified DepthPro-1536 × DA2-Large-644 + StableNormal YOSO v1.8.1 + Overlapped BiRefNet):
  - Overlaps BiRefNet CPU matting concurrently with GPU depth inference (zero added cold latency).
  - Frequency-fuses DA2-Large-644 macro volume (0.58 low / 0.22 high, unloaded right after inference for
    clean 12GB VRAM) with DepthPro-1536 crisp boundaries, paired with StableNormal YOSO v1.8.1 3D normals.
  - Optional ComfyUI (127.0.0.1:8188) Dual-Track 2.5D Sculptural Proxy remains supported if explicitly requested.
  - Caches lossless Float32/Float16 geometry packages in RAM LRU (transparent sub-second re-solving!).

Layer 2 (Stage B — Sub-Second <0.7s DCT-II Multi-Band Sculptural Solver, 0 GPU):
  - Exact DCT-II Neumann solvers @ max_work=1280 (5x faster than mirrored FFT, full micro-detail sharpness).
  - Strictly monotonic Fattal bas-relief hierarchy + resolution-invariant multi-band 3D normal enhancement.
  - Two-zone porcelain face protector (silky resin faces, razor-sharp hair/hands/garments).
  - Full-utilization C1 dynamic range mapping + automatic 53° print-safe anisotropic cliff guard.
  - Physical slope-angle diagnostics & auto anti-graying color-protection recommendations.

Layer 3 (Smart Material & Semantic Assistants):
  - SAM Click-to-Segment (`handle_relief_sam_pick`): caches high-res semantic masks inside GeoPackage.
  - Smart Selective UV Gloss Varnish (`handle_relief_varnish`): eyes/lips/gems/specular highlights glossy
    while keeping matte skin & cloth matte.
"""
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import base64
import gc
import hashlib
import io
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import cv2
import numpy as np
from PIL import Image

try:
    from scipy.fft import rfft2 as _sp_rfft2, irfft2 as _sp_irfft2, dctn as _sp_dctn, idctn as _sp_idctn
    def _fast_rfft2(a): return _sp_rfft2(a, workers=-1)
    def _fast_irfft2(a, s): return _sp_irfft2(a, s=s, workers=-1)
    def _fast_dctn(a): return _sp_dctn(a, type=2, norm="ortho", workers=-1)
    def _fast_idctn(a): return _sp_idctn(a, type=2, norm="ortho", workers=-1)
except Exception:
    def _fast_rfft2(a): return np.fft.rfft2(a)
    def _fast_irfft2(a, s): return np.fft.irfft2(a, s=s)
    _fast_dctn = None
    _fast_idctn = None


# ==============================================================================
# Shared Host Environment & Lazy Model Handles
# ==============================================================================
_ENV = {}

_depth_model = None
_depth_arch = None
_depthpro_proc = None
_depthpro_model = None
_stablenormal_pipe = None
_birefnet_sess = None
_birefnet_provider = "CPUExecutionProvider"
_face_yolo = None

# Ordered LRU Float32 Geometry Package Cache (max 4 full images in RAM ~100MB)
_GEO_CACHE = OrderedDict()
_GEO_CACHE_MAX = 4
_IMG_TO_LAST_GEO = {}

# Auxiliary small caches
_birefnet_raw_cache = OrderedDict()
_birefnet_cache = {}
_depth_cache = {}
_normal_cache = {}
_face_boxes_cache = {}


def _image_fingerprint(rgb, alpha=None):
    """Fast (<0.3ms) full-image content fingerprint avoiding top-row collision bugs."""
    thumb = cv2.resize(rgb, (128, 128), interpolation=cv2.INTER_AREA)
    h = hashlib.sha256(thumb.tobytes())
    h.update(f"{rgb.shape[0]}x{rgb.shape[1]}".encode("ascii"))
    if alpha is not None:
        a_thumb = cv2.resize(alpha, (64, 64), interpolation=cv2.INTER_AREA)
        h.update(a_thumb.tobytes())
    return h.hexdigest()[:24]


def _fast_percentile(arr, q, mask=None):
    """Subsampled percentile for large 2D float arrays (10x faster at 2400x2400, <0.001 error)."""
    if mask is not None:
        if arr.ndim == 2 and arr.size > 500_000:
            step = 2 if arr.size <= 2_500_000 else 3
            sub_m = mask[::step, ::step]
            if int(sub_m.sum()) >= 512:
                vals = arr[::step, ::step][sub_m]
                return np.percentile(vals, q)
        vals = arr[mask] if int(mask.sum()) > 0 else arr.reshape(-1)
        return np.percentile(vals, q)
    if arr.ndim == 2 and arr.size > 500_000:
        step = 2 if arr.size <= 2_500_000 else 3
        return np.percentile(arr[::step, ::step], q)
    return np.percentile(arr, q)

# Local SAM embedding cache keyed by geo_key (so repeat clicks take <40ms!)
_sam_relief_embed_key = None
_sam_relief_work_shape = None


def init_env(env_dict):
    """Bind host paths & helpers from vision-worker.py."""
    _ENV.clear()
    _ENV.update(env_dict)


def _path(key, default=""):
    return _ENV.get(key, default)


def _get_torch():
    return _ENV["get_torch"]()


def _unload_other(keep=None):
    return _ENV["unload_other_gpu_models"](keep=keep)


def _get_vram_info():
    return _ENV["get_vram_info"]()


def _emit_progress(job_id, pct, stage):
    return _ENV["emit_progress"](job_id, pct, stage)


def _decode_image(b64_str):
    return _ENV["decode_image"](b64_str)


def _encode_png(arr):
    return _ENV["encode_png"](arr)


def _load_sam():
    return _ENV["load_sam"]()


def unload_models(keep_set):
    """Release relief GPU models not in keep_set. Called by vision-worker._unload_other_gpu_models."""
    global _depth_model, _depthpro_model, _depthpro_proc, _stablenormal_pipe
    freed = False
    if "depth" not in keep_set and _depth_model is not None:
        _depth_model = None
        freed = True
    if "depthpro" not in keep_set and _depthpro_model is not None:
        _depthpro_model = None
        _depthpro_proc = None
        freed = True
    if "stablenormal" not in keep_set and _stablenormal_pipe is not None:
        _stablenormal_pipe = None
        freed = True
    return freed


# ==============================================================================
# Model Availability & Loaders
# ==============================================================================
def has_depthpro():
    return os.path.isfile(os.path.join(_path("DEPTHPRO_DIR"), "model.safetensors"))


def has_da2_large():
    d = _path("DEPTH_DIR")
    return os.path.isfile(os.path.join(d, "depth_anything_v2_vitl.pth")) or os.path.isfile(os.path.join(d, "depth_anything_v2_vits.pth"))


def has_stablenormal():
    return (
        os.path.isfile(os.path.join(_path("YOSO_NORMAL_DIR"), "model_index.json"))
        and os.path.isfile(os.path.join(_path("STABLENORMAL_SRC"), "nirne", "pipeline_yoso_normal.py"))
    )


def check_comfy_status(timeout=0.8):
    """Quick non-blocking check whether local ComfyUI server (127.0.0.1:8188) is reachable."""
    url = os.environ.get("EM_COMFY_URL", "http://127.0.0.1:8188").rstrip("/")
    try:
        req = urllib.request.Request(url + "/system_stats", method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                models_root = _path("COMFY_MODELS")
                ckpt = os.path.isfile(os.path.join(models_root, "checkpoints", "NoobAI-XL-v1.1.safetensors"))
                cn = os.path.isfile(os.path.join(models_root, "controlnet", "xinsir_union_sdxl_promax.safetensors"))
                return {
                    "online": True,
                    "url": url,
                    "ready25d": bool(ckpt and cn),
                    "version": (data.get("system") or {}).get("comfyui_version", ""),
                }
    except Exception:
        pass
    return {"online": False, "url": url, "ready25d": False}


def _has_gpu_headroom(min_free_mb=4000):
    """Prevent OOM crashes or 5-minute CPU freezes on low-VRAM / non-NVIDIA laptops."""
    try:
        torch, device = _get_torch()
        if device.type != "cuda":
            return False
        if hasattr(torch.cuda, "mem_get_info"):
            free_b, _ = torch.cuda.mem_get_info(0)
            return (free_b // (1024 * 1024)) >= min_free_mb
        return True
    except Exception:
        return False


def load_stablenormal():
    global _stablenormal_pipe
    if _stablenormal_pipe is not None:
        return _stablenormal_pipe
    if not has_stablenormal() or not _has_gpu_headroom(4200):
        return None
    _unload_other(keep="stablenormal")
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    sn_src = _path("STABLENORMAL_SRC")
    yoso_dir = _path("YOSO_NORMAL_DIR")
    if sn_src not in sys.path:
        sys.path.insert(0, sn_src)
    cn_dir = os.path.join(yoso_dir, "controlnet")
    if cn_dir not in sys.path:
        sys.path.insert(0, cn_dir)
    try:
        import diffusers.models.controlnets.controlnet as _cn_mod
        sys.modules.setdefault("diffusers.models.controlnet", _cn_mod)
    except Exception:
        pass
    torch, device = _get_torch()
    from nirne.pipeline_yoso_normal import YOSONormalsPipeline
    dtype = torch.float16 if device.type == "cuda" else torch.float32
    pipe = YOSONormalsPipeline.from_pretrained(
        yoso_dir,
        variant="fp16",
        torch_dtype=dtype,
        trust_remote_code=True,
        t_start=0,
        local_files_only=True,
    ).to(device)
    try:
        pipe.vae.enable_slicing()
    except Exception:
        pass
    try:
        pipe.enable_attention_slicing()
    except Exception:
        pass
    _stablenormal_pipe = pipe
    return _stablenormal_pipe


def load_depthpro():
    global _depthpro_proc, _depthpro_model
    if _depthpro_model is not None and _depthpro_proc is not None:
        return _depthpro_proc, _depthpro_model
    if not has_depthpro() or not _has_gpu_headroom(3800):
        return None, None
    _unload_other(keep="depthpro")
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    torch, device = _get_torch()
    from transformers import DepthProImageProcessor, DepthProForDepthEstimation
    dp_dir = _path("DEPTHPRO_DIR")
    proc = DepthProImageProcessor.from_pretrained(dp_dir, local_files_only=True)
    dtype = torch.float16 if device.type == "cuda" else torch.float32
    model = DepthProForDepthEstimation.from_pretrained(dp_dir, dtype=dtype, local_files_only=True)
    model.to(device).eval()
    _depthpro_proc = proc
    _depthpro_model = model
    return _depthpro_proc, _depthpro_model


def load_depth_anything_v2():
    global _depth_model, _depth_arch
    if _depth_model is not None:
        return _depth_model, _depth_arch
    _unload_other(keep="depth")
    aux_src = _path("AUX_SRC")
    if aux_src not in sys.path:
        sys.path.insert(0, aux_src)
    torch, device = _get_torch()
    from custom_controlnet_aux.depth_anything_v2.dpt import DepthAnythingV2
    d_dir = _path("DEPTH_DIR")
    vitl = os.path.join(d_dir, "depth_anything_v2_vitl.pth")
    vits = os.path.join(d_dir, "depth_anything_v2_vits.pth")
    use_large = os.path.isfile(vitl) and (device.type == "cuda" or not os.path.isfile(vits))
    if use_large:
        model = DepthAnythingV2(encoder="vitl", features=256, out_channels=[256, 512, 1024, 1024])
        try:
            sd = torch.load(vitl, map_location="cpu", weights_only=True, mmap=True)
            model.load_state_dict(sd, assign=True)
        except Exception:
            model.load_state_dict(torch.load(vitl, map_location="cpu"))
        _depth_arch = "DA2-Large-335M"
    elif os.path.isfile(vits):
        model = DepthAnythingV2(encoder="vits", features=64, out_channels=[48, 96, 192, 384])
        try:
            sd = torch.load(vits, map_location="cpu", weights_only=True, mmap=True)
            model.load_state_dict(sd, assign=True)
        except Exception:
            model.load_state_dict(torch.load(vits, map_location="cpu"))
        _depth_arch = "DA2-Small-25M"
    else:
        raise FileNotFoundError(f"未找到 Depth Anything V2 权重: {vitl}")
    model.to(device).eval()
    _depth_model = model
    return _depth_model, _depth_arch


def load_birefnet():
    global _birefnet_sess, _birefnet_provider
    if _birefnet_sess is not None:
        return _birefnet_sess
    model_path = os.path.join(_path("REMBG_DIR"), "birefnet_lite.onnx")
    if not os.path.isfile(model_path):
        return None
    import onnxruntime as ort
    avail = ort.get_available_providers()
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    if "CUDAExecutionProvider" in avail:
        cuda_opts = {
            "device_id": 0,
            "arena_extend_strategy": "kSameAsRequested",
            "gpu_mem_limit": str(2 * 1024 * 1024 * 1024),
        }
        try:
            _birefnet_sess = ort.InferenceSession(
                model_path, sess_options=opts,
                providers=[("CUDAExecutionProvider", cuda_opts), "CPUExecutionProvider"],
            )
            _birefnet_provider = _birefnet_sess.get_providers()[0]
            return _birefnet_sess
        except Exception:
            pass
    cpus = os.cpu_count() or 8
    # Cap at 12 threads so GPU CUDA dispatch & OS UI stay completely stutter-free during Stage A overlap
    opts.intra_op_num_threads = max(4, min(12, cpus - 4 if cpus >= 12 else cpus))
    opts.inter_op_num_threads = 1
    try:
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        opts.add_session_config_entry("session.set_denormal_as_zero", "1")
    except Exception:
        pass
    _birefnet_sess = ort.InferenceSession(model_path, sess_options=opts, providers=["CPUExecutionProvider"])
    _birefnet_provider = "CPUExecutionProvider"
    return _birefnet_sess


# ==============================================================================
# Core Geometric & Filtering Primitives
# ==============================================================================
def _fast_guided_filter_gray(guide_f32, src_f32, r=12, eps=1e-3):
    k = (2 * r + 1, 2 * r + 1)
    mean_I = cv2.boxFilter(guide_f32, cv2.CV_32F, k)
    mean_p = cv2.boxFilter(src_f32, cv2.CV_32F, k)
    mean_II = cv2.boxFilter(guide_f32 * guide_f32, cv2.CV_32F, k)
    mean_Ip = cv2.boxFilter(guide_f32 * src_f32, cv2.CV_32F, k)
    var_I = np.maximum(0.0, mean_II - mean_I * mean_I)
    cov_Ip = mean_Ip - mean_I * mean_p
    a = cov_Ip / (var_I + eps)
    b = mean_p - a * mean_I
    mean_a = cv2.boxFilter(a, cv2.CV_32F, k)
    mean_b = cv2.boxFilter(b, cv2.CV_32F, k)
    return mean_a * guide_f32 + mean_b


def _resize_mult64_pil(pil_img, max_res=1024):
    w, h = pil_img.size
    k = float(max_res) / float(max(1, max(w, h)))
    nw = max(64, int(round((w * k) / 64.0)) * 64)
    nh = max(64, int(round((h * k) / 64.0)) * 64)
    return pil_img.resize((nw, nh), Image.Resampling.LANCZOS)


def _detect_face_boxes_cpu(rgb):
    global _face_yolo
    fpath = _path("FACE_YOLO_PATH")
    if not fpath or not os.path.isfile(fpath):
        return []
    try:
        if _face_yolo is None:
            os.environ["ULTRALYTICS_OFFLINE"] = "1"
            os.environ["YOLO_VERBOSE"] = "False"
            from ultralytics import YOLO
            _face_yolo = YOLO(fpath)
        oh, ow = rgb.shape[:2]
        sc = min(1.0, 1024.0 / float(max(oh, ow)))
        inp = cv2.resize(rgb, (max(64, int(round(ow * sc))), max(64, int(round(oh * sc)))), interpolation=cv2.INTER_AREA) if sc < 1.0 else rgb
        res = _face_yolo.predict(inp, conf=0.22, imgsz=640, device="cpu", verbose=False)
        inv = 1.0 / sc
        boxes = []
        for r in res:
            if r.boxes is None:
                continue
            for b in r.boxes.xyxy.cpu().numpy():
                x1, y1, x2, y2 = [float(v) * inv for v in b]
                if (x2 - x1) >= 16 and (y2 - y1) >= 16:
                    boxes.append((x1, y1, x2, y2))
        return boxes
    except Exception:
        return []


def _get_face_boxes_cached(rgb_up):
    oh, ow = rgb_up.shape[:2]
    ck = _image_fingerprint(rgb_up) + f"_{ow}x{oh}"
    if ck in _face_boxes_cache:
        return _face_boxes_cache[ck]
    boxes = _detect_face_boxes_cpu(rgb_up)
    if len(_face_boxes_cache) >= 4:
        _face_boxes_cache.clear()
    _face_boxes_cache[ck] = boxes
    return boxes


def _run_yoso_single(pipe, rgb_u8, alpha_u8, target_hw, resolution=1024):
    oh, ow = target_hw
    a_f = (alpha_u8.astype(np.float32) / 255.0)[:, :, None]
    comp = np.clip(rgb_u8.astype(np.float32) * a_f + 255.0 * (1.0 - a_f), 0, 255).astype(np.uint8)
    pil_in = _resize_mult64_pil(Image.fromarray(comp), max_res=resolution)
    torch, dev = _get_torch()
    with torch.inference_mode():
        out = pipe(pil_in, match_input_resolution=True)
    pred = out.prediction[0]
    if pred.ndim == 3 and pred.shape[0] == 3 and pred.shape[2] != 3:
        pred = np.transpose(pred, (1, 2, 0))
    pred = cv2.resize(pred.astype(np.float32), (ow, oh), interpolation=cv2.INTER_CUBIC)
    pred = pred / (np.linalg.norm(pred, axis=2, keepdims=True) + 1e-6)
    del out
    if dev.type == "cuda":
        torch.cuda.empty_cache()
    return pred


def infer_stablenormal_normals(rgb_up, alpha_up, ow, oh, hd_faces=True, face_boxes=None, job_id=None):
    if not has_stablenormal():
        return None
    ck = _image_fingerprint(rgb_up, alpha_up) + f"_{ow}x{oh}_hf{int(bool(hd_faces))}"
    if ck in _normal_cache:
        return _normal_cache[ck]

    pipe = load_stablenormal()
    if pipe is None:
        return None

    _emit_progress(job_id, 52, "AI 3D 表面立体雕塑…")
    n_xyz = _run_yoso_single(pipe, rgb_up, alpha_up, (oh, ow), resolution=1024)

    if hd_faces:
        boxes = face_boxes if face_boxes is not None else _get_face_boxes_cached(rgb_up)
        small_boxes = [
            b for b in boxes
            if (b[2] - b[0]) >= 20 and (b[3] - b[1]) >= 20 and max((b[2] - b[0]) / float(ow), (b[3] - b[1]) / float(oh)) <= 0.24
        ][:4]
        for idx, b in enumerate(small_boxes):
            x1, y1, x2, y2 = [float(v) for v in b]
            bw, bh = x2 - x1, y2 - y1
            cx, cy = 0.5 * (x1 + x2), 0.5 * (y1 + y2)
            rad = max(bw, bh) * 1.45
            cx0, cx1 = max(0, int(round(cx - rad))), min(ow, int(round(cx + rad)))
            cy0, cy1 = max(0, int(round(cy - rad))), min(oh, int(round(cy + rad)))
            cw, ch = cx1 - cx0, cy1 - cy0
            if cw < 48 or ch < 48:
                continue
            pct = 58 + int(22 * (idx / float(max(1, len(small_boxes)))))
            _emit_progress(job_id, pct, f"人脸细节精雕 ({idx + 1}/{len(small_boxes)})…")
            n_crop = _run_yoso_single(pipe, rgb_up[cy0:cy1, cx0:cx1], alpha_up[cy0:cy1, cx0:cx1], (ch, cw), resolution=768)
            base_patch = n_xyz[cy0:cy1, cx0:cx1]
            sig_align = max(6.0, min(bw, bh) * 0.22)
            low_base = cv2.GaussianBlur(base_patch, (0, 0), sig_align)
            low_crop = cv2.GaussianBlur(n_crop, (0, 0), sig_align)
            n_aligned = n_crop + (low_base - low_crop) * 0.85
            n_aligned = n_aligned / (np.linalg.norm(n_aligned, axis=2, keepdims=True) + 1e-6)
            yy, xx = np.mgrid[cy0:cy1, cx0:cx1].astype(np.float32)
            rx, ry = max(1.0, bw * 0.92), max(1.0, bh * 0.96)
            r2 = ((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2
            w = np.clip((1.15 - r2) / 0.55, 0.0, 1.0)
            w = (w * w * (3.0 - 2.0 * w))[:, :, None]
            blended = base_patch * (1.0 - w) + n_aligned * w
            n_xyz[cy0:cy1, cx0:cx1] = blended / (np.linalg.norm(blended, axis=2, keepdims=True) + 1e-6)

    if len(_normal_cache) >= 3:
        _normal_cache.clear()
    _normal_cache[ck] = n_xyz.astype(np.float16)
    return _normal_cache[ck]


def _infer_birefnet_raw(rgb, alpha):
    """Run fixed 1024x1024 BiRefNet ONNX inference once per image and cache resolution-independently.
    Thread-safe to overlap on CPU concurrently with GPU Depth inference!"""
    sess = load_birefnet()
    if sess is None:
        return None
    has_real_alpha = bool(alpha is not None and float((alpha < 24).mean()) > 0.025)
    if has_real_alpha:
        a3 = (alpha.astype(np.float32) / 255.0)[:, :, None]
        rgb_in = np.clip(rgb.astype(np.float32) * a3 + 18.0 * (1.0 - a3), 0, 255).astype(np.uint8)
    else:
        rgb_in = rgb

    raw_key = _image_fingerprint(rgb_in, alpha if has_real_alpha else None)
    if raw_key in _birefnet_raw_cache:
        _birefnet_raw_cache.move_to_end(raw_key)
        return _birefnet_raw_cache[raw_key].astype(np.float32)

    inp_rgb = cv2.resize(rgb_in, (1024, 1024), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    x = ((inp_rgb - mean) / std).transpose(2, 0, 1)[None, ...].astype(np.float32)
    in_name = sess.get_inputs()[0].name
    out = sess.run(None, {in_name: x})[0]
    matte = np.squeeze(out).astype(np.float32)
    if float(matte.min()) < -0.05 or float(matte.max()) > 1.05:
        matte = 1.0 / (1.0 + np.exp(-np.clip(matte, -20.0, 20.0)))
    matte = np.clip(matte, 0.0, 1.0).astype(np.float32)

    _birefnet_raw_cache[raw_key] = matte.astype(np.float16)
    _birefnet_raw_cache.move_to_end(raw_key)
    while len(_birefnet_raw_cache) > 6:
        _birefnet_raw_cache.popitem(last=False)
    return matte


def run_birefnet_matte(rgb, alpha, ow, oh, precomputed_raw=None):
    has_real_alpha = bool(float((alpha < 24).mean()) > 0.025)
    orig_a = cv2.resize(alpha, (ow, oh), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0

    if precomputed_raw is None and load_birefnet() is None:
        return (np.clip(orig_a, 0.0, 1.0), True) if has_real_alpha else (np.ones((oh, ow), dtype=np.float32), False)

    if has_real_alpha:
        a3 = (alpha.astype(np.float32) / 255.0)[:, :, None]
        rgb_in = np.clip(rgb.astype(np.float32) * a3 + 18.0 * (1.0 - a3), 0, 255).astype(np.uint8)
    else:
        rgb_in = rgb

    cache_key = _image_fingerprint(rgb_in, alpha if has_real_alpha else None) + f"_{ow}x{oh}"
    if cache_key in _birefnet_cache:
        return _birefnet_cache[cache_key]

    matte = precomputed_raw if precomputed_raw is not None else _infer_birefnet_raw(rgb, alpha)
    if matte is None:
        return (np.clip(orig_a, 0.0, 1.0), True) if has_real_alpha else (np.ones((oh, ow), dtype=np.float32), False)
    matte_up = cv2.resize(matte, (ow, oh), interpolation=cv2.INTER_CUBIC)
    rgb_up = cv2.resize(rgb_in, (ow, oh), interpolation=cv2.INTER_AREA if ow < rgb.shape[1] else cv2.INTER_LANCZOS4)
    guide = cv2.cvtColor(rgb_up, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    refined = np.clip(_fast_guided_filter_gray(guide, matte_up, r=max(3, min(8, ow // 320)), eps=2e-4), 0.0, 1.0)
    trans = (matte_up > 0.03) & (matte_up < 0.97)
    out_m = np.where(trans, refined, matte_up).astype(np.float32)

    if has_real_alpha:
        out_m = np.clip(out_m * orig_a, 0.0, 1.0)
        opaque = orig_a > 0.5
        if opaque.any():
            inner_bg_ratio = float(((out_m < 0.35) & opaque).sum()) / float(opaque.sum())
            if 0.05 <= inner_bg_ratio <= 0.92:
                res_pair = (out_m, True)
            else:
                res_pair = (np.clip(orig_a, 0.0, 1.0), True)
        else:
            res_pair = (np.clip(orig_a, 0.0, 1.0), True)
    else:
        cov = float((out_m > 0.5).mean())
        if cov < 0.02 or cov > 0.985:
            res_pair = (np.ones((oh, ow), dtype=np.float32), False)
        else:
            res_pair = (out_m, True)

    if len(_birefnet_cache) >= 4:
        _birefnet_cache.clear()
    _birefnet_cache[cache_key] = res_pair
    return res_pair


def _infer_depthpro_raw(rgb_in, ow, oh):
    proc, dp_model = load_depthpro()
    if proc is None or dp_model is None:
        return None
    torch, dev = _get_torch()
    h0, w0 = rgb_in.shape[:2]
    s_in = min(1.0, 1536.0 / float(max(h0, w0)))
    if s_in < 1.0:
        dp_rgb = cv2.resize(rgb_in, (max(64, int(round(w0 * s_in))), max(64, int(round(h0 * s_in)))), interpolation=cv2.INTER_AREA)
    else:
        dp_rgb = rgb_in
    inputs = proc(images=Image.fromarray(dp_rgb), return_tensors="pt")
    if dev.type == "cuda":
        inputs = {k: (v.to(device=dev, dtype=torch.float16) if v.is_floating_point() else v.to(dev)) for k, v in inputs.items()}
    else:
        inputs = {k: v.to(dev) for k, v in inputs.items()}
    with torch.inference_mode():
        outputs = dp_model(**inputs)
    post = proc.post_process_depth_estimation(outputs, target_sizes=[(oh, ow)])[0]
    depth_m = post["predicted_depth"].float().cpu().numpy()
    del inputs, outputs, post
    if dev.type == "cuda":
        torch.cuda.empty_cache()
    return (1.0 / np.maximum(1e-3, depth_m)).astype(np.float32)


def _infer_da2_raw(rgb_in, ow, oh):
    model, arch = load_depth_anything_v2()
    torch, dev = _get_torch()
    bgr = cv2.cvtColor(rgb_in, cv2.COLOR_RGB2BGR)
    use_amp = (dev.type == "cuda")
    with torch.inference_mode():
        if use_amp:
            with torch.amp.autocast("cuda", dtype=torch.float16):
                # 644px runs in ~0.5s with <2.9GB peak VRAM even without xFormers (1036px explodes O(N^2) eager attention!)
                d_raw = model.infer_image(bgr, input_size=644).astype(np.float32)
        else:
            d_raw = model.infer_image(bgr, input_size=518).astype(np.float32)
    if use_amp:
        torch.cuda.empty_cache()
    if d_raw.shape != (oh, ow):
        d_raw = cv2.resize(d_raw, (ow, oh), interpolation=cv2.INTER_CUBIC)
    return d_raw, arch


def infer_depth_multiscale(rgb, ow, oh, alpha=None, fuse_da2=True, job_id=None):
    """Unified v8.0 Depth: Frequency-Fused DepthPro-1536 × DA2-Large-644 (default).
    Combines DA2-Large's strong global 3D volume hierarchy (foreground hands, limbs, shadowed bright objects)
    with DepthPro's razor-sharp fine boundaries, unloading DA2 right after inference for clean 12GB VRAM."""
    has_real_alpha = bool(alpha is not None and float((alpha < 24).mean()) > 0.025)
    if has_real_alpha:
        a3 = (alpha.astype(np.float32) / 255.0)[:, :, None]
        rgb_in = np.clip(rgb.astype(np.float32) * a3 + 128.0 * (1.0 - a3), 0, 255).astype(np.uint8)
    else:
        rgb_in = rgb

    use_dp = has_depthpro()
    tag = "v8_dp_da2" if (use_dp and fuse_da2 and has_da2_large()) else ("dp" if use_dp else "da2")
    cache_key = _image_fingerprint(rgb_in) + f"_{ow}x{oh}_{tag}"
    if cache_key in _depth_cache:
        return _depth_cache[cache_key]

    def _norm01(arr):
        if has_real_alpha:
            a_m = cv2.resize(alpha, (ow, oh), interpolation=cv2.INTER_LINEAR) > 128
            lo, hi = _fast_percentile(arr, [0.5, 99.5], mask=a_m if int(a_m.sum()) > 256 else None)
        else:
            lo, hi = _fast_percentile(arr, [0.5, 99.5])
        return np.clip((arr - float(lo)) / max(1e-5, float(hi - lo)), 0.0, 1.0).astype(np.float32)

    f_dp = None
    arch = "DA2-Large-335M"
    if use_dp:
        try:
            d_dp = _infer_depthpro_raw(rgb_in, ow, oh)
            if d_dp is not None:
                f_dp = _norm01(d_dp)
                arch = "Apple DepthPro-1536"
        except Exception:
            f_dp = None

    if f_dp is not None and fuse_da2 and has_da2_large():
        try:
            _emit_progress(job_id, 40, "融合全局空间纵深层次…")
            d_da2, da2_arch = _infer_da2_raw(rgb_in, ow, oh)
            # Release DA2-Large immediately after inference so StableNormal gets clean 12GB VRAM (zero spill!)
            unload_models(set())
            gc.collect()
            torch, dev = _get_torch()
            if dev.type == "cuda":
                torch.cuda.empty_cache()
            f_da2 = _norm01(d_da2)
            # Align DA2 distribution to DepthPro via robust linear match on opaque region
            m_fit = (cv2.resize(alpha, (ow, oh), interpolation=cv2.INTER_LINEAR) > 128) if has_real_alpha else None
            q_dp = _fast_percentile(f_dp, [10.0, 50.0, 90.0], mask=m_fit)
            q_da = _fast_percentile(f_da2, [10.0, 50.0, 90.0], mask=m_fit)
            gain = float(q_dp[2] - q_dp[0]) / max(0.05, float(q_da[2] - q_da[0]))
            f_da2_aligned = np.clip((f_da2 - float(q_da[1])) * gain + float(q_dp[1]), 0.0, 1.0).astype(np.float32)
            # v8.0 Two-Band Frequency Fusion: 0.58 DA2 macro volume + 0.78 DepthPro crisp boundaries
            sig_split = max(10.0, min(ow, oh) * 0.026)
            low_dp = cv2.GaussianBlur(f_dp, (0, 0), sig_split)
            low_da = cv2.GaussianBlur(f_da2_aligned, (0, 0), sig_split)
            high_dp = f_dp - low_dp
            high_da = f_da2_aligned - low_da
            fused = (0.42 * low_dp + 0.58 * low_da) + (0.78 * high_dp + 0.22 * high_da)
            f_up = _norm01(fused)
            arch = f"DepthPro×{da2_arch} v8融合"
        except Exception:
            f_up = f_dp
    elif f_dp is not None:
        f_up = f_dp
    else:
        d_da2, arch = _infer_da2_raw(rgb_in, ow, oh)
        f_up = _norm01(d_da2)

    m_up = cv2.GaussianBlur(f_up, (0, 0), max(2.5, min(ow, oh) * 0.004))
    geom_hp = f_up - cv2.GaussianBlur(f_up, (0, 0), max(5.0, min(ow, oh) * 0.012))
    g_scale = max(1e-4, float(np.percentile(np.abs(geom_hp), 98.5)))
    geom_detail = np.clip(geom_hp / g_scale, -1.0, 1.0).astype(np.float32)
    f_dp_pure = f_dp if f_dp is not None else f_up
    res_tuple = (m_up, f_up, geom_detail, arch, f_dp_pure)
    if len(_depth_cache) >= 3:
        _depth_cache.clear()
    _depth_cache[cache_key] = res_tuple
    return res_tuple


# ==============================================================================
# Optional Upstream Source: Local ComfyUI 2.5D Sculptural Proxy (Dual-Track)
# ==============================================================================
def _generate_comfy_25d_proxy(rgb_up, alpha_up, job_id=None):
    """Submit a structure-locked matte-clay / 2.5D figurine render to local ComfyUI (127.0.0.1:8188).
    Used strictly as geometry input for DepthPro + StableNormal while printing uses 100% untouched original RGB."""
    st = check_comfy_status(timeout=1.2)
    if not st["online"]:
        raise RuntimeError("本机 ComfyUI (127.0.0.1:8188) 未启动；请先开启 ComfyUI，或改用「标准 3D / 双深度融合」模式")
    if not st["ready25d"]:
        raise RuntimeError("ComfyUI 缺少 NoobAI-XL 或 xinsir_union_sdxl_promax.safetensors 权重，无法运行 2.5D 双轨")

    base_url = st["url"]
    _emit_progress(job_id, 18, "ComfyUI 双轨：上传结构图并生成 2.5D 体积参考…")

    # Release our own GPU weights temporarily so ComfyUI has clean 12GB VRAM
    _unload_other(keep=None)

    oh, ow = rgb_up.shape[:2]
    a_f = (alpha_up.astype(np.float32) / 255.0)[:, :, None]
    comp = np.clip(rgb_up.astype(np.float32) * a_f + 220.0 * (1.0 - a_f), 0, 255).astype(np.uint8)
    pil_in = _resize_mult64_pil(Image.fromarray(comp), max_res=1024)
    buf = io.BytesIO()
    pil_in.save(buf, format="PNG")
    png_bytes = buf.getvalue()

    # Multipart upload to /upload/image
    boundary = "----EmComfy25dBoundary7MA4YWxkTrZu0gW"
    fname = f"em_25d_src_{int(time.time() * 1000)}.png"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="image"; filename="{fname}"\r\n'
        f"Content-Type: image/png\r\n\r\n"
    ).encode("utf-8") + png_bytes + f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n".encode("utf-8")

    up_req = urllib.request.Request(
        base_url + "/upload/image",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(up_req, timeout=15) as resp:
        up_res = json.loads(resp.read().decode("utf-8"))
    uploaded_name = up_res.get("name") or fname

    # Build SDXL ControlNet Union + Low-Denoise 2.5D Sculptural Clay/Figurine Workflow
    workflow = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "NoobAI-XL-v1.1.safetensors"}},
        "2": {"class_type": "LoadImage", "inputs": {"image": uploaded_name}},
        "3": {"class_type": "VAEEncode", "inputs": {"pixels": ["2", 0], "vae": ["1", 2]}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {
            "text": "masterpiece, 3d garage kit figurine sculpture, smooth matte PVC resin figure, soft studio directional rim lighting, crisp volumetric 3d shading, sculpted hair strands and fabric folds, clean smooth forms, exact pose and composition",
            "clip": ["1", 1],
        }},
        "5": {"class_type": "CLIPTextEncode", "inputs": {
            "text": "flat 2d cel shading, harsh black ink outlines, noisy texture, deformed anatomy, changed pose, extra limbs, text, watermark, blurry",
            "clip": ["1", 1],
        }},
        "6": {"class_type": "ControlNetLoader", "inputs": {"control_net_name": "xinsir_union_sdxl_promax.safetensors"}},
        "7": {"class_type": "Canny", "inputs": {"image": ["2", 0], "low_threshold": 0.14, "high_threshold": 0.34}},
        "8": {"class_type": "ControlNetApplyAdvanced", "inputs": {
            "positive": ["4", 0], "negative": ["5", 0],
            "control_net": ["6", 0], "image": ["7", 0],
            "strength": 0.85, "start_percent": 0.0, "end_percent": 0.85,
        }},
        "9": {"class_type": "KSampler", "inputs": {
            "seed": 42, "steps": 18, "cfg": 5.5, "sampler_name": "euler_ancestral", "scheduler": "normal",
            "denoise": 0.42, "model": ["1", 0], "positive": ["8", 0], "negative": ["8", 1], "latent_image": ["3", 0],
        }},
        "10": {"class_type": "VAEDecode", "inputs": {"samples": ["9", 0], "vae": ["1", 2]}},
        "11": {"class_type": "SaveImage", "inputs": {"images": ["10", 0], "filename_prefix": "em_relief_25d"}},
    }

    p_req = urllib.request.Request(
        base_url + "/prompt",
        data=json.dumps({"prompt": workflow}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(p_req, timeout=15) as resp:
        prompt_id = json.loads(resp.read().decode("utf-8")).get("prompt_id")
    if not prompt_id:
        raise RuntimeError("ComfyUI 未返回 prompt_id")

    # Poll completion (up to 90s)
    t_start = time.perf_counter()
    out_img_info = None
    while time.perf_counter() - t_start < 90.0:
        time.sleep(0.7)
        elapsed = time.perf_counter() - t_start
        _emit_progress(job_id, min(32, 20 + int(elapsed * 0.6)), f"ComfyUI 2.5D 体积重绘中 ({elapsed:.0f}s)…")
        with urllib.request.urlopen(base_url + "/history/" + urllib.parse.quote(prompt_id), timeout=10) as resp:
            hist = json.loads(resp.read().decode("utf-8"))
        entry = hist.get(prompt_id)
        if not entry:
            continue
        status = entry.get("status") or {}
        if status.get("status_str") == "error":
            raise RuntimeError("ComfyUI 2.5D 生成出错，请检查 ComfyUI 终端日志")
        outputs = entry.get("outputs") or {}
        for node_out in outputs.values():
            imgs = node_out.get("images") or []
            if imgs:
                out_img_info = imgs[0]
                break
        if out_img_info:
            break

    if not out_img_info:
        raise RuntimeError("ComfyUI 2.5D 体积重绘超时")

    q = urllib.parse.urlencode({
        "filename": out_img_info["filename"],
        "subfolder": out_img_info.get("subfolder", ""),
        "type": out_img_info.get("type", "output"),
    })
    with urllib.request.urlopen(base_url + "/view?" + q, timeout=15) as resp:
        proxy_bytes = resp.read()
    proxy_rgb = np.array(Image.open(io.BytesIO(proxy_bytes)).convert("RGB"), dtype=np.uint8)
    if proxy_rgb.shape[:2] != (oh, ow):
        proxy_rgb = cv2.resize(proxy_rgb, (ow, oh), interpolation=cv2.INTER_CUBIC)
    # Free ComfyUI VRAM cleanly before loading DepthPro/StableNormal
    try:
        free_req = urllib.request.Request(
            base_url + "/free",
            data=json.dumps({"unload_models": True, "free_memory": True}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        urllib.request.urlopen(free_req, timeout=5).close()
    except Exception:
        pass
    return proxy_rgb


# ==============================================================================
# Stage B Pure Math Float32 v8.0 DCT-II Sculptural Solver & Procedural Textures
# ==============================================================================
def _dct_screened_poisson(pw, qw, zw, lam):
    """Exact discrete Neumann-BC Screened Poisson via DCT-II:
    (-Delta + lam) z = -div(pw, qw) + lam * zw.
    5x faster and 4x less RAM than mirrored rfft2 -> enables crisp 1280px solving in ~45ms."""
    wh, ww = zw.shape
    px = np.zeros_like(pw, dtype=np.float32)
    px[:, :-1] = 0.5 * (pw[:, :-1] + pw[:, 1:])
    qy = np.zeros_like(qw, dtype=np.float32)
    qy[:-1, :] = 0.5 * (qw[:-1, :] + qw[1:, :])

    div = np.zeros_like(pw, dtype=np.float32)
    div[:, 0] = px[:, 0]
    div[:, 1:-1] = px[:, 1:-1] - px[:, :-2]
    div[:, -1] = -px[:, -2]
    div[0, :] += qy[0, :]
    div[1:-1, :] += qy[1:-1, :] - qy[:-2, :]
    div[-1, :] += -qy[-2, :]

    rhs = (-div + float(lam) * zw).astype(np.float32)
    if _fast_dctn is not None:
        RHS = _fast_dctn(rhs)
        yy = np.arange(wh, dtype=np.float32)[:, None]
        xx = np.arange(ww, dtype=np.float32)[None, :]
        eig = (2.0 - 2.0 * np.cos(math.pi * yy / float(wh))) + (2.0 - 2.0 * np.cos(math.pi * xx / float(ww)))
        Z = RHS / np.maximum(1e-8, eig + float(lam))
        return _fast_idctn(Z).astype(np.float32)

    # Pure-NumPy mirrored-FFT fallback if scipy.fft.dctn is unavailable
    pad_top = np.concatenate([rhs, rhs[::-1, :]], axis=0)
    pad_full = np.concatenate([pad_top, pad_top[:, ::-1]], axis=1)
    PH, PW = pad_full.shape
    fy = np.fft.fftfreq(PH).astype(np.float32)[:, None] * (2.0 * math.pi)
    fx = np.fft.rfftfreq(PW).astype(np.float32)[None, :] * (2.0 * math.pi)
    eig = (2.0 - 2.0 * np.cos(fx)) + (2.0 - 2.0 * np.cos(fy))
    Z_f = _fast_rfft2(pad_full) / np.maximum(1e-8, eig + float(lam))
    return _fast_irfft2(Z_f, s=(PH, PW))[:wh, :ww].astype(np.float32)


def _v8_multiband_poisson(
    n_xyz_f32, d_macro_01, fg_matte, *,
    max_work=1280,
    cutoff_frac=0.23,
    macro_aspect=0.105,
    norm_mid_gain=2.00,
    norm_fine_boost=1.25,
    fine_sig_frac=0.012,
    s_max=1.92,
    nz_floor=0.36,
    face_mid_damp=None,
    face_inner_mask=None,
):
    """v8.2 Resolution-Invariant Multi-Band Normal-Enhanced DCT-II Screened Poisson Solver.
    - Bilateral normal pre-cleaning + structural-activity-gated fine boost eliminates subtle VAE
      cross-hatch on smooth skin/fabric while keeping folds & hair strands razor sharp.
    - Skin-only face protection keeps cheeks/eyes silky porcelain without flattening overlapping hair."""
    oh, ow = d_macro_01.shape
    s = min(1.0, float(max_work) / float(max(oh, ow)))
    wh, ww = max(32, int(round(oh * s))), max(32, int(round(ow * s)))
    ref_w = float(max(wh, ww))

    if s < 1.0:
        nw = cv2.resize(n_xyz_f32.astype(np.float32), (ww, wh), interpolation=cv2.INTER_AREA)
        nw = nw / (np.linalg.norm(nw, axis=2, keepdims=True) + 1e-6)
        zw_01 = cv2.resize(d_macro_01.astype(np.float32), (ww, wh), interpolation=cv2.INTER_AREA)
        mw = cv2.resize(fg_matte.astype(np.float32), (ww, wh), interpolation=cv2.INTER_AREA)
        fd_w = cv2.resize(face_mid_damp.astype(np.float32), (ww, wh), interpolation=cv2.INTER_LINEAR) if face_mid_damp is not None else None
        fi_w = cv2.resize(face_inner_mask.astype(np.float32), (ww, wh), interpolation=cv2.INTER_LINEAR) if face_inner_mask is not None else None
    else:
        nw = n_xyz_f32.astype(np.float32)
        zw_01 = d_macro_01.astype(np.float32)
        mw = fg_matte.astype(np.float32)
        fd_w = face_mid_damp.astype(np.float32) if face_mid_damp is not None else None
        fi_w = face_inner_mask.astype(np.float32) if face_inner_mask is not None else None

    fg_bin = mw > 0.45
    nx = nw[:, :, 0]
    ny = nw[:, :, 1]
    nz = np.maximum(float(nz_floor), np.abs(nw[:, :, 2]))
    px0 = nx / nz
    py0 = ny / nz
    gmag = np.hypot(px0, py0)
    s_cap = float(max(0.75, s_max))
    g_scale = np.where(gmag > 1e-6, (s_cap * np.tanh(gmag / s_cap)) / np.maximum(gmag, 1e-6), 1.0)
    p_raw = (px0 * g_scale).astype(np.float32)
    q_raw = (py0 * g_scale).astype(np.float32)

    # Edge-preserving bilateral pre-clean strips subtle +/-0.02 VAE latent cross-hatch on smooth skin/bodice
    # while leaving strong (>0.16) hair strands, seams, and sculptural edges 100% crisp!
    p_clean = cv2.bilateralFilter(p_raw, d=7, sigmaColor=0.16, sigmaSpace=3.2)
    q_clean = cv2.bilateralFilter(q_raw, d=7, sigmaColor=0.16, sigmaSpace=3.2)

    # Auto-align XY normal sign to macro depth gradient
    d_sm = cv2.GaussianBlur(zw_01, (0, 0), max(4.0, min(wh, ww) * 0.008))
    gx_d = cv2.Sobel(d_sm, cv2.CV_32F, 1, 0, ksize=3) * 0.25
    gy_d = cv2.Sobel(d_sm, cv2.CV_32F, 0, 1, ksize=3) * 0.25
    er_k = max(3, int(round(15.0 * s)) | 1)
    er = cv2.erode(fg_bin.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (er_k, er_k))) > 0
    if int(er.sum()) < 128:
        er = fg_bin
    if er.any():
        sx = 1.0 if float(np.mean(p_clean[er] * gx_d[er])) >= 0.0 else -1.0
        sy = 1.0 if float(np.mean(q_clean[er] * gy_d[er])) >= 0.0 else -1.0
    else:
        sx, sy = 1.0, 1.0
    p = (p_clean * sx).astype(np.float32)
    q = (q_clean * sy).astype(np.float32)

    # Multi-band 3D normal enhancement gated by real sculptural curvature (ZERO noise amplification on smooth domes!)
    sig_fine = max(3.0, ref_w * float(fine_sig_frac))
    p_low = cv2.GaussianBlur(p, (0, 0), sig_fine)
    q_low = cv2.GaussianBlur(q, (0, 0), sig_fine)
    p_hi = p - p_low
    q_hi = q - q_low

    hi_mag = cv2.GaussianBlur(np.hypot(p_hi, q_hi), (0, 0), 1.5)
    t_act = np.clip((hi_mag - 0.045) / 0.115, 0.0, 1.0)
    struct_gate = (t_act * t_act * (3.0 - 2.0 * t_act)).astype(np.float32)

    mid_g = np.full((wh, ww), float(norm_mid_gain), dtype=np.float32)
    fine_g = (float(norm_mid_gain) * (1.0 + float(norm_fine_boost) * struct_gate)).astype(np.float32)
    if fd_w is not None:
        fd = np.clip(fd_w, 0.68, 1.0)
        mid_g *= fd
        fine_g *= fd
    if fi_w is not None:
        # Skin-only porcelain protection: cheeks & eye sockets stay silky while bangs stay 100% crisp!
        fi = np.clip(fi_w, 0.0, 1.0)
        fine_g *= (1.0 - 0.72 * fi)

    p_enh = p_low * mid_g + p_hi * fine_g
    q_enh = q_low * mid_g + q_hi * fine_g

    m_f = cv2.GaussianBlur(mw, (0, 0), max(1.0, min(wh, ww) * 0.0018))
    pw = (p_enh * m_f).astype(np.float32)
    qw = (q_enh * m_f).astype(np.float32)
    zw = (zw_01 * (float(macro_aspect) * ref_w)).astype(np.float32)

    lam = (2.0 * math.pi / max(16.0, float(cutoff_frac) * ref_w)) ** 2
    z_sol = _dct_screened_poisson(pw, qw, zw, lam=lam)
    return cv2.resize(z_sol, (ow, oh), interpolation=cv2.INTER_CUBIC) if s < 1.0 else z_sol


def _build_skin_face_masks(rgb_up, fboxes, ow, oh):
    """Build skin-only face protection masks (ZERO artificial bangs lift or color-guessed height steps):
    Only smooth face skin & eye sockets receive porcelain smoothing, so bangs/hair crossing the face
    keep their true AI-inferred 3D relief naturally without ever bleeding into gloves, hats, or collars."""
    sc = min(1.0, 512.0 / float(max(oh, ow)))
    fw, fh = max(32, int(round(ow * sc))), max(32, int(round(oh * sc)))
    rgb_s = cv2.resize(rgb_up, (fw, fh), interpolation=cv2.INTER_AREA)
    lab_s = cv2.cvtColor(rgb_s, cv2.COLOR_RGB2LAB).astype(np.float32)

    yy, xx = np.mgrid[0:fh, 0:fw].astype(np.float32)
    skin_outer = np.zeros((fh, fw), dtype=np.float32)
    skin_inner = np.zeros((fh, fw), dtype=np.float32)

    for (x1, y1, x2, y2) in fboxes[:6]:
        bw, bh = max(8.0, x2 - x1), max(8.0, y2 - y1)
        cx, cy = 0.5 * (x1 + x2) * sc, 0.5 * (y1 + y2) * sc
        bw_s, bh_s = bw * sc, bh * sc

        r2 = ((xx - cx) / max(2.0, bw_s * 0.56)) ** 2 + ((yy - cy) / max(2.0, bh_s * 0.60)) ** 2
        ov_out = np.clip((1.15 - r2) / 0.50, 0.0, 1.0)
        ov_out = ov_out * ov_out * (3.0 - 2.0 * ov_out)

        cy_in = (y1 + 0.56 * bh) * sc
        ri2 = ((xx - cx) / max(2.0, bw_s * 0.44)) ** 2 + ((yy - cy_in) / max(2.0, bh_s * 0.44)) ** 2
        ov_in = np.clip((1.10 - ri2) / 0.45, 0.0, 1.0)
        ov_in = ov_in * ov_in * (3.0 - 2.0 * ov_in)

        sy0, sy1 = max(0, int((y1 + 0.48 * bh) * sc)), min(fh, int((y1 + 0.78 * bh) * sc))
        sx0, sx1 = max(0, int((x1 + 0.26 * bw) * sc)), min(fw, int((x1 + 0.74 * bw) * sc))
        if sy1 <= sy0 + 3 or sx1 <= sx0 + 3:
            skin_outer = np.maximum(skin_outer, ov_out)
            skin_inner = np.maximum(skin_inner, ov_in)
            continue

        patch_lab = lab_s[sy0:sy1, sx0:sx1]
        p_L = patch_lab[:, :, 0]
        skin_cand = p_L >= float(np.percentile(p_L, 35.0))
        if int(skin_cand.sum()) < 12:
            skin_cand = np.ones_like(p_L, dtype=bool)
        s_med = np.median(patch_lab[skin_cand], axis=0)
        dL = (lab_s[:, :, 0] - s_med[0]) / 26.0
        da = (lab_s[:, :, 1] - s_med[1]) / 11.0
        db = (lab_s[:, :, 2] - s_med[2]) / 13.0
        d_skin = np.sqrt(dL * dL + da * da + db * db)
        skin_prob = cv2.GaussianBlur(np.clip((1.35 - d_skin) / 0.70, 0.0, 1.0).astype(np.float32), (0, 0), 1.0)

        ey_r2 = ((xx - cx) / max(2.0, bw_s * 0.36)) ** 2 + ((yy - (y1 + 0.52 * bh) * sc) / max(2.0, bh_s * 0.24)) ** 2
        eye_zone = np.clip((1.05 - ey_r2) / 0.30, 0.0, 1.0)

        face_keep = np.maximum(skin_prob, eye_zone * 0.85)
        skin_outer = np.maximum(skin_outer, ov_out * face_keep)
        skin_inner = np.maximum(skin_inner, ov_in * face_keep)

    up = lambda a: cv2.resize(a, (ow, oh), interpolation=cv2.INTER_LINEAR) if sc < 1.0 else a
    return up(skin_outer), up(skin_inner)


def _c1_cameo_bevel(mask_f32, bevel_px):
    """Pure C1 smoothstep interior cameo shoulder (zero vertical tangent at boundary -> silky edge ramp)."""
    if bevel_px <= 0.5:
        return np.clip(mask_f32, 0.0, 1.0).astype(np.float32)
    bin_m = (mask_f32 >= 0.45).astype(np.uint8)
    dist = cv2.distanceTransform(bin_m, cv2.DIST_L2, 5).astype(np.float32)
    t = np.clip(dist / float(bevel_px), 0.0, 1.0)
    ramp = t * t * (3.0 - 2.0 * t)
    return np.clip(ramp * np.clip(mask_f32 * 2.0, 0.0, 1.0), 0.0, 1.0).astype(np.float32)


def _sdf_rounded_shoulder(mask_f32, bevel_px):
    if bevel_px <= 0.5:
        return np.clip(mask_f32, 0.0, 1.0)
    bin_m = (mask_f32 >= 0.45).astype(np.uint8)
    dist = cv2.distanceTransform(bin_m, cv2.DIST_L2, 5).astype(np.float32)
    t = np.clip(dist / float(bevel_px), 0.0, 1.0)
    arc = np.sqrt(np.maximum(0.0, 1.0 - (1.0 - t) * (1.0 - t)))
    smooth = t * t * (3.0 - 2.0 * t)
    prof = 0.65 * arc + 0.35 * smooth
    return np.clip(prof * np.clip(mask_f32 * 2.0, 0.0, 1.0), 0.0, 1.0).astype(np.float32)


def _extrapolate_fg_depth(h_f, fg_mask_bool):
    if fg_mask_bool.all() or not fg_mask_bool.any():
        return h_f.astype(np.float32)
    inv_u8 = (~fg_mask_bool).astype(np.uint8)
    _, labels = cv2.distanceTransformWithLabels(inv_u8, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    fg_ys, fg_xs = np.nonzero(fg_mask_bool)
    idx = np.clip(labels - 1, 0, len(fg_ys) - 1)
    filled = h_f[fg_ys[idx], fg_xs[idx]].astype(np.float32)
    ext_sm = cv2.GaussianBlur(filled, (0, 0), 3.0)
    return np.where(fg_mask_bool, h_f, ext_sm).astype(np.float32)


def _neumann_poisson_basrelief_v62(h_ext, tau=0.007, alpha_pow=0.52, max_boost=2.0, max_work=1024):
    """Exact v6.2 mirror-padded Neumann-boundary gradient-domain Bas-Relief compression (Weyrich / Kerber)."""
    oh, ow = h_ext.shape
    s = min(1.0, float(max_work) / float(max(oh, ow)))
    wh, ww = max(32, int(round(oh * s))), max(32, int(round(ow * s)))
    work = cv2.resize(h_ext, (ww, wh), interpolation=cv2.INTER_AREA) if s < 1.0 else h_ext.astype(np.float32).copy()

    gx = cv2.Sobel(work, cv2.CV_32F, 1, 0, ksize=3) * 0.25
    gy = cv2.Sobel(work, cv2.CV_32F, 0, 1, ksize=3) * 0.25
    mag = np.hypot(gx, gy) + 1e-6
    ratio = mag / float(tau)
    comp = (np.log1p(ratio) / ratio) * np.power(np.maximum(ratio, 1e-4), float(alpha_pow) - 1.0)
    comp = np.minimum(comp, float(max_boost))
    gx_c = gx * comp
    gy_c = gy * comp

    div = (np.roll(gx_c, -1, axis=1) - np.roll(gx_c, 1, axis=1)) * 0.5 + \
          (np.roll(gy_c, -1, axis=0) - np.roll(gy_c, 1, axis=0)) * 0.5
    div[0, :] = 0.0; div[-1, :] = 0.0; div[:, 0] = 0.0; div[:, -1] = 0.0

    pad_top = np.concatenate([div, div[::-1, :]], axis=0)
    pad_full = np.concatenate([pad_top, pad_top[:, ::-1]], axis=1)
    PH, PW = pad_full.shape
    fy = np.fft.fftfreq(PH).astype(np.float32)[:, None] * (2.0 * math.pi)
    fx = np.fft.rfftfreq(PW).astype(np.float32)[None, :] * (2.0 * math.pi)
    denom = (2.0 * np.cos(fx) + 2.0 * np.cos(fy) - 4.0)
    denom[0, 0] = 1.0
    Z_f = _fast_rfft2(pad_full) / denom
    Z_f[0, 0] = 0.0
    z_sol = _fast_irfft2(Z_f, s=(PH, PW))[:wh, :ww].astype(np.float32)

    if s < 1.0:
        z_sol = cv2.resize(z_sol, (ow, oh), interpolation=cv2.INTER_CUBIC)
    return z_sol


def _screened_poisson_normal_depth_v62(n_xyz_f32, d_macro, fg_matte, lam=0.00075, norm_scale=1.35, max_work=1024,
                                       s_max=1.42, face_damp=None):
    """Exact v6.2 spectral Nehab (2005) Screened Poisson Normal + Depth Integration with odd/even mirror Neumann BCs."""
    oh, ow = d_macro.shape
    fg_bin = fg_matte > 0.45
    nx = n_xyz_f32[:, :, 0]
    ny = n_xyz_f32[:, :, 1]
    nz = np.maximum(0.46, np.abs(n_xyz_f32[:, :, 2]))
    px0 = nx / nz
    py0 = ny / nz
    gmag = np.hypot(px0, py0)
    s_cap = float(max(0.65, s_max))
    g_scale = np.where(gmag > 1e-6, (s_cap * np.tanh(gmag / s_cap)) / np.maximum(gmag, 1e-6), 1.0)
    p_raw = (px0 * g_scale).astype(np.float32)
    q_raw = (py0 * g_scale).astype(np.float32)
    if face_damp is not None:
        fd = np.clip(face_damp.astype(np.float32), 0.55, 1.0)
        p_raw = p_raw * fd
        q_raw = q_raw * fd

    d_sm = cv2.GaussianBlur(d_macro.astype(np.float32), (0, 0), 8.0)
    gx_d = cv2.Sobel(d_sm, cv2.CV_32F, 1, 0, ksize=3) * 0.25
    gy_d = cv2.Sobel(d_sm, cv2.CV_32F, 0, 1, ksize=3) * 0.25
    er = cv2.erode(fg_bin.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))) > 0
    if int(er.sum()) < 256:
        er = fg_bin
    if er.any():
        sx = 1.0 if float(np.mean(p_raw[er] * gx_d[er])) >= 0.0 else -1.0
        sy = 1.0 if float(np.mean(q_raw[er] * gy_d[er])) >= 0.0 else -1.0
    else:
        sx, sy = 1.0, 1.0

    p = (p_raw * sx).astype(np.float32)
    q = (q_raw * sy).astype(np.float32)

    s = min(1.0, float(max_work) / float(max(oh, ow)))
    wh, ww = max(32, int(round(oh * s))), max(32, int(round(ow * s)))
    m_f = cv2.GaussianBlur(fg_matte.astype(np.float32), (0, 0), 2.0)
    p_m = (p * m_f) * float(norm_scale)
    q_m = (q * m_f) * float(norm_scale)

    if s < 1.0:
        pw = cv2.resize(p_m, (ww, wh), interpolation=cv2.INTER_AREA) / s
        qw = cv2.resize(q_m, (ww, wh), interpolation=cv2.INTER_AREA) / s
        zw = cv2.resize(d_macro.astype(np.float32), (ww, wh), interpolation=cv2.INTER_AREA)
    else:
        pw, qw, zw = p_m, q_m, d_macro.astype(np.float32)

    p_y = np.concatenate([pw, pw[::-1, :]], axis=0)
    p_pad = np.concatenate([p_y, -p_y[:, ::-1]], axis=1)
    q_y = np.concatenate([qw, -qw[::-1, :]], axis=0)
    q_pad = np.concatenate([q_y, q_y[:, ::-1]], axis=1)
    z_y = np.concatenate([zw, zw[::-1, :]], axis=0)
    z_pad = np.concatenate([z_y, z_y[:, ::-1]], axis=1)

    PH, PW = z_pad.shape
    fy = np.fft.fftfreq(PH).astype(np.float32)[:, None] * (2.0 * math.pi)
    fx = np.fft.rfftfreq(PW).astype(np.float32)[None, :] * (2.0 * math.pi)
    P_f = _fast_rfft2(p_pad)
    Q_f = _fast_rfft2(q_pad)
    Z0_f = _fast_rfft2(z_pad)
    div_f = (1j * fx * P_f) + (1j * fy * Q_f)
    denom = (fx * fx + fy * fy) + float(lam)
    Z_f = (-div_f + float(lam) * Z0_f) / np.maximum(1e-8, denom)
    z_sol = _fast_irfft2(Z_f, s=(PH, PW))[:wh, :ww].astype(np.float32)
    return cv2.resize(z_sol, (ow, oh), interpolation=cv2.INTER_CUBIC) if s < 1.0 else z_sol


def _dct_monotonic_basrelief(h_ext, tau=0.008, alpha_pow=0.80, max_boost=1.45, max_work=1280):
    """v8.0 Strictly Monotonic Fattal Power-Law Gradient Compression via DCT-II!
    Strictly increasing for ALL gradient magnitudes (fixes v7.0's non-monotonic pancake compression)."""
    oh, ow = h_ext.shape
    s = min(1.0, float(max_work) / float(max(oh, ow)))
    wh, ww = max(32, int(round(oh * s))), max(32, int(round(ow * s)))
    work = cv2.resize(h_ext, (ww, wh), interpolation=cv2.INTER_AREA) if s < 1.0 else h_ext.astype(np.float32)

    gx = np.zeros_like(work)
    gy = np.zeros_like(work)
    gx[:, :-1] = work[:, 1:] - work[:, :-1]
    gy[:-1, :] = work[1:, :] - work[:-1, :]
    mag = np.hypot(gx, gy) + 1e-6
    tau_w = float(tau) * (768.0 / float(max(wh, ww)))
    ratio = mag / max(1e-5, tau_w)
    comp = np.power(ratio + 0.35, float(alpha_pow) - 1.0)
    comp = np.minimum(comp, float(max_boost))
    gx_c = gx * comp
    gy_c = gy * comp

    div = np.zeros_like(work)
    div[:, 0] = gx_c[:, 0]
    div[:, 1:-1] = gx_c[:, 1:-1] - gx_c[:, :-2]
    div[:, -1] = -gx_c[:, -2]
    div[0, :] += gy_c[0, :]
    div[1:-1, :] += gy_c[1:-1, :] - gy_c[:-2, :]
    div[-1, :] += -gy_c[-2, :]

    if _fast_dctn is not None:
        RHS = _fast_dctn((-div).astype(np.float32))
        yy = np.arange(wh, dtype=np.float32)[:, None]
        xx = np.arange(ww, dtype=np.float32)[None, :]
        eig = (2.0 - 2.0 * np.cos(math.pi * yy / float(wh))) + (2.0 - 2.0 * np.cos(math.pi * xx / float(ww)))
        eig[0, 0] = 1.0
        Z = RHS / eig
        Z[0, 0] = 0.0
        z_sol = _fast_idctn(Z).astype(np.float32)
    else:
        rhs = (-div).astype(np.float32)
        pad_top = np.concatenate([rhs, rhs[::-1, :]], axis=0)
        pad_full = np.concatenate([pad_top, pad_top[:, ::-1]], axis=1)
        PH, PW = pad_full.shape
        fy = np.fft.fftfreq(PH).astype(np.float32)[:, None] * (2.0 * math.pi)
        fx = np.fft.rfftfreq(PW).astype(np.float32)[None, :] * (2.0 * math.pi)
        eig = (2.0 - 2.0 * np.cos(fx)) + (2.0 - 2.0 * np.cos(fy))
        eig[0, 0] = 1.0
        Z_f = _fast_rfft2(pad_full) / eig
        Z_f[0, 0] = 0.0
        z_sol = _fast_irfft2(Z_f, s=(PH, PW))[:wh, :ww].astype(np.float32)

    return cv2.resize(z_sol, (ow, oh), interpolation=cv2.INTER_CUBIC) if s < 1.0 else z_sol


def _fit_flat_background_plane(z_f32, n_xyz=None, max_tilt_frac=0.62):
    """v6.5 Tile-Sampled Asymmetric-IRLS Rigid 2D Background Plane Leveling (c0 + c1*x + c2*y)."""
    oh, ow = z_f32.shape
    sc = min(1.0, 240.0 / float(max(oh, ow)))
    sw, sh = max(30, int(round(ow * sc))), max(30, int(round(oh * sc)))
    zs = cv2.resize(z_f32.astype(np.float32), (sw, sh), interpolation=cv2.INTER_AREA)

    gx = cv2.Sobel(zs, cv2.CV_32F, 1, 0, ksize=3) * 0.25
    gy = cv2.Sobel(zs, cv2.CV_32F, 0, 1, ksize=3) * 0.25
    gmag = np.hypot(gx, gy)

    nac = None
    if n_xyz is not None:
        ns = cv2.resize(n_xyz[:, :, :2].astype(np.float32), (sw, sh), interpolation=cv2.INTER_AREA)
        sig = max(4.0, min(sw, sh) * 0.05)
        nac = np.hypot(ns[:, :, 0] - cv2.GaussianBlur(ns[:, :, 0], (0, 0), sig),
                       ns[:, :, 1] - cv2.GaussianBlur(ns[:, :, 1], (0, 0), sig))

    gh, gw = 6, 5
    pts = []
    for i in range(gh):
        y0, y1 = int(i * sh / gh), max(1, int((i + 1) * sh / gh))
        yc = ((y0 + y1) / float(sh)) - 1.0
        for j in range(gw):
            x0, x1 = int(j * sw / gw), max(1, int((j + 1) * sw / gw))
            xc = ((x0 + x1) / float(sw)) - 1.0
            zb = zs[y0:y1, x0:x1]
            gb = gmag[y0:y1, x0:x1]
            m = gb <= float(np.percentile(gb, 42.0))
            if nac is not None:
                nb = nac[y0:y1, x0:x1]
                m2 = m & (nb <= float(np.percentile(nb, 45.0)))
                if int(m2.sum()) >= 8:
                    m = m2
            vals = zb[m] if int(m.sum()) >= 6 else zb.reshape(-1)
            pts.append((1.0, xc, yc, float(np.percentile(vals, 15.0))))

    P = np.array(pts, dtype=np.float64)
    X = P[:, :3]
    z_pts = P[:, 3]
    z_p05, z_p95 = [float(v) for v in np.percentile(zs, [5.0, 95.0])]
    z_span = max(1e-4, z_p95 - z_p05)

    w = np.ones(len(z_pts), dtype=np.float64)
    coef = np.array([float(np.median(z_pts)), 0.0, 0.0], dtype=np.float64)
    for _ in range(5):
        Xw = X * w[:, None]
        A = (Xw.T @ X) + np.diag([1e-6, 1e-3, 1e-3])
        b = Xw.T @ z_pts
        try:
            coef = np.linalg.solve(A, b)
        except Exception:
            break
        r = z_pts - (X @ coef)
        sig_r = max(z_span * 0.06, float(np.std(r)) * 0.65)
        w = 1.0 / (1.0 + (np.maximum(0.0, r) / sig_r) ** 2.2)

    yy_f = np.linspace(-1.0, 1.0, oh, dtype=np.float32)[:, None]
    xx_f = np.linspace(-1.0, 1.0, ow, dtype=np.float32)[None, :]
    plane = (float(coef[1]) * xx_f + float(coef[2]) * yy_f).astype(np.float32)
    plane = plane - float(plane.min())
    p_span = float(plane.max())
    max_allowed = float(max_tilt_frac) * z_span
    if p_span > max_allowed and p_span > 1e-6:
        plane = plane * (max_allowed / p_span)
    return plane.astype(np.float32)


def _apply_physical_slope_cap(height_f, thick_mm, px_mm, max_deg=53.0, iters=3):
    """Selective anisotropic print-safe cliff guard: ONLY relaxes unprintable cliffs > max_deg,
    leaving sculptural 20-45° facets 100% razor sharp."""
    if not max_deg or max_deg <= 15.0 or max_deg >= 85.0:
        return height_f
    oh, ow = height_f.shape
    tan_lim = math.tan(math.radians(float(max_deg)))
    # Convert physical tan(deg) into normalized height-units per pixel
    g_lim = (tan_lim * float(px_mm)) / max(0.1, float(thick_mm))
    z = height_f.astype(np.float32).copy()
    blur_sig = max(1.0, min(ow, oh) * 0.0018)
    for _ in range(int(max(1, iters))):
        gx = cv2.Sobel(z, cv2.CV_32F, 1, 0, ksize=3) * 0.125
        gy = cv2.Sobel(z, cv2.CV_32F, 0, 1, ksize=3) * 0.125
        gmag = np.hypot(gx, gy)
        excess = np.clip((gmag - g_lim * 0.90) / max(1e-5, g_lim * 0.55), 0.0, 1.0)
        if float(excess.max()) < 0.02:
            break
        w = cv2.GaussianBlur(excess, (0, 0), blur_sig)
        w = np.clip(w * 0.68, 0.0, 0.68)
        z_sm = cv2.GaussianBlur(z, (0, 0), blur_sig * 1.4)
        z = z * (1.0 - w) + z_sm * w
    return np.clip(z, 0.0, 1.0).astype(np.float32)


def _compute_physical_diagnostics(height_f, core_mask, thick_mm, pw_mm, ph_mm, scene_type):
    """Compute true Float32 physical slope angles & print-risk stats (zero 8-bit quantization noise!)."""
    oh, ow = height_f.shape
    sc = min(1.0, 640.0 / float(max(oh, ow)))
    sw, sh = max(32, int(round(ow * sc))), max(32, int(round(oh * sc)))
    hs = cv2.resize(height_f.astype(np.float32), (sw, sh), interpolation=cv2.INTER_AREA)
    hs = cv2.GaussianBlur(hs, (0, 0), 0.9)
    px_mm_s = float(pw_mm) / float(max(1, sw))
    gx = cv2.Sobel(hs, cv2.CV_32F, 1, 0, ksize=3) * 0.125
    gy = cv2.Sobel(hs, cv2.CV_32F, 0, 1, ksize=3) * 0.125
    tan_s = np.hypot(gx, gy) * (float(thick_mm) / max(1e-4, px_mm_s))
    deg_s = np.degrees(np.arctan(tan_s))
    if core_mask is not None:
        cm_s = cv2.resize(core_mask.astype(np.uint8), (sw, sh), interpolation=cv2.INTER_NEAREST) > 0
        vals = deg_s[cm_s] if int(cm_s.sum()) > 64 else deg_s.reshape(-1)
    else:
        vals = deg_s.reshape(-1)
    p85, p95, p995 = [float(v) for v in np.percentile(vals, [85.0, 95.0, 99.5])]
    warn_pct = float((vals >= 38.0).mean()) * 100.0
    danger_pct = float((vals >= 52.0).mean()) * 100.0
    # Calibrated v8.0 auto anti-graying color-protection rule for eufyMake E1 UV printing:
    recommend_cp = bool(p95 >= 32.0 or warn_pct >= 1.5)
    slope_color_pct = int(max(10, min(35, round((p95 - 26.0) * 1.1)))) if recommend_cp else 0
    health_level = "steep" if (p995 >= 56.0 or danger_pct >= 3.0) else ("warn" if (p95 >= 38.0 or warn_pct >= 8.0) else "ok")
    return {
        "physW": round(float(pw_mm), 1),
        "physH": round(float(ph_mm), 1),
        "thicknessMm": round(float(thick_mm), 2),
        "pxMm": round(float(pw_mm) / float(max(1, ow)), 4),
        "p85SlopeDeg": round(p85, 1),
        "p95SlopeDeg": round(p95, 1),
        "maxSlopeDeg": round(p995, 1),
        "warnPct": round(warn_pct, 1),
        "dangerPct": round(danger_pct, 1),
        "estLayers": max(1, int(round(float(thick_mm) / 0.08))),
        "sceneType": scene_type,
        "recommendColorProtect": recommend_cp,
        "slopeColorPct": slope_color_pct,
        "healthLevel": health_level,
    }


def generate_procedural_texture(rgb_up, kind, period_px=14.0):
    h, w = rgb_up.shape[:2]
    if not kind or kind == "none":
        return np.zeros((h, w), dtype=np.float32)
    per = max(4.0, float(period_px))

    if kind == "oil_flow":
        gray = cv2.cvtColor(rgb_up, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
        sm = cv2.GaussianBlur(gray, (0, 0), max(1.5, per * 0.14))
        gx = cv2.Sobel(sm, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(sm, cv2.CV_32F, 0, 1, ksize=3)
        sig = max(4.0, per * 0.55)
        jxx = cv2.GaussianBlur(gx * gx, (0, 0), sig)
        jxy = cv2.GaussianBlur(gx * gy, (0, 0), sig)
        jyy = cv2.GaussianBlur(gy * gy, (0, 0), sig)
        ang = 0.5 * np.arctan2(2.0 * jxy, jxx - jyy) + (math.pi * 0.5)
        tx = np.cos(ang).astype(np.float32)
        ty = np.sin(ang).astype(np.float32)

        rng = np.random.default_rng(42)
        nh, nw = max(32, int(round(h / max(1.5, per * 0.16)))), max(32, int(round(w / max(1.5, per * 0.16))))
        base_n = rng.standard_normal((nh, nw)).astype(np.float32)
        noise = cv2.resize(base_n, (w, h), interpolation=cv2.INTER_CUBIC)
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        acc = noise.copy()
        steps = 7
        step_len = max(1.4, per * 0.24)
        for s in range(1, steps + 1):
            d = s * step_len
            wt = 1.0 - (s / float(steps + 1)) * 0.55
            mx1 = np.clip(xx + tx * d, 0, w - 1)
            my1 = np.clip(yy + ty * d, 0, h - 1)
            mx2 = np.clip(xx - tx * d, 0, w - 1)
            my2 = np.clip(yy - ty * d, 0, h - 1)
            acc += wt * (cv2.remap(noise, mx1, my1, cv2.INTER_LINEAR) + cv2.remap(noise, mx2, my2, cv2.INTER_LINEAR))
        acc = cv2.GaussianBlur(acc, (0, 0), 0.9)
        sc = max(1e-4, float(np.percentile(np.abs(acc), 97.5)))
        return np.clip(acc / sc, -1.0, 1.0).astype(np.float32)

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    two_pi = 2.0 * math.pi
    if kind == "canvas":
        wx = np.sin(xx * (two_pi / per))
        wy = np.sin(yy * (two_pi / per))
        weave = 0.55 * (wx + wy) + 0.35 * (wx * wy)
        fine = 0.15 * np.sin((xx + yy) * (two_pi / max(3.0, per * 0.5)))
        return np.clip((weave + fine) * 0.72, -1.0, 1.0).astype(np.float32)

    if kind == "linen":
        gx = np.abs(np.sin(xx * (math.pi / per)))
        gy = np.abs(np.sin(yy * (math.pi / per)))
        tex = np.maximum(gx, gy) * 2.0 - 1.0
        return cv2.GaussianBlur(tex.astype(np.float32), (0, 0), 0.7)

    if kind == "leather":
        rng = np.random.default_rng(108)
        gh, gw = max(16, int(round(h / per))), max(16, int(round(w / per)))
        cx = (np.arange(gw, dtype=np.float32)[None, :] + 0.18 + 0.64 * rng.random((gh, gw), dtype=np.float32)) * per
        cy = (np.arange(gh, dtype=np.float32)[:, None] + 0.18 + 0.64 * rng.random((gh, gw), dtype=np.float32)) * per
        ix = np.clip((xx / per).astype(np.int32), 0, gw - 1)
        iy = np.clip((yy / per).astype(np.int32), 0, gh - 1)
        min_d2 = np.full((h, w), 1e9, dtype=np.float32)
        for dy in (-1, 0, 1):
            ny = np.clip(iy + dy, 0, gh - 1)
            for dx in (-1, 0, 1):
                nx = np.clip(ix + dx, 0, gw - 1)
                d2 = (xx - cx[ny, nx]) ** 2 + (yy - cy[ny, nx]) ** 2
                min_d2 = np.minimum(min_d2, d2)
        d = np.sqrt(min_d2) / (per * 0.72)
        dome = np.clip(1.0 - d * d, 0.0, 1.0)
        tex = dome * 2.0 - 1.0
        return cv2.GaussianBlur(tex.astype(np.float32), (0, 0), max(0.8, per * 0.08))

    if kind == "brushed":
        rng = np.random.default_rng(7)
        row_n = rng.standard_normal((h, max(8, w // 32))).astype(np.float32)
        streaks = cv2.resize(row_n, (w, h), interpolation=cv2.INTER_LINEAR)
        streaks = cv2.GaussianBlur(streaks, (0, 0), sigmaX=max(6.0, per * 1.4), sigmaY=max(0.6, per * 0.07))
        sc = max(1e-4, float(np.percentile(np.abs(streaks), 98.0)))
        return np.clip(streaks / sc, -1.0, 1.0).astype(np.float32)

    rng = np.random.default_rng(19)
    sh, sw = max(32, int(round(h / max(2.0, per * 0.25)))), max(32, int(round(w / max(2.0, per * 0.25))))
    st = cv2.resize(rng.standard_normal((sh, sw)).astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)
    sc = max(1e-4, float(np.percentile(np.abs(st), 98.0)))
    return np.clip(st / sc, -1.0, 1.0).astype(np.float32)


# ==============================================================================
# Float32 Geometry Package (Stage A -> Stage B Decoupling)
# ==============================================================================
class GeoPackage:
    __slots__ = (
        "geo_key", "img_hash", "ow", "oh", "orig_w", "orig_h",
        "rgb_up", "alpha_up", "has_orig_alpha", "orig_alpha_f",
        "fg_matte", "has_split", "d_macro", "d_fine", "d_dp", "n_xyz",
        "face_boxes", "arch", "geom_source", "hd_faces",
        "sam_masks", "prep_cache", "last_height_f", "last_thickness_mm", "last_phys",
        "created_at",
    )

    def __init__(self, **kw):
        for k in self.__slots__:
            setattr(self, k, kw.get(k))
        if self.sam_masks is None:
            self.sam_masks = OrderedDict()
        if self.prep_cache is None:
            self.prep_cache = {}
        self.created_at = time.time()


def _cache_put(pkg):
    _GEO_CACHE[pkg.geo_key] = pkg
    _GEO_CACHE.move_to_end(pkg.geo_key)
    _IMG_TO_LAST_GEO[pkg.img_hash] = pkg.geo_key
    while len(_GEO_CACHE) > _GEO_CACHE_MAX:
        old_k, _ = _GEO_CACHE.popitem(last=False)
        for ih, gk in list(_IMG_TO_LAST_GEO.items()):
            if gk == old_k:
                _IMG_TO_LAST_GEO.pop(ih, None)


def get_geo_package(geo_key=None):
    # A09: 必须严格按显式 geo_key 命中缓存，绝不把未指定 key 的请求静默回退到上一张图片的几何包
    if geo_key and geo_key in _GEO_CACHE:
        _GEO_CACHE.move_to_end(geo_key)
        return _GEO_CACHE[geo_key]
    return None


def extract_geometry_package(rgba, raw_bytes, ow, oh, mode="relief3d", hd_faces=True,
                             geom_source="v8_auto", force_reextract=False, job_id=None):
    """Stage A: Run unified v8.0 GPU geometry extraction ONCE per image & cache Float32 package."""
    t0 = time.perf_counter()
    h, w = rgba.shape[:2]
    rgb = rgba[:, :, :3]
    alpha = rgba[:, :, 3]
    img_hash = hashlib.sha256(raw_bytes).hexdigest()[:16]
    raw_gs = str(geom_source or "v8_auto").lower()
    if raw_gs == "comfy_25d":
        gs = "comfy_25d"
    elif raw_gs == "depthpro_only":
        gs = "depthpro_only"
    else:
        # Unified v8.0 default: DepthPro-1536 × DA2-Large-644 frequency fusion + StableNormal YOSO v1.8.1
        gs = "v8_auto"
    need_normals = (mode == "relief3d")
    geo_key = f"v84_{img_hash}_{ow}x{oh}_hf{int(bool(hd_faces))}_n{int(need_normals)}_{gs}"

    if not force_reextract and geo_key in _GEO_CACHE:
        _GEO_CACHE.move_to_end(geo_key)
        pkg = _GEO_CACHE[geo_key]
        return pkg, True, 0

    rgb_up = cv2.resize(rgb, (ow, oh), interpolation=cv2.INTER_AREA if ow < w else cv2.INTER_LANCZOS4)
    alpha_up = cv2.resize(alpha, (ow, oh), interpolation=cv2.INTER_LINEAR)
    has_orig_alpha = bool(float((alpha < 24).mean()) > 0.025)
    orig_alpha_f = alpha_up.astype(np.float32) / 255.0

    # Stage A1 + A2 Overlapped Execution:
    # BiRefNet ONNX runs on CPU concurrently with GPU Depth inference (releases GIL, 0 VRAM!)
    # so cold 1-click generation overlaps matting latency completely behind GPU depth.
    _emit_progress(job_id, 12, "智能主体分层与 3D 景深建模…")
    biref_exec = ThreadPoolExecutor(max_workers=1)
    biref_fut = biref_exec.submit(_infer_birefnet_raw, rgb, alpha)

    try:
        # Optional Upstream Geometry Proxy (ComfyUI 2.5D Dual-Track: geometry from 2.5D proxy, print color from original RGB!)
        geom_rgb_full = rgb
        geom_rgb_up = rgb_up
        proxy_tag = ""
        if gs == "comfy_25d":
            geom_rgb_up = _generate_comfy_25d_proxy(rgb_up, alpha_up, job_id=job_id)
            geom_rgb_full = geom_rgb_up
            proxy_tag = "ComfyUI 2.5D + "

        # Stage A2: Unified Macro Depth (DepthPro-1536 × DA2-Large-644 frequency fusion)
        vram_free_mb, vram_total_mb = _get_vram_info()
        vram_warn = f"（显存偏紧 {vram_free_mb/1024:.1f}GB）" if (vram_total_mb > 0 and vram_free_mb < 4200) else ""
        _emit_progress(job_id, 28, f"AI 3D 景深建模{vram_warn}…")
        d_macro, d_fine, _, arch, d_dp = infer_depth_multiscale(
            geom_rgb_full, ow, oh, alpha=(alpha_up if gs == "comfy_25d" else alpha),
            fuse_da2=(gs != "depthpro_only"), job_id=job_id,
        )

        # Collect overlapped BiRefNet matte & run fast face detection
        raw_matte = biref_fut.result()
    finally:
        biref_exec.shutdown(wait=False)

    fg_matte, has_split = run_birefnet_matte(rgb, alpha, ow, oh, precomputed_raw=raw_matte)
    face_boxes = _get_face_boxes_cached(rgb_up)

    # Stage A3: StableNormal 3D Surface Normals
    n_xyz = None
    if need_normals and has_stablenormal():
        n_xyz = infer_stablenormal_normals(
            geom_rgb_up, alpha_up, ow, oh, hd_faces=hd_faces, face_boxes=face_boxes, job_id=job_id,
        )

    pkg = GeoPackage(
        geo_key=geo_key,
        img_hash=img_hash,
        ow=ow, oh=oh, orig_w=w, orig_h=h,
        rgb_up=rgb_up, alpha_up=alpha_up,
        has_orig_alpha=has_orig_alpha, orig_alpha_f=orig_alpha_f,
        fg_matte=fg_matte, has_split=has_split,
        d_macro=d_macro, d_fine=d_fine, d_dp=d_dp, n_xyz=n_xyz,
        face_boxes=face_boxes,
        arch=(proxy_tag + arch),
        geom_source=gs,
        hd_faces=bool(hd_faces),
    )
    _cache_put(pkg)
    stage_a_ms = int((time.perf_counter() - t0) * 1000)
    return pkg, False, stage_a_ms


def _prepare_region_edits(pkg, region_edits, thick_mm):
    """Build Float32 pre-Poisson and post-Poisson edit fields from semantic region edits."""
    if not region_edits:
        return None, None, 0
    oh, ow = pkg.oh, pkg.ow
    pre_delta = np.zeros((oh, ow), dtype=np.float32)
    post_delta = np.zeros((oh, ow), dtype=np.float32)
    flatten_targets = []
    guide = cv2.cvtColor(pkg.rgb_up, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    used = 0
    for ed in region_edits:
        if not isinstance(ed, dict):
            continue
        mid = str(ed.get("maskId") or "")
        m_f = pkg.sam_masks.get(mid)
        if m_f is None and ed.get("maskB64"):
            try:
                m_rgba, _ = _decode_image(ed["maskB64"])
                m_gray = m_rgba[:, :, 0].astype(np.float32) / 255.0
                if m_gray.shape != (oh, ow):
                    m_gray = cv2.resize(m_gray, (ow, oh), interpolation=cv2.INTER_LINEAR)
                m_f = np.clip(m_gray, 0.0, 1.0)
            except Exception:
                continue
        if m_f is None:
            continue
        if m_f.shape != (oh, ow):
            m_f = cv2.resize(m_f.astype(np.float32), (ow, oh), interpolation=cv2.INTER_LINEAR)

        feather = float(max(1.5, min(36.0, float(ed.get("featherPx", max(4.0, min(ow, oh) * 0.006))))))
        m_sm = cv2.GaussianBlur(m_f.astype(np.float32), (0, 0), feather)
        # Edge-snap feather gently along image boundaries so edits hug hair/garment edges without bleed
        m_guided = np.clip(_fast_guided_filter_gray(guide, m_sm, r=max(3, int(round(feather * 0.7))), eps=1e-3), 0.0, 1.0)
        w_reg = np.clip(0.55 * m_guided + 0.45 * m_sm, 0.0, 1.0).astype(np.float32)

        em = str(ed.get("mode") or "offset").lower()
        delta_mm = float(max(-3.5, min(3.5, float(ed.get("deltaMm", 0.0)))))
        if em == "flatten":
            flatten_targets.append((w_reg, float(ed.get("strength", 0.85))))
            used += 1
        elif abs(delta_mm) > 0.005:
            delta_n = delta_mm / max(0.3, float(thick_mm))
            # Split edit across macro Poisson prior (smooth organic slope integration) + direct residual
            pre_delta += w_reg * (delta_n * 0.72)
            post_delta += w_reg * (delta_n * 0.48)
            used += 1

    if used == 0:
        return None, None, 0
    return pre_delta, (post_delta, flatten_targets), used


def solve_relief_from_package(pkg, *, mode="relief3d", scene_mode="portrait", thickness_mm=2.5, relief_strength=0.75,
                              bg_flatten=True, bg_height=0.04, bevel_px=8.0, slope_soft=0.0,
                              slope_cap_deg=0.0, phys_w_mm=0.0, phys_h_mm=0.0, face_protect=True,
                              region_edits=None, fg_height=0.82, fg_volume=0.70,
                              tex_kind="none", tex_target="all", tex_amp=0.0, tex_period=14.0,
                              job_id=None):
    """Stage B: Sub-second (<0.6s) Pure Float32 Poisson & Physical Relief Solver on cached GeoPackage.
    Supports dual sceneMode on the SAME cached geometry package (0 GPU re-inference to switch!):
      - 'portrait' (default): Current v8.2 portrait-specialized pipeline (BiRefNet subject isolation +
        flat-background compression + skin-only porcelain face protector).
      - 'scene': Restored full-scene / background-aware pipeline (disables BiRefNet background cutting,
        preserves foreground + midground + background 3D depth & full-frame StableNormal surface relief
        with Fattal bas-relief gap compression + gentle perspective plane leveling).
    """
    t0 = time.perf_counter()
    oh, ow = pkg.oh, pkg.ow
    scale_ref = min(oh, ow) / 1000.0
    d_fine = pkg.d_fine
    fg_matte = pkg.fg_matte
    has_split = pkg.has_split
    orig_alpha_f = pkg.orig_alpha_f
    has_orig_alpha = pkg.has_orig_alpha
    n_xyz = pkg.n_xyz
    rgb_up = pkg.rgb_up

    sm = str(scene_mode or "portrait").strip().lower()
    if sm in ("stratified", "pop", "scene", "bg_pop"):
        sm = "stratified"
    elif sm in ("v62", "classic", "classic_v62"):
        sm = "v62"
    else:
        sm = "portrait"
    is_stratified = (sm == "stratified")
    is_v62_classic = (sm == "v62")

    thick_mm = float(max(0.3, min(5.0, thickness_mm)))
    rs = float(max(0.0, min(1.0, relief_strength)))
    thick_t = float(max(0.0, min(1.0, (thick_mm - 1.5) / 3.5)))

    pw_mm = float(phys_w_mm) if phys_w_mm and phys_w_mm >= 10.0 else 0.0
    ph_mm = float(phys_h_mm) if phys_h_mm and phys_h_mm >= 10.0 else 0.0
    if pw_mm <= 0.0 or ph_mm <= 0.0:
        if pkg.last_phys:
            pw_mm, ph_mm = pkg.last_phys
        else:
            aspect = float(ow) / float(max(1, oh))
            if aspect >= 1.0:
                ph_mm, pw_mm = 85.0, 85.0 * aspect
            else:
                pw_mm, ph_mm = 85.0, 85.0 / max(1e-4, aspect)
    px_mm = pw_mm / float(max(1, ow))

    pre_edit, post_edit_pack, edits_used = _prepare_region_edits(pkg, region_edits, thick_mm)

    def _solve_stratified_pop(use_normals=True, local_rs=rs, local_slope_soft=slope_soft, local_face_protect=face_protect):
        """v8.5 2-Tier Stratified Cameo Relief for Images with Backgrounds:
        - Tier 1 (Background, 1 - fg_matte): Independent low-relief bas-relief layer [0.04 .. bg_ceil]
          with background-only plane leveling, Fattal compression & StableNormal surface detail.
          Preserves crisp walls, windows, curtains, clouds, books & props WITHOUT stealing subject Z!
          (When bg_flatten=True, flattens background cleanly to ~0.05 plaque so subject gets ~90% Z!)
        - Tier 2 (Subject, fg_matte): Independent high-relief sculpture [pop_floor .. 0.992] normalized
          EXCLUSIVELY on eroded subject core, lifted over local background with a silky C1 cameo shoulder."""
        opaque = (orig_alpha_f > 0.5) if (has_orig_alpha and orig_alpha_f is not None) else np.ones((oh, ow), dtype=bool)
        fg_bin_all = (fg_matte > 0.45) & opaque
        bg_bin_all = (fg_matte < 0.35) & opaque
        fg_cov = float(fg_bin_all.sum()) / float(max(1, opaque.sum()))
        bg_cov = float(bg_bin_all.sum()) / float(max(1, opaque.sum()))
        if (not has_split) or fg_cov < 0.03 or bg_cov < 0.04:
            return None  # Caller falls back to clean portrait v8.2

        h0 = d_fine.astype(np.float32)
        rs_eff = min(0.98, float(local_rs))
        # rs_t in [0..1] across 柔和(0.45) / 标准(0.75) / 强立体(1.00)
        rs_t = float(np.clip((rs_eff - 0.45) / 0.55, 0.0, 1.0))

        # --- TIER 1: BACKGROUND BAS-RELIEF (cached per pkg in prep_cache) ---
        bg_floor = float(max(0.02, min(0.10, bg_height)))
        if bg_flatten:
            # User explicitly chose "压平背景（只凸人物）": clean flat dark plaque so subject commands ~90% Z!
            bg_layer = np.full((oh, ow), bg_floor, dtype=np.float32)
            bg_activity = 0.0
            eff_bg_ceil = bg_floor + 0.02
            if has_orig_alpha and orig_alpha_f is not None:
                outer_sh = _sdf_rounded_shoulder(orig_alpha_f, max(2.0, bevel_px))
                bg_layer = bg_layer * (0.35 + 0.65 * outer_sh)
        else:
            bg_cache_key = ("strat_bg_v1", round(rs_eff, 2), bool(use_normals))
            bg_pack = pkg.prep_cache.get(bg_cache_key)
            if bg_pack is None:
                _emit_progress(job_id, 78, "分层雕琢背景浅浮雕…")
                d_bg_ext = _extrapolate_fg_depth(h0, bg_bin_all)
                plane_bg = _fit_flat_background_plane(d_bg_ext, n_xyz=n_xyz, max_tilt_frac=0.65)
                d_bg_lvl = d_bg_ext - 0.72 * plane_bg
                blo0, bhi0 = _fast_percentile(d_bg_lvl, [1.5, 98.5], mask=bg_bin_all)
                raw_bg_span = float(bhi0 - blo0)
                d_bg_raw = np.clip((d_bg_lvl - float(blo0)) / max(1e-5, raw_bg_span), 0.0, 1.0).astype(np.float32)

                z_bg_bas = _dct_monotonic_basrelief(d_bg_raw, tau=0.0055, alpha_pow=0.62, max_boost=1.70, max_work=1024)
                zblo, zbhi = _fast_percentile(z_bg_bas, [1.5, 98.5], mask=bg_bin_all)
                z_bg_bas = np.clip((z_bg_bas - float(zblo)) / max(1e-5, float(zbhi - zblo)), 0.0, 1.0).astype(np.float32)
                d_bg_macro = (0.32 * d_bg_raw + 0.68 * z_bg_bas).astype(np.float32)

                bg_norm_act = 0.0
                if use_normals and n_xyz is not None and rs_eff > 0.02:
                    bg_er_k = max(3, int(round(6.0 * scale_ref)) | 1)
                    bg_norm_m = cv2.erode(((1.0 - fg_matte) > 0.5).astype(np.uint8),
                                          cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (bg_er_k, bg_er_k))).astype(np.float32)
                    bg_norm_m = cv2.GaussianBlur(bg_norm_m, (0, 0), max(1.5, 2.2 * scale_ref))
                    h_bg = _v8_multiband_poisson(
                        n_xyz.astype(np.float32), d_bg_macro, bg_norm_m,
                        max_work=1024, cutoff_frac=0.15, macro_aspect=0.080,
                        norm_mid_gain=1.60 * (0.65 + 0.45 * rs_eff),
                        norm_fine_boost=1.20, s_max=1.70, nz_floor=0.38,
                    )
                    sc_n = min(1.0, 256.0 / float(max(oh, ow)))
                    ns = cv2.resize(n_xyz[:, :, :2].astype(np.float32),
                                    (max(32, int(ow * sc_n)), max(32, int(oh * sc_n))), interpolation=cv2.INTER_AREA)
                    nac = np.hypot(ns[:, :, 0] - cv2.GaussianBlur(ns[:, :, 0], (0, 0), 5.0),
                                   ns[:, :, 1] - cv2.GaussianBlur(ns[:, :, 1], (0, 0), 5.0))
                    bms = cv2.resize(bg_bin_all.astype(np.uint8), (ns.shape[1], ns.shape[0]), interpolation=cv2.INTER_NEAREST) > 0
                    if int(bms.sum()) > 32:
                        bg_norm_act = float(np.percentile(nac[bms], 85.0))
                else:
                    h_bg = d_bg_macro

                bg_activity = max(
                    float(np.clip((raw_bg_span - 0.04) / 0.14, 0.0, 1.0)),
                    float(np.clip((bg_norm_act - 0.05) / 0.15, 0.0, 1.0)),
                )
                bp02, bp98 = _fast_percentile(h_bg, [2.0, 98.0], mask=bg_bin_all)
                bg_u = np.clip((h_bg - float(bp02)) / max(1e-4, float(bp98 - bp02)), 0.0, 1.0).astype(np.float32)
                bg_u = np.power(bg_u, 1.06).astype(np.float32)
                bg_pack = (bg_u, bg_activity)
                pkg.prep_cache[bg_cache_key] = bg_pack
            else:
                bg_u, bg_activity = bg_pack

            # 柔和 -> bg_ceil 0.34; 标准 -> 0.30; 强立体 -> 0.25 (gives even more height to the subject!)
            bg_ceil_max = 0.34 - 0.09 * rs_t
            eff_bg_ceil = bg_floor + (bg_ceil_max - bg_floor) * bg_activity
            bg_layer = (bg_floor + (eff_bg_ceil - bg_floor) * bg_u).astype(np.float32)

        # --- TIER 2: FOREGROUND SUBJECT HIGH-RELIEF ---
        fg_prep_key = ("strat_fg_v1",)
        fg_prep = pkg.prep_cache.get(fg_prep_key)
        if fg_prep is None:
            er = max(3, int(round(6.0 * scale_ref)))
            k_er = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * er + 1, 2 * er + 1))
            core_m = cv2.erode((fg_matte > 0.85).astype(np.uint8), k_er) > 0
            if int(core_m.sum()) < 256:
                core_m = fg_bin_all
            core_for_ext = (fg_matte > 0.55) if int((fg_matte > 0.55).sum()) > 256 else fg_bin_all
            d_fg_ext = _extrapolate_fg_depth(h0, core_for_ext)
            flo, fhi = _fast_percentile(d_fg_ext, [0.8, 99.2], mask=core_m)
            d_fg_raw = np.clip((d_fg_ext - float(flo)) / max(1e-5, float(fhi - flo)), 0.0, 1.0).astype(np.float32)
            fg_prep = (core_m, d_fg_raw)
            pkg.prep_cache[fg_prep_key] = fg_prep
        else:
            core_m, d_fg_raw = fg_prep

        z_fg_bas = _dct_monotonic_basrelief(d_fg_raw, tau=0.008 + 0.003 * thick_t, alpha_pow=0.78, max_boost=1.50, max_work=1280)
        zflo, zfhi = _fast_percentile(z_fg_bas, [0.8, 99.2], mask=core_m)
        z_fg_bas = np.clip((z_fg_bas - float(zflo)) / max(1e-5, float(zfhi - zflo)), 0.0, 1.0).astype(np.float32)
        w_raw = 0.50 + 0.16 * thick_t
        d_fg_macro = (w_raw * d_fg_raw + (1.0 - w_raw) * z_fg_bas).astype(np.float32)

        if pre_edit is not None:
            d_fg_macro = np.clip(d_fg_macro + pre_edit, -0.35, 1.35).astype(np.float32)

        face_mid_damp = None
        face_inner_mask = None
        if local_face_protect and pkg.face_boxes:
            fboxes = pkg.face_boxes
            skin_outer, skin_inner = _build_skin_face_masks(rgb_up, fboxes, ow, oh)
            sc_f = min(1.0, 512.0 / float(max(oh, ow)))
            fw, fh = max(32, int(round(ow * sc_f))), max(32, int(round(oh * sc_f)))
            yy, xx = np.mgrid[0:fh, 0:fw].astype(np.float32)
            rescue_floor = float(_fast_percentile(d_fg_macro, 48.0, mask=core_m))
            lift_field_s = np.zeros((fh, fw), dtype=np.float32)
            for (x1, y1, x2, y2) in fboxes[:6]:
                bw, bh = max(8.0, x2 - x1), max(8.0, y2 - y1)
                cx_s, cy_s = 0.5 * (x1 + x2) * sc_f, 0.5 * (y1 + y2) * sc_f
                fy0, fy1 = max(0, int(y1 + 0.18 * bh)), min(oh, int(y2 - 0.12 * bh))
                fx0, fx1 = max(0, int(x1 + 0.18 * bw)), min(ow, int(x2 - 0.18 * bw))
                if fy1 > fy0 + 4 and fx1 > fx0 + 4:
                    cur_f = float(np.median(d_fg_macro[fy0:fy1, fx0:fx1]))
                    deficit = max(0.0, rescue_floor - cur_f)
                    if deficit > 0.02:
                        hx_s, hy_s = max(4.0, bw * 1.55 * sc_f), max(4.0, bh * 1.65 * sc_f)
                        hr2 = ((xx - cx_s) / hx_s) ** 2 + ((yy - cy_s) / hy_s) ** 2
                        halo = np.exp(-0.5 * hr2).astype(np.float32)
                        lift_field_s = np.maximum(lift_field_s, halo * min(0.12, deficit * 0.55))
            if float(lift_field_s.max()) > 0.005:
                lift_field = cv2.resize(lift_field_s, (ow, oh), interpolation=cv2.INTER_LINEAR) if sc_f < 1.0 else lift_field_s
                d_fg_macro = np.clip(d_fg_macro + lift_field * np.clip(fg_matte * 1.15, 0.0, 1.0), 0.0, 1.0).astype(np.float32)
            if float(skin_outer.max()) > 0.02:
                min_face_mm = min((b[2] - b[0]) * px_mm for b in fboxes[:6])
                f_att = float(np.clip(0.76 + 0.0040 * min_face_mm, 0.76, 0.88))
                face_mid_damp = (1.0 - skin_outer * (1.0 - f_att)).astype(np.float32)
                face_inner_mask = skin_inner

        if use_normals and n_xyz is not None and rs_eff > 0.02:
            _emit_progress(job_id, 85, "主体高浮雕曲面融合求解…")
            thin_boost = 1.0 + 0.14 * max(0.0, 1.0 - thick_t * 1.5)
            rs_scale = 0.54 + 0.60 * rs_eff
            macro_aspect = (0.105 + 0.032 * thick_t) * (1.10 - 0.14 * rs_eff)
            h_fg = _v8_multiband_poisson(
                n_xyz.astype(np.float32), d_fg_macro, fg_matte,
                max_work=1280,
                cutoff_frac=0.24 * (1.14 - 0.18 * rs_eff),
                macro_aspect=macro_aspect,
                norm_mid_gain=2.00 * (1.08 + 0.12 * rs_t) * rs_scale * thin_boost,
                norm_fine_boost=1.28 * rs_scale * thin_boost,
                s_max=1.96, nz_floor=0.35,
                face_mid_damp=face_mid_damp,
                face_inner_mask=face_inner_mask,
            )
        else:
            h_fg = cv2.bilateralFilter(d_fg_macro, d=7, sigmaColor=0.025, sigmaSpace=max(2.0, 3.0 * scale_ref))

        ss = float(max(0.0, min(1.0, local_slope_soft)))
        if ss > 0.05:
            gx = cv2.Sobel(h_fg, cv2.CV_32F, 1, 0, ksize=3) * 0.25
            gy = cv2.Sobel(h_fg, cv2.CV_32F, 0, 1, ksize=3) * 0.25
            gmag = np.hypot(gx, gy)
            thr = float(_fast_percentile(gmag, 95.0, mask=fg_bin_all))
            cliff_mask = np.clip((gmag - thr) / max(1e-4, thr * 1.4), 0.0, 1.0).astype(np.float32)
            cliff_mask = cv2.GaussianBlur(cliff_mask, (0, 0), max(1.8, 3.2 * scale_ref))
            cliff_mask = np.clip(cliff_mask * (1.5 * ss), 0.0, 0.78)
            h_ramp = cv2.GaussianBlur(h_fg, (0, 0), max(1.8, (1.8 + 3.8 * ss) * scale_ref))
            h_fg = h_fg * (1.0 - cliff_mask) + h_ramp * cliff_mask

        _emit_progress(job_id, 90, "合成双层立体与顺滑倒角收口…")
        p001, p02, p975, p994, p999 = [float(v) for v in _fast_percentile(
            h_fg, [0.05, 0.8, 97.5, 99.4, 99.98], mask=core_m
        )]
        base_span = max(1e-4, p975 - p02)
        p_hi = min(p994, p975 + 0.075 * base_span)
        span_m = max(1e-4, p_hi - p02)
        u = (h_fg - p02) / span_m
        lo_knee, hi_knee = 0.020, 0.935
        mid_span = hi_knee - lo_knee
        bot_span = max(0.12, (p02 - p001) / span_m)
        bot_roll = lo_knee * np.exp(np.minimum(0.0, u) / max(0.10, bot_span * 0.72))
        top_span = max(0.08, (p999 - p_hi) / span_m)
        top_head = 0.996 - hi_knee
        top_roll = hi_knee + top_head * (1.0 - np.exp(-np.maximum(0.0, u - 1.0) / max(0.09, top_span * 0.85)))
        fg_n = np.where(u < 0.0, bot_roll, np.where(u <= 1.0, lo_knee + u * mid_span, top_roll))
        fg_n = np.clip(fg_n, 0.0, 0.996).astype(np.float32)

        if post_edit_pack is not None:
            post_delta, flatten_targets = post_edit_pack
            if float(np.abs(post_delta).max()) > 1e-4:
                fg_n = np.clip(fg_n + post_delta, 0.015, 0.992).astype(np.float32)
            for w_reg, fl_str in flatten_targets:
                reg_m = w_reg > 0.35
                if int(reg_m.sum()) > 16:
                    med = float(np.median(fg_n[reg_m]))
                    fg_n = fg_n * (1.0 - w_reg * fl_str) + med * (w_reg * fl_str)

        # --- SILKY C1 CAMEO COMPOSITION (hair strands plump + body rim smooth!) ---
        if bg_flatten:
            pop_floor = np.full((oh, ow), min(0.12, bg_floor + 0.04), dtype=np.float32)
            bevel_r = max(4.0, min(bevel_px, 9.0 * scale_ref))
        else:
            bg_anchor = cv2.GaussianBlur(bg_layer, (0, 0), max(10.0, 18.0 * scale_ref))
            pop_step = (0.12 + 0.11 * rs_t) * (0.65 + 0.35 * bg_activity)
            pop_floor = np.clip(bg_anchor + pop_step, bg_floor + 0.12, eff_bg_ceil + 0.16).astype(np.float32)
            # 10px C1 smoothstep keeps thin hair tips plump while smoothly ramping wide body shoulders
            bevel_r = max(6.0, 10.5 * scale_ref)

        char_sh = _c1_cameo_bevel(fg_matte, bevel_r)
        m_soft = cv2.GaussianBlur(fg_matte, (0, 0), max(1.6, 2.6 * scale_ref))
        fg_lift = bg_layer + (pop_floor - bg_layer) * char_sh + (0.992 - pop_floor) * (0.04 * char_sh + 0.96 * char_sh * fg_n)
        out = bg_layer * (1.0 - m_soft) + fg_lift * m_soft

        # Gentle seam-band polish to eliminate sharp print cliffs along the silhouette
        seam = np.clip(4.0 * m_soft * (1.0 - m_soft), 0.0, 1.0).astype(np.float32)
        seam = cv2.GaussianBlur(seam, (0, 0), max(1.8, 3.0 * scale_ref))
        out_sm = cv2.GaussianBlur(out, (0, 0), max(2.0, 3.4 * scale_ref))
        out = out * (1.0 - 0.50 * seam) + out_sm * (0.50 * seam)
        out = np.clip(out, 0.0, 1.0).astype(np.float32)

        st_lbl = "stratified_flat" if bg_flatten else "stratified_pop"
        return out, core_m, st_lbl

    def _solve_v62_classic(use_normals=True, local_rs=rs, local_slope_soft=slope_soft, local_face_protect=face_protect):
        """Exact restored v6.2 Full-Depth Pure 3D Geometry Relief Engine:
        Pure Apple DepthPro-1536 (NO DA2 low-freq washout) + StableNormal YOSO v1.8.1 +
        Universal 2D-Matting x 3D-DepthPro Consensus + Exact Spectral Nehab Screened Poisson +
        Symmetric C1 Soft-Roll [0.065..0.890] (ZERO plane tilt distortion, ZERO 53° slope flattening)."""
        h0 = (pkg.d_dp if getattr(pkg, "d_dp", None) is not None else d_fine).astype(np.float32)
        prep_key = ("v62", bool(bg_flatten))
        prep = pkg.prep_cache.get(prep_key)
        if prep is None:
            use_bg_compress = False
            is_complex_3d_scene = False
            eff_matte = fg_matte.astype(np.float32) if (has_split and bg_flatten) else (
                orig_alpha_f.astype(np.float32) if (has_orig_alpha and orig_alpha_f is not None) else np.ones((oh, ow), dtype=np.float32)
            )
            if has_split and bg_flatten:
                opaque_mask = (orig_alpha_f > 0.5) if (has_orig_alpha and orig_alpha_f is not None) else np.ones((oh, ow), dtype=bool)
                bg_in_opaque = opaque_mask & (fg_matte < 0.35)
                fg_in_opaque = opaque_mask & (fg_matte > 0.65)
                if int(bg_in_opaque.sum()) > 256 and int(fg_in_opaque.sum()) > 256:
                    d_bg_p15, d_bg_p55, d_bg_p85 = [float(v) for v in _fast_percentile(h0, [15.0, 55.0, 85.0], mask=bg_in_opaque)]
                    d_fg_p15, d_fg_p50 = [float(v) for v in _fast_percentile(h0, [15.0, 50.0], mask=fg_in_opaque)]
                    d_bg_iqr = d_bg_p85 - d_bg_p15
                    if d_fg_p50 > d_bg_p55 + 0.01:
                        use_bg_compress = True
                        if (not has_orig_alpha) and (d_bg_iqr > 0.16 or d_bg_p85 > d_fg_p15 + 0.04):
                            is_complex_3d_scene = True
                        depth_hi = max(d_bg_p55 + 0.10, min(d_fg_p15 + 0.03, d_bg_p55 + 0.16))
                        depth_lo = d_bg_p55 + 0.02
                        t_dep = np.clip((depth_hi - h0) / max(0.03, depth_hi - depth_lo), 0.0, 1.0)
                        depth_bg_prob = (t_dep * t_dep * (3.0 - 2.0 * t_dep)).astype(np.float32)
                        true_bg_prob = (1.0 - fg_matte) * depth_bg_prob
                        if has_orig_alpha:
                            true_bg_prob = np.maximum(true_bg_prob, np.clip((0.25 - fg_matte) / 0.22, 0.0, 1.0) * 0.88)
                        feather_sig = max(1.8, (3.2 if is_complex_3d_scene else 1.5) * scale_ref)
                        eff_matte = np.clip(1.0 - cv2.GaussianBlur(true_bg_prob.astype(np.float32), (0, 0), feather_sig), 0.0, 1.0)
                        if has_orig_alpha and orig_alpha_f is not None:
                            eff_matte = np.clip(eff_matte * orig_alpha_f, 0.0, 1.0)
                elif not has_orig_alpha:
                    use_bg_compress = True

            fg_bin = (eff_matte > 0.45)
            er = max(3, int(round(6.0 * scale_ref)))
            k_er = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * er + 1, 2 * er + 1))
            core_m = cv2.erode((eff_matte > 0.85).astype(np.uint8), k_er) > 0
            if int(core_m.sum()) < 256:
                core_m = fg_bin
            core_for_ext = (eff_matte > 0.55) if int((eff_matte > 0.55).sum()) > 256 else fg_bin
            d_ext = _extrapolate_fg_depth(h0, core_for_ext)
            lo, hi = _fast_percentile(d_ext, [0.8, 99.2], mask=core_m if core_m.any() else None)
            d_raw = np.clip((d_ext - float(lo)) / max(1e-5, float(hi - lo)), 0.0, 1.0).astype(np.float32)
            scene_type = "v62_complex" if is_complex_3d_scene else ("v62_full" if not use_bg_compress else "v62_consensus")
            prep = (scene_type, is_complex_3d_scene, use_bg_compress, eff_matte, fg_bin, core_m, d_raw)
            pkg.prep_cache[prep_key] = prep
        else:
            scene_type, is_complex_3d_scene, use_bg_compress, eff_matte, fg_bin, core_m, d_raw = prep

        v62_thick_t = float(max(0.0, min(1.0, (thick_mm - 2.0) / 3.0)))
        z_bas = _neumann_poisson_basrelief_v62(
            d_raw, tau=0.007 + 0.003 * v62_thick_t, alpha_pow=0.52, max_boost=2.0, max_work=1024
        )
        blo, bhi = _fast_percentile(z_bas, [0.8, 99.2], mask=core_m if core_m.any() else None)
        z_bas = np.clip((z_bas - float(blo)) / max(1e-5, float(bhi - blo)), 0.0, 1.0).astype(np.float32)
        w_raw = 0.36 + 0.18 * v62_thick_t
        d_macro = (w_raw * d_raw + (1.0 - w_raw) * z_bas).astype(np.float32)

        if pre_edit is not None:
            d_macro = np.clip(d_macro + pre_edit, -0.35, 1.35).astype(np.float32)

        face_damp = None
        if local_face_protect and pkg.face_boxes:
            fboxes = pkg.face_boxes
            sc_f = min(1.0, 512.0 / float(max(oh, ow)))
            fw, fh = max(32, int(round(ow * sc_f))), max(32, int(round(oh * sc_f)))
            yy, xx = np.mgrid[0:fh, 0:fw].astype(np.float32)
            rescue_floor = float(_fast_percentile(d_macro, 48.0, mask=core_m if core_m.any() else None))
            face_mask_s = np.zeros((fh, fw), dtype=np.float32)
            lift_field_s = np.zeros((fh, fw), dtype=np.float32)
            for (x1, y1, x2, y2) in fboxes[:6]:
                bw, bh = max(8.0, x2 - x1), max(8.0, y2 - y1)
                cx_s, cy_s = 0.5 * (x1 + x2) * sc_f, 0.5 * (y1 + y2) * sc_f
                rx_s, ry_s = max(2.0, bw * 0.54 * sc_f), max(2.0, bh * 0.58 * sc_f)
                r2 = ((xx - cx_s) / rx_s) ** 2 + ((yy - cy_s) / ry_s) ** 2
                fm = np.clip((1.15 - r2) / 0.55, 0.0, 1.0)
                fm = fm * fm * (3.0 - 2.0 * fm)
                face_mask_s = np.maximum(face_mask_s, fm)
                fy0, fy1 = max(0, int(y1 + 0.18 * bh)), min(oh, int(y2 - 0.12 * bh))
                fx0, fx1 = max(0, int(x1 + 0.18 * bw)), min(ow, int(x2 - 0.18 * bw))
                if fy1 > fy0 + 4 and fx1 > fx0 + 4:
                    cur_f = float(np.median(d_macro[fy0:fy1, fx0:fx1]))
                    deficit = max(0.0, rescue_floor - cur_f)
                    if deficit > 0.02:
                        hx_s, hy_s = max(4.0, bw * 1.55 * sc_f), max(4.0, bh * 1.65 * sc_f)
                        hr2 = ((xx - cx_s) / hx_s) ** 2 + ((yy - cy_s) / hy_s) ** 2
                        halo = np.exp(-0.5 * hr2).astype(np.float32)
                        lift_field_s = np.maximum(lift_field_s, halo * min(0.11, deficit * 0.55))
            if float(lift_field_s.max()) > 0.005:
                lift_field = cv2.resize(lift_field_s, (ow, oh), interpolation=cv2.INTER_LINEAR) if sc_f < 1.0 else lift_field_s
                d_macro = np.clip(d_macro + lift_field * np.clip(eff_matte * 1.15, 0.0, 1.0), 0.0, 1.0).astype(np.float32)
            if float(face_mask_s.max()) > 0.02:
                face_mask = cv2.resize(face_mask_s, (ow, oh), interpolation=cv2.INTER_LINEAR) if sc_f < 1.0 else face_mask_s
                min_face_mm = min((b[2] - b[0]) * px_mm for b in fboxes[:6])
                f_att = float(np.clip(0.76 + 0.0048 * min_face_mm, 0.78, 0.89))
                face_damp = (1.0 - face_mask * (1.0 - f_att)).astype(np.float32)

        if use_normals and n_xyz is not None and local_rs > 0.02:
            _emit_progress(job_id, 84, "经典 v6.2 泊松曲面求解…")
            norm_scale = 0.72 + 0.90 * float(local_rs)
            lam = 0.00155 - 0.00102 * float(local_rs)
            macro_px = 135.0 * (1.0 + 0.18 * v62_thick_t)
            poisson_matte = np.maximum(eff_matte, 0.35).astype(np.float32) if is_complex_3d_scene else eff_matte
            h_sculpt = _screened_poisson_normal_depth_v62(
                n_xyz.astype(np.float32), d_macro * macro_px, poisson_matte,
                lam=lam, norm_scale=norm_scale, max_work=1024,
                s_max=1.42, face_damp=face_damp,
            )
        else:
            h_sculpt = cv2.bilateralFilter(d_macro, d=7, sigmaColor=0.025, sigmaSpace=max(2.0, 3.0 * scale_ref))

        ss = float(max(0.0, min(1.0, local_slope_soft)))
        if ss > 0.05:
            gx = cv2.Sobel(h_sculpt, cv2.CV_32F, 1, 0, ksize=3) * 0.25
            gy = cv2.Sobel(h_sculpt, cv2.CV_32F, 0, 1, ksize=3) * 0.25
            gmag = np.hypot(gx, gy)
            thr = float(_fast_percentile(gmag, 95.0, mask=fg_bin if fg_bin.any() else None))
            cliff_mask = np.clip((gmag - thr) / max(1e-4, thr * 1.4), 0.0, 1.0).astype(np.float32)
            cliff_mask = cv2.GaussianBlur(cliff_mask, (0, 0), max(1.8, 3.2 * scale_ref))
            cliff_mask = np.clip(cliff_mask * (1.5 * ss), 0.0, 0.78)
            h_ramp = cv2.GaussianBlur(h_sculpt, (0, 0), max(1.8, (1.8 + 3.8 * ss) * scale_ref))
            h_sculpt = h_sculpt * (1.0 - cliff_mask) + h_ramp * cliff_mask

        _emit_progress(job_id, 90, "经典 v6.2 动态范围映射与深度共识收口…")
        p001, p02, p95, p999 = [float(v) for v in _fast_percentile(
            h_sculpt, [0.05, 2.0, 95.2, 99.95], mask=core_m if core_m.any() else None
        )]
        span_m = max(1e-4, p95 - p02)
        u = (h_sculpt - p02) / span_m
        lo_knee, hi_knee = 0.065, 0.890
        mid_span = hi_knee - lo_knee
        bot_span = max(0.16, (p02 - p001) / span_m)
        bot_roll = lo_knee * np.exp(np.minimum(0.0, u) / max(0.14, bot_span * 0.75))
        top_span = max(0.14, (p999 - p95) / span_m)
        top_head = 0.985 - hi_knee
        top_roll = hi_knee + top_head * (1.0 - np.exp(-np.maximum(0.0, u - 1.0) / max(0.16, top_span * 0.78)))
        fg_n = np.where(u < 0.0, bot_roll, np.where(u <= 1.0, lo_knee + u * mid_span, top_roll))
        fg_n = np.clip(fg_n, 0.0, 0.985).astype(np.float32)

        if post_edit_pack is not None:
            post_delta, flatten_targets = post_edit_pack
            if float(np.abs(post_delta).max()) > 1e-4:
                fg_n = np.clip(fg_n + post_delta, 0.015, 0.985).astype(np.float32)
            for w_reg, fl_str in flatten_targets:
                reg_m = w_reg > 0.35
                if int(reg_m.sum()) > 16:
                    med = float(np.median(fg_n[reg_m]))
                    fg_n = fg_n * (1.0 - w_reg * fl_str) + med * (w_reg * fl_str)

        if use_bg_compress:
            bg_cap = float(max(0.0, min(0.18, bg_height)))
            if is_complex_3d_scene:
                bg_layer = bg_cap + 0.08 * fg_n
                m_soft = cv2.GaussianBlur(eff_matte, (0, 0), max(1.5, 2.4 * scale_ref))
                fg_floor = min(0.14, bg_cap + 0.015)
                fg_lift = fg_floor + (0.980 - fg_floor) * fg_n
                out = bg_layer * (1.0 - m_soft) + fg_lift * m_soft
            else:
                bg_layer = np.full((oh, ow), bg_cap, dtype=np.float32)
                if has_orig_alpha and orig_alpha_f is not None:
                    outer_sh = _sdf_rounded_shoulder(orig_alpha_f, max(2.0, bevel_px))
                    bg_layer = bg_layer * (0.35 + 0.65 * outer_sh)
                char_sh = _sdf_rounded_shoulder(eff_matte, max(2.0, bevel_px * 0.75))
                fg_floor = min(0.16, bg_cap + 0.02)
                fg_lift = fg_floor + (0.980 - fg_floor) * (0.04 * char_sh + 0.96 * char_sh * fg_n)
                m_soft = cv2.GaussianBlur(eff_matte, (0, 0), max(0.8, 1.2 * scale_ref))
                out = bg_layer * (1.0 - m_soft) + fg_lift * m_soft
            return np.clip(out, 0.0, 0.9804).astype(np.float32), core_m, scene_type
        else:
            if has_orig_alpha and orig_alpha_f is not None:
                sh = _sdf_rounded_shoulder(orig_alpha_f, max(2.0, bevel_px))
                out = (0.02 + 0.960 * fg_n) * (0.14 + 0.86 * sh)
            else:
                out = 0.02 + 0.960 * fg_n
            return np.clip(out, 0.0, 0.9804).astype(np.float32), core_m, scene_type

    def _solve_core(use_normals=True, local_rs=rs, local_slope_soft=slope_soft, local_face_protect=face_protect):
        if is_stratified:
            r_st = _solve_stratified_pop(
                use_normals=use_normals, local_rs=local_rs,
                local_slope_soft=local_slope_soft, local_face_protect=local_face_protect,
            )
            if r_st is not None:
                return r_st
        if is_v62_classic:
            return _solve_v62_classic(
                use_normals=use_normals, local_rs=local_rs,
                local_slope_soft=local_slope_soft, local_face_protect=local_face_protect,
            )
        prep_key = ("portrait", bool(bg_flatten))
        prep = pkg.prep_cache.get(prep_key)
        if prep is None:
            h0 = d_fine.astype(np.float32)
            use_bg_compress = False
            is_complex_3d_scene = False
            scene_type = "cutout" if has_orig_alpha else "simple_bg"
            eff_matte = fg_matte.astype(np.float32) if (has_split and bg_flatten) else (
                orig_alpha_f.astype(np.float32) if (has_orig_alpha and orig_alpha_f is not None) else np.ones((oh, ow), dtype=np.float32)
            )

            if has_split and bg_flatten:
                opaque_mask = (orig_alpha_f > 0.5) if (has_orig_alpha and orig_alpha_f is not None) else np.ones((oh, ow), dtype=bool)
                bg_in_opaque = opaque_mask & (fg_matte < 0.35)
                fg_in_opaque = opaque_mask & (fg_matte > 0.65)
                if int(bg_in_opaque.sum()) > 256 and int(fg_in_opaque.sum()) > 256:
                    d_bg_p15, d_bg_p55, d_bg_p85 = [float(v) for v in _fast_percentile(h0, [15.0, 55.0, 85.0], mask=bg_in_opaque)]
                    d_fg_p15, d_fg_p50 = [float(v) for v in _fast_percentile(h0, [15.0, 50.0], mask=fg_in_opaque)]
                    d_bg_iqr = d_bg_p85 - d_bg_p15

                    normal_bg_ratio = 0.0
                    if (not has_orig_alpha) and n_xyz is not None:
                        sc_n = min(1.0, 320.0 / float(max(oh, ow)))
                        nw_s, nh_s = max(32, int(round(ow * sc_n))), max(32, int(round(oh * sc_n)))
                        n_s = cv2.resize(n_xyz[:, :, :2].astype(np.float32), (nw_s, nh_s), interpolation=cv2.INTER_AREA)
                        sig_n = max(3.0, min(nw_s, nh_s) * 0.04)
                        nac = np.hypot(n_s[:, :, 0] - cv2.GaussianBlur(n_s[:, :, 0], (0, 0), sig_n),
                                       n_s[:, :, 1] - cv2.GaussianBlur(n_s[:, :, 1], (0, 0), sig_n))
                        bg_s = cv2.resize(bg_in_opaque.astype(np.uint8), (nw_s, nh_s), interpolation=cv2.INTER_NEAREST)
                        fg_s = cv2.resize(fg_in_opaque.astype(np.uint8), (nw_s, nh_s), interpolation=cv2.INTER_NEAREST) > 0
                        er_bg = max(2, int(round(min(nw_s, nh_s) * 0.022)))
                        bg_inner = cv2.erode(bg_s, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * er_bg + 1, 2 * er_bg + 1))) > 0
                        if int(bg_inner.sum()) > 64 and int(fg_s.sum()) > 64:
                            fg_n_p75 = max(0.08, float(np.percentile(nac[fg_s], 75.0)))
                            bg_n_p80 = float(np.percentile(nac[bg_inner], 80.0))
                            normal_bg_ratio = bg_n_p80 / fg_n_p75

                    if (not has_orig_alpha) and (d_bg_iqr > 0.16 or d_bg_p85 > d_fg_p15 + 0.04 or normal_bg_ratio > 0.35):
                        is_complex_3d_scene = True
                        scene_type = "complex_3d"
                        use_bg_compress = False
                        eff_matte = np.ones((oh, ow), dtype=np.float32)
                    elif d_fg_p50 > d_bg_p55 + 0.01:
                        use_bg_compress = True
                        depth_hi = max(d_bg_p55 + 0.10, min(d_fg_p15 + 0.03, d_bg_p55 + 0.16))
                        depth_lo = d_bg_p55 + 0.02
                        t_dep = np.clip((depth_hi - h0) / max(0.03, depth_hi - depth_lo), 0.0, 1.0)
                        depth_bg_prob = (t_dep * t_dep * (3.0 - 2.0 * t_dep)).astype(np.float32)
                        true_bg_prob = (1.0 - fg_matte) * depth_bg_prob
                        if has_orig_alpha:
                            true_bg_prob = np.maximum(true_bg_prob, np.clip((0.25 - fg_matte) / 0.22, 0.0, 1.0) * 0.88)
                        feather_sig = max(1.5, 1.5 * scale_ref)
                        eff_matte = np.clip(1.0 - cv2.GaussianBlur(true_bg_prob.astype(np.float32), (0, 0), feather_sig), 0.0, 1.0)
                        if has_orig_alpha and orig_alpha_f is not None:
                            eff_matte = np.clip(eff_matte * orig_alpha_f, 0.0, 1.0)
                elif not has_orig_alpha:
                    use_bg_compress = True

            fg_bin = (eff_matte > 0.45)

            if is_complex_3d_scene:
                core_m = np.ones((oh, ow), dtype=bool)
                plane1 = _fit_flat_background_plane(h0, n_xyz=n_xyz, max_tilt_frac=0.65)
                h_lvl = h0 - 0.94 * plane1
                lo, hi = _fast_percentile(h_lvl, [0.8, 99.4])
                d_raw = np.clip((h_lvl - float(lo)) / max(1e-5, float(hi - lo)), 0.0, 1.0).astype(np.float32)
            else:
                er = max(3, int(round(6.0 * scale_ref)))
                k_er = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * er + 1, 2 * er + 1))
                core_m = cv2.erode((eff_matte > 0.85).astype(np.uint8), k_er) > 0
                if int(core_m.sum()) < 256:
                    core_m = fg_bin
                core_for_ext = (eff_matte > 0.55) if int((eff_matte > 0.55).sum()) > 256 else fg_bin
                d_ext = _extrapolate_fg_depth(h0, core_for_ext)
                lo, hi = _fast_percentile(d_ext, [0.8, 99.2], mask=core_m if core_m.any() else None)
                d_raw = np.clip((d_ext - float(lo)) / max(1e-5, float(hi - lo)), 0.0, 1.0).astype(np.float32)

            prep = (scene_type, is_complex_3d_scene, use_bg_compress, eff_matte, fg_bin, core_m, d_raw)
            pkg.prep_cache[prep_key] = prep
        else:
            scene_type, is_complex_3d_scene, use_bg_compress, eff_matte, fg_bin, core_m, d_raw = prep

        # v8.2 Strictly Monotonic Fattal Bas-Relief (DCT-II @ 1280px)
        z_bas = _dct_monotonic_basrelief(d_raw, tau=0.008 + 0.003 * thick_t, alpha_pow=0.80, max_boost=1.45, max_work=1280)
        blo, bhi = _fast_percentile(z_bas, [0.8, 99.2], mask=core_m if core_m.any() else None)
        z_bas = np.clip((z_bas - float(blo)) / max(1e-5, float(bhi - blo)), 0.0, 1.0).astype(np.float32)
        w_raw = 0.54 + 0.16 * thick_t
        d_macro = (w_raw * d_raw + (1.0 - w_raw) * z_bas).astype(np.float32)

        # Inject semantic region edits into Float32 macro prior BEFORE Screened Poisson
        if pre_edit is not None:
            d_macro = np.clip(d_macro + pre_edit, -0.35, 1.35).astype(np.float32)

        # v8.2 Skin-Only Porcelain Face Protector (keeps face skin smooth while leaving hair strands untouched)
        face_mid_damp = None
        face_inner_mask = None
        if local_face_protect and pkg.face_boxes:
            fboxes = pkg.face_boxes
            skin_outer, skin_inner = _build_skin_face_masks(rgb_up, fboxes, ow, oh)
            # Gentle rescue ONLY for deeply buried faces
            sc_f = min(1.0, 512.0 / float(max(oh, ow)))
            fw, fh = max(32, int(round(ow * sc_f))), max(32, int(round(oh * sc_f)))
            yy, xx = np.mgrid[0:fh, 0:fw].astype(np.float32)
            rescue_floor = float(_fast_percentile(d_macro, 46.0, mask=core_m if core_m.any() else None))
            lift_field_s = np.zeros((fh, fw), dtype=np.float32)
            for (x1, y1, x2, y2) in fboxes[:6]:
                bw, bh = max(8.0, x2 - x1), max(8.0, y2 - y1)
                cx_s, cy_s = 0.5 * (x1 + x2) * sc_f, 0.5 * (y1 + y2) * sc_f
                fy0, fy1 = max(0, int(y1 + 0.18 * bh)), min(oh, int(y2 - 0.12 * bh))
                fx0, fx1 = max(0, int(x1 + 0.18 * bw)), min(ow, int(x2 - 0.18 * bw))
                if fy1 > fy0 + 4 and fx1 > fx0 + 4:
                    cur_f = float(np.median(d_macro[fy0:fy1, fx0:fx1]))
                    deficit = max(0.0, rescue_floor - cur_f)
                    if deficit > 0.02:
                        hx_s, hy_s = max(4.0, bw * 1.55 * sc_f), max(4.0, bh * 1.65 * sc_f)
                        hr2 = ((xx - cx_s) / hx_s) ** 2 + ((yy - cy_s) / hy_s) ** 2
                        halo = np.exp(-0.5 * hr2).astype(np.float32)
                        lift_field_s = np.maximum(lift_field_s, halo * min(0.11, deficit * 0.55))
            if float(lift_field_s.max()) > 0.005:
                lift_field = cv2.resize(lift_field_s, (ow, oh), interpolation=cv2.INTER_LINEAR) if sc_f < 1.0 else lift_field_s
                d_macro = np.clip(d_macro + lift_field * np.clip(eff_matte * 1.15, 0.0, 1.0), 0.0, 1.0).astype(np.float32)
            if float(skin_outer.max()) > 0.02:
                min_face_mm = min((b[2] - b[0]) * px_mm for b in fboxes[:6])
                f_att = float(np.clip(0.76 + 0.0040 * min_face_mm, 0.76, 0.88))
                face_mid_damp = (1.0 - skin_outer * (1.0 - f_att)).astype(np.float32)
                face_inner_mask = skin_inner

        if use_normals and n_xyz is not None and local_rs > 0.02:
            _emit_progress(job_id, 84, "立体曲面融合求解…")
            # v8.2 Thickness-Adaptive & Preset-Responsive Multi-Band Sculptural Budget
            rs_eff = min(0.98, float(local_rs))
            thin_boost = 1.0 + 0.14 * max(0.0, 1.0 - thick_t * 1.5)
            rs_scale = 0.54 + 0.60 * rs_eff
            macro_aspect = (0.105 + 0.032 * thick_t) * (1.10 - 0.14 * rs_eff)
            norm_mid = 2.00 * rs_scale * thin_boost
            norm_fine = 1.25 * rs_scale * thin_boost
            cutoff_frac = 0.24 * (1.14 - 0.18 * rs_eff)
            poisson_matte = np.maximum(eff_matte, 0.35).astype(np.float32) if is_complex_3d_scene else eff_matte
            h_sculpt = _v8_multiband_poisson(
                n_xyz.astype(np.float32), d_macro, poisson_matte,
                max_work=1280,
                cutoff_frac=cutoff_frac,
                macro_aspect=macro_aspect,
                norm_mid_gain=norm_mid,
                norm_fine_boost=norm_fine,
                s_max=1.92,
                nz_floor=0.36,
                face_mid_damp=face_mid_damp,
                face_inner_mask=face_inner_mask,
            )
        else:
            h_sculpt = cv2.bilateralFilter(d_macro, d=7, sigmaColor=0.025, sigmaSpace=max(2.0, 3.0 * scale_ref))

        if is_complex_3d_scene and not has_orig_alpha:
            plane2 = _fit_flat_background_plane(h_sculpt, n_xyz=None, max_tilt_frac=0.95)
            h_sculpt = (h_sculpt - 0.96 * plane2).astype(np.float32)

        ss = float(max(0.0, min(1.0, local_slope_soft)))
        if ss > 0.05:
            gx = cv2.Sobel(h_sculpt, cv2.CV_32F, 1, 0, ksize=3) * 0.25
            gy = cv2.Sobel(h_sculpt, cv2.CV_32F, 0, 1, ksize=3) * 0.25
            gmag = np.hypot(gx, gy)
            thr = float(_fast_percentile(gmag, 95.0, mask=fg_bin if fg_bin.any() else None))
            cliff_mask = np.clip((gmag - thr) / max(1e-4, thr * 1.4), 0.0, 1.0).astype(np.float32)
            cliff_mask = cv2.GaussianBlur(cliff_mask, (0, 0), max(1.8, 3.2 * scale_ref))
            cliff_mask = np.clip(cliff_mask * (1.5 * ss), 0.0, 0.78)
            h_ramp = cv2.GaussianBlur(h_sculpt, (0, 0), max(1.8, (1.8 + 3.8 * ss) * scale_ref))
            h_sculpt = h_sculpt * (1.0 - cliff_mask) + h_ramp * cliff_mask

        # v8.2 Adaptive Full-Dome Dynamic Range Mapping:
        # Broad domes near the top (small p994-p975) anchor near p994 -> ZERO flat tabletops;
        # Spiky tiny outliers (large p994-p975) cap at p975+0.065*span -> preserves full midrange 3D contrast!
        _emit_progress(job_id, 90, "优化立体动态范围与平滑收口…")
        p001, p02, p975, p994, p999 = [float(v) for v in _fast_percentile(
            h_sculpt, [0.05, 0.8, 97.5, 99.4, 99.98], mask=core_m if core_m.any() else None
        )]
        base_span = max(1e-4, p975 - p02)
        p_hi = min(p994, p975 + 0.065 * base_span)
        span_m = max(1e-4, p_hi - p02)
        u = (h_sculpt - p02) / span_m
        lo_knee, hi_knee = 0.020, 0.935
        mid_span = hi_knee - lo_knee
        bot_span = max(0.12, (p02 - p001) / span_m)
        bot_roll = lo_knee * np.exp(np.minimum(0.0, u) / max(0.10, bot_span * 0.72))
        top_span = max(0.08, (p999 - p_hi) / span_m)
        top_head = 0.996 - hi_knee
        top_roll = hi_knee + top_head * (1.0 - np.exp(-np.maximum(0.0, u - 1.0) / max(0.09, top_span * 0.85)))
        fg_n = np.where(u < 0.0, bot_roll, np.where(u <= 1.0, lo_knee + u * mid_span, top_roll))
        fg_n = np.clip(fg_n, 0.0, 0.996).astype(np.float32)

        # Apply post-Poisson semantic residual / flatten cleanly in Float32 (zero 8-bit steps!)
        if post_edit_pack is not None:
            post_delta, flatten_targets = post_edit_pack
            if float(np.abs(post_delta).max()) > 1e-4:
                fg_n = np.clip(fg_n + post_delta, 0.015, 0.992).astype(np.float32)
            for w_reg, fl_str in flatten_targets:
                reg_m = w_reg > 0.35
                if int(reg_m.sum()) > 16:
                    med = float(np.median(fg_n[reg_m]))
                    fg_n = fg_n * (1.0 - w_reg * fl_str) + med * (w_reg * fl_str)

        if use_bg_compress:
            bg_cap = float(max(0.0, min(0.18, bg_height)))
            if is_complex_3d_scene:
                bg_layer = bg_cap + 0.08 * fg_n
                m_soft = cv2.GaussianBlur(eff_matte, (0, 0), max(1.5, 2.4 * scale_ref))
                fg_floor = min(0.12, bg_cap + 0.03)
                fg_lift = fg_floor + (0.990 - fg_floor) * fg_n
                out = bg_layer * (1.0 - m_soft) + fg_lift * m_soft
            else:
                bg_layer = np.full((oh, ow), bg_cap, dtype=np.float32)
                if has_orig_alpha and orig_alpha_f is not None:
                    outer_sh = _sdf_rounded_shoulder(orig_alpha_f, max(2.0, bevel_px))
                    bg_layer = bg_layer * (0.35 + 0.65 * outer_sh)
                char_sh = _sdf_rounded_shoulder(eff_matte, max(2.0, bevel_px * 0.70))
                fg_floor = min(0.12, bg_cap + 0.03)
                fg_lift = fg_floor + (0.990 - fg_floor) * (0.03 * char_sh + 0.97 * char_sh * fg_n)
                m_soft = cv2.GaussianBlur(eff_matte, (0, 0), max(0.8, 1.1 * scale_ref))
                out = bg_layer * (1.0 - m_soft) + fg_lift * m_soft
            out = np.clip(out, 0.0, 1.0).astype(np.float32)
        else:
            if has_orig_alpha and orig_alpha_f is not None:
                sh = _sdf_rounded_shoulder(orig_alpha_f, max(2.0, bevel_px))
                out = (0.015 + 0.975 * fg_n) * (0.14 + 0.86 * sh)
            else:
                out = 0.015 + 0.975 * fg_n
            out = np.clip(out, 0.0, 1.0).astype(np.float32)

        return out, core_m, scene_type

    if mode == "relief3d":
        height_f, core_m, scene_type = _solve_core(use_normals=True)
    elif mode == "layered":
        shoulder = _sdf_rounded_shoulder(fg_matte, bevel_px) if has_split else np.ones((oh, ow), dtype=np.float32)
        scene_type = "layered"
        core_m = (fg_matte > 0.45) if has_split else np.ones((oh, ow), dtype=bool)
        if has_split:
            bg_layer = np.full((oh, ow), bg_height, dtype=np.float32)
            fg_base = np.full((oh, ow), fg_height, dtype=np.float32)
            if d_fine is not None and fg_volume > 0.02:
                sc_f, _, _ = _solve_core(use_normals=False, local_rs=0.45, local_slope_soft=0.15, local_face_protect=False)
                fg_base = fg_height * (1.0 - fg_volume * 0.45) + (fg_volume * 0.48) * sc_f
            height_f = bg_layer + (fg_base - bg_layer) * shoulder
        else:
            height_f = np.full((oh, ow), fg_height * 0.75, dtype=np.float32)
            if pkg.d_macro is not None and fg_volume > 0.02:
                height_f = height_f + (pkg.d_macro - 0.5) * (fg_volume * 0.5)
    else:  # oil_texture
        base_sc, core_m, scene_type = _solve_core(use_normals=False, local_rs=0.35, local_slope_soft=0.25, local_face_protect=False)
        height_f = 0.14 + 0.72 * base_sc

    # Automatic v8.2 Print-Safe Cliff Guard (default 53° in portrait mode; disabled in authentic v6.2 classic unless requested)
    if is_v62_classic and not (slope_cap_deg and float(slope_cap_deg) >= 20.0):
        eff_slope_cap = 0.0
    else:
        eff_slope_cap = float(slope_cap_deg) if (slope_cap_deg and float(slope_cap_deg) >= 20.0) else 53.0
        height_f = _apply_physical_slope_cap(height_f, thick_mm, px_mm, max_deg=eff_slope_cap, iters=3)

    # Optional procedural physical surface texture
    if tex_kind and tex_kind != "none" and tex_amp > 0.004:
        tex = generate_procedural_texture(rgb_up, tex_kind, period_px=tex_period)
        if tex_target == "bg" and has_split:
            t_mask = np.clip(1.0 - fg_matte, 0.0, 1.0)
            if has_orig_alpha:
                t_mask = t_mask * (orig_alpha_f > 0.85).astype(np.float32)
        elif tex_target == "fg" and has_split:
            t_mask = fg_matte
        else:
            t_mask = np.ones((oh, ow), dtype=np.float32)
        if tex_kind == "oil_flow":
            g_act = cv2.cvtColor(rgb_up, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
            g_mag = cv2.magnitude(cv2.Sobel(g_act, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(g_act, cv2.CV_32F, 0, 1, ksize=3))
            g_env = cv2.GaussianBlur(np.clip(g_mag * 2.5, 0.0, 1.0), (0, 0), 5.0)
            t_mask = t_mask * (0.42 + 0.58 * g_env)
        height_f = height_f + tex * (tex_amp * t_mask)

    height_f = np.clip(height_f, 0.0, 1.0).astype(np.float32)
    if has_orig_alpha:
        height_f = height_f * orig_alpha_f

    # Persist Float32 result on package for downstream SAM readout & Varnish generation
    pkg.last_height_f = height_f
    pkg.last_thickness_mm = thick_mm
    pkg.last_phys = (pw_mm, ph_mm)

    diag = _compute_physical_diagnostics(height_f, core_m, thick_mm, pw_mm, ph_mm, scene_type)
    diag["activeEdits"] = edits_used
    diag["geomSource"] = pkg.geom_source
    diag["sceneMode"] = sm
    diag["slopeCapDeg"] = round(eff_slope_cap, 1)

    out_u8 = np.clip(height_f * 255.0 + 0.5, 0, 255).astype(np.uint8)
    if has_orig_alpha:
        out_png_arr = np.dstack([out_u8, out_u8, out_u8, pkg.alpha_up])
    else:
        out_png_arr = np.dstack([out_u8, out_u8, out_u8, np.full((oh, ow), 255, dtype=np.uint8)])

    stage_b_ms = int((time.perf_counter() - t0) * 1000)
    return out_png_arr, diag, stage_b_ms


# ==============================================================================
# RPC Handlers: relief_gen, relief_solve, relief_sam_pick, relief_varnish
# ==============================================================================
def handle_relief_gen(req):
    t0 = time.perf_counter()
    job_id = req.get("jobId")
    _emit_progress(job_id, 5, "解码全分辨率真原图…")
    rgba, raw_bytes = _decode_image(req["image"])
    h, w = rgba.shape[:2]

    mode = str(req.get("mode", "relief3d"))
    max_side = int(max(1024, min(3072, int(req.get("maxSide", 2400)))))
    target_w = int(req.get("targetWidth") or w)
    target_h = int(req.get("targetHeight") or h)
    out_scale = min(1.0, float(max_side) / float(max(target_w, target_h)))
    ow = max(128, int(round(target_w * out_scale)))
    oh = max(128, int(round(target_h * out_scale)))

    bevel_px = float(max(0.0, min(64.0, float(req.get("bevelPx", 8.0))))) * (ow / float(max(1, target_w)))
    bg_height = float(max(0.0, min(0.6, float(req.get("bgHeight", 0.04 if mode == "relief3d" else 0.14)))))
    fg_height = float(max(0.3, min(1.0, float(req.get("fgHeight", 0.82)))))
    fg_volume = float(max(0.0, min(1.0, float(req.get("fgVolume", 0.35 if mode == "layered" else 0.70)))))
    slope_soft = float(max(0.0, min(1.0, float(req.get("detailWeight", 0.0 if mode == "relief3d" else 0.30)))))
    slope_cap_deg = float(max(0.0, min(80.0, float(req.get("slopeCapDeg", 0.0)))))
    relief_strength = float(max(0.0, min(1.0, float(req.get("reliefStrength", 0.75)))))
    thickness_mm = float(max(0.3, min(5.0, float(req.get("thicknessMm", 2.5)))))
    phys_w_mm = float(req.get("physWidthMm") or 0.0)
    phys_h_mm = float(req.get("physHeightMm") or 0.0)
    hd_faces = bool(req.get("hdFaces", req.get("faceProtect", True)))
    bg_flatten = bool(req.get("bgFlatten", True))
    scene_mode = str(req.get("sceneMode", "portrait")).strip().lower()
    if scene_mode in ("stratified", "pop", "scene", "bg_pop"):
        scene_mode = "stratified"
    elif scene_mode in ("v62", "classic", "classic_v62"):
        scene_mode = "v62"
    else:
        scene_mode = "portrait"
    geom_source = str(req.get("geomSource", "v8_auto"))
    force_reextract = bool(req.get("forceReextract", False))
    region_edits = req.get("regionEdits") or []

    tex_kind = str(req.get("texKind", "oil_flow" if mode == "oil_texture" else ("canvas" if mode == "layered" else "none")))
    tex_target = str(req.get("texTarget", "bg" if mode == "layered" else "all"))
    tex_amp = float(max(0.0, min(0.35, float(req.get("texAmp", 0.10 if mode == "oil_texture" else (0.09 if mode == "layered" else 0.0))))))
    tex_period = float(max(4.0, min(48.0, float(req.get("texPeriod", 14.0)))))

    pkg, cache_hit, stage_a_ms = extract_geometry_package(
        rgba, raw_bytes, ow, oh, mode=mode, hd_faces=hd_faces,
        geom_source=geom_source, force_reextract=force_reextract, job_id=job_id,
    )
    if cache_hit:
        _emit_progress(job_id, 82, "极速重算立体浮雕…")

    out_png_arr, diag, stage_b_ms = solve_relief_from_package(
        pkg, mode=mode, scene_mode=scene_mode, thickness_mm=thickness_mm, relief_strength=relief_strength,
        bg_flatten=bg_flatten, bg_height=bg_height, bevel_px=bevel_px,
        slope_soft=slope_soft, slope_cap_deg=slope_cap_deg,
        phys_w_mm=phys_w_mm, phys_h_mm=phys_h_mm, face_protect=hd_faces,
        region_edits=region_edits, fg_height=fg_height, fg_volume=fg_volume,
        tex_kind=tex_kind, tex_target=tex_target, tex_amp=tex_amp, tex_period=tex_period,
        job_id=job_id,
    )

    vram_free_mb, vram_total_mb = _get_vram_info()
    if scene_mode == "stratified":
        engine_tag = f"v8.5 分层突人引擎 ({thickness_mm:.1f}mm)"
    elif scene_mode == "v62":
        engine_tag = f"v6.2 经典含背景引擎 ({thickness_mm:.1f}mm)"
    else:
        engine_tag = f"v8.2 人物特化引擎 ({thickness_mm:.1f}mm)"

    _emit_progress(job_id, 96, "导出高清浮雕高度图…")
    png_b64 = _encode_png(out_png_arr)
    _emit_progress(job_id, 100, "完成")

    diag["cacheHit"] = cache_hit
    diag["stageAMs"] = stage_a_ms
    diag["stageBMs"] = stage_b_ms
    return {
        "ok": True,
        "engineVersion": "8.5",
        "image": png_b64,
        "geoKey": pkg.geo_key,
        "cacheHit": cache_hit,
        "stageAMs": stage_a_ms,
        "stageBMs": stage_b_ms,
        "width": ow,
        "height": oh,
        "mode": mode,
        "sceneMode": scene_mode,
        "hasSubjectSplit": pkg.has_split,
        "engine": engine_tag,
        "reliefDiag": diag,
        "vramFreeMb": vram_free_mb,
        "vramTotalMb": vram_total_mb,
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


def handle_relief_solve(req):
    """Sub-second Stage B solver using an already cached Float32 GeoPackage (0 GPU inference!)."""
    t0 = time.perf_counter()
    geo_key = str(req.get("geoKey") or "")
    pkg = get_geo_package(geo_key)
    if pkg is None:
        return {"ok": False, "cacheMiss": True, "error": "Float32 几何缓存未命中或已释放，请先执行一次生成"}

    mode = str(req.get("mode", "relief3d"))
    scene_mode = str(req.get("sceneMode", "portrait")).strip().lower()
    if scene_mode in ("stratified", "pop", "scene", "bg_pop"):
        scene_mode = "stratified"
    elif scene_mode in ("v62", "classic", "classic_v62"):
        scene_mode = "v62"
    else:
        scene_mode = "portrait"
    thickness_mm = float(max(0.3, min(5.0, float(req.get("thicknessMm", pkg.last_thickness_mm or 2.5)))))
    relief_strength = float(max(0.0, min(1.0, float(req.get("reliefStrength", 0.75)))))
    bg_flatten = bool(req.get("bgFlatten", True))
    bg_height = float(max(0.0, min(0.6, float(req.get("bgHeight", 0.04)))))
    target_w = int(req.get("targetWidth") or pkg.orig_w or pkg.ow)
    bevel_px = float(max(0.0, min(64.0, float(req.get("bevelPx", 8.0))))) * (pkg.ow / float(max(1, target_w)))
    slope_soft = float(max(0.0, min(1.0, float(req.get("detailWeight", 0.0)))))
    slope_cap_deg = float(max(0.0, min(80.0, float(req.get("slopeCapDeg", 0.0)))))
    phys_w_mm = float(req.get("physWidthMm") or 0.0)
    phys_h_mm = float(req.get("physHeightMm") or 0.0)
    region_edits = req.get("regionEdits") or []

    out_png_arr, diag, stage_b_ms = solve_relief_from_package(
        pkg, mode=mode, scene_mode=scene_mode, thickness_mm=thickness_mm, relief_strength=relief_strength,
        bg_flatten=bg_flatten, bg_height=bg_height, bevel_px=bevel_px,
        slope_soft=slope_soft, slope_cap_deg=slope_cap_deg,
        phys_w_mm=phys_w_mm, phys_h_mm=phys_h_mm, face_protect=pkg.hd_faces,
        region_edits=region_edits,
    )
    png_b64 = _encode_png(out_png_arr)
    diag["cacheHit"] = True
    diag["stageAMs"] = 0
    diag["stageBMs"] = stage_b_ms
    mode_tag = "分层突人" if scene_mode == "stratified" else ("经典 v6.2" if scene_mode == "v62" else "人物特化")
    return {
        "ok": True,
        "engineVersion": "8.5",
        "image": png_b64,
        "geoKey": pkg.geo_key,
        "cacheHit": True,
        "stageAMs": 0,
        "stageBMs": stage_b_ms,
        "width": pkg.ow,
        "height": pkg.oh,
        "mode": mode,
        "sceneMode": scene_mode,
        "hasSubjectSplit": pkg.has_split,
        "engine": f"极速重算 · {mode_tag} ({thickness_mm:.1f}mm)",
        "reliefDiag": diag,
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


def handle_relief_sam_pick(req):
    """Click-to-segment a semantic part on the cached relief image via Meta SAM ViT-B,
    cache the high-res soft mask inside GeoPackage.sam_masks, and return mask stats + preview PNG."""
    global _sam_relief_embed_key, _sam_relief_work_shape
    t0 = time.perf_counter()
    points = req.get("points") or []
    if not points:
        return {"ok": False, "error": "至少需要一个点击坐标"}

    geo_key = str(req.get("geoKey") or "")
    pkg = get_geo_package(geo_key)

    # If user opened Height Editor directly without generating via craft-forge first, extract geometry automatically!
    # A09: 传入原图时先按内容 SHA-256 查找同一张图的已有缓存，未命中再重新提取，彻底杜绝跨图复用
    if pkg is None and req.get("image"):
        rgba, raw_bytes = _decode_image(req["image"])
        img_hash = hashlib.sha256(raw_bytes).hexdigest()[:16]
        prev_key = _IMG_TO_LAST_GEO.get(img_hash)
        if prev_key and prev_key in _GEO_CACHE:
            _GEO_CACHE.move_to_end(prev_key)
            pkg = _GEO_CACHE[prev_key]
        else:
            h, w = rgba.shape[:2]
            max_side = int(max(1024, min(2048, int(req.get("maxSide", 1600)))))
            sc = min(1.0, float(max_side) / float(max(w, h)))
            ow, oh = max(128, int(round(w * sc))), max(128, int(round(h * sc)))
            pkg, _, _ = extract_geometry_package(rgba, raw_bytes, ow, oh, mode="relief3d", hd_faces=True, geom_source="v8_auto")
            # Also run a quick baseline solve so last_height_f is populated
            solve_relief_from_package(pkg, thickness_mm=float(req.get("thicknessMm", 2.5)))

    if pkg is None:
        return {"ok": False, "cacheMiss": True, "error": "请先生成一次浮雕或传入原图"}

    rgb = pkg.rgb_up
    oh, ow = pkg.oh, pkg.ow
    max_sam = 1024
    s_sam = min(1.0, float(max_sam) / float(max(oh, ow)))
    sw, sh = max(64, int(round(ow * s_sam))), max(64, int(round(oh * s_sam)))
    work_rgb = cv2.resize(rgb, (sw, sh), interpolation=cv2.INTER_AREA) if s_sam < 1.0 else rgb

    predictor = _load_sam()
    torch, _ = _get_torch()
    with torch.no_grad():
        if _sam_relief_embed_key != pkg.geo_key or _sam_relief_work_shape != (sw, sh):
            predictor.set_image(work_rgb)
            _sam_relief_embed_key = pkg.geo_key
            _sam_relief_work_shape = (sw, sh)
        coords = []
        labels = []
        for p in points:
            # Accept either normalized [0..1] or pixel coordinates
            px, py = float(p[0]), float(p[1])
            if 0.0 <= px <= 1.001 and 0.0 <= py <= 1.001:
                coords.append([px * sw, py * sh])
            else:
                coords.append([px * (sw / float(max(1, ow))), py * (sh / float(max(1, oh)))])
            labels.append(int(p[2]) if len(p) > 2 else 1)
        masks, scores, _ = predictor.predict(
            point_coords=np.array(coords, dtype=np.float32),
            point_labels=np.array(labels, dtype=np.int32),
            multimask_output=True,
        )

    # Prefer well-scoped semantic part (index 1 or best score in [0.15%, 65%] area) rather than selecting the whole frame
    total_px = float(sw * sh)
    best_idx = int(np.argmax(scores))
    gran = str(req.get("granularity") or "part").lower()  # fine | part | whole
    if gran == "fine":
        best_idx = 0
    elif gran == "whole":
        best_idx = len(masks) - 1
    else:
        cands = []
        for i in range(len(masks)):
            frac = float(masks[i].sum()) / total_px
            if 0.001 <= frac <= 0.65:
                # Slight preference for medium-sized crisp parts over giant whole-image masks
                pref = float(scores[i]) - (0.08 if frac > 0.45 else 0.0)
                cands.append((pref, i))
        if cands:
            cands.sort(key=lambda x: x[0], reverse=True)
            best_idx = cands[0][1]

    m_bin = (masks[best_idx].astype(np.uint8)) * 255
    m_bin = cv2.morphologyEx(m_bin, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    m_bin = cv2.morphologyEx(m_bin, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    m_full = cv2.resize(m_bin.astype(np.float32) / 255.0, (ow, oh), interpolation=cv2.INTER_LINEAR)
    guide = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0
    m_refined = np.clip(_fast_guided_filter_gray(guide, m_full, r=4, eps=5e-4), 0.0, 1.0).astype(np.float32)
    m_soft = np.where((m_full > 0.05) & (m_full < 0.95), m_refined, m_full).astype(np.float32)

    mask_id = str(req.get("maskId") or f"sam_{int(time.time() * 1000) % 1000000}")
    pkg.sam_masks[mask_id] = m_soft
    pkg.sam_masks.move_to_end(mask_id)
    while len(pkg.sam_masks) > 16:
        pkg.sam_masks.popitem(last=False)

    # Stats from Float32 last_height_f
    m_bool = m_soft > 0.45
    area_pct = round(float(m_bool.mean()) * 100.0, 2)
    thick = float(pkg.last_thickness_mm or req.get("thicknessMm") or 2.5)
    avg_mm = min_mm = max_mm = 0.0
    if pkg.last_height_f is not None and int(m_bool.sum()) > 0:
        hv = pkg.last_height_f[m_bool] * thick
        avg_mm = round(float(np.mean(hv)), 2)
        min_mm = round(float(np.percentile(hv, 5.0)), 2)
        max_mm = round(float(np.percentile(hv, 95.0)), 2)

    # Compact binary mask PNG (max 640px) for fast frontend overlay contour
    pv_s = min(1.0, 640.0 / float(max(ow, oh)))
    pw, ph = max(32, int(round(ow * pv_s))), max(32, int(round(oh * pv_s)))
    m_pv = (np.clip(cv2.resize(m_soft, (pw, ph), interpolation=cv2.INTER_AREA), 0.0, 1.0) * 255.0).astype(np.uint8)
    mask_rgba = np.zeros((ph, pw, 4), dtype=np.uint8)
    mask_rgba[:, :, 0] = 34
    mask_rgba[:, :, 1] = 197
    mask_rgba[:, :, 2] = 94
    mask_rgba[:, :, 3] = m_pv

    return {
        "ok": True,
        "geoKey": pkg.geo_key,
        "maskId": mask_id,
        "score": round(float(scores[best_idx]), 4),
        "areaPct": area_pct,
        "avgHeightMm": avg_mm,
        "minHeightMm": min_mm,
        "maxHeightMm": max_mm,
        "maskPreview": _encode_png(mask_rgba),
        "width": ow,
        "height": oh,
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


# ==============================================================================
# Layer 4A: Smart Selective UV Gloss Varnish Mask Generator
# ==============================================================================
def handle_relief_varnish(req):
    """Generate a print-ready RGBA UV Gloss Varnish mask (alpha = gloss coverage) for eufyMake E1.
    Presets:
      - 'anime_smart'   : Eyes + lips + specular catchlights + jewelry/gems/crystal sheen glossy; skin & cloth matte!
      - 'eyes_gems'     : Tight jewel-like accents strictly on eyes, specular stars, and vivid gems/accessories.
      - 'highlights'    : High-relief specular crests & bright highlights across the sculpture.
      - 'subject_gloss' : Full foreground subject glossy, background strictly matte.
    """
    t0 = time.perf_counter()
    preset = str(req.get("preset", "anime_smart")).lower()
    sensitivity = float(max(0.0, min(100.0, float(req.get("sensitivity", 52.0))))) / 100.0
    expand_px = int(max(0, min(8, int(req.get("expandPx", 2)))))

    geo_key = str(req.get("geoKey") or "")
    pkg = get_geo_package(geo_key)

    if pkg is not None:
        rgb = pkg.rgb_up
        alpha = pkg.alpha_up
        fg_matte = pkg.fg_matte
        has_orig_alpha = pkg.has_orig_alpha
        face_boxes = pkg.face_boxes or []
        n_xyz = pkg.n_xyz
        height_f = pkg.last_height_f
        ow, oh = pkg.ow, pkg.oh
    elif req.get("image"):
        rgba, _ = _decode_image(req["image"])
        h, w = rgba.shape[:2]
        max_side = int(max(512, min(2048, int(req.get("maxSide", 1600)))))
        sc = min(1.0, float(max_side) / float(max(w, h)))
        ow, oh = max(128, int(round(w * sc))), max(128, int(round(h * sc)))
        rgb = cv2.resize(rgba[:, :, :3], (ow, oh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LANCZOS4)
        alpha = cv2.resize(rgba[:, :, 3], (ow, oh), interpolation=cv2.INTER_LINEAR)
        has_orig_alpha = bool(float((alpha < 24).mean()) > 0.025)
        fg_matte, _ = run_birefnet_matte(rgba[:, :, :3], rgba[:, :, 3], ow, oh)
        face_boxes = _get_face_boxes_cached(rgb)
        n_xyz = None
        height_f = None
    else:
        return {"ok": False, "error": "缺少图片或几何缓存"}

    orig_a = (alpha.astype(np.float32) / 255.0) if has_orig_alpha else np.ones((oh, ow), dtype=np.float32)
    fg_w = np.clip(fg_matte * orig_a, 0.0, 1.0).astype(np.float32)
    fg_bool = fg_w > 0.45
    if not fg_bool.any():
        fg_bool = orig_a > 0.45

    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV).astype(np.float32)
    sat = hsv[:, :, 1] / 255.0
    val = hsv[:, :, 2] / 255.0
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255.0

    scale_ref = min(ow, oh) / 1000.0
    blur_sig = max(4.0, 11.0 * scale_ref)
    val_local_peak = np.maximum(0.0, val - cv2.GaussianBlur(val, (0, 0), blur_sig))
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3) * 0.25
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3) * 0.25
    edge_mag = np.hypot(gx, gy)

    # 1. Build face-aware eye/lip gloss map & matte-skin protection oval
    eye_lip_mask = np.zeros((oh, ow), dtype=np.float32)
    skin_protect = np.zeros((oh, ow), dtype=np.float32)
    if face_boxes:
        yy, xx = np.mgrid[0:oh, 0:ow].astype(np.float32)
        for (x1, y1, x2, y2) in face_boxes[:6]:
            bw, bh = max(12.0, x2 - x1), max(12.0, y2 - y1)
            cx, cy = 0.5 * (x1 + x2), 0.5 * (y1 + y2)
            r2 = ((xx - cx) / (bw * 0.50)) ** 2 + ((yy - cy) / (bh * 0.54)) ** 2
            face_ov = np.clip((1.05 - r2) / 0.25, 0.0, 1.0)
            skin_protect = np.maximum(skin_protect, face_ov)

            # Eye band: 30%..56% vertically, 14%..86% horizontally inside face box
            # Strictly targets vivid/darker iris + adjacent specular catchlights (never bangs or skin bridge!)
            ey0, ey1 = max(0, int(y1 + 0.30 * bh)), min(oh, int(y1 + 0.56 * bh))
            ex0, ex1 = max(0, int(x1 + 0.14 * bw)), min(ow, int(x1 + 0.86 * bw))
            if ey1 > ey0 + 6 and ex1 > ex0 + 6:
                patch_s = sat[ey0:ey1, ex0:ex1]
                patch_v = val[ey0:ey1, ex0:ex1]
                patch_p = val_local_peak[ey0:ey1, ex0:ex1]
                # Estimate face skin baseline from cheek band below eyes
                cy0, cy1 = min(oh - 1, int(y1 + 0.56 * bh)), min(oh, int(y1 + 0.74 * bh))
                cx0, cx1 = max(0, int(x1 + 0.22 * bw)), min(ow, int(x1 + 0.78 * bw))
                if cy1 > cy0 + 2 and cx1 > cx0 + 2:
                    skin_v = float(np.median(val[cy0:cy1, cx0:cx1]))
                    skin_s = float(np.median(sat[cy0:cy1, cx0:cx1]))
                else:
                    skin_v, skin_s = 0.82, 0.16
                # Smooth dual-eye oval gate (prevents straight horizontal rectangle cuts on shadowed forehead bangs!)
                ph_e, pw_e = ey1 - ey0, ex1 - ex0
                yy_e, xx_e = np.mgrid[0:ph_e, 0:pw_e].astype(np.float32)
                ny_e = (yy_e / max(1.0, ph_e - 1.0)) * 2.0 - 1.0
                nx_l = ((xx_e / max(1.0, pw_e - 1.0)) - 0.25) / 0.22
                nx_r = ((xx_e / max(1.0, pw_e - 1.0)) - 0.75) / 0.22
                oval_l = (nx_l * nx_l + ny_e * ny_e) <= 1.0
                oval_r = (nx_r * nx_r + ny_e * ny_e) <= 1.0
                bridge_mask = oval_l | oval_r
                # Iris/pupil = clearly darker than cheek skin OR noticeably more saturated than cheek skin
                iris_core = bridge_mask & (
                    (patch_v < max(0.32, skin_v - 0.16)) |
                    ((patch_s > skin_s + 0.12) & (patch_v < skin_v - 0.04))
                )
                # Keep specular catchlights strictly inside/touching the iris
                k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
                iris_u8 = cv2.morphologyEx(iris_core.astype(np.uint8) * 255, cv2.MORPH_OPEN, k3)
                iris_near = cv2.dilate(iris_u8, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0
                eye_bin = (iris_u8 > 127) | (iris_near & bridge_mask & (patch_p > 0.055))
                eye_u8 = cv2.morphologyEx(eye_bin.astype(np.uint8) * 255, cv2.MORPH_CLOSE, k3)
                eye_u8 = cv2.morphologyEx(eye_u8, cv2.MORPH_OPEN, k3)
                eye_lip_mask[ey0:ey1, ex0:ex1] = np.maximum(eye_lip_mask[ey0:ey1, ex0:ex1], eye_u8.astype(np.float32) / 255.0)

            # Subtle lip gloss zone: 70%..83% vertically, 36%..64% horizontally
            ly0, ly1 = max(0, int(y1 + 0.70 * bh)), min(oh, int(y1 + 0.83 * bh))
            lx0, lx1 = max(0, int(x1 + 0.36 * bw)), min(ow, int(x1 + 0.64 * bw))
            if ly1 > ly0 + 3 and lx1 > lx0 + 3:
                p_r = rgb[ly0:ly1, lx0:lx1, 0].astype(np.float32) / 255.0
                p_g = rgb[ly0:ly1, lx0:lx1, 1].astype(np.float32) / 255.0
                p_b = rgb[ly0:ly1, lx0:lx1, 2].astype(np.float32) / 255.0
                warm_lip = np.maximum(0.0, p_r - 0.5 * (p_g + p_b)) * (0.35 + 2.8 * edge_mag[ly0:ly1, lx0:lx1])
                if float(warm_lip.max()) > 0.09:
                    l_thr = float(np.percentile(warm_lip, 86.0 - 10.0 * sensitivity))
                    lip_bin = (warm_lip >= max(0.085, l_thr)).astype(np.uint8) * 255
                    lip_bin = cv2.morphologyEx(lip_bin, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
                    eye_lip_mask[ly0:ly1, lx0:lx1] = np.maximum(eye_lip_mask[ly0:ly1, lx0:lx1], lip_bin.astype(np.float32) / 255.0)

    # 2. Compute mask per preset
    if preset == "subject_gloss":
        raw_mask = fg_w.copy()
        preset_label = "主体全光油 · 背景哑光"
    else:
        # Specular catchlights & hair sheen (focused, never flooding matte white fabric!)
        v_fg = val[fg_bool]
        s_fg = sat[fg_bool]
        p_fg = val_local_peak[fg_bool]
        v_hi_thr = float(np.percentile(v_fg, 94.0 - 10.0 * sensitivity))
        p_hi_thr = max(0.065, float(np.percentile(p_fg, 93.0 - 10.0 * sensitivity)))

        specular = np.clip((val_local_peak - p_hi_thr * 0.78) / max(0.04, p_hi_thr * 0.75), 0.0, 1.0)
        bright_sheen = np.clip((val - v_hi_thr) / max(0.04, 1.0 - v_hi_thr), 0.0, 1.0) * np.clip(val_local_peak * 7.5, 0.15, 1.0)

        # Gems / sunglasses / metallic vivid accents (high saturation + crisp edge detail)
        s_hi_thr = max(0.48, float(np.percentile(s_fg, 88.0 - 12.0 * sensitivity)))
        gems = np.clip((sat - s_hi_thr) / max(0.08, 1.0 - s_hi_thr), 0.0, 1.0) * np.clip(val * 1.35, 0.0, 1.0) * np.clip(edge_mag * 5.2 + 0.30, 0.0, 1.0)

        if n_xyz is not None:
            nz_crest = np.power(np.clip(np.abs(n_xyz[:, :, 2].astype(np.float32)), 0.0, 1.0), 4.0)
            specular = specular * (0.65 + 0.45 * nz_crest)

        if preset == "eyes_gems":
            gloss_score = np.maximum(eye_lip_mask, np.maximum(specular * 0.85, gems * 0.88) * (1.0 - 0.94 * skin_protect))
            thr = 0.56 - 0.14 * sensitivity
            preset_label = "眼眸与高光宝石点睛"
        elif preset == "highlights":
            h_boost = np.clip((height_f - 0.52) / 0.36, 0.0, 1.0) if height_f is not None else np.ones((oh, ow), dtype=np.float32) * 0.7
            gloss_score = np.maximum(eye_lip_mask * 0.9, (0.50 * bright_sheen + 0.60 * specular) * (0.40 + 0.60 * h_boost))
            gloss_score = gloss_score * (1.0 - 0.80 * skin_protect) + eye_lip_mask * 0.95
            thr = 0.50 - 0.14 * sensitivity
            preset_label = "浮雕高光峰脊局光"
        else:  # anime_smart
            gloss_score = np.maximum(
                eye_lip_mask,
                np.maximum(np.maximum(specular, bright_sheen * 0.85), gems * 0.84) * (1.0 - 0.94 * skin_protect),
            )
            thr = 0.52 - 0.14 * sensitivity
            preset_label = "智能局光（眼眸/发丝高光/饰品亮 · 皮肤哑光）"

        raw_mask = ((gloss_score * fg_w) >= max(0.18, thr)).astype(np.float32)

    # 3. Clean UV-printable islands: remove micro-dust, apply gentle expand + crisp anti-aliased edge
    u8 = (np.clip(raw_mask, 0.0, 1.0) * 255.0).astype(np.uint8)
    if preset != "subject_gloss":
        # Open to strip unprintable 1-2px noise, close to join clean gloss ribbons
        u8 = cv2.morphologyEx(u8, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
        u8 = cv2.morphologyEx(u8, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
        # Filter tiny connected specks < min_area
        n_lbl, lbls, stats, _ = cv2.connectedComponentsWithStats((u8 > 127).astype(np.uint8), connectivity=8)
        min_area = max(10, int(round(14.0 * scale_ref * scale_ref)))
        clean = np.zeros_like(u8)
        for i in range(1, n_lbl):
            if stats[i, cv2.CC_STAT_AREA] >= min_area:
                clean[lbls == i] = 255
        u8 = clean
        if expand_px > 0:
            k_d = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * expand_px + 1, 2 * expand_px + 1))
            u8 = cv2.dilate(u8, k_d)
        u8 = cv2.GaussianBlur(u8, (3, 3), 0.7)
        u8 = np.where(u8 >= 90, np.clip((u8.astype(np.float32) - 80.0) * (255.0 / 175.0), 0, 255).astype(np.uint8), 0)

    # Respect original transparent silhouette
    if has_orig_alpha:
        u8 = np.minimum(u8, alpha)

    cov_pct = round(float((u8 > 127).sum()) / max(1.0, float(fg_bool.sum())) * 100.0, 1)

    # Encode clean crystalline ice-blue RGBA PNG (Studio inkMode='gloss' prints UV varnish on alpha>0)
    out_rgba = np.zeros((oh, ow, 4), dtype=np.uint8)
    out_rgba[:, :, 0] = 205
    out_rgba[:, :, 1] = 242
    out_rgba[:, :, 2] = 255
    out_rgba[:, :, 3] = u8

    return {
        "ok": True,
        "maskImage": _encode_png(out_rgba),
        "width": ow,
        "height": oh,
        "coveragePct": cov_pct,
        "preset": preset,
        "presetLabel": preset_label,
        "faceCount": len(face_boxes),
        "elapsedMs": int((time.perf_counter() - t0) * 1000),
    }


def get_engine_status():
    return {
        "engineVersion": "8.3",
        "sceneModes": ["portrait", "scene"],
        "depthPro": has_depthpro(),
        "da2Large": has_da2_large(),
        "stableNormal": has_stablenormal(),
        "birefnetProvider": _birefnet_provider,
        "comfy25d": check_comfy_status(timeout=0.5),
        "cachedGeos": list(_GEO_CACHE.keys()),
    }
