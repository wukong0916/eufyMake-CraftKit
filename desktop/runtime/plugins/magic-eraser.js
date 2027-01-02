/* =============================================================================
 * 魔术擦除 Magic Eraser  v2.1.0
 * 给 eufyMake Studio 的图片工具栏加一个"带容差、羽化与边缘净化"的魔术橡皮擦
 * （对标 PS 魔术橡皮擦 + 选择并遮住「净化颜色 / Decontaminate Colors」）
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
  var VERSION = '2.1.0';

  var S = {
    active: false,         // 魔术擦除模式是否开启
    contextOpened: false,
    tolerance: 32,         // 容差 0-255（PS fuzz 对齐：RGB 三通道各自允许的偏差）
    feather: 1,            // 羽化 0-3 px
    decontaminate: true,   // 边缘净化（PS 净化颜色同款：擦除后自动消除白边/彩边溢色）
    decontamStrength: 70,  // 净化强度 0-100%
    contiguous: true,      // 只擦相连区域（否则全图同色一起擦）
    busy: false,
    lastStat: null,
    undoStack: [],         // 本插件自管的撤销栈（宿主 HistoryPlugin 在这版里是空实现）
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
   * PS 同款边缘净化（Decontaminate Colors）：
   * 仅修正抠图边界半透明像素（以及已知背景色时的 1px 抗锯齿溢色硬边）的 RGB 溢色，
   * 绝不改动任何像素的 Alpha 透明度，也不损伤纯色内部或异色描边（如白底黑描边）。
   *
   * @param {Uint8ClampedArray} data  RGBA 像素数据（就地修改 RGB，Alpha 不变）
   * @param {number} w
   * @param {number} h
   * @param {{strength?:number, radius?:number, bgSeed?:number[]|null, erasedMask?:Uint8Array|null}} opts
   * @return {{fixed:number, ms:number}}
   */
  function decontaminateImageData(data, w, h, opts) {
    opts = opts || {};
    var strength = opts.strength == null ? (S.decontamStrength / 100) : +opts.strength;
    strength = Math.max(0, Math.min(1, Number.isFinite(strength) ? strength : 0.7));
    if (strength <= 0.001 || w < 2 || h < 2) return { fixed: 0, ms: 0 };
    var t0 = performance.now();
    var N = w * h;
    var bg = opts.bgSeed || null;
    var erasedMask = opts.erasedMask || null;
    var maxDist = Math.max(4, Math.min(16, (opts.radius | 0) || 6));
    var hasBg = !!(bg && bg.length >= 3);
    var br = hasBg ? bg[0] : 0, bgc = hasBg ? bg[1] : 0, bb = hasBg ? bg[2] : 0;

    // 单字节状态机编码（避免分配多张 N 长度辅助数组）：
    // 0 = 完全透明屏障（绝不跨透明缝隙串色）
    // 1 = 未解半透明/羽化目标；6 = 已入队；4 = 已解
    // 2 = 待判 1px 实色外缘；5 = 确认溢色的 1px 实色目标；7 = 已入队；8 = 已解
    // 3 = 纯净前景源（自身 RGB 可靠，直接向外扩散）
    var status = new Uint8Array(N);
    var hasTarget = false;
    var i, x, y, p, a;

    for (i = 0; i < N; i++) {
      a = data[(i << 2) + 3];
      if (a === 0) {
        status[i] = 0;
      } else if (a < 250 || (erasedMask && erasedMask[i])) {
        status[i] = 1;
        hasTarget = true;
      } else {
        status[i] = 3;
      }
    }

    // 已知被擦背景色时，检查紧邻透明/半透明边的 1px 实色外缘是否含抗锯齿溢色
    if (hasBg) {
      var rimList = [];
      for (y = 0; y < h; y++) {
        var rowR = y * w;
        for (x = 0; x < w; x++) {
          i = rowR + x;
          if (status[i] !== 3) continue;
          if ((x > 0 && status[i - 1] <= 1) ||
              (x + 1 < w && status[i + 1] <= 1) ||
              (y > 0 && status[i - w] <= 1) ||
              (y + 1 < h && status[i + w] <= 1)) {
            status[i] = 2;
            rimList.push(i);
          }
        }
      }
      for (var ri = 0; ri < rimList.length; ri++) {
        i = rimList[ri];
        x = i % w; y = (i / w) | 0;
        var sr = 0, sg = 0, sb = 0, sc = 0;
        for (var dy = -1; dy <= 1; dy++) {
          var yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          var rbase = yy * w;
          for (var dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            var xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            var ni = rbase + xx;
            if (status[ni] === 3) {
              var np = ni << 2;
              sr += data[np]; sg += data[np + 1]; sb += data[np + 2]; sc++;
            }
          }
        }
        if (!sc) {
          // 1-2px 细线条没有更深内部，自身就是前景源
          status[i] = 3;
          continue;
        }
        var fr = sr / sc, fg = sg / sc, fb = sb / sc;
        var dr = br - fr, dg = bgc - fg, db = bb - fb;
        var d2 = dr * dr + dg * dg + db * db;
        if (d2 < 400) { status[i] = 3; continue; }
        p = i << 2;
        var cr = data[p] - fr, cg = data[p + 1] - fg, cb = data[p + 2] - fb;
        var t = (cr * dr + cg * dg + cb * db) / d2;
        if (t > 0.14 && t < 0.99) {
          var er = cr - t * dr, eg = cg - t * dg, eb = cb - t * db;
          var e2 = er * er + eg * eg + eb * eb;
          if (e2 <= Math.max(784, 0.09 * d2)) {
            status[i] = 5;
            hasTarget = true;
            continue;
          }
        }
        // 非背景溢色（如白底黑描边 / 干净锐边）：保持纯净并作为其外侧半透明边的净色源
        status[i] = 3;
      }
    }

    if (!hasTarget) return { fixed: 0, ms: Math.round(performance.now() - t0) };

    var fgR = new Uint8Array(N);
    var fgG = new Uint8Array(N);
    var fgB = new Uint8Array(N);
    var frontier = [];
    var seedCount = 0;

    for (y = 0; y < h; y++) {
      var rowS = y * w;
      for (x = 0; x < w; x++) {
        i = rowS + x;
        if (status[i] !== 3) continue;
        p = i << 2;
        fgR[i] = data[p]; fgG[i] = data[p + 1]; fgB[i] = data[p + 2];
        seedCount++;
        // 把紧邻纯净源的目标像素压入第 1 波（8 邻域，斜边不断裂）
        for (var dsy = -1; dsy <= 1; dsy++) {
          var syy = y + dsy;
          if (syy < 0 || syy >= h) continue;
          var srb = syy * w;
          for (var dsx = -1; dsx <= 1; dsx++) {
            if (!dsx && !dsy) continue;
            var sxx = x + dsx;
            if (sxx < 0 || sxx >= w) continue;
            var sni = srb + sxx;
            if (status[sni] === 1) { status[sni] = 6; frontier.push(sni); }
            else if (status[sni] === 5) { status[sni] = 7; frontier.push(sni); }
          }
        }
      }
    }

    // 纯半透明细线/发丝兜底：整图无 a>=250 纯净源时，以较高透明度的非擦除像素作弱源
    if (!seedCount) {
      var weakSeeds = [];
      for (i = 0; i < N; i++) {
        if (status[i] === 1 && data[(i << 2) + 3] >= 180 && !(erasedMask && erasedMask[i])) {
          p = i << 2;
          fgR[i] = data[p]; fgG[i] = data[p + 1]; fgB[i] = data[p + 2];
          status[i] = 3;
          weakSeeds.push(i);
        }
      }
      for (var wi = 0; wi < weakSeeds.length; wi++) {
        i = weakSeeds[wi];
        x = i % w; y = (i / w) | 0;
        for (var wdy = -1; wdy <= 1; wdy++) {
          var wyy = y + wdy;
          if (wyy < 0 || wyy >= h) continue;
          var wrb = wyy * w;
          for (var wdx = -1; wdx <= 1; wdx++) {
            if (!wdx && !wdy) continue;
            var wxx = x + wdx;
            if (wxx < 0 || wxx >= w) continue;
            var wni = wrb + wxx;
            if (status[wni] === 1) { status[wni] = 6; frontier.push(wni); }
          }
        }
      }
    }

    // 逐波向外平滑扩散纯净前景色（正邻域权重 2，对角权重 1，丝滑无方块锯齿）
    var targets = [];
    for (var step = 1; step <= maxDist && frontier.length; step++) {
      var flen = frontier.length;
      var batchR = new Uint8Array(flen);
      var batchG = new Uint8Array(flen);
      var batchB = new Uint8Array(flen);
      var nextFrontier = [];

      for (var fi = 0; fi < flen; fi++) {
        i = frontier[fi];
        x = i % w; y = (i / w) | 0;
        var wr = 0, wg = 0, wb = 0, wsum = 0;
        for (var dy1 = -1; dy1 <= 1; dy1++) {
          var yy1 = y + dy1;
          if (yy1 < 0 || yy1 >= h) continue;
          var rb1 = yy1 * w;
          for (var dx1 = -1; dx1 <= 1; dx1++) {
            if (!dx1 && !dy1) continue;
            var xx1 = x + dx1;
            if (xx1 < 0 || xx1 >= w) continue;
            var ni1 = rb1 + xx1;
            var st1 = status[ni1];
            if (st1 === 3 || st1 === 4 || st1 === 8) {
              var wt = (dx1 === 0 || dy1 === 0) ? 2 : 1;
              wr += fgR[ni1] * wt;
              wg += fgG[ni1] * wt;
              wb += fgB[ni1] * wt;
              wsum += wt;
            }
          }
        }
        if (wsum > 0) {
          batchR[fi] = Math.round(wr / wsum);
          batchG[fi] = Math.round(wg / wsum);
          batchB[fi] = Math.round(wb / wsum);
        } else {
          p = i << 2;
          batchR[fi] = data[p]; batchG[fi] = data[p + 1]; batchB[fi] = data[p + 2];
        }
      }

      for (var fi2 = 0; fi2 < flen; fi2++) {
        i = frontier[fi2];
        fgR[i] = batchR[fi2];
        fgG[i] = batchG[fi2];
        fgB[i] = batchB[fi2];
        status[i] = status[i] === 7 ? 8 : 4;
        targets.push(i);
        if (step < maxDist) {
          x = i % w; y = (i / w) | 0;
          for (var dy2 = -1; dy2 <= 1; dy2++) {
            var yy2 = y + dy2;
            if (yy2 < 0 || yy2 >= h) continue;
            var rb2 = yy2 * w;
            for (var dx2 = -1; dx2 <= 1; dx2++) {
              if (!dx2 && !dy2) continue;
              var xx2 = x + dx2;
              if (xx2 < 0 || xx2 >= w) continue;
              var ni2 = rb2 + xx2;
              if (status[ni2] === 1) { status[ni2] = 6; nextFrontier.push(ni2); }
              else if (status[ni2] === 5) { status[ni2] = 7; nextFrontier.push(ni2); }
            }
          }
        }
      }
      frontier = nextFrontier;
    }

    // 按强度回写干净 RGB，Alpha 原封不动
    var fixed = 0;
    for (var ti = 0; ti < targets.length; ti++) {
      i = targets[ti];
      p = i << 2;
      a = data[p + 3];
      if (a === 0) continue;
      var r0 = data[p], g0 = data[p + 1], b0 = data[p + 2];
      var tr = fgR[i], tg = fgG[i], tb = fgB[i];
      var wMix = 0;

      if (erasedMask && erasedMask[i]) {
        // 羽化外溢到原背景像素的半透明环：RGB 本身就是 100% 背景色，直接强力换纯前景色
        wMix = Math.min(1, strength * 1.35);
      } else if (status[i] === 8 && hasBg) {
        // 1px 实色抗锯齿溢色边：按 F->B 投影置信度平滑消除溢色
        var ddr = br - tr, ddg = bgc - tg, ddb = bb - tb;
        var dd2 = ddr * ddr + ddg * ddg + ddb * ddb;
        if (dd2 > 400) {
          var ccr = r0 - tr, ccg = g0 - tg, ccb = b0 - tb;
          var tt = (ccr * ddr + ccg * ddg + ccb * ddb) / dd2;
          var eer = ccr - tt * ddr, eeg = ccg - tt * ddg, eeb = ccb - tt * ddb;
          var rPerp = Math.sqrt((eer * eer + eeg * eeg + eeb * eeb) / dd2);
          var gate = Math.max(0, Math.min(1, (tt - 0.10) / 0.16)) *
            Math.max(0, Math.min(1, 1 - (rPerp - 0.16) / 0.30));
          wMix = strength * gate * 0.92;
        }
      } else if (hasBg) {
        // 已知背景色时的半透明边缘像素
        var sdr = br - tr, sdg = bgc - tg, sdb = bb - tb;
        var sd2 = sdr * sdr + sdg * sdg + sdb * sdb;
        var wAlpha = Math.pow(1 - a / 255, 0.55);
        var gateSemi = 0;
        var ttSemi = 0;
        if (sd2 > 256) {
          var scr = r0 - tr, scg = g0 - tg, scb = b0 - tb;
          ttSemi = (scr * sdr + scg * sdg + scb * sdb) / sd2;
          var ser = scr - ttSemi * sdr, seg = scg - ttSemi * sdg, seb = scb - ttSemi * sdb;
          var rPerpSemi = Math.sqrt((ser * ser + seg * seg + seb * seb) / sd2);
          gateSemi = Math.max(0, Math.min(1, (ttSemi - 0.04) / 0.14)) *
            Math.max(0, Math.min(1, 1 - (rPerpSemi - 0.18) / 0.38));
        }
        wMix = strength * Math.min(1, Math.max(gateSemi, wAlpha * (ttSemi > 0.02 ? 0.95 : 0.45)));
      } else {
        // 独立净化已有透明 PNG（无 bgSeed）：只净化半透明边缘，不改实色内部与描边
        wMix = strength * Math.min(1, Math.pow(1 - a / 255, 0.45) * 1.15);
      }

      if (wMix > 0.005) {
        var nr = Math.round(r0 + (tr - r0) * wMix);
        var ng = Math.round(g0 + (tg - g0) * wMix);
        var nb = Math.round(b0 + (tb - b0) * wMix);
        if (nr !== r0 || ng !== g0 || nb !== b0) {
          data[p] = nr;
          data[p + 1] = ng;
          data[p + 2] = nb;
          fixed++;
        }
      }
    }

    return { fixed: fixed, ms: Math.round(performance.now() - t0) };
  }

  function decontaminateCanvas(cv, opts) {
    var w = cv.width, h = cv.height;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    var frame = ctx.getImageData(0, 0, w, h);
    var res = decontaminateImageData(frame.data, w, h, opts);
    if (res.fixed > 0) ctx.putImageData(frame, 0, 0);
    return res;
  }

  /**
   * 对一张 canvas 做魔术擦除，返回新 canvas
   * @return {{canvas: HTMLCanvasElement, erased: number, total: number, ms: number, seed: number[], decontamFixed: number}}
   */
  function erase(cv, px, py, opts) {
    opts = opts || {};
    var tolerance = opts.tolerance == null ? S.tolerance : opts.tolerance;
    var contiguous = opts.contiguous == null ? S.contiguous : !!opts.contiguous;
    var feather = opts.feather == null ? S.feather : opts.feather;
    var wantDecontam = opts.decontaminate == null ? S.decontaminate : !!opts.decontaminate;
    var decontamStrength = opts.decontamStrength == null ? S.decontamStrength : +opts.decontamStrength;
    var t0 = performance.now();

    var w = cv.width, h = cv.height;
    var ctx = cv.getContext('2d', { willReadFrequently: true });
    var frame = ctx.getImageData(0, 0, w, h);
    var res = buildMask(frame.data, w, h, px, py, tolerance, contiguous);

    if (res.alreadyTransparent) {
      return { canvas: cv, erased: 0, total: w * h, seed: res.seed, decontamFixed: 0,
        alreadyTransparent: true, ms: Math.round(performance.now() - t0) };
    }
    var out = document.createElement('canvas');
    out.width = w; out.height = h;
    var octx = out.getContext('2d', { willReadFrequently: true });
    octx.drawImage(cv, 0, 0);

    var decontamFixed = 0;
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

      // 容差 + 羽化完成后，同步执行 PS 同款边缘净化，消除白边/彩边溢色且保留羽化柔边
      if (wantDecontam && decontamStrength > 0) {
        var dRes = decontaminateCanvas(out, {
          strength: decontamStrength / 100,
          bgSeed: res.seed,
          erasedMask: res.mask,
          radius: Math.max(4, (feather | 0) * 2 + 4),
        });
        decontamFixed = dRes.fixed;
      }
    }

    return {
      canvas: out,
      erased: res.count,
      total: w * h,
      decontamFixed: decontamFixed,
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
      refreshPanelStat('已撤销上一次操作');
      EM.toast('已撤销上一次操作');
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
      var pct = (stat.erased / Math.max(1, stat.total) * 100).toFixed(1);
      S.lastStat = {
        mode: stat.mode || 'erase',
        pct: pct, reduced: stat.reduced, erased: stat.erased, fixed: stat.decontamFixed || stat.fixed || 0,
        total: stat.total, ms: stat.ms, seed: stat.seed, w: outW, h: outH,
        srcSize: stat.srcSize, original: stat.original,
      };
      refreshPanelStat();
      if (stat.mode === 'decontaminate') {
        if (stat.reduced) {
          EM.toast('已净化 ' + (stat.fixed || 0) + ' 个边缘像素（超大原图已等比缩至 ' + outW + '×' + outH + '，点撤销可还原）', 3600);
        } else {
          EM.toast('已净化边缘溢色（优化 ' + (stat.fixed || 0) + ' 像素）');
        }
      } else if (stat.reduced) {
        EM.toast('已擦除 ' + pct + '%（超大原图已等比缩至 ' + outW + '×' + outH + '，点撤销可还原原分辨率）', 3600);
      } else if (stat.decontamFixed > 0) {
        EM.toast('已擦除 ' + pct + '% 区域 · 已净化 ' + stat.decontamFixed + ' 边缘像素');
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
      // 大图需回投原分辨率时，先在代理上仅求遮罩，回投到 fullCv 后再在原分辨率做边缘净化，避免重复算也零失真
      var stat = erase(cv, samplePixel(full.u, w), samplePixel(full.v, h), needProject ? { decontaminate: false } : {});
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
        var fCtx = fullCv.getContext('2d', { willReadFrequently: true });
        fCtx.drawImage(src.el, 0, 0, src.w, src.h);
        fCtx.globalCompositeOperation = 'destination-in';
        fCtx.imageSmoothingEnabled = true;
        fCtx.drawImage(maskCv, 0, 0, src.w, src.h);
        fCtx.globalCompositeOperation = 'source-over';
        maskCv.width = maskCv.height = 0;
        if (S.decontaminate && S.decontamStrength > 0) {
          var scaleRatio = src.w / Math.max(1, w);
          var fullDRes = decontaminateCanvas(fullCv, {
            strength: S.decontamStrength / 100,
            bgSeed: stat.seed,
            radius: Math.max(4, Math.min(16, Math.ceil(S.feather * scaleRatio * 2) + 4)),
          });
          stat.decontamFixed = fullDRes.fixed;
          stat.ms += fullDRes.ms;
        }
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

  /**
   * 独立对当前选中透明 PNG 做一次 PS 同款边缘净化（无需重新擦除，支持撤销）
   */
  function decontaminateCurrent() {
    if (S.busy) return 'busy';
    var img = activeImage();
    if (!img) { EM.toast('请先选中需要净化边缘的图片'); return 'no-image'; }
    var amt = Math.max(0, Math.min(100, +S.decontamStrength || 0));
    if (amt <= 0) { EM.toast('请先将边缘净化强度调至大于 0%'); return 'zero-strength'; }
    var generation = UI.generation;
    var mc = host().mc;
    S.busy = true;
    updateUndoButton();
    return bestSource(img).then(function (src) {
      if (generation !== UI.generation || host().mc !== mc) return;
      if (!src) { EM.toast('无法读取当前图片，请重新选中后再试'); return; }
      var w = src.w, h = src.h;
      if (w * h > MAX_FULLRES_PROJECT_PIXELS) {
        var k = Math.sqrt(MAX_FULLRES_PROJECT_PIXELS / (w * h));
        w = Math.max(1, Math.floor(w * k));
        h = Math.max(1, Math.min(Math.floor(h * k), Math.floor(MAX_FULLRES_PROJECT_PIXELS / w)));
      }
      var cv = toCanvas(src.el, w, h);
      var dRes = decontaminateCanvas(cv, {
        strength: amt / 100,
        radius: Math.max(5, (S.feather | 0) * 2 + 4),
      });
      if (!dRes.fixed) {
        EM.toast('未检测到可净化的半透明边缘（请先擦除背景或选中带透明边缘的 PNG）', 2800);
        return;
      }
      return applyResult(img, cv, {
        mode: 'decontaminate',
        erased: 0,
        fixed: dRes.fixed,
        decontamFixed: dRes.fixed,
        total: w * h,
        ms: dRes.ms,
        reduced: w !== src.w || h !== src.h,
        srcSize: src.w + '×' + src.h,
        original: !!src.original,
      });
    }).catch(function (e) {
      var message = e && e.name === 'SecurityError' ? '无法读取当前图片，请重新选中后再试' : '边缘净化失败：' + e.message;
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
      id: 'me-panel', title: '魔术擦除', width: 288, onClose: function () { exit(); }
    });
    if (!panelCtrl) return false;
    panelCtrl.panel.id = 'em-me-panel';
    UI.panelCtrl = panelCtrl;
    UI.shadow = panelCtrl.shadow;
    var style = document.createElement('style');
    style.textContent =
      '.em-bd{padding:7px 10px}.em-bd .em-row{margin:0 0 5px;min-height:23px}' +
      'output{min-width:34px;text-align:right;font-variant-numeric:tabular-nums}' +
      'input[type=range]{flex:1;min-width:0}' +
      'input[type=range]::-webkit-slider-runnable-track{background:linear-gradient(to right,var(--em-acc) var(--p,0%),var(--em-bg-3) var(--p,0%))}' +
      '.me-dc-row{display:flex;align-items:center;gap:6px;margin:0 0 6px;min-height:23px}' +
      '.me-dc-row .chk{margin:0;flex:none;white-space:nowrap}' +
      '.me-dc-row.off input[type=range],.me-dc-row.off output{opacity:.42}' +
      '.me-acts{display:flex;align-items:center;justify-content:space-between;gap:6px;margin:2px 0 0}' +
      '.me-btns{display:flex;align-items:center;gap:5px;flex:none}';
    UI.shadow.appendChild(style);
    panelCtrl.body.innerHTML =
      '<label class="em-row">容差 <input type="range" data-k="tol" min="0" max="255" step="1"><output data-k="tol-v"></output></label>' +
      '<label class="em-row">羽化 <input type="range" data-k="feather" min="0" max="3" step="1"><output data-k="feather-v"></output></label>' +
      '<div class="me-dc-row" data-k="dc-row" title="PS 同款净化颜色：自动去除抠图边缘白边/彩边溢色，不改变羽化透明度">' +
      '<label class="chk"><input type="checkbox" data-k="decontam"> 边缘净化</label>' +
      '<input type="range" data-k="decontam-amt" min="0" max="100" step="5">' +
      '<output data-k="decontam-amt-v"></output></div>' +
      '<div class="me-acts">' +
      '<label class="chk" style="margin:0"><input type="checkbox" data-k="cont"> 仅擦相连</label>' +
      '<div class="me-btns">' +
      '<button type="button" class="em-btn" data-k="decontam-now" title="对当前已有透明边缘的图片直接做一次边缘净化（支持撤销）" style="flex:none;height:24px;padding:0 8px">净化边缘</button>' +
      '<button type="button" class="em-btn" data-k="undo" style="flex:none;height:24px;padding:0 8px">撤销 (0)</button></div></div>';
    control('cont').onchange = e => { S.contiguous = e.target.checked; };
    control('tol').addEventListener('input', function (e) { S.tolerance = +e.target.value; syncControls(); });
    control('feather').addEventListener('input', function (e) { S.feather = +e.target.value; syncControls(); });
    control('decontam').addEventListener('change', function (e) { S.decontaminate = e.target.checked; syncControls(); });
    control('decontam-amt').addEventListener('input', function (e) { S.decontamStrength = +e.target.value; syncControls(); });
    control('decontam-now').addEventListener('click', decontaminateCurrent);
    control('undo').addEventListener('click', undoLast);
    return true;
  }

  function control(k) { return UI.shadow && UI.shadow.querySelector('[data-k="' + k + '"]'); }

  function syncControls() {
    [['tol', S.tolerance, ''], ['feather', S.feather, ' px'], ['decontam-amt', S.decontamStrength, '%']].forEach(function (r) {
      var el = control(r[0]);
      if (!el) return;
      el.value = r[1];
      el.style.setProperty('--p', (100 * r[1] / +el.max) + '%');
      var outEl = control(r[0] + '-v');
      if (outEl) outEl.textContent = r[1] + r[2];
    });
    if (control('cont')) control('cont').checked = S.contiguous;
    if (control('decontam')) control('decontam').checked = S.decontaminate;
    if (control('decontam-amt')) control('decontam-amt').disabled = !S.decontaminate;
    if (control('dc-row')) control('dc-row').classList.toggle('off', !S.decontaminate);
  }

  function updateUndoButton() {
    var el = control('undo');
    if (el) {
      var n = S.undoStack.length;
      el.disabled = !n || S.busy;
      el.textContent = '撤销 (' + n + ')';
    }
    var dcBtn = control('decontam-now');
    if (dcBtn) dcBtn.disabled = S.busy || !activeImage();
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
    updateUndoButton();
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
    decontaminateImageData: decontaminateImageData,
    decontaminate: decontaminateCanvas,
    decontaminateCurrent: decontaminateCurrent,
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
      c.fillStyle = '#ffffff'; c.fillRect(0, 0, 200, 120);
      c.fillStyle = '#266edc'; c.beginPath(); c.arc(70, 60, 30, 0, 7); c.fill();
      c.fillStyle = '#d2463c'; c.fillRect(140, 30, 40, 60);
      var raw = erase(cnv, 5, 5, { tolerance: 32, feather: 1, decontaminate: false });
      var st = erase(cnv, 5, 5, { tolerance: 32, feather: 1, decontaminate: true, decontamStrength: 80 });
      var dRaw = raw.canvas.getContext('2d').getImageData(0, 0, 200, 120).data;
      var dClean = st.canvas.getContext('2d').getImageData(0, 0, 200, 120).data;
      var px = st.canvas.getContext('2d').getImageData(5, 5, 1, 1).data;
      var px2 = st.canvas.getContext('2d').getImageData(70, 60, 1, 1).data;
      var px3 = st.canvas.getContext('2d').getImageData(150, 60, 1, 1).data;
      // 比较蓝圆半透明边缘的红通道溢色（白底 R=255 vs 蓝圆 R=38），验证边缘净化有效且未改 Alpha
      var rawR = 0, cleanR = 0, edgeN = 0, alphaSame = true;
      for (var y = 25; y < 95; y++) {
        for (var x = 35; x < 105; x++) {
          var k = (y * 200 + x) << 2;
          if (dRaw[k + 3] !== dClean[k + 3]) alphaSame = false;
          if (dClean[k + 3] > 20 && dClean[k + 3] < 245) {
            rawR += dRaw[k]; cleanR += dClean[k]; edgeN++;
          }
        }
      }
      var avgRawR = edgeN ? +(rawR / edgeN).toFixed(1) : 0;
      var avgCleanR = edgeN ? +(cleanR / edgeN).toFixed(1) : 0;
      return {
        version: VERSION,
        erasedPct: +(st.erased / st.total * 100).toFixed(1),
        decontamFixed: st.decontamFixed,
        avgFringeRedBefore: avgRawR,
        avgFringeRedAfter: avgCleanR,
        alphaPreserved: alphaSame,
        bgAlpha: px[3], circleAlpha: px2[3], rectAlpha: px3[3], ms: st.ms,
        pass: px[3] === 0 && px2[3] === 255 && px3[3] === 255 &&
          alphaSame && st.decontamFixed > 0 && edgeN > 0 && avgCleanR < avgRawR - 30,
      };
    },
  };

  EM.register({
    id: 'magic-eraser',
    name: '魔术擦除',
    desc: '带容差、羽化与 PS 同款边缘净化的魔术橡皮擦，融入图片工具栏（支持撤销）',
    defaultOn: true,
    start: start,
    stop: stop,
  });
})();
