/*!
 * eufyMake Studio - 实边吸附 & 去杂裁边 (tight-bounds v4.0.0)
 * -------------------------------------------------------------------------
 * 与 Studio 原生 AlignGuidLinePlugin「互补融合、单轴仲裁、零打架」设计：
 *   - 实心无废边普通图之间（0mm 紧贴）→ 自动让位给官方原生吸附，绝不画双线、绝不互相拉扯；
 *   - 仅在官方原生吸附的 5 大盲区精准接管，并自动清空该轴官方冲突参考线：
 *       1. 中空画框 / 矢量描边框「内孔实边」吸附（矩形/圆/椭圆/闭合路径采用数学解析 0.00px 精确扣半描边宽度）；
 *       2. 透明空边 PNG 图层「真实可见像素边缘」互吸（自动按缩放率动态收紧阈值 + 进入/脱离迟滞防抖）；
 *       3. 拖拽角点/边柄「缩放吸附 (object:scaling)」：拉大/缩小图层贴到画框内孔或邻图实边时咔哒锁定；
 *       4. 拼版「实边间距吸附」：支持 0mm 紧贴 / 2mm / 3mm / 5mm 真实可见边缘间距（带毫米标尺桥）；
 *       5. 非对称透明废边 PNG 相对打印画布的「真实视觉中心居中」吸附。
 *   - 独立「去杂裁边」分栏：去杂并裁紧 / 仅裁空边 / 仅清杂点(不裁图) / 全画布批量 + 独立撤销栈。
 */
(function () {
  'use strict';
  const EM = window.EM;
  if (!EM || !EM.register) return;
  const PLUGIN_ID = 'tight-bounds';
  const VERSION = '4.0.1';
  const HOST_ID = 'em-tight-bounds-chip';
  const STORE_KEY = 'em_tight_bounds_v4';

  if (window.__EM_TIGHT_BOUNDS && typeof window.__EM_TIGHT_BOUNDS.stop === 'function') {
    try { window.__EM_TIGHT_BOUNDS.stop(); } catch (_) {}
  }

  function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  const saved = loadPrefs();

  const S = {
    tab: saved.tab === 'clean' ? 'clean' : 'snap',
    // ---- 1) 实边吸附（纯几何，不改像素） ----
    enableSnap: saved.enableSnap !== false,
    snapOuter: saved.snapOuter !== false,
    snapHollow: saved.snapHollow !== false,
    snapScale: saved.snapScale !== false,        // 缩放手柄实时贴合内孔/实边
    snapWsCenter: saved.snapWsCenter !== false,  // 非对称废边 PNG 实边中心吸画布中心
    gapMm: [0, 2, 3, 5].includes(Number(saved.gapMm)) ? Number(saved.gapMm) : 0,
    showRealBox: !!saved.showRealBox,
    fitMode: saved.fitMode === 'cover' ? 'cover' : 'contain', // 'contain'(完整放入不超框) | 'cover'(贴满内框)
    innerOverlapMm: [0, 0.5, 1].includes(Number(saved.innerOverlapMm)) ? Number(saved.innerOverlapMm) : 0,
    swapRef: false,
    // ---- 2) 去杂裁边（像素清理/精裁） ----
    alphaThr: Number.isFinite(Number(saved.alphaThr)) ? Math.max(4, Math.min(40, Number(saved.alphaThr))) : 12,
    padPx: [0, 2, 4].includes(Number(saved.padPx)) ? Number(saved.padPx) : 0,
    autoPrompt: saved.autoPrompt !== false,
    // ---- 运行态 ----
    busy: false,
    hoverPreview: false,
    hoverInner: false,
    panelOpen: false,
  };

  function savePrefs() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        tab: S.tab,
        enableSnap: S.enableSnap,
        snapOuter: S.snapOuter,
        snapHollow: S.snapHollow,
        snapScale: S.snapScale,
        snapWsCenter: S.snapWsCenter,
        gapMm: S.gapMm,
        showRealBox: S.showRealBox,
        fitMode: S.fitMode,
        innerOverlapMm: S.innerOverlapMm,
        alphaThr: S.alphaThr,
        padPx: S.padPx,
        autoPrompt: S.autoPrompt,
      }));
    } catch (_) {}
  }

  const H = {
    host: null,
    shadow: null,
    panelCtrl: null,
    mc: null,
    curInfo: null,
    curInner: null,
    curPair: null,
    lastPairKey: '',
    snapGuides: [],          // [{ x1, y1, x2, y2, color, tag, kind:'line'|'bridge' }]
    snapGuideTimer: 0,
    lockX: null,             // 磁吸迟滞状态 { key, targetVal }
    lockY: null,
    rawMove: null,           // index-0 捕获的官方吸附前原始指针位置，用于无打架单轴仲裁
    rawScale: null,          // index-0 捕获的官方缩放吸附前原始几何，用于无打架缩放仲裁
    preHandlers: [],         // 通过 unshift 挂在队列头部的轻量快照监听（stop 时无痕清理）
    boxCache: new WeakMap(), // obj -> { sig, isVector, hasMargin, asymCenter, outer, rawOuter, inner }
    batchCount: 0,
    dismissed: new Map(),
    snapUndo: [],
    cleanUndo: [],
    scanTimer: 0,
    batchTimer: 0,
    scanEpoch: 0,
    started: false,
    boundMc: null,
    offHandlers: [],
  };

  const compat = () => window.EM505 || window.__EM505__;
  const page = () => compat()?.page?.() || EM?.page?.() || '';
  const is2d = () => { const p = page(); return p === 'editor2d' || p === '2dStudio'; };
  const toast = (m, ms) => { try { EM?.toast?.(m, ms); } catch (_) {} };
  const getCanvas = () => compat()?.find?.fabric?.() || window.__emFabric || null;

  function pxPerMm(mc) {
    try {
      const ws = (mc.getObjects() || []).find(o => o && o.id === 'workspace');
      if (ws && ws.width > 100 && ws.scaleX > 0) {
        const est = ws.scaleX * 10;
        if (est > 0.5 && est < 10) return est;
      }
      const dpi = mc.editor && typeof mc.editor.getCanvasDpi === 'function' ? mc.editor.getCanvasDpi() : 50;
      if (dpi > 10 && dpi < 600) return dpi / 25.4;
    } catch (_) {}
    return 50 / 25.4;
  }

  function getNativeAlignPlugin(mc) {
    try {
      const ed = mc && mc.editor;
      return (ed && ed.pluginMap && ed.pluginMap.AlignGuidLinePlugin) ||
        (ed && typeof ed.getPlugin === 'function' && ed.getPlugin('AlignGuidLinePlugin')) || null;
    } catch (_) { return null; }
  }

  // 当我方实边/内孔吸附在某轴锁定时，清空官方原生插件同轴的冲突辅助线，实现单轴仲裁、零双线打架
  function clearNativeGuidesOnAxes(mc, clearX, clearY) {
    const ag = getNativeAlignPlugin(mc);
    if (!ag) return;
    try {
      if (clearX && Array.isArray(ag.verticalLines)) ag.verticalLines.length = 0;
      if (clearY && Array.isArray(ag.horizontalLines)) ag.horizontalLines.length = 0;
    } catch (_) {}
  }

  // 缩放自适应屏幕吸附阈值（对齐官方手感：放大精修时自动收紧阈值，绝不强行扯偏）
  function dynamicSnapThreshold(mc) {
    const zoom = Math.max(0.15, (mc && mc.getZoom && mc.getZoom()) || 1);
    const screenPx = zoom <= 0.6 ? 6.5 : (zoom <= 1.5 ? 5.2 : (zoom <= 3.0 ? 4.0 : 3.0));
    return screenPx / zoom;
  }

  const NON_USER_ID_RE = /^(workspace\d*-|contour_|em[_-])/i;
  function isUserImage(o) {
    return !!(o && o.type === 'image' && o.id !== 'workspace' && !NON_USER_ID_RE.test(o.id || '') && !o._isCanvasBgHelper && !o._isSnapHelper);
  }

  const SNAP_TYPES = new Set(['image', 'path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'triangle', 'line', 'group', 'textbox', 'i-text', 'text']);
  function isSnapObject(o) {
    if (!o || !SNAP_TYPES.has(o.type)) return false;
    if (o.id === 'workspace' || NON_USER_ID_RE.test(o.id || '')) return false;
    if (o._isCanvasBgHelper || o._isSnapHelper || o.isWorkspace || o.excludeFromExport) return false;
    return true;
  }

  function selectedSnapObjects(mc) {
    if (!mc) return [];
    const o = mc.getActiveObject && mc.getActiveObject();
    if (!o) return [];
    if (o.type === 'activeSelection' && typeof o.getObjects === 'function') {
      return o.getObjects().filter(isSnapObject);
    }
    return isSnapObject(o) ? [o] : [];
  }

  function activeImage(mc) {
    const list = selectedSnapObjects(mc).filter(isUserImage);
    return list.length === 1 ? list[0] : null;
  }

  function shortLabel(o) {
    if (!o) return '图层';
    const raw = (o._layerName || o.name || '').trim();
    if (raw) {
      if (/^Vector Layer/i.test(raw)) return '矢量框';
      if (/^Texture Layer/i.test(raw)) return '浮雕图';
      if (/^Image Layer/i.test(raw)) return '图片' + raw.replace(/^Image Layer/i, '');
      return raw.length > 10 ? (raw.slice(0, 9) + '…') : raw;
    }
    if (o.type === 'image') return '图片';
    if (o.type === 'path' || o.type === 'rect' || o.type === 'circle' || o.type === 'ellipse' || o.type === 'polygon') return '形状框';
    if (/text/i.test(o.type || '')) return '文字';
    return '图层';
  }

  function loadImg(url) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('位图加载失败'));
      try { im.crossOrigin = 'anonymous'; } catch (_) {}
      im.src = url;
    });
  }

  async function readFullSource(img) {
    let origSrc = null;
    if (typeof img.getOriginalSrc === 'function') {
      try { origSrc = await img.getOriginalSrc(); } catch (_) {}
    }
    let bestEl = null;
    if (typeof origSrc === 'string' && origSrc) {
      try { bestEl = await loadImg(origSrc); } catch (_) {}
    }
    const cands = [bestEl, img._originalElement, img._dsBaseElement, img._element];
    let pick = null;
    for (const el of cands) {
      if (!el) continue;
      const w = el.naturalWidth || el.width || 0;
      const h = el.naturalHeight || el.height || 0;
      if (w > 0 && h > 0 && (!pick || w * h > pick.w * pick.h)) pick = { el, w, h };
    }
    if (!pick) return null;
    return { el: pick.el, w: pick.w, h: pick.h, origSrc };
  }

  /* ---- 快速高精度 Alpha 实边扫描 + 孤立杂点识别 + 中空画框内孔识别 ---- */
  function analyzeAlphaBounds(el, srcW, srcH, alphaThr, padPx) {
    const scale = Math.min(1, 1024 / Math.max(srcW, srcH));
    const sw = Math.max(4, Math.round(srcW * scale));
    const sh = Math.max(4, Math.round(srcH * scale));
    const cv = document.createElement('canvas');
    cv.width = sw; cv.height = sh;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, sw, sh);
    ctx.drawImage(el, 0, 0, sw, sh);
    const data = ctx.getImageData(0, 0, sw, sh).data;

    const n = sw * sh;
    const mask = new Uint8Array(n);
    let opaqueCount = 0;
    let rawMinX = sw, rawMinY = sh, rawMaxX = -1, rawMaxY = -1;
    let anyMinX = sw, anyMinY = sh, anyMaxX = -1, anyMaxY = -1;
    let ghostPx = 0;

    for (let y = 0; y < sh; y++) {
      const row = y * sw;
      for (let x = 0; x < sw; x++) {
        const a = data[(row + x) * 4 + 3];
        if (a > 0) {
          if (x < anyMinX) anyMinX = x;
          if (x > anyMaxX) anyMaxX = x;
          if (y < anyMinY) anyMinY = y;
          if (y > anyMaxY) anyMaxY = y;
        }
        if (a >= alphaThr) {
          mask[row + x] = 1;
          opaqueCount++;
          if (x < rawMinX) rawMinX = x;
          if (x > rawMaxX) rawMaxX = x;
          if (y < rawMinY) rawMinY = y;
          if (y > rawMaxY) rawMaxY = y;
        } else if (a > 0) {
          ghostPx++;
        }
      }
    }
    if (opaqueCount === 0 && anyMaxX < anyMinX) return { empty: true, wasted: false };
    if (opaqueCount === 0) {
      rawMinX = anyMinX; rawMaxX = anyMaxX; rawMinY = anyMinY; rawMaxY = anyMaxY;
    }

    const dustLimit = Math.min(18, Math.max(4, Math.round(n * 0.000025)));
    const vis = new Uint8Array(n);
    const keep = new Uint8Array(n);
    const queue = new Int32Array(n);
    let dustCount = 0;
    let minX = sw, minY = sh, maxX = -1, maxY = -1;

    for (let i = 0; i < n; i++) {
      if (!mask[i] || vis[i]) continue;
      let head = 0, tail = 0;
      queue[tail++] = i;
      vis[i] = 1;
      let cMinX = i % sw, cMaxX = cMinX, cMinY = (i / sw) | 0, cMaxY = cMinY;
      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % sw, cy = (cur / sw) | 0;
        if (cx < cMinX) cMinX = cx;
        if (cx > cMaxX) cMaxX = cx;
        if (cy < cMinY) cMinY = cy;
        if (cy > cMaxY) cMaxY = cy;
        if (cx > 0) { const nb = cur - 1; if (mask[nb] && !vis[nb]) { vis[nb] = 1; queue[tail++] = nb; } }
        if (cx + 1 < sw) { const nb = cur + 1; if (mask[nb] && !vis[nb]) { vis[nb] = 1; queue[tail++] = nb; } }
        if (cy > 0) { const nb = cur - sw; if (mask[nb] && !vis[nb]) { vis[nb] = 1; queue[tail++] = nb; } }
        if (cy + 1 < sh) { const nb = cur + sw; if (mask[nb] && !vis[nb]) { vis[nb] = 1; queue[tail++] = nb; } }
      }
      if (tail <= dustLimit && opaqueCount > tail * 8) {
        dustCount++;
      } else {
        for (let k = 0; k < tail; k++) keep[queue[k]] = 1;
        if (cMinX < minX) minX = cMinX;
        if (cMaxX > maxX) maxX = cMaxX;
        if (cMinY < minY) minY = cMinY;
        if (cMaxY > maxY) maxY = cMaxY;
      }
    }
    if (maxX < minX || maxY < minY) {
      minX = rawMinX; maxX = rawMaxX; minY = rawMinY; maxY = rawMaxY;
      dustCount = 0;
    }

    const inv = 1 / scale;
    const pad = Math.max(0, padPx | 0);

    function toFullBox(lx0, ly0, lx1, ly1) {
      const bx0 = Math.max(0, Math.floor(lx0 * inv) - pad);
      const by0 = Math.max(0, Math.floor(ly0 * inv) - pad);
      const bx1 = Math.min(srcW - 1, Math.ceil((lx1 + 1) * inv) - 1 + pad);
      const by1 = Math.min(srcH - 1, Math.ceil((ly1 + 1) * inv) - 1 + pad);
      const bcw = Math.max(1, bx1 - bx0 + 1);
      const bch = Math.max(1, by1 - by0 + 1);
      const wr = bcw / srcW, hr = bch / srcH, savedArea = 1 - wr * hr;
      const canTrim = (bcw < srcW || bch < srcH) && (srcW - bcw >= 2 || srcH - bch >= 2);
      const isWasted = (wr < 0.975 || hr < 0.975 || savedArea > 0.035) && (bcw < srcW - 2 || bch < srcH - 2);
      return { srcW, srcH, x0: bx0, y0: by0, cw: bcw, ch: bch, wRatio: wr, hRatio: hr, areaSaved: savedArea, canTrim, wasted: isWasted };
    }

    const cleanBox = toFullBox(minX, minY, maxX, maxY);
    const rawBox = toFullBox(anyMinX, anyMinY, anyMaxX, anyMaxY);

    // 4-连通内孔识别
    const ext = new Uint8Array(n);
    let qh = 0, qt = 0;
    const pushExt = (idx) => { if (!mask[idx] && !ext[idx]) { ext[idx] = 1; queue[qt++] = idx; } };
    for (let x = 0; x < sw; x++) { pushExt(x); pushExt((sh - 1) * sw + x); }
    for (let y = 1; y < sh - 1; y++) { pushExt(y * sw); pushExt(y * sw + sw - 1); }
    while (qh < qt) {
      const cur = queue[qh++];
      const cx = cur % sw, cy = (cur / sw) | 0;
      if (cx > 0) pushExt(cur - 1);
      if (cx + 1 < sw) pushExt(cur + 1);
      if (cy > 0) pushExt(cur - sw);
      if (cy + 1 < sh) pushExt(cur + sw);
    }
    const solidW = Math.max(1, maxX - minX + 1);
    const solidH = Math.max(1, maxY - minY + 1);
    const solidBoxArea = solidW * solidH;
    let bestHole = null;
    for (let i = 0; i < n; i++) {
      if (mask[i] || ext[i]) continue;
      let hh = 0, ht = 0;
      queue[ht++] = i;
      ext[i] = 1;
      let hx0 = i % sw, hx1 = hx0, hy0 = (i / sw) | 0, hy1 = hy0;
      while (hh < ht) {
        const cur = queue[hh++];
        const cx = cur % sw, cy = (cur / sw) | 0;
        if (cx < hx0) hx0 = cx;
        if (cx > hx1) hx1 = cx;
        if (cy < hy0) hy0 = cy;
        if (cy > hy1) hy1 = cy;
        if (cx > 0) { const nb = cur - 1; if (!mask[nb] && !ext[nb]) { ext[nb] = 1; queue[ht++] = nb; } }
        if (cx + 1 < sw) { const nb = cur + 1; if (!mask[nb] && !ext[nb]) { ext[nb] = 1; queue[ht++] = nb; } }
        if (cy > 0) { const nb = cur - sw; if (!mask[nb] && !ext[nb]) { ext[nb] = 1; queue[ht++] = nb; } }
        if (cy + 1 < sh) { const nb = cur + sw; if (!mask[nb] && !ext[nb]) { ext[nb] = 1; queue[ht++] = nb; } }
      }
      const hw = hx1 - hx0 + 1, hhPx = hy1 - hy0 + 1;
      if (ht >= solidBoxArea * 0.04 && hw >= solidW * 0.14 && hhPx >= solidH * 0.14) {
        if (!bestHole || ht > bestHole.area) bestHole = { area: ht, hx0, hy0, hx1, hy1 };
      }
    }
    let innerBox = null;
    if (bestHole) {
      const ix0 = Math.max(0, Math.floor(bestHole.hx0 * inv));
      const iy0 = Math.max(0, Math.floor(bestHole.hy0 * inv));
      const ix1 = Math.min(srcW - 1, Math.ceil((bestHole.hx1 + 1) * inv) - 1);
      const iy1 = Math.min(srcH - 1, Math.ceil((bestHole.hy1 + 1) * inv) - 1);
      innerBox = {
        srcW, srcH, x0: ix0, y0: iy0,
        cw: Math.max(1, ix1 - ix0 + 1),
        ch: Math.max(1, iy1 - iy0 + 1),
        areaRatio: bestHole.area / Math.max(1, solidBoxArea),
      };
    }

    return {
      empty: false,
      canTrim: cleanBox.canTrim,
      wasted: cleanBox.wasted,
      srcW, srcH,
      x0: cleanBox.x0, y0: cleanBox.y0, cw: cleanBox.cw, ch: cleanBox.ch,
      wRatio: cleanBox.wRatio, hRatio: cleanBox.hRatio, areaSaved: cleanBox.areaSaved,
      rawBox,
      dustCount,
      ghostPx,
      hasGhostAlpha: ghostPx > 0,
      keepMask: dustCount > 0 ? keep : null,
      maskW: sw, maskH: sh,
      innerBox,
    };
  }

  /* ---- 数学解析精确描边内外框（0.00px 误差：适用于 Studio 原生矩形/圆/椭圆/闭合矩形路径边框） ---- */
  function isTransparentFill(fill) {
    if (!fill) return true;
    const s = String(fill).trim().toLowerCase();
    return s === '' || s === 'transparent' || s === 'none' || /rgba\([^,]+,[^,]+,[^,]+,\s*0(?:\.0+)?\s*\)/.test(s);
  }
  function isVisibleStroke(obj) {
    if (!obj || !obj.stroke || !(Number(obj.strokeWidth) > 0)) return false;
    const s = String(obj.stroke).trim().toLowerCase();
    return s !== '' && s !== 'transparent' && s !== 'none';
  }
  function isAnalyticalRectPath(obj) {
    if (!obj || obj.type !== 'path' || !Array.isArray(obj.path) || obj.path.length < 4 || obj.path.length > 6) return false;
    const cmds = obj.path;
    const xs = new Set(), ys = new Set();
    let closed = false;
    for (const c of cmds) {
      const k = String(c[0] || '').toUpperCase();
      if (k === 'Z') { closed = true; continue; }
      if ((k === 'M' || k === 'L') && c.length >= 3) {
        xs.add(Math.round(c[1] * 10) / 10);
        ys.add(Math.round(c[2] * 10) / 10);
      } else {
        return false;
      }
    }
    return closed && xs.size === 2 && ys.size === 2;
  }

  function analyzeAnalyticalHollowVector(obj) {
    const isHollowShape = (obj.type === 'rect' || obj.type === 'circle' || obj.type === 'ellipse' || isAnalyticalRectPath(obj)) &&
      isTransparentFill(obj.fill) && isVisibleStroke(obj);
    if (!isHollowShape) return null;
    const w = obj.width || 0, h = obj.height || 0;
    const sx = Math.abs(obj.scaleX || 1) || 1;
    const sy = Math.abs(obj.scaleY || 1) || 1;
    const sw = Number(obj.strokeWidth) || 0;
    if (w < 1 || h < 1) return null;
    // Fabric 默认居中描边：向路径外扩 sw/2 为真实外边，向路径内缩 sw/2 为真实内孔边！
    const halfX = obj.strokeUniform ? (sw * 0.5) / sx : sw * 0.5;
    const halfY = obj.strokeUniform ? (sw * 0.5) / sy : sw * 0.5;
    const outerSpanW = w + 2 * halfX;
    const outerSpanH = h + 2 * halfY;
    const innerW = w - 2 * halfX;
    const innerH = h - 2 * halfY;
    if (innerW <= 2 || innerH <= 2) return null;

    const outer = {
      srcW: outerSpanW, srcH: outerSpanH,
      x0: 0, y0: 0, cw: outerSpanW, ch: outerSpanH,
      spanW: outerSpanW, spanH: outerSpanH,
      wasted: false,
    };
    const inner = {
      srcW: outerSpanW, srcH: outerSpanH,
      x0: 2 * halfX, y0: 2 * halfY, cw: innerW, ch: innerH,
      spanW: outerSpanW, spanH: outerSpanH,
      areaRatio: (innerW * innerH) / Math.max(1, outerSpanW * outerSpanH),
      analytical: true,
    };
    return { outer, rawOuter: outer, inner };
  }

  /* ---- 复杂矢量/SVG 图形无旋转栅格扫描（兜底不规则/花纹/圆角异形矢量边框） ---- */
  function analyzeVectorObject(obj) {
    const exact = analyzeAnalyticalHollowVector(obj);
    if (exact) return { ...exact.outer, rawBox: exact.rawOuter, innerBox: exact.inner, analytical: true };
    if (!obj || typeof obj.toCanvasElement !== 'function') return null;
    const sx = Math.abs(obj.scaleX || 1) || 1;
    const sy = Math.abs(obj.scaleY || 1) || 1;
    const w = obj.width || 0, h = obj.height || 0;
    if (w < 1 || h < 1) return null;
    const estMax = Math.max(w * sx, h * sy, 1);
    const mult = Math.min(2.5, Math.max(0.3, 480 / estMax));

    const oldAngle = obj.angle || 0;
    const oldFlipX = !!obj.flipX, oldFlipY = !!obj.flipY;
    let cv = null;
    try {
      obj.angle = 0; obj.flipX = false; obj.flipY = false;
      cv = obj.toCanvasElement({ multiplier: mult });
    } catch (_) {
      cv = null;
    } finally {
      obj.angle = oldAngle; obj.flipX = oldFlipX; obj.flipY = oldFlipY;
    }
    if (!cv || !cv.width || !cv.height) return null;
    const box = analyzeAlphaBounds(cv, cv.width, cv.height, 10, 0);
    if (!box || box.empty) return null;
    const spanW = (cv.width / mult) / sx;
    const spanH = (cv.height / mult) / sy;
    box.spanW = spanW; box.spanH = spanH;
    if (box.innerBox) { box.innerBox.spanW = spanW; box.innerBox.spanH = spanH; }
    if (box.rawBox) { box.rawBox.spanW = spanW; box.rawBox.spanH = spanH; }
    return box;
  }

  function quickBoxInfo(obj) {
    if (!isSnapObject(obj)) return null;
    if (obj.type === 'image') {
      const el = obj._element || obj._dsBaseElement || obj._originalElement;
      const w = el && (el.naturalWidth || el.width), h = el && (el.naturalHeight || el.height);
      if (!w || !h) return null;
      const sig = ['img', obj.id, w, h, obj._cacheHash || '', S.alphaThr].join('|');
      const prev = H.boxCache.get(obj);
      if (prev && prev.sig === sig) return prev;
      const box = analyzeAlphaBounds(el, w, h, S.alphaThr, 0);
      if (!box || box.empty) return null;
      // 计算该图是否真的含有透明空边（>1.5px）或非对称中心偏移（决定是否接管官方原生吸附）
      const mLeft = box.x0, mRight = box.srcW - (box.x0 + box.cw);
      const mTop = box.y0, mBot = box.srcH - (box.y0 + box.ch);
      const pxScale = Math.max(Math.abs(obj.scaleX || 1), Math.abs(obj.scaleY || 1), 0.01);
      const worldMinMargin = Math.max(mLeft, mRight, mTop, mBot) * ((obj.width || box.srcW) / box.srcW) * pxScale;
      const hasMargin = worldMinMargin > 1.2 || box.wasted;
      const cOffX = Math.abs((box.x0 + box.cw * 0.5) / box.srcW - 0.5) * (obj.width || box.srcW) * Math.abs(obj.scaleX || 1);
      const cOffY = Math.abs((box.y0 + box.ch * 0.5) / box.srcH - 0.5) * (obj.height || box.srcH) * Math.abs(obj.scaleY || 1);
      const asymCenter = cOffX > 1.2 || cOffY > 1.2;
      const rec = { sig, isVector: false, hasMargin, asymCenter, outer: box, rawOuter: box.rawBox, inner: box.innerBox || null };
      H.boxCache.set(obj, rec);
      return rec;
    }
    const sig = [
      'vec', obj.id,
      Math.round(obj.width || 0), Math.round(obj.height || 0),
      Math.round((obj.scaleX || 1) * 1000), Math.round((obj.scaleY || 1) * 1000),
      String(obj.fill || ''), String(obj.stroke || ''), Math.round((obj.strokeWidth || 0) * 1000),
      obj.strokeUniform ? 1 : 0,
    ].join('|');
    const prev = H.boxCache.get(obj);
    if (prev && prev.sig === sig) return prev;
    const box = analyzeVectorObject(obj);
    if (!box) return null;
    const rec = { sig, isVector: true, hasMargin: false, asymCenter: false, outer: box, rawOuter: box.rawBox, inner: box.innerBox || null };
    H.boxCache.set(obj, rec);
    return rec;
  }

  function computeWorldQuad(obj, box) {
    const spanW = box.spanW || obj.width || box.srcW;
    const spanH = box.spanH || obj.height || box.srcH;
    const u0 = box.x0 / box.srcW - 0.5;
    const v0 = box.y0 / box.srcH - 0.5;
    const u1 = (box.x0 + box.cw) / box.srcW - 0.5;
    const v1 = (box.y0 + box.ch) / box.srcH - 0.5;
    const m = typeof obj.calcTransformMatrix === 'function' ? obj.calcTransformMatrix() : [1, 0, 0, 1, 0, 0];
    const pt = (lx, ly) => ({ x: m[0] * lx + m[2] * ly + m[4], y: m[1] * lx + m[3] * ly + m[5] });
    return [
      pt(u0 * spanW, v0 * spanH),
      pt(u1 * spanW, v0 * spanH),
      pt(u1 * spanW, v1 * spanH),
      pt(u0 * spanW, v1 * spanH),
    ];
  }

  function quadToAabb(q) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of q) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    return { left: minX, right: maxX, top: minY, bottom: maxY, width: maxX - minX, height: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  }

  function worldAabbOfBox(obj, box) {
    return quadToAabb(computeWorldQuad(obj, box));
  }

  function rectsOverlap(a, b, margin) {
    const m = margin || 0;
    return !(a.right + m < b.left || a.left - m > b.right || a.bottom + m < b.top || a.top - m > b.bottom);
  }

  /* =====================================================================
   * 1) 实边吸附模块（互补融合官方吸附 · 迟滞防抖 · 缩放贴边 · 实边间距）
   * ===================================================================== */
  function resolveSelectedPair(mc) {
    const sel = selectedSnapObjects(mc);
    if (sel.length !== 2) {
      H.lastPairKey = '';
      S.swapRef = false;
      return null;
    }
    const key = sel[0].id + '|' + sel[1].id;
    if (key !== H.lastPairKey) {
      H.lastPairKey = key;
      const b0 = quickBoxInfo(sel[0]), b1 = quickBoxInfo(sel[1]);
      if (b1 && b1.inner && !(b0 && b0.inner)) S.swapRef = true;
      else S.swapRef = false;
    }
    const ref = S.swapRef ? sel[1] : sel[0];
    const move = S.swapRef ? sel[0] : sel[1];
    return { ref, move };
  }

  function findHollowPair(mc) {
    if (!mc) return null;
    const objs = (mc.getObjects() || []).filter(o => isSnapObject(o) && o.visible !== false);
    if (objs.length < 2) return null;
    const sel = selectedSnapObjects(mc);
    if (!sel.length) return null;

    if (sel.length === 2) {
      const b0 = quickBoxInfo(sel[0]), b1 = quickBoxInfo(sel[1]);
      if (b0 && b0.inner && b1 && !b1.inner) return { frame: sel[0], photo: sel[1], frameInfo: b0, photoInfo: b1 };
      if (b1 && b1.inner && b0 && !b0.inner) return { frame: sel[1], photo: sel[0], frameInfo: b1, photoInfo: b0 };
      if (b0 && b0.inner && b1 && b1.inner) {
        const a0 = worldAabbOfBox(sel[0], b0.inner);
        const a1 = worldAabbOfBox(sel[1], b1.inner);
        return (a0.width * a0.height >= a1.width * a1.height)
          ? { frame: sel[0], photo: sel[1], frameInfo: b0, photoInfo: b1 }
          : { frame: sel[1], photo: sel[0], frameInfo: b1, photoInfo: b0 };
      }
      return null;
    }
    if (sel.length > 2) return null;
    const cur = sel[0];
    const curB = quickBoxInfo(cur);
    if (!curB) return null;
    const curAabb = worldAabbOfBox(cur, curB.outer);
    if (curB.inner) {
      const inAabb = worldAabbOfBox(cur, curB.inner);
      let best = null, bestScore = -1;
      for (const other of objs) {
        if (other === cur) continue;
        const ob = quickBoxInfo(other);
        if (!ob) continue;
        const oAabb = worldAabbOfBox(other, ob.outer);
        if (!rectsOverlap(inAabb, oAabb, 32)) continue;
        const ix = Math.max(0, Math.min(inAabb.right, oAabb.right) - Math.max(inAabb.left, oAabb.left));
        const iy = Math.max(0, Math.min(inAabb.bottom, oAabb.bottom) - Math.max(inAabb.top, oAabb.top));
        const score = ix * iy + (ob.inner ? 0 : 1000) + (other.type === 'image' ? 500 : 0);
        if (score > bestScore) { bestScore = score; best = { frame: cur, photo: other, frameInfo: curB, photoInfo: ob }; }
      }
      return best;
    } else {
      let best = null, bestScore = -1;
      for (const other of objs) {
        if (other === cur) continue;
        const ob = quickBoxInfo(other);
        if (!ob || !ob.inner) continue;
        const inAabb = worldAabbOfBox(other, ob.inner);
        if (!rectsOverlap(curAabb, inAabb, 32)) continue;
        const ix = Math.max(0, Math.min(curAabb.right, inAabb.right) - Math.max(curAabb.left, inAabb.left));
        const iy = Math.max(0, Math.min(curAabb.bottom, inAabb.bottom) - Math.max(curAabb.top, inAabb.top));
        const score = ix * iy;
        if (score > bestScore) { bestScore = score; best = { frame: other, photo: cur, frameInfo: ob, photoInfo: curB }; }
      }
      return best;
    }
  }

  function pushSnapUndo(target, label) {
    H.snapUndo.push({
      kind: 'geom',
      id: target.id,
      label: label || '实边吸附',
      geom: {
        left: target.left, top: target.top,
        scaleX: target.scaleX, scaleY: target.scaleY,
        angle: target.angle || 0,
      },
    });
    if (H.snapUndo.length > 20) H.snapUndo.shift();
  }

  /* ---- 1 键画框内边贴合：支持「完整放入(不超框)」与「贴满内框(防留空)」+ 0/+0.5/+1.0mm ---- */
  function fitToHollowFrame(which) {
    const mc = getCanvas();
    if (!mc || S.busy) return;
    const pair = findHollowPair(mc);
    if (!pair) {
      toast('未检测到中空画框与图案（支持透明 PNG 框或矢量透明填充描边框，叠放或双选后重试）');
      return;
    }
    const { frame, photo, frameInfo, photoInfo } = pair;
    const mode = which === 'frame' ? 'frame' : 'photo';
    const target = mode === 'photo' ? photo : frame;
    const ppm = pxPerMm(mc);
    const overlapPx = Math.max(0, Number(S.innerOverlapMm) || 0) * ppm;

    const act = mc.getActiveObject && mc.getActiveObject();
    if (act && act.type === 'activeSelection') mc.discardActiveObject();

    const inRect = worldAabbOfBox(frame, frameInfo.inner);
    const phRect = worldAabbOfBox(photo, photoInfo.outer);
    if (inRect.width < 4 || inRect.height < 4 || phRect.width < 4 || phRect.height < 4) {
      toast('尺寸异常，无法自动贴合内框');
      return;
    }

    pushSnapUndo(target, mode === 'photo' ? '图贴入框内' : '框缩贴图边');

    if (mode === 'photo') {
      const wantW = inRect.width + 2 * overlapPx;
      const wantH = inRect.height + 2 * overlapPx;
      // contain = 完整放入框内不超出一像素；cover = 铺满内框无留空
      const k = S.fitMode === 'cover'
        ? Math.max(wantW / phRect.width, wantH / phRect.height)
        : Math.min(wantW / phRect.width, wantH / phRect.height);
      const oldC = photo.getCenterPoint();
      const offX = (phRect.cx - oldC.x) * k;
      const offY = (phRect.cy - oldC.y) * k;
      photo.set({ scaleX: (photo.scaleX || 1) * k, scaleY: (photo.scaleY || 1) * k });
      const newC = photo.getCenterPoint();
      newC.x = inRect.cx - offX;
      newC.y = inRect.cy - offY;
      photo.setPositionByOrigin(newC, 'center', 'center');
      photo.setCoords();
      H.boxCache.delete(photo);
      notifyStudioObjectChanged(photo, mc);
      const fitTxt = S.fitMode === 'cover' ? '贴满内框' : '完整放入框内';
      toast('已将「' + shortLabel(photo) + '」' + fitTxt + (S.innerOverlapMm > 0 ? ('（内叠 +' + S.innerOverlapMm.toFixed(1) + 'mm）') : '（0mm 精准齐边）'));
    } else {
      const wantInW = Math.max(4, phRect.width - 2 * overlapPx);
      const wantInH = Math.max(4, phRect.height - 2 * overlapPx);
      const k = S.fitMode === 'cover'
        ? Math.min(wantInW / inRect.width, wantInH / inRect.height)
        : Math.max(wantInW / inRect.width, wantInH / inRect.height);
      const oldC = frame.getCenterPoint();
      const offX = (inRect.cx - oldC.x) * k;
      const offY = (inRect.cy - oldC.y) * k;
      frame.set({ scaleX: (frame.scaleX || 1) * k, scaleY: (frame.scaleY || 1) * k });
      const newC = frame.getCenterPoint();
      newC.x = phRect.cx - offX;
      newC.y = phRect.cy - offY;
      frame.setPositionByOrigin(newC, 'center', 'center');
      frame.setCoords();
      H.boxCache.delete(frame);
      notifyStudioObjectChanged(frame, mc);
      toast('已将「' + shortLabel(frame) + '」内孔精准贴合「' + shortLabel(photo) + '」实边');
    }
    scheduleScan(120);
    renderPanel();
  }

  /* ---- 双选一键实边对齐：基准(不动) → 移动对象（融合实边间距） ---- */
  function alignPairRealEdges(action) {
    const mc = getCanvas();
    if (!mc || S.busy) return;
    const pair = resolveSelectedPair(mc);
    if (!pair) {
      toast('请按住 Shift 选中任意 2 个图层（图片或形状边框均可）');
      return;
    }
    const { ref, move } = pair;
    mc.discardActiveObject();
    const rb = quickBoxInfo(ref), mb = quickBoxInfo(move);
    if (!rb || !mb) { toast('无法识别选中图层的实边'); return; }
    const useRefInner = !!(rb.inner && !mb.inner && action !== 'abut');
    const ra = worldAabbOfBox(ref, useRefInner ? rb.inner : rb.outer);
    const ma = worldAabbOfBox(move, mb.outer);
    const gapPx = (Number(S.gapMm) || 0) * pxPerMm(mc);
    let dx = 0, dy = 0, label = '';
    if (action === 'left') { dx = ra.left - ma.left; label = useRefInner ? '贴合框内左边' : '实边左对齐'; }
    else if (action === 'top') { dy = ra.top - ma.top; label = useRefInner ? '贴合框内顶边' : '实边顶对齐'; }
    else if (action === 'center') { dx = ra.cx - ma.cx; dy = ra.cy - ma.cy; label = useRefInner ? '居中入框内' : '实边中心重合'; }
    else if (action === 'abut') {
      dx = (ra.right + gapPx) - ma.left;
      dy = ra.cy - ma.cy;
      label = S.gapMm > 0 ? ('实边留缝 ' + S.gapMm + 'mm') : '实边零缝隙紧贴';
    }
    if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05) {
      toast('两对象实边已处于齐平状态');
      return;
    }
    pushSnapUndo(move, label);
    move.set({ left: (move.left || 0) + dx, top: (move.top || 0) + dy });
    move.setCoords();
    notifyStudioObjectChanged(move, mc);
    mc.setActiveObject(move);
    mc.requestRenderAll();
    toast('已将「' + shortLabel(move) + '」' + label + '（基准「' + shortLabel(ref) + '」不动）');
    scheduleScan(100);
    renderPanel();
  }

  /* ---- 拖拽实时磁吸：index-0 捕获原始位置 → 官方让位/单轴仲裁 → 迟滞防抖 → 实边间距/废边居中 ---- */
  function onPreObjectMoving(ev) {
    const obj = ev && ev.target;
    if (!H.started || !S.enableSnap || !isSnapObject(obj)) { H.rawMove = null; return; }
    H.rawMove = { target: obj, left: obj.left || 0, top: obj.top || 0 };
  }

  function onObjectMoving(ev) {
    const raw = H.rawMove;
    H.rawMove = null;
    if (!H.started || !S.enableSnap || (!S.snapHollow && !S.snapOuter && !S.snapWsCenter) || !H.mc || !is2d()) return;
    // 同时兼容官方(Ctrl/Cmd)与插件(Alt)的临时禁用磁吸按键
    if (ev && ev.e && (ev.e.altKey || ev.e.ctrlKey || ev.e.metaKey)) { H.snapGuides = []; H.lockX = H.lockY = null; return; }
    const obj = ev && ev.target;
    if (!isSnapObject(obj)) return;
    const myInfo = quickBoxInfo(obj);
    if (!myInfo) return;
    const mc = H.mc;
    const others = (mc.getObjects() || []).filter(o => o !== obj && isSnapObject(o) && o.visible !== false);

    const enterThr = dynamicSnapThreshold(mc);
    const exitThr = enterThr * 1.45;
    const reach = 260 / Math.max(0.2, (mc.getZoom && mc.getZoom()) || 1);
    const ppm = pxPerMm(mc);
    const gapPx = (Number(S.gapMm) || 0) * ppm;

    // 基于官方 AlignGuidLinePlugin 介入前的「原始指针坐标」评估我方盲区吸附，避免被官方外框误吸拉偏！
    const rawLeft = (raw && raw.target === obj) ? raw.left : (obj.left || 0);
    const rawTop = (raw && raw.target === obj) ? raw.top : (obj.top || 0);
    const shiftX = rawLeft - (obj.left || 0);
    const shiftY = rawTop - (obj.top || 0);
    const shiftAabb = (a) => (shiftX || shiftY) ? {
      left: a.left + shiftX, right: a.right + shiftX,
      top: a.top + shiftY, bottom: a.bottom + shiftY,
      width: a.width, height: a.height,
      cx: a.cx + shiftX, cy: a.cy + shiftY,
    } : a;

    const myOuter = shiftAabb(worldAabbOfBox(obj, myInfo.outer));
    const myInner = myInfo.inner ? shiftAabb(worldAabbOfBox(obj, myInfo.inner)) : null;

    let bestX = null; // { d, score, key, guide }
    let bestY = null;

    const considerX = (key, a, b, prio, guide) => {
      const d = b - a;
      const ad = Math.abs(d);
      const thr = (H.lockX && H.lockX.key === key) ? exitThr : enterThr;
      if (ad > thr) return;
      // 优先级权重：中空内孔(0) < 透明实边(1) < 画布居中(2)
      const score = ad + prio * (enterThr * 0.35);
      if (!bestX || score < bestX.score) bestX = { d, score, key, guide };
    };
    const considerY = (key, a, b, prio, guide) => {
      const d = b - a;
      const ad = Math.abs(d);
      const thr = (H.lockY && H.lockY.key === key) ? exitThr : enterThr;
      if (ad > thr) return;
      const score = ad + prio * (enterThr * 0.35);
      if (!bestY || score < bestY.score) bestY = { d, score, key, guide };
    };

    for (const other of others) {
      const ob = quickBoxInfo(other);
      if (!ob) continue;
      const oOuter = worldAabbOfBox(other, ob.outer);
      const oInner = ob.inner ? worldAabbOfBox(other, ob.inner) : null;
      const oid = other.id || 'o';

      // 1) 中空画框 / 矢量描边框内孔吸附（官方完全盲区 → 最高优先级 0；兼容框内含镂空图）
      let hPair = null;
      if (S.snapHollow) {
        if (myInner && !oInner) hPair = [myInner, oOuter];
        else if (!myInner && oInner) hPair = [myOuter, oInner];
        else if (myInner && oInner) {
          const myA = myOuter.width * myOuter.height, oA = oOuter.width * oOuter.height;
          if (oA > myA * 1.08) hPair = [myOuter, oInner];
          else if (myA > oA * 1.08) hPair = [myInner, oOuter];
        }
      }
      if (hPair) {
        const aBox = hPair[0], bBox = hPair[1];
        if (rectsOverlap(aBox, bBox, 14)) {
          const tMin = Math.min(aBox.top, bBox.top), bMax = Math.max(aBox.bottom, bBox.bottom);
          const lMin = Math.min(aBox.left, bBox.left), rMax = Math.max(aBox.right, bBox.right);
          considerX(oid + ':inL', aBox.left, bBox.left, 0, { x1: bBox.left, y1: tMin - 10, x2: bBox.left, y2: bMax + 10, color: '#0284c7', tag: '内边左齐' });
          considerX(oid + ':inR', aBox.right, bBox.right, 0, { x1: bBox.right, y1: tMin - 10, x2: bBox.right, y2: bMax + 10, color: '#0284c7', tag: '内边右齐' });
          considerX(oid + ':inCX', aBox.cx, bBox.cx, 0, { x1: bBox.cx, y1: tMin - 10, x2: bBox.cx, y2: bMax + 10, color: '#0284c7', tag: '内边居中' });
          considerY(oid + ':inT', aBox.top, bBox.top, 0, { x1: lMin - 10, y1: bBox.top, x2: rMax + 10, y2: bBox.top, color: '#0284c7', tag: '内边顶齐' });
          considerY(oid + ':inB', aBox.bottom, bBox.bottom, 0, { x1: lMin - 10, y1: bBox.bottom, x2: rMax + 10, y2: bBox.bottom, color: '#0284c7', tag: '内边底齐' });
          considerY(oid + ':inCY', aBox.cy, bBox.cy, 0, { x1: lMin - 10, y1: bBox.cy, x2: rMax + 10, y2: bBox.cy, color: '#0284c7', tag: '内边居中' });
        }
      }

      // 2) 透明空边实边互吸 & 拼版实边间距吸附
      // 关键融合原则：若双方均为无透明废边的普通图且未开启间距（gapMm=0），直接让位给官方原生吸附，绝不双线打架！
      if (S.snapOuter && (myInfo.hasMargin || ob.hasMargin || S.gapMm > 0)) {
        const yGap = Math.max(myOuter.top - oOuter.bottom, oOuter.top - myOuter.bottom);
        if (yGap < reach) {
          const tMin = Math.min(myOuter.top, oOuter.top), bMax = Math.max(myOuter.bottom, oOuter.bottom);
          const midY = (Math.max(myOuter.top, oOuter.top) + Math.min(myOuter.bottom, oOuter.bottom)) * 0.5 || ((myOuter.cy + oOuter.cy) * 0.5);
          if (myInfo.hasMargin || ob.hasMargin) {
            considerX(oid + ':exL', myOuter.left, oOuter.left, 1, { x1: oOuter.left, y1: tMin - 10, x2: oOuter.left, y2: bMax + 10, color: '#059669', tag: '实边左齐' });
            considerX(oid + ':exR', myOuter.right, oOuter.right, 1, { x1: oOuter.right, y1: tMin - 10, x2: oOuter.right, y2: bMax + 10, color: '#059669', tag: '实边右齐' });
            considerX(oid + ':exCX', myOuter.cx, oOuter.cx, 1, { x1: oOuter.cx, y1: tMin - 10, x2: oOuter.cx, y2: bMax + 10, color: '#059669', tag: '实边居中' });
          }
          // 实边紧贴 / 设定毫米间距吸附
          const gTag = S.gapMm > 0 ? ('实边 ' + S.gapMm + 'mm') : '实边紧贴';
          considerX(oid + ':abLR', myOuter.left, oOuter.right + gapPx, 1, gapPx > 0
            ? { x1: oOuter.right, y1: midY, x2: oOuter.right + gapPx, y2: midY, color: '#0d9488', tag: gTag, kind: 'bridge' }
            : { x1: oOuter.right, y1: tMin - 10, x2: oOuter.right, y2: bMax + 10, color: '#0d9488', tag: gTag });
          considerX(oid + ':abRL', myOuter.right, oOuter.left - gapPx, 1, gapPx > 0
            ? { x1: oOuter.left - gapPx, y1: midY, x2: oOuter.left, y2: midY, color: '#0d9488', tag: gTag, kind: 'bridge' }
            : { x1: oOuter.left, y1: tMin - 10, x2: oOuter.left, y2: bMax + 10, color: '#0d9488', tag: gTag });
        }
        const xGap = Math.max(myOuter.left - oOuter.right, oOuter.left - myOuter.right);
        if (xGap < reach) {
          const lMin = Math.min(myOuter.left, oOuter.left), rMax = Math.max(myOuter.right, oOuter.right);
          const midX = (Math.max(myOuter.left, oOuter.left) + Math.min(myOuter.right, oOuter.right)) * 0.5 || ((myOuter.cx + oOuter.cx) * 0.5);
          if (myInfo.hasMargin || ob.hasMargin) {
            considerY(oid + ':exT', myOuter.top, oOuter.top, 1, { x1: lMin - 10, y1: oOuter.top, x2: rMax + 10, y2: oOuter.top, color: '#059669', tag: '实边顶齐' });
            considerY(oid + ':exB', myOuter.bottom, oOuter.bottom, 1, { x1: lMin - 10, y1: oOuter.bottom, x2: rMax + 10, y2: oOuter.bottom, color: '#059669', tag: '实边底齐' });
            considerY(oid + ':exCY', myOuter.cy, oOuter.cy, 1, { x1: lMin - 10, y1: oOuter.cy, x2: rMax + 10, y2: oOuter.cy, color: '#059669', tag: '实边居中' });
          }
          const gTag = S.gapMm > 0 ? ('实边 ' + S.gapMm + 'mm') : '实边紧贴';
          considerY(oid + ':abTB', myOuter.top, oOuter.bottom + gapPx, 1, gapPx > 0
            ? { x1: midX, y1: oOuter.bottom, x2: midX, y2: oOuter.bottom + gapPx, color: '#0d9488', tag: gTag, kind: 'bridge' }
            : { x1: lMin - 10, y1: oOuter.bottom, x2: rMax + 10, y2: oOuter.bottom, color: '#0d9488', tag: gTag });
          considerY(oid + ':abBT', myOuter.bottom, oOuter.top - gapPx, 1, gapPx > 0
            ? { x1: midX, y1: oOuter.top - gapPx, x2: midX, y2: oOuter.top, color: '#0d9488', tag: gTag, kind: 'bridge' }
            : { x1: lMin - 10, y1: oOuter.top, x2: rMax + 10, y2: oOuter.top, color: '#0d9488', tag: gTag });
        }
      }
    }

    // 3) 非对称透明废边 PNG 的「真实画面中心 → 画布/台面中心」居中吸附（官方按废边居中会偏歪）
    if (S.snapWsCenter && myInfo.asymCenter) {
      const ws = (mc.getObjects() || []).find(o => o && o.id === 'workspace');
      if (ws && typeof ws.getCenterPoint === 'function') {
        const wc = ws.getCenterPoint();
        const wsH = (ws.height || 400) * Math.abs(ws.scaleY || 1);
        const wsW = (ws.width || 400) * Math.abs(ws.scaleX || 1);
        considerX('ws:cx', myOuter.cx, wc.x, 2, { x1: wc.x, y1: wc.y - wsH * 0.48, x2: wc.x, y2: wc.y + wsH * 0.48, color: '#7c3aed', tag: '实边画布中线' });
        considerY('ws:cy', myOuter.cy, wc.y, 2, { x1: wc.x - wsW * 0.48, y1: wc.y, x2: wc.x + wsW * 0.48, y2: wc.y, color: '#7c3aed', tag: '实边画布中线' });
      }
    }

    const guides = [];
    if (bestX) {
      // 从原始未拉偏位置 rawLeft 精准落位，彻底杜绝官方外框误吸干扰！
      obj.set('left', rawLeft + bestX.d);
      H.lockX = { key: bestX.key };
      guides.push(bestX.guide);
    } else {
      H.lockX = null;
    }
    if (bestY) {
      obj.set('top', rawTop + bestY.d);
      H.lockY = { key: bestY.key };
      guides.push(bestY.guide);
    } else {
      H.lockY = null;
    }

    if (guides.length) {
      obj.setCoords();
      clearNativeGuidesOnAxes(mc, !!bestX, !!bestY);
      H.snapGuides = guides;
      if (H.snapGuideTimer) clearTimeout(H.snapGuideTimer);
      H.snapGuideTimer = setTimeout(() => { H.snapGuides = []; H.mc && H.mc.requestRenderAll(); }, 550);
    } else if (H.snapGuides.length) {
      H.snapGuides = [];
    }
  }

  /* ---- 拖拽角点/边柄「缩放实边/内孔吸附 (object:scaling)」 ---- */
  function onPreObjectScaling(ev) {
    const obj = ev && ev.target;
    if (!H.started || !S.enableSnap || !S.snapScale || !isSnapObject(obj)) { H.rawScale = null; return; }
    H.rawScale = { target: obj, left: obj.left || 0, top: obj.top || 0, scaleX: obj.scaleX || 1, scaleY: obj.scaleY || 1 };
  }

  function onObjectScaling(ev) {
    const raw = H.rawScale;
    H.rawScale = null;
    if (!H.started || !S.enableSnap || !S.snapScale || (!S.snapHollow && !S.snapOuter) || !H.mc || !is2d()) return;
    if (ev && ev.e && (ev.e.altKey || ev.e.ctrlKey || ev.e.metaKey)) { H.snapGuides = []; return; }
    const obj = ev && ev.target;
    const tr = ev && ev.transform;
    if (!isSnapObject(obj) || !tr || !tr.corner) return;
    if (Math.abs((obj.angle || 0) % 360) > 0.5) return;

    const mc = H.mc;
    const others = (mc.getObjects() || []).filter(o => o !== obj && isSnapObject(o) && o.visible !== false);
    if (!others.length) return;

    // 暂存官方可能已修改的缩放结果，回到原始指针缩放态精确检测盲区边；未命中时无损还原官方结果
    const natState = { left: obj.left, top: obj.top, scaleX: obj.scaleX, scaleY: obj.scaleY };
    const hasRaw = !!(raw && raw.target === obj);
    if (hasRaw) {
      obj.set({ left: raw.left, top: raw.top, scaleX: raw.scaleX, scaleY: raw.scaleY });
      H.boxCache.delete(obj);
    }
    const myInfo = quickBoxInfo(obj);
    if (!myInfo) {
      if (hasRaw) obj.set(natState);
      return;
    }

    const corner = tr.corner; // 'tl','tr','bl','br','ml','mr','mt','mb'
    const dragL = corner.includes('l');
    const dragR = corner.includes('r');
    const dragT = corner.includes('t');
    const dragB = corner.includes('b');
    const isCorner = (dragL || dragR) && (dragT || dragB);
    const thr = dynamicSnapThreshold(mc) * 1.1;

    const myOuter = worldAabbOfBox(obj, myInfo.outer);
    const myInner = myInfo.inner ? worldAabbOfBox(obj, myInfo.inner) : null;
    const myBox = myInner || myOuter;
    if (myBox.width < 4 || myBox.height < 4) {
      if (hasRaw) obj.set(natState);
      return;
    }

    const anchorX = dragL ? myBox.right : (dragR ? myBox.left : myBox.cx);
    const anchorY = dragT ? myBox.bottom : (dragB ? myBox.top : myBox.cy);
    const uniformStroke = (myInfo.inner && myInfo.inner.analytical && obj.strokeUniform) ? (Number(obj.strokeWidth) || 0) : 0;

    let best = null;
    for (const other of others) {
      const ob = quickBoxInfo(other);
      if (!ob) continue;
      const oOuter = worldAabbOfBox(other, ob.outer);
      const oInner = ob.inner ? worldAabbOfBox(other, ob.inner) : null;
      const isHollowPair = S.snapHollow && ((myInner && !oInner) || (!myInner && oInner));
      if (!isHollowPair && !(S.snapOuter && (myInfo.hasMargin || ob.hasMargin))) continue;
      const tBox = isHollowPair ? (myInner ? oOuter : oInner) : oOuter;
      if (!rectsOverlap(myBox, tBox, 64)) continue;

      const color = isHollowPair ? '#0284c7' : '#059669';
      const tag = isHollowPair ? '缩放贴内边' : '缩放贴实边';
      const tMin = Math.min(myBox.top, tBox.top), bMax = Math.max(myBox.bottom, tBox.bottom);
      const lMin = Math.min(myBox.left, tBox.left), rMax = Math.max(myBox.right, tBox.right);

      const tryEdgeX = (curEdge, targetEdge) => {
        const err = Math.abs(targetEdge - curEdge);
        if (err > thr) return;
        const curSpan = Math.abs(curEdge - anchorX);
        const newSpan = Math.abs(targetEdge - anchorX);
        if (curSpan < 4 || newSpan < 4) return;
        const f = uniformStroke ? ((newSpan + uniformStroke) / (curSpan + uniformStroke)) : (newSpan / curSpan);
        if (f < 0.7 || f > 1.4) return;
        if (!best || err < best.absErr) {
          best = { absErr: err, axis: 'x', f, guide: { x1: targetEdge, y1: tMin - 10, x2: targetEdge, y2: bMax + 10, color, tag } };
        }
      };
      const tryEdgeY = (curEdge, targetEdge) => {
        const err = Math.abs(targetEdge - curEdge);
        if (err > thr) return;
        const curSpan = Math.abs(curEdge - anchorY);
        const newSpan = Math.abs(targetEdge - anchorY);
        if (curSpan < 4 || newSpan < 4) return;
        const f = uniformStroke ? ((newSpan + uniformStroke) / (curSpan + uniformStroke)) : (newSpan / curSpan);
        if (f < 0.7 || f > 1.4) return;
        if (!best || err < best.absErr) {
          best = { absErr: err, axis: 'y', f, guide: { x1: lMin - 10, y1: targetEdge, x2: rMax + 10, y2: targetEdge, color, tag } };
        }
      };

      if (dragL) { tryEdgeX(myBox.left, tBox.left); if (!isHollowPair) tryEdgeX(myBox.left, tBox.right); }
      if (dragR) { tryEdgeX(myBox.right, tBox.right); if (!isHollowPair) tryEdgeX(myBox.right, tBox.left); }
      if (dragT) { tryEdgeY(myBox.top, tBox.top); if (!isHollowPair) tryEdgeY(myBox.top, tBox.bottom); }
      if (dragB) { tryEdgeY(myBox.bottom, tBox.bottom); if (!isHollowPair) tryEdgeY(myBox.bottom, tBox.top); }
    }

    if (!best) {
      if (hasRaw) obj.set(natState);
      if (H.snapGuides.length) H.snapGuides = [];
      return;
    }

    const fx = (isCorner || best.axis === 'x') ? best.f : 1;
    const fy = (isCorner || best.axis === 'y') ? best.f : 1;
    const oldC = obj.getCenterPoint();
    const newC = {
      x: anchorX + (oldC.x - anchorX) * fx,
      y: anchorY + (oldC.y - anchorY) * fy,
    };
    obj.set({ scaleX: (obj.scaleX || 1) * fx, scaleY: (obj.scaleY || 1) * fy });
    obj.setPositionByOrigin(newC, 'center', 'center');
    obj.setCoords();
    H.boxCache.delete(obj);
    clearNativeGuidesOnAxes(mc, best.axis === 'x', best.axis === 'y');
    H.snapGuides = [best.guide];
    if (H.snapGuideTimer) clearTimeout(H.snapGuideTimer);
    H.snapGuideTimer = setTimeout(() => { H.snapGuides = []; H.mc && H.mc.requestRenderAll(); }, 550);
  }

  /* =====================================================================
   * 2) 去杂裁边模块（纯位图像素清理 / 原位零位移裁边，同步裁剪高度图）
   * ===================================================================== */
  function objSig(img) {
    return [
      img.id,
      Math.round(img.width || 0), Math.round(img.height || 0),
      Math.round((img.scaleX || 1) * 1000), Math.round((img.scaleY || 1) * 1000),
      img._cacheHash || '', img._cacheGrayHash || '',
      S.padPx, S.alphaThr,
    ].join('|');
  }

  function replaceSrc(img, dataUrl) {
    if (!img || typeof img.setSrc !== 'function') return Promise.reject(new Error('对象不支持 setSrc'));
    if (img.setSrc.length < 2) return Promise.resolve(img.setSrc(dataUrl));
    return new Promise((resolve, reject) => {
      try {
        const ret = img.setSrc(dataUrl, (_im, failed) => {
          if (failed) reject(new Error('写回图像失败'));
          else resolve();
        });
        if (ret && typeof ret.then === 'function') ret.then(resolve, reject);
      } catch (e) { reject(e); }
    });
  }

  function notifyStudioObjectChanged(img, mc) {
    try {
      mc.fire && mc.fire('object:modified', { target: img });
      mc.requestRenderAll();
      const cp = mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.CraftPlugin;
      if (mc.getActiveObject && mc.getActiveObject() === img) {
        mc.discardActiveObject();
        mc.requestRenderAll();
        requestAnimationFrame(() => {
          try {
            mc.setActiveObject(img);
            mc.fire && mc.fire('selection:created', { selected: [img], target: img });
            if (cp && typeof cp._notifyStateChange === 'function' && img.id) {
              const mode = img._isCustomizeTexture ? 'customize'
                : (img._isBrushstroke ? 'brushstroke'
                  : (img.textureType || (img.isRaised ? 'raised' : 'flat')));
              cp._notifyStateChange(img.id, mode);
            }
            mc.requestRenderAll();
          } catch (_) {}
        });
      }
    } catch (_) {}
  }

  function applyDustCleanToCanvas(ctx, box, cropX0, cropY0, cropW, cropH) {
    const id = ctx.getImageData(0, 0, cropW, cropH);
    const d = id.data;
    const thr = S.alphaThr;
    const km = box.keepMask;
    const msx = km ? (box.maskW / box.srcW) : 0;
    const msy = km ? (box.maskH / box.srcH) : 0;
    let wiped = 0;
    for (let y = 0; y < cropH; y++) {
      const my = km ? Math.min(box.maskH - 1, Math.floor((cropY0 + y) * msy)) : 0;
      const mRow = my * box.maskW;
      for (let x = 0; x < cropW; x++) {
        const p = (y * cropW + x) * 4;
        const a = d[p + 3];
        if (a === 0) continue;
        if (a < thr) {
          d[p] = d[p + 1] = d[p + 2] = d[p + 3] = 0;
          wiped++;
        } else if (km) {
          const mx = Math.min(box.maskW - 1, Math.floor((cropX0 + x) * msx));
          if (!km[mRow + mx]) {
            let nearKeep = false;
            for (let dy = -1; dy <= 1 && !nearKeep; dy++) {
              const ny = my + dy;
              if (ny < 0 || ny >= box.maskH) continue;
              for (let dx = -1; dx <= 1; dx++) {
                const nx = mx + dx;
                if (nx >= 0 && nx < box.maskW && km[ny * box.maskW + nx]) { nearKeep = true; break; }
              }
            }
            if (!nearKeep) {
              d[p] = d[p + 1] = d[p + 2] = d[p + 3] = 0;
              wiped++;
            }
          }
        }
      }
    }
    if (wiped > 0) ctx.putImageData(id, 0, 0);
    return wiped;
  }

  async function trimImageObject(img, mc, opts) {
    const mode = (opts && opts.mode) || (opts && opts.cleanEdges === false ? 'trimOnly' : 'cleanTrim');
    const padPx = (opts && typeof opts.padPx === 'number') ? opts.padPx : S.padPx;
    const src = await readFullSource(img);
    if (!src) throw new Error('无法读取图层原图像素');
    const box = analyzeAlphaBounds(src.el, src.w, src.h, S.alphaThr, padPx);
    if (box.empty) throw new Error('图层全部为透明，无法处理');

    const doClean = (mode === 'cleanTrim' || mode === 'dustOnly');
    const doTrim = (mode === 'cleanTrim' || mode === 'trimOnly');
    const cropBox = mode === 'trimOnly'
      ? box.rawBox
      : (mode === 'dustOnly' ? { srcW: src.w, srcH: src.h, x0: 0, y0: 0, cw: src.w, ch: src.h, wasted: false } : box);

    const cropHasTrim = !!(cropBox.canTrim || cropBox.wasted);
    if (mode === 'trimOnly' && !cropHasTrim) return { skipped: true, reason: '画幅四周已无纯透明空边' };
    if (mode === 'dustOnly' && !box.dustCount && !box.hasGhostAlpha) return { skipped: true, reason: '未检测到孤立杂点或低透明度白墨毛刺' };
    if (mode === 'cleanTrim' && !cropHasTrim && !box.dustCount && !box.hasGhostAlpha) return { skipped: true, reason: '图层干净且已紧贴实边' };

    let origColorUrl = src.origSrc;
    if (!origColorUrl || !origColorUrl.startsWith('data:')) {
      const bakCv = document.createElement('canvas');
      bakCv.width = src.w; bakCv.height = src.h;
      bakCv.getContext('2d').drawImage(src.el, 0, 0, src.w, src.h);
      origColorUrl = bakCv.toDataURL('image/png');
    }
    let origGrayUrl = null;
    const isReliefLayer = !!(img.isRaised || img.textureType || img._isCustomizeTexture || img._isBrushstroke || img._cacheGrayHash || img._cacheOriginalGrayHash);
    if (doTrim && typeof img.getGrayscale === 'function') {
      try {
        const g = await img.getGrayscale();
        if (typeof g === 'string' && g.startsWith('data:')) origGrayUrl = g;
        else if (isReliefLayer && g) throw new Error('高度图返回格式不是 Data URL');
      } catch (gErr) {
        // F28 / A08: 浮雕图层读取高度图异常时绝不静默跳过并单独裁切彩图！
        if (isReliefLayer) {
          throw new Error('浮雕高度图读取失败，已取消裁边以防彩/高错位：' + (gErr && gErr.message ? gErr.message : gErr));
        }
      }
      if (isReliefLayer && !origGrayUrl) {
        throw new Error('浮雕图层未能读取到有效高度图，已取消裁边以防彩/高错位');
      }
      if (origGrayUrl && typeof img.setGrayscale !== 'function') {
        throw new Error('当前对象缺少 setGrayscale 写入接口，已取消裁边以防彩/高错位');
      }
    } else if (doTrim && isReliefLayer) {
      throw new Error('浮雕图层缺少高度图读写接口，已取消裁边以防彩/高错位');
    }

    const oldW = img.width || src.w, oldH = img.height || src.h;
    const oldSx = img.scaleX || 1, oldSy = img.scaleY || 1;
    const snap = {
      kind: 'trim',
      id: img.id,
      label: mode === 'trimOnly' ? '仅裁空边' : (mode === 'dustOnly' ? '仅清杂点' : '去杂裁边'),
      colorUrl: origColorUrl,
      grayUrl: origGrayUrl,
      origGrayHash: img._cacheOriginalGrayHash || '',
      cacheGrayHash: img._cacheGrayHash || '',
      geom: {
        left: img.left, top: img.top, width: oldW, height: oldH,
        scaleX: oldSx, scaleY: oldSy, angle: img.angle || 0,
        flipX: !!img.flipX, flipY: !!img.flipY,
        originX: img.originX, originY: img.originY,
        cropX: img.cropX || 0, cropY: img.cropY || 0,
        pixelWidth: img.pixelWidth, pixelHeight: img.pixelHeight,
        imageOriginSize: img.imageOriginSize ? { ...img.imageOriginSize } : null,
      },
    };

    const outCv = document.createElement('canvas');
    outCv.width = cropBox.cw; outCv.height = cropBox.ch;
    const ctx = outCv.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, cropBox.cw, cropBox.ch);
    ctx.drawImage(src.el, cropBox.x0, cropBox.y0, cropBox.cw, cropBox.ch, 0, 0, cropBox.cw, cropBox.ch);

    let wipedPx = 0;
    if (doClean && (box.hasGhostAlpha || box.dustCount > 0)) {
      wipedPx = applyDustCleanToCanvas(ctx, box, cropBox.x0, cropBox.y0, cropBox.cw, cropBox.ch);
    }
    const outColorUrl = outCv.toDataURL('image/png');

    let croppedGrayUrl = null;
    if (doTrim && origGrayUrl) {
      try {
        const gIm = await loadImg(origGrayUrl);
        const gw = gIm.naturalWidth || gIm.width || 0;
        const gh = gIm.naturalHeight || gIm.height || 0;
        if (gw > 4 && gh > 4) {
          const gx0 = Math.max(0, Math.round((cropBox.x0 / src.w) * gw));
          const gy0 = Math.max(0, Math.round((cropBox.y0 / src.h) * gh));
          const gcw = Math.max(1, Math.min(gw - gx0, Math.round((cropBox.cw / src.w) * gw)));
          const gch = Math.max(1, Math.min(gh - gy0, Math.round((cropBox.ch / src.h) * gh)));
          const gCv = document.createElement('canvas');
          gCv.width = gcw; gCv.height = gch;
          const gCtx = gCv.getContext('2d');
          gCtx.clearRect(0, 0, gcw, gch);
          gCtx.drawImage(gIm, gx0, gy0, gcw, gch, 0, 0, gcw, gch);
          croppedGrayUrl = gCv.toDataURL('image/png');
        }
      } catch (e) {
        // A08: 高度图离线裁切失败时直接中止，绝不单独提交彩色图导致彩/高错位！
        throw new Error('浮雕高度图同步裁切失败，已取消裁边以防高度错位：' + (e && e.message ? e.message : e));
      }
      if (!croppedGrayUrl) {
        throw new Error('浮雕高度图尺寸异常，已取消裁边以防高度错位');
      }
    }

    const dxLocal = ((cropBox.x0 + cropBox.cw * 0.5) / src.w - 0.5) * oldW;
    const dyLocal = ((cropBox.y0 + cropBox.ch * 0.5) / src.h - 0.5) * oldH;
    const m = img.calcTransformMatrix();
    const newCx = m[0] * dxLocal + m[2] * dyLocal + m[4];
    const newCy = m[1] * dxLocal + m[3] * dyLocal + m[5];
    const newSx = oldSx * (oldW / src.w);
    const newSy = oldSy * (oldH / src.h);

    const prevCacheHash = img._cacheHash || '';
    img._skipDownsample = true;
    await replaceSrc(img, outColorUrl);
    img._dsBaseElement = img._element;
    img._originalElement = img._element;
    img._cacheHash = '';
    img.set({
      width: cropBox.cw, height: cropBox.ch,
      scaleX: newSx, scaleY: newSy,
      cropX: 0, cropY: 0,
      pixelWidth: cropBox.cw, pixelHeight: cropBox.ch,
      imageOriginSize: { width: cropBox.cw, height: cropBox.ch },
      dirty: true,
    });
    const pt = img.getCenterPoint();
    pt.x = newCx; pt.y = newCy;
    img.setPositionByOrigin(pt, 'center', 'center');
    img.setCoords();
    H.boxCache.delete(img);

    let syncedGray = false;
    if (croppedGrayUrl && typeof img.setGrayscale === 'function') {
      try {
        await img.setGrayscale(croppedGrayUrl);
        if (img._cacheGrayHash) img._cacheOriginalGrayHash = img._cacheGrayHash;
        img._cacheGrayHash_crop = '';
        syncedGray = true;
      } catch (grayErr) {
        // A08: 高度图写回失败时原子回滚彩色图与几何属性，保证彩图与高度图强一致
        try {
          await replaceSrc(img, snap.colorUrl);
          img._dsBaseElement = img._element;
          img._originalElement = img._element;
          img._cacheHash = prevCacheHash;
          img.set({
            width: snap.geom.width, height: snap.geom.height,
            scaleX: snap.geom.scaleX, scaleY: snap.geom.scaleY,
            left: snap.geom.left, top: snap.geom.top,
            angle: snap.geom.angle, flipX: snap.geom.flipX, flipY: snap.geom.flipY,
            originX: snap.geom.originX, originY: snap.geom.originY,
            cropX: snap.geom.cropX, cropY: snap.geom.cropY,
            pixelWidth: snap.geom.pixelWidth, pixelHeight: snap.geom.pixelHeight,
            imageOriginSize: snap.geom.imageOriginSize,
            dirty: true,
          });
          img.setCoords();
          H.boxCache.delete(img);
          notifyStudioObjectChanged(img, mc);
        } catch (rbErr) {
          throw new Error('高度图写回失败且彩色图自动回滚也失败，请立即按 Ctrl+Z 恢复：' + (rbErr && rbErr.message ? rbErr.message : rbErr));
        }
        throw new Error('高度图写回失败，已自动回滚彩色图以防错位：' + (grayErr && grayErr.message ? grayErr.message : grayErr));
      }
    }

    H.cleanUndo.push(snap);
    if (H.cleanUndo.length > 15) H.cleanUndo.shift();

    notifyStudioObjectChanged(img, mc);
    const ppm = pxPerMm(mc);
    return {
      skipped: false, mode, syncedGray,
      dustCount: box.dustCount, wipedPx,
      oldMmW: (oldW * oldSx) / ppm, oldMmH: (oldH * oldSy) / ppm,
      newMmW: (cropBox.cw * newSx) / ppm, newMmH: (cropBox.ch * newSy) / ppm,
    };
  }

  async function undoSnap() {
    const mc = getCanvas();
    if (!mc || !H.snapUndo.length || S.busy) return;
    const snap = H.snapUndo.pop();
    const obj = (mc.getObjects() || []).find(o => o && o.id === snap.id);
    if (!obj) { toast('原图层已不存在，无法撤销'); renderBar(); renderPanel(); return; }
    obj.set({
      left: snap.geom.left, top: snap.geom.top,
      scaleX: snap.geom.scaleX, scaleY: snap.geom.scaleY,
      angle: snap.geom.angle,
    });
    obj.setCoords();
    H.boxCache.delete(obj);
    notifyStudioObjectChanged(obj, mc);
    toast('已撤销「' + (snap.label || '实边吸附') + '」');
    scheduleScan(100);
    renderBar();
    renderPanel();
  }

  async function undoClean() {
    const mc = getCanvas();
    if (!mc || !H.cleanUndo.length || S.busy) return;
    const snap = H.cleanUndo.pop();
    const img = (mc.getObjects() || []).find(o => o && o.id === snap.id);
    if (!img) { toast('原图层已不存在，无法撤销'); renderBar(); renderPanel(); return; }
    S.busy = true; renderBar(); renderPanel();
    try {
      img._skipDownsample = true;
      await replaceSrc(img, snap.colorUrl);
      img._dsBaseElement = img._element;
      img._originalElement = img._element;
      img._cacheHash = '';
      img.set({
        width: snap.geom.width, height: snap.geom.height,
        scaleX: snap.geom.scaleX, scaleY: snap.geom.scaleY,
        left: snap.geom.left, top: snap.geom.top,
        angle: snap.geom.angle, flipX: snap.geom.flipX, flipY: snap.geom.flipY,
        originX: snap.geom.originX, originY: snap.geom.originY,
        cropX: snap.geom.cropX, cropY: snap.geom.cropY,
        pixelWidth: snap.geom.pixelWidth, pixelHeight: snap.geom.pixelHeight,
        imageOriginSize: snap.geom.imageOriginSize,
        dirty: true,
      });
      img.setCoords();
      H.boxCache.delete(img);
      if (snap.grayUrl && typeof img.setGrayscale === 'function') {
        await img.setGrayscale(snap.grayUrl);
        if (snap.origGrayHash) img._cacheOriginalGrayHash = snap.origGrayHash;
      }
      notifyStudioObjectChanged(img, mc);
      H.dismissed.delete(img.id);
      toast('已撤销「' + (snap.label || '去杂裁边') + '」，恢复原图与高度图');
      scheduleScan(120);
    } catch (e) {
      toast('撤销失败：' + (e.message || String(e)));
    } finally {
      S.busy = false;
      renderBar();
      renderPanel();
    }
  }

  async function undoLast() {
    if (S.tab === 'snap' && H.snapUndo.length) return undoSnap();
    if (S.tab === 'clean' && H.cleanUndo.length) return undoClean();
    if (H.cleanUndo.length) return undoClean();
    if (H.snapUndo.length) return undoSnap();
  }

  /* ---- 异步轻扫当前选中对象 / 画框配对 / 画布批量计数 ---- */
  async function scanSelected() {
    const token = ++H.scanEpoch;
    const mc = getCanvas();
    if (!H.started || !is2d() || !mc) {
      H.curInfo = null; H.curInner = null; H.curPair = null; renderBar(); renderPanel(); return;
    }
    H.curPair = resolveSelectedPair(mc);
    H.curInner = findHollowPair(mc);
    const sel = selectedSnapObjects(mc);
    const img = (sel.length === 1 && isUserImage(sel[0])) ? sel[0] : null;
    if (!img) {
      H.curInfo = null; renderBar(); renderPanel();
      if (S.showRealBox) mc.requestRenderAll();
      return;
    }
    const sig = objSig(img);
    const src = await readFullSource(img);
    if (token !== H.scanEpoch || !src) return;
    const box = analyzeAlphaBounds(src.el, src.w, src.h, S.alphaThr, S.padPx);
    if (token !== H.scanEpoch) return;
    if (box.empty) {
      H.curInfo = null; renderBar(); renderPanel(); return;
    }
    const ppm = pxPerMm(mc);
    const oldW = img.width || src.w, oldH = img.height || src.h;
    const oldSx = img.scaleX || 1, oldSy = img.scaleY || 1;
    const newSx = oldSx * (oldW / src.w), newSy = oldSy * (oldH / src.h);
    const hasGray = !!(img._cacheGrayHash || img.grayscale || img.textureType === 'relief' || img._isCustomizeTexture);
    H.curInfo = {
      img, sig, box, hasGray,
      dismissedChip: H.dismissed.get(img.id) === sig,
      oldMmW: (oldW * oldSx) / ppm, oldMmH: (oldH * oldSy) / ppm,
      newMmW: (box.cw * newSx) / ppm, newMmH: (box.ch * newSy) / ppm,
      rawMmW: (box.rawBox.cw * newSx) / ppm, rawMmH: (box.rawBox.ch * newSy) / ppm,
    };
    renderBar();
    renderPanel();
    if (S.showRealBox) mc.requestRenderAll();
    scheduleBatchCount();
  }

  function scheduleScan(ms) {
    if (H.scanTimer) clearTimeout(H.scanTimer);
    H.scanTimer = setTimeout(() => { H.scanTimer = 0; scanSelected().catch(() => {}); }, ms == null ? 140 : ms);
  }

  function scheduleBatchCount() {
    if (H.batchTimer) clearTimeout(H.batchTimer);
    H.batchTimer = setTimeout(async () => {
      H.batchTimer = 0;
      const mc = getCanvas();
      if (!mc || !is2d()) { H.batchCount = 0; renderBar(); renderPanel(); return; }
      const imgs = (mc.getObjects() || []).filter(isUserImage);
      if (imgs.length < 2) { H.batchCount = 0; renderBar(); renderPanel(); return; }
      let cnt = 0;
      for (const im of imgs.slice(0, 32)) {
        try {
          const el = im._element || im._dsBaseElement || im._originalElement;
          const w = el && (el.naturalWidth || el.width), h = el && (el.naturalHeight || el.height);
          if (!w || !h) continue;
          const b = analyzeAlphaBounds(el, w, h, S.alphaThr, S.padPx);
          if (!b.empty && (b.canTrim || b.wasted || b.dustCount > 0 || b.hasGhostAlpha)) cnt++;
        } catch (_) {}
      }
      H.batchCount = cnt;
      renderBar();
      renderPanel();
    }, 350);
  }

  async function runCleanAction(mode) {
    const mc = getCanvas();
    const img = (H.curInfo && H.curInfo.img) || activeImage(mc);
    if (!mc || !img || S.busy) return;
    S.busy = true; H.hoverPreview = false; renderBar(); renderPanel(); mc.requestRenderAll();
    try {
      const r = await trimImageObject(img, mc, { mode });
      if (r.skipped) toast(r.reason);
      else if (mode === 'dustOnly') toast('已清理透明杂点与白墨毛刺（原画幅尺寸保持不变）');
      else if (mode === 'trimOnly') toast('已裁掉纯透明空边：' + r.oldMmW.toFixed(1) + '×' + r.oldMmH.toFixed(1) + 'mm → ' + r.newMmW.toFixed(1) + '×' + r.newMmH.toFixed(1) + 'mm' + (r.syncedGray ? ' · 高度图已同步' : ''));
      else {
        const extra = (r.syncedGray ? ' · 高度图已同步' : '') + (r.dustCount ? (' · 去残渣×' + r.dustCount) : '');
        toast('已去杂并裁紧：' + r.oldMmW.toFixed(1) + '×' + r.oldMmH.toFixed(1) + 'mm → ' + r.newMmW.toFixed(1) + '×' + r.newMmH.toFixed(1) + 'mm' + extra);
      }
      scheduleScan(120);
      scheduleBatchCount();
    } catch (e) {
      toast('处理失败：' + (e.message || String(e)));
    } finally {
      S.busy = false;
      renderBar();
      renderPanel();
    }
  }

  async function trimSelected(opts) {
    return runCleanAction(opts && opts.cleanEdges === false ? 'trimOnly' : 'cleanTrim');
  }

  async function trimAll() {
    const mc = getCanvas();
    if (!mc || S.busy) return;
    const imgs = (mc.getObjects() || []).filter(isUserImage);
    if (!imgs.length) return;
    S.busy = true; H.hoverPreview = false; renderBar(); renderPanel();
    let done = 0, graySynced = 0, failed = 0, firstErr = '';
    try {
      for (const im of imgs) {
        try {
          const r = await trimImageObject(im, mc, { mode: 'cleanTrim' });
          if (!r.skipped) { done++; if (r.syncedGray) graySynced++; }
        } catch (err) {
          failed++;
          if (!firstErr) firstErr = (err && err.message) ? String(err.message) : String(err || '未知错误');
        }
      }
      if (failed > 0) {
        const prefix = done ? ('已处理 ' + done + ' 个，' + failed + ' 个失败：') : (failed + ' 个图层去杂裁边失败：');
        toast(prefix + firstErr, 4800);
      } else {
        toast(done ? ('已批量去杂裁边 ' + done + ' 个图层' + (graySynced ? '（含 ' + graySynced + ' 个高度图同步）' : '')) : '画布所有图层已干净紧贴');
      }
      H.batchCount = 0;
      scheduleScan(120);
    } finally {
      S.busy = false;
      renderBar();
      renderPanel();
    }
  }

  /* ---- 画布实时渲染：常显实边框 + 悬停预览 + 拖动/缩放磁吸引导线与间距桥 ---- */
  function drawHoverOverlay(opt) {
    if (!H.started || !H.mc) return;
    const mc = H.mc;
    const selList = S.showRealBox ? selectedSnapObjects(mc) : [];
    const wantRealBox = S.showRealBox && selList.length > 0;
    const wantOuter = !!(H.hoverPreview && H.curInfo && H.curInfo.box && H.curInfo.box.wasted);
    const wantInner = !!(H.hoverInner && H.curInner);
    const wantGuides = H.snapGuides && H.snapGuides.length > 0;
    if (!wantRealBox && !wantOuter && !wantInner && !wantGuides) return;

    const ctx = (opt && opt.ctx) || (typeof mc.getContext === 'function' ? mc.getContext() : null);
    if (!ctx) return;
    try {
      const vt = mc.viewportTransform || [1, 0, 0, 1, 0, 0];
      const sp = (p) => ({ x: vt[0] * p.x + vt[2] * p.y + vt[4], y: vt[1] * p.x + vt[3] * p.y + vt[5] });
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const dpr = mc.getRetinaScaling ? mc.getRetinaScaling() : (window.devicePixelRatio || 1);
      ctx.scale(dpr, dpr);

      if (wantRealBox) {
        for (const obj of selList) {
          const bi = quickBoxInfo(obj);
          if (!bi) continue;
          const q = computeWorldQuad(obj, bi.outer).map(sp);
          ctx.beginPath();
          ctx.moveTo(q[0].x, q[0].y); ctx.lineTo(q[1].x, q[1].y); ctx.lineTo(q[2].x, q[2].y); ctx.lineTo(q[3].x, q[3].y);
          ctx.closePath();
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = 'rgba(5, 150, 105, 0.85)';
          ctx.stroke();
          if (bi.inner) {
            const qi = computeWorldQuad(obj, bi.inner).map(sp);
            ctx.beginPath();
            ctx.moveTo(qi[0].x, qi[0].y); ctx.lineTo(qi[1].x, qi[1].y); ctx.lineTo(qi[2].x, qi[2].y); ctx.lineTo(qi[3].x, qi[3].y);
            ctx.closePath();
            ctx.strokeStyle = 'rgba(2, 132, 199, 0.92)';
            ctx.stroke();
          }
        }
      }

      if (wantOuter) {
        const q = computeWorldQuad(H.curInfo.img, H.curInfo.box).map(sp);
        ctx.beginPath();
        ctx.moveTo(q[0].x, q[0].y); ctx.lineTo(q[1].x, q[1].y); ctx.lineTo(q[2].x, q[2].y); ctx.lineTo(q[3].x, q[3].y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(22, 163, 74, 0.08)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = '#16a34a';
        ctx.stroke();
        const txt = H.curInfo.newMmW.toFixed(1) + ' × ' + H.curInfo.newMmH.toFixed(1) + ' mm';
        ctx.font = '600 11px "Microsoft YaHei", sans-serif';
        const tw = ctx.measureText(txt).width + 12;
        const lx = Math.min(q[0].x, q[3].x);
        const ly = Math.max(24, Math.min(q[0].y, q[1].y) - 8);
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
        ctx.fillRect(lx, ly - 18, tw, 18);
        ctx.fillStyle = '#4ade80';
        ctx.fillText(txt, lx + 6, ly - 5);
      }

      if (wantInner) {
        const qIn = computeWorldQuad(H.curInner.frame, H.curInner.frameInfo.inner).map(sp);
        ctx.beginPath();
        ctx.moveTo(qIn[0].x, qIn[0].y); ctx.lineTo(qIn[1].x, qIn[1].y); ctx.lineTo(qIn[2].x, qIn[2].y); ctx.lineTo(qIn[3].x, qIn[3].y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(14, 165, 233, 0.10)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 3]);
        ctx.strokeStyle = '#0284c7';
        ctx.stroke();

        const qPh = computeWorldQuad(H.curInner.photo, H.curInner.photoInfo.outer).map(sp);
        ctx.beginPath();
        ctx.moveTo(qPh[0].x, qPh[0].y); ctx.lineTo(qPh[1].x, qPh[1].y); ctx.lineTo(qPh[2].x, qPh[2].y); ctx.lineTo(qPh[3].x, qPh[3].y);
        ctx.closePath();
        ctx.lineWidth = 1.8;
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = '#16a34a';
        ctx.stroke();
      }

      if (wantGuides) {
        for (const g of H.snapGuides) {
          const p1 = sp({ x: g.x1, y: g.y1 }), p2 = sp({ x: g.x2, y: g.y2 });
          ctx.lineWidth = g.kind === 'bridge' ? 2 : 1.5;
          ctx.setLineDash(g.kind === 'bridge' ? [] : [4, 3]);
          ctx.strokeStyle = g.color || '#059669';
          ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
          if (g.kind === 'bridge') {
            // 间距两端小刻度
            const horiz = Math.abs(p2.x - p1.x) >= Math.abs(p2.y - p1.y);
            ctx.beginPath();
            if (horiz) {
              ctx.moveTo(p1.x, p1.y - 5); ctx.lineTo(p1.x, p1.y + 5);
              ctx.moveTo(p2.x, p2.y - 5); ctx.lineTo(p2.x, p2.y + 5);
            } else {
              ctx.moveTo(p1.x - 5, p1.y); ctx.lineTo(p1.x + 5, p1.y);
              ctx.moveTo(p2.x - 5, p2.y); ctx.lineTo(p2.x + 5, p2.y);
            }
            ctx.stroke();
          }
          if (g.tag) {
            ctx.setLineDash([]);
            ctx.font = '600 10px "Microsoft YaHei", sans-serif';
            const tw = ctx.measureText(g.tag).width + 10;
            const mx = (p1.x + p2.x) * 0.5 - tw * 0.5;
            const my = (p1.y + p2.y) * 0.5 - (g.kind === 'bridge' ? 20 : 9);
            ctx.fillStyle = g.color || '#059669';
            ctx.beginPath();
            ctx.roundRect ? ctx.roundRect(mx, my, tw, 16, 4) : ctx.rect(mx, my, tw, 16);
            ctx.fill();
            ctx.fillStyle = '#fff';
            ctx.fillText(g.tag, mx + 5, my + 11.5);
          }
        }
      }
      ctx.restore();
    } catch (_) {}
  }

  /* ---- 动态避让官方顶部浮条的极简上下文胶囊 ---- */
  function computeSafeChipTop() {
    let top = 58;
    try {
      const cx = window.innerWidth * 0.5;
      const maxBarW = window.innerWidth * 0.72;
      for (const el of document.querySelectorAll('div')) {
        if (!el || /^em-/.test(el.id || '')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 110 || r.width > maxBarW || r.height < 26 || r.height > 64) continue;
        if (r.top < 38 || r.top > 112 || r.right < cx - 220 || r.left > cx + 220) continue;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') < 0.1) continue;
        if (st.boxShadow !== 'none' || (st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)')) {
          top = Math.max(top, Math.round(r.bottom) + 8);
        }
      }
    } catch (_) {}
    return Math.min(top, 148);
  }

  function ensureBar() {
    if (H.host) return;
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;top:102px;left:50%;transform:translateX(-50%);z-index:2147483055;pointer-events:none;display:none';
    const sh = host.attachShadow({ mode: 'open' });
    sh.innerHTML = `<style>
      .tb-bar{pointer-events:auto;display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:999px;
        background:rgba(255,255,255,.96);border:1px solid rgba(15,23,42,.12);
        box-shadow:0 4px 14px rgba(15,23,42,.10);font:500 11px/1.2 "Microsoft YaHei",system-ui,sans-serif;color:#1f2329;white-space:nowrap}
      .tb-dot{width:6px;height:6px;border-radius:50%;background:#16a34a;flex-shrink:0}
      .tb-dot.sky{background:#0284c7}
      .tb-dim{font-variant-numeric:tabular-nums;color:#475569;font-size:11px}
      .tb-dim b{color:#15803d;font-weight:700}
      .tb-btn{height:22px;padding:0 8px;border-radius:999px;border:1px solid #d6d9de;background:#fff;color:#1f2329;
        font:600 11px/1 "Microsoft YaHei",sans-serif;cursor:pointer;transition:all .12s}
      .tb-btn:hover{border-color:#94a3b8;background:#f8fafc}
      .tb-btn:disabled{opacity:.5;cursor:default}
      .tb-pri{background:#16a34a;border-color:#16a34a;color:#fff}
      .tb-pri:hover{background:#15803d;border-color:#15803d}
      .tb-sky{background:#0284c7;border-color:#0284c7;color:#fff}
      .tb-sky:hover{background:#0369a1;border-color:#0369a1}
      .tb-x{width:18px;height:18px;padding:0;border:0;background:transparent;color:#94a3b8;font-size:13px;cursor:pointer;border-radius:50%;line-height:1}
      .tb-x:hover{background:#f1f5f9;color:#334155}
    </style>
    <div class="tb-bar">
      <span class="tb-dot" id="tb-dot"></span>
      <span class="tb-dim" id="tb-txt"></span>
      <button type="button" class="tb-btn tb-pri" id="tb-clean" title="去除角落孤立杂点并原地裁紧透明空边">去杂裁边</button>
      <button type="button" class="tb-btn" id="tb-trimonly" title="保留所有半透细节，仅裁纯透明空边">仅裁空边</button>
      <button type="button" class="tb-btn tb-sky" id="tb-in-p" style="display:none" title="框不动，将图案等比缩放并居中贴合至画框内孔">图贴入框内</button>
      <button type="button" class="tb-btn" id="tb-in-f" style="display:none" title="图不动，缩放画框使其内孔贴合图案实边">框缩贴图边</button>
      <button type="button" class="tb-btn" id="tb-more" title="打开实边吸附 / 去杂裁边独立面板">面板</button>
      <button type="button" class="tb-x" id="tb-close" title="暂收起提示（可随时从左侧「实边」重新打开）">×</button>
    </div>`;

    const q = (id) => sh.getElementById(id);
    q('tb-clean').onmouseenter = () => { H.hoverPreview = true; H.mc && H.mc.requestRenderAll(); };
    q('tb-clean').onmouseleave = () => { H.hoverPreview = false; H.mc && H.mc.requestRenderAll(); };
    q('tb-clean').onclick = () => runCleanAction('cleanTrim');
    q('tb-trimonly').onmouseenter = () => { H.hoverPreview = true; H.mc && H.mc.requestRenderAll(); };
    q('tb-trimonly').onmouseleave = () => { H.hoverPreview = false; H.mc && H.mc.requestRenderAll(); };
    q('tb-trimonly').onclick = () => runCleanAction('trimOnly');
    q('tb-in-p').onmouseenter = () => { H.hoverInner = true; H.mc && H.mc.requestRenderAll(); };
    q('tb-in-p').onmouseleave = () => { H.hoverInner = false; H.mc && H.mc.requestRenderAll(); };
    q('tb-in-p').onclick = () => fitToHollowFrame('photo');
    q('tb-in-f').onmouseenter = () => { H.hoverInner = true; H.mc && H.mc.requestRenderAll(); };
    q('tb-in-f').onmouseleave = () => { H.hoverInner = false; H.mc && H.mc.requestRenderAll(); };
    q('tb-in-f').onclick = () => fitToHollowFrame('frame');
    q('tb-more').onclick = () => openPanel(H.curInner ? 'snap' : 'clean');
    q('tb-close').onclick = () => {
      if (H.curInfo) { H.dismissed.set(H.curInfo.img.id, H.curInfo.sig); H.curInfo.dismissedChip = true; }
      H.hoverPreview = false; H.hoverInner = false;
      renderBar();
      H.mc && H.mc.requestRenderAll();
    };

    document.body.appendChild(host);
    H.host = host;
    H.shadow = sh;
  }

  function renderBar() {
    if (!H.host || !H.shadow) return;
    const showHollow = !!(H.curInner && !S.panelOpen);
    const showWaste = !!(S.autoPrompt && H.curInfo && H.curInfo.box && H.curInfo.box.wasted && !H.curInfo.dismissedChip && !S.panelOpen);
    const show = H.started && is2d() && (showHollow || showWaste);
    if (!show) {
      H.host.style.display = 'none';
      return;
    }
    const q = (id) => H.shadow.getElementById(id);
    H.host.style.top = computeSafeChipTop() + 'px';
    H.host.style.display = '';
    if (showHollow) {
      q('tb-dot').className = 'tb-dot sky';
      q('tb-txt').innerHTML = '已识别中空边框';
      q('tb-clean').style.display = 'none';
      q('tb-trimonly').style.display = 'none';
      q('tb-in-p').style.display = '';
      q('tb-in-f').style.display = '';
      q('tb-in-p').disabled = q('tb-in-f').disabled = S.busy;
    } else {
      q('tb-dot').className = 'tb-dot';
      q('tb-txt').innerHTML = '透明废边 <b>' + H.curInfo.newMmW.toFixed(0) + '×' + H.curInfo.newMmH.toFixed(0) + 'mm</b>';
      q('tb-clean').style.display = '';
      q('tb-trimonly').style.display = '';
      q('tb-clean').disabled = q('tb-trimonly').disabled = S.busy;
      q('tb-clean').textContent = S.busy ? '处理中…' : '去杂裁边';
      q('tb-in-p').style.display = 'none';
      q('tb-in-f').style.display = 'none';
    }
  }

  /* ---- 双独立分栏侧边停靠面板：【实边吸附】 | 【去杂裁边】 ---- */
  function buildPanel() {
    if (H.panelCtrl && H.panelCtrl.host.isConnected) return H.panelCtrl;
    const p = window.EMUI && EMUI.createPanel({
      id: 'tight-bounds', title: '实边吸附 · 去杂裁边', badge: 'v4.0', width: 298,
      pages: ['editor2d', '2dStudio'],
      onClose: () => { S.panelOpen = false; H.hoverPreview = false; H.hoverInner = false; renderBar(); H.mc && H.mc.requestRenderAll(); },
    });
    if (!p) return null;
    H.panelCtrl = p;
    p.body.innerHTML = `<style>
      .tb-tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:3px;border-radius:9px;background:#f1f5f9;border:1px solid rgba(15,23,42,.06);margin-bottom:8px}
      .tb-tab{height:28px;border:none;border-radius:7px;background:transparent;color:#475569;font:600 12px/1 "Microsoft YaHei",sans-serif;cursor:pointer;transition:all .14s}
      .tb-tab:hover{color:#1f2329}
      .tb-tab.on{background:#fff;color:#15803d;box-shadow:0 1px 3px rgba(15,23,42,.10)}
      .tb-sec{background:var(--em-bg-subtle);border:1px solid var(--em-line);border-radius:9px;padding:8px 9px;margin-bottom:8px}
      .tb-sec:last-child{margin-bottom:0}
      .tb-h{display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:600;color:var(--em-fg);margin-bottom:4px;gap:6px}
      .tb-sub{font-size:11px;color:var(--em-fg-3);line-height:1.42;margin-bottom:5px}
      .tb-row{display:flex;align-items:center;gap:6px;margin-top:6px}
      .tb-row>*{flex:1}
      .tb-chk{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--em-fg);padding:2.5px 0;cursor:pointer;user-select:none}
      .tb-chk input{margin:0;accent-color:#16a34a}
      .tb-grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:5px}
      .tb-grid4 .em-btn{height:25px;min-height:25px;padding:0 2px;font-size:11px}
      .tb-refbar{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 7px;margin-bottom:5px;border-radius:6px;background:#eef8f1;border:1px solid #bbf7d0;font-size:10.5px;color:#15803d}
      .tb-refbar button{height:20px!important;min-height:20px!important;padding:0 6px!important;font-size:10px!important;border-radius:5px!important;flex:none}
      .tb-sl{display:flex;align-items:center;gap:6px;margin-top:6px;font-size:11px;color:var(--em-fg-2)}
      .tb-sl input{flex:1;min-width:0}
      .tb-sl b{min-width:22px;text-align:right;font-variant-numeric:tabular-nums;color:var(--em-fg)}
      [hidden]{display:none!important}
    </style>

    <div class="tb-tabs" role="tablist">
      <button type="button" class="tb-tab" id="tab-snap">实边吸附</button>
      <button type="button" class="tb-tab" id="tab-clean">去杂裁边</button>
    </div>

    <!-- ===== 分栏 1：实边吸附（极简清爽版，常用项直出、细节收纳） ===== -->
    <div id="pane-snap">
      <div class="tb-sec">
        <div class="tb-h">
          <span>智能实边磁吸</span>
          <button type="button" class="em-sw" id="p-en-snap" title="专补透明废边/画框内孔/缩放贴边吸附，按 Alt 临时跳过"><i></i></button>
        </div>
        <div class="tb-sub">透明废边与中空画框自动贴实边（按 Alt 跳过）。</div>
        <div class="tb-row">
          <span style="flex:none;font-size:11px;color:var(--em-fg-2)">拼版间距</span>
          <div class="em-segs" style="margin:0;flex:1">
            <button type="button" class="em-seg" data-gap="0">0mm</button>
            <button type="button" class="em-seg" data-gap="2">2mm</button>
            <button type="button" class="em-seg" data-gap="3">3mm</button>
            <button type="button" class="em-seg" data-gap="5">5mm</button>
          </div>
        </div>
        <details class="em-adv" style="margin-top:6px"><summary>吸附细分开关</summary>
          <label class="tb-chk" style="margin-top:4px"><input type="checkbox" id="p-snap-hollow"> <span>中空画框内孔吸附</span></label>
          <label class="tb-chk"><input type="checkbox" id="p-snap-outer"> <span>透明图实边互吸</span></label>
          <label class="tb-chk"><input type="checkbox" id="p-snap-scale"> <span>角点缩放贴边吸附</span></label>
          <label class="tb-chk"><input type="checkbox" id="p-show-box"> <span>常显选中实边框</span></label>
        </details>
      </div>

      <div class="tb-sec">
        <div class="tb-h"><span>双选对齐</span><span id="p-pair-badge" style="font-size:10.5px;color:#64748b"></span></div>
        <div class="tb-sub" id="p-pair-stat">Shift 选 2 个图层，按实边齐平（不缩放）。</div>
        <div class="tb-refbar" id="p-refbar" hidden>
          <span id="p-ref-txt"></span>
          <button type="button" class="em-btn" id="p-swap-ref" title="切换哪个对象不动、哪个对象移动">互换基准</button>
        </div>
        <div class="tb-grid4">
          <button type="button" class="em-btn" id="p-al-left" title="左实边对齐基准">左齐</button>
          <button type="button" class="em-btn" id="p-al-top" title="顶实边对齐基准">顶齐</button>
          <button type="button" class="em-btn" id="p-al-center" title="实边中心居中对齐">居中</button>
          <button type="button" class="em-btn" id="p-al-abut" title="按上方拼版间距紧贴右侧">紧贴</button>
        </div>
      </div>

      <div class="tb-sec">
        <div class="tb-h"><span>中空画框贴合</span><button type="button" class="em-btn" id="p-undo-snap" style="flex:none;height:21px;min-height:21px;padding:0 7px;font-size:10.5px">撤销</button></div>
        <div class="tb-sub" id="p-inner-stat">框与图叠放（或 Shift 双选）自动贴合内孔。</div>
        <div class="tb-row">
          <button type="button" class="em-btn em-btn-pri" id="p-fit-photo" title="边框不动，将图案等比贴入内孔">图贴入框内</button>
          <button type="button" class="em-btn" id="p-fit-frame" title="图案不动，缩放边框贴合图案实边">框缩贴图边</button>
        </div>
        <details class="em-adv" style="margin-top:6px"><summary>贴合方式与防漏白</summary>
          <div class="tb-row" style="margin-top:5px">
            <div class="em-segs" style="margin:0;flex:1">
              <button type="button" class="em-seg" data-fit="contain" title="完整放入框内不裁切">完整放入</button>
              <button type="button" class="em-seg" data-fit="cover" title="铺满内孔不留白">贴满内框</button>
            </div>
          </div>
          <div class="tb-row">
            <span style="flex:none;font-size:11px;color:var(--em-fg-2)">内叠防漏白</span>
            <div class="em-segs" style="margin:0;flex:1">
              <button type="button" class="em-seg" data-ov="0">0mm</button>
              <button type="button" class="em-seg" data-ov="0.5">+0.5mm</button>
              <button type="button" class="em-seg" data-ov="1">+1.0mm</button>
            </div>
          </div>
        </details>
      </div>
    </div>

    <!-- ===== 分栏 2：去杂裁边（精简直观） ===== -->
    <div id="pane-clean" hidden>
      <div class="tb-sec">
        <div class="tb-h"><span>单图去杂与裁边</span><span id="p-dim" style="font-size:11px;color:#15803d;font-weight:600"></span></div>
        <div class="tb-sub" id="p-outer-stat">选中图片可清角落杂点或原地裁紧透明空边。</div>
        <div class="tb-row">
          <button type="button" class="em-btn em-btn-pri" id="p-clean-trim" title="清除角落杂点毛刺，并零位移裁紧透明空边">去杂并裁紧</button>
          <button type="button" class="em-btn" id="p-trim-only" title="仅裁四周纯透明空边，不动可见像素">仅裁空边</button>
        </div>
        <div class="tb-row">
          <button type="button" class="em-btn" id="p-dust-only" title="仅清透明毛刺与孤立杂点，保持尺寸不变">仅清杂点</button>
          <button type="button" class="em-btn" id="p-undo-clean" style="flex:.72">撤销</button>
        </div>
      </div>

      <div class="tb-sec">
        <div class="tb-row" style="margin-top:0">
          <button type="button" class="em-btn" id="p-all">全画布批量去杂裁边</button>
        </div>
        <details class="em-adv" style="margin-top:6px"><summary>裁边参数与提示</summary>
          <div class="tb-row" style="margin-top:5px">
            <span style="flex:none;font-size:11px;color:var(--em-fg-2)">留白</span>
            <div class="em-segs" style="margin:0;flex:1">
              <button type="button" class="em-seg" data-pad="0">0px</button>
              <button type="button" class="em-seg" data-pad="2">2px</button>
              <button type="button" class="em-seg" data-pad="4">4px</button>
            </div>
          </div>
          <div class="tb-sl">
            <span>透明阈值</span>
            <input type="range" id="p-thr" min="4" max="40" step="1" value="${S.alphaThr}">
            <b id="p-thr-v">${S.alphaThr}</b>
          </div>
          <label class="tb-chk" style="margin-top:4px"><input type="checkbox" id="p-autoprompt"> <span>透明废边自动轻提示</span></label>
        </details>
      </div>
    </div>`;

    const q = (id) => p.shadow.getElementById(id);
    q('tab-snap').onclick = () => { S.tab = 'snap'; savePrefs(); renderPanel(); };
    q('tab-clean').onclick = () => { S.tab = 'clean'; savePrefs(); renderPanel(); };

    q('p-en-snap').onclick = () => {
      S.enableSnap = !S.enableSnap; savePrefs(); renderPanel();
      toast(S.enableSnap ? '已开启智能实边磁吸（与官方吸附互补）' : '已关闭智能实边磁吸');
    };
    q('p-snap-outer').onchange = (e) => { S.snapOuter = e.target.checked; savePrefs(); renderPanel(); };
    q('p-snap-hollow').onchange = (e) => { S.snapHollow = e.target.checked; savePrefs(); renderPanel(); };
    q('p-snap-scale').onchange = (e) => { S.snapScale = e.target.checked; savePrefs(); renderPanel(); };
    q('p-show-box').onchange = (e) => { S.showRealBox = e.target.checked; savePrefs(); renderPanel(); H.mc && H.mc.requestRenderAll(); };
    p.shadow.querySelectorAll('[data-gap]').forEach((b) => {
      b.onclick = () => { S.gapMm = parseFloat(b.dataset.gap) || 0; savePrefs(); renderPanel(); };
    });
    q('p-swap-ref').onclick = () => { S.swapRef = !S.swapRef; H.curPair = resolveSelectedPair(getCanvas()); renderPanel(); };
    q('p-al-left').onclick = () => alignPairRealEdges('left');
    q('p-al-top').onclick = () => alignPairRealEdges('top');
    q('p-al-center').onclick = () => alignPairRealEdges('center');
    q('p-al-abut').onclick = () => alignPairRealEdges('abut');

    const hoverInOn = () => { H.hoverInner = true; H.mc && H.mc.requestRenderAll(); };
    const hoverInOff = () => { H.hoverInner = false; H.mc && H.mc.requestRenderAll(); };
    q('p-fit-photo').onmouseenter = hoverInOn; q('p-fit-photo').onmouseleave = hoverInOff;
    q('p-fit-frame').onmouseenter = hoverInOn; q('p-fit-frame').onmouseleave = hoverInOff;
    q('p-fit-photo').onclick = () => fitToHollowFrame('photo');
    q('p-fit-frame').onclick = () => fitToHollowFrame('frame');
    p.shadow.querySelectorAll('[data-fit]').forEach((b) => {
      b.onclick = () => { S.fitMode = b.dataset.fit === 'cover' ? 'cover' : 'contain'; savePrefs(); renderPanel(); };
    });
    p.shadow.querySelectorAll('[data-ov]').forEach((b) => {
      b.onclick = () => { S.innerOverlapMm = parseFloat(b.dataset.ov) || 0; savePrefs(); renderPanel(); };
    });
    q('p-undo-snap').onclick = () => undoSnap();

    const hoverOutOn = () => { H.hoverPreview = true; H.mc && H.mc.requestRenderAll(); };
    const hoverOutOff = () => { H.hoverPreview = false; H.mc && H.mc.requestRenderAll(); };
    q('p-clean-trim').onmouseenter = hoverOutOn; q('p-clean-trim').onmouseleave = hoverOutOff;
    q('p-trim-only').onmouseenter = hoverOutOn; q('p-trim-only').onmouseleave = hoverOutOff;
    q('p-clean-trim').onclick = () => runCleanAction('cleanTrim');
    q('p-trim-only').onclick = () => runCleanAction('trimOnly');
    q('p-dust-only').onclick = () => runCleanAction('dustOnly');
    q('p-undo-clean').onclick = () => undoClean();
    q('p-all').onclick = () => trimAll();
    p.shadow.querySelectorAll('[data-pad]').forEach((b) => {
      b.onclick = () => { S.padPx = parseInt(b.dataset.pad, 10) || 0; savePrefs(); renderPanel(); scheduleScan(40); };
    });
    q('p-thr').oninput = (e) => {
      S.alphaThr = parseInt(e.target.value, 10) || 12;
      q('p-thr-v').textContent = String(S.alphaThr);
      savePrefs();
      scheduleScan(80);
    };
    q('p-autoprompt').onchange = (e) => { S.autoPrompt = e.target.checked; savePrefs(); renderBar(); renderPanel(); };

    renderPanel();
    return p;
  }

  function renderPanel() {
    const p = H.panelCtrl;
    if (!p || !p.shadow) return;
    const q = (id) => p.shadow.getElementById(id);
    q('tab-snap').classList.toggle('on', S.tab === 'snap');
    q('tab-clean').classList.toggle('on', S.tab === 'clean');
    q('pane-snap').hidden = S.tab !== 'snap';
    q('pane-clean').hidden = S.tab !== 'clean';

    // Tab 1: 实边吸附
    q('p-en-snap').classList.toggle('on', S.enableSnap);
    q('p-snap-outer').checked = S.snapOuter;
    q('p-snap-hollow').checked = S.snapHollow;
    q('p-snap-scale').checked = S.snapScale;
    q('p-show-box').checked = S.showRealBox;
    q('p-snap-outer').disabled = !S.enableSnap;
    q('p-snap-hollow').disabled = !S.enableSnap;
    q('p-snap-scale').disabled = !S.enableSnap;
    p.shadow.querySelectorAll('[data-gap]').forEach((b) => {
      b.classList.toggle('on', Math.abs(parseFloat(b.dataset.gap) - S.gapMm) < 0.05);
    });

    const pair = H.curPair;
    q('p-pair-badge').textContent = pair ? '已选 2 项' : '需选 2 项';
    q('p-refbar').hidden = !pair;
    if (pair) {
      q('p-ref-txt').textContent = '基准：' + shortLabel(pair.ref) + ' · 移动：' + shortLabel(pair.move);
      q('p-pair-stat').textContent = '平移对齐实边（基准为框时贴内孔）。';
    } else {
      q('p-pair-stat').textContent = 'Shift 选 2 个图层，按实边齐平（不缩放）。';
    }
    ['p-al-left', 'p-al-top', 'p-al-center', 'p-al-abut'].forEach(id => { q(id).disabled = S.busy || !pair; });
    q('p-al-abut').textContent = S.gapMm > 0 ? ('留' + S.gapMm + 'mm') : '紧贴';

    if (H.curInner) {
      q('p-inner-stat').textContent = '✓ 已识别内孔：' + shortLabel(H.curInner.frame) + ' + ' + shortLabel(H.curInner.photo);
    } else {
      q('p-inner-stat').textContent = '框与图叠放（或 Shift 双选）自动贴合内孔。';
    }
    q('p-fit-photo').disabled = S.busy || !H.curInner;
    q('p-fit-frame').disabled = S.busy || !H.curInner;
    p.shadow.querySelectorAll('[data-fit]').forEach((b) => {
      b.classList.toggle('on', b.dataset.fit === S.fitMode);
    });
    p.shadow.querySelectorAll('[data-ov]').forEach((b) => {
      b.classList.toggle('on', Math.abs(parseFloat(b.dataset.ov) - S.innerOverlapMm) < 0.05);
    });
    q('p-undo-snap').disabled = S.busy || !H.snapUndo.length;
    q('p-undo-snap').textContent = H.snapUndo.length ? ('撤销(' + H.snapUndo.length + ')') : '撤销';

    // Tab 2: 去杂裁边（任意 ≥2px 透明空边即允许手动精裁；wasted 阈值仅用于底部自动气泡防打扰）
    const info = H.curInfo;
    const hasWaste = !!(info && info.box && (info.box.canTrim || info.box.wasted));
    const hasRawWaste = !!(info && info.box && info.box.rawBox && (info.box.rawBox.canTrim || info.box.rawBox.wasted));
    const hasDust = !!(info && info.box && (info.box.dustCount > 0 || info.box.hasGhostAlpha));

    q('p-dim').textContent = hasWaste ? (info.newMmW.toFixed(1) + '×' + info.newMmH.toFixed(1) + 'mm') : '';
    if (!info) {
      q('p-outer-stat').textContent = '请在画布选中单张图片，即可检测透明空边与角落白墨残渣。';
    } else if (hasWaste || hasDust) {
      const parts = [];
      if (hasWaste) {
        const cutW = Math.max(0, info.box.srcW - info.box.cw);
        const cutH = Math.max(0, info.box.srcH - info.box.ch);
        parts.push('空边 ' + info.oldMmW.toFixed(1) + '×' + info.oldMmH.toFixed(1) + ' → ' + info.newMmW.toFixed(1) + '×' + info.newMmH.toFixed(1) + 'mm (可裁 ' + cutW + '×' + cutH + 'px)');
      }
      if (info.box.dustCount > 0) parts.push('孤立杂点×' + info.box.dustCount);
      else if (info.box.hasGhostAlpha) parts.push('低透明毛刺×' + (info.box.ghostPx || 0));
      if (info.hasGray) parts.push('同步裁高度图');
      q('p-outer-stat').textContent = '检测到：' + parts.join(' · ');
    } else {
      q('p-outer-stat').textContent = '当前选中图已干净且紧贴实边（0px 透明空边 · 0 杂点），无需裁边去杂。';
    }

    q('p-clean-trim').disabled = S.busy || !(hasWaste || hasDust);
    q('p-clean-trim').textContent = S.busy ? '处理中…' : '去杂并裁紧';
    q('p-trim-only').disabled = S.busy || !hasRawWaste;
    q('p-dust-only').disabled = S.busy || !hasDust;
    q('p-undo-clean').disabled = S.busy || !H.cleanUndo.length;
    q('p-undo-clean').textContent = H.cleanUndo.length ? ('撤销(' + H.cleanUndo.length + ')') : '撤销';
    q('p-all').disabled = S.busy;
    q('p-all').textContent = H.batchCount >= 2 ? ('全画布批量去杂裁边 (' + H.batchCount + '张)') : '全画布批量去杂裁边';
    p.shadow.querySelectorAll('[data-pad]').forEach((b) => {
      b.classList.toggle('on', parseInt(b.dataset.pad, 10) === S.padPx);
    });
    q('p-thr').value = String(S.alphaThr);
    q('p-thr-v').textContent = String(S.alphaThr);
    q('p-autoprompt').checked = S.autoPrompt;
  }

  function openPanel(initialTab) {
    if (!H.started) return;
    if (!is2d()) { toast('请先打开 2D 设计画布再使用实边吸附与去杂裁边'); return; }
    if (initialTab === 'snap' || initialTab === 'clean') { S.tab = initialTab; savePrefs(); }
    const mc = getCanvas();
    const cur = activeImage(mc);
    if (cur) H.dismissed.delete(cur.id);
    const p = buildPanel();
    if (!p) return;
    S.panelOpen = true;
    p.open();
    renderBar();
    scanSelected();
    scheduleBatchCount();
  }

  function bindCanvas(mc) {
    if (H.boundMc === mc) return;
    unbindCanvas();
    if (!mc) return;
    H.boundMc = mc;
    H.mc = mc;
    const onSel = () => { H.lockX = H.lockY = null; scheduleScan(80); };
    const onClear = () => {
      H.curInfo = null; H.curInner = null; H.curPair = null;
      H.lockX = H.lockY = null; H.hoverPreview = false; H.hoverInner = false;
      renderBar(); renderPanel();
    };
    const onMod = () => { H.snapGuides = []; H.lockX = H.lockY = null; scheduleScan(160); };
    const onUp = () => { H.lockX = H.lockY = null; };
    const onAfter = (opt) => drawHoverOverlay(opt);
    const evs = [
      ['selection:created', onSel],
      ['selection:updated', onSel],
      ['selection:cleared', onClear],
      ['object:moving', onObjectMoving],
      ['object:scaling', onObjectScaling],
      ['object:modified', onMod],
      ['mouse:up', onUp],
      ['object:added', () => scheduleBatchCount()],
      ['after:render', onAfter],
    ];
    // 在官方 AlignGuidLinePlugin 之前插入 index-0 轻量快照钩子，确保我方单轴仲裁读取未拉偏原始坐标
    try {
      const prePairs = [['object:moving', onPreObjectMoving], ['object:scaling', onPreObjectScaling]];
      if (!mc.__eventListeners) mc.__eventListeners = {};
      for (const [ev, fn] of prePairs) {
        if (!Array.isArray(mc.__eventListeners[ev])) mc.__eventListeners[ev] = [];
        mc.__eventListeners[ev].unshift(fn);
        H.preHandlers.push([mc, ev, fn]);
      }
    } catch (_) {}
    for (const [ev, fn] of evs) {
      try { mc.on(ev, fn); H.offHandlers.push([mc, ev, fn]); } catch (_) {}
    }
    scheduleScan(160);
  }

  function unbindCanvas() {
    for (const [mc, ev, fn] of H.preHandlers) {
      try { mc.off(ev, fn); } catch (_) {}
    }
    H.preHandlers = [];
    for (const [mc, ev, fn] of H.offHandlers) {
      try { mc.off(ev, fn); } catch (_) {}
    }
    H.offHandlers = [];
    H.rawMove = H.rawScale = null;
    H.boundMc = null;
  }

  let ticker = null;
  function start() {
    if (H.started) return;
    H.started = true;
    ensureBar();
    const tick = () => {
      if (!H.started) return;
      if (!is2d()) {
        if (H.host) H.host.style.display = 'none';
        return;
      }
      const mc = getCanvas();
      if (mc && mc !== H.boundMc) bindCanvas(mc);
    };
    tick();
    ticker = EM.every ? EM.every(800, tick) : { stop: () => {} };
  }

  function stop() {
    H.started = false;
    ++H.scanEpoch;
    if (H.scanTimer) { clearTimeout(H.scanTimer); H.scanTimer = 0; }
    if (H.batchTimer) { clearTimeout(H.batchTimer); H.batchTimer = 0; }
    if (H.snapGuideTimer) { clearTimeout(H.snapGuideTimer); H.snapGuideTimer = 0; }
    if (ticker && ticker.stop) { ticker.stop(); ticker = null; }
    unbindCanvas();
    H.curInfo = null; H.curInner = null; H.curPair = null;
    H.lockX = H.lockY = null; H.snapGuides = []; H.hoverPreview = false; H.hoverInner = false; S.panelOpen = false;
    if (H.host) { H.host.remove(); H.host = H.shadow = null; }
    if (H.panelCtrl) { H.panelCtrl.destroy(); H.panelCtrl = null; }
  }

  window.__EM_TIGHT_BOUNDS = {
    version: VERSION, state: S,
    open: openPanel,
    close: () => { if (H.panelCtrl) H.panelCtrl.close(); S.panelOpen = false; renderBar(); },
    toggle: () => { if (S.panelOpen && H.panelCtrl) { H.panelCtrl.close(); S.panelOpen = false; renderBar(); } else openPanel(); },
    isOpen: () => !!S.panelOpen,
    scanSelected, trimSelected, trimAll, runCleanAction,
    fitToHollowFrame, alignPairRealEdges,
    undoSnap, undoClean, undoLast,
    analyzeAlphaBounds, trimImageObject, quickBoxInfo, worldAabbOfBox, findHollowPair, stop,
  };

  EM.register({
    id: PLUGIN_ID,
    name: '实边吸附与去杂裁边',
    desc: '与官方互补的智能实边/画框内孔/缩放/间距磁吸 + 独立去杂裁边',
    defaultOn: true,
    actionLabel: '打开',
    open: openPanel,
    start,
    stop,
  });
})();
