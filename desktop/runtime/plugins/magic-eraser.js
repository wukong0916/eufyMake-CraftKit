/* =============================================================================
 * 魔术擦除 Magic Eraser  v1.1.0
 * 给 eufyMake Studio 的图片工具栏加一个"带容差的魔术橡皮擦"（对标 PS 魔术橡皮擦）
 *
 * 设计要点（为什么不用宿主自带的 EraserPlugin）：
 *   宿主的 EraserPlugin 在进入模式时会把原图 opacity 置 0，靠 clone 一张副本在上面画，
 *   退出时走 editor.cloneImage() 回写。这条链路有 4 个坑：
 *     1) 状态快照是单例覆写，嵌套进出会冲掉原 opacity/位置；
 *     2) cloneImage 会降采样（900×700 → 500×389）；
 *     3) getNewSrc() 的坐标系含 crop/flip/clipPath，外部注入 mask 会错位；
 *     4) 灰度/白墨层缓存 _cacheGrayHash 不会跟着源图更新。
 *   本插件改成"就地换源"：直接 img.setSrc(dataURL)，left/top/scale/opacity/angle
 *   全不动，像素尺寸由 setSrc 从新位图自然宽度重算，再显式失效灰度缓存。
 *
 * v1.1 补充两个实测结论：
 *   - 宿主的显示位图是分级的（导入后 _element 可能只有 500 宽，_dsBaseElement 同档），
 *     直接拿它做擦除会把成图压到 500。改用 await img.getOriginalSrc() 取原始全分辨率图。
 *   - 宿主撤销 HistoryPlugin.historySave() 是空实现（历史栈恒为 0），所以撤销栈自管；
 *     撤销时必须连 _cacheHash 一起还原，否则画面回来了、打印读的还是擦过的原图。
 *
 * 接入点：图片选中后浮动工具栏里的橡皮擦图标右侧插入一个"魔术擦除"按钮。
 * ========================================================================== */
(function () {
  'use strict';
  if (!window.EM) { console.warn('[magic-eraser] EM runtime 未注入，插件跳过'); return; }
  var EM = window.EM;
  var VERSION = '2.0.0';

  var S = {
    active: false,      // 魔术擦除模式是否开启
    contextOpened: false,
    tolerance: 32,      // 容差 0-255（PS fuzz 对齐：RGB 三通道各自允许的偏差）
    feather: 1,         // 羽化 0-3 px
    contiguous: true,   // 只擦相连区域（否则全图同色一起擦）
    busy: false,
    lastStat: null,
    undoStack: [],      // 本插件自管的撤销栈（宿主 HistoryPlugin 在这版里是空实现）
  };

  var Host = { mc: null, ed: null, boundEl: null, cursor: '' };
  var UI = { panelCtrl: null, shadow: null, offToolbar: null, runTimer: 0, generation: 0 };

  function host() {
    var mc = Host.mc;
    if (mc && !mc.disposed && mc.upperCanvasEl && mc.upperCanvasEl.isConnected) return Host;
    Host.mc = Host.ed = null;
    mc = (window.EM505 || window.__EM505__)?.find?.fabric?.();
    if (mc && !mc.disposed && mc.upperCanvasEl && mc.upperCanvasEl.isConnected) {
      Host.mc = mc;
      Host.ed = mc.editor || null;
    }
    return Host;
  }

  function activeImage() {
    host();
    if (!Host.mc) return null;
    var o = Host.mc.getActiveObject();
    if (o && o.type === 'activeSelection' && typeof o.getObjects === 'function') {
      var inner = o.getObjects();
      return inner.length === 1 && inner[0].type === 'image' ? inner[0] : null;
    }
    return o && o.type === 'image' ? o : null;
  }

  /* ------------------------------------------------------- 坐标换算工具 */
  function invertMatrix(m) {           // fabric 矩阵 [a,b,c,d,e,f]
    var a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5];
    var det = a * d - b * c;
    if (!det) return null;
    var ia = d / det, ib = -b / det, ic = -c / det, id = a / det;
    return [ia, ib, ic, id, (c * f - d * e) / det, (b * e - a * f) / det];
  }

  function applyMatrix(m, x, y) {
    return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
  }

  /* 屏幕事件 → 图像位图上的像素坐标 */
  function scenePoint(e) {
    var mc = host().mc;
    if (!mc) return null;
    if (typeof mc.getScenePoint === 'function') {
      return mc.getScenePoint(e);
    }
    var el = mc.upperCanvasEl;
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    var inv = invertMatrix(mc.viewportTransform || [1, 0, 0, 1, 0, 0]);
    if (!inv) return null;
    return applyMatrix(inv,
      (e.clientX - r.left) * (mc.width || r.width) / r.width,
      (e.clientY - r.top) * (mc.height || r.height) / r.height);
  }

  function eventToPixel(img, e) {
    var scene = scenePoint(e);
    return scene && sceneToPixel(img, scene.x, scene.y);
  }

  function sceneToPixel(img, sx, sy) {
    var m = img.calcTransformMatrix ? img.calcTransformMatrix() : null;
    var inv = m ? invertMatrix(m) : null;
    var u, v;
    if (inv) {
      var p = applyMatrix(inv, sx, sy);
      u = p.x / img.width + 0.5;
      v = p.y / img.height + 0.5;
    } else {
      u = (sx - img.left) / ((img.width || 1) * (img.scaleX || 1));
      v = (sy - img.top) / ((img.height || 1) * (img.scaleY || 1));
    }
    var bw = baseBitmapSize(img);
    var full = fullImageUV(img, { u: u, v: v });
    return {
      u: u, v: v, fullU: full.u, fullV: full.v,
      x: samplePixel(full.u, bw.w), y: samplePixel(full.v, bw.h),
      inside: u >= 0 && u <= 1 && v >= 0 && v <= 1,
      w: bw.w, h: bw.h,
    };
  }

  function clamp01(v) { return Math.min(1, Math.max(0, v)); }

  function samplePixel(v, size) { return Math.min(size - 1, Math.floor(clamp01(v) * size)); }

  function referenceSize(img) {
    var el = img._element || {};
    var elW = el.naturalWidth || el.width || 0;
    var elH = el.naturalHeight || el.height || 0;
    var spanW = (img.cropX || 0) + (img.width || 0);
    var spanH = (img.cropY || 0) + (img.height || 0);
    // Studio 5.x 降采样代理（_dsTier）仅缩小 _element，但 img.width / cropX 仍处于原图逻辑像素空间
    var logW = Math.max(img.originWidth || 0, img.pixelWidth || 0, (img.imageOriginSize && img.imageOriginSize.width) || 0, spanW);
    var logH = Math.max(img.originHeight || 0, img.pixelHeight || 0, (img.imageOriginSize && img.imageOriginSize.height) || 0, spanH);
    if (img._dsTier != null || spanW > elW + 2 || spanH > elH + 2) {
      return { w: Math.max(1, logW), h: Math.max(1, logH) };
    }
    return { w: Math.max(1, elW || logW), h: Math.max(1, elH || logH) };
  }

  function fullImageUV(img, uv) {
    if (uv.rawFull) return uv;
    if (uv.fullU != null && uv.fullV != null) return { u: uv.fullU, v: uv.fullV };
    var ref = referenceSize(img);
    var cx = img.cropX || 0, cy = img.cropY || 0;
    if (!cx && !cy && Math.abs((img.width || ref.w) - ref.w) <= 4 && Math.abs((img.height || ref.h) - ref.h) <= 4) {
      return { u: clamp01(uv.u), v: clamp01(uv.v) };
    }
    return {
      u: clamp01((cx + uv.u * (img.width || ref.w)) / Math.max(1, ref.w)),
      v: clamp01((cy + uv.v * (img.height || ref.h)) / Math.max(1, ref.h)),
    };
  }

  /* 取图像真实位图（宿主可能把显示元素降采样过，优先用 base 元素） */
  function baseElement(img) {
    var cand = [img._dsBaseElement, img._element, img._originalElement];
    var best = null;
    for (var i = 0; i < cand.length; i++) {
      var el = cand[i];
      if (!el) continue;
      var w = el.naturalWidth || el.width || 0;
      var h = el.naturalHeight || el.height || 0;
      if (!w || !h) continue;
      if (!best || w * h > best.w * best.h) best = { el: el, w: w, h: h };
    }
    return best;
  }

  function baseBitmapSize(img) {
    var b = baseElement(img);
    return b ? { w: b.w, h: b.h } : { w: Math.round(img.width), h: Math.round(img.height) };
  }

  function toCanvas(el, w, h) {
    var cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(el, 0, 0, w, h);
    return cv;
  }

  /* ============================================================ 擦除核心 */
  /**
   * 扫描线 flood fill，返回 Uint8Array 掩膜（1 = 要擦）
   * 容差语义与 PS 魔术橡皮擦一致：RGB 三通道各自偏差 <= tolerance；
   * alpha 单独用宽松门限，避免把半透明描边整片吃掉。
   */
  function buildMask(data, w, h, seedX, seedY, tolerance, contiguous) {
    var mask = new Uint8Array(w * h);
    if (seedX < 0 || seedY < 0 || seedX >= w || seedY >= h) return { mask: mask, count: 0, seed: null };
    var seed = (seedY * w + seedX) << 2;
    var r0 = data[seed], g0 = data[seed + 1], b0 = data[seed + 2], a0 = data[seed + 3];
    if (a0 < 8) return { mask: mask, count: 0, seed: [r0, g0, b0, a0], alreadyTransparent: true };
    var tol = tolerance | 0;
    var tolA = Math.max(24, tol);

    function match(i) {
      var p = i << 2;
      var a = data[p + 3];
      if (a < 8 || Math.abs(a - a0) > tolA) return false;
      return Math.abs(data[p] - r0) <= tol &&
        Math.abs(data[p + 1] - g0) <= tol &&
        Math.abs(data[p + 2] - b0) <= tol;
    }

    var count = 0;
    if (!contiguous) {
      for (var i = 0; i < w * h; i++) if (match(i)) { mask[i] = 1; count++; }
      return { mask: mask, count: count, seed: [r0, g0, b0, a0] };
    }

    // 扫描线填充：栈里只放"种子像素"，每行成段标记，避免逐像素入栈爆内存
    var start = seedY * w + seedX;
    if (!match(start)) return { mask: mask, count: 0, seed: [r0, g0, b0, a0] };
    var stack = [start];
    while (stack.length) {
      var idx = stack.pop();
      if (mask[idx] || !match(idx)) continue;
      var y = (idx / w) | 0;
      var row = y * w;
      var x1 = idx - row, x2 = x1;
      while (x1 > 0 && !mask[row + x1 - 1] && match(row + x1 - 1)) x1--;
      while (x2 < w - 1 && !mask[row + x2 + 1] && match(row + x2 + 1)) x2++;
      for (var x = x1; x <= x2; x++) { mask[row + x] = 1; count++; }
      for (var d = -1; d <= 1; d += 2) {
        var yy = y + d;
        if (yy < 0 || yy >= h) continue;
        var base = yy * w, run = false;
        for (var xx = x1; xx <= x2; xx++) {
          if (!mask[base + xx] && match(base + xx)) {
            if (!run) { stack.push(base + xx); run = true; }
          } else run = false;
        }
      }
    }
    return { mask: mask, count: count, seed: [r0, g0, b0, a0] };
  }

  function boxBlur(src, w, h, radius) {
    var r = radius | 0;
    if (r <= 0) return src;
    var tmp = new Float32Array(w * h);
    var out = new Uint8ClampedArray(w * h);
    var win = r * 2 + 1;
    var x, y, sum, i;
    for (y = 0; y < h; y++) {
      var row = y * w;
      sum = 0;
      for (x = -r; x <= r; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))];
      for (x = 0; x < w; x++) {
        tmp[row + x] = sum / win;
        sum -= src[row + Math.min(w - 1, Math.max(0, x - r))];
        sum += src[row + Math.min(w - 1, Math.max(0, x + r + 1))];
      }
    }
    for (x = 0; x < w; x++) {
      sum = 0;
      for (y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (y = 0; y < h; y++) {
        out[y * w + x] = sum / win;
        sum -= tmp[Math.min(h - 1, Math.max(0, y - r)) * w + x];
        sum += tmp[Math.min(h - 1, Math.max(0, y + r + 1)) * w + x];
      }
    }
    return out;
  }

  /**
   * 对一张 canvas 做魔术擦除，返回新 canvas
   * @return {{canvas: HTMLCanvasElement, erased: number, total: number, ms: number, seed: number[]}}
   */
  function erase(cv, px, py, opts) {
    opts = opts || {};
    var tolerance = opts.tolerance == null ? S.tolerance : opts.tolerance;
    var contiguous = opts.contiguous == null ? S.contiguous : !!opts.contiguous;
    var feather = opts.feather == null ? S.feather : opts.feather;
    var t0 = performance.now();

    var w = cv.width, h = cv.height;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    var frame = ctx.getImageData(0, 0, w, h);
    var res = buildMask(frame.data, w, h, px, py, tolerance, contiguous);

    if (res.alreadyTransparent) {
      return { canvas: cv, erased: 0, total: w * h, seed: res.seed,
        alreadyTransparent: true, ms: Math.round(performance.now() - t0) };
    }
    var out = document.createElement('canvas');
    out.width = w; out.height = h;
    var octx = out.getContext('2d');
    octx.drawImage(cv, 0, 0);

    if (res.count) {
      var arr = new Uint8ClampedArray(w * h);
      for (var i = 0; i < w * h; i++) arr[i] = res.mask[i] ? 255 : 0;
      if (feather > 0) arr = boxBlur(arr, w, h, feather);

      var mcv = document.createElement('canvas');
      mcv.width = w; mcv.height = h;
      var mctx = mcv.getContext('2d');
      var mid = mctx.createImageData(w, h);
      for (var j = 0; j < w * h; j++) {
        var q = j << 2;
        mid.data[q] = 0; mid.data[q + 1] = 0; mid.data[q + 2] = 0;
        mid.data[q + 3] = arr[j];
      }
      mctx.putImageData(mid, 0, 0);
      octx.globalCompositeOperation = 'destination-out';
      octx.drawImage(mcv, 0, 0);
      octx.globalCompositeOperation = 'source-over';
    }

    return {
      canvas: out,
      erased: res.count,
      total: w * h,
      ms: Math.round(performance.now() - t0),
      seed: res.seed,
    };
  }

  /* ---------------------------------------------------- 写回图像对象 */
  /* ------------------------------------------------- 撤销栈（自管） */
  // 本软件这版 HistoryPlugin 的 historySave 是空实现（`async historySave(){}`），
  // history 永远为空、Ctrl+Z 对任何操作都不生效，所以魔术擦除必须自带撤销栈。
  var UNDO_MAX = 12;

  function geometryOf(img) {
    return {
      left: img.left, top: img.top, width: img.width, height: img.height,
      scaleX: img.scaleX, scaleY: img.scaleY, angle: img.angle, opacity: img.opacity,
      originX: img.originX, originY: img.originY,
      flipX: img.flipX, flipY: img.flipY, skewX: img.skewX, skewY: img.skewY,
      cropX: img.cropX, cropY: img.cropY, strokeWidth: img.strokeWidth,
    };
  }

  function snapshotOf(img) {
    return {
      id: img.id,
      img: img,
      mc: Host.mc,
      src: String(img.getSrc()),
      element: img._element || null,
      origElement: img._originalElement || null,
      ref: referenceSize(img),
      baseElement: img._dsBaseElement,
      skipDownsample: img._skipDownsample,
      dsTier: img._dsTier,
      geom: geometryOf(img),
      pw: img.pixelWidth, ph: img.pixelHeight,
      originW: img.originWidth, originH: img.originHeight,
      // 宿主的"原始全分辨率图"是靠 _cacheHash 去 ImageResource 里查的，
      // 不还原这个 key，撤销后画面回来了、但打印用的还是擦过的图。
      cacheHash: img._cacheHash,
      originSize: img.imageOriginSize ? { width: img.imageOriginSize.width, height: img.imageOriginSize.height } : null,
      dpi: img._importedDpi,
      gray: img._cacheGrayHash,
      grayCrop: img._cacheGrayHash_crop,
      at: Date.now(),
    };
  }

  function findImageById(id) {
    var mc = Host.mc;
    if (!mc || !id) return null;
    var list = mc.getObjects() || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
      var kids = list[i]._objects;
      if (kids && kids.length) {
        for (var j = 0; j < kids.length; j++) if (kids[j].id === id) return kids[j];
      }
    }
    return null;
  }

  function pushUndo(snap) {
    S.undoStack.push(snap);
    if (S.undoStack.length > UNDO_MAX) S.undoStack.shift();
  }

  function applyGeometrySoon(img, keep, ref, mc, metadata, explicitCur) {
    var cur = (explicitCur && explicitCur.w > 0 && explicitCur.h > 0) ? explicitCur : referenceSize(img);
    var uncropped = !(keep.cropX || keep.cropY) &&
      Math.abs((keep.width || ref.w) - ref.w) <= 4 && Math.abs((keep.height || ref.h) - ref.h) <= 4;
    var newWidth = uncropped ? cur.w : (keep.width * cur.w / Math.max(1, ref.w));
    var newHeight = uncropped ? cur.h : (keep.height * cur.h / Math.max(1, ref.h));
    var physW = keep.width * (keep.scaleX == null ? 1 : keep.scaleX);
    var physH = keep.height * (keep.scaleY == null ? 1 : keep.scaleY);
    if (newWidth > 0 && newHeight > 0) {
      img.set(Object.assign({}, keep, {
        cropX: uncropped ? 0 : ((keep.cropX || 0) * cur.w / Math.max(1, ref.w)),
        cropY: uncropped ? 0 : ((keep.cropY || 0) * cur.h / Math.max(1, ref.h)),
        width: newWidth, height: newHeight,
        scaleX: physW / newWidth, scaleY: physH / newHeight,
      }));
    } else img.set(keep);
    if (metadata) metadata();
    if (img.setCoords) img.setCoords();
    if (mc && !mc.disposed) mc.requestRenderAll();
  }

  function undoLast() {
    if (S.busy) return 'busy';
    var snap = S.undoStack[S.undoStack.length - 1];
    if (!snap) return 'empty';
    var mc = host().mc;
    var img = mc && mc === snap.mc && (findImageById(snap.id) ||
      (mc.getObjects().indexOf(snap.img) >= 0 ? snap.img : null));
    if (!img) {
      S.undoStack.pop();
      updateUndoButton();
      EM.toast('原图已不在画布上');
      return 'no-image';
    }
    function restored() {
      applyGeometrySoon(img, snap.geom, snap.ref, mc, function () {
        invalidateGray(img);
        img.pixelWidth = snap.pw;
        img.pixelHeight = snap.ph;
        img.originWidth = snap.originW;
        img.originHeight = snap.originH;
        img._cacheHash = snap.cacheHash;
        img._dsBaseElement = snap.baseElement;
        img._originalElement = snap.origElement || snap.element || img._element;
        img._skipDownsample = snap.skipDownsample;
        img._dsTier = snap.dsTier;
        img.imageOriginSize = snap.originSize;
        img._importedDpi = snap.dpi;
        img._cacheGrayHash = snap.gray;
        img._cacheGrayHash_crop = snap.grayCrop;
      });
      S.undoStack.pop();
      S.lastStat = null;
      refreshPanelStat('已撤销上一次擦除');
      EM.toast('已撤销上一次擦除');
    }
    function failed(e) { EM.toast('撤销失败：' + e.message); }
    try {
      if (snap.element && (snap.element.naturalWidth || snap.element.width) && img.setElement) {
        img.setElement(snap.element);
        restored();
      } else {
        var pending = img.setSrc(snap.src);
        S.busy = true;
        updateUndoButton();
        Promise.resolve(pending).then(restored).catch(failed).finally(function () {
          S.busy = false;
          updateUndoButton();
        });
      }
    } catch (e) { failed(e); return 'error'; }
    return 'ok';
  }

  function invalidateGray(img) {
    try {
      img._cacheGrayHash = null;
      img._cacheGrayHash_crop = null;
      img._cacheOriginalGrayHash = null;
      img._needsCacheOptimization = null;
      img._cropCacheDirty = true;
      img.set('dirty', true);
    } catch (e) { /* 忽略：字段名随版本可能变化 */ }
  }

  function applyResult(img, outCanvas, stat) {
    var snap = snapshotOf(img);
    var ed = Host.ed;
    var dataUrl = outCanvas.toDataURL('image/png');
    var outW = outCanvas.width, outH = outCanvas.height;
    img._skipDownsample = true;
    return Promise.resolve(img.setSrc(dataUrl)).then(function () {
      applyGeometrySoon(img, snap.geom, snap.ref, snap.mc, function () {
        invalidateGray(img);
        img._skipDownsample = true;
        img._dsToken = (img._dsToken || 0) + 1;
        img._dsTier = undefined;
        img._dsBaseElement = img._element;
        img._originalElement = img._element;
        img._cacheHash = '';
        img.pixelWidth = img.originWidth = outW;
        img.pixelHeight = img.originHeight = outH;
        img.imageOriginSize = { width: outW, height: outH };
      }, { w: outW, h: outH });
      pushUndo(snap);
      try {
        if (ed && ed.historySave) Promise.resolve(ed.historySave()).catch(function () {});
      } catch (e) { /* 宿主可能没有历史功能 */ }
      var pct = (stat.erased / stat.total * 100).toFixed(1);
      S.lastStat = {
        pct: pct, reduced: stat.reduced, erased: stat.erased, total: stat.total,
        ms: stat.ms, seed: stat.seed, w: outW, h: outH,
        srcSize: stat.srcSize, original: stat.original,
      };
      refreshPanelStat();
      if (stat.reduced) {
        EM.toast('已擦除 ' + pct + '%（超大原图已等比缩至 ' + outW + '×' + outH + '，点撤销可还原原分辨率）', 3600);
      } else {
        EM.toast('已擦除 ' + pct + '% 区域');
      }
    });
  }

  // 一张 3000×2000 的图全分辨率擦除约 6MP；超过 12MP 在安全代理上求遮罩后，≤36MP 回投原分辨率零降采样！
  var MAX_ERASE_PIXELS = 12 * 1000 * 1000;
  var MAX_FULLRES_PROJECT_PIXELS = 36 * 1000 * 1000;

  function loadImageEl(url) {
    return new Promise(function (resolve, reject) {
      var i = new Image();
      i.onload = function () { resolve(i); };
      i.onerror = function () { reject(new Error('decode fail')); };
      if (!/^(data|blob):/i.test(url)) i.crossOrigin = 'anonymous';
      i.src = url;
    });
  }

  /**
   * 挑最高分辨率的源：宿主把显示位图分了级（_element 可能是 2048 档，_dsBaseElement 是 500 档），
   * 但 img.getOriginalSrc() 能拿到原始全分辨率图（3000×2000 实测是 dataURL）。
   * 优先原始图，解不出来就退回内存里最大的那个位图。
   */
  function bestSource(img) {
    // 若已被清晰化/擦除锁定全分辨率位图（_skipDownsample 且非降采样代理），优先直接用当前 _element，避免 _cacheHash 误取修改前的旧图
    var curEl = img._element;
    var curW = curEl ? (curEl.naturalWidth || curEl.width || 0) : 0;
    var curH = curEl ? (curEl.naturalHeight || curEl.height || 0) : 0;
    var ref = referenceSize(img);
    if (curEl && curW > 0 && curH > 0 && (img._skipDownsample || !img._cacheHash) &&
        img._dsTier == null && curW >= ref.w - 4 && curH >= ref.h - 4) {
      return Promise.resolve({ el: curEl, w: curW, h: curH, original: true });
    }
    var p;
    try {
      p = (typeof img.getOriginalSrc === 'function' && img._cacheHash)
        ? Promise.resolve(img.getOriginalSrc()).catch(function () { return null; })
        : Promise.resolve(null);
    } catch (e) { p = Promise.resolve(null); }
    return p.then(function (src) {
      if (!src) return null;
      return loadImageEl(src).then(function (el) { return el; }, function () { return null; });
    }).then(function (orig) {
      var els = [orig, img._element, img._dsBaseElement, img._originalElement];
      var best = null;
      for (var i = 0; i < els.length; i++) {
        var e = els[i];
        if (!e) continue;
        var w = e.naturalWidth || e.width || 0;
        var h = e.naturalHeight || e.height || 0;
        if (!w || !h) continue;
        if (!best || w * h > best.w * best.h) best = { el: e, w: w, h: h, original: e === orig };
      }
      return best;
    });
  }

  /**
   * @param img fabric 图像对象
   * @param uv  {{u:0..1, v:0..1}} 归一化点击位置（与位图分辨率无关）
   */
  function runOn(img, uv) {
    var generation = UI.generation;
    var mc = host().mc;
    var full = fullImageUV(img, uv);
    return bestSource(img).then(function (src) {
      if (generation !== UI.generation || host().mc !== mc) return;
      if (!src) { EM.toast('无法读取当前图片，请重新选中后再试'); return; }
      var w = src.w, h = src.h;
      if (w * h > MAX_ERASE_PIXELS) {
        var k = Math.sqrt(MAX_ERASE_PIXELS / (w * h));
        w = Math.max(1, Math.floor(w * k));
        h = Math.max(1, Math.min(Math.floor(h * k), Math.floor(MAX_ERASE_PIXELS / w)));
        w = Math.min(w, MAX_ERASE_PIXELS);
      }
      var origWorkData = null;
      var cv = toCanvas(src.el, w, h);
      var needProject = (w !== src.w || h !== src.h) && (src.w * src.h <= MAX_FULLRES_PROJECT_PIXELS);
      if (needProject) {
        origWorkData = new Uint8ClampedArray(cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data);
      }
      var stat = erase(cv, samplePixel(full.u, w), samplePixel(full.v, h), {});
      if (!stat.erased) {
        var message = stat.alreadyTransparent ? '此处已是透明区域' : '没有可擦除的像素';
        refreshPanelStat(message);
        EM.toast(message);
        return;
      }
      var finalCanvas = stat.canvas;
      // U07: 12MP~36MP 大图在代理尺寸求完擦除遮罩后，按保留比率无损回投到原始分辨率，避免静默降低印刷清晰度！
      if (needProject && origWorkData) {
        var afterData = stat.canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
        var maskCv = document.createElement('canvas');
        maskCv.width = w; maskCv.height = h;
        var mCtx = maskCv.getContext('2d');
        var mImg = mCtx.createImageData(w, h);
        var md = mImg.data;
        for (var pi = 0; pi < w * h; pi++) {
          var oi = pi * 4 + 3;
          var oa = origWorkData[oi], na = afterData[oi];
          md[oi] = oa > 0 ? Math.min(255, Math.round((na * 255) / oa)) : 255;
        }
        mCtx.putImageData(mImg, 0, 0);
        var fullCv = document.createElement('canvas');
        fullCv.width = src.w; fullCv.height = src.h;
        var fCtx = fullCv.getContext('2d');
        fCtx.drawImage(src.el, 0, 0, src.w, src.h);
        fCtx.globalCompositeOperation = 'destination-in';
        fCtx.imageSmoothingEnabled = true;
        fCtx.drawImage(maskCv, 0, 0, src.w, src.h);
        fCtx.globalCompositeOperation = 'source-over';
        maskCv.width = maskCv.height = 0;
        finalCanvas = fullCv;
      }
      stat.reduced = finalCanvas.width !== src.w || finalCanvas.height !== src.h;
      stat.srcSize = src.w + '×' + src.h;
      stat.original = !!src.original;
      return applyResult(img, finalCanvas, stat);
    }).catch(function (e) {
      var message = e && e.name === 'SecurityError' ? '无法读取当前图片，请重新选中后再试' : '擦除失败：' + e.message;
      refreshPanelStat(message);
      EM.toast(message);
    }).finally(function () { S.busy = false; updateUndoButton(); });
  }

  /* ============================================================== 交互 */
  function coveredByOther(mc, img, point) {
    const items = mc.getObjects?.() || [];
    for (let i = items.length - 1; i >= 0; --i) {
      const o = items[i];
      if (o === img || (typeof o.contains === 'function' && o.contains(img, true))) return false;
      if (o.visible === false || o.selectable === false || o.evented === false || o._emSnapHelper || o.isClipOutline ||
          [o.id, o.name, o.type].some(v => v === 'workspace' || /WorkspaceBG/i.test(v || ''))) continue;
      try { if (typeof o.containsPoint === 'function') { if (o.containsPoint(point)) return true; continue; } }
      catch (_) { /* Older Fabric versions require a fabric.Point; use scene bounds. */ }
      const r = o.getBoundingRect?.(true, true);
      if (r && point.x >= r.left && point.x <= r.left+r.width && point.y >= r.top && point.y <= r.top+r.height) return true;
    }
    return false;
  }
  function onPointerDown(e) {
    if (!S.active || S.busy) return;
    if (e.button != null && e.button !== 0) return;
    var img = activeImage();
    if (!img) return;
    var mc = Host.mc;
    if (img.__corner || (img._findTargetCorner && mc.getPointer && img._findTargetCorner(mc.getPointer(e, true)))) return;
    var point = scenePoint(e);
    if (!point) return;
    var p = sceneToPixel(img, point.x, point.y);
    if (!p || !p.inside) return;                      // 点在图像外：交还原生逻辑
    if (coveredByOther(mc, img, point)) return;
    e.preventDefault();
    e.stopPropagation();
    // 与 fabric 的监听器同节点时，stopPropagation 挡不住同节点后续监听，必须用 immediate
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    S.busy = true;
    updateUndoButton();
    UI.runTimer = setTimeout(function () {
      UI.runTimer = 0;
      if (activeImage() !== img) { S.busy = false; updateUndoButton(); return; }
      runOn(img, p);
    }, 16);
  }

  function bindCanvas(el) {
    if (el === Host.boundEl) return;
    if (Host.boundEl) {
      Host.boundEl.removeEventListener('pointerdown', onPointerDown, true);
      Host.boundEl.style.cursor = Host.cursor;
    }
    Host.boundEl = el;
    if (el) {
      Host.cursor = el.style.cursor;
      if (activeImage()) el.style.cursor = 'crosshair';
      el.addEventListener('pointerdown', onPointerDown, true);
    }
  }

  /* ================================================================ UI */
  var ICON_SVG =
    "<svg xmlns='http://www.w3.org/2000/svg' width='28' height='28' viewBox='0 0 28 28' fill='none'>" +
    "<path d='M6.8 21.2 17.6 10.4' stroke='#333842' stroke-width='1.5' stroke-linecap='round'/>" +
    "<path d='M14.3 10.6 17.4 13.7' stroke='#333842' stroke-width='1.5' stroke-linecap='round'/>" +
    "<path d='M19.8 6.4V9.4M18.3 7.9H21.3' stroke='#333842' stroke-width='1.35' stroke-linecap='round'/>" +
    "<path d='M20.6 13.4V15.6M19.5 14.5H21.7' stroke='#333842' stroke-width='1.3' stroke-linecap='round'/>" +
    "<path d='M12.4 6.8V8.8M11.4 7.8H13.4' stroke='#333842' stroke-width='1.25' stroke-linecap='round'/>" +
    "</svg>";

  function ensurePanel() {
    if (UI.panelCtrl) return true;
    var panelCtrl = window.EMUI && EMUI.createPanel({
      id: 'me-panel', title: '魔术擦除', width: 276, onClose: function () { exit(); }
    });
    if (!panelCtrl) return false;
    panelCtrl.panel.id = 'em-me-panel';
    UI.panelCtrl = panelCtrl;
    UI.shadow = panelCtrl.shadow;
    var style = document.createElement('style');
    style.textContent = '.em-bd{padding:7px 10px}.em-bd .em-row{margin:0 0 5px;min-height:23px}output{min-width:31px;text-align:right;font-variant-numeric:tabular-nums}input[type=range]{flex:1;min-width:0}input[type=range]::-webkit-slider-runnable-track{background:linear-gradient(to right,var(--em-acc) var(--p,0%),var(--em-bg-3) var(--p,0%))}';
    UI.shadow.appendChild(style);
    panelCtrl.body.innerHTML =
      '<label class="em-row">容差 <input type="range" data-k="tol" min="0" max="255" step="1"><output data-k="tol-v"></output></label>' +
      '<label class="em-row">羽化 <input type="range" data-k="feather" min="0" max="3" step="1"><output data-k="feather-v"></output></label>' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0">' +
      '<label class="chk" style="margin:0"><input type="checkbox" data-k="cont"> 仅擦相连</label>' +
      '<button type="button" class="em-btn" data-k="undo" style="flex:none;height:24px;padding:0 10px">撤销 (0)</button></div>';
    control('cont').onchange = e => { S.contiguous = e.target.checked; };
    control('tol').addEventListener('input', function (e) { S.tolerance = +e.target.value; syncControls(); });
    control('feather').addEventListener('input', function (e) { S.feather = +e.target.value; syncControls(); });
    control('undo').addEventListener('click', undoLast);
    return true;
  }

  function control(k) { return UI.shadow && UI.shadow.querySelector('[data-k="' + k + '"]'); }

  function syncControls() {
    [['tol', S.tolerance, ''], ['feather', S.feather, ' px']].forEach(function (r) {
      var el = control(r[0]);
      el.value = r[1];
      el.style.setProperty('--p', (100 * r[1] / +el.max) + '%');
      control(r[0] + '-v').textContent = r[1] + r[2];
    });
    control('cont').checked = S.contiguous;
  }

  function updateUndoButton() {
    var el = control('undo');
    if (!el) return;
    var n = S.undoStack.length;
    el.disabled = !n || S.busy;
    el.textContent = '撤销 (' + n + ')';
  }

  function refreshPanelStat(message) {
    updateUndoButton();
  }

  function isPluginToolbarBtn(el) {
    return !!el?.getAttribute && ['toolbar','magic','enhance','hdex-port','ps2026','lineart']
      .some(key => el.getAttribute('data-em-' + key + '-btn'));
  }
  function rail() { (window.EM505 || window.__EM505__)?.actions?.render?.(); }
  function buildButton(sample) {
    var img = document.createElement('img');
    img.setAttribute('data-em-magic-btn', '1');
    img.setAttribute('data-em-toolbar-btn', '1');
    img.className = sample ? sample.className : '';
    img.alt = '魔术擦除';
    img.title = '魔术擦除（带容差，一次擦掉相近颜色）';
    img.src = 'data:image/svg+xml,' + encodeURIComponent(ICON_SVG);
    img.style.cssText = 'cursor:pointer;border-radius:8px;transition:background .15s';
    img.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      toggle(img);
    });
    return img;
  }

  function injectToolbar() {
    var pg = ((window.EM505 || window.__EM505__)?.page?.() || window.EM?.page?.() || 'editor2d');
    if (pg !== 'editor2d' && pg !== '2dStudio') {
      document.querySelectorAll('[data-em-magic-btn]').forEach(b => b.remove());
      return;
    }
    const selected = activeImage();
    for (const bar of document.querySelectorAll('[class*=_buttonContainer_]')) {
      const icons = Array.from(bar.children).filter(c => !isPluginToolbarBtn(c) && String(c.className).includes('_left_img'));
      const own = bar.querySelector('[data-em-magic-btn]');
      if (!selected || icons.length < 2) { own?.remove(); continue; }
      if (!own) bar.insertBefore(buildButton(icons[1]), icons[1].nextSibling);
    }
    markButton(S.active);
  }

  function markButton(on) {
    for (const b of document.querySelectorAll('[data-em-magic-btn]')) {
      if (b.dataset.active === String(on)) continue;
      b.dataset.active = String(on);
      b.style.background = on ? 'rgba(34,197,94,.16)' : '';
      b.style.outline = on ? '2px solid rgba(34,197,94,.75)' : '';
      b.style.outlineOffset = on ? '-2px' : '';
    }
  }

  const selectionEvents = ['selection:created','selection:updated','selection:cleared'];
  function bindSelection(mc) {
    if (mc === UI.selectionCanvas) return;
    selectionEvents.forEach(ev => UI.selectionCanvas?.off?.(ev, health));
    UI.selectionCanvas = mc;
    selectionEvents.forEach(ev => mc?.on?.(ev, health));
  }
  function health() {
    const mc = host().mc, el = mc?.upperCanvasEl;
    bindSelection(mc);
    injectToolbar();
    if (!S.active) return;
    const compat = window.EM505 || window.__EM505__;
    const page = compat?.page?.();
    if ((page && !['editor2d','2dStudio'].includes(page)) ||
        (!el && Host.boundEl) ||
        (el && (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden')) ||
        (S.contextOpened && !activeImage())) { exit(); return; }
    bindCanvas(el || null);
    if (el) el.style.cursor = activeImage() ? 'crosshair' : Host.cursor;
  }
  function onBridge(...args) {
    if (S.active && args.some(v => typeof v === 'string' ? /command_print/.test(v) :
      String(v?.action || v?.msg?.action || v?.data?.action || '').startsWith('command_print'))) exit();
  }
  function enter(anchorEl) {
    if (S.active || !ensurePanel()) return;
    S.active = true;
    S.contextOpened = !!anchorEl;
    bindCanvas(host().mc?.upperCanvasEl || null);
    syncControls(); updateUndoButton();
    UI.panelCtrl.open();
    if (anchorEl && window.EMUI && typeof EMUI.positionNear === 'function') EMUI.positionNear(UI.panelCtrl.panel, anchorEl);
    markButton(true);
    rail();
  }
  function exit() {
    if (!S.active) return;
    S.active = S.contextOpened = false;
    bindCanvas(null);
    UI.panelCtrl?.close();
    markButton(false);
    rail();
  }
  function toggle(anchorEl) { S.active ? exit() : enter(anchorEl); }

  function onKey(e) {
    if (!(e.ctrlKey || e.metaKey) || (e.key || '').toLowerCase() !== 'z' || e.shiftKey) return;
    var target = e.composedPath ? e.composedPath()[0] : e.target;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA)$/i.test(target.tagName || ''))) return;
    var hostHasHistory = false;
    try {
      var ed = host().ed;
      var hp = ed && ed.getPlugin && ed.getPlugin('HistoryPlugin');
      var h = hp && hp.history;
      var hLen = 0;
      if (h) {
        if (typeof h.length === 'function') hLen = Number(h.length()) || 0;
        else if (typeof h.length === 'number') hLen = h.length;
      }
      hostHasHistory = hLen > 0;
    } catch (err) { hostHasHistory = true; }
    if (!S.active && (hostHasHistory || !S.undoStack.length)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    undoLast();
  }

  function start() {
    if (!UI.offToolbar && window.EM505) UI.offToolbar = EM505.watchToolbar(injectToolbar, { immediate: true });
    if (!UI.healthTimer) {
      UI.healthTimer = setInterval(health, 360);
      UI.offBridge = EM.on?.('bridge:out', onBridge);
      health();
    }
    window.addEventListener('keydown', onKey, true);
  }

  function stop() {
    exit();
    if (UI.offToolbar) { UI.offToolbar(); UI.offToolbar = null; }
    bindCanvas(null);
    clearInterval(UI.healthTimer); UI.healthTimer = 0;
    bindSelection(null);
    if (typeof UI.offBridge === 'function') UI.offBridge(); else EM.off?.('bridge:out', onBridge);
    UI.offBridge = null;
    UI.generation++;
    if (UI.runTimer) { clearTimeout(UI.runTimer); UI.runTimer = 0; S.busy = false; }
    window.removeEventListener('keydown', onKey, true);
    document.querySelectorAll('[data-em-magic-btn]').forEach(b => b.remove());
    if (UI.panelCtrl) UI.panelCtrl.destroy();
    UI.panelCtrl = UI.shadow = null;
    Host.mc = Host.ed = null;
  }

  /* 调试/自动化入口：控制台里 EM.magic.selftest() 可自检算法 */
  EM.magic = {
    version: VERSION,
    state: S,
    host: host,
    erase: erase,
    activeImage: activeImage,
    eventToPixel: eventToPixel,
    enter: enter,
    exit: exit,
    toggle: toggle,
    undo: undoLast,
    undoDepth: function () { return S.undoStack.length; },
    run: function (px, py) {
      var img = activeImage();
      if (!img) return 'no-image';
      if (S.busy) return 'busy';
      var b = baseBitmapSize(img);
      var uv = (px && typeof px === 'object') ? px
        : { u: (px + 0.5) / b.w, v: (py + 0.5) / b.h, rawFull: true };
      if (!Number.isFinite(uv.u) || !Number.isFinite(uv.v)) return 'invalid-position';
      S.busy = true;
      updateUndoButton();
      runOn(img, uv);
      return 'ok';
    },
    selftest: function () {
      var cnv = document.createElement('canvas');
      cnv.width = 200; cnv.height = 120;
      var c = cnv.getContext('2d');
      c.fillStyle = '#f6f7f9'; c.fillRect(0, 0, 200, 120);
      c.fillStyle = '#266edc'; c.beginPath(); c.arc(70, 60, 30, 0, 7); c.fill();
      c.fillStyle = '#d2463c'; c.fillRect(140, 30, 40, 60);
      var st = erase(cnv, 5, 5, { tolerance: 32, feather: 1 });
      var px = st.canvas.getContext('2d').getImageData(5, 5, 1, 1).data;
      var px2 = st.canvas.getContext('2d').getImageData(70, 60, 1, 1).data;
      var px3 = st.canvas.getContext('2d').getImageData(150, 60, 1, 1).data;
      return {
        erasedPct: +(st.erased / st.total * 100).toFixed(1),
        bgAlpha: px[3], circleAlpha: px2[3], rectAlpha: px3[3], ms: st.ms,
        pass: px[3] === 0 && px2[3] === 255 && px3[3] === 255,
      };
    },
  };

  EM.register({
    id: 'magic-eraser',
    name: '魔术擦除',
    desc: '带容差与羽化的魔术橡皮擦，融入图片工具栏（支持撤销）',
    defaultOn: true,
    start: start,
    stop: stop,
  });
})();
