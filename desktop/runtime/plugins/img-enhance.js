/* 画质增强：仅在内存中串联保边去纹与放大，最后一次写回。 */
(() => {
  'use strict';
  const PLUGIN_ID = 'img-enhance', VERSION = '3.7.0', MAX_FIX_PIXELS = 16e6, ALPHA_TH = 128;
  function getBridgeBase() {
    if (window.EM && typeof window.EM.getBridgeBase === 'function') return window.EM.getBridgeBase();
    return 'http://127.0.0.1:' + (Number(window.__EM_BRIDGE_PORT__) || 17820);
  }
  const lifecycle = window.__EM_ENHANCE_LIFECYCLE__ ||= {};
  const upgrading = !!window.__EM_ENHANCE;
  const resume = upgrading && (window.EM?.isEnabled?.(PLUGIN_ID) ?? lifecycle.started);
  try { window.__EM_ENHANCE?.stop?.(); } catch (_) {}
  const S = { open: false, busy: false, purpose: 'anime', mode: 'ai2x', modelId: 'anime6b',
    fidelity: 0, strength: 0, dither: 0, sharp: 0, detail: 0, preDeband: false,
    gpuReady: null, undo: [], redo: [], last: null, lockedResult: null };
  const H = { node: null, shadow: null, panel: null };
  const compat = () => window.EM505 || window.__EM505__;
  const syncRail = () => compat()?.actions?.render?.();
  const is2dPage = () => { const pg = compat()?.page?.() || window.EM?.page?.() || 'editor2d'; return pg === 'editor2d' || pg === '2dStudio'; };
  const toast = msg => window.EM?.toast?.(msg);
  let started = false, epoch = 0, selectedCanvas = null, selectedImage, timer, diagToken = 0;
  const overrides = new WeakMap();
  function hostCanvas() { const finder=compat()?.find; return finder?.fabric ? finder.fabric() : window.__emFabric || null; }
  function activeImage() {
    let o = hostCanvas()?.getActiveObject?.();
    if (o?.type === 'activeSelection') { const items = o.getObjects?.(); o = items?.length === 1 && items[0]; }
    return o?.type === 'image' ? o : null;
  }
  function loadImageEl(url) {
    return new Promise(function (resolve, reject) {
      var i = new Image();
      i.onload = function () { resolve(i); };
      i.onerror = function () { reject(new Error('位图解码失败')); };
      try { i.crossOrigin = 'anonymous'; } catch (_) {}
      i.src = url;
    });
  }

  /** 取最高分辨率的源：有些宿主把显示位图分级了，getOriginalSrc 才是原图；但绝不误拿已撤销的旧增强缓存 */
  function bestSource(img) {
    var curSrc = '';
    try { curSrc = String((typeof img.getSrc === 'function' ? img.getSrc() : '') || ''); } catch (_) {}
    var p;
    try {
      p = (typeof img.getOriginalSrc === 'function')
        ? Promise.resolve(img.getOriginalSrc()).catch(function () { return null; })
        : Promise.resolve(null);
    } catch (e) { p = Promise.resolve(null); }
    return p.then(function (src) {
      if (!src) return null;
      if (typeof src !== 'string') return src;
      const loaded = [img._element, img._dsBaseElement, img._originalElement].find(e => e && (e.currentSrc === src || e.src === src) && (e.naturalWidth || e.width));
      if (loaded) return loaded;
      return loadImageEl(src).then(function (el) { return el; }, function () { return null; });
    }).then(function (orig) {
      var curEl = img._element;
      var curElSrc = curEl && (curEl.currentSrc || curEl.src || '');
      // 仅采纳与当前图层同源的元素（或宿主的降采样代理基图），防止撤销/Ctrl+Z 后误取残留的旧高清位图导致二次缩放比例错乱
      var isSameSrc = function (e) {
        if (!e) return false;
        if (e === curEl) return true;
        var es = e.currentSrc || e.src || '';
        if (curSrc && es && es === curSrc) return true;
        if (curElSrc && es && es === curElSrc) return true;
        // 若当前是宿主主动降采样代理（_dsTier 有值），允许回退到 _dsBaseElement / orig
        if (img._dsTier != null && (e === img._dsBaseElement || e === orig)) return true;
        return false;
      };
      var els = [orig, curEl, img._dsBaseElement, img._originalElement].filter(isSameSrc);
      if (!els.length) els = [curEl, orig, img._dsBaseElement, img._originalElement];
      var best = null;
      for (var i = 0; i < els.length; i++) {
        var e = els[i];
        if (!e) continue;
        var w = e.naturalWidth || e.width || 0, h = e.naturalHeight || e.height || 0;
        if (!w || !h) continue;
        if (!best || w * h > best.w * best.h) best = { el: e, w: w, h: h };
      }
      return best;
    });
  }

  function toCanvas(el, w, h) {
    var cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(el, 0, 0, w, h);
    return cv;
  }

  /** 积分图盒均值（可分离，O(n)） */
  function boxMean(a, W, Hh, r) {
    if (r <= 0) return a;
    var n = W * Hh, i, x, y;
    var sum = new Float64Array((W + 1) * (Hh + 1));
    for (y = 0; y < Hh; y++) {
      var rowsum = 0;
      for (x = 0; x < W; x++) {
        rowsum += a[y * W + x];
        sum[(y + 1) * (W + 1) + (x + 1)] = sum[y * (W + 1) + (x + 1)] + rowsum;
      }
    }
    var out = new Float32Array(n);
    for (y = 0; y < Hh; y++) {
      var y0 = y - r < 0 ? 0 : y - r, y1 = y + r >= Hh ? Hh - 1 : y + r;
      for (x = 0; x < W; x++) {
        var x0 = x - r < 0 ? 0 : x - r, x1 = x + r >= W ? W - 1 : x + r;
        var area = (x1 - x0 + 1) * (y1 - y0 + 1);
        var s = sum[(y1 + 1) * (W + 1) + (x1 + 1)] - sum[y0 * (W + 1) + (x1 + 1)]
              - sum[(y1 + 1) * (W + 1) + x0] + sum[y0 * (W + 1) + x0];
        out[y * W + x] = s / area;
      }
    }
    return out;
  }


  function integral(chan, alphaW, W, Hh) {
    const stride = W + 1, sum = new Float64Array(stride * (Hh + 1));
    for (let y = 0; y < Hh; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        const p = y * W + x, k = y * stride + x + 1;
        row += alphaW ? chan[p] * alphaW[p] : chan[p];
        sum[k + stride] = sum[k] + row;
      }
    }
    return sum;
  }

  function boxMeanAlpha(chan, alphaW, W, Hh, r, weightSum) {
    if (r <= 0) return chan;
    const stride = W + 1, values = integral(chan, alphaW, W, Hh);
    const weights = weightSum || integral(alphaW, null, W, Hh), out = new Float32Array(W * Hh);
    for (let y = 0; y < Hh; y++) {
      const top = Math.max(0, y - r) * stride, bot = Math.min(Hh, y + r + 1) * stride;
      for (let x = 0; x < W; x++) {
        const lo = Math.max(0, x - r), hi = Math.min(W, x + r + 1);
        const a = top + lo, b = top + hi, c = bot + lo, d = bot + hi;
        const wSum = weights[d] - weights[b] - weights[c] + weights[a];
        const p = y * W + x;
        out[p] = wSum > 1e-4 ? (values[d] - values[b] - values[c] + values[a]) / wSum : chan[p];
      }
    }
    return out;
  }

  function lumOf(px, n) {
    var L = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      L[i] = px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114;
    }
    return L;
  }

  function gradMag(L, W, Hh, px) {
    var n = W * Hh, M = new Float32Array(n), x, y, i;
    for (y = 0; y < Hh; y++) {
      for (x = 0; x < W; x++) {
        i = y * W + x;
        var xm = x > 0 ? i - 1 : i, xp = x < W - 1 ? i + 1 : i;
        var ym = y > 0 ? i - W : i, yp = y < Hh - 1 ? i + W : i;
        var v = L[i];
        var gx = (!px || px[4 * xp + 3] >= ALPHA_TH ? L[xp] : v) -
                 (!px || px[4 * xm + 3] >= ALPHA_TH ? L[xm] : v);
        var gy = (!px || px[4 * yp + 3] >= ALPHA_TH ? L[yp] : v) -
                 (!px || px[4 * ym + 3] >= ALPHA_TH ? L[ym] : v);
        M[i] = Math.sqrt(gx * gx + gy * gy) * 0.5;
      }
    }
    return M;
  }

  /** 伪随机（确定性，保证同样输入同样输出；也避免 Math.random 的大量调用开销） */
  function hash2(x, y) {
    var h = x * 374761393 + y * 668265263;
    h = (h ^ (h >> 13)) * 1274126177;
    return ((h ^ (h >> 16)) >>> 0) / 4294967296;
  }


  function diagnose(px, W, Hh) {
    const n = W * Hh, L = lumOf(px, n);
    const opaque = i => px[4 * i + 3] >= ALPHA_TH;
    const bins = new Uint32Array(W + 1), seen = new Uint8Array(256);
    let plateau = 0, eligible = 0, used = 0, runs = 0, gi = 0, ge = 0, ci = 0, ce = 0;
    for (let y = 0; y < Hh; y++) {
      let length = 0;
      for (let x = 0; x < W; x++) {
        const i = y * W + x, v = L[i];
        if (!opaque(i)) {
          if (length >= 2) { bins[length]++; runs++; }
          length = 0;
          continue;
        }
        const q = Math.round(v);
        if (!seen[q]) { seen[q] = 1; used++; }
        const left = x > 0 && opaque(i - 1);
        const d = left ? Math.abs(v - L[i - 1]) : Infinity;
        if (left) {
          if (x % 8 === 0) { ge += d; ce++; } else { gi += d; ci++; }
        }
        if (d < 0.5) length++;
        else {
          if (length >= 2) { bins[length]++; runs++; }
          length = 1;
        }
        if (left && x + 1 < W && y > 0 && y + 1 < Hh && opaque(i + 1) && opaque(i - W) && opaque(i + W)) {
          eligible++;
          if (d < .5 && Math.abs(L[i + 1] - v) < .5 &&
              Math.abs(L[i - W] - v) < .5 && Math.abs(L[i + W] - v) < .5) plateau++;
        }
      }
      if (length >= 2) { bins[length]++; runs++; }
    }
    let run = 0;
    if (runs) {
      let middle = Math.floor(runs / 2);
      for (let j = 2; j <= W; j++) {
        middle -= bins[j];
        if (middle < 0) { run = j; break; }
      }
    }
    const rate = eligible ? 100 * plateau / eligible : 0;
    const block = ce && ci && (ge || gi) ? (ge / ce) / Math.max(1e-6, gi / ci) : 1;
    const verdict = !used ? { lvl: 'ok', txt: '未检测到有效图像内容' }
      : used <= 14 && block < 1.32 && run > 24 ? { lvl: 'ok', txt: '纯净色块或线条，无需去纹', flatGraphic: true }
      : rate > 35 && run >= 3 && used > 1 ? { lvl: 'bad', txt: '检测到明显色带或阶梯，建议一键优化' }
      : block > 1.6 ? { lvl: 'bad', txt: '检测到疑似压缩噪块，建议一键优化' }
      : rate > 20 && run >= 2 && used > 1 ? { lvl: 'warn', txt: '检测到少量层纹，可尝试一键优化' }
      : { lvl: 'ok', txt: '未检测到明显色带或噪块，无需处理' };
    return { w: W, h: Hh, mp: +(n / 1e6).toFixed(2), plateau: +rate.toFixed(1), run,
      levels: used, blockiness: +block.toFixed(2), verdict };
  }

  function fix(px, W, Hh, o) {
    var n = W * Hh, i, c;
    var strength = Math.max(0, Math.min(1, o.strength));
    var dither = Math.max(0, Math.min(3.0, o.dither));
    var sharp = Math.max(0, Math.min(100, o.sharp)) / 100;

    var L = lumOf(px, n);
    var alpha = new Float32Array(n);
    for (i = 0; i < n; i++) alpha[i] = px[i * 4 + 3] / 255;
    var weight = integral(alpha, null, W, Hh);
    var M = gradMag(L, W, Hh, px);
    var k = 2.5 + (1 - strength) * 14;      // 强度越大，越多区域被判为"低梯度"

    var out = new Uint8ClampedArray(px);
    var chans = [];
    for (c = 0; c < 3; c++) {
      var a = new Float32Array(n);
      for (i = 0; i < n; i++) a[i] = px[i * 4 + c];
      var s1 = boxMeanAlpha(a, alpha, W, Hh, 1, weight);
      var s2 = boxMeanAlpha(s1, alpha, W, Hh, 1, weight);      // 两遍 ≈ 高斯
      var mixed = new Float32Array(n);
      for (i = 0; i < n; i++) {
        var m = M[i];
        var w = strength / (1 + (m * m) / (k * k));
        mixed[i] = a[i] * (1 - w) + s2[i] * w;
      }
      chans.push(mixed);
    }

    // USM：只加回结构，不放大台阶
    if (sharp > 0.01) {
      for (c = 0; c < 3; c++) {
        var blur = boxMeanAlpha(chans[c], alpha, W, Hh, 2, weight);
        for (i = 0; i < n; i++) chans[c][i] += sharp * (chans[c][i] - blur[i]);
      }
    }

    // 抖动：单色（三个通道用同一个噪声），避免彩噪
    var amp = dither * 1.0;                 // 抖动 1.0 ≈ ±1 级（±0.5 级会被四舍五入吃掉，白抖）
    for (i = 0; i < n; i++) {
      if (!px[i * 4 + 3]) continue;
      var nz = 0;
      if (amp > 0) {
        var x = i % W, y = (i - x) / W; x += o.x0 || 0; y += o.y0 || 0;
        var a1 = hash2(x, y) - 0.5;
        var a2 = hash2(x + 7919, y + 104729) - 0.5;
        nz = (a1 + a2) * amp;               // 近似三角分布
      }
      out[i * 4] = chans[0][i] + nz;
      out[i * 4 + 1] = chans[1][i] + nz;
      out[i * 4 + 2] = chans[2][i] + nz;
      out[i * 4 + 3] = px[i * 4 + 3];
    }
    return out;
  }

  function geometryOf(img) {
    return { width: img.width, height: img.height, cropX: img.cropX || 0, cropY: img.cropY || 0 };
  }

  function physOf(img) {
    return { w: img.width * img.scaleX, h: img.height * img.scaleY };
  }

  function snapshotOf(img, meta) {
    var el = img._element;
    var elW = (el && (el.naturalWidth || el.width)) || 0;
    var elH = (el && (el.naturalHeight || el.height)) || 0;
    var spanW = (img.cropX || 0) + (img.width || 0);
    var spanH = (img.cropY || 0) + (img.height || 0);
    var logW = Math.max(img.originWidth || 0, img.pixelWidth || 0, (img.imageOriginSize && img.imageOriginSize.width) || 0, spanW);
    var logH = Math.max(img.originHeight || 0, img.pixelHeight || 0, (img.imageOriginSize && img.imageOriginSize.height) || 0, spanH);
    var useLogical = (img._dsTier != null || spanW > elW + 2 || spanH > elH + 2);
    return {
      img: img, src: String((typeof img.getSrc === 'function' ? img.getSrc() : '') || ''),
      element: el || null,
      originalElement: img._originalElement || el || null,
      dsBaseElement: img._dsBaseElement || el || null,
      skipDownsample: !!img._skipDownsample,
      objectCaching: img.objectCaching,
      geom: geometryOf(img), phys: physOf(img),
      sourceW: useLogical ? logW : (elW || img.width || 0),
      sourceH: useLogical ? logH : (elH || img.height || 0),
      cacheHash: img._cacheHash, grayHash: img._cacheGrayHash,
      pw: img.pixelWidth, ph: img.pixelHeight,
      originWidth: img.originWidth, originHeight: img.originHeight,
      meta: meta || null
    };
  }

  var pendingGeometry = new Map();
  var interactionEvents = ['object:moving', 'object:scaling', 'object:rotating', 'mouse:down'];

  // 只在换源完成后对齐物理尺寸与裁剪偏移；严格以真实写入位图宽高计算，保证物理宽高与长宽比 100% 不漂移。
  async function alignSource(img, change, keep, phys, expectW, expectH, prevSrcW, prevSrcH) {
    pendingGeometry.get(img)?.();
    var canvas = hostCanvas(), cancelled = false, timer, wake;
    var currentEl = img._element;
    var oldW = prevSrcW || (currentEl && (currentEl.naturalWidth || currentEl.width)) || keep.width || 1;
    var oldH = prevSrcH || (currentEl && (currentEl.naturalHeight || currentEl.height)) || keep.height || 1;
    var uncropped = !(keep.cropX || keep.cropY) &&
      Math.abs(keep.width - oldW) <= 2 && Math.abs(keep.height - oldH) <= 2;
    function cleanup() {
      if (pendingGeometry.get(img) === cancel) pendingGeometry.delete(img);
      for (const event of interactionEvents) canvas?.off?.(event, touch);
      if (timer != null) { clearTimeout(timer); timer = null; wake(); }
    }
    function cancel() { cancelled = true; cleanup(); }
    function touch(e) {
      var t = e && (e.target || e.transform?.target);
      if (t === img || t?.getObjects?.().includes(img)) cancel();
    }
    pendingGeometry.set(img, cancel);
    for (const event of interactionEvents) canvas?.on?.(event, touch);
    try {
      await Promise.resolve(change());
      if (cancelled) return false;
      var oldSize = () => !(img.width > 0 && img.height > 0) ||
        ((expectW !== oldW || expectH !== oldH) && img.width === keep.width && img.height === keep.height);
      if (oldSize()) {
        await new Promise(resolve => { wake = resolve; timer = setTimeout(() => { timer = null; resolve(); }, 36); });
      }
      if (cancelled) return false;
      var newEl = img._element;
      var realW = expectW || (newEl && (newEl.naturalWidth || newEl.width)) || img.width;
      var realH = expectH || (newEl && (newEl.naturalHeight || newEl.height)) || img.height;
      if (!(realW > 0 && realH > 0)) return false;
      var newW, newH, newCropX, newCropY;
      if (uncropped) {
        newW = realW;
        newH = realH;
        newCropX = 0;
        newCropY = 0;
      } else {
        var rx = realW / Math.max(1, oldW);
        var ry = realH / Math.max(1, oldH);
        newW = keep.width * rx;
        newH = keep.height * ry;
        newCropX = Math.round((keep.cropX || 0) * rx);
        newCropY = Math.round((keep.cropY || 0) * ry);
      }
      img.set({
        width: newW, height: newH,
        scaleX: phys.w / Math.max(1e-6, newW),
        scaleY: phys.h / Math.max(1e-6, newH),
        cropX: newCropX,
        cropY: newCropY
      });
      img.setCoords?.();
      return true;
    } finally { cleanup(); }
  }

  function renderChange(history) {
    var mc = hostCanvas();
    mc?.requestRenderAll?.();
    if (history) mc?.editor?.historySave?.();
  }

  function replaceSource(img, src) {
    // Fabric 5 uses a callback; newer hosts return a Promise.
    if (img.setSrc.length < 2) return img.setSrc(src);
    return new Promise((resolve, reject) => {
      const previous = img._element;
      const ret = img.setSrc(src, (_image, failed) => {
        if (failed) reject(Error('无法加载要写回的图片'));
        else resolve();
      });
      if (ret && typeof ret.then === 'function') ret.then(resolve, reject);
      else if (img._element !== previous) resolve();
    });
  }

  async function restoreSnapshot(snap) {
    var img = snap.img;
    var curPhys = physOf(img);
    var phys = (curPhys.w > 1 && curPhys.h > 1) ? curPhys : snap.phys;
    var targetEl = snap.element || (snap.src ? await loadImageEl(snap.src).catch(() => null) : null);
    var targetW = snap.sourceW || (targetEl && (targetEl.naturalWidth || targetEl.width)) || snap.geom.width;
    var targetH = snap.sourceH || (targetEl && (targetEl.naturalHeight || targetEl.height)) || snap.geom.height;
    var curEl = img._element;
    var curSrcW = (curEl && (curEl.naturalWidth || curEl.width)) || img.width;
    var curSrcH = (curEl && (curEl.naturalHeight || curEl.height)) || img.height;
    var curGeom = geometryOf(img);
    img._skipDownsample = !!snap.skipDownsample;
    await alignSource(img, async () => {
      if (snap.src) {
        try { await replaceSource(img, snap.src); return; } catch (_) {}
      }
      if (targetEl && typeof img.setElement === 'function') img.setElement(targetEl);
    }, curGeom, phys, targetW, targetH, curSrcW, curSrcH);
    try {
      var el = targetEl || img._element;
      if (el) {
        img._dsToken = (img._dsToken || 0) + 1;
        img._dsTier = undefined;
        img._element = el;
        img._originalElement = snap.originalElement || el;
        img._dsBaseElement = snap.dsBaseElement || el;
      }
      img._skipDownsample = !!snap.skipDownsample;
      if (snap.objectCaching !== undefined) img.objectCaching = snap.objectCaching;
      img.dirty = true;
    } catch (_) {}
    img.pixelWidth = snap.pw;
    img.pixelHeight = snap.ph;
    img.originWidth = snap.originWidth !== undefined ? snap.originWidth : snap.pw;
    img.originHeight = snap.originHeight !== undefined ? snap.originHeight : snap.ph;
    img._cacheHash = snap.cacheHash;
    if (snap.grayHash === undefined) delete img._cacheGrayHash;
    else img._cacheGrayHash = snap.grayHash;
    img.setCoords?.();
  }

  async function writeBack(img, outCanvas, _scaleFactor) {
    var url = outCanvas.toDataURL('image/png');
    var snap = snapshotOf(img);
    img._skipDownsample = true;
    await alignSource(img, () => replaceSource(img, url), snap.geom, snap.phys, outCanvas.width, outCanvas.height, snap.sourceW, snap.sourceH);
    // 彻底锁死全分辨率位图，阻止 Studio 5.0.5 的 dn(this) 降采样成 500px 糊代理（连官方自带 3× 导出也能保持高清！）
    try {
      var fullEl = await loadImageEl(url);
      img._skipDownsample = true;
      img._dsToken = (img._dsToken || 0) + 1;
      img._dsTier = undefined;
      img._element = fullEl;
      img._originalElement = fullEl;
      img._dsBaseElement = fullEl;
      img._cacheHash = '';
      img.objectCaching = false;
      img.dirty = true;
    } catch (_) {}
    img.pixelWidth = img.originWidth = outCanvas.width;
    img.pixelHeight = img.originHeight = outCanvas.height;
    img.imageOriginSize = { width: outCanvas.width, height: outCanvas.height };
    S.undo.push(snap);
    if (S.undo.length > 8) S.undo.shift();
    // 仅清理当前这张图的重做分支（保留其他图的缓存），新生成后开启新分支
    S.redo = S.redo.filter(r => r && r.img !== img);
    delete img._cacheGrayHash;
    renderChange(true);
  }

  // 3-tap [1,2,1] 可分离高斯：水平暂存未除权的预乘 RGB 和 Alpha。
  function blurRGBA(src, W, Hh) {
    const tmp = new Uint32Array(src.length), out = new Uint8ClampedArray(src.length);
    const stride = W * 4;
    for (let y = 0; y < Hh; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * stride + 4 * x, l = x > 0 ? i - 4 : i, r = x < W - 1 ? i + 4 : i;
        const al = src[l + 3], ac = 2 * src[i + 3], ar = src[r + 3];
        tmp[i + 3] = al + ac + ar;
        for (let c = 0; c < 3; c++) tmp[i + c] = src[l + c] * al + src[i + c] * ac + src[r + c] * ar;
      }
    }
    for (let y = 0; y < Hh; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * stride + 4 * x, u = y > 0 ? i - stride : i, d = y < Hh - 1 ? i + stride : i;
        const a = tmp[u + 3] + 2 * tmp[i + 3] + tmp[d + 3];
        out[i + 3] = a / 16;
        for (let c = 0; c < 3; c++) out[i + c] = a ? (tmp[u + c] + 2 * tmp[i + c] + tmp[d + c]) / a : src[i + c];
      }
    }
    return out;
  }
  function debandRGBA(src, W, Hh) {
    const out = blurRGBA(src, W, Hh);
    for (let i = 0; i < out.length; i += 4) {
      if (!src[i + 3]) {
        out[i] = src[i]; out[i + 1] = src[i + 1]; out[i + 2] = src[i + 2];
      }
      out[i + 3] = src[i + 3];
    }
    return out;
  }

  function checkSize(w, h) {
    if (w > 16384 || h > 16384 || w * h > 130e6) throw Error('目标尺寸超过画布上限，请调低放大倍数');
  }

  /**
   * 核心：细节层重注入放大。
   * @param srcCanvas 源 canvas（W×H）
   * @param N 倍率
   * @param o {detail:0-100, deband:boolean, onProgress:fn}
   */
  function upscaleCanvas(srcCanvas, N, o) {
    o = o || {};
    var t0 = Date.now();
    var W = srcCanvas.width, Hh = srcCanvas.height;
    var TW = Math.max(1, Math.round(W * N));
    var TH = Math.max(1, Math.round(Hh * N));
    checkSize(TW, TH);

    var detail = Math.max(0, Math.min(100, Number(o.detail) || 0));
    var gain = detail / 100 * 1.4;
    var sd, det;
    if (o.deband || gain > 0) sd = srcCanvas.getContext('2d').getImageData(0, 0, W, Hh).data;
    if (o.deband) sd = debandRGBA(sd, W, Hh);
    if (gain > 0) {
      var bl = blurRGBA(sd, W, Hh);
      det = new Int8Array(W * Hh * 4);
      for (var i = 0; i < det.length; i += 4) {
        if (!sd[i + 3]) continue;
        for (var c = 0; c < 3; c++) {
          var v = sd[i + c] - bl[i + c];
          det[i + c] = v > 127 ? 127 : (v < -127 ? -127 : v);
        }
      }
    }

    // 2) 底图高质量重采样
    var big = document.createElement('canvas');
    big.width = TW; big.height = TH;
    var g = big.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    if (o.deband) {
      var tmpc = document.createElement('canvas');
      tmpc.width = W; tmpc.height = Hh;
      tmpc.getContext('2d').putImageData(new ImageData(sd, W, Hh), 0, 0);
      g.drawImage(tmpc, 0, 0, TW, TH);
    } else {
      g.drawImage(srcCanvas, 0, 0, TW, TH);
    }

    // 3) 仅在启用高频回注时分块处理；gain=0 跳过昂贵的逐像素残差循环。
    var band = 384;
    var x, y, c, X;
    if (gain > 0) {
      for (var y0 = 0; y0 < TH; y0 += band) {
        var bh = Math.min(band, TH - y0);
        var id = g.getImageData(0, y0, TW, bh);
        var d = id.data;
        for (y = 0; y < bh; y++) {
          var sy = ((y0 + y) + 0.5) / N - 0.5;
          var iy0 = Math.floor(sy), fy = sy - iy0;
          if (iy0 < 0) { iy0 = 0; fy = 0; }
          var iy1 = iy0 + 1; if (iy1 > Hh - 1) iy1 = Hh - 1;
          var r0 = iy0 * W * 4, r1 = iy1 * W * 4;
          for (x = 0; x < TW; x++) {
            var sx = (x + 0.5) / N - 0.5;
            var ix0 = Math.floor(sx), fx = sx - ix0;
            if (ix0 < 0) { ix0 = 0; fx = 0; }
            var ix1 = ix0 + 1; if (ix1 > W - 1) ix1 = W - 1;
            var a0 = ix0 * 4, a1 = ix1 * 4;
            var w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
            X = (y * TW + x) * 4;
            if (!d[X + 3]) continue;
            for (c = 0; c < 3; c++) {
              var dv = det[r0 + a0 + c] * w00 + det[r0 + a1 + c] * w10 +
                       det[r1 + a0 + c] * w01 + det[r1 + a1 + c] * w11;
              var nv = d[X + c] + dv * gain;
              d[X + c] = nv < 0 ? 0 : (nv > 255 ? 255 : nv);
            }
          }
        }
        g.putImageData(id, 0, y0);
        if (o.onProgress) o.onProgress(Math.min(1, (y0 + bh) / TH));
      }
    } else if (o.onProgress) {
      o.onProgress(1);
    }

    S.__lastMs = Date.now() - t0;
    return { canvas: big, w: TW, h: TH, ms: S.__lastMs };
  }

  function fetchT(url, opts, ms) {
    var ac = new AbortController();
    var t = setTimeout(function () { ac.abort(); }, ms || 15000);
    opts = opts || {};
    opts.signal = ac.signal;
    return fetch(url, opts).then(function (r) {
      clearTimeout(t);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    }, function (e) {
      clearTimeout(t);
      throw new Error(e && e.name === 'AbortError' ? '请求超时' : (e.message || '网络错误'));
    });
  }


  // 全图按原始相位分析。大图用居中原生窗口而非缩略图。
  let worker = null, workerURL = null, nextJob = 0;
  const jobs = new Map();
  function disposeWorker() {
    worker?.terminate(); worker = null;
    if (workerURL) URL.revokeObjectURL(workerURL);
    workerURL = null;
    for (const job of jobs.values()) job.reject(Error('诊断已取消'));
    jobs.clear();
  }
  function getWorker() {
    if (worker) return worker;
    if (typeof Worker !== 'function' || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
    try {
      const source = "'use strict'; const ALPHA_TH=128;\n" + lumOf.toString() + '\n' + diagnose.toString() +
        '\nonmessage=({data:{id,bitmap:b}})=>{try {const w=b.width,h=b.height,c=new OffscreenCanvas(w,h),g=c.getContext("2d",{willReadFrequently:true});g.drawImage(b,0,0);postMessage({id,result:diagnose(g.getImageData(0,0,w,h).data,w,h)});} catch(e){postMessage({id,error:String(e)})}finally{b.close()}}';
      workerURL = URL.createObjectURL(new Blob([source], {type:'text/javascript'}));
      worker = new Worker(workerURL);
      worker.onmessage = ({data}) => { const j = jobs.get(data.id); if (!j) return;
        jobs.delete(data.id); if (data.error) j.reject(Error(data.error)); else j.resolve(data.result); };
      worker.onerror = disposeWorker;
      return worker;
    } catch (_) { disposeWorker(); return null; }
  }
  async function diagnoseSource(src) {
    const {el,w,h} = src, large = w*h > 4e6;
    const cw = large ? Math.min(384,w) : w, ch = large ? Math.min(384,h) : h;
    const x0 = Math.floor((w-cw)/16)*8, y0 = Math.floor((h-ch)/16)*8;
    let d;
    const wk = getWorker();
    if (wk) {
      let bitmap;
      try {
        bitmap = await createImageBitmap(el,x0,y0,cw,ch);
        if (wk !== worker) throw Error('诊断已取消');
        d = await new Promise((resolve,reject) => {
          const id = ++nextJob; jobs.set(id,{resolve,reject});
          try { wk.postMessage({id,bitmap},[bitmap]); bitmap = null; }
          catch (e) { jobs.delete(id); reject(e); }
        });
      } catch (_) { /* CSP / bitmap restrictions: use the same unscaled sample locally. */ }
      finally { bitmap?.close(); }
    }
    if (!d) {
      const cv = document.createElement('canvas'); cv.width=cw; cv.height=ch;
      const g = cv.getContext('2d',{willReadFrequently:true});
      g.drawImage(el,x0,y0,cw,ch,0,0,cw,ch); d=diagnose(g.getImageData(0,0,cw,ch).data,cw,ch);
    }
    return Object.assign(d,{w,h,mp:+(w*h/1e6).toFixed(2)});
  }

  // 四像素 halo 同时覆盖两遍盒滤波和半径 2 的 USM；抖动使用全图坐标。
  function fixCanvas(cv,opts) {
    const w=cv.width,h=cv.height,g=cv.getContext('2d'), src=g.getImageData(0,0,w,h);
    if (w*h<=1e6) { src.data.set(fix(src.data,w,h,opts)); g.putImageData(src,0,0); return; }
    for (let y=0;y<h;y+=512) for (let x=0;x<w;x+=512) {
      const tw=Math.min(512,w-x),th=Math.min(512,h-y);
      const x0=Math.max(0,x-4), y0=Math.max(0,y-4), sw=Math.min(w,x+tw+4)-x0, sh=Math.min(h,y+th+4)-y0;
      const tile=g.createImageData(sw,sh);
      for (let j=0;j<sh;j++) {
        const i=4*((y0+j)*w+x0);
        tile.data.set(src.data.subarray(i,i+4*sw),j*sw*4);
      }
      tile.data.set(fix(tile.data,sw,sh,{...opts,x0,y0}));
      g.putImageData(tile,x0,y0,x-x0,y-y0,tw,th);
    }
  }
  async function probeGpuBridge() {
    const wasNull = S.gpuReady === null;
    try {
      const r = await fetchT(getBridgeBase() + '/v1/vision/health', { cache: 'no-store' }, 2500);
      const j = await r.json();
      S.gpuReady = !!(j && j.ok && j.upscaleModels && j.upscaleModels.length);
      if (H.panel) H.panel.setBadge(S.gpuReady ? '本地 GPU AI' : '离线去纹', S.gpuReady ? 'ok' : 'warn');
      if (!S.gpuReady && wasNull && S.mode !== 'deband') S.mode = 'deband';
      paint();
      return S.gpuReady;
    } catch (_) {
      S.gpuReady = false;
      if (H.panel) H.panel.setBadge('离线去纹', 'warn');
      if (wasNull && S.mode !== 'deband') S.mode = 'deband';
      paint();
      return false;
    }
  }

  let activeAbort = null;
  function forceUnlockStuckCanvasObjects() {
    let unlocked = 0;
    try {
      const c = hostCanvas();
      if (c && typeof c.getObjects === 'function') {
        for (const o of c.getObjects()) {
          if (!o || o.id === 'workspace' || /^workspace\d+-|^contour_/i.test(o.id || '')) continue;
          // U03: 仅解锁明确处于 loading/cropping 卡死状态的图层，绝不误解锁用户主动锁定的模板/治具/背景！
          const stuck = !!(o.upscalerLoading || o._upscalerLoading || o.rbLoading || o._rbLoading || o._isLoading || o.isCropping);
          if (stuck) {
            o.set({
              upscalerLoading: false, _upscalerLoading: false,
              rbLoading: false, _rbLoading: false,
              _isLoading: false, isCropping: false,
              selectable: true, evented: true,
              lockMovementX: false, lockMovementY: false,
              lockScalingX: false, lockScalingY: false, lockRotation: false,
            });
            if (o.setCoords) o.setCoords();
            unlocked++;
          }
        }
        c.requestRenderAll();
      }
    } catch (_) {}
    return unlocked;
  }
  async function forceCancelAndUnlock() {
    const wasBusy = !!S.busy;
    ++epoch;
    if (activeAbort) { try { activeAbort.abort(); } catch (_) {} activeAbort = null; }
    S.busy = false;
    // U03: 仅在本插件自身确实有运行中任务时才通知后端中止，避免空闲点击误杀其他插件（如浮雕生成）的共享 Worker！
    if (wasBusy) {
      fetch(getBridgeBase() + '/v1/vision/abort', { method: 'POST' }).catch(() => {});
    }
    const n = forceUnlockStuckCanvasObjects();
    paint();
    const msg = (wasBusy ? '已强制停止当前超清任务' : '已检查卡死状态') + (n ? ('，已解锁 ' + n + ' 个卡死图层') : '，未发现卡死图层（已保留手动锁定图层）');
    stat(msg);
    toast(msg);
  }

  function setProg(pct, text) {
    const wrap = control('prog-wrap'), fill = control('prog-fill'), txt = control('prog-txt');
    if (!wrap) return;
    if (pct == null) { wrap.hidden = true; return; }
    wrap.hidden = false;
    if (fill) fill.style.width = Math.max(3, Math.min(100, Math.round(pct))) + '%';
    if (txt && text) txt.textContent = text;
  }

  async function runGpuUpscale(sc, opts, token) {
    const { scale, modelId, deband, sharpen, denoiseOnly, scene, fidelity } = opts;
    const jobId = 'enh_' + Date.now() + '_' + token;
    const tStart = performance.now();
    progress(denoiseOnly ? '正在本地平滑去纹…' : ('本地 GPU 超清中（' + scale + '× · 可随时点停止）…'));
    setProg(5, '编码原图并连接本地 GPU…');
    const dataUrl = sc.toDataURL('image/png');
    if (token !== epoch) return null;
    const ac = new AbortController();
    activeAbort = ac;
    const timer = setTimeout(() => ac.abort(), 150000);
    const poll = setInterval(async () => {
      if (token !== epoch) return;
      try {
        const pr = await fetch(getBridgeBase() + '/v1/vision/progress?jobId=' + encodeURIComponent(jobId));
        const pj = await pr.json();
        if (token !== epoch || !pj || !pj.progress) return;
        const sec = ((performance.now() - tStart) / 1000).toFixed(1);
        setProg(pj.progress.pct, pj.progress.stage + ' (' + pj.progress.pct + '% · ' + sec + 's)');
      } catch (_) {}
    }, 300);
    let res;
    try {
      res = await fetch(getBridgeBase() + '/v1/vision/upscale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jobId,
          image: dataUrl,
          scale: scale,
          model: modelId || 'anime6b',
          deband: deband || 0,
          sharpen: sharpen || 0,
          fidelity: fidelity != null ? fidelity : 0,
          scene: scene || 'anime',
          protectText: false,
          textMode: 'reconstruct',
          denoiseOnly: !!denoiseOnly,
        }),
        signal: ac.signal,
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw Error(token !== epoch ? '已手动取消' : 'GPU 处理超时，请重试或调低倍率');
      throw e;
    } finally {
      clearTimeout(timer);
      clearInterval(poll);
      if (activeAbort === ac) activeAbort = null;
    }
    if (!res.ok) throw Error('HTTP ' + res.status);
    const j = await res.json();
    if (token !== epoch) return null;
    if (!j || !j.ok || !j.image) throw Error((j && j.error) || '本地 GPU 超清返回异常');
    setProg(98, '正在写回高清图像到画布…');
    const outImg = await loadImageEl(j.image);
    if (token !== epoch) return null;
    return toCanvas(outImg, outImg.naturalWidth || j.width, outImg.naturalHeight || j.height);
  }

  async function processPipeline(src, options = S, token = epoch) {
    const o = { ...S, ...options }, mode = o.mode;
    const isAi = mode === 'ai1x' || mode === 'ai2x' || mode === 'ai4x';
    const n = mode === 'ai4x' ? 4 : mode === 'ai2x' ? 2 : 1;

    if (isAi) {
      const workCanvas = toCanvas(src.el, src.w, src.h);
      const canGpu = S.gpuReady === true ? true : await probeGpuBridge();
      if (canGpu) {
        const scene = o.purpose === 'relief' ? 'relief' : (o.purpose === 'photo' ? 'photo' : 'anime');
        const canvas = await runGpuUpscale(workCanvas, {
          scale: n,
          modelId: o.modelId || (o.purpose === 'anime' ? 'anime6b' : 'realesrgan'),
          deband: o.strength > 0 ? o.strength : 0,
          sharpen: (o.purpose === 'relief' || o.purpose === 'anime') ? 0 : (o.sharp || 0),
          fidelity: o.fidelity,
          scene: scene,
          denoiseOnly: false,
        }, token);
        return canvas && { canvas, w: canvas.width, h: canvas.height, scaleFactor: canvas.width / src.w };
      }
      throw Error('未连接本地 Pro 显卡引擎，请切换「仅去纹」或先启动本地 Pro 桥');
    }

    // 仅去纹平滑模式（纯前端离线可用，适合浮雕底图去色带）
    const k = Math.min(1, Math.sqrt(MAX_FIX_PIXELS / (src.w * src.h)));
    let w = Math.max(1, Math.floor(src.w * k)), h = Math.max(1, Math.floor(src.h * k));
    if (w * h > MAX_FIX_PIXELS) {
      if (w > h) w = Math.floor(MAX_FIX_PIXELS / h); else h = Math.floor(MAX_FIX_PIXELS / w);
    }
    const workCanvas = toCanvas(src.el, w, h);
    const debandStr = o.strength > 0 ? o.strength : 45;
    fixCanvas(workCanvas, { strength: debandStr / 100, sharp: o.purpose === 'relief' ? 0 : o.sharp, dither: o.purpose === 'relief' ? 0 : o.dither });
    return { canvas: workCanvas, w: workCanvas.width, h: workCanvas.height, scaleFactor: workCanvas.width / src.w };
  }

  const control = id => H.shadow?.getElementById(id);
  function stat(s) {
    const el=control('stat'); if (el) el.textContent=el.title=s;
  }
  function progress(s) { if (!S.lockedResult && selectedImage===activeImage()) stat(s); }
  function diagnosticText(d) {
    const p = Math.round(d.plateau);
    const label = d.verdict.flatGraphic ? '纯净色块/线条' :
      d.verdict.txt.includes('压缩噪块，建议') ? '检测到压缩噪块 ('+d.blockiness.toFixed(2)+'×)' :
      (d.verdict.lvl==='bad'?'检测到明显色带':d.verdict.lvl==='warn'?'检测到轻微色带':'未见明显色带')+' ('+p+'%)';
    return label+' · '+d.w+'×'+d.h+' px';
  }
  let diagnosing = null, selectionSerial=0, diagError='';
  function autoDiagnose() {
    const img=activeImage(), id=++diagToken;
    if (!img) { stat('请在画布选中一张图片'); return Promise.resolve(null); }
    if (S.lockedResult?.img===img) { stat(S.lockedResult.text); return Promise.resolve(S.last); }
    const task=(async () => {
      try {
        const src=await bestSource(img);
        if (!src) throw Error('无法读取原图');
        if (id!==diagToken) return;
        const d=await diagnoseSource(src);
        if (id!==diagToken || activeImage()!==img || S.lockedResult?.img===img) return;
        S.last=d; S.preDeband=overrides.get(img) ?? (d.verdict.lvl!=='ok');
        stat(diagnosticText(d)); return d;
      } catch (e) { if (id===diagToken) { diagError='无法诊断：'+e.message; stat(diagError); } }
      finally { if (id===diagToken) { diagnosing=null; paint(); } }
    })();
    diagnosing=task; return task;
  }
  function preview() {
    const img=activeImage();
    if (img!==selectedImage) {
      selectedImage=img; ++selectionSerial; ++diagToken; diagnosing=null; diagError='';
      S.lockedResult=null; S.last=null; S.preDeband=img ? overrides.get(img) ?? false : false;
    }
    if (!img) stat('请在画布选中一张图片');
    else if (S.lockedResult?.img===img) stat(S.lockedResult.text);
    else if (S.last) stat(diagnosticText(S.last));
    else if (diagError) stat(diagError);
    else if (!diagnosing) { stat('正在读取原图…'); autoDiagnose(); }
    paint(); toolbar();
  }
  function invalidate() {
    ++diagToken; diagnosing=null; diagError=''; S.lockedResult=null; S.last=null; preview();
  }

  async function run() {
    if (!started || S.busy) return;
    const img=activeImage(); if (!img) return toast('请在画布选中一张图片');
    const token=epoch, t0=performance.now(), serial=selectionSerial;
    S.busy=true; paint();
    try {
      const options={...S};
      const src=await bestSource(img);
      if (!src) throw Error('无法读取原图');
      if (token!==epoch || activeImage()!==img) return;
      const before=await diagnoseSource(src);
      if (token!==epoch || activeImage()!==img) return;
      if (!before.levels) return toast(before.verdict.txt);
      if (!S.last) options.preDeband=overrides.get(img) ?? (before.verdict.lvl!=='ok');
      else options.preDeband=S.preDeband;
      const out=await processPipeline(src,options,token);
      if (!out || token!==epoch || activeImage()!==img || selectionSerial!==serial) return;
      const after=await diagnoseSource({el:out.canvas,w:out.w,h:out.h});
      if (token!==epoch || activeImage()!==img || selectionSerial!==serial) return;
      await writeBack(img,out.canvas,out.scaleFactor);
      if (token!==epoch) return;
      const ms = Math.round(performance.now() - t0), dims = src.w + '×' + src.h;
      const modeTag = options.mode === 'deband' ? '去纹平滑' : ('AI ' + (options.mode === 'ai1x' ? '1×清晰' : options.mode === 'ai2x' ? '2×超清' : '4×超清'));
      const text = modeTag + '完成 · ' + dims + (out.w === src.w && out.h === src.h ? '' : ' → ' + out.w + '×' + out.h) + '（' + (ms / 1000).toFixed(1) + 's）';
      if (img===activeImage() && selectionSerial===serial) {
        ++diagToken; diagnosing=null; S.last=after; S.lockedResult={img,text}; stat(text);
      }
      return {before,after,ms,text};
    } catch(e) { if (token===epoch) toast('处理失败：'+e.message); }
    finally { if (token===epoch) { S.busy=false; setProg(null); paint(); } }
  }

  async function undoLast() {
    if (!started || S.busy || !S.undo.length) return;
    const snap = S.undo.at(-1), img = snap.img;
    if (!(hostCanvas()?.getObjects?.() || []).includes(img)) return toast('原图已不在画布上');
    S.busy = true; paint();
    try {
      const redoSnap = snapshotOf(img, S.lockedResult?.img === img ? S.lockedResult.text : null);
      await restoreSnapshot(snap);
      S.undo.pop();
      S.redo.push(redoSnap);
      if (S.redo.length > 8) S.redo.shift();
      renderChange(true); invalidate(); toast('已撤销（点「恢复」可瞬间切回已生成版本）');
    } catch (e) { toast('撤销失败：' + e.message); }
    finally { S.busy = false; paint(); }
  }

  async function redoLast() {
    if (!started || S.busy || !S.redo.length) return;
    const snap = S.redo.at(-1), img = snap.img;
    if (!(hostCanvas()?.getObjects?.() || []).includes(img)) return toast('原图已不在画布上');
    S.busy = true; paint();
    try {
      const undoSnap = snapshotOf(img);
      await restoreSnapshot(snap);
      S.redo.pop();
      S.undo.push(undoSnap);
      if (S.undo.length > 8) S.undo.shift();
      renderChange(true);
      if (snap.meta && img === activeImage()) {
        ++diagToken; diagnosing = null;
        S.lockedResult = { img, text: snap.meta };
        stat(snap.meta);
        paint();
      } else {
        invalidate();
      }
      toast('已恢复清晰版（无需重新生成）');
    } catch (e) { toast('恢复失败：' + e.message); }
    finally { S.busy = false; paint(); }
  }


  const sliders = [
    ['fidelity', '克制防脑补', 0, 80, 5, '%'],
    ['strength', '前置去纹', 0, 100, 1, ''],
    ['sharp', '边缘锐化', 0, 100, 1, ''],
  ];

  function paint() {
    if (!H.panel) return;
    const relief = S.purpose === 'relief', isAi = S.mode !== 'deband', offline = S.gpuReady === false;
    for (const btn of H.panel.body.querySelectorAll('[data-purpose],[data-mode]')) {
      const on = btn.dataset.purpose === S.purpose || btn.dataset.mode === S.mode;
      const aiBlocked = offline && btn.dataset.mode && btn.dataset.mode !== 'deband';
      btn.classList.toggle('on', on); btn.setAttribute('aria-pressed', String(on));
      btn.disabled = S.busy;
      btn.style.opacity = aiBlocked ? '0.48' : '';
    }
    const liteBar = control('lite-note');
    if (liteBar) liteBar.hidden = !offline;
    control('model-row').hidden = !isAi;
    control('model').value = S.modelId; control('model').disabled = S.busy || offline;
    for (const [id, , , , , unit] of sliders) {
      const r = control(id); if (!r) continue;
      r.value = S[id]; control('v-' + id).textContent = S[id] + unit;
      r.disabled = S.busy || (id === 'fidelity' && !isAi) || (id === 'sharp' && relief);
    }
    const hint = control('scene-hint');
    if (hint) {
      hint.textContent = S.mode === 'deband'
        ? '纯前端离线保边去纹：消除 8-bit 浮雕台阶与色带，不放大不改变构图'
        : S.purpose === 'anime'
          ? '专治二次元/赛璐璐插画斜线锯齿：纯抗锯齿模型直出，不回混锯齿、不改变平涂细节'
          : S.purpose === 'photo'
            ? '画面保真超清，按原图清晰度自适应克制重绘（输出长边上限 4096px / 4× 6144px）'
            : '浮雕底图专用：先去色带再平滑超清，避免产生浮雕噪点';
    }
    control('go').disabled = S.busy || !selectedImage || (offline && isAi);
    control('go').textContent = S.busy ? 'GPU 处理中…' : (isAi ? '开始画质增强' : '应用离线去纹');
    const stopBtn = control('stopTask');
    if (stopBtn) {
      stopBtn.textContent = S.busy ? '停止任务' : '防卡死解锁';
      stopBtn.className = S.busy ? 'em-btn em-btn-danger' : 'em-btn';
    }
    control('undo').disabled = S.busy || !S.undo.length;
    control('undo').textContent = '撤销 (' + S.undo.length + ')';
    const redoBtn = control('redo');
    if (redoBtn) {
      redoBtn.disabled = S.busy || !S.redo.length;
      redoBtn.textContent = '恢复 (' + S.redo.length + ')';
    }
  }
  function buildPanel() {
    if (H.panel) return;
    const p = window.EMUI?.createPanel({ id: PLUGIN_ID, title: '本地 AI 超清', badge: '检测中', width: 312, pages: ['editor2d', '2dStudio'], onClose: onPanelClose });
    if (!p) return;
    H.panel = p; H.shadow = p.shadow; H.node = p.host;
    const slider = ([id, label, min, max, step]) =>
      `<label class="enh-slider" for="${id}"><span>${label}</span><input id="${id}" type="range" min="${min}" max="${max}" step="${step}"><output id="v-${id}"></output></label>`;
    p.body.innerHTML = `<style>
      .enh-slider{display:grid;grid-template-columns:56px minmax(0,1fr) 36px;align-items:center;gap:6px;margin:4px 0;font-size:11.5px;color:var(--em-fg-2)}
      .enh-slider input{width:100%;min-width:0}.enh-slider output{text-align:right;font-variant-numeric:tabular-nums;color:var(--em-fg)}
      #stat{font-size:11px;white-space:nowrap;overflow-x:auto;scrollbar-width:none;color:var(--em-text-sub);margin:0 0 6px}
      #model-row[hidden],#prog-wrap[hidden],#lite-note[hidden],[hidden]{display:none!important}
      #model-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:5px 0}
      #model-row select{flex:1;min-width:0}
      .enh-note{font-size:10.5px;color:var(--em-fg-3);margin:5px 0 0;line-height:1.4}
      .enh-lite{font-size:11px;color:#9a3412;background:#fff7ed;border:1px solid #fed7aa;border-radius:7px;padding:5px 8px;margin:0 0 6px;line-height:1.4}
      .enh-prog{margin:5px 0 6px;padding:5px 7px;background:var(--em-bg-subtle);border-radius:7px}
      .enh-prog-track{height:6px;background:var(--em-line);border-radius:99px;overflow:hidden;margin-bottom:4px}
      .enh-prog-fill{height:100%;width:5%;background:#22a675;border-radius:99px;transition:width .25s ease}
      .enh-prog-txt{font-size:11px;color:var(--em-fg-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    </style><div id="stat" role="status">请在画布选中一张图片</div>
    <div id="lite-note" class="enh-lite" hidden>离线 Lite 模式：当前仅支持「仅去纹」；1×/2×/4× AI 超清需开启本地 Pro 显卡引擎。</div>
    <div id="prog-wrap" class="enh-prog" hidden>
      <div class="enh-prog-track"><div id="prog-fill" class="enh-prog-fill"></div></div>
      <div id="prog-txt" class="enh-prog-txt">准备中…</div>
    </div>
    <div class="em-segs">
      <button class="em-seg" data-purpose="anime" title="专治二次元/插画斜线像素锯齿，使用 Anime 6B / AnimeSharp 纯抗锯齿直出，不洗图不加噪">插画去锯齿</button>
      <button class="em-seg" data-purpose="photo" title="适合写实照片，克制防脑补">写实照片</button>
      <button class="em-seg" data-purpose="relief" title="适合浮雕高度图/灰度图，优先去色带不造噪点">浮雕底图</button>
    </div>
    <div class="em-segs">${[['ai1x', '1× 变清晰'], ['ai2x', '2× 超清'], ['ai4x', '4× 超清'], ['deband', '仅去纹']].map(([v, s]) => `<button class="em-seg" data-mode="${v}">${s}</button>`).join('')}</div>
    <div class="em-btn-row"><button class="em-btn em-btn-pri" id="go" style="flex:1.6">开始画质增强</button><button class="em-btn" id="stopTask" title="官方或本地超清卡死无法编辑/删除图片时，一键强制停止并解锁图层">防卡死解锁</button></div>
    <div class="em-btn-row" style="margin-top:4px"><button class="em-btn" id="undo" style="flex:1" title="撤回上一步（自动缓存已生成版本，可随时点右侧「恢复」切回）">撤销 (0)</button><button class="em-btn" id="redo" style="flex:1" title="瞬间恢复已生成好的清晰版，无需重新跑 AI">恢复 (0)</button></div>
    <div class="enh-note" id="scene-hint"></div>
    <details class="em-adv"><summary>进阶选项（保真度 / 模型 / 去纹）</summary>
      ${slider(sliders[0])}
      <label class="em-row" id="model-row">AI 模型 <select id="model"><option value="anime6b">插画去锯齿 (Anime 6B)</option><option value="animesharp">插画锐线 (4x-AnimeSharp)</option><option value="realesrgan">自然保真 (RealESRGAN)</option><option value="ultrasharp">高锐清晰 (4x-UltraSharp)</option><option value="remacri">细腻纹理 (Remacri)</option></select></label>
      ${slider(sliders[1])}${slider(sliders[2])}
    </details>`;
    for (const b of p.body.querySelectorAll('[data-purpose]')) b.onclick = () => {
      if (b.dataset.purpose === S.purpose) return;
      S.purpose = b.dataset.purpose;
      if (S.purpose === 'anime') Object.assign(S, { modelId: 'anime6b', strength: 0, sharp: 0, fidelity: 0 });
      else if (S.purpose === 'relief') Object.assign(S, { modelId: 'realesrgan', strength: 45, sharp: 0, fidelity: 50 });
      else Object.assign(S, { modelId: 'realesrgan', strength: 0, sharp: 0, fidelity: 30 });
      invalidate();
    };
    for (const b of p.body.querySelectorAll('[data-mode]')) b.onclick = async () => {
      const m = b.dataset.mode;
      if (m !== 'deband' && S.gpuReady === false) {
        const ok = await probeGpuBridge();
        if (!ok) { toast('1×/2×/4× AI 超清需先开启本地 Pro 显卡引擎（离线可用「仅去纹」）'); return; }
      }
      if (S.mode !== m) { S.mode = m; invalidate(); }
    };
    for (const [id] of sliders) control(id).oninput = e => { S[id] = +e.target.value; paint(); };
    control('model').onchange = e => { S.modelId = e.target.value; };
    control('go').onclick = () => run(); control('stopTask').onclick = () => forceCancelAndUnlock(); control('undo').onclick = undoLast; control('redo').onclick = redoLast; paint();
    probeGpuBridge();
  }
  const btnSel = '[data-em-enhance-btn="1"]';
  const popBtnSel = '[data-em-native-ai-btn="1"]';
  let popObserver = null;
  function closeNativePopover(pop) {
    try {
      const backdrop = pop && pop.querySelector('.MuiBackdrop-root');
      if (backdrop) backdrop.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    } catch (_) {}
  }
  function injectIntoNativeUpscalerPop() {
    if (!started || !is2dPage()) return;
    // 清理旧版独立顶部工具栏图标，入口统一并入官方「超分辨率」下拉菜单
    for (const old of document.querySelectorAll(btnSel)) old.remove();
    const pops = document.querySelectorAll('[class*="_imageUpscalerPop_"]');
    for (const pop of pops) {
      const nativeBtns = pop.querySelectorAll('button[class*="_upscaler_button_"]:not([data-em-native-ai-btn])');
      if (!nativeBtns.length) continue;
      const container = nativeBtns[0].parentElement;
      if (!container || container.querySelector(popBtnSel)) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = nativeBtns[0].className;
      btn.setAttribute('data-em-native-ai-btn', '1');
      btn.textContent = '本地 AI 超清';
      btn.title = '本地 GPU 保真超清（插画去锯齿 / 写实超清 / 浮雕去纹，输出长边上限 4096px / 4× 6144px）';
      btn.style.cssText = 'color:#1a7f3d;background:#eaf8ee;border:1px solid #9adcae;margin-left:4px;white-space:nowrap';
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const rect = btn.getBoundingClientRect();
        closeNativePopover(pop);
        open();
        if (H.panel && H.panel.panel) {
          H.panel.panel.style.left = Math.max(8, Math.min(window.innerWidth - 312, Math.round(rect.left - 80))) + 'px';
          H.panel.panel.style.top = Math.max(52, Math.min(window.innerHeight - 260, Math.round(rect.bottom + 8))) + 'px';
          H.panel.clamp();
        }
      });
      container.appendChild(btn);
    }
  }
  function toolbar() {
    injectIntoNativeUpscalerPop();
  }
  const events=['selection:created','selection:updated','selection:cleared'];
  function bind(canvas) {
    for (const e of events) selectedCanvas?.off?.(e,preview);
    selectedCanvas=canvas;
    for (const e of events) selectedCanvas?.on?.(e,preview);
  }
  function tick() {
    if (!is2dPage()) {
      if (S.open) close();
      toolbar();
      return;
    }
    const c=hostCanvas(); if (c!==selectedCanvas) bind(c);
    if (selectedImage!==activeImage()) preview(); else toolbar();
  }
  function onPanelClose(){ S.open=false; syncRail(); if (started) toolbar(); }
  function open(anchorEl){
    if (!started || !is2dPage()) return; buildPanel(); if (!H.panel) return;
    H.panel.open(); S.open=H.panel.isOpen(); preview(); syncRail();
    if (anchorEl && window.EMUI && typeof EMUI.positionNear==='function') EMUI.positionNear(H.panel.panel,anchorEl);
  }
  function close(){ H.panel?.close(); }
  function toggle(anchorEl){ if (S.open) close(); else open(anchorEl); }
  function start(){
    if (started) return; lifecycle.started=started=true; ++epoch;
    for (const id of ['em-id-hospital','em-up-hospital']) document.getElementById(id)?.remove();
    compat()?.actions?.add({id:PLUGIN_ID,label:'本地 AI 超清',short:'超清',icon:'enhance',group:'edit',page:['editor2d','2dStudio'],active:()=>!!S.open,onClick:()=>toggle()});
    if (!popObserver && document.body && window.MutationObserver) {
      popObserver = new MutationObserver(() => injectIntoNativeUpscalerPop());
      popObserver.observe(document.body, { childList: true, subtree: true });
    }
    tick(); timer=setInterval(tick,350); syncRail();
  }
  function stop(){
    lifecycle.started=started=false; ++epoch; ++diagToken; disposeWorker(); clearInterval(timer); bind(null);
    if (popObserver) { popObserver.disconnect(); popObserver = null; }
    for (const cancel of pendingGeometry.values()) cancel();
    H.panel?.destroy(); H.panel=H.node=H.shadow=null;
    for (const b of document.querySelectorAll(btnSel + ',' + popBtnSel)) b.remove();
    selectedImage=undefined; diagnosing=null; S.open=false; S.lockedResult=null; S.last=null; S.undo.length=0; S.redo.length=0;
    compat()?.actions?.remove(PLUGIN_ID); syncRail();
  }
  window.__EM_ENHANCE={version:VERSION,state:S,host:H,open,close,toggle,isOpen:()=>!!S.open,stop,run,undo:undoLast,redo:redoLast,forceCancelAndUnlock,diagnose:autoDiagnose,
    api:{diagnose,fix,boxMean,boxMeanAlpha,gradMag,upscaleCanvas,blurRGBA,debandRGBA,processPipeline}};
  // 宿主可能忽略重复 ID，首次注册的回调始终转发给当前实例。
  lifecycle.start=start; lifecycle.stop=stop;
  window.EM?.register({id:PLUGIN_ID,name:'本地 AI 超清',defaultOn:true,
    desc:'本地 GPU 插画去锯齿与写实超清，支持离线去纹与防卡死解锁',start:()=>lifecycle.start(),stop:()=>lifecycle.stop()});
  if (resume) start();
})();

