/* =============================================================================
 * 高清导出 HD Export
 * 给 eufyMake Studio 的绘图界面加一个"按你要的分辨率重新渲染"的导出通道。
 *
 * 为什么官方导出会糊（实测结论）：
 *   官方「导出元素」只有 1X / 2X / 3X 三档，其中 3X = 3 × 72dpi = 216 dpi，是写死的
 *   常数：对象 98.23mm → 导出 835px，对象 193.36mm → 导出 1644px，都是 8.5039 px/mm。
 *   它既不看源图有多大，也不看在屏幕上放多大。所以只要元素画得比源图小（比如
 *   1916×1411 的图缩到 98mm），源图原生 495 dpi 会被压到 216 dpi，像素丢掉一半以上；
 *   反过来，矢量/文字也只按 216 dpi 栅格化，边缘必然发虚。
 *
 * 本插件不走截屏，而是"换一个视口变换离屏重渲染"：
 *   k = dpi / 25.4（宿主画布单位就是 mm），临时把 viewportTransform 设成 [k,0,0,k,...]，
 *   用 fabric 的 toCanvasElement 在目标像素上重画一遍，再还原视口。
 *   好处：不闪屏、不移动对象、不重新加载图片；文字与路径是**按目标分辨率重新绘制**的，
 *   不是把屏幕像素放大。实测 193mm 的元素：600dpi → 4568×3363px / 2.4MB / 15ms。
 *
 * 与官方导出的关系：不是替换它的入口，而是补一条它没有的路。官方 216dpi 够用时照旧；
 * 需要印前精度、或元素被缩得很小、或含文字/矢量时，用这里的 600/1200 dpi。
 * ========================================================================== */
(function () {
  'use strict';
  if (!window.EM) { console.warn('[hd-export] EM runtime 未注入，插件跳过'); return; }
  var EM = window.EM;
  var VERSION = '2.1.0';
  if (typeof window.__EM_PS2026?.stop === 'function') {
    try { window.__EM_PS2026.stop(); } catch (_) {}
  }
  document.querySelectorAll('[data-em-ps2026-btn]').forEach(el => el.remove());
  function compat() { return window.EM505 || window.__EM505__; }

  var OFFICIAL_DPI = 216;          // 官方 3X 的等效分辨率（3 × 72dpi）
  var MAX_PIXELS = 120e6;          // 单次导出像素上限，防内存爆掉

  var S = {
    active: false,
    busy: false,
    dpi: 600,
    mode: 'preset',      // preset | src | custom
    fmt: 'png',
    bg: 'transparent',
    quality: 0.92,
    objs: null,
    bbox: null,
    srcDpi: 0,
    last: null,
    selTimer: 0,
  };

  var Host = { mc: null, ed: null };
  var UI = { panelCtrl: null, shadow: null, offToolbar: null };

  function host() {
    var mc = Host.mc;
    if (mc && !mc.disposed && mc.upperCanvasEl && mc.upperCanvasEl.isConnected) return Host;
    Host.mc = Host.ed = null;
    mc = compat()?.find?.fabric?.();
    if (mc && !mc.disposed && mc.upperCanvasEl && mc.upperCanvasEl.isConnected) {
      Host.mc = mc;
      Host.ed = mc.editor || null;
    }
    return Host;
  }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function r2(v) { return Math.round(v * 100) / 100; }
  function fmt(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function mb(b) { return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB'; }
  function toast(t) { try { EM.toast(t); } catch (e) { } }

  /* 选中集：单个对象或 ActiveSelection，过滤掉不可见对象 */
  function picked() {
    host();
    var mc = Host.mc;
    if (!mc) return [];
    var ao = mc.getActiveObject();
    if (!ao) return [];
    var list = (ao.type === 'activeSelection' && typeof ao.getObjects === 'function') ? ao.getObjects() : [ao];
    return list.filter(function (o) { return o && o.visible !== false && o.id !== 'workspace' && o.name !== 'workspace' && !o._emCanvasBgHelper; });
  }

  function unionBox(objs) {
    var box = null;
    objs.forEach(function (o) {
      var r = o.getBoundingRect(true, true);
      if (!box) { box = { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height }; return; }
      box.left = Math.min(box.left, r.left);
      box.top = Math.min(box.top, r.top);
      box.right = Math.max(box.right, r.left + r.width);
      box.bottom = Math.max(box.bottom, r.top + r.height);
    });
    if (!box) return null;
    box.width = box.right - box.left;
    box.height = box.bottom - box.top;
    return box;
  }

  /* 选中集里位图的原生分辨率（px/mm），没有位图返回 0（优先真原图 pixelWidth/originWidth，避免被 500px 降采样代理欺骗） */
  function nativeK(objs) {
    var best = 0;
    function scan(o, parentX, parentY) {
      if (!o || o.visible === false) return;
      var sx = parentX * Math.abs(o.scaleX ?? 1), sy = parentY * Math.abs(o.scaleY ?? 1);
      if (o.type === 'image' && o.width) {
        if (o.calcTransformMatrix) {
          var t = o.calcTransformMatrix();
          sx = Math.hypot(t[0], t[1]); sy = Math.hypot(t[2], t[3]);
        }
        var trueW = Math.max(o.width || 0, o.pixelWidth || 0, o.originWidth || 0);
        var trueH = Math.max(o.height || 0, o.pixelHeight || 0, o.originHeight || 0);
        var rx = o.width > 0 ? Math.max(1, trueW / o.width) : 1;
        var ry = o.height > 0 ? Math.max(1, trueH / o.height) : 1;
        best = Math.max(best, sx > 0 ? rx / sx : 0, sy > 0 ? ry / sy : 0);
      } else if (o.getObjects) o.getObjects().forEach(child => scan(child, sx, sy));
    }
    objs.forEach(o => scan(o, 1, 1));
    return best;
  }

  function srcDpiOf(objs) {
    var k = nativeK(objs);
    return k ? k * 25.4 : 0;
  }

  function buildPlan(objs, box, opts) {
    if (!objs.length || !box) return null;
    var srcDpi = srcDpiOf(objs);
    var dpi = opts.mode === 'src' ? (srcDpi || 300) : clamp(Math.round(opts.dpi) || 300, 24, 2400);
    var k = dpi / 25.4;
    var W = Math.max(1, Math.round(box.width * k));
    var H = Math.max(1, Math.round(box.height * k));
    var w216 = Math.round(box.width * OFFICIAL_DPI / 25.4);
    var h216 = Math.round(box.height * OFFICIAL_DPI / 25.4);
    return {
      dpi: dpi, k: k, w: W, h: H, px: W * H,
      mm: { w: box.width, h: box.height },
      srcDpi: srcDpi,
      official: { w: w216, h: h216, px: w216 * h216 },
      ratio: w216 > 0 ? W / w216 : 1,
      tooBig: W * H > MAX_PIXELS,
      oversampled: srcDpi > 0 && dpi > srcDpi * 1.06,
    };
  }

  function loadImgAsync(src) {
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () { resolve(im); };
      im.onerror = function () { reject(new Error('原图解码失败')); };
      try { im.crossOrigin = 'anonymous'; } catch (e) {}
      im.src = src;
    });
  }

  /* 导出前临时唤醒所有位图的真原图（绕开 Studio 5.0.5 的 500px _dsTier 降采样代理与对象缓存） */
  async function hydrateFullResImages(objs) {
    var imgs = [];
    (function collect(list) {
      (list || []).forEach(function (o) {
        if (!o || o.visible === false) return;
        if (o.type === 'image') imgs.push(o);
        else if (typeof o.getObjects === 'function') collect(o.getObjects());
      });
    })(objs);

    var saved = [];
    for (var i = 0; i < imgs.length; i++) {
      var o = imgs[i];
      var curEl = o._element;
      var curW = (curEl && (curEl.naturalWidth || curEl.width)) || 0;
      var curH = (curEl && (curEl.naturalHeight || curEl.height)) || 0;
      var fullImg = null;
      if (typeof o.getOriginalSrc === 'function') {
        try {
          var origSrc = await o.getOriginalSrc();
          if (typeof origSrc === 'string' && origSrc) {
            fullImg = await loadImgAsync(origSrc);
          }
        } catch (e) { fullImg = null; }
      }
      var natW = (fullImg && (fullImg.naturalWidth || fullImg.width)) || 0;
      var natH = (fullImg && (fullImg.naturalHeight || fullImg.height)) || 0;
      var needSwap = fullImg && natW > 0 && natH > 0 && (natW * natH > curW * curH || o._dsTier != null);
      if (needSwap || o.objectCaching !== false) {
        saved.push({
          o: o,
          _element: o._element,
          _originalElement: o._originalElement,
          _dsBaseElement: o._dsBaseElement,
          _dsTier: o._dsTier,
          _skipDownsample: o._skipDownsample,
          objectCaching: o.objectCaching,
          dirty: o.dirty,
        });
        if (needSwap) {
          o._element = fullImg;
          o._originalElement = fullImg;
          o._dsBaseElement = fullImg;
          o._dsTier = undefined;
          o._skipDownsample = true;
        }
        o.objectCaching = false;
        o.dirty = true;
      }
    }
    return function restore() {
      for (var j = 0; j < saved.length; j++) {
        var r = saved[j], obj = r.o;
        obj._element = r._element;
        obj._originalElement = r._originalElement;
        obj._dsBaseElement = r._dsBaseElement;
        obj._dsTier = r._dsTier;
        obj._skipDownsample = r._skipDownsample;
        obj.objectCaching = r.objectCaching;
        obj.dirty = true;
      }
    };
  }

  /* 离屏渲染：先临时注入真原图，再替换视口与可见性，成功或失败都完整还原。 */
  async function renderAt(p, objs, box) {
    var mc = host().mc;
    if (!mc) throw new Error('画布已关闭');
    var restoreImages = await hydrateFullResImages(objs);
    var save = {
      viewportTransform: mc.viewportTransform, width: mc.width, height: mc.height,
      enableRetinaScaling: mc.enableRetinaScaling, skipControlsDrawing: mc.skipControlsDrawing,
      vptCoords: mc.vptCoords, backgroundColor: mc.backgroundColor, backgroundImage: mc.backgroundImage,
      overlayColor: mc.overlayColor, overlayImage: mc.overlayImage,
    };
    var hid = [];
    try {
      mc.getObjects().forEach(function (o) {
        if (objs.indexOf(o) < 0 && o.visible !== false) {
          hid.push({ obj: o, visible: o.visible });
          o.visible = false;
        }
      });
      mc.backgroundColor = mc.overlayColor = '';
      mc.backgroundImage = mc.overlayImage = null;
      mc.viewportTransform = [p.k, 0, 0, p.k, -box.left * p.k, -box.top * p.k];
      return mc.toCanvasElement(1, { left: 0, top: 0, width: p.w, height: p.h });
    } finally {
      hid.forEach(function (r) { r.obj.visible = r.visible; });
      restoreImages();
      Object.assign(mc, save);
      if (mc.calcViewportBoundaries) mc.calcViewportBoundaries();
      mc.requestRenderAll();
    }
  }

  function svgAt(objs, box) {
    var mc = host().mc;
    if (!mc) throw new Error('画布已关闭');
    var hidden = [];
    try {
      mc.getObjects().forEach(function (o) {
        if (objs.indexOf(o) < 0) {
          hidden.push({ obj: o, exclude: o.excludeFromExport, visible: o.visible });
          o.excludeFromExport = true;
          o.visible = false;
        }
      });
      return mc.toSVG({
        suppressPreamble: false,
        viewBox: { x: box.left, y: box.top, width: box.width, height: box.height },
        width: r2(box.width) + 'mm',
        height: r2(box.height) + 'mm',
      });
    } finally {
      hidden.forEach(function (r) { r.obj.excludeFromExport = r.exclude; r.obj.visible = r.visible; });
    }
  }

  function fileName(p, base, fmt) {
    base = base || 'eufymake';
    if (fmt === 'svg') return base + '_vector.svg';
    return base + '_' + Math.round(p.dpi) + 'dpi_' + p.w + 'x' + p.h + '.' + fmt;
  }

  /* 文件名：优先宿主给的自定义层名，其次源图文件名。
   * 注意 getOriginalSrc() 在这个 fabric 分支里返回的是 Promise —— 直接 String() 会得到
   * "[object Promise]"，所以这里统一按 thenable 处理。 */
  function cleanName(name) {
    return Array.from(String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
      .replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').trim()).slice(0, 60).join('').trim();
  }

  function fileNameFromUrl(url) {
    if (typeof url !== 'string' || /^(data|blob):/i.test(url)) return '';
    var name = url.split(/[?#]/)[0].split(/[\\/]/).pop();
    try { name = decodeURIComponent(name); } catch (e) { /* 保留原字串 */ }
    return cleanName(name.replace(/\.[^.]+$/, ''));
  }

  async function baseName(objects) {
    var i, name;
    for (i = 0; i < objects.length; i++) {
      var o = objects[i];
      name = cleanName(o.LayerNameCus) || cleanName(o.layerName) || cleanName(o.name);
      if (name) return name;
    }
    for (i = 0; i < objects.length; i++) {
      var img = objects[i];
      if (img.type !== 'image') continue;
      try {
        name = fileNameFromUrl(img.getSrc && img.getSrc()) || fileNameFromUrl(img.src) ||
          fileNameFromUrl(img._element && img._element.src);
        if (!name && typeof img.getOriginalSrc === 'function') name = fileNameFromUrl(await img.getOriginalSrc());
        if (name) return name;
      } catch (e) { /* 继续尝试其他所选图片 */ }
    }
    return 'eufymake-selection';
  }

  function toBlobAsync(el, mime, q) {
    return new Promise(function (res, rej) {
      el.toBlob(function (b) { b ? res(b) : rej(new Error('编码失败')); }, mime, q);
    });
  }

  /* 走宿主自己的保存通道（和官方导出同一个桥）：
   *   postMessage({action:'command_web_download_image', data:{format, image_name, image}})
   * 宿主会弹系统保存框，文件名用我们给的 image_name。a[download] 在 WebView2 里只会落下
   * 一个 GUID.tmp（实测），所以桥是唯一正经出口。
   * format 取值实测：0 = PNG / "image.png"；1 = JPEG / "image.jpg"；
   * 2 = SVG / "image.svg"（image 字段是 URL 编码的 data:image/svg+xml;charset=utf-8,…，不是 base64）。 */
  function bridgeSave(dataUrl, name, fmt) {
    var msg = window.anker_msg;
    if (!msg || typeof msg.postMessage !== 'function') return false;
    var format = fmt === 'jpeg' ? 1 : (fmt === 'svg' ? 2 : 0);
    try {
      msg.postMessage(JSON.stringify({
        action: 'command_web_download_image',
        data: { format: format, image_name: encodeURIComponent(name), image: dataUrl },
      }));
      return true;
    } catch (e) { return false; }
  }

  function anchorSave(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    try {
      document.body.appendChild(a);
      a.click();
    } finally {
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
    }
  }

  function blobDataURL(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = reader.onabort = function () { reject(reader.error || new Error('无法读取导出文件')); };
      reader.readAsDataURL(blob);
    });
  }

  function flatten(el, fmt, bg) {
    if (fmt !== 'jpeg' && bg !== 'white') return el;
    var c = document.createElement('canvas');
    c.width = el.width; c.height = el.height;
    var g = c.getContext('2d');
    g.fillStyle = 'white'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(el, 0, 0);
    return c;
  }

  async function exportNow(opts) {
    if (S.busy) return null;
    opts = opts || S;
    var objs = picked(), box = unionBox(objs);
    var p = buildPlan(objs, box, opts);
    if (!p) { toast('先选中要导出的元素'); return null; }
    var format = opts.fmt, bg = opts.bg, quality = opts.quality;
    var isSvg = format === 'svg';
    if (!isSvg && p.tooBig) { toast('导出尺寸超出像素上限，请调低 DPI'); return null; }
    S.busy = true;
    try {
      setBusy(true);
      var t0 = performance.now();
      // 单张未旋转/未裁剪的纯位图在「原图 + 透明 PNG」模式下直接无损导出 getOriginalSrc()
      var directDataUrl = null, directBlob = null, el = null, svg = null;
      if (!isSvg && opts.mode === 'src' && format === 'png' && bg === 'transparent' &&
          objs.length === 1 && objs[0].type === 'image' && typeof objs[0].getOriginalSrc === 'function') {
        var o0 = objs[0];
        var plainImg = Math.abs((o0.angle || 0) % 360) < 0.01 && !o0.flipX && !o0.flipY &&
          !o0.cropX && !o0.cropY && !o0.cropPath && !o0.clipPath &&
          (!o0.filters || !o0.filters.length) && !(o0.strokeWidth > 0 && o0.stroke && o0.stroke !== 'transparent') &&
          (o0.opacity == null || o0.opacity >= 0.999);
        if (plainImg) {
          try {
            var elSrc = o0._element && (o0._element.currentSrc || o0._element.src || '');
            var rawSrc = ((o0._skipDownsample || !o0._cacheHash) && typeof elSrc === 'string' && elSrc.startsWith('data:image/png'))
              ? elSrc
              : await o0.getOriginalSrc();
            if (typeof rawSrc === 'string' && rawSrc.startsWith('data:image/png')) {
              var imCheck = await loadImgAsync(rawSrc);
              if (imCheck.naturalWidth > 0 && imCheck.naturalHeight > 0) {
                // F28 / U08: 严格校验可见尺寸与原图/位图像素尺寸一致（<0.5px 容差），拦截 2px 右下裁切误走原图直出
                var dispW = (o0._element && (o0._element.naturalWidth || o0._element.width)) || imCheck.naturalWidth;
                var dispH = (o0._element && (o0._element.naturalHeight || o0._element.height)) || imCheck.naturalHeight;
                var objW = o0.width || 0, objH = o0.height || 0;
                var fullDispMatch = Math.abs(objW - dispW) < 0.5 && Math.abs(objH - dispH) < 0.5;
                var fullNatMatch = Math.abs(objW - imCheck.naturalWidth) < 0.5 && Math.abs(objH - imCheck.naturalHeight) < 0.5;
                var ratioMatch = objW > 0 && objH > 0 &&
                  Math.abs((objW / objH) - (imCheck.naturalWidth / imCheck.naturalHeight)) < 0.001;
                if (fullNatMatch && fullDispMatch && ratioMatch) {
                  p = Object.assign({}, p, { w: imCheck.naturalWidth, h: imCheck.naturalHeight });
                  directDataUrl = rawSrc;
                  directBlob = await (await fetch(rawSrc)).blob();
                }
              }
            }
          } catch (e) { directDataUrl = null; directBlob = null; }
        }
      }
      if (!directBlob) {
        svg = isSvg ? svgAt(objs, box) : null;
        el = isSvg ? null : await renderAt(p, objs, box);
      }
      var out = el && flatten(el, format, bg);
      var mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
      var blob = directBlob || (isSvg ? new Blob([svg], { type: 'image/svg+xml' }) :
        await toBlobAsync(out, mime, format === 'png' ? undefined : quality));
      var name = fileName(p, await baseName(objs), format);
      var viaBridge = false;
      var allowNativeSave = !!(typeof __CRAFTKIT_CAP__ === 'undefined' || !__CRAFTKIT_CAP__ || __CRAFTKIT_CAP__.nativeBridge);
      if (allowNativeSave && window.anker_msg && typeof window.anker_msg.postMessage === 'function') {
        try {
          var url = directDataUrl || (isSvg ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) : await blobDataURL(blob));
          viaBridge = bridgeSave(url, name, format);
        } catch (e) { /* 读取失败时使用相同的 Blob 下载 */ }
      }
      if (!viaBridge) anchorSave(blob, name);
      S.last = {
        w: isSvg ? 0 : p.w, h: isSvg ? 0 : p.h, bytes: blob.size,
        ms: Math.round(performance.now() - t0), dpi: isSvg ? 0 : p.dpi, name: name, viaBridge: viaBridge,
        direct: !!directBlob,
      };
      if (isSvg) S.last.svg = true;
      var size = isSvg ? r2(p.mm.w) + '×' + r2(p.mm.h) + ' mm' : p.w + '×' + p.h + ' px · ' + Math.round(p.dpi) + ' DPI' + (directBlob ? ' · 真原图无损直出' : '');
      setStat(size + ' · ' + mb(blob.size) + (viaBridge ? '（已交给系统保存）' : '（已启动浏览器下载）'));
      return S.last;
    } catch (e) {
      setStat('导出失败：' + e.message, true);
      return null;
    } finally {
      S.busy = false;
      setBusy(false);
    }
  }

  async function copyImage() {
    if (S.busy) return;
    if (S.fmt === 'svg') { toast('SVG 矢量格式不支持直接复制，请点击「保存文件」'); return; }
    var copying = false;
    try {
      var objs = picked(), box = unionBox(objs);
      var p = buildPlan(objs, box, S);
      if (!p) { toast('先选中要复制的元素'); return; }
      if (p.tooBig) { toast('导出尺寸超出像素上限，请调低 DPI'); return; }
      copying = S.busy = true;
      setBusy(true);
      if (!navigator.clipboard || !navigator.clipboard.write || typeof ClipboardItem !== 'function') {
        throw new Error('当前环境不支持复制图片');
      }
      var el = flatten(await renderAt(p, objs, box), S.fmt, S.bg);
      var blob = await toBlobAsync(el, 'image/png');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setStat('已复制到剪贴板：' + p.w + '×' + p.h + ' px');
    } catch (e) {
      setStat('复制失败：' + e.message, true);
    } finally {
      if (copying) {
        S.busy = false;
        setBusy(false);
      }
    }
  }

  var ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" fill="none">' +
    '<path d="M14 6.8v9.4" stroke="#333842" stroke-width="1.5" stroke-linecap="round"/>' +
    '<path d="M10.4 12.8 14 16.4l3.6-3.6" stroke="#333842" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M7.2 17.4v2.1c0 .9.7 1.6 1.6 1.6h10.4c.9 0 1.6-.7 1.6-1.6v-2.1" stroke="#333842" stroke-width="1.5" stroke-linecap="round"/>' +
    '</svg>';

  function control(k) { return UI.shadow && UI.shadow.querySelector('[data-k="' + k + '"]'); }

  var ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" fill="none">' +
    '<rect x="5.75" y="5.75" width="16.5" height="16.5" rx="3.8" stroke="#333842" stroke-width="1.5"/>' +
    '<path d="M9.4 18.2V10.1h2.85c1.6 0 2.55.8 2.55 2.25s-.95 2.3-2.55 2.3h-1.35v3.55H9.4zm1.5-4.85h1.25c.75 0 1.15-.33 1.15-.95 0-.62-.4-.95-1.15-.95H10.9v1.9z" fill="#333842"/>' +
    '<path d="M17.55 18.35c-.75 0-1.45-.2-1.95-.52l.45-1.15c.45.28.95.44 1.48.44.5 0 .78-.16.78-.45 0-.26-.2-.41-.95-.62-1.12-.31-1.68-.83-1.68-1.72 0-1.08.9-1.78 2.22-1.78.68 0 1.3.16 1.75.44l-.45 1.12c-.4-.23-.84-.36-1.26-.36-.46 0-.72.16-.72.42 0 .25.22.39.96.6 1.15.32 1.68.81 1.68 1.72 0 1.14-.92 1.86-2.33 1.86z" fill="#333842"/>' +
    '</svg>';
  var ICON_URL = 'data:image/svg+xml,' + encodeURIComponent(ICON);

  var PS_TITLE = '在外部 Photoshop 中打开选中元素（300 DPI）';
  function getBridgeBase() {
    if (window.EM && typeof window.EM.getBridgeBase === 'function') return window.EM.getBridgeBase();
    return 'http://127.0.0.1:' + (Number(window.__EM_BRIDGE_PORT__) || 17820);
  }
  var SELECTION_EVENTS = ['selection:created', 'selection:updated', 'selection:cleared', 'object:modified'];
  var psAvailable = null; // null=未探测 | true=本机PS桥在线 | false=无PS桥（自动隐藏Ps按钮）

  async function probePsBridge() {
    var cap = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || (window.EM && window.EM.capabilities) || { loopback: true, proBridge: true };
    if (!cap.loopback || !cap.proBridge) {
      psAvailable = false;
      injectToolbar();
      refresh();
      return false;
    }
    var ac = new AbortController();
    var tm = setTimeout(function () { ac.abort(); }, 1600);
    try {
      var r = await fetch(getBridgeBase() + '/health', { cache: 'no-store', credentials: 'omit', signal: ac.signal });
      clearTimeout(tm);
      if (!r.ok) { psAvailable = false; }
      else {
        var j = await r.json().catch(() => null);
        psAvailable = !!(j && j.ok && (j.photoshop2026 === true || (Array.isArray(j.capabilities) && j.capabilities.indexOf('open') >= 0)));
      }
    } catch (_) {
      clearTimeout(tm);
      psAvailable = false;
    }
    injectToolbar();
    refresh();
    return psAvailable;
  }

  // 顶栏调用显式传 dpi（始终透明 PNG）；面板调用不传参数，快照当前精度与背景。
  async function sendToPS(dpi) {
    var cap = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || (window.EM && window.EM.capabilities) || { loopback: true, proBridge: true };
    if (!cap.loopback || !cap.proBridge) {
      toast('网页扩展版不支持本机 Photoshop 桥，请点击「保存文件」直接浏览器下载');
      return null;
    }
    if (UI.request) return;
    var request = new AbortController();
    UI.request = request;
    try {
      var objs = picked(), box = unionBox(objs);
      var p = buildPlan(objs, box, renderOpts(dpi));
      if (!p) throw new Error('请先在画布选中要导出的对象');
      if (p.tooBig) throw new Error('超出 1.2 亿像素上限，请调低 DPI');
      var white = dpi == null && (S.fmt === 'jpeg' || (S.fmt === 'png' && S.bg === 'white'));
      syncPS(); refresh();
      toast('正在导出并在 Photoshop 中打开…');
      var el = flatten(await renderAt(p, objs, box), 'png', white ? 'white' : 'transparent');
      var dataUrl = el.toDataURL('image/png');
      if (!dataUrl.startsWith('data:image/png')) throw new Error('无法编码 PNG，请调低 DPI');
      var name = await baseName(objs);
      if (request.signal.aborted) return;
      var res;
      try {
        res = await fetch(getBridgeBase() + '/v1/open', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: request.signal,
          body: JSON.stringify({ name: name, dpi: p.dpi, width: el.width, height: el.height, dataUrl: dataUrl })
        });
      } catch (err) {
        if (request.signal.aborted) return;
        throw new Error('未连接到本地 Photoshop 助手，请先通过「带插件启动」打开软件后再试');
      }
      var body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) throw new Error(body.error || '本地 Photoshop 助手返回 HTTP ' + res.status);
      if (!request.signal.aborted) toast('已在 Photoshop 中打开（' + p.w + '×' + p.h + ' px，' + Math.round(p.dpi) + ' DPI）');
      return body;
    } catch (e) {
      if (!request.signal.aborted) toast('发送失败：' + (e.message || String(e)));
    } finally {
      if (UI.request === request) { UI.request = null; syncPS(); refresh(); }
    }
  }

  function ensurePanel() {
    if (UI.panelCtrl) return true;
    var ctrl = window.EMUI && EMUI.createPanel({
      id: 'hd-panel', title: '导出与 PS', width: 288, onClose: function () { exit(); }
    });
    if (!ctrl) return false;
    ctrl.panel.id = 'em-hd-panel';
    UI.panelCtrl = ctrl; UI.shadow = ctrl.shadow;
    var style = document.createElement('style');
    style.textContent = '[hidden]{display:none!important}.hd-row{display:flex;gap:4px;margin:0 0 6px;align-items:center}.hd-row button{flex:1;min-width:0;padding:0 3px;white-space:nowrap}.hd-row input{box-sizing:border-box;width:54px;min-width:0}.hd-read{font-size:12px;margin:3px 0 7px;white-space:nowrap}.hd-stat{font-size:11px;margin:4px 0 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.hd-stat[hidden]{display:none}';
    UI.shadow.appendChild(style);
    ctrl.body.innerHTML =
      '<div class="hd-row">' + ['300','600','1200','src'].map(d => '<button class="em-seg" data-dpi="'+d+'">'+(d==='src'?'原图':d)+'</button>').join('') +
      '<input aria-label="自定义 DPI" type="number" data-k="custom" min="24" max="2400" step="1"></div>' +
      '<div class="hd-row"><button class="em-seg" data-fmt="png" data-bg="transparent">PNG 透明</button>' +
      '<button class="em-seg" data-fmt="png" data-bg="white">PNG 白底</button><button class="em-seg" data-fmt="jpeg" data-bg="white">JPEG</button>' +
      '<button class="em-seg" data-fmt="svg">SVG 矢量</button></div><div data-k="px" class="hd-read"></div>' +
      '<div class="hd-row"><button class="em-btn em-btn-pri" data-k="go">保存文件</button><button class="em-btn" data-k="ps">送 PS 打开</button>' +
      '<button class="em-btn" data-k="copy">复制</button></div><div class="hd-stat" role="status" data-k="stat" hidden></div>';
    UI.shadow.querySelectorAll('[data-dpi],[data-fmt]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.dpi) {
          S.mode = b.dataset.dpi === 'src' ? 'src' : 'preset';
          if (S.mode === 'preset') S.dpi = +b.dataset.dpi;
        } else {
          S.fmt = b.dataset.fmt; if (b.dataset.bg) S.bg = b.dataset.bg;
        }
        setStat(''); refresh();
      });
    });
    control('custom').addEventListener('input', function (e) {
      if (!e.target.value || !e.target.validity.valid) return;
      S.mode = 'custom'; S.dpi = +e.target.value; refresh();
    });
    control('custom').addEventListener('change', refresh);
    control('go').addEventListener('click', () => exportNow());
    control('ps').addEventListener('click', () => sendToPS());
    control('copy').addEventListener('click', copyImage);
    return true;
  }

  function refresh() {
    if (!UI.shadow) return;
    var p = buildPlan(S.objs || [], S.bbox, S);
    if (S.mode === 'src' && !(p && p.srcDpi)) {
      S.mode = 'preset'; S.dpi = 300;
      p = buildPlan(S.objs || [], S.bbox, S);
    }
    var isSvg = S.fmt === 'svg';
    UI.shadow.querySelectorAll('[data-dpi],[data-fmt]').forEach(b => {
      var d = b.dataset, on;
      if (d.dpi) {
        on = !isSvg && (d.dpi === 'src' ? S.mode === 'src' : S.mode === 'preset' && +d.dpi === S.dpi);
        b.disabled = isSvg || (d.dpi === 'src' && !(p && p.srcDpi));
      } else on = d.fmt === S.fmt && (!d.bg || d.bg === S.bg);
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    });
    control('custom').disabled = isSvg;
    control('custom').value = Math.round(S.mode === 'src' && p ? p.srcDpi : S.dpi);
    var busy = S.busy || !!UI.request;
    control('go').disabled = busy || !p || (!isSvg && p.tooBig);
    var psBtn = control('ps');
    if (psBtn) {
      psBtn.hidden = (psAvailable === false);
      psBtn.disabled = busy || !p || p.tooBig;
    }
    control('copy').disabled = busy || !p || isSvg || p.tooBig;
    control('px').style.color = !isSvg && p && p.tooBig ? 'var(--em-danger,#b42318)' : '';
    control('px').textContent = !p ? '请先在画布选中要导出的对象' :
      isSvg ? p.mm.w.toFixed(1) + ' × ' + p.mm.h.toFixed(1) + ' mm · 矢量无损' :
      p.tooBig ? '超出 1.2 亿像素上限，请调低 DPI' :
      fmt(p.w) + ' × ' + fmt(p.h) + ' px · 约官方 ' + p.ratio.toFixed(1) + '×';
    markPS(control('ps'));
  }

  function setStat(text, isErr) {
    var el = control('stat');
    if (el) { el.textContent = el.title = text || ''; el.hidden = !text; el.style.color = isErr ? 'var(--em-danger)' : ''; }
  }
  function setBusy(b) {
    if (UI.panelCtrl) UI.panelCtrl.body.setAttribute('aria-busy', String(b));
    refresh();
  }
  function markPS(el) {
    if (!el) return;
    var busy = !!UI.request;
    if (el.getAttribute('aria-busy') === String(busy)) return;
    el.setAttribute('aria-busy', String(busy));
    el.style.opacity = busy ? '.55' : ''; el.style.pointerEvents = busy ? 'none' : '';
  }
  function syncPS() {
    document.querySelectorAll('[data-em-ps2026-btn]').forEach(markPS); markPS(control('ps'));
  }
  function isPluginToolbarBtn(el) {
    if (!el || !el.getAttribute) return false;
    return !!(el.getAttribute('data-em-toolbar-btn') || el.getAttribute('data-em-magic-btn') ||
      el.getAttribute('data-em-enhance-btn') || el.getAttribute('data-em-hdex-port-btn') ||
      el.getAttribute('data-em-ps2026-btn') || el.getAttribute('data-em-lineart-btn'));
  }
  function buildButton(sample, ps) {
    var img = document.createElement('img');
    img.setAttribute(ps ? 'data-em-ps2026-btn' : 'data-em-hdex-port-btn', '1');
    img.setAttribute('data-em-toolbar-btn','1'); img.className = sample.className;
    img.alt = ps ? 'Photoshop' : '高清导出';
    img.title = ps ? PS_TITLE : '高清导出与 PS 面板';
    img.src = ps ? ICON_URL : 'data:image/svg+xml,' + encodeURIComponent(ICON_SVG);
    img.style.cssText = 'cursor:pointer;border-radius:8px;transition:background .15s';
    img.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      if (ps) sendToPS(300); else toggle(img);
    });
    return img;
  }
  function injectToolbar() {
    var pg = (compat()?.page?.() || window.EM?.page?.() || 'editor2d');
    if (pg !== 'editor2d' && pg !== '2dStudio') {
      document.querySelectorAll('[data-em-hdex-port-btn],[data-em-ps2026-btn]').forEach(el => el.remove());
      return;
    }
    document.querySelectorAll('[class*=_buttonContainer_]').forEach(bar => {
      var nativeIcons = Array.from(bar.children).filter(el => !isPluginToolbarBtn(el) && String(el.className).includes('_left_img'));
      var exp = bar.querySelector('[data-em-hdex-port-btn]'), ps = bar.querySelector('[data-em-ps2026-btn]');
      if (nativeIcons.length < 2) { exp?.remove(); ps?.remove(); return; }
      var sample = nativeIcons[nativeIcons.length-1];
      if (!exp) { exp = buildButton(sample, false); bar.appendChild(exp); }
      if (psAvailable === true) {
        if (!ps) { ps = buildButton(sample, true); bar.appendChild(ps); }
        if (bar.lastElementChild !== ps || ps.previousElementSibling !== exp) { bar.appendChild(exp); bar.appendChild(ps); }
        markPS(ps);
      } else {
        if (ps) ps.remove();
        if (bar.lastElementChild !== exp) bar.appendChild(exp);
      }
      if (exp.dataset.active !== String(S.active)) {
        exp.dataset.active = String(S.active);
        exp.style.background = S.active ? '#eaf8ee' : '';
        exp.style.outline = S.active ? '1px solid #9adcae' : '';
        exp.style.outlineOffset = '-1px';
      }
    });
  }
  function syncSelection() {
    if (!S.active) return;
    S.objs = picked(); S.bbox = unionBox(S.objs); S.srcDpi = srcDpiOf(S.objs); refresh();
  }
  function bindCanvas(mc) {
    if (UI.bound === mc) return;
    SELECTION_EVENTS.forEach(ev => UI.bound?.off?.(ev, syncSelection));
    UI.bound = mc;
    SELECTION_EVENTS.forEach(ev => mc?.on?.(ev, syncSelection));
  }
  function enter(anchorEl) {
    if (S.active || !ensurePanel()) return;
    S.active = true;
    bindCanvas(host().mc); syncSelection(); UI.panelCtrl.open();
    if (anchorEl && window.EMUI && typeof EMUI.positionNear === 'function') EMUI.positionNear(UI.panelCtrl.panel, anchorEl);
    injectToolbar(); setStat(''); probePsBridge(); compat()?.actions?.render?.();
  }
  function exit() {
    if (!S.active) return;
    S.active = false; UI.panelCtrl?.close(); injectToolbar(); compat()?.actions?.render?.();
  }
  function toggle(anchorEl) { S.active ? exit() : enter(anchorEl); }
  function start() {
    if (!UI.offToolbar) UI.offToolbar = compat()?.watchToolbar?.(injectToolbar, { immediate: true });
    probePsBridge();
    if (!S.selTimer) S.selTimer = setInterval(function () {
      if (!S.active) return;
      bindCanvas(host().mc);
      var objs = picked(), box = unionBox(objs), old = S.bbox, srcDpi = srcDpiOf(objs);
      if (S.objs && objs.length === S.objs.length && objs.every((o,i) => o === S.objs[i]) &&
          ((!old && !box) || (old && box && old.left === box.left && old.top === box.top &&
           old.width === box.width && old.height === box.height)) && srcDpi === S.srcDpi) return;
      S.objs = objs; S.bbox = box; S.srcDpi = srcDpi; refresh();
    }, 500);
  }
  function stop() {
    exit();
    if (UI.offToolbar) { UI.offToolbar(); UI.offToolbar = null; }
    if (S.selTimer) { clearInterval(S.selTimer); S.selTimer = 0; }
    bindCanvas(null);
    if (UI.request) { UI.request.abort(); UI.request = null; syncPS(); }
    document.querySelectorAll('[data-em-hdex-port-btn],[data-em-ps2026-btn]').forEach(el => el.remove());
    UI.panelCtrl?.destroy(); UI.panelCtrl = UI.shadow = null;
    Host.mc = Host.ed = null; S.objs = S.bbox = null;
  }

  function renderOpts(dpi) {
    return dpi == null ? S : { mode: 'preset', dpi: dpi };
  }

  EM.hdexport = {
    version: VERSION,
    state: S,
    host: host,
    picked: picked,
    plan: function (dpi) {
      var objs = picked();
      return buildPlan(objs, unionBox(objs), renderOpts(dpi));
    },
    run: function (dpi, fmt) {
      if (!picked().length) return Promise.reject(new Error('未选中元素'));
      var opts = Object.assign({}, S);
      if (dpi != null) { opts.mode = 'preset'; opts.dpi = dpi; }
      if (fmt) opts.fmt = fmt;
      return exportNow(opts);
    },
    render: async function (dpi) {
      var objs = picked(), box = unionBox(objs);
      var p = buildPlan(objs, box, renderOpts(dpi));
      if (!p) throw new Error('未选中元素');
      if (p.tooBig) throw new Error('导出尺寸超出像素上限');
      var el = await renderAt(p, objs, box);
      return { w: el.width, h: el.height, dpi: p.dpi, url: el.toDataURL('image/png') };
    },
    sendToPS: sendToPS,
    isOpen: function () { return !!S.active; },
    open: enter,
    close: exit,
    toggle: toggle,
    stop: stop,
  };

  window.__EM_PS2026 = { version: VERSION, send: function (dpi) { return sendToPS(dpi || 300); }, stop: stop, dpi: 300 };

  EM.register({
    id: 'hd-export',
    name: '高清导出与 PS',
    desc: '按 300–1200 DPI 或原图无损导出 PNG/JPG/SVG，连本机 PS 桥可直发 Photoshop',
    defaultOn: true,
    start: start,
    stop: stop,
  });
})();
