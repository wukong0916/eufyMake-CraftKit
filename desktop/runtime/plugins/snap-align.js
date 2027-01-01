/*!
 * eufyMake Studio - 大头针钉点对齐 (snap-align v4.0.0)
 * ---------------------------------------------------------------------
 * 从「点 / 角」出发，彻底抛弃不靠谱的外轮廓框线识别：
 *   1. 在图案上放置 ①号红钉 / ②号蓝钉（默认对角，也可切换「调钉位」移到任意特征点/圆孔）。
 *   2. 「钉点对齐」：拖 ①号钉 平移定位并钉死；拖 ②号钉 时 ①号钉纹丝不动，
 *      整张图绕 ①号钉 实时旋转 + 缩放（可选锁定原尺寸只旋转）一次严丝合缝！
 *   3. 拖动时鼠标旁自动浮出 6× 圆形放大准星 + OpenCV 亚像素角点自动磁吸（按住 Alt 临时关闭磁吸）。
 *   4. 松手后可选中 ① 或 ② 单独用方向键 0.1mm 微调，另一颗钉死不动。
 *   5. 半透看底 + 按住看纯底图 (B)，关面板或打印前 100% 自动还原不透明度与辅助层。
 */
(function () {
  'use strict';
  const EM = window.EM;
  if (!EM || !EM.register) return;
  function getBridgeBase() {
    if (window.EM && typeof window.EM.getBridgeBase === 'function') return window.EM.getBridgeBase();
    return 'http://127.0.0.1:' + (Number(window.__EM_BRIDGE_PORT__) || 17820);
  }
  const old = window.__EM_SNAP;
  if (old && typeof old.__dispose === 'function') { try { old.__dispose(); } catch (_) {} }

  const S = {
    open: false,
    uiTab: 'anchor',    // 'anchor' (拖锚点对齐，通用) | 'auto' (自动对齐：居中/沿边/二次套印)
    detectMode: 'auto', // 'auto' (5路智能择优) | 'color' (色差) | 'edge' (轮廓边) | 'chroma' (色温抗光)
    mode: 'align',      // 'align' (拖钉带图对齐) | 'place' (调整钉子在图案上的附着点)
    pinPreset: 'diag',  // 'diag' (默认对角) | 'shape' (实形) | 'top' | 'bottom' | 'left' | 'right'
    lockScale: false,   // true = 拖②号钉只旋转不缩放
    lockAngle: false,   // true = 拖②号钉只等比缩放不歪斜（按住 Ctrl 也可临时触发）
    magnet: true,       // 边缘/角点自动磁吸（默认开启，按住 Alt 可临时关闭）
    slowDrag: false,    // 精密减速慢拖（1/6 速度 + 10× 高清放大镜，也可直接按住 Shift 临时触发）
    xray: false,
    xrayPct: 50,
    blink: false,
    autoBlink: false,   // 自动节拍闪视对拍（0.36s 交替切换，全图肉眼检 0.1mm 跳动）
    anaglyph: false,    // 红青双色叠影（底材=青色、图案=红色，歪则红青双边、对准则合灰）
    aligning: false,    // 一键套准 / 居中对齐进行中
    centerMat: null,    // 定心模式识别到的材料几何信息
    metrics: null,      // 实时误差体检结果 { hasEdges, angleDeg, angleSide, offXMm, offYMm, sides, roiScale, artAngleRad }
    showHudBadges: true,// 画布外侧轻标尺（松手自动显出、拖动即隐）
    stepMm: 0.1,
    bleedMm: 0.1,       // 无损微出血/留白步长（0.01 / 0.02 / 0.05 / 0.10 / 0.20 / 0.50 mm，纯等比绕心缩放，绝不修改原图像素）
    quadLoupe: false,   // 默认关闭，按需点「四角」或快捷键 Alt+Q 开启；支持「横条(默认不挡图) / 贴角(原位环绕) / 2×2」三种形态
    quadLayout: (function () { try { const v = localStorage.getItem('em_quad_layout_v1'); return (v === 'orbit' || v === 'grid' || v === 'strip') ? v : 'strip'; } catch (_) { return 'strip'; } })(),
    quadZoom: 18,       // 放大倍率：8× ~ 32× 滚轮无级变焦或点击档位切换
    quadView: 'corners',// 'corners' (四角) | 'edges' (四边中点) | 'shape' (实形极点)
    quadSolo: -1,       // -1 = 四格同屏, 0..3 = 单击放大单格
    quadUserDragged: false,
    watchPts: [],       // [{ id, x, y, ox, oy, zoom }] 右键画布原地生成的 1~3 颗无框圆形盯梢镜（带细引线 + 0.5mm 刻度）
    outline: false,     // 异形轮廓线模式（透明底/异形底材专用：高亮真实图形轮廓边）
    activePin: -1,      // -1 = 整图微移, 0 = ①号钉, 1 = ②号钉, 2 = ③号钉
    pins: [],           // [{ id, color, label, sx, sy }]
    targets: [],        // bound design objects
    groupAngleRad: 0,   // oriented frame angle for multi-image Anker Logical Groups
    undoStack: [],
  };

  const UI = { panelCtrl: null, node: null, fields: null, overlay: null, loupeWrap: null, loupeCv: null, loupeTag: null, quadWrap: null, quadCvs: [], quadOrbitWrap: null, calloutWrap: null };
  let watchSeq = 1, quadDimTimer = null, quadHovered = false;
  const DEG = Math.PI / 180;
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const compat = () => window.EM505 || window.__EM505__;
  const toast = (m) => EM && EM.toast && EM.toast(m);
  const safe = (fn, fb) => { try { return fn(); } catch (_) { return fb; } };

  let mc = null, running = false, restoring = false;
  let offBridge = null, ticker = null, autoBlinkTimer = null;
  let metricsTimer = null, metricsSeq = 0;
  let alignOpSeq = 0, transformRev = 0, centerPreSnap = null;
  let dragPin = null;       // { idx, pointerId, stepSnapshot, snapPt, lastQueryMs }
  let snapCache = null;     // { key, bg, el, w, h, dataUrl, imageKey }
  let bedPriorCache = null; // { key, el, rgb: [r, g, b] }
  let lastBgRef = null;
  let lastBgSig = '';
  let bgChangeTimer = 0;
  let localSnapCv = null;   // reusable offscreen canvas for 1:1 native-pixel magnet patches
  let snapReqSeq = 0;       // monotonic request sequence to discard stale async magnet results
  let pendingSnapPt = null; // queued latest point when a magnet request is in flight (zero dropped drags!)
  let lastSnapLock = null;  // hysteresis lock { kind, sx, sy, edge }
  let liveSnapVis = null;   // on-canvas magnetic guide visual { kind, sx, sy, edge, parallel }
  let snapCorners = [];     // [{ sx, sy }] in scene coords
  let snapEdges = [];       // [{ x1, y1, x2, y2, len, kind }] in scene coords
  let snapInFlight = false;
  let overlayRaf = 0;
  let visionDownUntil = 0;  // 视觉桥接不可用时静默冷却，自动秒切纯 JS 亚像素引擎（零报错、零依赖）
  const markedOpacity = new Set();
  const silCache = new WeakMap();

  /* ---- 完整位图内容签名：避免多轮同分辨率 DataURL 快照/擦除编辑因前 64 字符相同而命中旧缓存 ---- */
  function bitmapContentKey(o, el) {
    if (!o || !el) return '';
    const src = String(el.currentSrc || el.src || '');
    const mid = src.length > 160 ? src.slice((src.length >> 1) - 16, (src.length >> 1) + 16) : '';
    const bw = el.naturalWidth || el.width || 0;
    const bh = el.naturalHeight || el.height || 0;
    return bw + 'x' + bh + '|' + (o.width || 0) + 'x' + (o.height || 0) + '|' +
      (o.cropX || 0) + ',' + (o.cropY || 0) + '|' +
      src.length + ':' + src.slice(0, 48) + ':' + mid + ':' + src.slice(-32) + '|' + (o._cacheHash || '');
  }

  function getBgSignature(bg) {
    if (!bg) return '';
    const el = bitmap(bg);
    const l = Math.round((bg.left || 0) * 10), t = Math.round((bg.top || 0) * 10);
    const sx = Math.round((bg.scaleX || 1) * 1000), sy = Math.round((bg.scaleY || 1) * 1000);
    const a = Math.round((bg.angle || 0) * 100);
    return (bg.id || '') + '|' + l + ',' + t + ',' + sx + ',' + sy + ',' + a + '|' + (el ? bitmapContentKey(bg, el) : '');
  }

  /* ---- 多轮复杂快照防串场：检测到相机快照新增/重拍/从快照箱载入切换时，即时清零上一轮的床色、中心锁与磁吸缓存 ---- */
  function ensureFreshSnapshotState(opts) {
    const bg = findBgImage();
    const sig = getBgSignature(bg);
    if (bg === lastBgRef && sig === lastBgSig) return bg;
    const hadPrev = !!(lastBgRef || lastBgSig);
    lastBgRef = bg;
    lastBgSig = sig;
    if (!hadPrev) return bg;
    bedPriorCache = null;
    snapCache = null;
    snapCorners = [];
    snapEdges = [];
    lastSnapLock = null;
    liveSnapVis = null;
    S.metrics = null;
    ++metricsSeq;
    ++snapReqSeq;
    ++alignOpSeq;
    ++transformRev;
    centerPreSnap = null;
    if (S.centerMat) {
      S.centerMat = null;
      if (S.pins.length && S.pins[0] && S.pins[0].badge === '心') {
        const live = new Set(objects());
        const tgs = S.targets.filter(o => live.has(o) && isDesignObject(o));
        const fr = getTargetsFrame(tgs);
        if (fr && fr.matrix) {
          const p0 = project(fr.matrix, { x: -fr.hw, y: -fr.hh });
          const p1 = project(fr.matrix, { x: fr.hw, y: fr.hh });
          S.pins = [
            { id: 0, color: '#16a34a', label: '①', badge: '1', sx: p0.x, sy: p0.y },
            { id: 1, color: '#2563eb', label: '②', badge: '2', sx: p1.x, sy: p1.y },
          ];
          S.activePin = 1;
          cachePinLocals();
          if (UI.overlay) UI.overlay.innerHTML = '';
        } else {
          S.pins = [];
          S.activePin = -1;
        }
      }
    }
    if (S.open && !(opts && opts.silent)) {
      renderDiagCard();
      renderOverlay();
      syncUI();
      if (bg && !(opts && opts.skipReschedule)) scheduleMetrics(200);
    }
    return bg;
  }

  /* ---- 带超时中断的视觉桥接请求：并发跑 3D 浮雕占满 GPU 队列时，对齐秒切纯 JS 引擎绝不卡死 ---- */
  const SNAP_CAP = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || (window.EM && window.EM.capabilities) || { loopback: true, proBridge: true };
  async function fetchVisionJson(body, timeoutMs) {
    if (!SNAP_CAP.loopback || !SNAP_CAP.proBridge) {
      return { _webLocalOnly: true, _netErr: true };
    }
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => { try { ac.abort(); } catch (_) {} }, timeoutMs || 5000) : 0;
    try {
      const hdrs = { 'Content-Type': 'application/json' };
      const tk = (typeof window.__EM_BRIDGE_TOKEN__ === 'string' && window.__EM_BRIDGE_TOKEN__.trim()) || '';
      if (tk) hdrs['X-CraftKit-Token'] = tk;
      const resp = await fetch(getBridgeBase() + '/v1/vision/corner-snap', {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify(body),
        signal: ac ? ac.signal : undefined,
      });
      if (!resp.ok) {
        let errJson = null;
        try { errJson = await resp.json(); } catch (_) {}
        if (errJson && typeof errJson === 'object' && typeof errJson.error === 'string' && errJson.error && resp.status !== 401 && resp.status !== 403) {
          return { ...errJson, ok: false, rejected: true, _httpStatus: resp.status };
        }
        return { _httpErr: resp.status, error: errJson && errJson.error ? errJson.error : '' };
      }
      return await resp.json();
    } catch (err) {
      if (err && err.name === 'AbortError') {
        // 后端正忙（如同时在跑 RTX 浮雕），仅短暂避让 2.5s，不误判离线 20s！
        visionDownUntil = Math.max(visionDownUntil, Date.now() + 2500);
        return { _aborted: true };
      }
      visionDownUntil = Date.now() + 4000;
      return { _netErr: true };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* ---- 从整张相机快照稀疏采样全局床面主色先验（1ms 缓存）：即使局部 ROI 边缘被多块底材占满仍可精准识别黑/灰床！ ---- */
  function getBedRgbPrior(bg) {
    if (!bg) return null;
    const el = bitmap(bg);
    if (!el) return null;
    const key = (bg.id || '') + '|' + bitmapContentKey(bg, el);
    if (bedPriorCache && bedPriorCache.el === el && bedPriorCache.key === key) return bedPriorCache.rgb;
    const cv = document.createElement('canvas');
    try {
      const sz = 48;
      cv.width = sz; cv.height = sz;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      drawObjBitmap(ctx, bg, 0, 0, sz, sz);
      const d = ctx.getImageData(0, 0, sz, sz).data;
      const px = [];
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 240) continue;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        px.push([r, g, b, 0.299 * r + 0.587 * g + 0.114 * b]);
      }
      if (px.length < 32) return null;
      // 3D 粗直方图找整幅底图最大面积的平台主色（若多个平台亮/暗峰并存，取总票数最高的平台色）
      const bins = new Map();
      for (const p of px) {
        const k = ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4);
        let e = bins.get(k);
        if (!e) { e = { cnt: 0, sr: 0, sg: 0, sb: 0 }; bins.set(k, e); }
        e.cnt++; e.sr += p[0]; e.sg += p[1]; e.sb += p[2];
      }
      let best = null;
      for (const e of bins.values()) {
        if (!best || e.cnt > best.cnt) best = e;
      }
      if (!best || best.cnt < 16) return null;
      const rgb = [Math.round(best.sr / best.cnt), Math.round(best.sg / best.cnt), Math.round(best.sb / best.cnt)];
      bedPriorCache = { key, el, rgb };
      return rgb;
    } catch (_) {
      return null;
    } finally {
      cv.width = cv.height = 0;
    }
  }

  /* ---- 从实心轮廓边界点提取图案主直边方向集（弧度 [0, π)），支撑 30°/45°/60°/90° 任意多边形平行磁吸！ ---- */
  function extractBoundaryEdgeAngles(bPts, sw, sh, scaleXToLocal, scaleYToLocal) {
    const nPts = bPts.length >> 1;
    if (nPts < 24) return [0, Math.PI / 2];
    // 构建网格快速邻居查找，计算局部切线方向直方图（3° 一档，共 60 档）
    const grid = new Uint8Array(sw * sh);
    for (let i = 0; i < nPts; i++) grid[bPts[i * 2 + 1] * sw + bPts[i * 2]] = 1;
    const bins = new Float32Array(60);
    const step = Math.max(1, Math.floor(nPts / 480));
    const r = Math.max(2, Math.min(6, Math.round(Math.min(sw, sh) * 0.02)));
    for (let i = 0; i < nPts; i += step) {
      const x = bPts[i * 2], y = bPts[i * 2 + 1];
      let sxx = 0, sxy = 0, syy = 0, cnt = 0;
      const y0 = Math.max(0, y - r), y1 = Math.min(sh - 1, y + r);
      const x0 = Math.max(0, x - r), x1 = Math.min(sw - 1, x + r);
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * sw;
        for (let xx = x0; xx <= x1; xx++) {
          if (!grid[row + xx]) continue;
          const dx = (xx - x) * scaleXToLocal, dy = (yy - y) * scaleYToLocal;
          sxx += dx * dx; sxy += dx * dy; syy += dy * dy; cnt++;
        }
      }
      if (cnt < 4) continue;
      // 2x2 协方差主特征向量即局部切线方向
      const tr = sxx + syy;
      const diff = sxx - syy;
      const disc = Math.hypot(diff, 2 * sxy);
      const l1 = 0.5 * (tr + disc), l2 = 0.5 * (tr - disc);
      // 仅对足够笔直的局部段投票（丢弃尖角与碎噪点）
      if (l1 < 1e-4 || (l2 / Math.max(1e-6, l1)) > 0.16) continue;
      let ang = 0.5 * Math.atan2(2 * sxy, diff);
      if (ang < 0) ang += Math.PI;
      if (ang >= Math.PI) ang -= Math.PI;
      const b = Math.min(59, Math.floor((ang / Math.PI) * 60));
      bins[b] += 1;
      bins[(b + 59) % 60] += 0.45;
      bins[(b + 1) % 60] += 0.45;
    }
    let total = 0;
    for (let i = 0; i < 60; i++) total += bins[i];
    if (total < 12) return [0, Math.PI / 2];
    const peaks = [];
    for (let i = 0; i < 60; i++) {
      const v = bins[i];
      if (v >= bins[(i + 59) % 60] && v >= bins[(i + 1) % 60] && v >= total * 0.055) {
        const prev = bins[(i + 59) % 60], next = bins[(i + 1) % 60];
        const denom = prev - 2 * v + next;
        const off = Math.abs(denom) > 1e-4 ? clamp(0.5 * (prev - next) / denom, -0.5, 0.5) : 0;
        let rad = ((i + 0.5 + off) / 60) * Math.PI;
        if (rad < 0) rad += Math.PI;
        if (rad >= Math.PI) rad -= Math.PI;
        peaks.push({ rad, v });
      }
    }
    peaks.sort((a, b) => b.v - a.v);
    const out = [];
    for (const p of peaks) {
      if (out.every(a => { const d = Math.abs(a - p.rad); return Math.min(d, Math.PI - d) > 10 * DEG; })) {
        out.push(p.rad);
      }
      if (out.length >= 6) break;
    }
    return out.length ? out : [0, Math.PI / 2];
  }

  /* ---- 异形/透明底图案分析：提取真实实心轮廓边界、最远两点、四极点与高亮轮廓图 (<3ms 缓存) ---- */
  function getSilhouetteInfo(o) {
    if (!o) return null;
    const el = bitmap(o);
    if (!el) return null;
    const bw = el.naturalWidth || el.width || 0, bh = el.naturalHeight || el.height || 0;
    if (!bw || !bh) return null;
    const key = bitmapContentKey(o, el);
    const prev = silCache.get(o);
    if (prev && prev.el === el && prev.key === key) return prev;

    const maxS = 480;
    const sc = Math.min(1, maxS / Math.max(bw, bh));
    const sw = Math.max(16, Math.round(bw * sc));
    const sh = Math.max(16, Math.round(bh * sc));
    const cv = document.createElement('canvas');
    cv.width = sw; cv.height = sh;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    let d;
    try {
      drawObjBitmap(ctx, o, 0, 0, sw, sh);
      d = ctx.getImageData(0, 0, sw, sh).data;
    } catch (_) {
      return null;
    } finally {
      cv.width = cv.height = 0;
    }
    const alphaAt = (x, y) => d[(y * sw + x) * 4 + 3];

    // 检测外接矩形四角是否处于透明虚空
    const pad = Math.max(1, Math.round(Math.min(sw, sh) * 0.03));
    const cornerPts = [[pad, pad], [sw - 1 - pad, pad], [pad, sh - 1 - pad], [sw - 1 - pad, sh - 1 - pad]];
    let emptyCorners = 0;
    for (const [cx, cy] of cornerPts) if (alphaAt(cx, cy) < 32) emptyCorners++;

    // 提取真实实心边界像素 + 同步绘制 1.5px 荧光绿外轮廓贴图
    const outCv = document.createElement('canvas');
    outCv.width = sw; outCv.height = sh;
    const octx = outCv.getContext('2d');
    const oid = octx.createImageData(sw, sh);
    const od = oid.data;
    const bPts = [];
    let minX = sw, maxX = -1, minY = sh, maxY = -1;
    let ptL = null, ptR = null, ptT = null, ptB = null;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        if (alphaAt(x, y) < 128) continue;
        const isEdge = (x === 0 || y === 0 || x === sw - 1 || y === sh - 1 ||
          alphaAt(x - 1, y) < 128 || alphaAt(x + 1, y) < 128 ||
          alphaAt(x, y - 1) < 128 || alphaAt(x, y + 1) < 128);
        if (!isEdge) continue;
        const idx = (y * sw + x) * 4;
        // 荧光青绿描边（在深底/白底上都极其醒目）
        od[idx] = 0; od[idx + 1] = 235; od[idx + 2] = 140; od[idx + 3] = 245;
        bPts.push(x, y);
        if (x < minX) { minX = x; ptL = [x, y]; }
        if (x > maxX) { maxX = x; ptR = [x, y]; }
        if (y < minY) { minY = y; ptT = [x, y]; }
        if (y > maxY) { maxY = y; ptB = [x, y]; }
      }
    }
    octx.putImageData(oid, 0, 0);

    const hw = (o.width || 100) / 2, hh = (o.height || 100) / 2;
    const toLocal = (px, py) => ({ x: ((px + 0.5) / sw - 0.5) * (o.width || 100), y: ((py + 0.5) / sh - 0.5) * (o.height || 100) });

    // 在抽样边界点里找最远实心轮廓点对（最大旋转基准臂长，对位精度最高！）
    let bestA = { x: -hw, y: -hh }, bestB = { x: hw, y: hh }, bestD2 = -1;
    const nPts = bPts.length >> 1;
    if (nPts >= 2) {
      const step = Math.max(1, Math.floor(nPts / 140));
      const sample = [];
      for (let i = 0; i < nPts; i += step) sample.push([bPts[i * 2], bPts[i * 2 + 1]]);
      for (let i = 0; i < sample.length; i++) {
        const [x1, y1] = sample[i];
        for (let j = i + 1; j < sample.length; j++) {
          const dx = sample[j][0] - x1, dy = sample[j][1] - y1;
          const d2 = dx * dx + dy * dy;
          if (d2 > bestD2) { bestD2 = d2; bestA = toLocal(x1, y1); bestB = toLocal(sample[j][0], sample[j][1]); }
        }
      }
      // 尽量让 ① 在上方或左方，符合直觉
      if (bestA.y > bestB.y + hh * 0.25 || (Math.abs(bestA.y - bestB.y) <= hh * 0.25 && bestA.x > bestB.x)) {
        const tmp = bestA; bestA = bestB; bestB = tmp;
      }
    }

    const extrema4 = [
      { loc: ptT ? toLocal(ptT[0], ptT[1]) : { x: 0, y: -hh }, lbl: '顶极点' },
      { loc: ptB ? toLocal(ptB[0], ptB[1]) : { x: 0, y: hh }, lbl: '底极点' },
      { loc: ptL ? toLocal(ptL[0], ptL[1]) : { x: -hw, y: 0 }, lbl: '左极点' },
      { loc: ptR ? toLocal(ptR[0], ptR[1]) : { x: hw, y: 0 }, lbl: '右极点' },
    ];
    // 同时挑一个离 bestA—bestB 连线最远的真实轮廓点作为 ③号钉默认位（避免异形图 ③号钉落到虚空）
    let bestC = { x: hw, y: -hh }, bestArea = -1;
    if (nPts >= 3) {
      const abx = bestB.x - bestA.x, aby = bestB.y - bestA.y;
      const stepC = Math.max(1, Math.floor(nPts / 140));
      for (let i = 0; i < nPts; i += stepC) {
        const pt = toLocal(bPts[i * 2], bPts[i * 2 + 1]);
        const area = Math.abs(abx * (pt.y - bestA.y) - aby * (pt.x - bestA.x));
        if (area > bestArea) { bestArea = area; bestC = pt; }
      }
    }
    const edgeAngles = extractBoundaryEdgeAngles(bPts, sw, sh, (o.width || 100) / sw, (o.height || 100) / sh);
    const info = { key, el, isIrregular: emptyCorners >= 2 && nPts >= 8, farthestPair: [bestA, bestB], thirdPoint: bestC, extrema4, edgeAngles, outlineCanvas: outCv };
    silCache.set(o, info);
    return info;
  }

  function editPage() {
    const pg = compat()?.page?.() || EM?.page?.() || 'editor2d';
    return pg === 'editor2d' || pg === '2dStudio';
  }
  function objects() { return mc ? mc.getObjects() : []; }
  function bitmap(o) { return o && (o._dsBaseElement || o._element || o._originalElement); }
  function redraw() { if (mc && !mc.disposed) mc.requestRenderAll(); }

  function isDesignObject(o) {
    if (!o || o._emSnapHelper || o._emRegOutline || o._emCanvasBgHelper || o.isClipOutline || o._emSnapRefBg) return false;
    if (o.isWorkspaceBg || o.isBackgroundImage || o.isBgImage || o.isCameraBg) return false;
    if (/^(workspace|contour_)|WorkspaceBG/i.test(o.id || '')) return false;
    return o.selectable !== false || o.type === 'image' || o.type === 'group' || o.isSVG;
  }

  function findBgImage() {
    const list = objects();
    const explicit = list.find(o => o._emSnapRefBg);
    if (explicit) return explicit;
    // 严禁把抓手拖动画布（DringPlugin 临时把全部图层设 selectable=false）或用户锁定的普通 UUID 设计图当成相机快照！
    const dring = !!(mc && mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.DringPlugin && mc.editor.pluginMap.DringPlugin.dragMode);
    const cam = list.filter(o => {
      if (!o || o.type !== 'image' || o._emSnapHelper || o._emCanvasBgHelper || o.id === 'workspace') return false;
      if (o.isBackgroundImage || o.isBgImage || o.isCameraBg) return true;
      if (/^workspace\d+-|snapshot|camera|bgimage/i.test(String(o.id || '') + String(o.name || ''))) return true;
      if (!dring && o.selectable === false && !o._isLock && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(o.id || ''))) return true;
      return false;
    });
    return cam.length ? cam[cam.length - 1] : null;
  }

  function getPxPerMm() {
    const ws = objects().find(o => o.id === 'workspace');
    const c = mc;
    if (ws && ws.width && c) {
      const physW = safe(() => window.__psdEditor?.canvasSize?.width) || safe(() => c.editor?.canvasSize?.width) || (ws.width >= 1000 ? ws.width / 10 : 0);
      if (physW > 0 && ws.getScaledWidth) {
        const sw = ws.getScaledWidth();
        if (sw > 10) return sw / physW;
      }
    }
    return 50 / 25.4;
  }

  function expandLogicalGroups(list) {
    if (!mc || !Array.isArray(list) || !list.length) return [];
    const gp = safe(() => mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.GroupPlugin, null);
    const out = [];
    const seen = new Set();
    const pushObj = (o) => {
      if (o && !seen.has(o) && isDesignObject(o)) { seen.add(o); out.push(o); }
    };
    for (const o of list) {
      if (!o) continue;
      let expanded = false;
      if (gp && o.id && typeof gp._resolveOutermostGroup === 'function' && typeof gp._collectGroupLeafObjects === 'function') {
        const outer = safe(() => gp._resolveOutermostGroup(o.id), null);
        if (outer && outer._isLogicalGroup && outer.id) {
          const leaves = safe(() => gp._collectGroupLeafObjects(outer.id), null);
          if (Array.isArray(leaves) && leaves.length >= 2) {
            leaves.forEach(pushObj);
            expanded = true;
          }
        }
      }
      if (!expanded) pushObj(o);
    }
    return out;
  }

  function ensureWorldTargets() {
    if (!mc) return;
    const act = mc.getActiveObject && mc.getActiveObject();
    if (act && /^activeSelection$/i.test(act.type || '')) {
      mc.discardActiveObject();
    }
  }

  function detectInitialGroupAngle(targets, act) {
    if (!targets || !targets.length) return 0;
    const visList = targets.filter(o => o && o.visible !== false);
    const use = visList.length ? visList : targets;
    if (use.length === 1) return (use[0].angle || 0) * DEG;
    if (act && /^activeSelection$/i.test(act.type || '') && Number.isFinite(act.angle) && Math.abs(act.angle) > 1e-4) {
      return act.angle * DEG;
    }
    // 优先检查组内所有可见子对象是否共角（90% 的官方逻辑组合所有图层共享同一角度，这是最权威的实时旋转角！）
    const a0 = ((use[0].angle || 0) % 90 + 90) % 90;
    const same = use.every(o => {
      const d = Math.abs((((o.angle || 0) % 90 + 90) % 90) - a0);
      return Math.min(d, 90 - d) < 0.35;
    });
    if (same) {
      // 选面积最大的主图层的角度作为基准，避免零散小元素 90° 偏移
      let main = use[0], maxA = 0;
      for (const o of use) {
        const area = Math.abs((o.width || 0) * (o.scaleX || 1) * (o.height || 0) * (o.scaleY || 1));
        if (area > maxA) { maxA = area; main = o; }
      }
      return (main.angle || 0) * DEG;
    }
    const gp = safe(() => mc && mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.GroupPlugin, null);
    if (gp && use[0] && use[0].id && typeof gp._resolveOutermostGroup === 'function') {
      const outer = safe(() => gp._resolveOutermostGroup(use[0].id), null);
      const m = outer && outer._savedTransform && outer._savedTransform.matrix;
      if (Array.isArray(m) && m.length >= 4) {
        const a = Math.atan2(m[1], m[0]);
        if (Number.isFinite(a)) return a;
      }
    }
    return 0;
  }

  function syncGroupAngle(targets, act) {
    if (!targets || targets.length <= 1) return;
    const visList = targets.filter(o => o && o.visible !== false);
    const use = visList.length ? visList : targets;
    if (act && /^activeSelection$/i.test(act.type || '') && Number.isFinite(act.angle)) {
      S.groupAngleRad = act.angle * DEG;
      return;
    }
    const a0 = ((use[0].angle || 0) % 90 + 90) % 90;
    const same = use.every(o => {
      const d = Math.abs((((o.angle || 0) % 90 + 90) % 90) - a0);
      return Math.min(d, 90 - d) < 0.35;
    });
    if (same) {
      let main = use[0], maxA = 0;
      for (const o of use) {
        const area = Math.abs((o.width || 0) * (o.scaleX || 1) * (o.height || 0) * (o.scaleY || 1));
        if (area > maxA) { maxA = area; main = o; }
      }
      const liveRad = (main.angle || 0) * DEG;
      let diff = liveRad - (S.groupAngleRad || 0);
      while (diff > Math.PI) diff -= 2 * Math.PI;
      while (diff < -Math.PI) diff += 2 * Math.PI;
      // 如果外部旋转或缓存失步导致与实际主图层角度偏离，立刻回正，彻底杜绝逻辑组外框歪斜与锚点飘飞！
      if (Math.abs(diff) > 0.002) S.groupAngleRad = liveRad;
    }
  }

  function getTargetsFrame(targets) {
    const rawList = (targets || []).filter(o => o && o.calcTransformMatrix);
    const visList = rawList.filter(o => o.visible !== false);
    const list = visList.length ? visList : rawList;
    if (!list.length) return null;
    if (list.length === 1) {
      const o = list[0];
      const m = o.calcTransformMatrix();
      const hw = (o.width || 100) / 2, hh = (o.height || 100) / 2;
      const center = project(m, { x: 0, y: 0 });
      const ws = Math.max(8, Math.hypot(m[0] * (o.width || 100), m[1] * (o.width || 100)));
      const hs = Math.max(8, Math.hypot(m[2] * (o.height || 100), m[3] * (o.height || 100)));
      const rad = Math.atan2(m[1], m[0]);
      return { isMulti: false, obj: o, targets: list, matrix: m, center, hw, hh, ws, hs, angleRad: rad };
    }
    syncGroupAngle(list, mc && mc.getActiveObject && mc.getActiveObject());
    const rad = Number.isFinite(S.groupAngleRad) ? S.groupAngleRad : 0;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const o of list) {
      const m = o.calcTransformMatrix();
      const ohw = (o.width || 100) / 2, ohh = (o.height || 100) / 2;
      for (const [lx, ly] of [[-ohw, -ohh], [ohw, -ohh], [ohw, ohh], [-ohw, ohh]]) {
        const wpt = project(m, { x: lx, y: ly });
        const u = wpt.x * cos + wpt.y * sin;
        const v = -wpt.x * sin + wpt.y * cos;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
    }
    if (!Number.isFinite(minU)) return null;
    const cu = 0.5 * (minU + maxU), cv = 0.5 * (minV + maxV);
    const center = { x: cu * cos - cv * sin, y: cu * sin + cv * cos };
    const ws = Math.max(8, maxU - minU), hs = Math.max(8, maxV - minV);
    const hw = ws / 2, hh = hs / 2;
    const matrix = [cos, sin, -sin, cos, center.x, center.y];
    return { isMulti: true, obj: list[0], targets: list, matrix, center, hw, hh, ws, hs, angleRad: rad };
  }

  function drawTargetsIntoCtx(ctx, targets, T_sceneToCanvas) {
    for (const o of (targets || [])) {
      if (!o || o.visible === false || !o.calcTransformMatrix) continue;
      if (!bitmap(o) && typeof o.toCanvasElement !== 'function') continue;
      const m = mulMat(T_sceneToCanvas, o.calcTransformMatrix());
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      drawObjBitmap(ctx, o, -(o.width || 100) / 2, -(o.height || 100) / 2, o.width || 100, o.height || 100);
      ctx.restore();
    }
  }

  function getTargetsSilhouette(targets) {
    const list = (targets || []).filter(o => o && o.calcTransformMatrix);
    if (!list.length) return null;
    if (list.length === 1) return getSilhouetteInfo(list[0]);
    const frame = getTargetsFrame(list);
    if (!frame) return null;
    const maxS = 420;
    const sc = Math.min(2, maxS / Math.max(frame.ws, frame.hs));
    const sw = Math.max(24, Math.round(frame.ws * sc));
    const sh = Math.max(24, Math.round(frame.hs * sc));
    const cv = document.createElement('canvas');
    cv.width = sw; cv.height = sh;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    const invF = invMat(frame.matrix);
    const T_f2cv = [sc, 0, 0, sc, sw * 0.5, sh * 0.5];
    const T_s2cv = mulMat(T_f2cv, invF);
    let d;
    try {
      drawTargetsIntoCtx(ctx, list, T_s2cv);
      d = ctx.getImageData(0, 0, sw, sh).data;
    } catch (_) {
      return null;
    }
    const alphaAt = (x, y) => d[(y * sw + x) * 4 + 3];
    const pad = Math.max(1, Math.round(Math.min(sw, sh) * 0.03));
    let emptyCorners = 0;
    for (const [cx, cy] of [[pad, pad], [sw - 1 - pad, pad], [pad, sh - 1 - pad], [sw - 1 - pad, sh - 1 - pad]]) {
      if (alphaAt(cx, cy) < 32) emptyCorners++;
    }
    const bPts = [];
    let minX = sw, maxX = -1, minY = sh, maxY = -1;
    let ptL = null, ptR = null, ptT = null, ptB = null;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        if (alphaAt(x, y) < 128) continue;
        const isEdge = (x === 0 || y === 0 || x === sw - 1 || y === sh - 1 ||
          alphaAt(x - 1, y) < 128 || alphaAt(x + 1, y) < 128 ||
          alphaAt(x, y - 1) < 128 || alphaAt(x, y + 1) < 128);
        if (!isEdge) continue;
        bPts.push(x, y);
        if (x < minX) { minX = x; ptL = [x, y]; }
        if (x > maxX) { maxX = x; ptR = [x, y]; }
        if (y < minY) { minY = y; ptT = [x, y]; }
        if (y > maxY) { maxY = y; ptB = [x, y]; }
      }
    }
    const toLocal = (px, py) => ({ x: ((px + 0.5) / sw - 0.5) * frame.ws, y: ((py + 0.5) / sh - 0.5) * frame.hs });
    let bestA = { x: -frame.hw, y: -frame.hh }, bestB = { x: frame.hw, y: frame.hh }, bestD2 = -1;
    const nPts = bPts.length >> 1;
    if (nPts >= 2) {
      const step = Math.max(1, Math.floor(nPts / 140));
      const sample = [];
      for (let i = 0; i < nPts; i += step) sample.push([bPts[i * 2], bPts[i * 2 + 1]]);
      for (let i = 0; i < sample.length; i++) {
        const [x1, y1] = sample[i];
        for (let j = i + 1; j < sample.length; j++) {
          const dx = sample[j][0] - x1, dy = sample[j][1] - y1;
          const d2 = dx * dx + dy * dy;
          if (d2 > bestD2) { bestD2 = d2; bestA = toLocal(x1, y1); bestB = toLocal(sample[j][0], sample[j][1]); }
        }
      }
      if (bestA.y > bestB.y + frame.hh * 0.25 || (Math.abs(bestA.y - bestB.y) <= frame.hh * 0.25 && bestA.x > bestB.x)) {
        const tmp = bestA; bestA = bestB; bestB = tmp;
      }
    }
    let bestC = { x: frame.hw, y: -frame.hh }, bestArea = -1;
    if (nPts >= 3) {
      const abx = bestB.x - bestA.x, aby = bestB.y - bestA.y;
      const stepC = Math.max(1, Math.floor(nPts / 140));
      for (let i = 0; i < nPts; i += stepC) {
        const pt = toLocal(bPts[i * 2], bPts[i * 2 + 1]);
        const area = Math.abs(abx * (pt.y - bestA.y) - aby * (pt.x - bestA.x));
        if (area > bestArea) { bestArea = area; bestC = pt; }
      }
    }
    const extrema4 = [
      { loc: ptT ? toLocal(ptT[0], ptT[1]) : { x: 0, y: -frame.hh }, lbl: '顶极点' },
      { loc: ptB ? toLocal(ptB[0], ptB[1]) : { x: 0, y: frame.hh }, lbl: '底极点' },
      { loc: ptL ? toLocal(ptL[0], ptL[1]) : { x: -frame.hw, y: 0 }, lbl: '左极点' },
      { loc: ptR ? toLocal(ptR[0], ptR[1]) : { x: frame.hw, y: 0 }, lbl: '右极点' },
    ];
    const edgeAngles = extractBoundaryEdgeAngles(bPts, sw, sh, frame.ws / sw, frame.hs / sh);
    return { isIrregular: emptyCorners >= 2 && nPts >= 8, farthestPair: [bestA, bestB], thirdPoint: bestC, extrema4, edgeAngles };
  }

  function getDesignTargets(fallbackAll) {
    if (!mc) return [];
    const act = mc.getActiveObject && mc.getActiveObject();
    if (act) {
      if (/^activeSelection$/i.test(act.type) && act.getObjects) {
        const list = expandLogicalGroups(act.getObjects().filter(isDesignObject));
        if (list.length) return list;
      } else if (isDesignObject(act)) {
        const list = expandLogicalGroups([act]);
        if (list.length) return list;
      }
    }
    if (S.targets.length) {
      const live = new Set(objects());
      const kept = S.targets.filter(o => live.has(o) && isDesignObject(o));
      if (kept.length) return kept;
    }
    if (!fallbackAll) return [];
    const all = objects().filter(o => isDesignObject(o) && o.visible !== false);
    return all.length ? expandLogicalGroups([all[all.length - 1]]) : [];
  }

  function project(m, p) {
    return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
  }
  function unproject(m, p) {
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-9) return { x: 0, y: 0 };
    const dx = p.x - m[4], dy = p.y - m[5];
    return { x: (m[3] * dx - m[2] * dy) / det, y: (-m[1] * dx + m[0] * dy) / det };
  }
  function sceneToClient(pt) {
    if (!mc || !mc.upperCanvasEl) return { x: 0, y: 0 };
    const r = mc.upperCanvasEl.getBoundingClientRect();
    const vpt = mc.viewportTransform || [1, 0, 0, 1, 0, 0];
    const cp = project(vpt, pt);
    return {
      x: r.left + cp.x * (r.width / Math.max(1, mc.width)),
      y: r.top + cp.y * (r.height / Math.max(1, mc.height)),
    };
  }
  function clientToScene(cx, cy) {
    if (!mc || !mc.upperCanvasEl) return { x: 0, y: 0 };
    const r = mc.upperCanvasEl.getBoundingClientRect();
    const vpt = mc.viewportTransform || [1, 0, 0, 1, 0, 0];
    return unproject(vpt, {
      x: (cx - r.left) * (mc.width / Math.max(1, r.width)),
      y: (cy - r.top) * (mc.height / Math.max(1, r.height)),
    });
  }

  /* ---- Opacity / X-Ray / Blink (100% auto-restored on close or print) ---- */
  function origOpacity(o) {
    if (own(o, '_emSnapOrigOpacity')) return o._emSnapOrigOpacity;
    return typeof o.opacity === 'number' ? o.opacity : 1;
  }
  function setObjOpacity(o, val) {
    if (!o) return;
    if (!own(o, '_emSnapOrigOpacity')) o._emSnapOrigOpacity = origOpacity(o);
    markedOpacity.add(o);
    o.set('opacity', val);
  }
  function restoreObjOpacity(o) {
    if (!o || !own(o, '_emSnapOrigOpacity')) return;
    o.set('opacity', o._emSnapOrigOpacity);
    delete o._emSnapOrigOpacity;
    markedOpacity.delete(o);
  }
  function applyDisplayOpacity() {
    if (!mc) return;
    const live = new Set(objects());
    const activeTargets = new Set(S.targets.filter(o => live.has(o) && isDesignObject(o)));
    const allDesign = objects().filter(isDesignObject);
    // 仅对当前正在对齐的目标图应用半透/看底/红青隐藏，其余停放在画布旁的图保持原样清晰可见！
    const targets = activeTargets.size ? activeTargets : new Set(allDesign);
    for (const o of allDesign) {
      if (!targets.has(o)) { restoreObjOpacity(o); continue; }
      if (S.blink || S.anaglyph) {
        setObjOpacity(o, 0.02);
      } else if (S.xray) {
        setObjOpacity(o, clamp(S.xrayPct / 100, 0.15, 0.9));
      } else {
        restoreObjOpacity(o);
      }
    }
    if (!S.blink && !S.anaglyph && !S.xray) {
      Array.from(markedOpacity).forEach(restoreObjOpacity);
    }
    redraw();
  }
  function setXray(on, pct) {
    if (Number.isFinite(pct)) S.xrayPct = clamp(Math.round(pct), 15, 85);
    S.xray = !!on;
    if (S.xray) {
      if (S.anaglyph) S.anaglyph = false;
      if (S.autoBlink) stopAutoBlink();
    }
    applyDisplayOpacity();
    renderOverlay();
    syncUI();
    return S.xray;
  }
  function toggleXray() { return setXray(!S.xray); }
  function stopAutoBlink() {
    if (autoBlinkTimer) { clearInterval(autoBlinkTimer); autoBlinkTimer = null; }
    S.autoBlink = false;
    if (S.blink) { S.blink = false; applyDisplayOpacity(); }
  }
  function toggleAutoBlink() {
    if (S.autoBlink) {
      stopAutoBlink();
    } else {
      if (S.anaglyph) S.anaglyph = false;
      S.autoBlink = true;
      S.blink = true;
      applyDisplayOpacity();
      autoBlinkTimer = setInterval(() => {
        if (!S.open || !S.autoBlink || dragPin) return;
        S.blink = !S.blink;
        applyDisplayOpacity();
        renderQuadLoupe();
        renderWatchCallouts();
      }, 360);
    }
    renderOverlay();
    syncUI();
    return S.autoBlink;
  }
  function toggleAnaglyph() {
    S.anaglyph = !S.anaglyph;
    if (S.anaglyph) {
      S.xray = false;
      if (S.autoBlink) stopAutoBlink();
    }
    applyDisplayOpacity();
    renderOverlay();
    syncUI();
    return S.anaglyph;
  }
  function setBlink(on) {
    const w = !!on;
    if (S.blink === w) return;
    S.blink = w;
    applyDisplayOpacity();
    if (UI.fields && UI.fields.blink) UI.fields.blink.classList.toggle('on', S.blink);
    renderQuadLoupe();
    renderWatchCallouts();
  }

  /* ---- Undo & Rigid Similarity Transform (Pin & Pivot Core Math!) ---- */
  function snapshotTargets(targets, includeImage) {
    return targets.map(o => {
      const snap = {
        obj: o,
        left: o.left, top: o.top, scaleX: o.scaleX, scaleY: o.scaleY,
        angle: o.angle || 0, skewX: o.skewX || 0, skewY: o.skewY || 0,
        originX: o.originX, originY: o.originY,
      };
      if (includeImage && o && o.type === 'image') {
        snap.imgState = {
          width: o.width, height: o.height, cropX: o.cropX || 0, cropY: o.cropY || 0,
          pixelWidth: o.pixelWidth, pixelHeight: o.pixelHeight,
          originWidth: o.originWidth, originHeight: o.originHeight,
          _element: o._element, _originalElement: o._originalElement, _dsBaseElement: o._dsBaseElement,
          _skipDownsample: o._skipDownsample, _dsTier: o._dsTier, _cacheHash: o._cacheHash,
        };
      }
      return snap;
    });
  }
  function pushUndo(targets, opts) {
    // 关键修复：先退出 Fabric ActiveSelection，保证多图/官方逻辑组合记录的是真实世界坐标而非临时局部坐标！
    ensureWorldTargets();
    const step = {
      items: snapshotTargets(targets, !!(opts && opts.includeImage)),
      targetObjs: (S.targets || []).slice(),
      pins: S.pins.map(p => ({ ...p })),
      groupAngleRad: S.groupAngleRad || 0,
      centerMat: S.centerMat ? { ...S.centerMat } : null,
      pinPreset: S.pinPreset,
    };
    S.undoStack.push(step);
    if (S.undoStack.length > 25) S.undoStack.shift();
    return step;
  }
  function undo() {
    if (!S.undoStack.length || !mc) return;
    const step = S.undoStack.pop();
    const liveObjs = (mc.getObjects && mc.getObjects()) || [];
    const liveSet = new Set(liveObjs);
    // P2-07 / A02: 无条件校验目标对象仍在当前画布存活（包括画布已清空时 liveSet.size === 0），先校验再清选区！
    const aliveItems = (step.items || []).filter(it => it && it.obj && liveSet.has(it.obj));
    const aliveTargets = (step.targetObjs || []).filter(o => o && liveSet.has(o));
    if (!aliveItems.length && !aliveTargets.length) {
      toast('该撤销步骤对应的图层已被删除，跳过恢复', 2200);
      syncUI();
      return;
    }
    mc.discardActiveObject();
    const restoredObjs = [];
    for (const it of aliveItems) {
      const o = it.obj;
      if (it.imgState) {
        const st = it.imgState;
        o._element = st._element;
        o._originalElement = st._originalElement;
        o._dsBaseElement = st._dsBaseElement;
        o._skipDownsample = st._skipDownsample;
        o._dsTier = st._dsTier;
        o._cacheHash = st._cacheHash || '';
        o._dsToken = (o._dsToken || 0) + 1;
        o.set({
          width: st.width, height: st.height, cropX: st.cropX, cropY: st.cropY,
          pixelWidth: st.pixelWidth, pixelHeight: st.pixelHeight,
          originWidth: st.originWidth, originHeight: st.originHeight,
        });
        silCache.delete(o);
      }
      o.set({ left: it.left, top: it.top, scaleX: it.scaleX, scaleY: it.scaleY, angle: it.angle, skewX: it.skewX || 0, skewY: it.skewY || 0 });
      o.setCoords();
      restoredObjs.push(o);
    }
    const finalTargets = aliveTargets.length ? aliveTargets : restoredObjs;
    if (finalTargets.length) {
      for (const oldObj of (S.targets || [])) {
        if (!finalTargets.includes(oldObj)) restoreObjOpacity(oldObj);
      }
      S.targets = finalTargets;
    }
    if (typeof step.groupAngleRad === 'number') S.groupAngleRad = step.groupAngleRad;
    S.centerMat = step.centerMat ? { ...step.centerMat } : null;
    if (S.centerMat) S.uiTab = 'auto';
    if (step.pinPreset) S.pinPreset = step.pinPreset;
    S.pins = step.pins.map(p => ({ ...p }));
    cachePinLocals();
    if (S.activePin >= S.pins.length) S.activePin = Math.max(0, S.pins.length - 1);
    if (UI.overlay) UI.overlay.innerHTML = '';
    redraw();
    renderOverlay();
    syncUI();
    scheduleMetrics(180);
  }

  function mulMat(a, b) {
    return [
      a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
    ];
  }
  function invMat(m) {
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-12) return [1, 0, 0, 1, 0, 0];
    const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
    return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
  }

  /* ---- 一键套准：局部特征 + 抗明暗亚像素梯度 ECC（解决异形二次套印与纯白异形底材，屏蔽旁边重复个体） ---- */
  async function autoAlign() {
    if (S.aligning) return;
    if (!syncCanvas()) return toast('请先打开 2D 画布');
    const bg = ensureFreshSnapshotState({ silent: true, skipReschedule: true });
    if (!bg || !bg.calcTransformMatrix || !bitmap(bg)) return toast('未检测到相机快照底图，请先拍快照或设为参考底图');
    const targets = getDesignTargets(true).filter(o => o && o.calcTransformMatrix && (bitmap(o) || typeof o.toCanvasElement === 'function'));
    if (!targets.length) return toast('请先选中要套印的图案');
    S.targets = targets;
    const wasCenter = !!S.centerMat;
    ensureWorldTargets();
    const frame = getTargetsFrame(targets);
    if (!frame) return toast('无法读取选中图案坐标');

    const opSeq = ++alignOpSeq;
    const rev0 = transformRev;
    const bgSig0 = lastBgSig;
    const targetIds0 = targets.map(o => o.id).join(',');
    S.aligning = true;
    syncUI();
    let tplCv = null, roiCv = null;
    try {
      const c = frame.center;
      const rad = frame.angleRad;
      const ws = frame.ws;
      const hs = frame.hs;
      const pad = 0.48 * Math.max(ws, hs);
      const Rw = ws + 2 * pad, Rh = hs + 2 * pad;
      // 提至 960px 满分辨率 ROI（较旧版 560px 清晰度翻倍，消除亚像素套准阶梯误差）
      const sc = Math.min(2.5, 960 / Math.max(Rw, Rh));
      const rw = Math.max(96, Math.round(Rw * sc));
      const rh = Math.max(96, Math.round(Rh * sc));

      const ca = Math.cos(-rad) * sc, sa = Math.sin(-rad) * sc;
      const T_s2r = [
        ca, sa, -sa, ca,
        rw * 0.5 - (ca * c.x - sa * c.y),
        rh * 0.5 - (sa * c.x + ca * c.y),
      ];
      const T_r2s = invMat(T_s2r);

      tplCv = document.createElement('canvas');
      tplCv.width = rw; tplCv.height = rh;
      const tCtx = tplCv.getContext('2d');
      drawTargetsIntoCtx(tCtx, targets, T_s2r);

      roiCv = document.createElement('canvas');
      roiCv.width = rw; roiCv.height = rh;
      const rCtx = roiCv.getContext('2d');
      const mRoi = mulMat(T_s2r, bg.calcTransformMatrix());
      rCtx.save();
      rCtx.transform(mRoi[0], mRoi[1], mRoi[2], mRoi[3], mRoi[4], mRoi[5]);
      drawObjBitmap(rCtx, bg, -bg.width / 2, -bg.height / 2, bg.width, bg.height);
      rCtx.restore();

      // P0: 二次套印默认严格锁死 100% 尺寸（绝不再擅自拉大印刷图尺寸！）
      const j = await fetchVisionJson({
        mode: 'auto_align',
        template: tplCv.toDataURL('image/png'),
        roi: roiCv.toDataURL('image/png'),
        lockScale: true,
        bedRgb: getBedRgbPrior(bg),
      }, 18000);
      // 迟到/失效结果直接作废，绝不覆盖用户手动操作
      const liveSet = new Set(objects());
      if (opSeq !== alignOpSeq || rev0 !== transformRev || bgSig0 !== lastBgSig ||
          !targets.every(o => liveSet.has(o)) || targets.map(o => o.id).join(',') !== targetIds0) {
        return;
      }
      const setInlineNote = (msg) => {
        try {
          if (UI.fields && UI.fields.diagNote) {
            UI.fields.diagNote.textContent = msg;
            UI.fields.diagNote.style.display = '';
          }
          if (UI.fields && UI.fields.diagCard) UI.fields.diagCard.hidden = false;
        } catch (_) {}
      };
      if (j && j._aborted) {
        const m = '本地视觉引擎正忙（可能正在生成 3D 浮雕），请稍候再试或直接拖锚点磁吸';
        setInlineNote(m);
        return toast(m, 3200);
      }
      if (j && (j._httpErr === 401 || j._httpErr === 403)) {
        const m = '本地视觉桥接鉴权失败（HTTP ' + j._httpErr + '），请通过 CraftKit 启动器重连同步令牌';
        setInlineNote(m);
        return toast(m, 3400);
      }
      if (j && (j._netErr || j._httpErr)) {
        const m = j._webLocalOnly
          ? '网页版不支持二次套印（需桌面 Pro 本地视觉引擎）；锚点磁吸 / 微出血 / 沿边均已免引擎就绪'
          : '未连接到本地视觉引擎（请确认 Pro 桥接服务已启动）；锚点磁吸 / 微出血 / 沿边均可直接用';
        setInlineNote(m);
        return toast(m, 3400);
      }
      if (!j || !j.ok || j.canApply === false || !j.matrix) {
        const m = (j && j.error) || '未检测到已印图案的可信特征（空白底材请改点「居中对齐」或切「拖锚点对齐」）';
        setInlineNote(m);
        return toast(m, 3600);
      }
      // 统一提交前变换约束复核（锁尺寸 100% 误差 <=0.2%）
      const scDiff = Math.abs((Number(j.scale) || 1) - 1);
      if (scDiff > 0.003) {
        return toast('二次套印检测到异常缩放，已拒绝提交以保护原尺寸', 3000);
      }
      const unit = getPxPerMm();
      const shiftMm = Math.hypot(j.dx || 0, j.dy || 0) / Math.max(0.01, sc) / Math.max(0.1, unit);
      const angAbs = Math.abs(Number(j.angle) || 0);
      // 幂等死区锁死：已处于最优套印位（<0.06mm / <0.05°）时纹丝不动，杜绝连点累积微飘！
      if (shiftMm < 0.06 && angAbs < 0.05) {
        return toast('已处于最优套印位（误差 <0.06mm · 无需重复套印）', 2200);
      }
      const m = j.matrix;
      const M_roi = [m[0][0], m[1][0], m[0][1], m[1][1], m[0][2], m[1][2]];
      const A_scene = mulMat(T_r2s, mulMat(M_roi, T_s2r));

      pushUndo(targets);
      S.centerMat = null;
      centerPreSnap = null;
      applyAffineMatrix(targets, A_scene);
      ++transformRev;
      if (wasCenter || S.pins.length < 2) {
        // 退出定心模式时自动重建标准 ①/② 锚环，绝不把「心 / ↻」残留在 2 点刚体模式里！
        const frNew = getTargetsFrame(targets);
        const silNew = getTargetsSilhouette(targets);
        const usePre = S.pinPreset || (silNew && silNew.isIrregular ? 'shape' : 'diag');
        if (frNew && frNew.matrix) {
          let p0, p1;
          if (usePre === 'shape' && silNew && silNew.farthestPair) {
            p0 = project(frNew.matrix, silNew.farthestPair[0]);
            p1 = project(frNew.matrix, silNew.farthestPair[1]);
          } else {
            p0 = project(frNew.matrix, { x: -frNew.hw, y: -frNew.hh });
            p1 = project(frNew.matrix, { x: frNew.hw, y: frNew.hh });
          }
          S.pins = [
            { id: 0, color: '#16a34a', label: '①', badge: '1', sx: p0.x, sy: p0.y },
            { id: 1, color: '#2563eb', label: '②', badge: '2', sx: p1.x, sy: p1.y },
          ];
          S.activePin = 1;
          if (UI.overlay) UI.overlay.innerHTML = '';
        }
        cachePinLocals();
      } else {
        for (const p of S.pins) {
          const np = project(A_scene, { x: p.sx, y: p.sy });
          p.sx = np.x; p.sy = np.y;
        }
        cachePinLocals();
      }
      renderOverlay();
      const mmShift = shiftMm.toFixed(2);
      toast('已完成二次套印（100%原尺寸 · ' + (j.inliers || 0) + '特征点 · 移 ' + mmShift + 'mm · 旋 ' + (j.angle >= 0 ? '+' : '') + Number(j.angle || 0).toFixed(2) + '°）', 3200);
      scheduleMetrics(160);
    } catch (e) {
      visionDownUntil = Date.now() + 20000;
      toast('二次套印需本地视觉引擎；锚点磁吸 / 微出血均已免引擎就绪', 3200);
    } finally {
      if (tplCv) { tplCv.width = tplCv.height = 0; }
      if (roiCv) { roiCv.width = roiCv.height = 0; }
      S.aligning = false;
      syncUI();
    }
  }

  /* ---- 幂等全局刚体最优解：用四边极小极大均值消除相机梯形/板材微斜导致的无限来回摆 ---- */
  function computeGlobalAngle(sides) {
    if (!sides) return { globalAngleDeg: null, plateSkewDeg: 0, angleSpreadDeg: 0 };
    const hList = [sides.top, sides.bottom].filter(Boolean);
    const vList = [sides.left, sides.right].filter(Boolean);
    const allList = hList.concat(vList);
    if (!allList.length) return { globalAngleDeg: null, plateSkewDeg: 0, angleSpreadDeg: 0 };
    const axisAng = (arr) => {
      if (arr.length === 1) return Number(arr[0].angle || 0);
      const a0 = arr[0], a1 = arr[1];
      if (Math.abs(a0.gapMm) <= 1.5 && Math.abs(a1.gapMm) > 6.0) return Number(a0.angle || 0);
      if (Math.abs(a1.gapMm) <= 1.5 && Math.abs(a0.gapMm) > 6.0) return Number(a1.angle || 0);
      return 0.5 * (Number(a0.angle || 0) + Number(a1.angle || 0));
    };
    const tH = hList.length ? axisAng(hList) : null;
    const tV = vList.length ? axisAng(vList) : null;
    const angs = allList.map(x => Number(x.angle || 0));
    const angleSpreadDeg = +(Math.max(...angs) - Math.min(...angs)).toFixed(3);
    let globalAngleDeg = null, plateSkewDeg = 0;
    if (tH !== null && tV !== null) {
      const hMin = Math.min(...hList.map(x => Math.abs(x.gapMm)));
      const vMin = Math.min(...vList.map(x => Math.abs(x.gapMm)));
      if (hMin <= 1.5 && vMin > 6.0) globalAngleDeg = +tH.toFixed(3);
      else if (vMin <= 1.5 && hMin > 6.0) globalAngleDeg = +tV.toFixed(3);
      else globalAngleDeg = +(0.5 * (tH + tV)).toFixed(3);
      plateSkewDeg = +Math.abs(tH - tV).toFixed(3);
    } else if (tH !== null) {
      globalAngleDeg = +tH.toFixed(3);
    } else if (tV !== null) {
      globalAngleDeg = +tV.toFixed(3);
    }
    return { globalAngleDeg, plateSkewDeg, angleSpreadDeg };
  }

  /* ---- 清晰外框居中对齐（P0：仅平移定心 0° 旋转 100% 尺寸 · 拒绝绝不降级绕过 · 迟到作废） ---- */
  async function centerAlign() {
    if (S.aligning) return;
    if (!syncCanvas()) return toast('请先打开 2D 画布');
    const bg = ensureFreshSnapshotState({ silent: true, skipReschedule: true });
    if (!bg || !bg.calcTransformMatrix || !bitmap(bg)) return toast('未检测到相机快照底图，请先拍快照或设为参考底图');
    const targets = getDesignTargets(true).filter(o => o && o.calcTransformMatrix && (bitmap(o) || typeof o.toCanvasElement === 'function'));
    if (!targets.length) return toast('请先选中要居中的图案');
    S.targets = targets;
    ensureWorldTargets();
    const frame0 = getTargetsFrame(targets);
    if (!frame0) return toast('无法读取选中图案坐标');

    const opSeq = ++alignOpSeq;
    const rev0 = transformRev;
    const bgSig0 = lastBgSig;
    const preUndoLen = S.undoStack.length;
    S.aligning = true;
    syncUI();
    let tplCv = null, roiCv = null;
    try {
      const unit = getPxPerMm();
      const enterOrbitPins = (ctrPt, matInfo, recordPre) => {
        if (recordPre && !centerPreSnap) {
          centerPreSnap = { undoLen: preUndoLen };
        }
        S.centerMat = matInfo;
        S.uiTab = 'auto';
        const frNow = getTargetsFrame(targets);
        const orbitPt = frNow ? project(frNow.matrix, { x: frNow.hw, y: 0 }) : { x: ctrPt.x + 40, y: ctrPt.y };
        S.mode = 'align';
        S.pins = [
          { id: 0, color: '#d97706', label: '⊕', badge: '心', sx: ctrPt.x, sy: ctrPt.y },
          { id: 1, color: '#2563eb', label: '↻', badge: '↻', sx: orbitPt.x, sy: orbitPt.y },
        ];
        cachePinLocals();
        S.activePin = 1;
        if (UI.overlay) UI.overlay.innerHTML = '';
        if (!S.xray && !S.anaglyph) setXray(true, S.xrayPct);
        ensureOverlay();
        renderOverlay();
      };

      const fr1 = getTargetsFrame(targets) || frame0;
      const c = fr1.center;
      const rad = fr1.angleRad;
      const ws = fr1.ws;
      const hs = fr1.hs;
      const pad = 0.72 * Math.max(ws, hs);
      const Rw = ws + 2 * pad, Rh = hs + 2 * pad;
      const sc = Math.min(1.5, 560 / Math.max(Rw, Rh));
      const rw = Math.max(96, Math.round(Rw * sc));
      const rh = Math.max(96, Math.round(Rh * sc));
      const ca = Math.cos(-rad) * sc, sa = Math.sin(-rad) * sc;
      const T_s2r = [
        ca, sa, -sa, ca,
        rw * 0.5 - (ca * c.x - sa * c.y),
        rh * 0.5 - (sa * c.x + ca * c.y),
      ];
      const T_r2s = invMat(T_s2r);

      tplCv = document.createElement('canvas');
      tplCv.width = rw; tplCv.height = rh;
      const tCtx = tplCv.getContext('2d');
      drawTargetsIntoCtx(tCtx, targets, T_s2r);

      roiCv = document.createElement('canvas');
      roiCv.width = rw; roiCv.height = rh;
      const rCtx = roiCv.getContext('2d');
      const mRoi = mulMat(T_s2r, bg.calcTransformMatrix());
      rCtx.save();
      rCtx.transform(mRoi[0], mRoi[1], mRoi[2], mRoi[3], mRoi[4], mRoi[5]);
      drawObjBitmap(rCtx, bg, -bg.width / 2, -bg.height / 2, bg.width, bg.height);
      rCtx.restore();

      let j = null;
      let workerUnavailable = false;
      const bedRgb = getBedRgbPrior(bg);
      // 用户显式点击居中时始终优先探测本地视觉引擎（不被早前的临时悬停冷却误拦截到纯前端降级！）
      visionDownUntil = 0;
      j = await fetchVisionJson({
        mode: 'center_align',
        template: tplCv.toDataURL('image/png'),
        roi: roiCv.toDataURL('image/png'),
        detectMode: S.detectMode || 'auto',
        bedRgb,
      }, 7000);
      if (j && j._aborted) {
        return toast('本地视觉引擎正忙（可能正在跑浮雕），请稍候或直接拖锚点磁吸', 3000);
      }
      if (j && (j._httpErr === 401 || j._httpErr === 403)) {
        return toast('本地视觉桥接鉴权失败（HTTP ' + j._httpErr + '），请通过 CraftKit 启动器重连同步令牌', 3400);
      }
      if (j && (j._netErr || j._httpErr) && !j.rejected) {
        workerUnavailable = true;
        j = null;
      }

      // P0 / F25: 仅当本地视觉引擎真正不可用时才降级纯前端 jsCenterAlign；算法主动拒绝(HTTP 200 rejected:true)与 401 绝不降级绕过！
      if (workerUnavailable) {
        j = jsCenterAlign(roiCv, bedRgb);
      }

      // 迟到/失效结果直接丢弃
      const liveSet = new Set(objects());
      if (opSeq !== alignOpSeq || rev0 !== transformRev || bgSig0 !== lastBgSig || !targets.every(o => liveSet.has(o))) {
        return;
      }

      if (!j || !j.ok || j.canApply === false) {
        return toast((j && j.error) || '未检测到清晰闭合外框，请直接拖①②锚点磁吸对位', 3400);
      }

      const matC = project(T_r2s, { x: j.cx, y: j.cy });
      const polyScene = (j.poly || []).map(pt => project(T_r2s, { x: pt[0], y: pt[1] }));
      const shiftMm = Math.hypot(matC.x - c.x, matC.y - c.y) / Math.max(0.1, unit);
      // 幂等死区锁死：偏移 <0.25mm 时不动画布、不新建撤销步
      if (shiftMm < 0.25) {
        if (!S.centerMat) {
          enterOrbitPins(matC, {
            cx: matC.x, cy: matC.y,
            matW: (j.matW || ws * sc) / sc,
            matH: (j.matH || hs * sc) / sc,
            rMax: (j.rMax || Math.max(ws, hs) * 0.5 * sc) / sc,
            rMin: (j.rMin || Math.min(ws, hs) * 0.5 * sc) / sc,
            isCircle: !!j.isCircle,
            shape: j.shape || 'irregular',
            nSides: j.nSides || 0,
            poly: polyScene,
          }, false);
        }
        toast('已处于材料正中（误差 <0.25mm · 无需重复调整）', 2200);
        return;
      }

      // P0: 居中对齐只做纯平移（deltaAngle === 0，scale === 1），绝不擅自旋转斜放件！
      pushUndo(targets);
      applyPinTransform(targets, c, matC, 0, 1);
      ++transformRev;

      enterOrbitPins(matC, {
        cx: matC.x, cy: matC.y,
        matW: (j.matW || ws * sc) / sc,
        matH: (j.matH || hs * sc) / sc,
        rMax: (j.rMax || Math.max(ws, hs) * 0.5 * sc) / sc,
        rMin: (j.rMin || Math.min(ws, hs) * 0.5 * sc) / sc,
        isCircle: !!j.isCircle,
        shape: j.shape || 'irregular',
        nSides: j.nSides || 0,
        poly: polyScene,
      }, true);
      const shapeName = j.isCircle
        ? '圆形材料'
        : (j.shape === 'ellipse'
          ? '椭圆材料'
          : (j.shape === 'rect'
            ? '矩形/圆角材料'
            : (j.shape === 'polygon' && j.nSides ? (j.nSides + '边形材料') : '材料')));
      const srcNames = { color: '色差', color_ring: '局部色差', chroma: '色温抗光', edge_strong: '锐边轮廓', edge_multich: '多通道边', edge: '轮廓边', js: '纯前端' };
      const srcTag = srcNames[j.source] || '智能';
      toast('已平移居中至' + shapeName + '（' + srcTag + ' · 保持原角度与尺寸 · 可点「沿边拉平」或拖 ↻）', 3000);
      scheduleMetrics(180);
    } catch (e) {
      toast('居中对齐失败：' + (e && e.message ? e.message : '请改用锚点磁吸对齐'), 3000);
    } finally {
      if (tplCv) { tplCv.width = tplCv.height = 0; }
      if (roiCv) { roiCv.width = roiCv.height = 0; }
      S.aligning = false;
      syncUI();
    }
  }

  function scaleCenterMat(factor) {
    if (!S.centerMat || S.pins.length < 2 || !syncCanvas()) return;
    if (S.lockScale) { toast('已开启「锁尺寸」，请先取消锁尺寸后再微调比例', 2200); return; }
    const live = new Set(objects());
    const targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (!targets.length) return;
    const k = clamp(Number(factor) || 1, 0.5, 2.0);
    pushUndo(targets);
    const pivot = { x: S.pins[0].sx, y: S.pins[0].sy };
    applyPinTransform(targets, pivot, pivot, 0, k);
    S.pins[1].sx = pivot.x + (S.pins[1].sx - pivot.x) * k;
    S.pins[1].sy = pivot.y + (S.pins[1].sy - pivot.y) * k;
    renderOverlay();
    syncUI();
    scheduleMetrics(160);
  }

  /* ---- 纯前端零依赖亚像素视觉引擎（免 Python / 免 GPU：3 轮 Huber IRLS + 3 点抛物线梯度峰值，<0.02° / <0.02mm） ---- */
  function jsPrepGrayAndMask(roiCv, erodePx) {
    const w = roiCv.width, h = roiCv.height;
    const d = roiCv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    const raw = new Float32Array(w * h);
    let hasAlphaHole = false;
    for (let i = 0, p = 0; p < w * h; i += 4, p++) {
      raw[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (d[i + 3] < 245) hasAlphaHole = true;
    }
    // 轻度 [1,2,1]/4 可分离平滑抑噪，同时保留阶跃边亚像素中心
    const tmp = new Float32Array(w * h);
    const gray = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      tmp[row] = raw[row];
      tmp[row + w - 1] = raw[row + w - 1];
      for (let x = 1; x < w - 1; x++) tmp[row + x] = 0.25 * raw[row + x - 1] + 0.5 * raw[row + x] + 0.25 * raw[row + x + 1];
    }
    for (let y = 0; y < h; y++) {
      const row = y * w;
      if (y === 0 || y === h - 1) {
        for (let x = 0; x < w; x++) gray[row + x] = tmp[row + x];
      } else {
        for (let x = 0; x < w; x++) gray[row + x] = 0.25 * tmp[row - w + x] + 0.5 * tmp[row + x] + 0.25 * tmp[row + w + x];
      }
    }
    let valid = null;
    if (hasAlphaHole) {
      const r = Math.max(2, erodePx | 0);
      const v0 = new Uint8Array(w * h);
      for (let i = 0, p = 0; p < w * h; i += 4, p++) v0[p] = d[i + 3] >= 245 ? 1 : 0;
      const v1 = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        let run = 0;
        const row = y * w;
        for (let x = 0; x < w; x++) {
          run = v0[row + x] ? run + 1 : 0;
          if (x >= r && run >= 2 * r + 1) v1[row + x - r] = 1;
        }
      }
      valid = new Uint8Array(w * h);
      for (let x = 0; x < w; x++) {
        let run = 0;
        for (let y = 0; y < h; y++) {
          run = v1[y * w + x] ? run + 1 : 0;
          if (y >= r && run >= 2 * r + 1) valid[(y - r) * w + x] = 1;
        }
      }
    }
    return { gray, valid, rgba: d, w, h };
  }

  function jsFitHuberLine(ts, os, ws) {
    const n = ts.length;
    if (n < 12) return null;
    let wSum = 0, tSum = 0;
    for (let i = 0; i < n; i++) { wSum += ws[i]; tSum += ws[i] * ts[i]; }
    if (wSum < 1e-6) return null;
    const tMean = tSum / wSum;
    const dt = new Float64Array(n);
    const wCur = new Float64Array(n);
    for (let i = 0; i < n; i++) { dt[i] = ts[i] - tMean; wCur[i] = ws[i]; }
    let slope = 0, intercept = 0;
    const resid = new Float64Array(n);
    for (let iter = 0; iter < 3; iter++) {
      let sw = 0, st = 0, so = 0;
      for (let i = 0; i < n; i++) { sw += wCur[i]; st += wCur[i] * dt[i]; so += wCur[i] * os[i]; }
      if (sw < 1e-6) return null;
      const tBar = st / sw, oBar = so / sw;
      let varT = 0, cov = 0;
      for (let i = 0; i < n; i++) {
        const d = dt[i] - tBar;
        varT += wCur[i] * d * d;
        cov += wCur[i] * d * (os[i] - oBar);
      }
      if (varT < 1e-3) return null;
      slope = cov / varT;
      intercept = oBar - slope * tBar;
      const sorted = [];
      for (let i = 0; i < n; i++) {
        const r = Math.abs(os[i] - (slope * dt[i] + intercept));
        resid[i] = r;
        sorted.push(r);
      }
      sorted.sort((a, b) => a - b);
      const mad = Math.max(0.08, sorted[sorted.length >> 1] * 1.4826);
      const hk = Math.max(0.25, 1.6 * mad);
      for (let i = 0; i < n; i++) wCur[i] = ws[i] * (resid[i] <= hk ? 1 : hk / Math.max(resid[i], 1e-6));
    }
    return { slope, intercept, tMean, evalAt: (t) => intercept + slope * (t - tMean) };
  }

  function jsDetectSideEdge(prep, sx0, sy0, sx1, sy1, expectHoriz, artCoord, midLong, signInside, pxPerMm) {
    const { gray, valid, w, h } = prep;
    const ix0 = Math.max(2, Math.round(sx0)), iy0 = Math.max(2, Math.round(sy0));
    const ix1 = Math.min(w - 3, Math.round(sx1)), iy1 = Math.min(h - 3, Math.round(sy1));
    const sw = ix1 - ix0, sh = iy1 - iy0;
    if (sw < 18 || sh < 12) return null;
    const longLo = expectHoriz ? (ix0 + sw * 0.08) : (iy0 + sh * 0.08);
    const longHi = expectHoriz ? (ix1 - sw * 0.08) : (iy1 - sh * 0.08);
    const perpLo = expectHoriz ? iy0 : ix0;
    const perpHi = expectHoriz ? iy1 : ix1;
    const longSpan = longHi - longLo;
    if (longSpan < 16 || perpHi - perpLo < 8) return null;

    const nCuts = Math.min(96, Math.max(36, Math.round(longSpan * 0.45)));
    const peaks = [];
    for (let s = 0; s < nCuts; s++) {
      const tPos = longLo + (longSpan * s) / Math.max(1, nCuts - 1);
      const ti = Math.round(tPos);
      // 收集本条扫描线上最强的正/负梯度局部极值点
      let bestPos = null, bestNeg = null;
      for (let k = perpLo + 1; k <= perpHi - 1; k++) {
        const idx = expectHoriz ? (k * w + ti) : (ti * w + k);
        if (valid && !valid[idx]) continue;
        const idxM = expectHoriz ? ((k - 1) * w + ti) : (ti * w + (k - 1));
        const idxP = expectHoriz ? ((k + 1) * w + ti) : (ti * w + (k + 1));
        const g = 0.5 * (gray[idxP] - gray[idxM]);
        const ag = Math.abs(g);
        if (ag < 4.5) continue;
        // 3 点局部极大检查
        const idxM2 = expectHoriz ? ((k - 2) * w + ti) : (ti * w + (k - 2));
        const idxP2 = expectHoriz ? ((k + 2) * w + ti) : (ti * w + (k + 2));
        const gm = 0.5 * (gray[idx] - gray[idxM2]);
        const gp = 0.5 * (gray[idxP2] - gray[idx]);
        if (g > 0) {
          if (g >= gm && g >= gp && (!bestPos || g > bestPos.g)) {
            const denom = gm - 2 * g + gp;
            const dSub = Math.abs(denom) > 1e-4 ? clamp(0.5 * (gm - gp) / denom, -0.5, 0.5) : 0;
            bestPos = { t: tPos, c: k + dSub, g, pol: 1 };
          }
        } else {
          const ng = -g, ngm = -gm, ngp = -gp;
          if (ng >= ngm && ng >= ngp && (!bestNeg || ng > bestNeg.g)) {
            const denom = ngm - 2 * ng + ngp;
            const dSub = Math.abs(denom) > 1e-4 ? clamp(0.5 * (ngm - ngp) / denom, -0.5, 0.5) : 0;
            bestNeg = { t: tPos, c: k + dSub, g: ng, pol: -1 };
          }
        }
      }
      if (bestPos) peaks.push(bestPos);
      if (bestNeg) peaks.push(bestNeg);
    }
    if (peaks.length < 14) return null;

    // 粗霍夫投票：在 (-10°..+10° 步进 0.5°) × 位置 bin 里锁定连续直线边缘（屏蔽离散污点与远背景）
    let bestCand = null;
    for (const pol of [1, -1]) {
      const sub = peaks.filter(p => p.pol === pol);
      if (sub.length < 14) continue;
      for (let angDeg = -8; angDeg <= 8; angDeg += 1.0) {
        const sl = Math.tan(angDeg * DEG);
        const bins = new Map();
        for (const p of sub) {
          const c0 = p.c - sl * (p.t - midLong);
          const b = Math.round(c0 / 2.2);
          for (const bb of [b - 1, b, b + 1]) {
            let entry = bins.get(bb);
            if (!entry) { entry = { w: 0, cnt: 0, c0: bb * 2.2 }; bins.set(bb, entry); }
            entry.w += Math.min(80, p.g);
            entry.cnt++;
          }
        }
        for (const entry of bins.values()) {
          if (entry.cnt < Math.max(14, nCuts * 0.25)) continue;
          const distRef = Math.abs(entry.c0 - artCoord);
          const sc = (entry.cnt * Math.pow(Math.min(60, entry.w / entry.cnt) / 18, 0.7)) / (1 + distRef * 0.022);
          if (!bestCand || sc > bestCand.sc) bestCand = { sc, pol, sl, c0: entry.c0 };
        }
      }
    }
    if (!bestCand) return null;

    // 收集该候选直线 ±2.8px 带内全部亚像素梯度峰值做 3 轮 Huber 精拟合
    const ts = [], cs = [], ws = [], gs = [];
    for (const p of peaks) {
      if (p.pol !== bestCand.pol) continue;
      const pred = bestCand.c0 + bestCand.sl * (p.t - midLong);
      if (Math.abs(p.c - pred) <= 2.8) {
        ts.push(p.t); cs.push(p.c); ws.push(clamp(p.g, 1, 120)); gs.push(p.g);
      }
    }
    if (ts.length < 14) return null;
    const fit = jsFitHuberLine(ts, cs, ws);
    if (!fit) return null;
    const delta = expectHoriz ? (Math.atan(fit.slope) / DEG) : (-Math.atan(fit.slope) / DEG);
    if (Math.abs(delta) > 10.5) return null;
    const matC = fit.evalAt(midLong);
    const gapPx = (matC - artCoord) * signInside;
    gs.sort((a, b) => a - b);
    const medG = gs[gs.length >> 1] || 10;
    const flen = Math.max(...ts) - Math.min(...ts);
    const cWt = clamp(Math.pow(medG / 16, 0.55), 0.35, 1.55);
    const score = flen * cWt / (1 + Math.abs(gapPx) * 0.032);
    const t0 = Math.min(...ts), t1 = Math.max(...ts);
    const line = expectHoriz
      ? [t0, fit.evalAt(t0), t1, fit.evalAt(t1)]
      : [fit.evalAt(t0), t0, fit.evalAt(t1), t1];
    return {
      score,
      angle: +delta.toFixed(3),
      gapMm: +(gapPx / Math.max(0.1, pxPerMm)).toFixed(2),
      shiftPx: +(matC - artCoord).toFixed(2),
      len: +flen.toFixed(1),
      line,
    };
  }

  function jsAlignMetrics(roiCv, artBox, pxPerMmRoi) {
    const prep = jsPrepGrayAndMask(roiCv, 6);
    const [ax0, ay0, ax1, ay1] = artBox;
    const aw = Math.max(20, ax1 - ax0), ah = Math.max(20, ay1 - ay0);
    const padX = aw * 0.14, padY = ah * 0.14;
    const bandTopOut = Math.max(36, ay0 * 0.96);
    const bandBotOut = Math.max(36, (prep.h - ay1) * 0.96);
    const bandLeftOut = Math.max(36, ax0 * 0.96);
    const bandRightOut = Math.max(36, (prep.w - ax1) * 0.96);
    const bandYIn = Math.min(ah * 0.38, Math.max(28, ah * 0.28));
    const bandXIn = Math.min(aw * 0.38, Math.max(28, aw * 0.28));
    const midX = 0.5 * (ax0 + ax1), midY = 0.5 * (ay0 + ay1);
    const sides = {
      top:    jsDetectSideEdge(prep, ax0 - padX, ay0 - bandTopOut,   ax1 + padX, ay0 + bandYIn,      true,  ay0, midX, -1, pxPerMmRoi),
      bottom: jsDetectSideEdge(prep, ax0 - padX, ay1 - bandYIn,      ax1 + padX, ay1 + bandBotOut,   true,  ay1, midX, +1, pxPerMmRoi),
      left:   jsDetectSideEdge(prep, ax0 - bandLeftOut,  ay0 - padY, ax0 + bandXIn, ay1 + padY,      false, ax0, midY, -1, pxPerMmRoi),
      right:  jsDetectSideEdge(prep, ax1 - bandXIn,      ay0 - padY, ax1 + bandRightOut, ay1 + padY, false, ax1, midY, +1, pxPerMmRoi),
    };
    let bestAngle = null, bestSide = null, bestSideKey = null, bestSc = -1;
    let worstAngle = null, worstSide = null, worstSideKey = null;
    const nameMap = { top: '顶边', bottom: '底边', left: '左边', right: '右边' };
    const wtMap = { bottom: 1.15, top: 1.05, left: 1.0, right: 1.0 };
    for (const k of ['top', 'bottom', 'left', 'right']) {
      const v = sides[k];
      if (!v) continue;
      if (v.score * wtMap[k] > bestSc) {
        bestSc = v.score * wtMap[k];
        bestAngle = v.angle;
        bestSide = nameMap[k];
        bestSideKey = k;
      }
      if (worstAngle === null || Math.abs(v.angle) > Math.abs(worstAngle)) {
        worstAngle = v.angle;
        worstSide = nameMap[k];
        worstSideKey = k;
      }
    }
    const offXMm = (sides.left && sides.right) ? +(0.5 * (sides.left.gapMm - sides.right.gapMm)).toFixed(2) : null;
    const offYMm = (sides.top && sides.bottom) ? +(0.5 * (sides.top.gapMm - sides.bottom.gapMm)).toFixed(2) : null;
    const gStat = computeGlobalAngle(sides);
    const allSides = ['top', 'bottom', 'left', 'right'].map(k => sides[k]).filter(Boolean);
    const hOpp = (sides.top && sides.bottom) ? Math.abs(sides.top.angle - sides.bottom.angle) : 0;
    const vOpp = (sides.left && sides.right) ? Math.abs(sides.left.angle - sides.right.angle) : 0;
    const rectConsistent = allSides.length >= 2 && (gStat.angleSpreadDeg || 0) <= 3.0 && (gStat.plateSkewDeg || 0) <= 2.5 && hOpp <= 2.5 && vOpp <= 2.5;
    const allowAutoCal = rectConsistent || allSides.length === 1;
    return {
      ok: true, engine: 'js', mode: 'rect', hasEdges: bestAngle !== null,
      rectConsistent, allowAutoCal,
      angleDeg: bestAngle, angleSide: bestSide, angleSideKey: bestSideKey,
      worstAngleDeg: worstAngle, worstAngleSide: worstSide, worstAngleSideKey: worstSideKey,
      globalAngleDeg: gStat.globalAngleDeg, plateSkewDeg: gStat.plateSkewDeg, angleSpreadDeg: gStat.angleSpreadDeg,
      offXMm, offYMm,
      sides: {
        top: sides.top ? { gapMm: sides.top.gapMm, angle: sides.top.angle, shiftPx: sides.top.shiftPx } : null,
        bottom: sides.bottom ? { gapMm: sides.bottom.gapMm, angle: sides.bottom.angle, shiftPx: sides.bottom.shiftPx } : null,
        left: sides.left ? { gapMm: sides.left.gapMm, angle: sides.left.angle, shiftPx: sides.left.shiftPx } : null,
        right: sides.right ? { gapMm: sides.right.gapMm, angle: sides.right.angle, shiftPx: sides.right.shiftPx } : null,
      },
    };
  }

  function jsLevelEdge(roiCv, artBox, pickPt) {
    const prep = jsPrepGrayAndMask(roiCv, 5);
    const [ax0, ay0, ax1, ay1] = artBox;
    const aw = Math.max(20, ax1 - ax0), ah = Math.max(20, ay1 - ay0);
    const cands = [];
    if (pickPt && pickPt.length === 2) {
      const [px, py] = pickPt;
      const band = Math.max(28, Math.min(aw, ah) * 0.18);
      const ch = jsDetectSideEdge(prep, Math.max(0, px - aw * 0.65), py - band, Math.min(prep.w, px + aw * 0.65), py + band, true, py, px, 1, 2);
      const cv = jsDetectSideEdge(prep, px - band, Math.max(0, py - ah * 0.65), px + band, Math.min(prep.h, py + ah * 0.65), false, px, py, 1, 2);
      if (ch) cands.push({ ...ch, side: '水平边', sideKey: 'horiz' });
      if (cv) cands.push({ ...cv, side: '竖直边', sideKey: 'vert' });
    } else {
      const m = jsAlignMetrics(roiCv, artBox, 2);
      if (m && m.hasEdges) {
        return { ok: true, engine: 'js', side: m.angleSide, sideKey: m.angleSideKey, deltaAngle: m.angleDeg };
      }
    }
    if (!cands.length) return { ok: false, error: '附近未检测到清晰材料直边' };
    cands.sort((a, b) => b.score - a.score);
    return { ok: true, engine: 'js', side: cands[0].side, sideKey: cands[0].sideKey, deltaAngle: cands[0].angle };
  }

  function jsCenterAlign(roiCv, bedRgbPrior) {
    const w = roiCv.width, h = roiCv.height;
    const d = roiCv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    // 鲁棒床面色估计：优先采用整图床面先验 + 边框 MAD 内点剔除，防止邻近材料侵入边框导致失效！
    const bSamples = [];
    const step = Math.max(2, Math.round(Math.min(w, h) / 48));
    for (let x = 0; x < w; x += step) {
      for (const y of [4, h - 5]) {
        const i = (y * w + x) * 4;
        if (d[i + 3] >= 245) bSamples.push([d[i], d[i + 1], d[i + 2]]);
      }
    }
    for (let y = 0; y < h; y += step) {
      for (const x of [4, w - 5]) {
        const i = (y * w + x) * 4;
        if (d[i + 3] >= 245) bSamples.push([d[i], d[i + 1], d[i + 2]]);
      }
    }
    if (bSamples.length < 16) return { ok: false, error: '底图区域不足，无法定位材料中心' };
    // P0: 局部优先床面色估计（彻底删除无条件黑床先验覆盖！垫白纸/治具时按本地四边主色峰判定）
    let mr, mg, mb, bedNoise = 14;
    let usedPrior = false;
    if (bedRgbPrior && bedRgbPrior.length >= 3) {
      const [pr, pg, pb] = bedRgbPrior;
      const inl = bSamples.filter(p => Math.hypot(p[0] - pr, p[1] - pg, p[2] - pb) <= 42);
      if (inl.length >= Math.max(12, Math.floor(bSamples.length * 0.45))) {
        const rs = inl.map(p => p[0]).sort((a, b) => a - b);
        const gs = inl.map(p => p[1]).sort((a, b) => a - b);
        const bs = inl.map(p => p[2]).sort((a, b) => a - b);
        mr = rs[rs.length >> 1]; mg = gs[gs.length >> 1]; mb = bs[bs.length >> 1];
        const ds = inl.map(p => Math.hypot(p[0] - mr, p[1] - mg, p[2] - mb)).sort((a, b) => a - b);
        bedNoise = Math.min(24, ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.9))]);
        usedPrior = true;
      }
    }
    if (!usedPrior) {
      // 3D 粗桶合并找局部四边占比最大的主色峰
      const bins = new Map();
      for (const p of bSamples) {
        const k = ((p[0] >> 5) << 6) | ((p[1] >> 5) << 3) | (p[2] >> 5);
        let e = bins.get(k);
        if (!e) { e = { cnt: 0, sr: 0, sg: 0, sb: 0 }; bins.set(k, e); }
        e.cnt++; e.sr += p[0]; e.sg += p[1]; e.sb += p[2];
      }
      let best = null;
      for (const e of bins.values()) if (!best || e.cnt > best.cnt) best = e;
      if (!best || best.cnt < bSamples.length * 0.35) return { ok: false, canApply: false, error: '局部背景较复杂，请直接拖①②锚点磁吸对位' };
      const cr = best.sr / best.cnt, cg = best.sg / best.cnt, cb = best.sb / best.cnt;
      const inl = bSamples.filter(p => Math.hypot(p[0] - cr, p[1] - cg, p[2] - cb) <= 44);
      if (inl.length < Math.max(12, Math.floor(bSamples.length * 0.35))) return { ok: false, canApply: false, error: '局部背景不稳定，请改用锚点磁吸对位' };
      const rs = inl.map(p => p[0]).sort((a, b) => a - b);
      const gs = inl.map(p => p[1]).sort((a, b) => a - b);
      const bs = inl.map(p => p[2]).sort((a, b) => a - b);
      mr = rs[rs.length >> 1]; mg = gs[gs.length >> 1]; mb = bs[bs.length >> 1];
      const ds = inl.map(p => Math.hypot(p[0] - mr, p[1] - mg, p[2] - mb)).sort((a, b) => a - b);
      bedNoise = Math.min(24, Math.max(6, ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.9))]));
    }
    const thr = Math.max(24, bedNoise * 2.2 + 8);
    const thr2 = thr * thr;
    const mask = new Uint8Array(w * h);
    for (let p = 0, i = 0; p < w * h; p++, i += 4) {
      if (d[i + 3] < 245) continue;
      const dr = d[i] - mr, dg = d[i + 1] - mg, db = d[i + 2] - mb;
      if (dr * dr + dg * dg + db * db > thr2) mask[p] = 1;
    }
    // 3x3 腐蚀防 1-2px 细划痕桥接邻块
    const clean = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        if (mask[idx] && mask[idx - 1] && mask[idx + 1] && mask[idx - w] && mask[idx + w]) clean[idx] = 1;
      }
    }
    // 从中心附近找种子做 4 连通泛洪，拿到材料主体质心
    const cx0 = w >> 1, cy0 = h >> 1;
    let seed = -1;
    for (let rad = 0; rad <= Math.min(w, h) * 0.25 && seed < 0; rad += 4) {
      for (let dy = -rad; dy <= rad && seed < 0; dy += Math.max(2, rad || 1)) {
        for (let dx = -rad; dx <= rad && seed < 0; dx += Math.max(2, rad || 1)) {
          const sx = cx0 + dx, sy = cy0 + dy;
          if (sx >= 2 && sx < w - 2 && sy >= 2 && sy < h - 2 && clean[sy * w + sx]) seed = sy * w + sx;
        }
      }
    }
    if (seed < 0) return { ok: false, error: '纯前端模式未检测到高对比底材轮廓' };
    const vis = new Uint8Array(w * h);
    const q = new Int32Array(w * h);
    let qh = 0, qt = 0;
    q[qt++] = seed; vis[seed] = 1;
    let sumX = 0, sumY = 0, cnt = 0, minX = w, maxX = 0, minY = h, maxY = 0;
    while (qh < qt) {
      const cur = q[qh++];
      const x = cur % w, y = (cur / w) | 0;
      sumX += x; sumY += y; cnt++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 1 && clean[cur - 1] && !vis[cur - 1]) { vis[cur - 1] = 1; q[qt++] = cur - 1; }
      if (x < w - 2 && clean[cur + 1] && !vis[cur + 1]) { vis[cur + 1] = 1; q[qt++] = cur + 1; }
      if (y > 1 && clean[cur - w] && !vis[cur - w]) { vis[cur - w] = 1; q[qt++] = cur - w; }
      if (y < h - 2 && clean[cur + w] && !vis[cur + w]) { vis[cur + w] = 1; q[qt++] = cur + w; }
    }
    const areaRatio = cnt / (w * h);
    const borderHits = (minX <= 2 ? 1 : 0) + (minY <= 2 ? 1 : 0) + (maxX >= w - 3 ? 1 : 0) + (maxY >= h - 3 ? 1 : 0);
    if (areaRatio < 0.04 || areaRatio > 0.78 || borderHits >= 2) {
      return { ok: false, canApply: false, error: '未检测到独立闭合外框，请直接拖①②锚点磁吸对位' };
    }
    const cx = sumX / cnt, cy = sumY / cnt;
    const matW = maxX - minX + 1, matH = maxY - minY + 1;
    const fillRatio = cnt / Math.max(1, matW * matH);
    if (fillRatio < 0.52) {
      return { ok: false, canApply: false, error: '凹形/异形件中心不唯一，请直接拖①②锚点磁吸对位' };
    }
    const aspect = Math.min(matW, matH) / Math.max(1, Math.max(matW, matH));
    const isCircle = aspect >= 0.88 && fillRatio >= 0.68 && fillRatio <= 0.86;
    return {
      ok: true, canApply: true, engine: 'js', cx, cy, matW, matH,
      rMax: 0.5 * Math.hypot(matW, matH), rMin: 0.5 * Math.min(matW, matH),
      isCircle, shape: isCircle ? 'circle' : (fillRatio > 0.86 ? 'rect' : 'irregular'),
      deltaAngle: 0, poly: [],
    };
  }

  /* ---- 1:1 原始相机像素局部切片裁剪器（±14mm 满血 0.10mm/px，彻底淘汰 1280px 整图缩放！） ---- */
  function cropLocalBgPatch(bg, scenePt, halfSpanMm) {
    const el = bitmap(bg);
    if (!el || !bg.calcTransformMatrix) return null;
    const natW = el.naturalWidth || el.width || 0;
    const natH = el.naturalHeight || el.height || 0;
    if (!natW || !natH) return null;
    const m = bg.calcTransformMatrix();
    const loc = unproject(m, scenePt);
    const nx = loc.x / bg.width + 0.5, ny = loc.y / bg.height + 0.5;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
    const unit = getPxPerMm();
    const bgSceneW = Math.max(1, Math.hypot(m[0] * bg.width, m[1] * bg.width));
    const bgSceneH = Math.max(1, Math.hypot(m[2] * bg.height, m[3] * bg.height));
    const rawPxPerMmX = (natW / bgSceneW) * unit;
    const rawPxPerMmY = (natH / bgSceneH) * unit;
    const rawPxPerMm = 0.5 * (rawPxPerMmX + rawPxPerMmY);
    const halfPxRaw = Math.max(40, Math.round((halfSpanMm || 14) * rawPxPerMm));
    const cxRaw = nx * natW, cyRaw = ny * natH;
    const sx0 = Math.max(0, Math.floor(cxRaw - halfPxRaw));
    const sy0 = Math.max(0, Math.floor(cyRaw - halfPxRaw));
    const sx1 = Math.min(natW, Math.ceil(cxRaw + halfPxRaw));
    const sy1 = Math.min(natH, Math.ceil(cyRaw + halfPxRaw));
    const sw = sx1 - sx0, sh = sy1 - sy0;
    if (sw < 24 || sh < 24) return null;
    const maxOut = 300;
    const outScale = Math.min(1, maxOut / Math.max(sw, sh));
    const outW = Math.max(24, Math.round(sw * outScale));
    const outH = Math.max(24, Math.round(sh * outScale));
    if (!localSnapCv) localSnapCv = document.createElement('canvas');
    if (localSnapCv.width !== outW || localSnapCv.height !== outH) {
      localSnapCv.width = outW; localSnapCv.height = outH;
    }
    const ctx = localSnapCv.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, outW, outH);
    ctx.drawImage(el, sx0, sy0, sw, sh, 0, 0, outW, outH);
    const toScene = (px, py) => {
      const rx = sx0 + (px / outW) * sw;
      const ry = sy0 + (py / outH) * sh;
      return project(m, { x: (rx / natW - 0.5) * bg.width, y: (ry / natH - 0.5) * bg.height });
    };
    return {
      cv: localSnapCv,
      outW, outH,
      localX: (cxRaw - sx0) * (outW / sw),
      localY: (cyRaw - sy0) * (outH / sh),
      pxPerMm: rawPxPerMm * outScale,
      toScene,
    };
  }

  /* ---- 纯前端 1:1 任意角度直线 & 真角点磁吸（支持 30°/45°/60°/90° 多边形斜边 + 划痕降权！） ---- */
  function jsCornerSnapLocal(bg, scenePt) {
    try {
      const patch = cropLocalBgPatch(bg, scenePt, 12);
      if (!patch) { snapEdges = []; snapCorners = []; return; }
      const { cv, outW: pw, outH: ph, localX, localY, pxPerMm, toScene } = patch;
      const prep = jsPrepGrayAndMask(cv, 2);
      const { gray } = prep;
      // 1. 计算全块像素梯度并在 60 档（3°/档）边缘切线方向直方图里找前 2 个任意角度主导直边！
      const orientBins = new Float32Array(60);
      const gradPts = [];
      for (let y = 3; y < ph - 3; y += 2) {
        const row = y * pw;
        for (let x = 3; x < pw - 3; x += 2) {
          const gx = 0.5 * (gray[row + x + 1] - gray[row + x - 1]);
          const gy = 0.5 * (gray[row + pw + x] - gray[row - pw + x]);
          const mag = Math.hypot(gx, gy);
          if (mag < 9.0) continue;
          // 切线方向 = 法线方向 + 90°
          let tang = Math.atan2(gx, -gy);
          if (tang < 0) tang += Math.PI;
          if (tang >= Math.PI) tang -= Math.PI;
          const b = Math.min(59, Math.floor((tang / Math.PI) * 60));
          orientBins[b] += Math.min(80, mag);
          gradPts.push({ x, y, gx, gy, mag, tang });
        }
      }
      if (gradPts.length < 20) { snapEdges = []; snapCorners = []; return; }
      const peaks = [];
      for (let i = 0; i < 60; i++) {
        const v = orientBins[i] + 0.5 * (orientBins[(i + 59) % 60] + orientBins[(i + 1) % 60]);
        peaks.push({ i, v });
      }
      peaks.sort((a, b) => b.v - a.v);
      const domDirs = [];
      for (const p of peaks) {
        const rad = ((p.i + 0.5) / 60) * Math.PI;
        if (domDirs.every(a => { const d = Math.abs(a - rad); return Math.min(d, Math.PI - d) > 16 * DEG; })) {
          domDirs.push(rad);
        }
        if (domDirs.length >= 3) break;
      }
      const bedRgb = getBedRgbPrior(bg);
      const bedLuma = bedRgb ? (0.299 * bedRgb[0] + 0.587 * bedRgb[1] + 0.114 * bedRgb[2]) : null;
      const fitted = [];
      for (const dir of domDirs) {
        const ux = Math.cos(dir), uy = Math.sin(dir);
        const nx = -uy, ny = ux;
        const rhoBins = new Map();
        for (const p of gradPts) {
          const da = Math.abs(p.tang - dir);
          if (Math.min(da, Math.PI - da) > 10 * DEG) continue;
          const rho = (p.x - localX) * nx + (p.y - localY) * ny;
          const b = Math.round(rho / 2.5);
          for (const bb of [b - 1, b, b + 1]) {
            let e = rhoBins.get(bb);
            if (!e) { e = { w: 0, cnt: 0, rho: bb * 2.5 }; rhoBins.set(bb, e); }
            e.w += Math.min(60, p.mag); e.cnt++;
          }
        }
        let bestBin = null;
        for (const e of rhoBins.values()) {
          if (e.cnt < 8) continue;
          const sc = e.w / (1 + Math.abs(e.rho) / Math.max(1, pxPerMm) * 0.5);
          if (!bestBin || sc > bestBin.sc) bestBin = { ...e, sc };
        }
        if (!bestBin) continue;
        const ts = [], os = [], ws = [];
        for (const p of gradPts) {
          const da = Math.abs(p.tang - dir);
          if (Math.min(da, Math.PI - da) > 10 * DEG) continue;
          const rho = (p.x - localX) * nx + (p.y - localY) * ny;
          if (Math.abs(rho - bestBin.rho) <= 3.0) {
            ts.push((p.x - localX) * ux + (p.y - localY) * uy);
            os.push(rho);
            ws.push(Math.min(80, p.mag));
          }
        }
        if (ts.length < 12) continue;
        const fit = jsFitHuberLine(ts, os, ws);
        if (!fit) continue;
        const t0 = Math.min(...ts), t1 = Math.max(...ts);
        const ln = t1 - t0;
        if (ln < Math.max(14, 2.5 * pxPerMm)) continue;
        const r0 = fit.evalAt(t0), r1 = fit.evalAt(t1);
        const x1 = localX + ux * t0 + nx * r0, y1 = localY + uy * t0 + ny * r0;
        const x2 = localX + ux * t1 + nx * r1, y2 = localY + uy * t1 + ny * r1;
        // 阶跃边 vs 划痕脊线评分
        let sumL = 0, sumM = 0, sumR = 0, nS = 0;
        for (let k = 1; k <= 8; k++) {
          const f = k / 9;
          const px = x1 + (x2 - x1) * f, py = y1 + (y2 - y1) * f;
          const lx = Math.round(px - nx * 4), ly = Math.round(py - ny * 4);
          const mx = Math.round(px), my = Math.round(py);
          const rx = Math.round(px + nx * 4), ry = Math.round(py + ny * 4);
          if (lx >= 0 && lx < pw && ly >= 0 && ly < ph && rx >= 0 && rx < pw && ry >= 0 && ry < ph) {
            sumL += gray[ly * pw + lx]; sumM += gray[my * pw + mx]; sumR += gray[ry * pw + rx]; nS++;
          }
        }
        let kind = 'weak', wt = 0.85;
        if (nS >= 4) {
          const mL = sumL / nS, mM = sumM / nS, mR = sumR / nS;
          const step = Math.abs(mL - mR), ridge = Math.abs(mM - 0.5 * (mL + mR));
          const nearBed = bedLuma !== null && Math.abs(mL - bedLuma) < 28 && Math.abs(mR - bedLuma) < 28;
          if (step < 12 && ridge > 7.5 && step < 0.48 * ridge && (nearBed || step < 7)) { kind = 'ridge'; wt = 0.22; }
          else if (step >= 18) { kind = 'step'; wt = 1.65; }
        }
        const dPerpMm = Math.abs(fit.evalAt(0)) / Math.max(0.5, pxPerMm);
        const sc = Math.min(ln / Math.max(0.5, pxPerMm), 12) * wt / (1 + dPerpMm * 0.65);
        fitted.push({ x1, y1, x2, y2, len: ln, kind, wt, sc });
      }
      fitted.sort((a, b) => b.sc - a.sc);
      const edges = [], corners = [];
      for (const e of fitted.slice(0, 3)) {
        const p1 = toScene(e.x1, e.y1), p2 = toScene(e.x2, e.y2);
        edges.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, len: e.len, kind: e.kind });
      }
      const nonRidge = fitted.filter(e => e.kind !== 'ridge');
      for (let i = 0; i < nonRidge.length; i++) {
        for (let j = i + 1; j < nonRidge.length; j++) {
          const a = nonRidge[i], b = nonRidge[j];
          const adx = a.x2 - a.x1, ady = a.y2 - a.y1, bdx = b.x2 - b.x1, bdy = b.y2 - b.y1;
          const det = adx * bdy - ady * bdx;
          if (Math.abs(det) < 1e-3) continue;
          const t = ((b.x1 - a.x1) * bdy - (b.y1 - a.y1) * bdx) / det;
          const ix = a.x1 + t * adx, iy = a.y1 + t * ady;
          const dA = Math.min(Math.hypot(ix - a.x1, iy - a.y1), Math.hypot(ix - a.x2, iy - a.y2));
          const dB = Math.min(Math.hypot(ix - b.x1, iy - b.y1), Math.hypot(ix - b.x2, iy - b.y2));
          if (Math.max(dA, dB) <= Math.max(14, 3.8 * pxPerMm) && Math.hypot(ix - localX, iy - localY) <= Math.max(24, 8 * pxPerMm)) {
            const scPt = toScene(ix, iy);
            corners.push({ sx: scPt.x, sy: scPt.y });
          }
        }
      }
      snapEdges = edges;
      snapCorners = corners;
    } catch (_) {
      snapEdges = []; snapCorners = [];
    }
  }

  /* ---- 实时误差体检引擎（松手 220ms 自动静默测倾角差 + 四边距差；自动无缝降级纯 JS 零 Python 引擎！） ---- */
  function scheduleMetrics(delayMs) {
    if (metricsTimer) { clearTimeout(metricsTimer); metricsTimer = null; }
    if (!S.open || dragPin || !editPage()) return;
    metricsTimer = setTimeout(() => { metricsTimer = null; refreshMetrics(); }, delayMs == null ? 220 : delayMs);
  }
  async function refreshMetrics(returnResult) {
    if (!S.open || dragPin || !syncCanvas() || !editPage()) return null;
    const bg = ensureFreshSnapshotState({ silent: true, skipReschedule: true });
    const live = new Set(objects());
    const targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    const useTargets = targets.length ? targets : getDesignTargets(true);
    const frame = getTargetsFrame(useTargets);
    if (!bg || !bg.calcTransformMatrix || !bitmap(bg) || !frame) {
      S.metrics = null;
      renderDiagCard();
      renderOverlay();
      return null;
    }
    const seq = ++metricsSeq;
    let roiCv = null, tplCvM = null;
    try {
      const unit = getPxPerMm();
      const c = frame.center;
      const rad = frame.angleRad;
      const ws = frame.ws;
      const hs = frame.hs;
      // 宽松 ROI 边距（覆盖宽幅/偏心图案上下左右较远的材料边，不漏检底边/顶边）
      const pad = Math.max(0.72 * Math.max(ws, hs), 0.95 * Math.min(ws, hs));
      const Rw = ws + 2 * pad, Rh = hs + 2 * pad;
      // 尽量按相机原始 1:1 像素采样（上限 1100px，精度直达 0.01~0.02mm 像素级！）
      const sc = Math.min(4.5, 1100 / Math.max(Rw, Rh));
      const rw = Math.max(120, Math.round(Rw * sc));
      const rh = Math.max(120, Math.round(Rh * sc));
      const ca = Math.cos(-rad) * sc, sa = Math.sin(-rad) * sc;
      const T_s2r = [
        ca, sa, -sa, ca,
        rw * 0.5 - (ca * c.x - sa * c.y),
        rh * 0.5 - (sa * c.x + ca * c.y),
      ];
      roiCv = document.createElement('canvas');
      roiCv.width = rw; roiCv.height = rh;
      const rCtx = roiCv.getContext('2d');
      const mRoi = mulMat(T_s2r, bg.calcTransformMatrix());
      rCtx.save();
      rCtx.transform(mRoi[0], mRoi[1], mRoi[2], mRoi[3], mRoi[4], mRoi[5]);
      drawObjBitmap(rCtx, bg, -bg.width / 2, -bg.height / 2, bg.width, bg.height);
      rCtx.restore();

      const artBox = [
        rw * 0.5 - ws * 0.5 * sc,
        rh * 0.5 - hs * 0.5 * sc,
        rw * 0.5 + ws * 0.5 * sc,
        rh * 0.5 + hs * 0.5 * sc,
      ];
      // 同步输出轻量模板轮廓（上限 360px）供后端判断物理底材形态（解耦材料形状与图案形状！）
      const tplScale = Math.min(1, 360 / Math.max(rw, rh));
      const tw_m = Math.max(32, Math.round(rw * tplScale));
      const th_m = Math.max(32, Math.round(rh * tplScale));
      tplCvM = document.createElement('canvas');
      tplCvM.width = tw_m; tplCvM.height = th_m;
      const tCtxM = tplCvM.getContext('2d');
      const T_s2t = mulMat([tplScale, 0, 0, tplScale, 0, 0], T_s2r);
      drawTargetsIntoCtx(tCtxM, useTargets, T_s2t);

      let j = null;
      if (Date.now() >= visionDownUntil) {
        j = await fetchVisionJson({
          mode: 'align_metrics',
          detectMode: S.detectMode || 'auto',
          roi: roiCv.toDataURL('image/png'),
          template: tplCvM.toDataURL('image/png'),
          artBox,
          pxPerMmRoi: unit * sc,
          bedRgb: getBedRgbPrior(bg),
        }, 3500);
      }
      // P2-06 (F25): Python 明确拒识 (rejected:true) 或鉴权失败 (401) 时绝不降级 JS 备用算法！
      const explicitRejectOrAuth = !!(j && (j.rejected === true || j._httpErr === 401 || (j.ok === false && !j._netErr && !j._aborted && !j._httpErr)));
      if (!explicitRejectOrAuth && (!j || !j.ok)) {
        j = jsAlignMetrics(roiCv, artBox, unit * sc);
      }
      if (seq !== metricsSeq || !S.open || dragPin) return null;
      if (j && j.ok) {
        const gStat = computeGlobalAngle(j.sides);
        S.metrics = {
          ...j,
          globalAngleDeg: Number.isFinite(j.globalAngleDeg) ? j.globalAngleDeg : gStat.globalAngleDeg,
          plateSkewDeg: Number.isFinite(j.plateSkewDeg) ? j.plateSkewDeg : gStat.plateSkewDeg,
          angleSpreadDeg: Number.isFinite(j.angleSpreadDeg) ? j.angleSpreadDeg : gStat.angleSpreadDeg,
          roiScale: sc, artAngleRad: rad,
        };
        renderDiagCard();
        renderOverlay();
        return returnResult ? S.metrics : undefined;
      }
    } catch (_) {
    } finally {
      if (roiCv) { roiCv.width = roiCv.height = 0; }
      if (tplCvM) { tplCvM.width = tplCvM.height = 0; }
    }
    return null;
  }

  /* ---- 屏幕视觉方向映射器：无论图案旋转 90°/-90°/180° 或镜像，四边标签、偏移与快捷操作永远严格对齐人眼屏幕「上/下/左/右」 ---- */
  function getVisualSideMap(targetOrList) {
    const fallback = {
      byScreen: {
        top:    { screenKey: 'top',    localKey: 'top',    ch: '上', full: '顶边', ux: 0,  uy: -1, loc: { x: 0, y: -50 } },
        bottom: { screenKey: 'bottom', localKey: 'bottom', ch: '下', full: '底边', ux: 0,  uy:  1, loc: { x: 0, y:  50 } },
        left:   { screenKey: 'left',   localKey: 'left',   ch: '左', full: '左边', ux: -1, uy:  0, loc: { x: -50, y: 0 } },
        right:  { screenKey: 'right',  localKey: 'right',  ch: '右', full: '右边', ux: 1,  uy:  0, loc: { x:  50, y: 0 } },
      },
      byLocal: {},
    };
    for (const k of ['top', 'bottom', 'left', 'right']) fallback.byLocal[k] = fallback.byScreen[k];
    const frame = Array.isArray(targetOrList)
      ? getTargetsFrame(targetOrList)
      : (targetOrList && targetOrList.matrix && Number.isFinite(targetOrList.hw)
        ? targetOrList
        : (targetOrList ? getTargetsFrame([targetOrList]) : null));
    if (!frame || !frame.matrix) return fallback;
    const m = frame.matrix;
    const hw = frame.hw, hh = frame.hh;
    const ctr = project(m, { x: 0, y: 0 });
    const locals = [
      { localKey: 'top',    loc: { x: 0,   y: -hh } },
      { localKey: 'bottom', loc: { x: 0,   y:  hh } },
      { localKey: 'left',   loc: { x: -hw, y:   0 } },
      { localKey: 'right',  loc: { x:  hw, y:   0 } },
    ].map(item => {
      const p = project(m, item.loc);
      const dx = p.x - ctr.x, dy = p.y - ctr.y;
      const ln = Math.max(1e-5, Math.hypot(dx, dy));
      return { ...item, ux: dx / ln, uy: dy / ln };
    });
    const screens = [
      { screenKey: 'top',    ch: '上', full: '顶边', tx: 0,  ty: -1 },
      { screenKey: 'bottom', ch: '下', full: '底边', tx: 0,  ty:  1 },
      { screenKey: 'left',   ch: '左', full: '左边', tx: -1, ty:  0 },
      { screenKey: 'right',  ch: '右', full: '右边', tx: 1,  ty:  0 },
    ];
    // 严格 1-to-1 最大点积匹配，确保任何角度（含 45°/90°/-90°/180°）四个屏幕方向互不冲突
    const used = new Set();
    const byScreen = {}, byLocal = {};
    const pairs = [];
    for (const sc of screens) {
      for (const lc of locals) {
        pairs.push({ dot: sc.tx * lc.ux + sc.ty * lc.uy, sc, lc });
      }
    }
    pairs.sort((a, b) => b.dot - a.dot);
    const usedScr = new Set();
    for (const p of pairs) {
      if (usedScr.has(p.sc.screenKey) || used.has(p.lc.localKey)) continue;
      usedScr.add(p.sc.screenKey);
      used.add(p.lc.localKey);
      const entry = {
        screenKey: p.sc.screenKey,
        localKey: p.lc.localKey,
        ch: p.sc.ch,
        full: p.sc.full,
        ux: p.lc.ux,
        uy: p.lc.uy,
        loc: p.lc.loc,
      };
      byScreen[p.sc.screenKey] = entry;
      byLocal[p.lc.localKey] = entry;
    }
    return { byScreen, byLocal };
  }

  function shiftInArtFrame(dxLocalMm, dyLocalMm, label) {
    if (!syncCanvas()) return;
    const live = new Set(objects());
    let targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (!targets.length) { targets = getDesignTargets(true); S.targets = targets; }
    if (!targets.length) return;
    const frame = getTargetsFrame(targets);
    if (!frame) return;
    const unit = getPxPerMm();
    const rad = frame.angleRad;
    const c = Math.cos(rad), s = Math.sin(rad);
    const dx = (dxLocalMm * c - dyLocalMm * s) * unit;
    const dy = (dxLocalMm * s + dyLocalMm * c) * unit;
    pushUndo(targets);
    applyPinTransform(targets, { x: 0, y: 0 }, { x: dx, y: dy }, 0, 1);
    for (const p of S.pins) { p.sx += dx; p.sy += dy; }
    cachePinLocals();
    renderOverlay();
    syncUI();
    scheduleMetrics(160);
    if (label) toast(label, 1800);
  }
  function quickFixAngle(force) {
    const m = S.metrics;
    if (m && m.mode === 'contour') {
      const ang = Number(m.globalAngleDeg || 0);
      if (!force && Math.abs(ang) < 0.06) return toast('当前角度已与底材贴合（无需再旋）', 2000);
      if (Math.abs(ang) < 0.01) return toast('当前角度偏差 0.00°，已与底材齐平', 1800);
      rotateFine(ang);
      toast('已按底材轮廓主边摆正（精校 ' + (ang > 0 ? '+' : '') + ang.toFixed(2) + '°）', 2000);
      return;
    }
    if (m && m.hasEdges) {
      if (m.allowAutoCal === false) {
        return toast('四边角度冲突（非标准矩形或含划痕干扰），请改用「居中对齐 / 沿边拉平」或拖锚点磁吸', 3000);
      }
      const gStat = computeGlobalAngle(m.sides);
      const useDeg = Number.isFinite(m.globalAngleDeg) ? m.globalAngleDeg : gStat.globalAngleDeg;
      if (Number.isFinite(useDeg)) {
        if (!force && Math.abs(useDeg) < 0.05) {
          return toast('整体倾角已达最优（重复点击不会再偏摆）', 2000);
        }
        if (Math.abs(useDeg) < 0.01) return toast('整体倾角偏差 0.00°', 1800);
        rotateFine(useDeg);
        toast('已按四边均分拉平（精校 ' + (useDeg > 0 ? '+' : '') + useDeg.toFixed(2) + '°）', 2000);
        return;
      }
    }
    levelToEdge(null);
  }
  function quickFixContourCenter() {
    const m = S.metrics;
    if (!m || m.mode !== 'contour' || !m.contour) return centerAlign();
    const c = m.contour;
    const dxMm = Number(c.dxMm || 0), dyMm = Number(c.dyMm || 0);
    if (Math.hypot(dxMm, dyMm) < 0.02) return toast('中心偏差 <0.02mm，已在底材正中', 1800);
    shiftInArtFrame(dxMm, dyMm, '已仅平移归中（移 ' + Math.hypot(dxMm, dyMm).toFixed(2) + 'mm · 角度与尺寸不变）');
  }
  function quickScaleContourFit() {
    const m = S.metrics;
    if (!m || m.mode !== 'contour' || !m.contour) return;
    const live = new Set(objects());
    let targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (!targets.length) { targets = getDesignTargets(true); S.targets = targets; }
    const frame = getTargetsFrame(targets);
    if (!frame) return;
    const ar = Number(m.contour.areaRatio || 1);
    const k = clamp(Math.sqrt(ar), 0.5, 2.0);
    if (Math.abs(k - 1) < 0.003) return toast('当前尺寸已与底材匹配（' + Math.round(m.contour.matWMm) + '×' + Math.round(m.contour.matHMm) + 'mm）', 2000);
    pushUndo(targets);
    const pivot = (S.centerMat && S.pins.length >= 1) ? { x: S.pins[0].sx, y: S.pins[0].sy } : frame.center;
    applyPinTransform(targets, pivot, pivot, 0, k);
    for (const p of S.pins) {
      p.sx = pivot.x + (p.sx - pivot.x) * k;
      p.sy = pivot.y + (p.sy - pivot.y) * k;
    }
    cachePinLocals();
    renderOverlay();
    syncUI();
    scheduleMetrics(180);
    toast('已按底材面积等比适配（' + (k > 1 ? '+' : '') + ((k - 1) * 100).toFixed(1) + '% · 可撤销）', 2200);
  }
  function quickCalibrate() {
    if (!syncCanvas()) return;
    const m = S.metrics;
    if (m && m.mode === 'contour') {
      return centerAlign();
    }
    if (m && m.allowAutoCal === false) {
      return toast('当前材料四边不自洽（可能为异形/多边形或有划痕干扰），请改点「居中对齐」或拖锚点磁吸', 3200);
    }
    const live = new Set(objects());
    let targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (!targets.length) { targets = getDesignTargets(true); S.targets = targets; }
    const frame = getTargetsFrame(targets);
    if (!m || !m.hasEdges || !m.sides || !frame) return levelToEdge(null);
    const vis = getVisualSideMap(frame);
    const sL = m.sides[vis.byScreen.left.localKey];
    const sR = m.sides[vis.byScreen.right.localKey];
    const sT = m.sides[vis.byScreen.top.localKey];
    const sB = m.sides[vis.byScreen.bottom.localKey];
    const gStat = computeGlobalAngle(m.sides);
    const gAng = Number.isFinite(m.globalAngleDeg) ? m.globalAngleDeg : gStat.globalAngleDeg;
    const canCenterX = !!(sL && sR && sL.gapMm > 0.5 && sR.gapMm > 0.5);
    const canCenterY = !!(sT && sB && sT.gapMm > 0.5 && sB.gapMm > 0.5);
    const offX = canCenterX ? 0.5 * (sL.gapMm - sR.gapMm) : 0;
    const offY = canCenterY ? 0.5 * (sT.gapMm - sB.gapMm) : 0;
    const needAng = Number.isFinite(gAng) && Math.abs(gAng) >= 0.05;
    const needX = canCenterX && Math.abs(offX) >= 0.06;
    const needY = canCenterY && Math.abs(offY) >= 0.06;
    if (!needAng && !needX && !needY) {
      return toast('已处于当前快照最优位（无需重复校准）', 2000);
    }
    const unit = getPxPerMm();
    const dx = needX ? -offX * unit : 0;
    const dy = needY ? -offY * unit : 0;
    const dRad = needAng ? gAng * DEG : 0;
    const pivot = (S.centerMat && S.pins.length >= 1)
      ? { x: S.pins[0].sx, y: S.pins[0].sy }
      : frame.center;
    const dstPivot = { x: pivot.x + dx, y: pivot.y + dy };
    pushUndo(targets);
    applyPinTransform(targets, pivot, dstPivot, dRad, 1);
    const cos = Math.cos(dRad), sin = Math.sin(dRad);
    for (const p of S.pins) {
      const vx = p.sx - pivot.x, vy = p.sy - pivot.y;
      p.sx = dstPivot.x + vx * cos - vy * sin;
      p.sy = dstPivot.y + vx * sin + vy * cos;
    }
    if (S.centerMat) { S.centerMat.cx = dstPivot.x; S.centerMat.cy = dstPivot.y; }
    cachePinLocals();
    renderOverlay();
    syncUI();
    scheduleMetrics(140);
    const notes = [];
    if (needAng) notes.push('旋 ' + (gAng > 0 ? '+' : '') + gAng.toFixed(2) + '°');
    if (needX || needY) notes.push('移 ' + Math.hypot(offX, offY).toFixed(2) + 'mm');
    toast('已一步校准至最优位（' + notes.join(' · ') + '）', 2200);
  }
  function quickCenterAxis(screenAxis) {
    const m = S.metrics;
    const useTargets = S.targets.length ? S.targets : getDesignTargets(true);
    const frame = getTargetsFrame(useTargets);
    if (!m || !m.sides || !frame) return;
    const vis = getVisualSideMap(frame);
    const unit = getPxPerMm();
    if (screenAxis === 'x') {
      const sL = m.sides[vis.byScreen.left.localKey];
      const sR = m.sides[vis.byScreen.right.localKey];
      if (!sL || !sR) return;
      const offX = 0.5 * (sL.gapMm - sR.gapMm); // + = shifted right -> move left (-offX)
      const dx = -offX * unit;
      const live = new Set(objects());
      const targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
      if (!targets.length) return;
      pushUndo(targets);
      applyPinTransform(targets, { x: 0, y: 0 }, { x: dx, y: 0 }, 0, 1);
      for (const p of S.pins) p.sx += dx;
      if (S.centerMat) S.centerMat.cx += dx;
      cachePinLocals();
      renderOverlay(); syncUI(); scheduleMetrics(160);
      toast('已左右居中（移 ' + (-offX > 0 ? '+' : '') + (-offX).toFixed(2) + 'mm）', 1800);
    } else if (screenAxis === 'y') {
      const sT = m.sides[vis.byScreen.top.localKey];
      const sB = m.sides[vis.byScreen.bottom.localKey];
      if (!sT || !sB) return;
      const offY = 0.5 * (sT.gapMm - sB.gapMm); // + = shifted down -> move up (-offY)
      const dy = -offY * unit;
      const live = new Set(objects());
      const targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
      if (!targets.length) return;
      pushUndo(targets);
      applyPinTransform(targets, { x: 0, y: 0 }, { x: 0, y: dy }, 0, 1);
      for (const p of S.pins) p.sy += dy;
      if (S.centerMat) S.centerMat.cy += dy;
      cachePinLocals();
      renderOverlay(); syncUI(); scheduleMetrics(160);
      toast('已上下居中（移 ' + (-offY > 0 ? '+' : '') + (-offY).toFixed(2) + 'mm）', 1800);
    }
  }
  function quickSnapSide(screenSide) {
    const m = S.metrics;
    const useTargets = S.targets.length ? S.targets : getDesignTargets(true);
    const frame = getTargetsFrame(useTargets);
    if (!m || !m.sides || !m.roiScale || !frame) return;
    const vis = getVisualSideMap(frame);
    const entry = vis.byScreen[screenSide] || vis.byLocal[screenSide];
    if (!entry) return;
    const info = m.sides[entry.localKey];
    if (!info || !Number.isFinite(info.shiftPx)) return;
    const unit = getPxPerMm();
    const deltaMm = (info.shiftPx / m.roiScale) / Math.max(0.1, unit);
    if (entry.localKey === 'left' || entry.localKey === 'right') shiftInArtFrame(deltaMm, 0, '已贴齐材料' + entry.full);
    else shiftInArtFrame(0, deltaMm, '已贴齐材料' + entry.full);
  }

  /* ---- 沿边对齐：整段材料直边亚像素 Huber 拟合（仅扫描 18mm 内近边，绝不锁远处纸边/床边） ---- */
  async function levelToEdge(pickScenePt) {
    if (S.aligning) return;
    if (!syncCanvas()) return toast('请先打开 2D 画布');
    const bg = ensureFreshSnapshotState({ silent: true, skipReschedule: true });
    if (!bg || !bg.calcTransformMatrix || !bitmap(bg)) return toast('未检测到相机快照底图，无法自动检测材料边');
    const targets = getDesignTargets(true).filter(o => o && o.calcTransformMatrix);
    if (!targets.length) return toast('请先选中要沿边对齐的图案');
    S.targets = targets;
    ensureWorldTargets();
    const frame = getTargetsFrame(targets);
    if (!frame) return toast('无法读取选中图案坐标');

    const opSeq = ++alignOpSeq;
    const rev0 = transformRev;
    const bgSig0 = lastBgSig;
    S.aligning = true;
    syncUI();
    let roiCv = null;
    try {
      const unit = getPxPerMm();
      const c = frame.center;
      const rad = frame.angleRad;
      const ws = frame.ws;
      const hs = frame.hs;
      // 宽松 ROI 边距（覆盖宽幅/偏心图案上下左右较远的材料边，不漏检底边/顶边）
      const pad = Math.max(0.72 * Math.max(ws, hs), 0.95 * Math.min(ws, hs));
      const Rw = ws + 2 * pad, Rh = hs + 2 * pad;
      const sc = Math.min(4.5, 1100 / Math.max(Rw, Rh));
      const rw = Math.max(120, Math.round(Rw * sc));
      const rh = Math.max(120, Math.round(Rh * sc));
      const ca = Math.cos(-rad) * sc, sa = Math.sin(-rad) * sc;
      const T_s2r = [
        ca, sa, -sa, ca,
        rw * 0.5 - (ca * c.x - sa * c.y),
        rh * 0.5 - (sa * c.x + ca * c.y),
      ];

      roiCv = document.createElement('canvas');
      roiCv.width = rw; roiCv.height = rh;
      const rCtx = roiCv.getContext('2d');
      const mRoi = mulMat(T_s2r, bg.calcTransformMatrix());
      rCtx.save();
      rCtx.transform(mRoi[0], mRoi[1], mRoi[2], mRoi[3], mRoi[4], mRoi[5]);
      drawObjBitmap(rCtx, bg, -bg.width / 2, -bg.height / 2, bg.width, bg.height);
      rCtx.restore();

      const artBox = [
        rw * 0.5 - ws * 0.5 * sc,
        rh * 0.5 - hs * 0.5 * sc,
        rw * 0.5 + ws * 0.5 * sc,
        rh * 0.5 + hs * 0.5 * sc,
      ];
      const payload = { mode: 'level_edge', roi: roiCv.toDataURL('image/png'), artBox, pxPerMmRoi: unit * sc, detectMode: S.detectMode || 'auto', bedRgb: getBedRgbPrior(bg) };
      if (pickScenePt) {
        const pp = project(T_s2r, pickScenePt);
        payload.pickPt = [pp.x, pp.y];
      }

      let j = null;
      let workerUnavailable = false;
      visionDownUntil = 0;
      j = await fetchVisionJson(payload, 7000);
      if (j && j._aborted) {
        return toast('本地视觉引擎正忙，请稍候或直接拖锚点磁吸', 2800);
      }
      if (j && (j._httpErr === 401 || j._httpErr === 403)) {
        return toast('本地视觉桥接鉴权失败（HTTP ' + j._httpErr + '），请通过 CraftKit 启动器重连同步令牌', 3400);
      }
      if (j && (j._netErr || j._httpErr) && !j.rejected) {
        workerUnavailable = true;
        j = null;
      }
      if (workerUnavailable) {
        j = jsLevelEdge(roiCv, artBox, payload.pickPt || null);
      }
      const liveSet = new Set(objects());
      if (opSeq !== alignOpSeq || rev0 !== transformRev || bgSig0 !== lastBgSig || !targets.every(o => liveSet.has(o))) {
        return;
      }
      if (!j || !j.ok || j.canApply === false || !Number.isFinite(j.deltaAngle)) {
        return toast((j && j.error) || '附近 18mm 内未检测到清晰材料直边，请用锚点磁吸对齐', 2800);
      }
      const dDeg = Number(j.deltaAngle);
      const vis = getVisualSideMap(frame);
      const sideName = (j.sideKey && vis.byLocal[j.sideKey]) ? vis.byLocal[j.sideKey].full : (j.side || '直边');
      if (Math.abs(dDeg) < 0.025) {
        return toast('已与材料' + sideName + '严格平行（误差 <0.02°）', 2000);
      }
      pushUndo(targets);
      const pivot = (S.centerMat && S.pins.length >= 1)
        ? { x: S.pins[0].sx, y: S.pins[0].sy }
        : c;
      const dRad = dDeg * DEG;
      applyPinTransform(targets, pivot, pivot, dRad, 1);
      ++transformRev;
      const cos = Math.cos(dRad), sin = Math.sin(dRad);
      for (const p of S.pins) {
        const vx = p.sx - pivot.x, vy = p.sy - pivot.y;
        p.sx = pivot.x + vx * cos - vy * sin;
        p.sy = pivot.y + vx * sin + vy * cos;
      }
      cachePinLocals();
      renderOverlay();
      toast('已沿材料' + sideName + '对齐角度（精校 ' + (dDeg > 0 ? '+' : '') + dDeg.toFixed(2) + '° · 可撤销）', 2600);
      scheduleMetrics(160);
    } catch (e) {
      toast('沿边对齐失败：' + (e && e.message ? e.message : '请改用锚点磁吸'), 2600);
    } finally {
      if (roiCv) { roiCv.width = roiCv.height = 0; }
      S.aligning = false;
      syncUI();
    }
  }

  function exitCenterMode() {
    S.centerMat = null;
    centerPreSnap = null;
    initPins('auto');
    toast('已完成定心，恢复 2 点锚定', 1800);
  }

  function cancelCenterMode() {
    if (!S.centerMat) return;
    const pre = centerPreSnap;
    S.centerMat = null;
    centerPreSnap = null;
    if (pre && S.undoStack.length > pre.undoLen) {
      while (S.undoStack.length > pre.undoLen) undo();
      toast('已取消本次定心并还原原位', 2000);
      return;
    }
    initPins('auto');
    toast('已退出定心模式', 1800);
  }
  function decompose2D(m) {
    if (window.fabric && fabric.util && typeof fabric.util.qrDecompose === 'function') {
      return fabric.util.qrDecompose(m);
    }
    const a = m[0], b = m[1], c = m[2], d = m[3];
    const angle = Math.atan2(b, a) / DEG;
    const scaleX = Math.hypot(a, b);
    const det = a * d - b * c;
    const scaleY = det / Math.max(1e-9, scaleX);
    const skewX = Math.atan2(a * c + b * d, scaleX * scaleX) / DEG;
    return { angle, scaleX, scaleY, skewX, skewY: 0, translateX: m[4], translateY: m[5] };
  }
  /** Solve exact 2D affine matrix mapping 3 non-collinear points (s0,s1,s2) -> (d0,d1,d2). */
  function solveAffine3(s0, s1, s2, d0, d1, d2) {
    const ux = s1.x - s0.x, uy = s1.y - s0.y;
    const vx = s2.x - s0.x, vy = s2.y - s0.y;
    const det = ux * vy - uy * vx;
    if (Math.abs(det) < 1e-3) return null;
    const inv00 = vy / det, inv01 = -vx / det;
    const inv10 = -uy / det, inv11 = ux / det;
    const px = d1.x - d0.x, py = d1.y - d0.y;
    const qx = d2.x - d0.x, qy = d2.y - d0.y;
    const a = px * inv00 + qx * inv10;
    const c = px * inv01 + qx * inv11;
    const b = py * inv00 + qy * inv10;
    const d = py * inv01 + qy * inv11;
    const e = d0.x - a * s0.x - c * s0.y;
    const f = d0.y - b * s0.x - d * s0.y;
    return [a, b, c, d, e, f];
  }
  function applyAffineMatrix(targets, A) {
    if (!targets.length || !A) return;
    ensureWorldTargets();
    const dAng = Math.atan2(A[1], A[0]);
    if (targets.length > 1 && Number.isFinite(dAng)) S.groupAngleRad = (S.groupAngleRad || 0) + dAng;
    for (const o of targets) {
      if (!o || !o.calcTransformMatrix) continue;
      let M = mulMat(A, o.calcTransformMatrix());
      // 若对象开启了水平/垂直镜像（flipX/flipY），先剥离镜像因子再 QR 分解，防止负 scale 导致整图二次翻转倒置！
      if (o.flipX || o.flipY) {
        const F = [o.flipX ? -1 : 1, 0, 0, o.flipY ? -1 : 1, 0, 0];
        M = mulMat(M, F);
      }
      const dec = decompose2D(M);
      if (!Number.isFinite(dec.scaleX) || !Number.isFinite(dec.scaleY) || Math.abs(dec.scaleX) < 1e-4 || Math.abs(dec.scaleY) < 1e-4) continue;
      o.set({
        angle: dec.angle,
        scaleX: Math.abs(dec.scaleX),
        scaleY: Math.abs(dec.scaleY),
        skewX: dec.skewX || 0,
        skewY: dec.skewY || 0,
      });
      if (o.setPositionByOrigin) o.setPositionByOrigin({ x: dec.translateX, y: dec.translateY }, 'center', 'center');
      else o.set({ originX: 'center', originY: 'center', left: dec.translateX, top: dec.translateY });
      o.setCoords();
    }
    redraw();
  }

  /** Apply exact similarity transform mapping (srcA -> dstA, srcB -> dstB) to targets.
   *  When pin 0 is fixed (srcA == dstA) and pin 1 moves (srcB -> dstB),
   *  pin 0 stays 100.000% locked while targets rotate & scale cleanly around pin 0! */
  function applyPinTransform(targets, srcA, dstA, deltaRad, scaleK) {
    if (!targets.length) return;
    const cos = Math.cos(deltaRad), sin = Math.sin(deltaRad);
    const deltaDeg = deltaRad / DEG;
    ensureWorldTargets();
    if (targets.length > 1 && Number.isFinite(deltaRad)) S.groupAngleRad = (S.groupAngleRad || 0) + deltaRad;
    for (const o of targets) {
      const c = o.getCenterPoint ? o.getCenterPoint() : { x: o.left, y: o.top };
      const vx = c.x - srcA.x, vy = c.y - srcA.y;
      const nx = dstA.x + (vx * cos - vy * sin) * scaleK;
      const ny = dstA.y + (vx * sin + vy * cos) * scaleK;
      o.set({
        scaleX: (o.scaleX || 1) * scaleK,
        scaleY: (o.scaleY || 1) * scaleK,
        angle: ((o.angle || 0) + deltaDeg) % 360,
      });
      if (o.setPositionByOrigin) o.setPositionByOrigin({ x: nx, y: ny }, 'center', 'center');
      else o.set({ originX: 'center', originY: 'center', left: nx, top: ny });
      o.setCoords();
    }
    redraw();
  }

  function cachePinLocals() {
    const frame = getTargetsFrame(S.targets);
    if (!frame || !frame.matrix) return;
    const hw = Math.max(1e-6, frame.hw || 1);
    const hh = Math.max(1e-6, frame.hh || 1);
    for (const p of S.pins) {
      const loc = unproject(frame.matrix, { x: p.sx, y: p.sy });
      p.lx = loc.x; p.ly = loc.y;
      // A01: 多图逻辑组以归一化局部坐标保存锚点，组合整体缩放后锚点按比例精准跟随！
      if (frame.isMulti) {
        p.nlx = loc.x / hw;
        p.nly = loc.y / hh;
      } else {
        p.nlx = null;
        p.nly = null;
      }
    }
  }
  function syncPinsFromTarget() {
    if (!S.open || dragPin || S.pins.length < 2) return;
    const act = mc && mc.getActiveObject && mc.getActiveObject();
    if (S.targets.length > 1 && act && /^activeSelection$/i.test(act.type || '') && Number.isFinite(act.angle)) {
      S.groupAngleRad = act.angle * DEG;
    }
    const frame = getTargetsFrame(S.targets);
    if (!frame || !frame.matrix) return;
    for (const p of S.pins) {
      if (frame.isMulti && typeof p.nlx === 'number' && typeof p.nly === 'number') {
        const lx = p.nlx * (frame.hw || 1);
        const ly = p.nly * (frame.hh || 1);
        const sp = project(frame.matrix, { x: lx, y: ly });
        p.lx = lx; p.ly = ly;
        p.sx = sp.x; p.sy = sp.y;
      } else if (typeof p.lx === 'number' && typeof p.ly === 'number') {
        const sp = project(frame.matrix, { x: p.lx, y: p.ly });
        p.sx = sp.x; p.sy = sp.y;
      }
    }
    queueOverlay();
  }
  function onCanvasSelect() {
    if (!S.open || dragPin || !mc || !editPage()) return;
    const act = mc.getActiveObject && mc.getActiveObject();
    if (!act) return;
    let next = [];
    if (/^activeSelection$/i.test(act.type) && act.getObjects) {
      next = expandLogicalGroups(act.getObjects().filter(isDesignObject));
    } else if (isDesignObject(act)) {
      next = expandLogicalGroups([act]);
    }
    if (!next.length) return;
    if (S.targets.length === next.length && S.targets.every((x, i) => x === next[i])) return;
    // 切换画布对象时自动恢复旧对象不透明度，结束旧定心与在途异步请求，把锚点无缝切到新对象！
    ++alignOpSeq;
    ++transformRev;
    S.centerMat = null;
    centerPreSnap = null;
    for (const oldObj of S.targets) restoreObjOpacity(oldObj);
    S.targets = next;
    S.groupAngleRad = detectInitialGroupAngle(next, act);
    initPins('auto');
  }

  /* ---- Pin Placement & Presets ---- */
  function initPins(preset) {
    if (!syncCanvas()) return toast('请先打开 2D 画布');
    const actBefore = mc.getActiveObject && mc.getActiveObject();
    const targets = getDesignTargets(true);
    if (!targets.length) return toast('请先选中要对齐的图案');
    // 始终从当前真实对象变换刷新逻辑组角度，彻底消除外部旋转/撤销后的 S.groupAngleRad 漂移！
    S.groupAngleRad = detectInitialGroupAngle(targets, actBefore);
    S.targets = targets;
    S.centerMat = null;
    const frame = getTargetsFrame(targets);
    const sil = getTargetsSilhouette(targets);
    // 默认统一为「对角」放钉；需要透明异形轮廓放钉时点「实形」一键切换
    const useMode = (!preset || preset === 'auto') ? 'diag' : preset;
    S.pinPreset = useMode;
    if (preset === 'auto') {
      S.outline = !!(sil && sil.isIrregular);
      if (S.quadView === 'shape') S.quadView = 'corners';
    }
    let p0, p1;
    if (frame && frame.matrix) {
      const m = frame.matrix;
      const hw = frame.hw, hh = frame.hh;
      if (useMode === 'shape' && sil && sil.farthestPair) {
        p0 = project(m, sil.farthestPair[0]);
        p1 = project(m, sil.farthestPair[1]);
        if (sil.isIrregular) {
          S.outline = true;
          if (S.quadView === 'corners') S.quadView = 'shape';
        }
      } else if (useMode === 'top' || useMode === 'bottom' || useMode === 'left' || useMode === 'right') {
        const vis = getVisualSideMap(frame);
        const lk = (vis.byScreen[useMode] && vis.byScreen[useMode].localKey) || useMode;
        if (lk === 'top') { p0 = project(m, { x: -hw, y: -hh }); p1 = project(m, { x: hw, y: -hh }); }
        else if (lk === 'bottom') { p0 = project(m, { x: -hw, y: hh }); p1 = project(m, { x: hw, y: hh }); }
        else if (lk === 'left') { p0 = project(m, { x: -hw, y: -hh }); p1 = project(m, { x: -hw, y: hh }); }
        else { p0 = project(m, { x: hw, y: -hh }); p1 = project(m, { x: hw, y: hh }); }
      } else {
        p0 = project(m, { x: -hw, y: -hh });
        p1 = project(m, { x: hw, y: hh });
      }
    } else {
      const bb = targets[0].getBoundingRect(true, true);
      p0 = { x: bb.left, y: bb.top };
      p1 = useMode === 'top' ? { x: bb.left + bb.width, y: bb.top } : { x: bb.left + bb.width, y: bb.top + bb.height };
    }
    S.pins = [
      { id: 0, color: '#16a34a', label: '①', badge: '1', sx: p0.x, sy: p0.y },
      { id: 1, color: '#2563eb', label: '②', badge: '2', sx: p1.x, sy: p1.y },
    ];
    cachePinLocals();
    S.activePin = 1;
    if (UI.overlay) UI.overlay.innerHTML = '';
    if (!S.xray && !S.anaglyph && !S.autoBlink) setXray(true, S.xrayPct);
    else applyDisplayOpacity();
    ensureOverlay();
    renderOverlay();
    syncUI();
    scheduleMetrics(180);
  }

  function toggleThirdPin() {
    if (S.centerMat) { S.centerMat = null; initPins('diag'); }
    if (S.pins.length < 2) initPins('diag');
    if (S.pins.length < 2) return;
    if (S.pins.length >= 3) {
      S.pins = S.pins.slice(0, 2);
      if (S.activePin >= 2) S.activePin = 1;
    } else {
      const frame = getTargetsFrame(S.targets);
      let p2;
      if (frame && frame.matrix) {
        const m = frame.matrix;
        const sil = getTargetsSilhouette(S.targets);
        const hw = frame.hw, hh = frame.hh;
        // 仅在「实形」放钉模式下才把 ③ 放到轮廓特征点；「对角/四边」矩形模式下严格落在外框未占用的角点！
        if (S.pinPreset === 'shape' && sil && sil.isIrregular && sil.thirdPoint) {
          p2 = project(m, sil.thirdPoint);
        } else {
          const boxPts = [
            project(m, { x: hw, y: -hh }),
            project(m, { x: -hw, y: hh }),
            project(m, { x: hw, y: hh }),
            project(m, { x: -hw, y: -hh }),
          ];
          const p0 = S.pins[0], p1 = S.pins[1];
          const abx = p1.sx - p0.sx, aby = p1.sy - p0.sy;
          let bestArea = -1;
          p2 = boxPts[0];
          for (const bp of boxPts) {
            const area = Math.abs(abx * (bp.y - p0.sy) - aby * (bp.x - p0.sx));
            if (area > bestArea) { bestArea = area; p2 = bp; }
          }
        }
      } else {
        p2 = { x: S.pins[1].sx, y: S.pins[0].sy };
      }
      S.pins.push({ id: 2, color: '#7c3aed', label: '③', badge: '3', sx: p2.x, sy: p2.y });
      cachePinLocals();
      S.activePin = 2;
    }
    if (UI.overlay) UI.overlay.innerHTML = '';
    renderOverlay();
    syncUI();
  }

  function clearPins() {
    if (metricsTimer) { clearTimeout(metricsTimer); metricsTimer = null; }
    S.metrics = null;
    S.pins = [];
    S.centerMat = null;
    S.watchPts = [];
    S.quadSolo = -1;
    snapCorners = [];
    snapEdges = [];
    if (UI.overlay) UI.overlay.innerHTML = '';
    hideLoupe();
    hideQuadLoupe();
    renderWatchCallouts();
    syncUI();
  }

  /* ---- Move a single pin (either by dragging or 0.1mm micro-nudge) ---- */
  function movePinTo(idx, newSx, newSy, recordUndo, opts) {
    if (S.pins.length < 2) return;
    const live = new Set(objects());
    const targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (!targets.length) return;

    const p = S.pins[idx];
    const other = S.pins[idx === 0 ? 1 : 0];
    if (recordUndo) pushUndo(targets);

    if (S.mode === 'place') {
      // Only reposition pin attachment point on artwork; artwork stays still
      p.sx = newSx; p.sy = newSy;
      cachePinLocals();
      renderOverlay();
      return;
    }

    // Align mode!
    if (S.pins.length === 3) {
      // Exact 3-pin affine: moving ANY 1 pin keeps the OTHER TWO pins 100.000% locked!
      const s = S.pins.map(pt => ({ x: pt.sx, y: pt.sy }));
      const d = S.pins.map((pt, i) => (i === idx ? { x: newSx, y: newSy } : { x: pt.sx, y: pt.sy }));
      const A = solveAffine3(s[0], s[1], s[2], d[0], d[1], d[2]);
      if (!A) return;
      applyAffineMatrix(targets, A);
      p.sx = newSx; p.sy = newSy;
      renderOverlay();
      return;
    }

    if (idx === 0) {
      // Pin ① drags => pure translation of BOTH artwork AND Pin ② (preserves rotation & scale)
      const dx = newSx - p.sx, dy = newSy - p.sy;
      applyPinTransform(targets, { x: p.sx, y: p.sy }, { x: newSx, y: newSy }, 0, 1);
      p.sx = newSx; p.sy = newSy;
      other.sx += dx; other.sy += dy;
    } else {
      // Pin ② drags => Pin ① stays 100% NAILED! Artwork pivots & scales smoothly around Pin ①!
      const vOldX = p.sx - other.sx, vOldY = p.sy - other.sy;
      const lenOld = Math.hypot(vOldX, vOldY);
      if (lenOld < 2) return;
      const lockAng = !!(S.lockAngle || (opts && opts.lockAngle));
      const ed = opts && opts.snapped && opts.snapped.kind === 'edge' && opts.snapped.edge;
      // 1. 吸材料任意角度直边自动平行：
      //    矩形模式用 [0°, 90°]，实形/多边形模式用图案轮廓主边方向集（天然支持 30°/45°/60°/90° 任意多边形斜边！），
      //    选离当前姿态最小旋转角的匹配边（≤18°）自动拉平并求精确交点贴齐！
      let parallelSnapped = false;
      if (ed && ed.kind !== 'ridge' && !S.lockScale && !lockAng && !S.centerMat && targets.length) {
        const frP = getTargetsFrame(targets);
        const edgeRad = Math.atan2(ed.y2 - ed.y1, ed.x2 - ed.x1);
        const curRad = frP ? frP.angleRad : ((targets[0].angle || 0) * DEG);
        let localEdgeAngles = [0, Math.PI / 2];
        if (S.pinPreset === 'shape') {
          const silP = getTargetsSilhouette(targets);
          if (silP && Array.isArray(silP.edgeAngles) && silP.edgeAngles.length) {
            localEdgeAngles = silP.edgeAngles;
          } else {
            localEdgeAngles = [];
          }
        }
        let dParallel = null;
        for (const locA of localEdgeAngles) {
          const curEdgeRad = curRad + locA;
          let diff = (edgeRad - curEdgeRad) % Math.PI;
          if (diff > Math.PI / 2) diff -= Math.PI;
          if (diff <= -Math.PI / 2) diff += Math.PI;
          if (dParallel === null || Math.abs(diff) < Math.abs(dParallel)) dParallel = diff;
        }
        if (dParallel !== null && Math.abs(dParallel) <= 18 * DEG) {
          const ux0 = vOldX / lenOld, uy0 = vOldY / lenOld;
          const cp = Math.cos(dParallel), sp = Math.sin(dParallel);
          const uxT = ux0 * cp - uy0 * sp, uyT = ux0 * sp + uy0 * cp;
          const ex = ed.x2 - ed.x1, ey = ed.y2 - ed.y1;
          const elen = Math.hypot(ex, ey);
          const denom = elen > 1e-4 ? (uxT * (ey / elen) - uyT * (ex / elen)) : 0;
          if (Math.abs(denom) >= 0.16 && Math.abs(dParallel) <= 10 * DEG) {
            const tRay = ((ed.x1 - other.sx) * (ey / elen) - (ed.y1 - other.sy) * (ex / elen)) / denom;
            if (tRay > 6) {
              const ix = other.sx + uxT * tRay, iy = other.sy + uyT * tRay;
              const cInter = sceneToClient({ x: ix, y: iy });
              const cSnap = sceneToClient({ x: newSx, y: newSy });
              if (Math.hypot(cInter.x - cSnap.x, cInter.y - cSnap.y) <= 22) {
                const k = clamp(tRay / lenOld, 0.05, 20);
                applyPinTransform(targets, { x: other.sx, y: other.sy }, { x: other.sx, y: other.sy }, dParallel, k);
                p.sx = ix; p.sy = iy;
                if (opts && opts.snapped) opts.snapped.parallel = true;
                parallelSnapped = true;
              }
            }
          }
        }
      }
      if (parallelSnapped) {
        // 已完成直边平行吸附
      } else if (lockAng && !S.lockScale) {
        // 锁角度模式：只沿 ①→② 方向等比缩放，绝不因吸直边上下滑手而拉歪角度！
        const ux = vOldX / lenOld, uy = vOldY / lenOld;
        let lenNew = (newSx - other.sx) * ux + (newSy - other.sy) * uy;
        if (ed) {
          const ex = ed.x2 - ed.x1, ey = ed.y2 - ed.y1;
          const denom = ux * ey - uy * ex;
          if (Math.abs(denom) > 1e-4) {
            const tRay = ((ed.x1 - other.sx) * ey - (ed.y1 - other.sy) * ex) / denom;
            if (tRay > 4) lenNew = tRay;
          }
        }
        if (lenNew < 4) return;
        const k = clamp(lenNew / lenOld, 0.05, 20);
        applyPinTransform(targets, { x: other.sx, y: other.sy }, { x: other.sx, y: other.sy }, 0, k);
        p.sx = other.sx + ux * lenOld * k;
        p.sy = other.sy + uy * lenOld * k;
      } else {
        const vNewX = newSx - other.sx, vNewY = newSy - other.sy;
        const lenNew = Math.hypot(vNewX, vNewY);
        if (lenNew < 2) return;
        const angOld = Math.atan2(vOldY, vOldX), angNew = Math.atan2(vNewY, vNewX);
        let dAng = angNew - angOld;
        while (dAng > Math.PI) dAng -= 2 * Math.PI;
        while (dAng < -Math.PI) dAng += 2 * Math.PI;
        const k = S.lockScale ? 1 : clamp(lenNew / lenOld, 0.05, 20);
        applyPinTransform(targets, { x: other.sx, y: other.sy }, { x: other.sx, y: other.sy }, dAng, k);
        if (S.lockScale) {
          p.sx = other.sx + Math.cos(angNew) * lenOld;
          p.sy = other.sy + Math.sin(angNew) * lenOld;
        } else {
          p.sx = newSx; p.sy = newSy;
        }
      }
    }
    renderOverlay();
  }

  function nudgeActivePin(dxMm, dyMm) {
    if (!syncCanvas()) return;
    const live = new Set(objects());
    let targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (!targets.length) { targets = getDesignTargets(true); S.targets = targets; }
    if (!targets.length) return toast('请先选中要微调的图案');
    const unit = getPxPerMm();
    if (S.activePin < 0 || S.pins.length < 2) {
      // 整图微移（连同大头针整体平移）
      pushUndo(targets);
      const dx = dxMm * unit, dy = dyMm * unit;
      applyPinTransform(targets, { x: 0, y: 0 }, { x: dx, y: dy }, 0, 1);
      for (const p of S.pins) { p.sx += dx; p.sy += dy; }
      cachePinLocals();
      renderOverlay();
      syncUI();
      scheduleMetrics(200);
      return;
    }
    const p = S.pins[S.activePin];
    movePinTo(S.activePin, p.sx + dxMm * unit, p.sy + dyMm * unit, true);
    syncUI();
    scheduleMetrics(200);
  }

  function rotateFine(deltaDeg) {
    if (!syncCanvas()) return;
    const live = new Set(objects());
    let targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (!targets.length) { targets = getDesignTargets(true); S.targets = targets; }
    if (!targets.length) return toast('请先选中要微旋的图案');
    pushUndo(targets);
    const frame = getTargetsFrame(targets);
    const pivot = ((S.centerMat || S.activePin === 1) && S.pins.length >= 2)
      ? { x: S.pins[0].sx, y: S.pins[0].sy }
      : (frame ? frame.center : { x: targets[0].left, y: targets[0].top });
    const rad = deltaDeg * DEG;
    applyPinTransform(targets, pivot, pivot, rad, 1);
    const cos = Math.cos(rad), sin = Math.sin(rad);
    for (const p of S.pins) {
      const vx = p.sx - pivot.x, vy = p.sy - pivot.y;
      p.sx = pivot.x + vx * cos - vy * sin;
      p.sy = pivot.y + vx * sin + vy * cos;
    }
    cachePinLocals();
    renderOverlay();
    syncUI();
    scheduleMetrics(200);
  }

  /** Last-Mile Single-Edge Independent Trim:
   *  Expand (+deltaMm) or shrink (-deltaMm) ONLY one edge ('top' | 'bottom' | 'left' | 'right')
   *  in the artwork's own rotated frame while keeping the OPPOSITE edge 100.000% FIXED! */
  function nudgeEdge(edge, deltaMm) {
    if (!syncCanvas()) return;
    const live = new Set(objects());
    let targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (!targets.length) { targets = getDesignTargets(true); S.targets = targets; }
    if (!targets.length) return toast('请先选中要收边的图案');
    const unit = getPxPerMm();
    const dScene = deltaMm * unit;
    pushUndo(targets);
    ensureWorldTargets();

    // Map screen edge ('top'|'bottom'|'left'|'right') to artwork-local edge so rotated artwork trims the exact visual side!
    const frame = getTargetsFrame(targets);
    if (!frame) return;
    const vis = getVisualSideMap(frame);
    const localEdge = (vis.byScreen[edge] && vis.byScreen[edge].localKey) || edge;
    const ang = frame.angleRad;
    const ux = Math.cos(ang), uy = Math.sin(ang);
    const vx = -uy, vy = ux;
    const curW = Math.max(4, frame.ws);
    const curH = Math.max(4, frame.hs);
    const c = frame.center;

    let sx = 1, sy = 1, shiftU = 0, shiftV = 0;
    if (localEdge === 'right') { sx = Math.max(0.05, (curW + dScene) / curW); shiftU = dScene * 0.5; }
    else if (localEdge === 'left') { sx = Math.max(0.05, (curW + dScene) / curW); shiftU = -dScene * 0.5; }
    else if (localEdge === 'bottom') { sy = Math.max(0.05, (curH + dScene) / curH); shiftV = dScene * 0.5; }
    else if (localEdge === 'top') { sy = Math.max(0.05, (curH + dScene) / curH); shiftV = -dScene * 0.5; }

    // Map 3 reference points (center, right-mid, bottom-mid) -> exact single-edge stretched positions
    const s0 = c;
    const s1 = { x: c.x + ux * (curW * 0.5), y: c.y + uy * (curW * 0.5) };
    const s2 = { x: c.x + vx * (curH * 0.5), y: c.y + vy * (curH * 0.5) };
    const nc = { x: c.x + ux * shiftU + vx * shiftV, y: c.y + uy * shiftU + vy * shiftV };
    const d0 = nc;
    const d1 = { x: nc.x + ux * (curW * 0.5 * sx), y: nc.y + uy * (curW * 0.5 * sx) };
    const d2 = { x: nc.x + vx * (curH * 0.5 * sy), y: nc.y + vy * (curH * 0.5 * sy) };
    const A = solveAffine3(s0, s1, s2, d0, d1, d2);
    if (A) {
      applyAffineMatrix(targets, A);
      for (const p of S.pins) {
        const np = project(A, { x: p.sx, y: p.sy });
        p.sx = np.x; p.sy = np.y;
      }
      renderOverlay();
      syncUI();
      scheduleMetrics(200);
    }
  }

  /* ---- 精准极微出血 (0.15 / 0.2 / 0.3 mm)：读取真原图 getOriginalSrc()，按物理 mm 精确扩边，误差 <0.02mm ---- */
  function loadFullSourceEl(o) {
    const loadImg = (url) => new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('原图加载失败'));
      try { im.crossOrigin = 'anonymous'; } catch (_) {}
      im.src = url;
    });
    const p = (typeof o.getOriginalSrc === 'function')
      ? Promise.resolve(o.getOriginalSrc()).catch(() => null)
      : Promise.resolve(null);
    return p.then(src => {
      if (typeof src === 'string' && src) return loadImg(src).catch(() => null);
      return src || null;
    }).then(orig => {
      const cands = [orig, o._dsBaseElement, o._originalElement, o._element];
      let best = null;
      for (const e of cands) {
        if (!e) continue;
        const w = e.naturalWidth || e.width || 0, h = e.naturalHeight || e.height || 0;
        if (w > 0 && h > 0 && (!best || w * h > best.w * best.h)) best = { el: e, w, h };
      }
      return best;
    });
  }

  /* ---- 100% 无损几何微出血 / 留白内缩：绝不修改原图像素、不加描边，纯绕中心精确整体扩大/缩小对应 mm ---- */
  function scaleByMm(deltaMm) {
    if (!syncCanvas()) return;
    const live = new Set(objects());
    let targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (!targets.length) { targets = getDesignTargets(true); S.targets = targets; }
    if (!targets.length) return toast('请先选中要微扩或内缩的图案');
    const frame = getTargetsFrame(targets);
    if (!frame) return;
    const unit = getPxPerMm();
    const curW = Math.max(4, frame.ws);
    const curH = Math.max(4, frame.hs);
    const physW_mm = curW / unit;
    const physH_mm = curH / unit;
    // 以短边为基准精确保证每边至少外扩/内缩 |deltaMm|，同时 100% 锁定原长宽比与原像素
    const refMm = Math.max(2, Math.min(physW_mm, physH_mm));
    const k = clamp((refMm + 2 * deltaMm) / refMm, 0.2, 5.0);
    if (Math.abs(k - 1) < 1e-6) return;

    pushUndo(targets);
    const pivot = (S.centerMat && S.pins.length >= 1)
      ? { x: S.pins[0].sx, y: S.pins[0].sy }
      : frame.center;
    applyPinTransform(targets, pivot, pivot, 0, k);
    for (const p of S.pins) {
      p.sx = pivot.x + (p.sx - pivot.x) * k;
      p.sy = pivot.y + (p.sy - pivot.y) * k;
    }
    cachePinLocals();
    renderOverlay();
    syncUI();
    scheduleMetrics(180);
    const sign = deltaMm > 0 ? '+' : '';
    const newW = (physW_mm * k).toFixed(2), newH = (physH_mm * k).toFixed(2);
    toast('已绕中心整体' + (deltaMm > 0 ? '微扩 ' : '内缩 ') + sign + deltaMm.toFixed(2) + 'mm/边（' + newW + '×' + newH + 'mm · 原图无损）', 2200);
  }

  function drawObjBitmap(ctx, o, dx, dy, dw, dh) {
    let el = bitmap(o);
    if (!el && o && typeof o.toCanvasElement === 'function') {
      el = safe(() => o.toCanvasElement({ multiplier: 1 }));
    }
    if (!el) return;
    const bw = el.naturalWidth || el.width || 0;
    const bh = el.naturalHeight || el.height || 0;
    if (!bw || !bh) return;
    const cx = o.cropX || 0, cy = o.cropY || 0;
    const ow = o.width || bw, oh = o.height || bh;
    // 无裁剪时直接绘制整张位图（防止 Studio 残留旧的 originWidth/originHeight 导致轮廓截断变形！）
    if (cx === 0 && cy === 0) {
      ctx.drawImage(el, 0, 0, bw, bh, dx, dy, dw, dh);
      return;
    }
    const fullW = Math.max(o.pixelWidth || 0, cx + ow, bw);
    const fullH = Math.max(o.pixelHeight || 0, cy + oh, bh);
    const sx = (cx / Math.max(1, fullW)) * bw;
    const sy = (cy / Math.max(1, fullH)) * bh;
    const sw = Math.min(bw - sx, (ow / Math.max(1, fullW)) * bw);
    const sh = Math.min(bh - sy, (oh / Math.max(1, fullH)) * bh);
    if (sw > 0 && sh > 0) ctx.drawImage(el, sx, sy, sw, sh, dx, dy, dw, dh);
  }

  /* ---- Sub-Pixel Corner Magnet (/v1/vision/corner-snap, <5ms cached) ---- */
  function ensureBgEncoded(bg) {
    const el = bitmap(bg);
    const key = bg.id + '|' + bitmapContentKey(bg, el);
    if (snapCache && snapCache.key === key && snapCache.bg === bg && snapCache.el === el) return snapCache;
    const maxSide = 1280;
    const sc = Math.min(1, maxSide / Math.max(bg.width || 1, bg.height || 1));
    const w = Math.max(1, Math.round(bg.width * sc));
    const h = Math.max(1, Math.round(bg.height * sc));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    if (el) drawObjBitmap(ctx, bg, 0, 0, w, h);
    snapCache = { key, bg, el, w, h, cv, dataUrl: cv.toDataURL('image/png'), imageKey: null };
    return snapCache;
  }

  async function queryCornerSnap(scenePt) {
    if (!S.magnet || S.mode !== 'align') return;
    if (snapInFlight) {
      pendingSnapPt = scenePt;
      return;
    }
    const bg = ensureFreshSnapshotState({ silent: true, skipReschedule: true });
    if (!bg || !bg.calcTransformMatrix) { snapCorners = []; snapEdges = []; return; }

    if (!SNAP_CAP.loopback || !SNAP_CAP.proBridge || Date.now() < visionDownUntil) {
      jsCornerSnapLocal(bg, scenePt);
      return;
    }

    const patch = cropLocalBgPatch(bg, scenePt, 14);
    if (!patch) { snapCorners = []; snapEdges = []; return; }
    const reqId = ++snapReqSeq;
    snapInFlight = true;
    try {
      const payload = {
        localPatch: true,
        image: patch.cv.toDataURL('image/png'),
        x: patch.localX,
        y: patch.localY,
        pxPerMm: patch.pxPerMm,
        bedRgb: getBedRgbPrior(bg),
      };
      const j = await fetchVisionJson(payload, 1500);
      // 丢弃过期乱序异步返回，防止快速拖锚点时旧帧磁吸闪跳！
      if (reqId !== snapReqSeq) return;
      const explicitRejectOrAuth = !!(j && (j.rejected === true || j._httpErr === 401 || (j.ok === false && !j._netErr && !j._aborted && !j._httpErr)));
      if (j && j.ok) {
        snapCorners = (j.corners || []).map(c => {
          const sp = patch.toScene(c.x, c.y);
          return { sx: sp.x, sy: sp.y };
        });
        snapEdges = (j.edges || []).map(e => {
          const p1 = patch.toScene(e.x1, e.y1);
          const p2 = patch.toScene(e.x2, e.y2);
          return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, len: e.len || 0, kind: e.kind || 'step' };
        });
      } else if (explicitRejectOrAuth) {
        // P2-06 (F25): 后端明确拒识或 401 鉴权失败时清空吸附点，不降级 JS 覆盖拒识
        snapCorners = [];
        snapEdges = [];
      } else {
        jsCornerSnapLocal(bg, scenePt);
      }
    } catch (_) {
      jsCornerSnapLocal(bg, scenePt);
    } finally {
      snapInFlight = false;
      if (pendingSnapPt && dragPin) {
        const nextPt = pendingSnapPt;
        pendingSnapPt = null;
        queryCornerSnap(nextPt);
      } else {
        pendingSnapPt = null;
      }
    }
  }

  function nearestSnap(scenePt, altHeld) {
    if (!S.magnet || altHeld || S.mode !== 'align' || (!snapCorners.length && !snapEdges.length)) {
      lastSnapLock = null;
      liveSnapVis = null;
      return null;
    }
    const curCli = sceneToClient(scenePt);
    // 缩放自适应物理磁吸半径：无论 100% 还是 500% 放大，都保持 ~1.5mm 的清晰可感知吸合力（含滞回防抖）
    const zoom = Math.max(0.25, (mc && mc.getZoom && mc.getZoom()) || 1);
    const mmCli = getPxPerMm() * zoom;
    const cornerAcquire = clamp(mmCli * 1.65, 13, 24), cornerRelease = cornerAcquire + 4.5;
    const edgeAcquire = clamp(mmCli * 1.45, 12, 22), edgeRelease = edgeAcquire + 4.0;

    // 1. 优先吸附经验证的真实材料角点（后端已剔除划痕交叉假角点）
    let best = null, bestD = (lastSnapLock && lastSnapLock.kind === 'corner') ? cornerRelease : cornerAcquire;
    for (const c of snapCorners) {
      const cc = sceneToClient({ x: c.sx, y: c.sy });
      const d = Math.hypot(cc.x - curCli.x, cc.y - curCli.y);
      if (d < bestD) { bestD = d; best = { sx: c.sx, sy: c.sy, kind: 'corner' }; }
    }
    if (best) { lastSnapLock = best; liveSnapVis = best; return best; }

    // 2. 无角点时吸附真实材料直边（阶跃边优先于微弱划痕脊线）
    const hasStep = snapEdges.some(e => e.kind !== 'ridge');
    let bestEdge = null, bestScore = Infinity;
    const edgeLimit = (lastSnapLock && lastSnapLock.kind === 'edge') ? edgeRelease : edgeAcquire;
    for (const e of snapEdges) {
      if (hasStep && e.kind === 'ridge') continue;
      const c1 = sceneToClient({ x: e.x1, y: e.y1 });
      const c2 = sceneToClient({ x: e.x2, y: e.y2 });
      const dx = c2.x - c1.x, dy = c2.y - c1.y;
      const len = Math.hypot(dx, dy);
      if (len < 4) continue;
      const ux = dx / len, uy = dy / len;
      const proj = (curCli.x - c1.x) * ux + (curCli.y - c1.y) * uy;
      if (proj < -22 || proj > len + 22) continue;
      const fxCli = c1.x + ux * proj, fyCli = c1.y + uy * proj;
      const d = Math.hypot(curCli.x - fxCli, curCli.y - fyCli);
      if (d < edgeLimit) {
        const eff = d * (e.kind === 'step' ? 0.85 : 1.0);
        if (eff < bestScore) {
          bestScore = eff;
          const sdx = e.x2 - e.x1, sdy = e.y2 - e.y1;
          const slen2 = sdx * sdx + sdy * sdy;
          if (slen2 > 1e-6) {
            const t = ((scenePt.x - e.x1) * sdx + (scenePt.y - e.y1) * sdy) / slen2;
            bestEdge = { sx: e.x1 + sdx * t, sy: e.y1 + sdy * t, kind: 'edge', edge: e };
          }
        }
      }
    }
    lastSnapLock = bestEdge;
    liveSnapVis = bestEdge;
    return bestEdge;
  }

  /* ---- Unified Studio-Light Floating Crosshair Loupe While Dragging a Pin ---- */
  function ensureLoupe() {
    if (UI.loupeWrap && UI.loupeWrap.isConnected) return;
    const w = UI.loupeWrap = document.createElement('div');
    w.id = 'em-snap-loupe';
    w.style.cssText = 'position:fixed;width:152px;height:152px;border-radius:50%;overflow:hidden;' +
      'border:2.5px solid #ffffff;box-shadow:0 0 0 1px rgba(15,23,42,.16),0 10px 26px rgba(15,23,42,.18);pointer-events:none;' +
      'z-index:2147483006;display:none;background:#f1f5f9';
    const cv = UI.loupeCv = document.createElement('canvas');
    cv.style.cssText = 'width:152px;height:152px;display:block';
    const tag = UI.loupeTag = document.createElement('div');
    tag.style.cssText = 'position:absolute;left:50%;bottom:8px;transform:translateX(-50%);' +
      'padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.92);color:#1f2329;' +
      'border:1px solid rgba(15,23,42,.10);box-shadow:0 1px 4px rgba(0,0,0,.08);backdrop-filter:blur(6px);' +
      'font:600 10px/1.3 "Mont For Anker","Microsoft YaHei",sans-serif;white-space:nowrap';
    w.appendChild(cv);
    w.appendChild(tag);
    document.body.appendChild(w);
  }
  function hideLoupe() {
    if (UI.loupeWrap) UI.loupeWrap.style.display = 'none';
  }

  /* ---- Shared Optical Reticle (0.5mm / 1.0mm True Physical Ticks) & Magnified Scene Renderer ---- */
  function drawOpticalReticle(ctx, size, scale, pxPerMm, color) {
    const cx = size / 2, cy = size / 2, r = size * 0.47;
    const gap = 4.5;
    const halfMmPx = 0.5 * pxPerMm * scale;
    const drawCross = (stroke, lw) => {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(cx - r, cy); ctx.lineTo(cx - gap, cy);
      ctx.moveTo(cx + gap, cy); ctx.lineTo(cx + r, cy);
      ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy - gap);
      ctx.moveTo(cx, cy + gap); ctx.lineTo(cx, cy + r);
      if (halfMmPx >= 4.5) {
        const maxSteps = Math.min(12, Math.floor((r - 3) / halfMmPx));
        for (let k = 1; k <= maxSteps; k++) {
          const d = k * halfMmPx;
          if (d <= gap + 1) continue;
          const tk = (k % 2 === 0) ? 5.2 : 2.8;
          ctx.moveTo(cx + d, cy - tk); ctx.lineTo(cx + d, cy + tk);
          ctx.moveTo(cx - d, cy - tk); ctx.lineTo(cx - d, cy + tk);
          ctx.moveTo(cx - tk, cy + d); ctx.lineTo(cx + tk, cy + d);
          ctx.moveTo(cx - tk, cy - d); ctx.lineTo(cx + tk, cy - d);
        }
      }
      ctx.stroke();
    };
    drawCross('rgba(0,0,0,0.48)', 2.2);
    drawCross(color, 1.1);
  }

  function drawMagnifiedScene(ctx, size, scenePt, scale, drawList) {
    const bg = findBgImage();
    // 浅色中性棋盘底（与 Studio 浅色界面一致，彻底消除快照外缘的死黑空洞）
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#e2e8f0';
    const cell = 8;
    for (let y = 0; y < size; y += cell) {
      for (let x = ((y / cell) & 1) ? cell : 0; x < size; x += cell * 2) {
        ctx.fillRect(x, y, cell, cell);
      }
    }
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.scale(scale, scale);
    ctx.translate(-scenePt.x, -scenePt.y);

    if (bg && bg.calcTransformMatrix && bitmap(bg)) {
      const mb = bg.calcTransformMatrix();
      ctx.save();
      ctx.transform(mb[0], mb[1], mb[2], mb[3], mb[4], mb[5]);
      drawObjBitmap(ctx, bg, -bg.width / 2, -bg.height / 2, bg.width, bg.height);
      ctx.restore();
    }
    ctx.save();
    ctx.globalAlpha = S.blink ? 0.04 : clamp(S.xray ? S.xrayPct / 100 : 0.62, 0.15, 0.85);
    for (const o of drawList) {
      if (!o || !o.visible || !o.calcTransformMatrix) continue;
      const mo = o.calcTransformMatrix();
      ctx.save();
      ctx.transform(mo[0], mo[1], mo[2], mo[3], mo[4], mo[5]);
      drawObjBitmap(ctx, o, -o.width / 2, -o.height / 2, o.width, o.height);
      ctx.restore();
    }
    ctx.restore();
    if (S.outline) {
      for (const o of drawList) {
        const sil = getSilhouetteInfo(o);
        if (!sil || !sil.outlineCanvas || !o.calcTransformMatrix) continue;
        const mo = o.calcTransformMatrix();
        ctx.save();
        ctx.transform(mo[0], mo[1], mo[2], mo[3], mo[4], mo[5]);
        ctx.drawImage(sil.outlineCanvas, -o.width / 2, -o.height / 2, o.width, o.height);
        ctx.restore();
      }
    }
    if (S.pinPreset !== 'shape' && !S.centerMat) {
      for (const o of drawList) {
        if (!o || !o.calcTransformMatrix) continue;
        const mo = o.calcTransformMatrix();
        ctx.save();
        ctx.transform(mo[0], mo[1], mo[2], mo[3], mo[4], mo[5]);
        const sObj = Math.max(1e-4, Math.hypot(mo[0], mo[1]));
        ctx.strokeStyle = 'rgba(34,197,94,0.82)';
        ctx.lineWidth = 1.25 / (scale * sObj);
        ctx.setLineDash([4 / (scale * sObj), 3 / (scale * sObj)]);
        ctx.strokeRect(-o.width / 2, -o.height / 2, o.width, o.height);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  /* ---- 1. 原位「光学圆镜 + 细引线」（右键任意处生成 1~3 颗，支持拖拽避让 + 滚轮 8×~32× 无级变焦 + 0.5mm 刻度） ---- */
  function ensureCalloutWrap() {
    if (UI.calloutWrap && UI.calloutWrap.isConnected) return UI.calloutWrap;
    const w = UI.calloutWrap = document.createElement('div');
    w.id = 'em-snap-callouts';
    w.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483005;overflow:hidden;font-family:"Microsoft YaHei",sans-serif';
    w.innerHTML = '<svg id="em-snap-callout-svg" style="position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none"></svg>';
    document.body.appendChild(w);
    return w;
  }
  function renderWatchCallouts() {
    if (!S.open || !mc || !editPage() || !S.watchPts.length) {
      if (UI.calloutWrap) { UI.calloutWrap.remove(); UI.calloutWrap = null; }
      return;
    }
    const w = ensureCalloutWrap();
    const svg = w.querySelector('#em-snap-callout-svg');
    const live = new Set(objects());
    const targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    const drawList = targets.length ? targets : getDesignTargets(true);
    const unit = getPxPerMm();
    const dpr = window.devicePixelRatio || 1;
    const size = 148, rad = size / 2;
    const aliveIds = new Set(S.watchPts.map(pt => String(pt.id)));
    for (const el of w.querySelectorAll('[data-watch-id]')) {
      if (!aliveIds.has(el.dataset.watchId)) el.remove();
    }

    let svgHtml = '';
    for (const item of S.watchPts) {
      const tc = sceneToClient({ x: item.x, y: item.y });
      const lx = clamp(tc.x + item.ox, rad + 8, window.innerWidth - rad - 8);
      const ly = clamp(tc.y + item.oy, rad + 8, window.innerHeight - rad - 8);

      // Leader line stopping cleanly at the circular lens rim + crisp Studio-native target dot
      const dx = lx - tc.x, dy = ly - tc.y, dist = Math.hypot(dx, dy);
      if (dist > rad + 4) {
        const ex = lx - (dx / dist) * (rad + 2);
        const ey = ly - (dy / dist) * (rad + 2);
        svgHtml += `<line x1="${tc.x.toFixed(1)}" y1="${tc.y.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="rgba(255,255,255,.86)" stroke-width="2.4"/>` +
          `<line x1="${tc.x.toFixed(1)}" y1="${tc.y.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="rgba(31,35,41,.58)" stroke-width="1.1" stroke-dasharray="3 3"/>`;
      }
      svgHtml += `<circle cx="${tc.x.toFixed(1)}" cy="${tc.y.toFixed(1)}" r="4.2" fill="rgba(255,255,255,.92)" stroke="#1f2329" stroke-width="1.3"/>` +
        `<circle cx="${tc.x.toFixed(1)}" cy="${tc.y.toFixed(1)}" r="1.6" fill="#16a34a"/>`;

      let lens = w.querySelector('[data-watch-id="' + item.id + '"]');
      if (!lens) {
        lens = document.createElement('div');
        lens.dataset.watchId = String(item.id);
        lens.style.cssText = `position:fixed;width:${size}px;height:${size}px;margin:-${rad}px 0 0 -${rad}px;border-radius:50%;` +
          'border:2.5px solid #ffffff;box-shadow:0 0 0 1px rgba(15,23,42,.15),0 10px 26px rgba(15,23,42,.18);' +
          'overflow:hidden;pointer-events:auto;cursor:grab;background:#f1f5f9;user-select:none;touch-action:none';
        lens.title = '拖动可避让位置 · 滚轮无级变焦 (8×~32×)';
        const cv = document.createElement('canvas');
        cv.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none';
        const pill = document.createElement('div');
        pill.className = 'em-wl-pill';
        pill.style.cssText = 'position:absolute;left:50%;bottom:7px;transform:translateX(-50%);padding:1.5px 7px;border-radius:999px;' +
          'background:rgba(255,255,255,.92);color:#1f2329;font:600 9.5px/1.3 "Mont For Anker","Microsoft YaHei",sans-serif;white-space:nowrap;pointer-events:none;' +
          'border:1px solid rgba(15,23,42,.10);box-shadow:0 1px 4px rgba(0,0,0,.08)';
        const xBtn = document.createElement('button');
        xBtn.type = 'button';
        xBtn.textContent = '×';
        xBtn.title = '关闭此盯梢圆镜';
        xBtn.style.cssText = 'position:absolute;right:24px;top:22px;width:19px;height:19px;border-radius:50%;border:1px solid rgba(15,23,42,.12);' +
          'background:rgba(255,255,255,.94);color:#475569;font:700 12px/1 sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 4px rgba(0,0,0,.1)';
        xBtn.onmouseenter = () => { xBtn.style.background = '#fee2e2'; xBtn.style.color = '#dc2626'; xBtn.style.borderColor = '#fca5a5'; };
        xBtn.onmouseleave = () => { xBtn.style.background = 'rgba(255,255,255,.92)'; xBtn.style.color = '#475569'; xBtn.style.borderColor = 'rgba(15,23,42,.12)'; };
        xBtn.onclick = (ev) => {
          ev.stopPropagation();
          S.watchPts = S.watchPts.filter(p => p.id !== item.id);
          renderWatchCallouts();
          syncUI();
        };
        const lvBtn = document.createElement('button');
        lvBtn.type = 'button';
        lvBtn.textContent = '平';
        lvBtn.title = '一键让整张图与此处看到的材料直边严格 0.00° 平行';
        lvBtn.style.cssText = 'position:absolute;left:24px;top:22px;width:20px;height:19px;border-radius:999px;border:1px solid rgba(22,163,74,.35);' +
          'background:rgba(255,255,255,.94);color:#15803d;font:700 10px/1 "Microsoft YaHei",sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 4px rgba(0,0,0,.1)';
        lvBtn.onmouseenter = () => { lvBtn.style.background = '#16a34a'; lvBtn.style.color = '#fff'; lvBtn.style.borderColor = '#16a34a'; };
        lvBtn.onmouseleave = () => { lvBtn.style.background = 'rgba(255,255,255,.94)'; lvBtn.style.color = '#15803d'; lvBtn.style.borderColor = 'rgba(22,163,74,.35)'; };
        lvBtn.onclick = (ev) => {
          ev.stopPropagation();
          levelToEdge({ x: item.x, y: item.y });
        };
        lens.addEventListener('wheel', (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          item.zoom = clamp(Math.round((item.zoom || 18) + (ev.deltaY < 0 ? 2 : -2)), 8, 32);
          renderWatchCallouts();
        }, { passive: false });
        let lDrag = null;
        lens.addEventListener('pointerdown', (ev) => {
          if (ev.button !== 0 || ev.target === xBtn || ev.target === lvBtn) return;
          ev.preventDefault(); ev.stopPropagation();
          lDrag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, ox: item.ox, oy: item.oy };
          lens.style.cursor = 'grabbing';
          try { lens.setPointerCapture(ev.pointerId); } catch (_) {}
        });
        lens.addEventListener('pointermove', (ev) => {
          if (!lDrag || ev.pointerId !== lDrag.id) return;
          item.ox = lDrag.ox + (ev.clientX - lDrag.sx);
          item.oy = lDrag.oy + (ev.clientY - lDrag.sy);
          renderWatchCallouts();
        });
        const endL = (ev) => {
          if (!lDrag || (ev && ev.pointerId !== lDrag.id)) return;
          try { if (lens.hasPointerCapture(lDrag.id)) lens.releasePointerCapture(lDrag.id); } catch (_) {}
          lens.style.cursor = 'grab';
          lDrag = null;
        };
        lens.addEventListener('pointerup', endL);
        lens.addEventListener('pointercancel', endL);
        lens.addEventListener('lostpointercapture', endL);
        lens.appendChild(cv);
        lens.appendChild(pill);
        lens.appendChild(lvBtn);
        lens.appendChild(xBtn);
        w.appendChild(lens);
      }

      lens.style.left = lx.toFixed(1) + 'px';
      lens.style.top = ly.toFixed(1) + 'px';
      const cv = lens.querySelector('canvas');
      const pill = lens.querySelector('.em-wl-pill');
      const z = item.zoom || 18;
      if (pill) pill.textContent = z + '× · 0.5mm/格';
      const spanScene = Math.max(2.2, unit * (54.0 / Math.max(8, z)));
      const scale = size / spanScene;
      if (cv.width !== Math.round(size * dpr)) cv.width = cv.height = Math.round(size * dpr);
      const ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawMagnifiedScene(ctx, size, { x: item.x, y: item.y }, scale, drawList);
      drawOpticalReticle(ctx, size, scale, unit, 'rgba(22,163,74,.95)');
    }
    if (svg) svg.innerHTML = svgHtml;
  }

  /* ---- 2. 多形态光学四角镜（横条底部不挡图 / 贴角原位环绕 / 紧凑 2×2，一键切换 + 单击放大 + 实时 mm 徽标） ---- */
  function saveQuadLayout() {
    try { localStorage.setItem('em_quad_layout_v1', S.quadLayout); } catch (_) {}
  }
  function cycleQuadLayout() {
    const arr = ['strip', 'orbit', 'grid'];
    S.quadLayout = arr[(arr.indexOf(S.quadLayout) + 1) % arr.length];
    S.quadSolo = -1;
    S.quadUserDragged = false;
    saveQuadLayout();
    renderQuadLoupe();
  }
  function cycleQuadZoom() {
    const z = S.quadZoom || 18;
    S.quadZoom = z < 15 ? 18 : (z < 24 ? 28 : 12);
    renderQuadLoupe();
  }
  function quadSideBadge(lbl) {
    const m = S.metrics;
    if (!m || !m.sides) return null;
    const map = { '上边': 'top', '下边': 'bottom', '左边': 'left', '右边': 'right' };
    const k = map[lbl];
    if (k && m.sides[k] && typeof m.sides[k].gapMm === 'number') {
      const g = m.sides[k].gapMm;
      return { text: g.toFixed(2) + 'mm', ok: g <= 0.08 };
    }
    if (lbl === '左上' || lbl === '右上' || lbl === '左下' || lbl === '右下') {
      const vKey = lbl.includes('上') ? 'top' : 'bottom';
      const hKey = lbl.includes('左') ? 'left' : 'right';
      const sv = m.sides[vKey], sh = m.sides[hKey];
      const vals = [sv && sv.gapMm, sh && sh.gapMm].filter(v => typeof v === 'number');
      if (vals.length) {
        const mx = Math.max(...vals);
        return { text: mx.toFixed(2) + 'mm', ok: mx <= 0.08 };
      }
    }
    return null;
  }
  function wakeQuadHud() {
    if (!UI.quadWrap) return;
    UI.quadWrap.style.opacity = '1';
    if (quadDimTimer) clearTimeout(quadDimTimer);
    quadDimTimer = setTimeout(() => {
      if (UI.quadWrap && !quadHovered && !dragPin) UI.quadWrap.style.opacity = '0.90';
    }, 1800);
  }
  function ensureQuadLoupe() {
    if (UI.quadWrap && UI.quadWrap.isConnected) return;
    const w = UI.quadWrap = document.createElement('div');
    w.id = 'em-snap-quad-loupe';
    w.style.cssText = 'position:fixed;left:50%;bottom:66px;transform:translateX(-50%);' +
      'display:none;flex-direction:column;gap:5px;padding:6px 7px;border-radius:12px;' +
      'background:rgba(255,255,255,.96);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);' +
      'border:1px solid rgba(15,23,42,.12);box-shadow:0 8px 26px rgba(15,23,42,.14);' +
      'z-index:2147483004;pointer-events:auto;transition:opacity .22s ease;font-family:"Mont For Anker","Microsoft YaHei",sans-serif';
    w.addEventListener('pointerenter', () => { quadHovered = true; w.style.opacity = '1'; });
    w.addEventListener('pointerleave', () => { quadHovered = false; wakeQuadHud(); });
    w.addEventListener('wheel', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      S.quadZoom = clamp(Math.round((S.quadZoom || 18) + (ev.deltaY < 0 ? 2 : -2)), 8, 32);
      renderQuadLoupe();
    }, { passive: false });

    const hd = document.createElement('div');
    hd.style.cssText = 'display:flex;align-items:center;gap:4px;font-size:10.5px;color:#1f2329;font-weight:600;cursor:move;user-select:none;touch-action:none;padding:0 1px';
    const btnCss = 'border:1px solid #d6d9de;background:#fff;border-radius:6px;cursor:pointer;font-size:10px;font-weight:600;height:20px;padding:0 6px;color:#334155;line-height:1;white-space:nowrap';
    hd.innerHTML = '<span id="em-quad-title" style="flex:1;white-space:nowrap;color:#475569;font-size:10.5px">放大验收 · 滚轮变焦 · 右键画布加局部镜</span>' +
      `<button type="button" id="em-quad-view" style="${btnCss}" title="切换取景点：四角 / 四边 / 实形极点">四角</button>` +
      `<button type="button" id="em-quad-zoom" style="${btnCss};color:#15803d;border-color:#a7e3bc;background:#eef8f1;min-width:34px" title="点击切换倍率 (12×/18×/28×)，滚轮可无级变焦">18×</button>` +
      `<button type="button" id="em-quad-layout" style="${btnCss}" title="切换排布形态：横条(底部不挡图) / 贴角(原位环绕) / 2×2">横条</button>` +
      '<button type="button" id="em-quad-close" style="border:none;background:transparent;cursor:pointer;font-size:14px;line-height:1;color:#64748b;padding:0 2px" title="关闭放大镜 (Alt+Q)">×</button>';
    let qDrag = null;
    hd.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || ev.target.closest('button')) return;
      const r = w.getBoundingClientRect();
      w.style.transform = 'none';
      w.style.left = Math.round(r.left) + 'px';
      w.style.top = Math.round(r.top) + 'px';
      w.style.right = 'auto'; w.style.bottom = 'auto';
      S.quadUserDragged = true;
      qDrag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, ox: r.left, oy: r.top };
      try { hd.setPointerCapture(ev.pointerId); } catch (_) {}
      ev.preventDefault();
    });
    hd.addEventListener('pointermove', (ev) => {
      if (!qDrag || ev.pointerId !== qDrag.id) return;
      const r = w.getBoundingClientRect();
      const x = clamp(Math.round(qDrag.ox + ev.clientX - qDrag.sx), 6, Math.max(6, window.innerWidth - r.width - 6));
      const y = clamp(Math.round(qDrag.oy + ev.clientY - qDrag.sy), 6, Math.max(6, window.innerHeight - r.height - 6));
      w.style.left = x + 'px'; w.style.top = y + 'px';
    });
    const endQ = (ev) => {
      if (!qDrag || (ev && ev.pointerId !== qDrag.id)) return;
      try { if (hd.hasPointerCapture(qDrag.id)) hd.releasePointerCapture(qDrag.id); } catch (_) {}
      qDrag = null;
    };
    hd.addEventListener('pointerup', endQ);
    hd.addEventListener('pointercancel', endQ);
    hd.addEventListener('lostpointercapture', endQ);

    const grid = document.createElement('div');
    grid.id = 'em-quad-row';
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:5px;pointer-events:auto';
    UI.quadBoxes = [];
    UI.quadTags = [];
    UI.quadCvs = [0, 1, 2, 3].map((idx) => {
      const box = document.createElement('div');
      box.style.cssText = 'position:relative;width:94px;height:94px;border-radius:8px;overflow:hidden;border:1px solid #d6d9de;background:#f1f5f9;cursor:pointer;transition:border-color .12s';
      box.title = '单击放大单格，再点恢复四格；滚轮无级变焦';
      const cv = document.createElement('canvas');
      cv.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none';
      const tag = document.createElement('span');
      tag.style.cssText = 'position:absolute;left:4px;top:4px;padding:1px 5px;border-radius:5px;background:rgba(255,255,255,.92);color:#1f2329;border:1px solid rgba(15,23,42,.10);font-size:9.5px;font-weight:600;line-height:1.25;pointer-events:none;display:inline-flex;align-items:center;gap:3px;box-shadow:0 1px 3px rgba(0,0,0,.06)';
      box.onclick = () => {
        S.quadSolo = (S.quadSolo === idx) ? -1 : idx;
        renderQuadLoupe();
      };
      box.appendChild(cv);
      box.appendChild(tag);
      grid.appendChild(box);
      UI.quadBoxes.push(box);
      UI.quadTags.push(tag);
      return cv;
    });
    w.appendChild(hd);
    w.appendChild(grid);
    document.body.appendChild(w);
    w.querySelector('#em-quad-close').onclick = () => { S.quadLoupe = false; S.quadSolo = -1; hideQuadLoupe(); syncUI(); };
    w.querySelector('#em-quad-layout').onclick = cycleQuadLayout;
    w.querySelector('#em-quad-zoom').onclick = cycleQuadZoom;
    w.querySelector('#em-quad-view').onclick = () => {
      const views = ['corners', 'edges', 'shape'];
      S.quadView = views[(views.indexOf(S.quadView) + 1) % views.length];
      S.quadSolo = -1;
      renderQuadLoupe();
    };
  }
  function ensureQuadOrbitWrap() {
    if (UI.quadOrbitWrap && UI.quadOrbitWrap.isConnected) return UI.quadOrbitWrap;
    const ow = UI.quadOrbitWrap = document.createElement('div');
    ow.id = 'em-snap-quad-orbit';
    ow.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483004;overflow:hidden;font-family:"Mont For Anker","Microsoft YaHei",sans-serif';
    ow.innerHTML = '<svg id="em-qo-svg" style="position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none"></svg>';
    const bar = document.createElement('div');
    bar.id = 'em-qo-bar';
    bar.style.cssText = 'position:fixed;bottom:58px;left:50%;transform:translateX(-50%);pointer-events:auto;display:inline-flex;align-items:center;gap:5px;' +
      'padding:3px 8px;border-radius:999px;background:rgba(255,255,255,.96);border:1px solid rgba(15,23,42,.12);box-shadow:0 4px 16px rgba(15,23,42,.13);font-size:10.5px;color:#334155';
    const bCss = 'border:1px solid #d6d9de;background:#fff;border-radius:999px;cursor:pointer;font-size:10px;font-weight:600;height:20px;padding:0 7px;color:#334155;line-height:1';
    bar.innerHTML = '<span style="font-weight:600;color:#475569">贴角环绕镜</span>' +
      `<button type="button" id="em-qo-layout" style="${bCss}" title="切换回底部横条或 2×2">切横条</button>` +
      `<button type="button" id="em-qo-view" style="${bCss}">四角</button>` +
      `<button type="button" id="em-qo-zoom" style="${bCss};color:#15803d;border-color:#a7e3bc;background:#eef8f1">18×</button>` +
      '<button type="button" id="em-qo-close" style="border:none;background:transparent;cursor:pointer;font-size:14px;color:#64748b;padding:0 3px">×</button>';
    bar.querySelector('#em-qo-layout').onclick = cycleQuadLayout;
    bar.querySelector('#em-qo-zoom').onclick = cycleQuadZoom;
    bar.querySelector('#em-qo-view').onclick = () => {
      const views = ['corners', 'edges', 'shape'];
      S.quadView = views[(views.indexOf(S.quadView) + 1) % views.length];
      renderQuadLoupe();
    };
    bar.querySelector('#em-qo-close').onclick = () => { S.quadLoupe = false; S.quadSolo = -1; hideQuadLoupe(); syncUI(); };
    ow.appendChild(bar);
    UI.quadOrbitBoxes = [];
    UI.quadOrbitCvs = [];
    UI.quadOrbitTags = [];
    for (let i = 0; i < 4; i++) {
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;width:96px;height:96px;margin:-48px 0 0 -48px;border-radius:10px;overflow:hidden;' +
        'border:2px solid #ffffff;box-shadow:0 0 0 1px rgba(15,23,42,.16),0 8px 22px rgba(15,23,42,.16);background:#f1f5f9;pointer-events:auto;cursor:pointer';
      box.title = '滚轮变焦 · 点击切换单格放大';
      box.addEventListener('wheel', (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        S.quadZoom = clamp(Math.round((S.quadZoom || 18) + (ev.deltaY < 0 ? 2 : -2)), 8, 32);
        renderQuadLoupe();
      }, { passive: false });
      box.onclick = () => {
        S.quadLayout = 'strip';
        S.quadSolo = i;
        saveQuadLayout();
        renderQuadLoupe();
      };
      const cv = document.createElement('canvas');
      cv.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none';
      const tag = document.createElement('span');
      tag.style.cssText = 'position:absolute;left:4px;top:4px;padding:1px 5px;border-radius:5px;background:rgba(255,255,255,.92);color:#1f2329;border:1px solid rgba(15,23,42,.10);font-size:9.5px;font-weight:600;line-height:1.25;pointer-events:none;display:inline-flex;align-items:center;gap:3px';
      box.appendChild(cv);
      box.appendChild(tag);
      ow.appendChild(box);
      UI.quadOrbitBoxes.push(box);
      UI.quadOrbitCvs.push(cv);
      UI.quadOrbitTags.push(tag);
    }
    document.body.appendChild(ow);
    return ow;
  }
  function hideQuadLoupe() {
    if (quadDimTimer) { clearTimeout(quadDimTimer); quadDimTimer = null; }
    if (UI.quadWrap) UI.quadWrap.style.display = 'none';
    if (UI.quadOrbitWrap) UI.quadOrbitWrap.style.display = 'none';
  }
  function setQuadTagHtml(tagEl, lbl, badge) {
    if (!tagEl) return;
    if (badge) {
      const dotCol = badge.ok ? '#16a34a' : '#d97706';
      tagEl.innerHTML = `${lbl}<span style="width:5px;height:5px;border-radius:50%;background:${dotCol};display:inline-block"></span><span style="color:${dotCol};font-variant-numeric:tabular-nums">${badge.text}</span>`;
    } else {
      tagEl.textContent = lbl;
    }
  }
  function renderQuadLoupe() {
    if (!S.open || !S.quadLoupe || !mc || !editPage()) { hideQuadLoupe(); return; }
    const live = new Set(objects());
    const targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    const drawList = targets.length ? targets : getDesignTargets(true);
    const frame = getTargetsFrame(drawList);
    if (!frame) { hideQuadLoupe(); return; }

    const mRef = frame.matrix;
    const hw = frame.hw, hh = frame.hh;
    let pts;
    if (S.quadView === 'shape') {
      const sil = getTargetsSilhouette(drawList);
      pts = (sil && sil.extrema4)
        ? sil.extrema4.map(e => ({ pt: project(mRef, e.loc), lbl: e.lbl }))
        : [
            { pt: project(mRef, { x: 0, y: -hh }), lbl: '顶' },
            { pt: project(mRef, { x: hw, y: 0 }), lbl: '右' },
            { pt: project(mRef, { x: -hw, y: 0 }), lbl: '左' },
            { pt: project(mRef, { x: 0, y: hh }), lbl: '底' },
          ];
    } else if (S.quadView === 'edges') {
      const vis = getVisualSideMap(frame);
      pts = [
        { pt: project(mRef, vis.byScreen.top.loc),    lbl: '上边' },
        { pt: project(mRef, vis.byScreen.right.loc),  lbl: '右边' },
        { pt: project(mRef, vis.byScreen.left.loc),   lbl: '左边' },
        { pt: project(mRef, vis.byScreen.bottom.loc), lbl: '下边' },
      ];
    } else {
      pts = [
        { pt: project(mRef, { x: -hw, y: -hh }), lbl: '左上' },
        { pt: project(mRef, { x: hw, y: -hh }), lbl: '右上' },
        { pt: project(mRef, { x: -hw, y: hh }), lbl: '左下' },
        { pt: project(mRef, { x: hw, y: hh }), lbl: '右下' },
      ];
    }

    const unit = getPxPerMm();
    const spanScene = Math.max(2.2, unit * (50.0 / Math.max(8, S.quadZoom || 18)));
    const dpr = window.devicePixelRatio || 1;
    const viewLabels = { corners: '四角', edges: '四边', shape: '实形' };

    /* ---- 形态 B：贴角环绕（4 颗卫星镜悬浮在图片四角外侧，图身 0% 遮挡！） ---- */
    if (S.quadLayout === 'orbit' && S.quadSolo < 0) {
      if (UI.quadWrap) UI.quadWrap.style.display = 'none';
      const ow = ensureQuadOrbitWrap();
      ow.style.display = 'block';
      const vBtn = ow.querySelector('#em-qo-view');
      const zBtn = ow.querySelector('#em-qo-zoom');
      const bar = ow.querySelector('#em-qo-bar');
      if (vBtn) vBtn.textContent = viewLabels[S.quadView] || '四角';
      if (zBtn) zBtn.textContent = (S.quadZoom || 18) + '×';
      const cRect = mc.upperCanvasEl ? mc.upperCanvasEl.getBoundingClientRect() : { left: 64, top: 0, right: window.innerWidth - 280, bottom: window.innerHeight, width: window.innerWidth - 344 };
      const midCanvasX = Math.round((cRect.left + cRect.right) * 0.5);
      if (bar) bar.style.left = clamp(midCanvasX, 180, window.innerWidth - 180) + 'px';

      const centerCli = sceneToClient(project(mRef, { x: 0, y: 0 }));
      const size = 94, half = size / 2, padOut = 74;
      const minX = Math.max(half + 8, cRect.left + half + 8);
      const maxX = Math.min(window.innerWidth - half - 8, cRect.right - half - 8);
      const minY = half + 62;
      const maxY = window.innerHeight - half - 94;
      const svg = ow.querySelector('#em-qo-svg');
      let svgHtml = '';

      for (let i = 0; i < 4; i++) {
        const box = UI.quadOrbitBoxes[i], cv = UI.quadOrbitCvs[i], tag = UI.quadOrbitTags[i], item = pts[i];
        if (!box || !cv || !item) { if (box) box.style.display = 'none'; continue; }
        box.style.display = 'block';
        box.style.width = size + 'px'; box.style.height = size + 'px';
        box.style.margin = `-${half}px 0 0 -${half}px`;
        const tc = sceneToClient(item.pt);
        let vx = tc.x - centerCli.x, vy = tc.y - centerCli.y;
        const vl = Math.hypot(vx, vy) || 1;
        vx /= vl; vy /= vl;
        const lx = clamp(tc.x + vx * padOut, minX, Math.max(minX, maxX));
        const ly = clamp(tc.y + vy * padOut, minY, Math.max(minY, maxY));
        box.style.left = Math.round(lx) + 'px';
        box.style.top = Math.round(ly) + 'px';
        const dist = Math.hypot(lx - tc.x, ly - tc.y);
        if (dist > half + 6) {
          svgHtml += `<line x1="${tc.x.toFixed(1)}" y1="${tc.y.toFixed(1)}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="rgba(255,255,255,.88)" stroke-width="2.4"/>` +
            `<line x1="${tc.x.toFixed(1)}" y1="${tc.y.toFixed(1)}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" stroke="rgba(22,163,74,.78)" stroke-width="1.15" stroke-dasharray="3 2"/>` +
            `<circle cx="${tc.x.toFixed(1)}" cy="${tc.y.toFixed(1)}" r="3.4" fill="#fff" stroke="#16a34a" stroke-width="1.3"/>`;
        }
        setQuadTagHtml(tag, item.lbl, quadSideBadge(item.lbl));
        const scale = size / spanScene;
        if (cv.width !== Math.round(size * dpr)) cv.width = cv.height = Math.round(size * dpr);
        const ctx = cv.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawMagnifiedScene(ctx, size, item.pt, scale, drawList);
        drawOpticalReticle(ctx, size, scale, unit, 'rgba(22,163,74,.95)');
      }
      if (svg) svg.innerHTML = svgHtml;
      return;
    }

    /* ---- 形态 A（横条 · 默认贴画布底中不挡图）& 形态 C（紧凑 2×2）---- */
    if (UI.quadOrbitWrap) UI.quadOrbitWrap.style.display = 'none';
    ensureQuadLoupe();
    UI.quadWrap.style.display = 'flex';
    wakeQuadHud();
    const zEl = UI.quadWrap.querySelector('#em-quad-zoom');
    const vBtn = UI.quadWrap.querySelector('#em-quad-view');
    const lBtn = UI.quadWrap.querySelector('#em-quad-layout');
    const tEl = UI.quadWrap.querySelector('#em-quad-title');
    const grid = UI.quadWrap.querySelector('#em-quad-row');
    const isStrip = S.quadLayout !== 'grid';
    const soloMode = S.quadSolo >= 0 && S.quadSolo < pts.length;
    if (zEl) zEl.textContent = (S.quadZoom || 18) + '×';
    if (vBtn) vBtn.textContent = viewLabels[S.quadView] || '四角';
    if (lBtn) lBtn.textContent = isStrip ? '横条' : '2×2';
    if (tEl) tEl.textContent = soloMode ? '单格高清（点击恢复四格）' : (isStrip ? '光学镜 · 0.5mm/格' : '2×2 光学镜 · 0.5mm/格');

    if (!S.quadUserDragged) {
      const cRect = mc.upperCanvasEl ? mc.upperCanvasEl.getBoundingClientRect() : { left: 64, right: window.innerWidth - 280, width: window.innerWidth - 344 };
      if (isStrip) {
        const cx = Math.round((cRect.left + cRect.right) * 0.5);
        UI.quadWrap.style.left = clamp(cx, 220, window.innerWidth - 220) + 'px';
        UI.quadWrap.style.top = 'auto';
        UI.quadWrap.style.right = 'auto';
        UI.quadWrap.style.bottom = '58px';
        UI.quadWrap.style.transform = 'translateX(-50%)';
      } else {
        UI.quadWrap.style.left = 'auto';
        UI.quadWrap.style.top = 'auto';
        UI.quadWrap.style.right = Math.max(16, Math.round(window.innerWidth - cRect.right + 14)) + 'px';
        UI.quadWrap.style.bottom = '58px';
        UI.quadWrap.style.transform = 'none';
      }
    }

    if (grid) {
      grid.style.gridTemplateColumns = soloMode ? '1fr' : (isStrip ? 'repeat(4,1fr)' : 'repeat(2,1fr)');
    }
    const cW = mc.upperCanvasEl ? mc.upperCanvasEl.getBoundingClientRect().width : (window.innerWidth - 360);
    const stripSize = clamp(Math.floor((cW - 60) / 4), 76, 102);

    for (let i = 0; i < 4; i++) {
      const box = UI.quadBoxes[i], cv = UI.quadCvs[i], item = pts[i];
      if (!box || !cv) continue;
      const show = soloMode ? (i === S.quadSolo) : !!item;
      box.style.display = show ? 'block' : 'none';
      if (!show || !item) continue;
      const size = soloMode ? 224 : (isStrip ? stripSize : 108);
      box.style.width = size + 'px';
      box.style.height = size + 'px';
      const badge = quadSideBadge(item.lbl);
      box.style.borderColor = soloMode ? '#16a34a' : (badge ? (badge.ok ? '#86efac' : '#fcd34d') : '#d6d9de');
      setQuadTagHtml(UI.quadTags && UI.quadTags[i], item.lbl, badge);
      const scale = size / spanScene;
      if (cv.width !== Math.round(size * dpr)) cv.width = cv.height = Math.round(size * dpr);
      const ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawMagnifiedScene(ctx, size, item.pt, scale, drawList);
      drawOpticalReticle(ctx, size, scale, unit, 'rgba(22,163,74,.95)');
    }
  }
  function drawCursorLoupe(clientX, clientY, scenePt, pinColor, snapped, fineMode) {
    ensureLoupe();
    const wrap = UI.loupeWrap, cv = UI.loupeCv, tag = UI.loupeTag;
    const size = 152, dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(size * dpr)) { cv.width = cv.height = Math.round(size * dpr); }
    wrap.style.width = wrap.style.height = size + 'px';
    cv.style.width = cv.style.height = size + 'px';
    // Position cleanly offset top-right of cursor (flip if near edge)
    let lx = clientX + 26, ly = clientY - size - 20;
    if (lx + size > window.innerWidth - 10) lx = clientX - size - 26;
    if (ly < 10) ly = clientY + 28;
    wrap.style.left = Math.round(lx) + 'px';
    wrap.style.top = Math.round(ly) + 'px';
    const ringCol = snapped ? (snapped.kind === 'edge' ? '#0284c7' : '#16a34a') : (fineMode ? '#d97706' : 'rgba(15,23,42,.18)');
    wrap.style.borderColor = '#ffffff';
    wrap.style.boxShadow = `0 0 0 ${snapped || fineMode ? 2 : 1}px ${ringCol},0 10px 26px rgba(15,23,42,.18)`;
    wrap.style.display = 'block';
    tag.textContent = snapped
      ? (snapped.kind === 'edge' ? (snapped.parallel ? '已吸直边 · 平行' : '已吸材料直边') : '已吸材料角点')
      : (S.mode === 'place' ? '调整锚点' : (fineMode ? '10× 慢速精调' : '7× 拖放镜'));
    if (snapped) {
      tag.style.background = snapped.kind === 'edge' ? 'rgba(240,249,255,.95)' : 'rgba(240,253,244,.95)';
      tag.style.color = snapped.kind === 'edge' ? '#0369a1' : '#15803d';
      tag.style.borderColor = snapped.kind === 'edge' ? '#7dd3fc' : '#86efac';
    } else if (fineMode) {
      tag.style.background = 'rgba(255,251,235,.95)';
      tag.style.color = '#b45309';
      tag.style.borderColor = '#fcd34d';
    } else {
      tag.style.background = 'rgba(255,255,255,.92)';
      tag.style.color = '#1f2329';
      tag.style.borderColor = 'rgba(15,23,42,.10)';
    }

    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(0, 0, size, size);

    const unit = getPxPerMm();
    const spanScene = Math.max(8, unit * (fineMode ? 5.5 : 9.0)); // 5.5mm in fine mode (~10x crisp zoom!)
    const scale = size / spanScene;

    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.scale(scale, scale);
    ctx.translate(-scenePt.x, -scenePt.y);

    // 1. Camera background full-res
    const bg = findBgImage();
    if (bg && bg.calcTransformMatrix && bitmap(bg)) {
      const m = bg.calcTransformMatrix();
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      drawObjBitmap(ctx, bg, -bg.width / 2, -bg.height / 2, bg.width, bg.height);
      ctx.restore();
    }
    // 2. Design artwork semi-transparent
    ctx.save();
    ctx.globalAlpha = S.blink ? 0.04 : 0.55;
    for (const o of S.targets) {
      if (!o || !o.visible || !o.calcTransformMatrix || !bitmap(o)) continue;
      const m = o.calcTransformMatrix();
      ctx.save();
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      drawObjBitmap(ctx, o, -o.width / 2, -o.height / 2, o.width, o.height);
      ctx.restore();
    }
    ctx.restore();
    if (S.outline) {
      for (const o of S.targets) {
        const sil = getSilhouetteInfo(o);
        if (!sil || !sil.outlineCanvas || !o.calcTransformMatrix) continue;
        const m = o.calcTransformMatrix();
        ctx.save();
        ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
        ctx.drawImage(sil.outlineCanvas, -o.width / 2, -o.height / 2, o.width, o.height);
        ctx.restore();
      }
    }
    // 外框虚线参考：当钉子落在透明底图外接盒角/边上时，放大镜里同步画出图框虚线，避免只看到一片空白虚空！
    if (S.pinPreset !== 'shape' && !S.centerMat) {
      const frL = getTargetsFrame(S.targets);
      if (frL && frL.isMulti) {
        ctx.save();
        ctx.transform(frL.matrix[0], frL.matrix[1], frL.matrix[2], frL.matrix[3], frL.matrix[4], frL.matrix[5]);
        ctx.strokeStyle = 'rgba(34,197,94,0.88)';
        ctx.lineWidth = 1.4 / scale;
        ctx.setLineDash([5 / scale, 3 / scale]);
        ctx.strokeRect(-frL.hw, -frL.hh, frL.ws, frL.hs);
        ctx.restore();
      } else {
        for (const o of S.targets) {
          if (!o || !o.calcTransformMatrix) continue;
          const m = o.calcTransformMatrix();
          ctx.save();
          ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
          const sObj = Math.max(1e-4, Math.hypot(m[0], m[1]));
          ctx.strokeStyle = 'rgba(34,197,94,0.85)';
          ctx.lineWidth = 1.4 / (scale * sObj);
          ctx.setLineDash([5 / (scale * sObj), 3 / (scale * sObj)]);
          ctx.strokeRect(-o.width / 2, -o.height / 2, o.width, o.height);
          ctx.restore();
        }
      }
    }

    // 3. Draw detected straight material edges & intersection corners (step edges crisp cyan, weak/ridge subtle gray)!
    for (const e of snapEdges) {
      const isHit = !!(snapped && snapped.kind === 'edge' && snapped.edge === e);
      const isRidge = e.kind === 'ridge';
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(e.x1, e.y1);
      ctx.lineTo(e.x2, e.y2);
      ctx.strokeStyle = isHit ? '#06b6d4' : (isRidge ? 'rgba(148,163,184,0.38)' : 'rgba(6,182,212,0.68)');
      ctx.lineWidth = (isHit ? 2.4 : (isRidge ? 1.0 : 1.5)) / scale;
      if (!isHit) ctx.setLineDash([4 / scale, 3 / scale]);
      ctx.stroke();
      ctx.restore();
    }
    for (const c of snapCorners) {
      ctx.beginPath();
      ctx.arc(c.sx, c.sy, 3.5 / scale, 0, Math.PI * 2);
      ctx.fillStyle = '#22c55e';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2 / scale;
      ctx.stroke();
    }
    ctx.restore();

    // Optical Reticle with 0.5mm ticks inside cursor drag loupe too!
    drawOpticalReticle(ctx, size, scale, unit, snapped ? '#22c55e' : pinColor);
    ctx.strokeStyle = snapped ? '#22c55e' : pinColor;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 3.2, 0, Math.PI * 2);
    ctx.stroke();
  }

  /* ---- Interactive DOM Overlay for Draggable Pins (Never Intercepts Canvas Pan/Zoom!) ---- */
  function ensureOverlay() {
    if (UI.overlay && UI.overlay.isConnected) return;
    const ov = UI.overlay = document.createElement('div');
    ov.id = 'em-snap-pins-overlay';
    ov.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483001;overflow:hidden';
    document.body.appendChild(ov);
  }
  function queueOverlay() {
    if (!S.open || !S.pins.length) return;
    if (overlayRaf) return;
    overlayRaf = requestAnimationFrame(() => { overlayRaf = 0; renderOverlay(); });
  }
  function renderOverlay() {
    if (!S.open || !mc || !editPage()) {
      if (UI.overlay) UI.overlay.innerHTML = '';
      hideQuadLoupe();
      renderWatchCallouts();
      return;
    }
    renderQuadLoupe();
    renderWatchCallouts();
    if (S.pins.length < 2) {
      if (UI.overlay) UI.overlay.innerHTML = '';
      return;
    }
    // 防幽灵钉：如果目标图案被用户按 Delete 删除，自动清掉残留在空画布上的大头针
    const liveObjs = new Set(objects());
    if (S.targets.length && !S.targets.some(o => liveObjs.has(o))) {
      clearPins();
      return;
    }
    ensureOverlay();
    const ov = UI.overlay;
    const coords = S.pins.map(p => sceneToClient({ x: p.sx, y: p.sy }));

    if (ov.querySelectorAll('[data-pin-idx]').length !== S.pins.length) {
      ov.innerHTML = '<svg style="position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none">' +
        '<polygon class="sp-mat-poly" fill="rgba(217,119,6,0.04)" stroke="#d97706" stroke-opacity="0.65" stroke-width="1.2" stroke-dasharray="5 4"/>' +
        '<circle class="sp-orbit-ring" fill="none" stroke="#2563eb" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="3 4"/>' +
        '<path class="sp-mat-cross" fill="none" stroke="#d97706" stroke-opacity="0.6" stroke-width="1"/>' +
        '<line class="sp-snap-edge-bg" stroke="rgba(255,255,255,0.9)" stroke-width="4.2" stroke-linecap="round" visibility="hidden"/>' +
        '<line class="sp-snap-edge" stroke="#06b6d4" stroke-width="2" stroke-linecap="round" visibility="hidden"/>' +
        '<circle class="sp-snap-dot" r="5.5" fill="none" stroke="#16a34a" stroke-width="2.2" visibility="hidden"/>' +
        '<polygon class="sp-pin-poly-bg" fill="none" stroke="rgba(255,255,255,0.72)" stroke-width="2" stroke-dasharray="4 4"/>' +
        '<polygon class="sp-pin-poly" fill="none" stroke="rgba(24,24,27,0.38)" stroke-width="1" stroke-dasharray="4 4"/></svg>';
      S.pins.forEach((pin, idx) => {
        const el = document.createElement('div');
        el.dataset.pinIdx = String(idx);
        // 极简 Studio 风格空心光学锚环：视觉直径 13px 零遮挡（34×34 隐形热区 + 编号徽标也可直接抓取，杜绝点穿透到画布误拖整图！）
        el.style.cssText = 'position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;' +
          'pointer-events:auto;cursor:grab;user-select:none;touch-action:none;transition:transform .08s';
        el.innerHTML =
          '<svg width="34" height="34" viewBox="0 0 28 28" style="display:block;overflow:visible;pointer-events:none">' +
          '<circle class="sp-act-halo" cx="14" cy="14" r="9.5" fill="none" stroke-width="1.5" stroke-opacity="0"/>' +
          '<circle cx="14" cy="14" r="5.5" fill="none" stroke="rgba(255,255,255,0.96)" stroke-width="3.2"/>' +
          '<circle class="sp-ring" cx="14" cy="14" r="5.5" fill="none" stroke-width="1.6"/>' +
          '<circle class="sp-dot-c" cx="14" cy="14" r="1.15"/></svg>' +
          '<span class="sp-pin-tag" style="position:absolute;left:17px;top:17px;transform:translate(-50%,-50%);min-width:15px;height:15px;padding:0 3px;border-radius:999px;' +
          'background:rgba(255,255,255,0.96);color:#1f2329;font:700 9.5px/13px \'Mont For Anker\',\'Microsoft YaHei\',sans-serif;text-align:center;' +
          'border:1px solid #16a34a;box-shadow:0 1px 4px rgba(15,23,42,.16);pointer-events:auto;cursor:grab;box-sizing:border-box"></span>';
        el.title = idx === 0
          ? (S.centerMat ? '⊕ 中心锚点：锁死在材料正中（拖动可微调中心）' : '1号锚点：2点模式平移钉死；3点模式②③不动单独拉齐①')
          : idx === 1
            ? (S.centerMat ? '↻ 绕心调柄：中心纹丝不动，拖动绕中心丝滑旋转与等比缩放（按Shift慢调）' : '2号牵引点：2点模式绕①旋转缩放；3点模式①③不动单独拉齐②')
            : '3号仿射点：①②两点纹丝不动，单独拉齐第3角消除露白或出边';
        // 同时截断 mousedown/click 防止穿透到底层 Fabric 选框触发整图移动！
        const stopLeak = (ev) => { ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); };
        el.addEventListener('mousedown', stopLeak);
        el.addEventListener('click', stopLeak);
        el.addEventListener('pointerdown', (ev) => onPinDown(ev, idx, el));
        ov.appendChild(el);
      });
    }
    // 红青双色叠影层（全图实时合焦：底材=青色、图案=红色，歪则红青双边、对准则中性灰，零浮窗遮挡！）
    let anaCv = ov.querySelector('#em-snap-anaglyph-cv');
    const ovFrame = getTargetsFrame(S.targets);
    if (S.anaglyph) {
      const bg = findBgImage();
      const r = mc.upperCanvasEl && mc.upperCanvasEl.getBoundingClientRect();
      if (bg && ovFrame && r && r.width && r.height && bg.calcTransformMatrix && bitmap(bg)) {
        const mo = ovFrame.matrix;
        const hw = ovFrame.hw, hh = ovFrame.hh;
        const corners = [
          sceneToClient(project(mo, { x: -hw, y: -hh })),
          sceneToClient(project(mo, { x: hw, y: -hh })),
          sceneToClient(project(mo, { x: -hw, y: hh })),
          sceneToClient(project(mo, { x: hw, y: hh })),
        ];
        const padPx = 22;
        const x0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c.x)) - padPx));
        const y0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c.y)) - padPx));
        const x1 = Math.min(window.innerWidth, Math.ceil(Math.max(...corners.map(c => c.x)) + padPx));
        const y1 = Math.min(window.innerHeight, Math.ceil(Math.max(...corners.map(c => c.y)) + padPx));
        const bw = x1 - x0, bh = y1 - y0;
        if (bw >= 16 && bh >= 16) {
          if (!anaCv) {
            anaCv = document.createElement('canvas');
            anaCv.id = 'em-snap-anaglyph-cv';
            anaCv.style.cssText = 'position:fixed;pointer-events:none;border-radius:4px;box-shadow:0 0 0 1px rgba(244,63,94,.45)';
            ov.insertBefore(anaCv, ov.firstChild);
          }
          const k = Math.min(1, 440 / Math.max(bw, bh));
          const pw = Math.max(16, Math.round(bw * k)), ph = Math.max(16, Math.round(bh * k));
          anaCv.style.left = x0 + 'px'; anaCv.style.top = y0 + 'px';
          anaCv.style.width = bw + 'px'; anaCv.style.height = bh + 'px';
          if (anaCv.width !== pw || anaCv.height !== ph) { anaCv.width = pw; anaCv.height = ph; }

          const vt = mc.viewportTransform || [1, 0, 0, 1, 0, 0];
          const sx = r.width / (mc.width || r.width), sy = r.height / (mc.height || r.height);
          const drawInPatch = (ctx, obj) => {
            const mObj = obj.calcTransformMatrix();
            ctx.save();
            ctx.scale(k, k);
            ctx.translate(r.left - x0, r.top - y0);
            ctx.scale(sx, sy);
            ctx.transform(vt[0], vt[1], vt[2], vt[3], vt[4], vt[5]);
            ctx.transform(mObj[0], mObj[1], mObj[2], mObj[3], mObj[4], mObj[5]);
            drawObjBitmap(ctx, obj, -obj.width / 2, -obj.height / 2, obj.width, obj.height);
            ctx.restore();
          };

          const bgBuf = UI._anaBg || (UI._anaBg = document.createElement('canvas'));
          const fgBuf = UI._anaFg || (UI._anaFg = document.createElement('canvas'));
          if (bgBuf.width !== pw || bgBuf.height !== ph) { bgBuf.width = pw; bgBuf.height = ph; }
          if (fgBuf.width !== pw || fgBuf.height !== ph) { fgBuf.width = pw; fgBuf.height = ph; }
          const bCtx = bgBuf.getContext('2d', { willReadFrequently: true });
          const fCtx = fgBuf.getContext('2d', { willReadFrequently: true });
          bCtx.clearRect(0, 0, pw, ph);
          fCtx.clearRect(0, 0, pw, ph);
          drawInPatch(bCtx, bg);
          for (const o of S.targets) if (o && o.visible && o.calcTransformMatrix && bitmap(o)) drawInPatch(fCtx, o);

          try {
            const bd = bCtx.getImageData(0, 0, pw, ph).data;
            const fd = fCtx.getImageData(0, 0, pw, ph).data;
            let sumB = 0, sumF = 0, cnt = 0;
            for (let i = 0; i < fd.length; i += 16) {
              if (fd[i + 3] > 64) {
                sumB += 0.299 * bd[i] + 0.587 * bd[i + 1] + 0.114 * bd[i + 2];
                sumF += 0.299 * fd[i] + 0.587 * fd[i + 1] + 0.114 * fd[i + 2];
                cnt++;
              }
            }
            const gain = cnt > 8 ? clamp((sumB / cnt) / Math.max(12, sumF / cnt), 0.45, 1.35) : 1;
            const aCtx = anaCv.getContext('2d');
            const out = aCtx.createImageData(pw, ph);
            const od = out.data;
            for (let i = 0; i < fd.length; i += 4) {
              const bgG = 0.299 * bd[i] + 0.587 * bd[i + 1] + 0.114 * bd[i + 2];
              const a = fd[i + 3] / 255;
              if (a < 0.02) {
                od[i] = od[i + 1] = od[i + 2] = bgG; od[i + 3] = 235;
              } else {
                const fgG = clamp((0.299 * fd[i] + 0.587 * fd[i + 1] + 0.114 * fd[i + 2]) * gain, 0, 255);
                const diff = (fgG - bgG) * 1.45;
                // 红通道=图案、青通道(G+B)=底材：错位立刻冒红青双边，严丝合缝变中性灰！
                od[i] = clamp(bgG + diff * a, 0, 255);
                od[i + 1] = clamp(bgG - diff * 0.45 * a, 0, 255);
                od[i + 2] = clamp(bgG - diff * 0.45 * a, 0, 255);
                od[i + 3] = 245;
              }
            }
            aCtx.putImageData(out, 0, 0);
          } catch (_) {}
        }
      }
    } else if (anaCv) {
      anaCv.remove();
    }

    // 异形轮廓线实时叠加层 + 右键盯梢十字靶点
    let outCv = ov.querySelector('#em-snap-outline-cv');
    if (S.outline) {
      if (!outCv) {
        outCv = document.createElement('canvas');
        outCv.id = 'em-snap-outline-cv';
        outCv.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none';
        ov.insertBefore(outCv, ov.firstChild);
      }
      const dpr = window.devicePixelRatio || 1;
      const cw = Math.round(window.innerWidth * dpr), ch = Math.round(window.innerHeight * dpr);
      if (outCv.width !== cw || outCv.height !== ch) { outCv.width = cw; outCv.height = ch; }
      const octx = outCv.getContext('2d');
      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      octx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      const r = mc.upperCanvasEl && mc.upperCanvasEl.getBoundingClientRect();
      if (r && r.width && r.height) {
        const vt = mc.viewportTransform || [1, 0, 0, 1, 0, 0];
        const sx = r.width / (mc.width || r.width), sy = r.height / (mc.height || r.height);
        for (const o of S.targets) {
          const sil = getSilhouetteInfo(o);
          if (!sil || !sil.outlineCanvas || !o.calcTransformMatrix) continue;
          const mo = o.calcTransformMatrix();
          octx.save();
          octx.translate(r.left, r.top);
          octx.scale(sx, sy);
          octx.transform(vt[0], vt[1], vt[2], vt[3], vt[4], vt[5]);
          octx.transform(mo[0], mo[1], mo[2], mo[3], mo[4], mo[5]);
          octx.drawImage(sil.outlineCanvas, -o.width / 2, -o.height / 2, o.width, o.height);
          octx.restore();
        }
      }
    } else if (outCv) {
      outCv.remove();
    }

    // 仅在主动拖拽锚点时才显示旋转/仿射参考虚线，静置时 0 线条穿过人物画面！
    const showGuideLine = !!dragPin;
    const ptsStr = showGuideLine ? coords.map(c => c.x.toFixed(1) + ',' + c.y.toFixed(1)).join(' ') : '';
    const polyBg = ov.querySelector('.sp-pin-poly-bg');
    if (polyBg) polyBg.setAttribute('points', ptsStr);
    const poly = ov.querySelector('.sp-pin-poly');
    if (poly) poly.setAttribute('points', ptsStr);
    const matPoly = ov.querySelector('.sp-mat-poly');
    const orbRing = ov.querySelector('.sp-orbit-ring');
    const matCross = ov.querySelector('.sp-mat-cross');
    if (matPoly) matPoly.setAttribute('points', '');
    if (S.centerMat && coords.length >= 2) {
      const c0 = coords[0], c1 = coords[1];
      if (orbRing) {
        orbRing.setAttribute('cx', c0.x.toFixed(1));
        orbRing.setAttribute('cy', c0.y.toFixed(1));
        orbRing.setAttribute('r', Math.hypot(c1.x - c0.x, c1.y - c0.y).toFixed(1));
      }
      if (matCross) {
        const mcCli = sceneToClient({ x: S.centerMat.cx, y: S.centerMat.cy });
        const arm = 22;
        matCross.setAttribute('d', `M${(mcCli.x - arm).toFixed(1)},${mcCli.y.toFixed(1)} H${(mcCli.x + arm).toFixed(1)} M${mcCli.x.toFixed(1)},${(mcCli.y - arm).toFixed(1)} V${(mcCli.y + arm).toFixed(1)}`);
      }
    } else {
      if (orbRing) orbRing.setAttribute('r', '0');
      if (matCross) matCross.setAttribute('d', '');
    }

    const artCtrCli = ovFrame
      ? sceneToClient(ovFrame.center)
      : (coords.length >= 2 ? { x: 0.5 * (coords[0].x + coords[1].x), y: 0.5 * (coords[0].y + coords[1].y) } : null);

    S.pins.forEach((pin, idx) => {
      const el = ov.querySelector('[data-pin-idx="' + idx + '"]');
      if (!el) return;
      const active = S.activePin === idx;
      el.style.left = coords[idx].x.toFixed(1) + 'px';
      el.style.top = coords[idx].y.toFixed(1) + 'px';
      el.style.transform = dragPin && dragPin.idx === idx ? 'scale(1.12)' : 'scale(1)';
      const ring = el.querySelector('.sp-ring');
      const dotC = el.querySelector('.sp-dot-c');
      const halo = el.querySelector('.sp-act-halo');
      const tag = el.querySelector('.sp-pin-tag');
      if (ring) ring.setAttribute('stroke', pin.color);
      if (dotC) dotC.setAttribute('fill', pin.color);
      if (halo) {
        halo.setAttribute('stroke', pin.color);
        halo.setAttribute('stroke-opacity', active ? '0.38' : '0');
      }
      if (tag) {
        // 自动将微小编号胶囊沿图案外法线推出 14px，绝不压住画面主体与角点像素！
        let ox = 11, oy = -11;
        if (artCtrCli) {
          const dx = coords[idx].x - artCtrCli.x, dy = coords[idx].y - artCtrCli.y;
          const d = Math.hypot(dx, dy);
          if (d > 6) { ox = (dx / d) * 14.5; oy = (dy / d) * 14.5; }
        }
        tag.style.left = (17 + ox).toFixed(1) + 'px';
        tag.style.top = (17 + oy).toFixed(1) + 'px';
        tag.textContent = pin.badge || String(idx + 1);
        tag.style.background = active ? pin.color : 'rgba(255,255,255,0.96)';
        tag.style.color = active ? '#ffffff' : pin.color;
        tag.style.borderColor = active ? '#ffffff' : pin.color;
      }
    });

    // 主画布实时磁吸高亮导引线 & 锁点光环（拖锚点或拖整图吸到底材边/角时肉眼秒见！）
    const sEdgeBg = ov.querySelector('.sp-snap-edge-bg');
    const sEdge = ov.querySelector('.sp-snap-edge');
    const sDot = ov.querySelector('.sp-snap-dot');
    if (sEdge && sEdgeBg && sDot) {
      if (liveSnapVis && liveSnapVis.kind === 'edge' && liveSnapVis.edge) {
        const p1 = sceneToClient({ x: liveSnapVis.edge.x1, y: liveSnapVis.edge.y1 });
        const p2 = sceneToClient({ x: liveSnapVis.edge.x2, y: liveSnapVis.edge.y2 });
        const sp = sceneToClient({ x: liveSnapVis.sx, y: liveSnapVis.sy });
        for (const ln of [sEdgeBg, sEdge]) {
          ln.setAttribute('x1', p1.x.toFixed(1)); ln.setAttribute('y1', p1.y.toFixed(1));
          ln.setAttribute('x2', p2.x.toFixed(1)); ln.setAttribute('y2', p2.y.toFixed(1));
          ln.setAttribute('visibility', 'visible');
        }
        sEdge.setAttribute('stroke', liveSnapVis.parallel ? '#16a34a' : '#06b6d4');
        sDot.setAttribute('cx', sp.x.toFixed(1)); sDot.setAttribute('cy', sp.y.toFixed(1));
        sDot.setAttribute('stroke', liveSnapVis.parallel ? '#16a34a' : '#06b6d4');
        sDot.setAttribute('visibility', 'visible');
      } else if (liveSnapVis && liveSnapVis.kind === 'corner') {
        const sp = sceneToClient({ x: liveSnapVis.sx, y: liveSnapVis.sy });
        sEdgeBg.setAttribute('visibility', 'hidden');
        sEdge.setAttribute('visibility', 'hidden');
        sDot.setAttribute('cx', sp.x.toFixed(1)); sDot.setAttribute('cy', sp.y.toFixed(1));
        sDot.setAttribute('stroke', '#16a34a');
        sDot.setAttribute('visibility', 'visible');
      } else {
        sEdgeBg.setAttribute('visibility', 'hidden');
        sEdge.setAttribute('visibility', 'hidden');
        sDot.setAttribute('visibility', 'hidden');
      }
    }

    // 画布外侧 Studio 浅色毛玻璃标尺胶囊（仅在矩形自洽模式显出；多边形/圆形轮廓模式绝不往虚空贴 4 边胶囊！）
    let bWrap = ov.querySelector('#em-snap-edge-badges');
    if (S.showHudBadges && !dragPin && S.metrics && S.metrics.hasEdges && S.metrics.mode !== 'contour' && S.metrics.allowAutoCal !== false && ovFrame) {
      if (!bWrap) {
        bWrap = document.createElement('div');
        bWrap.id = 'em-snap-edge-badges';
        bWrap.style.cssText = 'position:fixed;inset:0;pointer-events:none';
        ov.appendChild(bWrap);
      }
      const m0 = ovFrame.matrix;
      const vis = getVisualSideMap(ovFrame);
      const pRect = (UI.panelCtrl && UI.panelCtrl.panel && UI.panelCtrl.panel.getBoundingClientRect()) || null;
      const gStat = computeGlobalAngle(S.metrics.sides);
      const gAng = Number.isFinite(S.metrics.globalAngleDeg) ? S.metrics.globalAngleDeg : (gStat.globalAngleDeg || 0);
      const globalOff = Math.abs(gAng) >= 0.05;
      let html = '';
      for (const sk of ['top', 'bottom', 'left', 'right']) {
        const entry = vis.byScreen[sk];
        const s = entry && S.metrics.sides && S.metrics.sides[entry.localKey];
        if (!s) continue;
        const cl = sceneToClient(project(m0, entry.loc));
        // 永远沿当前旋转后的外法线向外推开，绝不盖住图案主体！
        const gx = cl.x + entry.ux * 40, gy = cl.y + entry.uy * 20;
        // 与悬浮对齐面板碰撞时自动隐去（面板内已有同一边数据，避免半截裁切违和）
        if (pRect && pRect.width > 10 && gx + 48 > pRect.left - 4 && gx - 48 < pRect.right + 4 && gy + 13 > pRect.top - 4 && gy - 13 < pRect.bottom + 4) {
          continue;
        }
        const g = s.gapMm;
        const absG = Math.abs(g);
        const showEdgeTilt = (globalOff && S.metrics.worstAngleSideKey === entry.localKey && Math.abs(s.angle || 0) >= 0.06) || Math.abs(s.angle || 0) >= 0.35;
        const over = g < -0.35;
        const bleed = g < -0.03 && g >= -0.35;
        const flush = absG <= 0.03 && !globalOff;
        const nearGap = g > 0.03 && g <= 0.35;
        const fmt = (v) => (Math.abs(v) < 1.0 ? Math.abs(v).toFixed(2) : Math.abs(v).toFixed(1));
        const dotC = over ? '#dc2626' : (showEdgeTilt ? '#d97706' : (bleed ? '#0284c7' : (flush ? '#16a34a' : (nearGap ? '#d97706' : '#94a3b8'))));
        const bdrC = over ? 'rgba(220,38,38,.32)' : (showEdgeTilt || nearGap ? 'rgba(217,119,6,.32)' : (bleed ? 'rgba(2,132,199,.30)' : (flush ? 'rgba(22,163,74,.32)' : 'rgba(15,23,42,.10)')));
        const gapTxt = over ? ('超' + fmt(g)) : (bleed ? ('出血' + fmt(g)) : (absG <= 0.03 ? '齐平' : (fmt(g) + 'mm')));
        const angTxt = showEdgeTilt ? (' · 歪' + (s.angle > 0 ? '+' : '') + s.angle.toFixed(2) + '°') : '';
        html += `<div style="position:fixed;left:${gx.toFixed(1)}px;top:${gy.toFixed(1)}px;transform:translate(-50%,-50%);display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.94);backdrop-filter:blur(8px);border:1px solid ${bdrC};color:#1f2329;font:500 10.5px/1.35 'Mont For Anker','Microsoft YaHei',sans-serif;white-space:nowrap;box-shadow:0 2px 8px rgba(15,23,42,.10)"><i style="width:6px;height:6px;border-radius:50%;background:${dotC};flex:none"></i><span>${entry.ch} ${gapTxt}${angTxt}</span></div>`;
      }
      bWrap.innerHTML = html;
    } else if (bWrap) {
      bWrap.remove();
    }
  }

  function onPinDown(ev, idx, el) {
    if (ev.button !== 0 || !mc) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    if (!S.pins[idx]) return;
    // 若残留旧 dragPin（如切窗失焦），先干净收尾防止双监听打架
    if (dragPin && typeof dragPin.abort === 'function') dragPin.abort();
    if (S.autoBlink && S.blink) { S.blink = false; applyDisplayOpacity(); }
    S.activePin = idx;
    const live = new Set(objects());
    const targets = S.targets.filter(o => live.has(o) && isDesignObject(o));
    if (targets.length) pushUndo(targets);

    // 立即清空上一次拖动的陈旧磁吸角点/直边，防止刚起手 1~2 帧瞬移吸回另一颗钉子的旧角点！
    ++snapReqSeq;
    snapCorners = [];
    snapEdges = [];
    lastSnapLock = null;
    liveSnapVis = null;
    pendingSnapPt = null;

    const startPinPt = { x: S.pins[idx].sx, y: S.pins[idx].sy };
    // 基线快照：2点模式下每帧从起手基线绝对计算变换，彻底消除200帧累积漂移与吸合回弹抖动！
    const baseTargets = targets.map(o => ({
      obj: o,
      cx: o.getCenterPoint ? o.getCenterPoint().x : (o.left || 0),
      cy: o.getCenterPoint ? o.getCenterPoint().y : (o.top || 0),
      scaleX: o.scaleX || 1,
      scaleY: o.scaleY || 1,
      angle: o.angle || 0,
    }));
    const basePins = S.pins.map(p => ({ sx: p.sx, sy: p.sy }));
    const baseGroupAngle = S.groupAngleRad || 0;

    // 独立虚拟指针 rawX/rawY：永远 1:1 跟随真实手位，彻底根除「把磁吸跳变反复叠加回手位」导致的黏死/乱飞！
    const state = {
      idx, el, pointerId: ev.pointerId, lastQuery: 0,
      lastCx: ev.clientX, lastCy: ev.clientY,
      rawX: startPinPt.x, rawY: startPinPt.y,
      baseTargets, basePins, baseGroupAngle,
      abort: null,
    };
    dragPin = state;
    el.style.cursor = 'grabbing';
    try { el.setPointerCapture(ev.pointerId); } catch (_) {}

    queryCornerSnap(startPinPt);
    drawCursorLoupe(ev.clientX, ev.clientY, startPinPt, S.pins[idx].color, false, S.slowDrag || ev.shiftKey);
    syncUI();

    const applyFromBase2Pin = (useX, useY, snapped) => {
      const otherIdx = idx === 0 ? 1 : 0;
      const b0 = state.basePins[0], b1 = state.basePins[1];
      if (!b0 || !b1 || !state.baseTargets.length) return false;
      const restoreTo = (srcA, dstA, dRad, k) => {
        const cos = Math.cos(dRad), sin = Math.sin(dRad);
        const dDeg = dRad / DEG;
        ensureWorldTargets();
        if (state.baseTargets.length > 1) S.groupAngleRad = state.baseGroupAngle + dRad;
        for (const bt of state.baseTargets) {
          const o = bt.obj;
          const vx = bt.cx - srcA.x, vy = bt.cy - srcA.y;
          const nx = dstA.x + (vx * cos - vy * sin) * k;
          const ny = dstA.y + (vx * sin + vy * cos) * k;
          o.set({
            scaleX: bt.scaleX * k,
            scaleY: bt.scaleY * k,
            angle: (bt.angle + dDeg) % 360,
          });
          if (o.setPositionByOrigin) o.setPositionByOrigin({ x: nx, y: ny }, 'center', 'center');
          else o.set({ originX: 'center', originY: 'center', left: nx, top: ny });
          o.setCoords();
        }
        redraw();
      };
      if (idx === 0) {
        const dx = useX - b0.sx, dy = useY - b0.sy;
        restoreTo({ x: b0.sx, y: b0.sy }, { x: useX, y: useY }, 0, 1);
        S.pins[0].sx = useX; S.pins[0].sy = useY;
        S.pins[1].sx = b1.sx + dx; S.pins[1].sy = b1.sy + dy;
        if (S.centerMat) { S.centerMat.cx = useX; S.centerMat.cy = useY; }
        renderOverlay();
        return true;
      }
      // idx === 1: Pin ① 100% 锁死不动，整图绕 b0 丝滑等比缩放与旋转
      const v0x = b1.sx - b0.sx, v0y = b1.sy - b0.sy;
      const len0 = Math.hypot(v0x, v0y);
      if (len0 < 2) return true;
      S.pins[otherIdx].sx = b0.sx; S.pins[otherIdx].sy = b0.sy;
      const lockAng = !!S.lockAngle;
      const ed = snapped && snapped.kind === 'edge' && snapped.edge;
      if (lockAng && !S.lockScale) {
        const ux = v0x / len0, uy = v0y / len0;
        let lenNew = (useX - b0.sx) * ux + (useY - b0.sy) * uy;
        if (ed) {
          const ex = ed.x2 - ed.x1, ey = ed.y2 - ed.y1;
          const denom = ux * ey - uy * ex;
          if (Math.abs(denom) > 1e-4) {
            const tRay = ((ed.x1 - b0.sx) * ey - (ed.y1 - b0.sy) * ex) / denom;
            if (tRay > 4 && Math.abs(tRay - lenNew) <= 22) lenNew = tRay;
          }
        }
        if (lenNew < 4) return true;
        const k = clamp(lenNew / len0, 0.05, 20);
        restoreTo({ x: b0.sx, y: b0.sy }, { x: b0.sx, y: b0.sy }, 0, k);
        S.pins[1].sx = b0.sx + ux * len0 * k;
        S.pins[1].sy = b0.sy + uy * len0 * k;
        renderOverlay();
        return true;
      }
      const vNx = useX - b0.sx, vNy = useY - b0.sy;
      const lenN = Math.hypot(vNx, vNy);
      if (lenN < 2) return true;
      const ang0 = Math.atan2(v0y, v0x), angN = Math.atan2(vNy, vNx);
      let dAng = angN - ang0;
      while (dAng > Math.PI) dAng -= 2 * Math.PI;
      while (dAng < -Math.PI) dAng += 2 * Math.PI;
      const k = S.lockScale ? 1 : clamp(lenN / len0, 0.05, 20);
      restoreTo({ x: b0.sx, y: b0.sy }, { x: b0.sx, y: b0.sy }, dAng, k);
      if (S.lockScale) {
        S.pins[1].sx = b0.sx + Math.cos(angN) * len0;
        S.pins[1].sy = b0.sy + Math.sin(angN) * len0;
      } else {
        S.pins[1].sx = useX; S.pins[1].sy = useY;
      }
      renderOverlay();
      return true;
    };

    const onMove = (me) => {
      if (dragPin !== state || me.pointerId !== state.pointerId) return;
      me.preventDefault();
      const fine = S.slowDrag || me.shiftKey;
      const gain = fine ? (1 / 6) : 1;
      const pPrev = clientToScene(state.lastCx, state.lastCy);
      const pCurr = clientToScene(me.clientX, me.clientY);
      state.lastCx = me.clientX; state.lastCy = me.clientY;
      // 始终累加到独立虚拟指针 rawX/rawY，绝不把上帧磁吸跳变叠加进手位！
      state.rawX += (pCurr.x - pPrev.x) * gain;
      state.rawY += (pCurr.y - pPrev.y) * gain;
      const candPt = { x: state.rawX, y: state.rawY };
      const now = performance.now();
      if (S.magnet && now - state.lastQuery > 60) {
        state.lastQuery = now;
        queryCornerSnap(candPt);
      }
      const suppressSnap = !!(me.ctrlKey || me.metaKey || me.altKey || fine);
      const snapped = nearestSnap(candPt, suppressSnap);
      const useX = snapped ? snapped.sx : candPt.x;
      const useY = snapped ? snapped.sy : candPt.y;
      ++transformRev;
      if (S.mode === 'align' && S.pins.length === 2) {
        applyFromBase2Pin(useX, useY, snapped);
      } else {
        movePinTo(idx, useX, useY, false, { snapped });
      }
      drawCursorLoupe(me.clientX, me.clientY, { x: S.pins[idx].sx, y: S.pins[idx].sy }, S.pins[idx].color, snapped, fine);
    };
    const cleanup = (ue) => {
      if (dragPin !== state) return;
      if (ue && ue.pointerId !== undefined && ue.pointerId !== state.pointerId) return;
      try { if (el.hasPointerCapture(state.pointerId)) el.releasePointerCapture(state.pointerId); } catch (_) {}
      el.style.cursor = 'grab';
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', cleanup, true);
      window.removeEventListener('pointercancel', cleanup, true);
      el.removeEventListener('lostpointercapture', cleanup);
      dragPin = null;
      lastSnapLock = null;
      liveSnapVis = null;
      pendingSnapPt = null;
      cachePinLocals();
      hideLoupe();
      renderOverlay();
      syncUI();
      scheduleMetrics(200);
    };
    state.abort = () => cleanup(null);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', cleanup, true);
    window.addEventListener('pointercancel', cleanup, true);
    el.addEventListener('lostpointercapture', cleanup);
  }

  /* ---- Keyboard Shortcuts & Pre-Print Auto Restore ---- */
  function isTyping(ev) {
    const t = ev.composedPath ? ev.composedPath()[0] : ev.target;
    return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  }
  function onKeyDown(ev) {
    if (EM.hotkeys && EM.hotkeys.isRecording && EM.hotkeys.isRecording()) return;
    if (!S.open || !editPage() || isTyping(ev)) return;
    if (!(EM.hotkeys && typeof EM.hotkeys.register === 'function') && ev.altKey && !ev.repeat && String(ev.key).toLowerCase() === 'x') {
      ev.preventDefault(); ev.stopImmediatePropagation();
      toggleXray();
      return;
    }
    if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      const k = ev.key;
      if (k === 'Escape' && S.centerMat) {
        ev.preventDefault(); ev.stopImmediatePropagation();
        cancelCenterMode(); return;
      }
      if ((k === 'b' || k === 'B') && !ev.repeat) {
        ev.preventDefault(); ev.stopImmediatePropagation();
        setBlink(true); return;
      }
      if (k === '0') { S.activePin = -1; renderOverlay(); syncUI(); return; }
      if (k === '1' || k === '2' || (k === '3' && S.pins.length >= 3)) {
        S.activePin = Number(k) - 1;
        renderOverlay(); syncUI(); return;
      }
      const step = ev.shiftKey ? Math.max(1.0, S.stepMm * 5) : S.stepMm;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown') {
        ev.preventDefault(); ev.stopImmediatePropagation();
        nudgeActivePin(k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0,
          k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0);
      }
    }
  }
  function onKeyUp(ev) { if (ev.key === 'b' || ev.key === 'B') setBlink(false); }
  function onBlur() {
    if (dragPin && typeof dragPin.abort === 'function') dragPin.abort();
    setBlink(false);
  }

  function isCanvasRightEvent(ev) {
    if (!S.open || !mc || !editPage()) return false;
    const uEl = mc.upperCanvasEl;
    if (!uEl) return false;
    const r = uEl.getBoundingClientRect();
    if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) return false;
    const t = ev.target;
    return !t || t === uEl || uEl.contains(t);
  }
  function onRightMouseBlock(ev) {
    if (ev.button === 2 && isCanvasRightEvent(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
    }
  }
  function spawnWatchAtScene(sp) {
    if (!mc || !mc.upperCanvasEl || !sp) return;
    const r = mc.upperCanvasEl.getBoundingClientRect();
    const cli = sceneToClient(sp);
    const midX = r.left + r.width * 0.5, midY = r.top + r.height * 0.5;
    let dx = cli.x - midX, dy = cli.y - midY;
    const dl = Math.hypot(dx, dy);
    if (dl < 20) { dx = 0; dy = -1; }
    const ux = dx / Math.max(1, dl), uy = dy / Math.max(1, dl);
    const cands = [
      [Math.round(ux * 116), Math.round(uy * 116)],
      [0, -118], [0, 118], [118, 0], [-118, 0],
    ];
    const pRect = (UI.panelCtrl && UI.panelCtrl.panel && UI.panelCtrl.panel.getBoundingClientRect()) || null;
    const rad = 76;
    const hitsPanel = (ox, oy) => {
      const lx = clamp(cli.x + ox, rad + 8, window.innerWidth - rad - 8);
      const ly = clamp(cli.y + oy, rad + 8, window.innerHeight - rad - 8);
      if (!pRect || pRect.width < 10) return false;
      return lx + rad > pRect.left - 6 && lx - rad < pRect.right + 6 && ly + rad > pRect.top - 6 && ly - rad < pRect.bottom + 6;
    };
    let chosen = cands[0];
    for (const c of cands) { if (!hitsPanel(c[0], c[1])) { chosen = c; break; } }
    S.watchPts.push({ id: watchSeq++, x: sp.x, y: sp.y, ox: chosen[0], oy: chosen[1], zoom: 18 });
    if (S.watchPts.length > 3) S.watchPts.shift();
    renderWatchCallouts();
    syncUI();
  }
  function toggleWatchLoupe() {
    if (!syncCanvas()) return;
    if (S.watchPts.length) {
      S.watchPts = [];
      renderWatchCallouts();
      syncUI();
      return;
    }
    const pin = (S.activePin >= 0 && S.pins[S.activePin]) || S.pins[0];
    const o0 = S.targets[0] || getDesignTargets(true)[0];
    const pt = pin ? { x: pin.sx, y: pin.sy } : (o0 && o0.getCenterPoint ? o0.getCenterPoint() : null);
    if (!pt) return toast('请先选中图案再开启盯梢圆镜');
    spawnWatchAtScene(pt);
    toast('已在锚点打开盯梢圆镜（可拖动 · 滚轮变焦 · 右键画布可再加）', 2400);
  }
  function onContextWatch(ev) {
    if (!isCanvasRightEvent(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    spawnWatchAtScene(clientToScene(ev.clientX, ev.clientY));
    toast('已添加盯梢圆镜（共 ' + S.watchPts.length + '/3 颗 · 可拖动 · 滚轮变焦）', 2200);
  }

  function restoreAll() {
    if (restoring) return;
    restoring = true;
    try {
      stopAutoBlink();
      S.xray = false; S.blink = false; S.outline = false; S.anaglyph = false;
      applyDisplayOpacity();
      clearPins();
    } finally { restoring = false; syncUI(); }
  }
  function isPrintTriggerEl(el) {
    if (!el || !el.matches) return false;
    if (el.matches('[class*="_submitBottom_"],[class*="_ButtonPreview_"],[class*="printBtn"],[class*="PrintBtn"]')) return true;
    if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') {
      const txt = (el.textContent || '').trim();
      if (/^(打印|开始打印|预览|发送打印|Print|Preview)$/i.test(txt)) return true;
    }
    return false;
  }
  function onPrePrint(ev) {
    if (ev.composedPath && ev.composedPath().some(isPrintTriggerEl)) restoreAll();
  }
  function onBridgeOut(payload) {
    const s = typeof payload === 'string' ? payload : safe(() => JSON.stringify(payload), '');
    if (s && /command_print|start_print|slice_task/i.test(s)) restoreAll();
  }

  function toggleRefBg() {
    if (!syncCanvas()) return;
    const bg = findBgImage();
    if (bg && bg._emSnapRefBg) {
      delete bg._emSnapRefBg;
      bg.set({ selectable: true, evented: true });
      snapCache = null;
      toast('已取消参考底图');
      syncUI(); return;
    }
    const act = mc.getActiveObject && mc.getActiveObject();
    if (!act || act.type !== 'image') return toast('请先选中一张相机照片设为参考底图');
    act._emSnapRefBg = true;
    act.set({ selectable: false, evented: false });
    mc.discardActiveObject();
    snapCache = null;
    redraw();
    toast('已设为参考底图');
    syncUI();
  }

  /* ---- Clean 2-Tab Zero-Conflict Panel (v7.1.0) ---- */
  const PANEL_HTML = `<style>
    .sp-row{display:flex;align-items:center;gap:5px;margin-bottom:6px;font-size:11.5px;color:var(--em-text-sub);white-space:nowrap}
    .sp-row button{padding:0 6px}.sp-eq button,.sp-grow{flex:1 1 0;min-width:0}
    .sp-stat{padding:5px 7px;background:var(--em-bg-subtle);border-radius:8px;font-size:11px;display:flex;align-items:center;gap:4px;margin-bottom:6px}
    .sp-stat span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--em-fg)}
    .sp-load-btn{height:22px!important;min-height:22px!important;padding:0 7px!important;border-radius:6px!important;border:1px solid #f59e0b!important;background:#fffbeb!important;color:#b45309!important;font-size:10.5px!important;font-weight:600!important;flex:none}
    .sp-load-btn:hover{background:#fef3c7!important}
    .sp-step-bar{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-bottom:7px}
    .sp-step-pill{display:flex;align-items:center;justify-content:center;gap:3px;height:22px;padding:0 4px;border-radius:6px;background:var(--em-bg-subtle);border:1px solid var(--em-line);color:var(--em-fg-3);font-size:10px;font-weight:600;white-space:nowrap;overflow:hidden;transition:all .15s}
    .sp-step-pill i{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border-radius:999px;background:#e2e8f0;color:#475569;font-style:normal;font-size:9.5px;font-weight:700;flex:none}
    .sp-step-pill.active{background:#f0fdf4;border-color:#86efac;color:#15803d}
    .sp-step-pill.active i{background:#16a34a;color:#fff}
    .sp-step-pill.done{background:#f8fafc;border-color:#bbf7d0;color:#15803d}
    .sp-step-pill.done i{background:#22c55e;color:#fff}
    .sp-diag{padding:5px 7px;border-radius:8px;margin-bottom:6px;border:1px solid #e2e8f0;background:#f8fafc;font-size:10.5px;line-height:1.35}
    .sp-diag.ok{border-color:#bbf7d0;background:#f0fdf4}
    .sp-diag.warn{border-color:#fed7aa;background:#fffbeb}
    .sp-diag-top{display:flex;align-items:center;gap:4px;flex-wrap:nowrap}
    .sp-diag-msg{flex:1;font-weight:600;color:#1e293b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .sp-diag-note{font-size:10px;color:#64748b;margin-top:3px;line-height:1.3}
    .sp-diag.ok .sp-diag-msg{color:#15803d}
    .sp-diag.warn .sp-diag-msg{color:#b45309}
    .sp-fix-btn{height:21px;min-height:21px;padding:0 7px;border-radius:6px;border:1px solid #16a34a;background:#16a34a;color:#fff;font-size:10.5px;font-weight:600;cursor:pointer;flex:none}
    .sp-fix-btn.sub{background:#fff;color:#b45309;border-color:#f59e0b}
    .sp-gaps{display:grid;grid-template-columns:repeat(4,1fr);gap:3px;margin-top:4px}
    .sp-gaps:empty{display:none}
    .sp-gap{height:20px;min-height:20px;padding:0 2px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:10px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .sp-gap:hover{border-color:#16a34a;color:#15803d}
    .sp-gap.flush{border-color:#86efac;background:#dcfce7;color:#15803d;font-weight:600}
    .sp-gap.near{border-color:#fcd34d;background:#fef3c7;color:#b45309;font-weight:600}
    .sp-gap.bleed{border-color:#7dd3fc;background:#e0f2fe;color:#0369a1;font-weight:600}
    .sp-gap.over{border-color:#fca5a5;background:#fee2e2;color:#b91c1c;font-weight:600}
    .sp-gap.empty{opacity:.42;cursor:default}
    .sp-tabs{display:grid;grid-template-columns:1fr 1fr;gap:3px;padding:3px;background:var(--em-bg-subtle);border-radius:9px;margin-bottom:7px}
    .sp-tab{height:28px;min-height:28px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--em-fg-2);font-size:11.5px;font-weight:600;cursor:pointer;transition:all .12s}
    .sp-tab.on{background:#fff;border-color:var(--em-line-2);color:#111827;box-shadow:0 1px 2px rgba(0,0,0,.06)}
    .sp-pane{margin-bottom:4px}
    .sp-pane[hidden]{display:none}
    .sp-sel{height:26px;padding:0 6px;border-radius:6px;border:1px solid var(--em-line-2);background:#fff;color:var(--em-fg);font-size:11px;font-weight:500;cursor:pointer;outline:none}
    .sp-sel:focus{border-color:#16a34a}
    .sp-tog{display:inline-flex;align-items:center;justify-content:center;gap:3px;height:26px;border-radius:6px;border:1px solid var(--em-line-2);background:#fff;color:var(--em-fg);font-size:11px;cursor:pointer;user-select:none;padding:0 7px;flex:1 1 0;min-width:0}
    .sp-tog input{display:none}
    .sp-tog.on{background:#ecfdf5;border-color:#16a34a;color:#15803d;font-weight:700}
    .sp-mag{flex:none;height:28px;padding:0 10px;border-radius:7px;font-size:11.5px}
    .sp-tip{font-size:10px;color:var(--em-fg-3);margin:0 0 6px;line-height:1.35}
    .sp-auto-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;margin-bottom:5px}
    .sp-auto-card{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:7px 4px;height:auto!important;min-height:46px;border-radius:8px;line-height:1.2}
    .sp-auto-card strong{font-size:11.5px;font-weight:700;color:var(--em-fg)}
    .sp-auto-card small{font-size:9.5px;color:var(--em-fg-3);font-weight:400}
    .sp-auto-card:hover:not(:disabled){border-color:#16a34a;background:#f0fdf4}
    .sp-ctr-card{padding:7px 8px;border-radius:8px;border:1px solid #fcd34d;background:#fffbeb;margin-bottom:6px;font-size:11px;color:#92400e}
    .sp-ctr-hd{display:flex;align-items:center;gap:4px;margin-bottom:6px}
    .sp-ctr-hd b{flex:1;font-size:11.5px;font-weight:700;color:#b45309}
    .sp-ctr-hd button{height:23px;min-height:23px;padding:0 8px;font-size:11px;border-radius:6px}
    .sp-ctr-act{display:grid;grid-template-columns:1fr 1fr 1.2fr;gap:4px}
    .sp-ctr-act button{height:25px;min-height:25px;font-size:11px;border-radius:6px}
    .sp-sec{display:flex;align-items:center;justify-content:space-between;gap:6px;margin:7px 0 5px;padding-top:6px;border-top:1px solid var(--em-line-1)}
    .sp-sec.first{margin-top:2px;padding-top:0;border-top:0}
    .sp-sec.done .em-step-n{background:#16a34a;border-color:#16a34a;color:#fff}
    .sp-sec.active .em-step-n{background:#111827;border-color:#111827;color:#fff}
    .sp-sec-t{font-size:11.5px;font-weight:700;color:var(--em-fg);display:flex;align-items:center;gap:5px}
    .sp-sec-r{display:flex;align-items:center;gap:4px}
    .sp-bleed-segs{gap:3px!important;margin-bottom:5px!important}
    .sp-bleed-segs .em-seg{font-size:10.5px;padding:0 2px;font-variant-numeric:tabular-nums;letter-spacing:-.2px;height:24px;min-height:24px}
    .sp-nudge{display:grid;grid-template-columns:repeat(6,1fr);gap:4px;margin-bottom:4px}
    .sp-nudge button{padding:0;height:27px;min-height:27px;font-size:11.5px}
    .sp-edges{display:grid;grid-template-columns:repeat(2,1fr);gap:4px;margin:6px 0 0;padding:5px;background:var(--em-bg-subtle);border-radius:7px}
    .sp-edge-cell{display:flex;align-items:center;gap:3px;font-size:11px;color:var(--em-fg-2)}
    .sp-edge-cell span{min-width:26px}
    .sp-edge-cell button{flex:1;height:22px;min-height:22px;padding:0;font-size:11px}
    .em-adv{margin-top:5px}
  </style>
  <div class="sp-stat">
    <span id="status">未选中图案</span>
    <button type="button" id="loadSnapBtn" class="sp-load-btn" hidden title="从快照复用载入已存治具快照，免重拍">载入快照</button>
    <button id="undo" disabled style="height:22px;min-height:22px;font-size:10.5px">撤销(0)</button>
    <button id="resetPins" style="height:22px;min-height:22px;font-size:10.5px">重置</button>
  </div>
  <div class="sp-step-bar" aria-label="对齐步骤引导">
    <div class="sp-step-pill active" id="stepPill1"><i>1</i><span>粗对位</span></div>
    <div class="sp-step-pill" id="stepPill2"><i>2</i><span>微出血</span></div>
    <div class="sp-step-pill" id="stepPill3"><i>3</i><span>验收微调</span></div>
  </div>
  <div class="sp-diag" id="diagCard" hidden>
    <div class="sp-diag-top"><span class="sp-diag-msg" id="diagMsg"></span><span id="diagBtns" style="display:flex;gap:3px;flex:none"></span></div>
    <div class="sp-diag-note" id="diagNote" hidden></div>
    <div class="sp-gaps" id="diagGaps"></div>
  </div>

  <div class="sp-sec first" id="stepHd1">
    <span class="sp-sec-t"><span class="em-step-n">1</span>第一步：对齐底材</span>
    <span style="font-size:10px;color:var(--em-fg-3)">先拖图到材料上再对齐</span>
  </div>
  <div class="sp-tabs" role="tablist">
    <button type="button" class="sp-tab" data-tab="anchor" title="拖①②锚点并自动磁吸材料边角，透明/白底/异形全通吃">拖锚点对齐</button>
    <button type="button" class="sp-tab" data-tab="auto" title="自动居中定心、沿材料直边拉平或二次套印">自动对齐</button>
  </div>

  <div class="sp-pane" id="paneAnchor">
    <div class="sp-row">
      <div class="em-segs" style="flex:1;margin:0">
        <button class="em-seg" data-mode="align" style="height:28px;min-height:28px;font-weight:600" title="拖①平移钉死，拖②绕①旋转/缩放对齐">拖锚对位</button>
        <button class="em-seg" data-mode="place" style="height:28px;min-height:28px" title="仅调整锚点在图案上的附着位（图案不动）">调锚位</button>
      </div>
      <label class="sp-tog sp-mag" id="magnetWrap" title="拖锚环靠近材料直边与角点自动吸附（按住 Ctrl 或 Alt 临时取消磁吸）"><input id="magnet" type="checkbox">磁吸</label>
    </div>
    <div class="sp-row">
      <select id="pinPresetSel" class="sp-sel" style="flex:1.15" title="切换 ①② 锚点附着位置">
        <option value="diag">锚位：对角</option>
        <option value="shape">锚位：实形</option>
        <option value="top">锚位：顶边</option>
        <option value="bottom">锚位：底边</option>
        <option value="left">锚位：左边</option>
        <option value="right">锚位：右边</option>
      </select>
      <label class="sp-tog" id="lockScaleWrap" title="拖②只旋转不改尺寸"><input id="lockScale" type="checkbox">锁尺寸</label>
      <label class="sp-tog" id="lockAngleWrap" title="拖②只等比缩放不转角"><input id="lockAngle" type="checkbox">锁角度</label>
      <button id="thirdPin" style="flex:none;height:26px;min-height:26px;padding:0 7px;font-size:11px" title="增删第 3 个锚点校正第 3 角">＋③</button>
    </div>
    <div class="sp-tip" id="modeTip">拖①定位，拖②绕①转缩 · Ctrl/Alt 暂关磁吸 · Shift 慢拖</div>
  </div>

  <div class="sp-pane" id="paneAuto" hidden>
    <div class="sp-row" style="margin-bottom:5px">
      <span style="font-size:11px;color:var(--em-fg-2);flex:none">识别方式</span>
      <select id="detectModeSel" class="sp-sel" style="flex:1" title="智能择优同时运行 5 路检测并自动选最优；遇到特殊底床可手动指定单路">
        <option value="auto">智能择优（5路自动）</option>
        <option value="color">色差模式（黑床/纯色/双色）</option>
        <option value="edge">轮廓边（亚克力/金属/暗底）</option>
        <option value="chroma">色温抗光（白叠白/米白/木色）</option>
      </select>
    </div>
    <div id="autoButtonsBox">
      <div class="sp-auto-grid">
        <button id="centerAlignBtn" class="sp-auto-card" title="平移定心至底材几何中心（不改角度和尺寸）"><strong>居中对齐</strong><small>底材定心</small></button>
        <button id="levelBtn" class="sp-auto-card" title="自动识别下方材料直边并对齐角度（支持斜放件，不改尺寸）"><strong>沿边拉平</strong><small>贴合斜边</small></button>
        <button id="autoAlignBtn" class="sp-auto-card" title="仅用于底材已有印刷图案的二次套印（严格锁 100% 原尺寸）"><strong>二次套印</strong><small>已印图案</small></button>
      </div>
      <div class="sp-tip" id="autoTip">点「居中」定心、点「沿边」贴合斜角；识别不准可切上方「识别方式」</div>
    </div>
    <div class="sp-ctr-card" id="centerFitRow" style="display:none">
      <div class="sp-ctr-hd">
        <b>◎ 定心中 · 拖 ↻ 绕心微调</b>
        <button id="exitCenterBtn" style="border-color:#16a34a;background:#16a34a;color:#fff;font-weight:600" title="保留定心结果并切回拖锚点">完成</button>
        <button id="cancelCenterBtn" title="取消定心并还原原位（Esc）">取消</button>
      </div>
      <div class="sp-ctr-act">
        <button id="scaleDownBtn" title="绕心微缩 1%（Shift 为 5%）">绕心 −1%</button>
        <button id="scaleUpBtn" title="绕心微放 1%（Shift 为 5%）">绕心 +1%</button>
        <button id="centerLevelBtn" title="保持中心不动，沿下方材料直边对齐角度">沿边拉平</button>
      </div>
    </div>
  </div>

  <div class="sp-sec" id="stepHd2">
    <span class="sp-sec-t"><span class="em-step-n">2</span>第二步：微出血 (mm)</span>
    <span style="font-size:10px;color:var(--em-fg-3)">无损等比盖白 / 留边</span>
  </div>
  <div class="em-segs sp-bleed-segs" title="选择每次无损扩缩的毫米数">
    <button class="em-seg" data-bleed="0.01">.01</button>
    <button class="em-seg" data-bleed="0.02">.02</button>
    <button class="em-seg" data-bleed="0.05">.05</button>
    <button class="em-seg" data-bleed="0.1">.10</button>
    <button class="em-seg" data-bleed="0.2">.20</button>
    <button class="em-seg" data-bleed="0.5">.50</button>
  </div>
  <div class="sp-row sp-eq" style="margin-bottom:4px">
    <button id="shrinkBtn" style="height:28px;min-height:28px;font-size:11.5px" title="中心不动，整体无损内缩留均匀白边">− 内缩留白</button>
    <button id="bleedBtn" style="height:28px;min-height:28px;font-size:11.5px;border-color:#16a34a;background:#eef8f1;color:#15803d;font-weight:600" title="中心不动，整体无损外扩盖住材料边缘">＋ 外扩盖边</button>
  </div>

  <div class="sp-sec" id="stepHd3">
    <span class="sp-sec-t"><span class="em-step-n">3</span>第三步：验收与微调</span>
    <span class="sp-sec-r">
      <select id="nudgeTargetSel" class="sp-sel" style="height:22px;font-size:10.5px;padding:0 4px" title="选择方向键微移的目标">
        <option value="-1">整图</option>
        <option value="0">①号锚</option>
        <option value="1">②号锚</option>
      </select>
      <button id="stepBtn" style="height:22px;min-height:22px;padding:0 6px;font-size:10.5px" title="切换微调步长（0.02 / 0.05 / 0.1 / 0.2 / 0.5 mm）">0.1mm</button>
    </span>
  </div>
  <div class="sp-row sp-eq">
    <button id="xray" style="height:26px;min-height:26px" title="半透明叠看底材（Alt+X）">半透</button>
    <button id="outlineBtn" style="height:26px;min-height:26px" title="高亮透明底/异形图轮廓线">轮廓</button>
    <button id="quadBtn" style="height:26px;min-height:26px" title="开关四角放大验收条（Alt+Q · 右键画布钉圆镜）">放大镜</button>
  </div>
  <div class="sp-row" id="xrayRow" style="display:none"><input id="pct" type="range" min="15" max="85" value="50" style="flex:1"><output id="pctV" style="min-width:30px;text-align:right">50%</output></div>
  <div class="sp-nudge" title="微移 / ±0.1° 微旋（Alt 0.02° · Shift 5倍 · 按住 B 看底）">
    <button id="nL">←</button><button id="nU">↑</button><button id="nD">↓</button><button id="nR">→</button>
    <button id="rotL" title="逆时针 0.1°（Alt 0.02° · Shift 0.5°）">↺</button><button id="rotR" title="顺时针 0.1°（Alt 0.02° · Shift 0.5°）">↻</button>
  </div>

  <details class="em-adv"><summary>更多工具（慢拖 · 红青 · 闪视 · 单边微调）</summary>
    <div class="sp-row sp-eq" style="margin:6px 0 4px">
      <button type="button" id="slowDrag" title="拖动减速至 1/6（按住 Shift 也可触发）">慢拖</button>
      <button id="anaglyphBtn" title="红青双色叠影验收">红青</button>
      <button id="autoBlinkBtn" title="自动闪烁对拍">闪视</button>
      <button id="blink" title="按住看纯底图（快捷键 B）">看底</button>
    </div>
    <div class="sp-row sp-eq" style="margin-bottom:4px">
      <button id="refBg" title="手动将选中照片设为/取消参考底图">设底图</button>
      <button id="clearWatch" title="清除画布上的右键局部圆镜">清圆镜</button>
    </div>
    <label class="chk" style="margin:2px 0 4px" title="在画布边缘轻显距差标尺"><input id="hudBadgeChk" type="checkbox"> 画布边缘显示距差标尺</label>
    <div class="sp-edges" title="单边微调（对边锁死不动）">
      <div class="sp-edge-cell"><span>上边</span><button id="eTopIn">收</button><button id="eTopOut">扩</button></div>
      <div class="sp-edge-cell"><span>下边</span><button id="eBotIn">收</button><button id="eBotOut">扩</button></div>
      <div class="sp-edge-cell"><span>左边</span><button id="eLeftIn">收</button><button id="eLeftOut">扩</button></div>
      <div class="sp-edge-cell"><span>右边</span><button id="eRightIn">收</button><button id="eRightOut">扩</button></div>
    </div>
  </details>`;

  function makePanel() {
    const ctrl = window.EMUI && window.EMUI.createPanel({
      id: 'snap', title: '精准对齐', badge: '', width: 300,
      pages: ['editor2d', '2dStudio'], onClose: () => { S.open = false; restoreAll(); },
    });
    if (!ctrl) return false;
    UI.panelCtrl = ctrl; UI.node = ctrl.host;
    ctrl.body.innerHTML = PANEL_HTML;
    const f = UI.fields = {};
    ctrl.body.querySelectorAll('[id]').forEach(el => { f[el.id] = el; });

    f.resetPins.onclick = () => { S.centerMat = null; centerPreSnap = null; initPins('auto'); };
    if (f.loadSnapBtn) {
      f.loadSnapBtn.onclick = () => {
        if (window.__EM_SNAP_VAULT && typeof window.__EM_SNAP_VAULT.open === 'function') {
          window.__EM_SNAP_VAULT.open();
        } else {
          toast('请先在插件总控台启用「快照复用」', 2000);
        }
      };
    }
    for (const tb of ctrl.body.querySelectorAll('[data-tab]')) {
      tb.onclick = () => {
        const nextTab = tb.dataset.tab === 'auto' ? 'auto' : 'anchor';
        if (nextTab === 'anchor' && S.centerMat) {
          S.uiTab = 'anchor';
          exitCenterMode();
          return;
        }
        S.uiTab = nextTab;
        syncUI();
      };
    }
    if (f.detectModeSel) {
      f.detectModeSel.onchange = () => {
        S.detectMode = f.detectModeSel.value || 'auto';
        syncUI();
      };
    }
    if (f.autoAlignBtn) f.autoAlignBtn.onclick = autoAlign;
    if (f.centerAlignBtn) f.centerAlignBtn.onclick = centerAlign;
    if (f.centerLevelBtn) f.centerLevelBtn.onclick = () => levelToEdge(null);
    if (f.scaleDownBtn) f.scaleDownBtn.onclick = (ev) => scaleCenterMat(ev.shiftKey ? 0.95 : 0.99);
    if (f.scaleUpBtn) f.scaleUpBtn.onclick = (ev) => scaleCenterMat(ev.shiftKey ? 1.05 : 1.01);
    if (f.exitCenterBtn) f.exitCenterBtn.onclick = () => { S.uiTab = 'anchor'; exitCenterMode(); };
    if (f.cancelCenterBtn) f.cancelCenterBtn.onclick = cancelCenterMode;
    f.quadBtn.onclick = () => {
      const anyOn = !!(S.quadLoupe || S.watchPts.length);
      if (anyOn) {
        S.quadLoupe = false;
        S.quadSolo = -1;
        S.watchPts = [];
        hideQuadLoupe();
        renderWatchCallouts();
      } else {
        const sil = getTargetsSilhouette(S.targets.length ? S.targets : getDesignTargets(true));
        if (sil && sil.isIrregular && S.quadView === 'corners') S.quadView = 'shape';
        S.quadLoupe = true;
        renderQuadLoupe();
      }
      syncUI();
    };
    f.thirdPin.onclick = () => toggleThirdPin();
    f.xray.onclick = toggleXray;
    if (f.anaglyphBtn) f.anaglyphBtn.onclick = toggleAnaglyph;
    if (f.autoBlinkBtn) f.autoBlinkBtn.onclick = toggleAutoBlink;
    if (f.outlineBtn) f.outlineBtn.onclick = () => { S.outline = !S.outline; renderOverlay(); syncUI(); };
    if (f.watchBtn) f.watchBtn.onclick = toggleWatchLoupe;
    if (f.pinPresetSel) {
      f.pinPresetSel.onchange = () => initPins(f.pinPresetSel.value || 'diag');
    }
    f.pct.oninput = () => { S.xrayPct = Number(f.pct.value); if (S.xray) setXray(true); else syncUI(); };
    f.blink.addEventListener('pointerdown', ev => { ev.preventDefault(); setBlink(true); });
    const endB = () => setBlink(false);
    f.blink.addEventListener('pointerup', endB);
    f.blink.addEventListener('pointerleave', endB);
    f.blink.addEventListener('pointercancel', endB);

    for (const b of ctrl.body.querySelectorAll('[data-mode]')) {
      b.onclick = () => {
        if (S.centerMat) { S.centerMat = null; centerPreSnap = null; initPins('auto'); }
        S.mode = b.dataset.mode;
        renderOverlay();
        syncUI();
      };
    }
    if (f.nudgeTargetSel) {
      f.nudgeTargetSel.onchange = () => {
        S.activePin = Number(f.nudgeTargetSel.value);
        renderOverlay();
        syncUI();
      };
    }
    const steps = [0.02, 0.05, 0.1, 0.2, 0.5];
    f.stepBtn.onclick = () => {
      S.stepMm = steps[(steps.indexOf(S.stepMm) + 1) % steps.length];
      syncUI();
    };
    if (f.levelBtn) f.levelBtn.onclick = () => levelToEdge(null);
    f.slowDrag.onclick = () => { S.slowDrag = !S.slowDrag; syncUI(); };
    f.undo.onclick = undo;
    f.nL.onclick = () => nudgeActivePin(-S.stepMm, 0);
    f.nR.onclick = () => nudgeActivePin(S.stepMm, 0);
    f.nU.onclick = () => nudgeActivePin(0, -S.stepMm);
    f.nD.onclick = () => nudgeActivePin(0, S.stepMm);
    f.rotL.onclick = (ev) => rotateFine(ev.altKey ? -0.02 : (ev.shiftKey ? -0.5 : -0.1));
    f.rotR.onclick = (ev) => rotateFine(ev.altKey ? 0.02 : (ev.shiftKey ? 0.5 : 0.1));
    f.eTopIn.onclick = () => nudgeEdge('top', -S.stepMm);
    f.eTopOut.onclick = () => nudgeEdge('top', S.stepMm);
    f.eBotIn.onclick = () => nudgeEdge('bottom', -S.stepMm);
    f.eBotOut.onclick = () => nudgeEdge('bottom', S.stepMm);
    f.eLeftIn.onclick = () => nudgeEdge('left', -S.stepMm);
    f.eLeftOut.onclick = () => nudgeEdge('left', S.stepMm);
    f.eRightIn.onclick = () => nudgeEdge('right', -S.stepMm);
    f.eRightOut.onclick = () => nudgeEdge('right', S.stepMm);
    for (const b of ctrl.body.querySelectorAll('[data-bleed]')) {
      b.onclick = () => {
        const v = parseFloat(b.dataset.bleed);
        if (Number.isFinite(v) && v > 0) { S.bleedMm = v; syncUI(); }
      };
    }
    if (f.bleedStep) {
      const bSteps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 1.0];
      f.bleedStep.onclick = () => {
        S.bleedMm = bSteps[(bSteps.indexOf(S.bleedMm) + 1) % bSteps.length];
        syncUI();
      };
    }
    if (f.shrinkBtn) f.shrinkBtn.onclick = () => scaleByMm(-S.bleedMm);
    f.bleedBtn.onclick = () => scaleByMm(S.bleedMm);
    f.magnet.onchange = () => {
      S.magnet = f.magnet.checked;
      syncUI();
      if (S.magnet) {
        toast('磁吸已开：拖画布上的 ①/② 锚环靠近材料边角自动吸附 · 按住 Ctrl 或 Alt 临时取消', 2600);
      } else {
        liveSnapVis = null; lastSnapLock = null; renderOverlay();
      }
    };
    f.lockScale.onchange = () => { S.lockScale = f.lockScale.checked; if (S.lockScale) S.lockAngle = false; syncUI(); };
    if (f.lockAngle) f.lockAngle.onchange = () => { S.lockAngle = f.lockAngle.checked; if (S.lockAngle) S.lockScale = false; syncUI(); };
    if (f.hudBadgeChk) f.hudBadgeChk.onchange = () => { S.showHudBadges = f.hudBadgeChk.checked; renderOverlay(); };
    f.refBg.onclick = toggleRefBg;
    if (f.clearWatch) f.clearWatch.onclick = () => { S.watchPts = []; renderWatchCallouts(); syncUI(); };
    return true;
  }

  function renderDiagCard() {
    const f = UI.fields;
    if (!f || !f.diagCard || !S.open) return;
    const bg = findBgImage();
    const m = S.metrics;
    const card = f.diagCard, msg = f.diagMsg, note = f.diagNote, btns = f.diagBtns, gaps = f.diagGaps;
    card.classList.remove('ok', 'warn');
    btns.innerHTML = '';
    gaps.innerHTML = '';
    if (note) { note.textContent = ''; note.hidden = true; }
    if (!bg) {
      // 顶部状态栏已统一展示“无快照”与「载入快照」按钮，此处隐藏避免双条重复提示
      card.hidden = true;
      return;
    }
    if (!m || !m.hasEdges) {
      // 未贴近材料时不占大块黄卡抢戏
      card.hidden = true;
      return;
    }

    // 分流 A：非矩形实体材料轮廓体检（高对比清晰闭合外框）
    if (m.mode === 'contour' && m.contour) {
      const c = m.contour;
      const offMm = Number(c.offMm || 0);
      const iouPct = Number(c.iouPct || 0);
      if (offMm > 24 && iouPct < 20) {
        card.hidden = true;
        return;
      }
      card.hidden = false;
      const shapeLbl = c.isCircle
        ? '圆形底材'
        : (c.shape === 'ellipse'
          ? '椭圆底材'
          : (c.shape === 'polygon' && c.nSides ? (c.nSides + '边形底材') : '闭合底材'));
      const angDeg = Number(c.angleDeg || 0);
      const needPos = offMm >= 0.30;
      if (!needPos) {
        card.classList.add('ok');
        msg.textContent = '✓ 已居中贴合' + shapeLbl;
      } else {
        card.classList.add('warn');
        msg.textContent = shapeLbl + ' · 偏心 ' + (offMm < 1 ? offMm.toFixed(2) : offMm.toFixed(1)) + 'mm';
        const b = document.createElement('button');
        b.className = 'sp-fix-btn';
        b.textContent = '平移居中';
        b.title = '仅平移至外框正中，保持原角度与尺寸不变';
        b.onclick = quickFixContourCenter;
        btns.appendChild(b);
      }
      const statChips = [
        { txt: '偏 ' + (offMm < 1 ? offMm.toFixed(2) : offMm.toFixed(1)) + 'mm', cls: offMm <= 0.25 ? 'flush' : (offMm <= 1.0 ? 'near' : 'over'), tip: '点击仅平移归中', onClick: quickFixContourCenter },
        { txt: c.isCircle ? '圆对称' : ('角 ' + (angDeg >= 0 ? '+' : '') + angDeg.toFixed(1) + '°'), cls: (c.isCircle || Math.abs(angDeg) <= 0.2) ? 'flush' : '', tip: c.isCircle ? '圆形旋转对称' : '点击沿底材主边对齐角度', onClick: c.isCircle ? null : () => quickFixAngle(true) },
        { txt: '贴合 ' + Math.round(iouPct) + '%', cls: iouPct >= 94 ? 'flush' : '', tip: '点击开关荧光轮廓线验收', onClick: () => { S.outline = !S.outline; renderOverlay(); syncUI(); } },
        { txt: Math.round(Number(c.matWMm || 0)) + '×' + Math.round(Number(c.matHMm || 0)), cls: '', tip: '识别到的底材尺寸 (mm)', onClick: null },
      ];
      for (const ch of statChips) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'sp-gap' + (ch.cls ? (' ' + ch.cls) : '');
        pill.textContent = ch.txt;
        pill.title = ch.tip;
        if (typeof ch.onClick === 'function') pill.onclick = ch.onClick;
        else pill.style.cursor = 'default';
        gaps.appendChild(pill);
      }
      return;
    }

    const useTargets = S.targets.length ? S.targets : getDesignTargets(true);
    const vis = getVisualSideMap(useTargets);
    const sL = m.sides && m.sides[vis.byScreen.left.localKey];
    const sR = m.sides && m.sides[vis.byScreen.right.localKey];
    const sT = m.sides && m.sides[vis.byScreen.top.localKey];
    const sB = m.sides && m.sides[vis.byScreen.bottom.localKey];
    // 仅采信 <=18mm 的有效近边（彻底杜绝把 50mm 外的打印机床边当材料边！）
    const nearOk = (s) => !!(s && Math.abs(Number(s.gapMm)) <= 18.0);
    const nT = nearOk(sT) ? sT : null;
    const nB = nearOk(sB) ? sB : null;
    const nL = nearOk(sL) ? sL : null;
    const nR = nearOk(sR) ? sR : null;
    const sideEntries = [['top', '上', nT], ['bottom', '下', nB], ['left', '左', nL], ['right', '右', nR]];
    const detectedCount = sideEntries.filter(x => !!x[2]).length;
    if (detectedCount === 0) {
      card.hidden = true;
      return;
    }
    const gStat = computeGlobalAngle({ top: nT, bottom: nB, left: nL, right: nR });
    const gAng = Number.isFinite(gStat.globalAngleDeg) ? gStat.globalAngleDeg : 0;
    const plateSkew = Number(gStat.plateSkewDeg || 0);
    const angSpread = Number(gStat.angleSpreadDeg || 0);
    const allowCal = detectedCount >= 2 && m.allowAutoCal !== false && angSpread <= 3.0 && plateSkew <= 2.5;
    if (detectedCount === 1 && !allowCal) {
      // 单条弱边直接静音隐藏，不弹黄条干扰操作
      card.hidden = true;
      return;
    }

    card.hidden = false;
    const angBad = allowCal && Math.abs(gAng) >= 0.08;
    const canCenterX = !!(allowCal && nL && nR && nL.gapMm > 0.5 && nR.gapMm > 0.5);
    const canCenterY = !!(allowCal && nT && nB && nT.gapMm > 0.5 && nB.gapMm > 0.5);
    const offX = canCenterX ? (0.5 * (nL.gapMm - nR.gapMm)) : null;
    const offY = canCenterY ? (0.5 * (nT.gapMm - nB.gapMm)) : null;
    const xBad = offX !== null && Math.abs(offX) >= 0.08;
    const yBad = offY !== null && Math.abs(offY) >= 0.08;
    const fmtOff = (v) => (Math.abs(v) < 1.0 ? Math.abs(v).toFixed(2) : Math.abs(v).toFixed(1));
    const overSides = [], flushSides = [], bleedSides = [];
    for (const [_sk, ch, s] of sideEntries) {
      if (!s) continue;
      if (s.gapMm < -0.35) overSides.push(ch + '超' + fmtOff(s.gapMm));
      else if (s.gapMm < -0.03) bleedSides.push(ch);
      else if (Math.abs(s.gapMm) <= 0.03) flushSides.push(ch);
    }

    if (!allowCal) {
      msg.textContent = '近边分歧 ' + angSpread.toFixed(1) + '° · 请拖锚点磁吸贴边';
    } else if (angBad) {
      card.classList.add('warn');
      msg.textContent = '∠' + (gAng > 0 ? '+' : '') + gAng.toFixed(2) + '°' + (overSides.length ? (' · ' + overSides.join(' ')) : '');
      const b = document.createElement('button');
      b.className = 'sp-fix-btn';
      b.textContent = '沿边';
      b.title = '沿材料近边微调角度（保持尺寸与中心）';
      b.onclick = quickFixAngle;
      btns.appendChild(b);
    } else if (overSides.length) {
      card.classList.add('warn');
      msg.textContent = '⚠ 出边 ' + overSides.join(' ');
    } else if (xBad || yBad) {
      card.classList.add('warn');
      const parts = [];
      if (xBad) parts.push((offX > 0 ? '偏右' : '偏左') + fmtOff(offX) + 'mm');
      if (yBad) parts.push((offY > 0 ? '偏下' : '偏上') + fmtOff(offY) + 'mm');
      msg.textContent = '↔ ' + parts.join(' ');
    } else if (flushSides.length >= 2 || bleedSides.length >= 2 || (flushSides.length >= 1 && bleedSides.length >= 1)) {
      card.classList.add('ok');
      msg.textContent = '✓ 已贴合近边（可微出血盖白）';
    } else {
      msg.textContent = '已测到 ' + detectedCount + '/4 近边（点下方单边贴齐）';
    }

    const sideDefs = [['top', '上', nT], ['bottom', '下', nB], ['left', '左', nL], ['right', '右', nR]];
    for (const [sk, ch, s] of sideDefs) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'sp-gap';
      if (!s) {
        pill.classList.add('empty');
        pill.textContent = ch + ' —';
        pill.disabled = true;
      } else {
        const g = s.gapMm;
        const absG = Math.abs(g);
        const fTxt = absG < 1.0 ? absG.toFixed(2) : absG.toFixed(1);
        if (g < -0.35) { pill.classList.add('over'); pill.textContent = ch + ' 超' + fTxt; }
        else if (g < -0.03) { pill.classList.add('bleed'); pill.textContent = ch + ' 血' + fTxt; }
        else if (absG <= 0.03) { pill.classList.add('flush'); pill.textContent = ch + ' 齐平'; }
        else if (g <= 0.35) { pill.classList.add('near'); pill.textContent = ch + ' +' + fTxt; }
        else { pill.textContent = ch + ' ' + fTxt + 'mm'; }
        pill.title = ch + '边距差 ' + (g >= 0 ? '+' : '') + g.toFixed(2) + 'mm · 点击贴齐材料' + ch + '边';
        pill.onclick = () => quickSnapSide(sk);
      }
      gaps.appendChild(pill);
    }
  }

  function syncUI() {
    const f = UI.fields;
    if (!f || !S.open) return;
    const bg = findBgImage();
    const has3 = S.pins.length >= 3;
    const hasTargets = S.targets.length > 0 || getDesignTargets(true).length > 0;
    const grpTag = S.targets.length > 1 ? ('组合(' + S.targets.length + ') · ') : '';
    if (!hasTargets) {
      f.status.textContent = '请先选中画布图案';
    } else if (!bg) {
      f.status.textContent = grpTag + '无快照 · 可手动对位';
    } else {
      f.status.textContent = grpTag + '快照就绪 · ' + (S.centerMat ? '定心中' : (has3 ? '3点锚定' : S.pins.length ? '2点锚定' : '待放锚'));
    }
    if (f.loadSnapBtn) {
      const canVault = !!(window.__EM_SNAP_VAULT && typeof window.__EM_SNAP_VAULT.open === 'function');
      f.loadSnapBtn.hidden = !(!bg && canVault);
    }
    renderDiagCard();
    // 顶部 1→2→3 步骤引导胶囊实时联动（纯视觉引导，不锁任何操作）
    if (f.stepPill1 && f.stepPill2 && f.stepPill3) {
      const diagOk = !!(f.diagCard && !f.diagCard.hidden && f.diagCard.classList.contains('ok'));
      const inspectOn = !!(S.xray || S.outline || S.quadLoupe || S.watchPts.length);
      const step = !hasTargets ? 1 : (inspectOn && diagOk ? 3 : (diagOk ? 2 : 1));
      const pills = [f.stepPill1, f.stepPill2, f.stepPill3];
      const hds = [f.stepHd1, f.stepHd2, f.stepHd3];
      pills.forEach((p, idx) => {
        const n = idx + 1;
        p.classList.toggle('done', n < step);
        p.classList.toggle('active', n === step);
        if (hds[idx]) {
          hds[idx].classList.toggle('done', n < step);
          hds[idx].classList.toggle('active', n === step);
        }
      });
    }
    // 互斥 Tab 同步：进入定心自动切到自动对齐卡并原地替换，彻底消除模式打架
    const activeTab = S.centerMat ? 'auto' : (S.uiTab === 'auto' ? 'auto' : 'anchor');
    S.uiTab = activeTab;
    for (const tb of UI.panelCtrl.body.querySelectorAll('[data-tab]')) {
      tb.classList.toggle('on', tb.dataset.tab === activeTab);
    }
    if (f.paneAnchor) f.paneAnchor.hidden = activeTab !== 'anchor';
    if (f.paneAuto) f.paneAuto.hidden = activeTab !== 'auto';
    if (f.autoButtonsBox) f.autoButtonsBox.style.display = S.centerMat ? 'none' : '';
    if (f.centerFitRow) f.centerFitRow.style.display = S.centerMat ? '' : 'none';

    if (f.detectModeSel && f.detectModeSel.value !== (S.detectMode || 'auto')) {
      f.detectModeSel.value = S.detectMode || 'auto';
    }
    const autoOff = !!S.aligning || !bg || !hasTargets;
    if (f.autoAlignBtn) {
      f.autoAlignBtn.disabled = autoOff;
      const st = f.autoAlignBtn.querySelector('strong');
      if (st) st.textContent = S.aligning ? '处理中…' : '二次套印';
    }
    if (f.centerAlignBtn) {
      f.centerAlignBtn.disabled = autoOff;
      const st = f.centerAlignBtn.querySelector('strong');
      if (st) st.textContent = S.aligning ? '检测中…' : '居中对齐';
    }
    if (f.levelBtn) { f.levelBtn.disabled = autoOff; }
    if (f.centerLevelBtn) { f.centerLevelBtn.disabled = autoOff; }
    if (f.scaleDownBtn) f.scaleDownBtn.disabled = !!S.lockScale;
    if (f.scaleUpBtn) f.scaleUpBtn.disabled = !!S.lockScale;
    if (f.quadBtn) {
      const loupeOn = !!(S.quadLoupe || S.watchPts.length);
      f.quadBtn.classList.toggle('on', loupeOn);
      f.quadBtn.textContent = loupeOn ? (S.watchPts.length ? ('放大镜(' + S.watchPts.length + ')') : '放大镜·开') : '放大镜';
    }
    if (f.watchBtn) { f.watchBtn.classList.toggle('on', S.watchPts.length > 0); f.watchBtn.textContent = S.watchPts.length ? ('圆镜(' + S.watchPts.length + ')') : '圆镜'; }
    if (f.modeTip) {
      if (S.mode === 'place') {
        f.modeTip.textContent = '调锚位：只移动①②在图案上的附着点，图案不动';
      } else if (S.lockScale && S.lockAngle) {
        f.modeTip.textContent = '仅平移：尺寸与角度均已锁定';
      } else if (S.lockScale) {
        f.modeTip.textContent = '拖①定位，拖②绕①旋转（尺寸已锁 · Ctrl/Alt 暂关磁吸）';
      } else if (S.lockAngle) {
        f.modeTip.textContent = '拖①定位，拖②等比缩放（角度已锁 · Ctrl/Alt 暂关磁吸）';
      } else {
        f.modeTip.textContent = '拖①定位，拖②绕①转缩 · Ctrl/Alt 暂关磁吸 · Shift 慢拖';
      }
    }
    if (f.pinPresetSel) {
      const wantVal = S.pinPreset || 'diag';
      if (f.pinPresetSel.value !== wantVal) f.pinPresetSel.value = wantVal;
    }
    if (f.nudgeTargetSel) {
      const wantOpts = S.centerMat
        ? [['-1', '整图'], ['0', '⊕中心'], ['1', '↻外环']]
        : (has3
          ? [['-1', '整图'], ['0', '①号锚'], ['1', '②号锚'], ['2', '③号锚']]
          : [['-1', '整图'], ['0', '①号锚'], ['1', '②号锚']]);
      const sig = wantOpts.map(x => x.join(':')).join('|');
      if (f.nudgeTargetSel.dataset.optSig !== sig) {
        f.nudgeTargetSel.innerHTML = wantOpts.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
        f.nudgeTargetSel.dataset.optSig = sig;
      }
      const curVal = String(S.activePin);
      if (wantOpts.some(x => x[0] === curVal)) f.nudgeTargetSel.value = curVal;
      else f.nudgeTargetSel.value = '-1';
    }
    f.thirdPin.textContent = has3 ? '−③' : '＋③';
    f.thirdPin.classList.toggle('on', has3);
    f.xray.classList.toggle('on', S.xray);
    if (f.xrayRow) f.xrayRow.style.display = S.xray ? 'flex' : 'none';
    if (f.anaglyphBtn) f.anaglyphBtn.classList.toggle('on', S.anaglyph);
    if (f.autoBlinkBtn) f.autoBlinkBtn.classList.toggle('on', S.autoBlink);
    if (f.outlineBtn) f.outlineBtn.classList.toggle('on', S.outline);
    if (f.slowDrag) f.slowDrag.classList.toggle('on', S.slowDrag);
    f.pct.value = String(S.xrayPct);
    f.pctV.textContent = S.xrayPct + '%';
    f.stepBtn.textContent = S.stepMm + 'mm';
    if (f.bleedStep) f.bleedStep.textContent = S.bleedMm.toFixed(2) + 'mm';
    f.undo.disabled = !S.undoStack.length;
    f.undo.textContent = '撤销(' + S.undoStack.length + ')';
    f.magnet.checked = S.magnet;
    f.magnet.disabled = !bg;
    if (f.magnetWrap) {
      f.magnetWrap.classList.toggle('on', !!(S.magnet && bg));
      f.magnetWrap.style.opacity = bg ? '' : '.45';
    }
    f.lockScale.checked = S.lockScale;
    if (f.lockScaleWrap) f.lockScaleWrap.classList.toggle('on', !!S.lockScale);
    if (f.lockAngle) f.lockAngle.checked = S.lockAngle;
    if (f.lockAngleWrap) f.lockAngleWrap.classList.toggle('on', !!S.lockAngle);
    if (f.hudBadgeChk) f.hudBadgeChk.checked = S.showHudBadges;
    f.refBg.textContent = (bg && bg._emSnapRefBg) ? '取消底图' : '设底图';
    for (const b of UI.panelCtrl.body.querySelectorAll('[data-mode]')) b.classList.toggle('on', b.dataset.mode === S.mode);
    for (const b of UI.panelCtrl.body.querySelectorAll('[data-bleed]')) b.classList.toggle('on', Math.abs(parseFloat(b.dataset.bleed) - S.bleedMm) < 0.002);
    safe(() => compat().actions.render());
  }

  function onCanvasObjectMoving(opt) {
    ++transformRev;
    // 若相机快照刚被替换/重拍，立即释放上一轮残留的 centerMat 防止吸附到幽灵中心！
    ensureFreshSnapshotState({ silent: true, skipReschedule: true });
    // 直接在画布拖整图时，若开启了对齐磁吸且已有识别到的底材中心，自动轻吸到底材正中并显青色导引点！
    // 同时兼容官方(Ctrl/Cmd)与插件(Alt)的临时取消磁吸按键
    if (S.open && S.magnet && !dragPin && !(opt && opt.e && (opt.e.ctrlKey || opt.e.metaKey || opt.e.altKey)) && opt && opt.target && S.targets.length) {
      const t = opt.target;
      const isOur = S.targets.includes(t) || (/^activeSelection$/i.test(t.type || '') && t.getObjects && t.getObjects().some(o => S.targets.includes(o)));
      if (isOur) {
        const matCtr = S.centerMat && Number.isFinite(S.centerMat.cx)
          ? { x: S.centerMat.cx, y: S.centerMat.cy }
          : null;
        if (matCtr) {
          const fr = getTargetsFrame(S.targets);
          const unit = getPxPerMm();
          if (fr && Math.hypot(fr.center.x - matCtr.x, fr.center.y - matCtr.y) <= unit * 1.8) {
            const dx = matCtr.x - fr.center.x, dy = matCtr.y - fr.center.y;
            t.set({ left: (t.left || 0) + dx, top: (t.top || 0) + dy });
            t.setCoords && t.setCoords();
            liveSnapVis = { kind: 'corner', sx: matCtr.x, sy: matCtr.y };
          } else {
            liveSnapVis = null;
          }
        }
      }
    }
    syncPinsFromTarget();
  }
  function onTargetModified() {
    ++transformRev;
    liveSnapVis = null;
    syncPinsFromTarget();
    scheduleMetrics(240);
  }
  function onCanvasTopologyChange() {
    if (bgChangeTimer) clearTimeout(bgChangeTimer);
    bgChangeTimer = setTimeout(() => {
      bgChangeTimer = 0;
      if (!running) return;
      ensureFreshSnapshotState();
    }, 120);
  }
  function bindCanvasEvents(c, on) {
    if (!c) return;
    const fn = on ? 'on' : 'off';
    if (typeof c[fn] !== 'function') return;
    c[fn]('after:render', queueOverlay);
    c[fn]('object:moving', onCanvasObjectMoving);
    c[fn]('object:scaling', syncPinsFromTarget);
    c[fn]('object:rotating', syncPinsFromTarget);
    c[fn]('object:modified', onTargetModified);
    c[fn]('object:added', onCanvasTopologyChange);
    c[fn]('object:removed', onCanvasTopologyChange);
    c[fn]('selection:created', onCanvasSelect);
    c[fn]('selection:updated', onCanvasSelect);
  }
  function syncCanvas() {
    const cur = safe(() => compat().find.fabric());
    if (!cur || cur.disposed || cur.destroyed) return null;
    if (mc !== cur) {
      bindCanvasEvents(mc, false);
      mc = cur;
      bindCanvasEvents(mc, true);
      ensureFreshSnapshotState({ silent: true, skipReschedule: true });
    }
    return mc;
  }

  function isOpen() { return !!(S.open && UI.panelCtrl && UI.panelCtrl.isOpen()); }
  function openPanel() {
    if (!running || !editPage()) return;
    syncCanvas();
    ensureFreshSnapshotState({ silent: true, skipReschedule: true });
    if ((!UI.panelCtrl || !UI.node.isConnected) && !makePanel()) return;
    S.open = true;
    UI.panelCtrl.open();
    if (!S.pins.length && getDesignTargets(true).length) initPins('auto');
    else { renderOverlay(); syncUI(); }
  }
  function closePanel() { if (isOpen()) UI.panelCtrl.close(); else { S.open = false; restoreAll(); } }
  function toggle() { if (isOpen()) closePanel(); else openPanel(); }

  function start() {
    if (running) return;
    running = true;
    document.querySelectorAll('[data-em-snap-btn="1"]').forEach(el => el.remove());
    window.__EM_SNAP = EM.snap = api;
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointerdown', onPrePrint, true);
    window.addEventListener('mousedown', onRightMouseBlock, true);
    window.addEventListener('pointerdown', onRightMouseBlock, true);
    window.addEventListener('mouseup', onRightMouseBlock, true);
    window.addEventListener('pointerup', onRightMouseBlock, true);
    window.addEventListener('contextmenu', onContextWatch, true);
    window.addEventListener('resize', queueOverlay);
    offBridge = EM.on && EM.on('bridge:out', onBridgeOut);
    if (EM.hotkeys && typeof EM.hotkeys.register === 'function') {
      EM.hotkeys.register({
        id: 'snap-xray',
        label: '精准对齐 · 半透叠看',
        labelEn: 'Snap Align · X-Ray',
        pluginId: 'snap-align',
        page: ['editor2d', '2dStudio'],
        defaultCombo: 'Alt+X',
        run: () => { if (S.open && editPage()) toggleXray(); },
      });
      EM.hotkeys.register({
        id: 'snap-quad',
        label: '精准对齐 · 光学四角镜',
        labelEn: 'Snap Align · Quad Loupe',
        pluginId: 'snap-align',
        page: ['editor2d', '2dStudio'],
        defaultCombo: 'Alt+Q',
        run: () => { if (S.open && editPage()) { S.quadLoupe = !S.quadLoupe; renderQuadLoupe(); syncUI(); } },
      });
    }
    ticker = EM.every && EM.every(700, () => {
      if (!editPage() && (S.open || S.pins.length || S.xray)) closePanel();
    });
    safe(() => compat().patchPlugins());
  }
  function stop() {
    if (!running) return;
    running = false;
    if (dragPin && typeof dragPin.abort === 'function') dragPin.abort();
    restoreAll();
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('pointerdown', onPrePrint, true);
    window.removeEventListener('mousedown', onRightMouseBlock, true);
    window.removeEventListener('pointerdown', onRightMouseBlock, true);
    window.removeEventListener('mouseup', onRightMouseBlock, true);
    window.removeEventListener('pointerup', onRightMouseBlock, true);
    window.removeEventListener('contextmenu', onContextWatch, true);
    window.removeEventListener('resize', queueOverlay);
    if (offBridge) offBridge();
    if (ticker) ticker.stop();
    if (bgChangeTimer) { clearTimeout(bgChangeTimer); bgChangeTimer = 0; }
    if (metricsTimer) { clearTimeout(metricsTimer); metricsTimer = null; }
    bindCanvasEvents(mc, false);
    if (UI.overlay) { UI.overlay.remove(); UI.overlay = null; }
    if (UI.loupeWrap) { UI.loupeWrap.remove(); UI.loupeWrap = null; }
    if (UI.quadWrap) { UI.quadWrap.remove(); UI.quadWrap = null; UI.quadCvs = []; }
    if (UI.quadOrbitWrap) { UI.quadOrbitWrap.remove(); UI.quadOrbitWrap = null; UI.quadOrbitCvs = []; }
    if (UI.calloutWrap) { UI.calloutWrap.remove(); UI.calloutWrap = null; }
    if (UI.panelCtrl) UI.panelCtrl.destroy();
    UI.panelCtrl = UI.node = UI.fields = null;
    if (window.__EM_SNAP === api) delete window.__EM_SNAP;
    if (EM.snap === api) delete EM.snap;
    safe(() => compat().actions.render());
  }

  const api = {
    version: '7.0.0', state: S, host: UI, open: openPanel, close: closePanel, toggle, isOpen,
    initPins, autoAlign, centerAlign, levelToEdge, refreshMetrics, quickFixAngle, quickCalibrate, quickCenterAxis, quickSnapSide, scaleCenterMat, scaleByMm, exitCenterMode, toggleThirdPin, clearPins, toggleXray, setXray, setBlink, toggleAutoBlink, toggleAnaglyph, toggleWatchLoupe, cycleQuadLayout, nudgeActivePin, rotateFine, nudgeEdge, renderQuadLoupe, renderWatchCallouts, undo, restoreAll,
    _jsAlignMetrics: jsAlignMetrics, _jsLevelEdge: jsLevelEdge, _jsCenterAlign: jsCenterAlign, _computeGlobalAngle: computeGlobalAngle,
    _bitmapContentKey: bitmapContentKey, _ensureFreshSnapshotState: ensureFreshSnapshotState, __dispose: stop,
  };
  const def = {
    id: 'snap-align', name: '精准对齐',
    desc: '锚点磁吸、5路居中/沿边/二次套印与无损微出血',
    defaultOn: true, start, stop,
  };
  const plugins = EM.state && EM.state.plugins;
  if (Array.isArray(plugins)) {
    const i = plugins.findIndex(p => p && p.id === def.id);
    if (i >= 0) { safe(() => plugins[i].stop(EM)); plugins.splice(i, 1); }
  }
  EM.register(def);
})();
