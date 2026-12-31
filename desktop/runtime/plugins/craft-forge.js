/*!
 * eufyMake Studio - 3D 浮雕一键工坊 (craft-forge v4.0.0)
 * -------------------------------------------------------------------------
 * 极简三步一键浮雕：
 *   1. 选打印厚度（1.5mm / 2.5mm 推荐 / 3.5mm / 5.0mm + 细调滑杆）
 *   2. 选立体感（柔和 / 标准 / 强立体）
 *   3. 点「一键生成浮雕」—— 自动运行统一 v8.0 立体浮雕引擎（纯几何高度图，绝不改动原图色彩）；
 *      已生成过的图片点选其他厚度或立体感自动 ~1 秒秒切更新，无需重点。
 */
(function () {
  'use strict';
  const EM = window.EM;
  if (!EM || !EM.register) return;
  const PLUGIN_ID = 'craft-forge';
  const VERSION = '4.7.1';
  function getBridgeBase() {
    if (window.EM && typeof window.EM.getBridgeBase === 'function') return window.EM.getBridgeBase();
    return 'http://127.0.0.1:' + (Number(window.__EM_BRIDGE_PORT__) || 17820);
  }

  if (window.__EM_CRAFT_FORGE && typeof window.__EM_CRAFT_FORGE.stop === 'function') {
    try { window.__EM_CRAFT_FORGE.stop(); } catch (_) {}
  }

  const readLs = (k, def) => { try { const v = localStorage.getItem(k); return v === null ? def : v; } catch (_) { return def; } };
  const writeLs = (k, v) => { try { localStorage.setItem(k, String(v)); } catch (_) {} };

  const S = {
    open: false,
    busy: false,
    proReady: null,         // null | true | false
    sceneMode: 'portrait',  // 'portrait' (人物特化 v8.2) | 'stratified' (带背景突人 v8.5)
    thicknessMm: 2.5,       // 0.3 .. 5.0 mm
    reliefStrength: 75,     // 45 (柔和) | 75 (标准) | 100 (强立体)
    bgFlatten: true,        // 人物特化模式下：自动压平平坦背景
    stratBgFlat: false,     // 带背景突人模式下：false=背景浅雕+人物高凸，true=彻底压平背景只凸人物
    bevelPx: 8,             // 边缘柔顺倒角（内部默认）
    maxSide: 2400,
    lastGrayUrl: null,
    lastVarnishUrl: null,
    lastMeta: null,
  };

  const SHARED_COLOR_BACKUPS = window.__EM_CF_COLOR_BACKUPS || (window.__EM_CF_COLOR_BACKUPS = new Map());
  const SHARED_GEO_CACHE = window.__EM_CF_GEO_CACHE || (window.__EM_CF_GEO_CACHE = new Map());
  const SHARED_COLOR_MUTED = window.__EM_CF_COLOR_MUTED || (window.__EM_CF_COLOR_MUTED = new Set());
  const SHARED_KNOWN_CUST = window.__EM_CF_KNOWN_CUST || (window.__EM_CF_KNOWN_CUST = new Map());
  const H = {
    panel: null, shadow: null, host: null, offTimer: 0, craftObs: null, unsubToggle: null,
    guardCp: null, guardOrigSwitch: null, guardWrappedSwitch: null,
    guardEd: null, guardOrigEdSwitch: null, guardWrappedEdSwitch: null,
    boundMc: null, onMcRec: null,
    colorBackups: SHARED_COLOR_BACKUPS,
    geoCache: SHARED_GEO_CACHE,
    colorMuted: SHARED_COLOR_MUTED,
    knownCustom: SHARED_KNOWN_CUST,
  };
  const CRAFT_BTN_ATTR = 'data-em-craft-forge-entry';
  let started = false, epoch = 0, activeAbort = null;
  let autoApplyTimer = 0, queuedAutoApply = false;
  let lastTargetKey = null, statSticky = false;

  const compat = () => window.EM505 || window.__EM505__;
  const syncRail = () => { try { compat()?.actions?.render?.(); } catch (_) {} };
  const currentPage = () => compat()?.page?.() || EM?.page?.() || 'editor2d';
  const isHeightPage = () => currentPage() === 'height';
  const isSupportedPage = () => {
    const pg = currentPage();
    return pg === 'editor2d' || pg === '2dStudio' || pg === 'height';
  };
  const toast = (m) => { try { EM?.toast?.(m); } catch (_) {} };
  const hostCanvas = () => {
    const f = compat()?.find;
    return f?.fabric ? f.fabric() : (window.__emFabric || null);
  };
  const control = (id) => H.shadow && H.shadow.getElementById(id);

  function bridgeHeaders(extra) {
    const h = Object.assign({}, extra || {});
    const tk = (typeof window.__EM_BRIDGE_TOKEN__ === 'string' && window.__EM_BRIDGE_TOKEN__.trim()) || '';
    if (tk) h['X-CraftKit-Token'] = tk;
    return h;
  }

  async function probeProBridge() {
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 2200);
      const r = await fetch(getBridgeBase() + '/v1/vision/health', { cache: 'no-store', headers: bridgeHeaders(), signal: ac.signal });
      clearTimeout(t);
      const j = await r.json();
      S.proReady = !!(r.ok && j && j.ok);
    } catch (_) {
      S.proReady = false;
    }
    if (H.panel) H.panel.setBadge(S.proReady ? 'RTX 就绪' : '需 Pro 引擎', S.proReady ? 'ok' : 'warn');
    paint();
    return S.proReady;
  }

  function strengthLabel(rs) {
    if (rs <= 55) return '柔和';
    if (rs >= 90) return '强立体';
    return '标准';
  }
  function sceneModeLabel(sm) {
    return sm === 'stratified' ? '带背景突人' : '纯人物特化';
  }
  function effectiveBgFlatten() {
    return S.sceneMode === 'stratified' ? S.stratBgFlat : S.bgFlatten;
  }

  function friendlyStage(raw) {
    const s = String(raw || '');
    if (!s) return '正在生成 3D 浮雕…';
    if (/抠图|主体|前景|birefnet|mask|matting/i.test(s)) return '正在识别主体轮廓…';
    if (/深度|depth|da2|normal|法线|几何|特征|extract/i.test(s)) return '正在构建 3D 立体形体…';
    if (/脸|face|五官/i.test(s)) return '正在精雕面部细节…';
    if (/泊松|poisson|重解|solve|雕塑|求解|曲面|高度/i.test(s)) return '正在雕琢浮雕曲面…';
    if (/缓存|cache/i.test(s)) return '正在快速更新浮雕…';
    if (/完成|done/i.test(s)) return '即将完成…';
    const cleaned = s.replace(/Float32|Stage\s*[AB]|DA2[-\w]*|DepthPro|StableNormal|BiRefNet|SlopeCap|Poisson/gi, '').trim();
    return cleaned || '正在生成 3D 浮雕…';
  }

  function activeImage() {
    const mc = hostCanvas();
    if (!mc) return null;
    let o = mc.getActiveObject && mc.getActiveObject();
    if (o && o.type === 'activeSelection' && typeof o.getObjects === 'function') {
      const imgs = o.getObjects().filter(x => x && x.type === 'image' && !x._isCfVarnish);
      o = imgs.length === 1 ? imgs[0] : null;
    }
    if (o && o._isCfVarnish && o._cfParentId) {
      const parent = (mc.getObjects() || []).find(x => x && x.id === o._cfParentId);
      if (parent) return parent;
    }
    return (o && o.type === 'image' && o.id !== 'workspace' && !/^workspace\d+-/.test(o.id || '')) ? o : null;
  }

  function findImageById(id) {
    const mc = hostCanvas();
    if (!mc || !id) return null;
    return (mc.getObjects() || []).find(o => o && o.id === id) || null;
  }

  function findVarnishLayerFor(parentImg) {
    const mc = hostCanvas();
    if (!mc || !parentImg) return null;
    return (mc.getObjects() || []).find(o => o && o._isCfVarnish && o._cfParentId === parentImg.id) || null;
  }

  // U01: 按图像真实内容版本生成签名（含像素尺寸、裁剪、src 摘要与 _cacheHash），防止擦除/裁边/超清后误复用旧几何
  function computeImageContentSig(img) {
    if (!img) return '';
    try {
      const el = img._originalElement || img._element;
      const src = String((el && (el.currentSrc || el.src)) || (typeof img.getSrc === 'function' ? img.getSrc() : '') || '');
      const w = img.pixelWidth || (el && (el.naturalWidth || el.width)) || img.width || 0;
      const h = img.pixelHeight || (el && (el.naturalHeight || el.height)) || img.height || 0;
      const cx = Math.round(img.cropX || 0), cy = Math.round(img.cropY || 0);
      const cw = Math.round(img.width || 0), ch = Math.round(img.height || 0);
      const hash = String(img._cacheHash || '');
      const mid = src.length > 160 ? src.slice((src.length >> 1) - 16, (src.length >> 1) + 16) : '';
      return `${w}x${h}:${cx},${cy},${cw}x${ch}:${src.length}:${src.slice(0, 48)}:${mid}:${src.slice(-32)}:${hash}`;
    } catch (_) {
      return '';
    }
  }

  function computeVisualThumbSig(el) {
    // P1-09 (F23): 完整 8-bit RGBA 摘要 + 原始像素尺寸，杜绝低 4 位颜色碰撞或忽略 Alpha 导致错图复用！
    try {
      if (!el) return '';
      const nw = el.naturalWidth || el.width || 0;
      const nh = el.naturalHeight || el.height || 0;
      const cv = document.createElement('canvas');
      cv.width = 16; cv.height = 16;
      const cx = cv.getContext('2d', { willReadFrequently: true });
      cx.clearRect(0, 0, 16, 16);
      cx.drawImage(el, 0, 0, 16, 16);
      const d = cx.getImageData(0, 0, 16, 16).data;
      let out = `${nw}x${nh}:`;
      for (let i = 0; i < d.length; i += 4) {
        out += d[i].toString(16).padStart(2, '0')
          + d[i + 1].toString(16).padStart(2, '0')
          + d[i + 2].toString(16).padStart(2, '0')
          + d[i + 3].toString(16).padStart(2, '0');
      }
      cv.width = 0; cv.height = 0;
      return out;
    } catch (_) {
      return '';
    }
  }

  function getCachedGeoForCurrent() {
    const img = activeImage();
    if (img && H.geoCache.has(img.id)) {
      const entry = H.geoCache.get(img.id);
      const curSig = computeImageContentSig(img);
      if (entry && entry.geoKey && entry.v === 4 && entry.imgSig && curSig && entry.imgSig === curSig) {
        return entry;
      }
      // 源图已被擦除/裁剪/增强，自动失效旧几何缓存
      if (entry && entry.imgSig && curSig && entry.imgSig !== curSig) H.geoCache.delete(img.id);
    }
    if (isHeightPage() && window.__EM_CF_LAST_GEO && window.__EM_CF_LAST_GEO.geoKey && window.__EM_CF_LAST_GEO.v === 4) {
      const lg = window.__EM_CF_LAST_GEO;
      if (img) {
        const curSig = computeImageContentSig(img);
        if (lg.imgSig && curSig && lg.imgSig === curSig) return lg;
      } else {
        const mhCanvas = window.__EM_MH && window.__EM_MH.host ? window.__EM_MH.host.colorCanvas : null;
        const curColorSig = computeVisualThumbSig(mhCanvas);
        if (lg.colorSig && curColorSig && lg.colorSig === curColorSig) return lg;
      }
    }
    return null;
  }

  function loadImg(url) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('图片读取失败'));
      try { im.crossOrigin = 'anonymous'; } catch (_) {}
      im.src = url;
    });
  }

  async function readFullSourceDataUrl(img) {
    // 若已做过自动护色，永远从原始彩图备份读取，避免重复叠加变暗
    const backup = img && H.colorBackups.get(img.id);
    if (backup && backup.dataUrl) {
      return { dataUrl: backup.dataUrl, w: backup.w, h: backup.h, origW: backup.w, origH: backup.h };
    }
    let origSrc = null;
    if (typeof img.getOriginalSrc === 'function') {
      try { origSrc = await img.getOriginalSrc(); } catch (_) {}
    }
    let bestEl = null;
    if (typeof origSrc === 'string' && origSrc) {
      try { bestEl = await loadImg(origSrc); } catch (_) {}
    }
    const cands = [bestEl, img._element, img._dsBaseElement, img._originalElement];
    let pick = null;
    for (const el of cands) {
      if (!el) continue;
      const w = el.naturalWidth || el.width || 0, h = el.naturalHeight || el.height || 0;
      if (w > 0 && h > 0 && (!pick || w * h > pick.w * pick.h)) pick = { el, w, h };
    }
    if (!pick) throw new Error('无法读取选中图片的像素');
    const cap = Math.min(1, 3072 / Math.max(pick.w, pick.h));
    const sw = Math.max(64, Math.round(pick.w * cap));
    const sh = Math.max(64, Math.round(pick.h * cap));
    const cv = document.createElement('canvas');
    cv.width = sw; cv.height = sh;
    try {
      const ctx = cv.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(pick.el, 0, 0, sw, sh);
      return { dataUrl: cv.toDataURL('image/png'), w: sw, h: sh, origW: pick.w, origH: pick.h };
    } finally {
      cv.width = cv.height = 0;
    }
  }

  function setProg(pct, text) {
    const wrap = control('cf-prog-wrap'), fill = control('cf-prog-fill'), txt = control('cf-prog-txt');
    if (!wrap) return;
    if (pct == null) { wrap.hidden = true; return; }
    wrap.hidden = false;
    if (fill) fill.style.width = Math.max(4, Math.min(100, Math.round(pct))) + '%';
    if (txt && text) txt.textContent = text;
  }

  function setStat(msg, isErr) {
    statSticky = !!msg;
    const el = control('cf-stat');
    if (!el) return;
    el.textContent = el.title = msg || '';
    el.style.color = isErr ? 'var(--em-danger,#e5484d)' : '';
  }

  /* ---- 写入 Studio 自定义浮雕通道 ---- */
  async function applyToStudioCustomize(img, grayDataUrl, thicknessMm) {
    const mc = hostCanvas();
    const ed = mc && mc.editor;
    if (!ed) throw new Error('未找到画布编辑器');
    const thick = Math.max(0.3, Math.min(5.0, Number(thicknessMm) || 2.5));
    const objId = img.id;
    const cp = ed.pluginMap && ed.pluginMap.CraftPlugin;

    try {
      mc.discardActiveObject();
      mc.fire && mc.fire('selection:cleared', {});
      mc.requestRenderAll();
    } catch (_) {}

    let res = null;
    const payload = {
      objId,
      targetMode: 'customize',
      isSingle: true,
      grayBase64: grayDataUrl,
      isReLoad: true,
      paramOverrides: { thickness: thick },
    };
    if (typeof ed.switchCraftMode === 'function') res = await ed.switchCraftMode(payload);
    else if (cp && typeof cp.switchCraftMode === 'function') res = await cp.switchCraftMode(payload);

    if (!res || !res.success) {
      throw new Error((res && res.reason) ? ('写入浮雕失败：' + res.reason) : '切换浮雕模式失败');
    }

    await new Promise(r => setTimeout(r, 40));
    const finalId = res.newObjId || objId;
    try {
      const obj = (mc.getObjects() || []).find(o => o && o.id === finalId);
      if (obj) {
        if (Math.abs((obj.thickness || 0) - thick) > 0.01) obj.set({ thickness: thick });
        obj._emCfOrigin = { grayHash: obj._cacheGrayHash || '', ts: Date.now() };
        H.knownCustom.set(obj.id, { grayHash: obj._cacheGrayHash || '', ts: Date.now() });
        mc.discardActiveObject();
        mc.requestRenderAll();
        await new Promise(r => requestAnimationFrame(r));
        mc.setActiveObject(obj);
        mc.fire && mc.fire('selection:created', { selected: [obj], target: obj });
        mc.fire && mc.fire('object:modified', { target: obj });
        cp && typeof cp._notifyStateChange === 'function' && cp._notifyStateChange(obj.id, 'customize');
        mc.requestRenderAll();
      }
    } catch (_) {}
    if (finalId !== objId) {
      if (H.geoCache.has(objId)) { H.geoCache.set(finalId, H.geoCache.get(objId)); H.geoCache.delete(objId); }
      if (H.colorBackups.has(objId)) { H.colorBackups.set(finalId, H.colorBackups.get(objId)); H.colorBackups.delete(objId); }
      if (H.colorMuted.has(objId)) { H.colorMuted.add(finalId); H.colorMuted.delete(objId); }
    }
    installCraftSwitchGuard();
    return { ...res, finalId };
  }

  /* ---- 宿主 5.2.4 自定义纹理切官方浮雕回滚守卫 ----
     背景：Studio 2d-editor 在用户点击「浮雕纹理」时，会先立刻把 Fabric 对象的
     _isCustomizeTexture 置为 false，再弹扣积分确认窗或调用 switchCraftMode('relief')；
     一旦用户取消弹窗或官方浮雕云端任务失败/超时，宿主 fallback gZ() 看到
     textureType === 'pattern' && !_isCustomizeTexture，就会把界面误跳成「图案纹理」
     （但高度图仍是原自定义浮雕）。这里做无侵入守卫：
       - 切去官方模式【成功】时：清空本插件 geoCache 与标记，彻底交回官方；
       - 切去官方模式【失败/取消】时：立刻恢复 _isCustomizeTexture = true，防止误跳图案纹理。 */
  function hasOpenHostDialog() {
    try {
      const nodes = document.querySelectorAll('.MuiDialog-root,.MuiModal-root,[role="dialog"],[class*="_dialogOverlay_"],[class*="_modalOverlay_"]');
      for (const el of nodes) {
        if (!el || /^em-/.test(el.id || '')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 120 && r.height > 80) return true;
      }
    } catch (_) {}
    return false;
  }

  function recordKnownCustomObjects() {
    try {
      const mc = hostCanvas();
      if (!mc || !mc.getObjects) return;
      for (const o of mc.getObjects()) {
        if (!o || o.type !== 'image' || !o.id) continue;
        if (o.textureType === 'pattern' && o._isCustomizeTexture && !o._isBrushstroke) {
          H.knownCustom.set(o.id, { grayHash: o._cacheGrayHash || '', ts: Date.now() });
        } else if (o.textureType && o.textureType !== 'pattern') {
          H.knownCustom.delete(o.id);
        }
      }
    } catch (_) {}
  }

  function reconcileWipedCustomize() {
    if (!started) return;
    recordKnownCustomObjects();
    if (hasOpenHostDialog()) return;
    try {
      const mc = hostCanvas();
      const cp = mc && mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.CraftPlugin;
      if (!mc || !cp) return;
      const objs = mc.getObjects ? mc.getObjects() : [];
      for (const o of objs) {
        if (!o || o.type !== 'image' || !o.id) continue;
        if (o.textureType !== 'pattern' || o._isCustomizeTexture || o._isBrushstroke || o._isLoading) continue;
        if (cp._activeTasks && cp._activeTasks.has(o.id)) continue;
        if (cp._pendingSwitchObjIds && cp._pendingSwitchObjIds.has(o.id)) continue;
        const known = H.knownCustom.get(o.id) || o._emCfOrigin;
        if (!known) continue;
        // 仅当灰度图 hash 仍与原自定义高度图一致时恢复（若用户真的切去了「图案纹理」并生成了新灰度图，则不干预）
        if (known.grayHash && o._cacheGrayHash && o._cacheGrayHash !== known.grayHash) {
          H.knownCustom.delete(o.id);
          continue;
        }
        o._isCustomizeTexture = true;
        if (typeof cp._notifyStateChange === 'function') cp._notifyStateChange(o.id, 'customize');
      }
    } catch (_) {}
  }

  function makeSwitchGuardWrapper(cp, origFn, bindTarget) {
    const wrapped = async function (payload) {
      const objId = payload && payload.objId;
      const targetMode = payload && payload.targetMode;
      let wasCust = false, origGrayHash = '';
      try {
        const d = (typeof cp._findFabricObj === 'function' ? cp._findFabricObj(objId) : findImageById(objId));
        const known = (objId && H.knownCustom.get(objId)) || (d && d._emCfOrigin) || null;
        if (d) {
          origGrayHash = (known && known.grayHash) || d._cacheGrayHash || '';
          wasCust = !!(
            d._isCustomizeTexture ||
            (known && d.textureType === 'pattern' && (!known.grayHash || !d._cacheGrayHash || d._cacheGrayHash === known.grayHash))
          );
        }
      } catch (_) {}

      const restoreIfWiped = () => {
        if (!targetMode || targetMode === 'customize' || !wasCust) return;
        try {
          const cur = typeof cp._findFabricObj === 'function' ? cp._findFabricObj(objId) : findImageById(objId);
          if (cur && cur.textureType === 'pattern' && !cur._isCustomizeTexture && (!origGrayHash || !cur._cacheGrayHash || cur._cacheGrayHash === origGrayHash)) {
            cur._isCustomizeTexture = true;
            if (typeof cp._notifyStateChange === 'function') cp._notifyStateChange(objId, 'customize');
          }
        } catch (_) {}
      };

      let res;
      try {
        res = await origFn.call(bindTarget || this, payload);
      } catch (err) {
        restoreIfWiped();
        throw err;
      }

      try {
        if (targetMode && targetMode !== 'customize') {
          if (res && res.success) {
            H.geoCache.delete(objId);
            H.knownCustom.delete(objId);
            if (res.newObjId) { H.geoCache.delete(res.newObjId); H.knownCustom.delete(res.newObjId); }
            const cur = typeof cp._findFabricObj === 'function' ? cp._findFabricObj(res.newObjId || objId) : findImageById(res.newObjId || objId);
            if (cur) cur._emCfOrigin = null;
          } else {
            restoreIfWiped();
          }
        } else if (targetMode === 'customize' && res && res.success) {
          const nid = res.newObjId || objId;
          const cur = typeof cp._findFabricObj === 'function' ? cp._findFabricObj(nid) : findImageById(nid);
          if (cur) H.knownCustom.set(cur.id, { grayHash: cur._cacheGrayHash || '', ts: Date.now() });
        }
      } catch (_) {}
      return res;
    };
    wrapped.__emCfSwitchGuard = true;
    return wrapped;
  }

  function installCraftSwitchGuard() {
    try {
      const mc = hostCanvas();
      const ed = mc && mc.editor;
      const cp = ed && ed.pluginMap && ed.pluginMap.CraftPlugin;
      if (mc && mc !== H.boundMc && typeof mc.on === 'function') {
        if (H.boundMc && H.onMcRec && typeof H.boundMc.off === 'function') {
          try {
            H.boundMc.off('selection:created', H.onMcRec);
            H.boundMc.off('selection:updated', H.onMcRec);
            H.boundMc.off('object:modified', H.onMcRec);
          } catch (_) {}
        }
        H.onMcRec = () => recordKnownCustomObjects();
        H.boundMc = mc;
        mc.on('selection:created', H.onMcRec);
        mc.on('selection:updated', H.onMcRec);
        mc.on('object:modified', H.onMcRec);
      }
      if (!cp || typeof cp.switchCraftMode !== 'function') return;
      const cpOk = H.guardCp === cp && cp.switchCraftMode === H.guardWrappedSwitch;
      const edOk = !ed || typeof ed.switchCraftMode !== 'function' || (H.guardEd === ed && ed.switchCraftMode === H.guardWrappedEdSwitch);
      if (cpOk && edOk) return;
      uninstallCraftSwitchGuard();
      if (!cp.switchCraftMode.__emCfSwitchGuard) {
        const origCp = cp.switchCraftMode;
        const wrappedCp = makeSwitchGuardWrapper(cp, origCp, cp);
        cp.switchCraftMode = wrappedCp;
        H.guardCp = cp;
        H.guardOrigSwitch = origCp;
        H.guardWrappedSwitch = wrappedCp;
      }
      if (ed && typeof ed.switchCraftMode === 'function' && !ed.switchCraftMode.__emCfSwitchGuard) {
        const origEd = ed.switchCraftMode;
        const wrappedEd = makeSwitchGuardWrapper(cp, origEd, ed);
        ed.switchCraftMode = wrappedEd;
        H.guardEd = ed;
        H.guardOrigEdSwitch = origEd;
        H.guardWrappedEdSwitch = wrappedEd;
      }
    } catch (_) {}
  }

  function uninstallCraftSwitchGuard() {
    try {
      if (H.guardCp && H.guardOrigSwitch && H.guardCp.switchCraftMode === H.guardWrappedSwitch) {
        H.guardCp.switchCraftMode = H.guardOrigSwitch;
      }
      if (H.guardEd && H.guardOrigEdSwitch && H.guardEd.switchCraftMode === H.guardWrappedEdSwitch) {
        H.guardEd.switchCraftMode = H.guardOrigEdSwitch;
      }
      if (H.boundMc && H.onMcRec && typeof H.boundMc.off === 'function') {
        H.boundMc.off('selection:created', H.onMcRec);
        H.boundMc.off('selection:updated', H.onMcRec);
        H.boundMc.off('object:modified', H.onMcRec);
      }
    } catch (_) {}
    H.guardCp = H.guardOrigSwitch = H.guardWrappedSwitch = null;
    H.guardEd = H.guardOrigEdSwitch = H.guardWrappedEdSwitch = null;
    H.boundMc = H.onMcRec = null;
  }

  function replaceImgSrc(img, dataUrl) {
    if (!img || typeof img.setSrc !== 'function') return Promise.reject(new Error('对象不支持更新彩图'));
    if (img.setSrc.length < 2) return Promise.resolve(img.setSrc(dataUrl));
    return new Promise((resolve, reject) => {
      try {
        const r = img.setSrc(dataUrl, (_im, failed) => failed ? reject(new Error('彩图更新失败')) : resolve());
        if (r && typeof r.then === 'function') r.then(resolve, reject);
      } catch (e) { reject(e); }
    });
  }

  async function readObjectGrayUrl(img) {
    if (img && typeof img.getGrayscale === 'function') {
      try {
        const g = await img.getGrayscale();
        if (typeof g === 'string' && g.startsWith('data:')) return g;
      } catch (_) {}
    }
    if (img && typeof img.getGrayscaleSrc === 'function') {
      try {
        const g = await img.getGrayscaleSrc();
        if (typeof g === 'string' && g.startsWith('data:')) return g;
      } catch (_) {}
    }
    return S.lastGrayUrl || null;
  }

  function readPhysMm(img) {
    if (!img) return null;
    try {
      const mc = hostCanvas();
      const dpi = (mc && mc.editor && typeof mc.editor.getCanvasDpi === 'function' && mc.editor.getCanvasDpi()) || 50;
      const w = (img.width || 0) * Math.abs(img.scaleX || 1);
      const h = (img.height || 0) * Math.abs(img.scaleY || 1);
      if (w > 4 && h > 4 && dpi > 10 && dpi < 600) {
        return {
          physW: Math.max(10, +((w * 25.4) / dpi).toFixed(1)),
          physH: Math.max(10, +((h * 25.4) / dpi).toFixed(1)),
        };
      }
    } catch (_) {}
    return null;
  }

  /* ---- 陡坡护色已按用户反馈停用（绝不改动原图色彩） ---- */
  function shouldAutoProtectColor() {
    return false;
  }

  async function applySlopeColorInternal(img, grayUrl, thicknessMm, pctOverride, preBackup) {
    const mc = hostCanvas();
    if (!mc || !img || !grayUrl) return { applied: false };
    const pct = Math.max(8, Math.min(50, Math.round(pctOverride != null ? pctOverride : S.slopeColorPct)));
    const strength = pct / 100;

    let backup = H.colorBackups.get(img.id);
    if (!backup) {
      if (preBackup && preBackup.dataUrl) {
        backup = { dataUrl: preBackup.dataUrl, w: preBackup.w, h: preBackup.h };
      } else {
        const raw = await readFullSourceDataUrl(img);
        backup = { dataUrl: raw.dataUrl, w: raw.w, h: raw.h };
      }
      H.colorBackups.set(img.id, backup);
    }

    const [cIm, gIm] = await Promise.all([loadImg(backup.dataUrl), loadImg(grayUrl)]);
    const cap = Math.min(1, 2600 / Math.max(cIm.naturalWidth, cIm.naturalHeight));
    const w = Math.max(32, Math.round(cIm.naturalWidth * cap));
    const h = Math.max(32, Math.round(cIm.naturalHeight * cap));

    const cCv = document.createElement('canvas'); cCv.width = w; cCv.height = h;
    const cCtx = cCv.getContext('2d', { willReadFrequently: true });
    cCtx.drawImage(cIm, 0, 0, w, h);
    const cId = cCtx.getImageData(0, 0, w, h);
    const cd = cId.data;

    const lowScale = Math.min(1, 480 / Math.max(w, h));
    const sw = Math.max(32, Math.round(w * lowScale));
    const sh = Math.max(32, Math.round(h * lowScale));
    const gCv = document.createElement('canvas'); gCv.width = sw; gCv.height = sh;
    const gCtx = gCv.getContext('2d', { willReadFrequently: true });
    gCtx.imageSmoothingEnabled = true;
    gCtx.imageSmoothingQuality = 'high';
    gCtx.drawImage(gIm, 0, 0, sw, sh);
    const gd = gCtx.getImageData(0, 0, sw, sh).data;

    const pm = readPhysMm(img) || { physW: 70, physH: 70 * (h / w) };
    const thickMm = Math.max(0.3, Math.min(5.0, Number(thicknessMm || img.thickness || S.thicknessMm || 2.5)));
    const pxMmLow = Math.max(0.02, pm.physW / sw);
    const zScaleLow = (thickMm / 255.0) / pxMmLow;

    const boxBlur1D = (src, dst, bw, bh, rad, horiz) => {
      const win = 2 * rad + 1;
      if (horiz) {
        for (let y = 0; y < bh; y++) {
          const row = y * bw;
          let acc = 0;
          for (let k = -rad; k <= rad; k++) acc += src[row + Math.max(0, Math.min(bw - 1, k))];
          for (let x = 0; x < bw; x++) {
            dst[row + x] = acc / win;
            const xAdd = Math.min(bw - 1, x + rad + 1);
            const xSub = Math.max(0, x - rad);
            acc += src[row + xAdd] - src[row + xSub];
          }
        }
      } else {
        for (let x = 0; x < bw; x++) {
          let acc = 0;
          for (let k = -rad; k <= rad; k++) acc += src[Math.max(0, Math.min(bh - 1, k)) * bw + x];
          for (let y = 0; y < bh; y++) {
            dst[y * bw + x] = acc / win;
            const yAdd = Math.min(bh - 1, y + rad + 1);
            const ySub = Math.max(0, y - rad);
            acc += src[yAdd * bw + x] - src[ySub * bw + x];
          }
        }
      }
    };

    const gBufA = new Float32Array(sw * sh);
    const gBufB = new Float32Array(sw * sh);
    for (let i = 0; i < sw * sh; i++) gBufA[i] = gd[i * 4];
    for (let pass = 0; pass < 2; pass++) {
      boxBlur1D(gBufA, gBufB, sw, sh, 1, true);
      boxBlur1D(gBufB, gBufA, sw, sh, 1, false);
    }

    const wLowA = new Float32Array(sw * sh);
    const wLowB = new Float32Array(sw * sh);
    const RAD2DEG = 180 / Math.PI;
    for (let y = 0; y < sh; y++) {
      const ym = y > 0 ? y - 1 : 0, yp = y < sh - 1 ? y + 1 : sh - 1;
      for (let x = 0; x < sw; x++) {
        const xm = x > 0 ? x - 1 : 0, xp = x < sw - 1 ? x + 1 : sw - 1;
        const gx = 0.5 * (gBufA[y * sw + xp] - gBufA[y * sw + xm]) * zScaleLow;
        const gy = 0.5 * (gBufA[yp * sw + x] - gBufA[ym * sw + x]) * zScaleLow;
        const deg = Math.atan(Math.hypot(gx, gy)) * RAD2DEG;
        if (deg <= 9.0) continue;
        const u = Math.max(0, Math.min(1, (deg - 9.0) / 21.0));
        wLowA[y * sw + x] = u * u * (3 - 2 * u);
      }
    }
    boxBlur1D(wLowA, wLowB, sw, sh, 1, true);
    boxBlur1D(wLowB, wLowA, sw, sh, 1, false);

    let boostedPx = 0, totalOpaque = 0;
    const sxRatio = sw / w, syRatio = sh / h;
    for (let y = 0; y < h; y++) {
      const fy = Math.max(0, Math.min(sh - 1.0001, (y + 0.5) * syRatio - 0.5));
      const y0 = fy | 0, y1 = y0 < sh - 1 ? y0 + 1 : y0;
      const wy = fy - y0;
      const r0 = y0 * sw, r1 = y1 * sw;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const o = (row + x) * 4;
        if (cd[o + 3] < 24) continue;
        totalOpaque++;
        const fx = Math.max(0, Math.min(sw - 1.0001, (x + 0.5) * sxRatio - 0.5));
        const x0 = fx | 0, x1 = x0 < sw - 1 ? x0 + 1 : x0;
        const wx = fx - x0;
        const wTop = wLowA[r0 + x0] * (1 - wx) + wLowA[r0 + x1] * wx;
        const wBot = wLowA[r1 + x0] * (1 - wx) + wLowA[r1 + x1] * wx;
        const swVal = (wTop * (1 - wy) + wBot * wy) * strength;
        if (swVal <= 0.004) continue;
        boostedPx++;

        const r = cd[o], g = cd[o + 1], b = cd[o + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        const darkT = Math.max(0, Math.min(1, (130 - luma) / 105));
        const darkMul = 1 - swVal * (0.62 + 0.34 * darkT);
        const satMul = 1 + swVal * (0.95 - 0.25 * darkT);
        const nr = (luma + (r - luma) * satMul) * darkMul;
        const ng = (luma + (g - luma) * satMul) * darkMul;
        const nb = (luma + (b - luma) * satMul) * darkMul;
        cd[o] = nr < 0 ? 0 : (nr > 255 ? 255 : Math.round(nr));
        cd[o + 1] = ng < 0 ? 0 : (ng > 255 ? 255 : Math.round(ng));
        cd[o + 2] = nb < 0 ? 0 : (nb > 255 ? 255 : Math.round(nb));
      }
    }
    if (!boostedPx) {
      H.colorBackups.delete(img.id);
      return { applied: false };
    }
    cCtx.putImageData(cId, 0, 0);
    const outUrl = cCv.toDataURL('image/png');

    const keepGeom = {
      left: img.left, top: img.top, width: img.width, height: img.height,
      scaleX: img.scaleX, scaleY: img.scaleY, angle: img.angle || 0,
      thickness: img.thickness, textureType: img.textureType, _isCustomizeTexture: img._isCustomizeTexture,
    };
    img._skipDownsample = true;
    await replaceImgSrc(img, outUrl);
    img._dsBaseElement = img._element; img._originalElement = img._element;
    img.set({
      left: keepGeom.left, top: keepGeom.top,
      scaleX: keepGeom.scaleX * (keepGeom.width / (img.width || keepGeom.width)),
      scaleY: keepGeom.scaleY * (keepGeom.height / (img.height || keepGeom.height)),
      angle: keepGeom.angle, thickness: keepGeom.thickness,
      textureType: keepGeom.textureType, _isCustomizeTexture: keepGeom._isCustomizeTexture,
      dirty: true,
    });
    img.setCoords();
    mc.fire && mc.fire('object:modified', { target: img });
    try {
      const cp = mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.CraftPlugin;
      cp && typeof cp._notifyStateChange === 'function' && cp._notifyStateChange(img.id, 'customize');
    } catch (_) {}
    mc.requestRenderAll();
    const cov = totalOpaque ? Math.round((boostedPx * 100) / totalOpaque) : 0;
    return { applied: true, cov, pct };
  }

  async function restoreOrigColorInternal(img) {
    const mc = hostCanvas();
    if (!mc || !img) return false;
    const backup = H.colorBackups.get(img.id);
    if (!backup) return false;
    const keepGeom = {
      left: img.left, top: img.top, width: img.width, height: img.height,
      scaleX: img.scaleX, scaleY: img.scaleY, angle: img.angle || 0,
      thickness: img.thickness, textureType: img.textureType, _isCustomizeTexture: img._isCustomizeTexture,
    };
    img._skipDownsample = true;
    await replaceImgSrc(img, backup.dataUrl);
    img._dsBaseElement = img._element; img._originalElement = img._element;
    img.set({
      left: keepGeom.left, top: keepGeom.top,
      scaleX: keepGeom.scaleX * (keepGeom.width / (img.width || keepGeom.width)),
      scaleY: keepGeom.scaleY * (keepGeom.height / (img.height || keepGeom.height)),
      angle: keepGeom.angle, thickness: keepGeom.thickness,
      textureType: keepGeom.textureType, _isCustomizeTexture: keepGeom._isCustomizeTexture,
      dirty: true,
    });
    img.setCoords();
    H.colorBackups.delete(img.id);
    mc.fire && mc.fire('object:modified', { target: img });
    try {
      const cp = mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.CraftPlugin;
      cp && typeof cp._notifyStateChange === 'function' && cp._notifyStateChange(img.id, 'customize');
    } catch (_) {}
    mc.requestRenderAll();
    return true;
  }

  async function applySlopeColorBoost() {
    if (!started || S.busy) return;
    const img = activeImage();
    if (!img) { toast('请先在画布选中一张图片'); return; }
    S.busy = true; paint(); setStat('正在应用自动护色…');
    try {
      const grayUrl = await readObjectGrayUrl(img);
      if (!grayUrl) throw new Error('请先生成浮雕');
      H.colorMuted.delete(img.id);
      const r = await applySlopeColorInternal(img, grayUrl, img.thickness || S.thicknessMm);
      if (r.applied) {
        setStat('已开启护色防发灰');
        toast('已应用防发灰护色');
      } else {
        setStat('当前浮雕坡度较平缓，无需护色');
      }
    } catch (e) {
      const m = '护色失败：' + (e.message || String(e));
      setStat(m, true); toast(m);
    } finally {
      S.busy = false; paint();
    }
  }

  async function restoreOrigColor(opts = {}) {
    if (!started || S.busy) return;
    const img = activeImage();
    if (!img) { toast('请先选中图片'); return; }
    if (!H.colorBackups.has(img.id)) { toast('当前已是原始颜色'); return; }
    S.busy = true; paint();
    try {
      const ok = await restoreOrigColorInternal(img);
      if (ok) {
        if (opts.byUser !== false) H.colorMuted.add(img.id);
        setStat('已还原原始颜色');
        toast('已还原原始颜色');
      }
    } catch (e) {
      setStat('还原失败：' + (e.message || String(e)), true);
    } finally {
      S.busy = false; paint();
    }
  }

  /* ---- 局部光油层（一键开关） ---- */
  function spawnVarnishLayer(mc, baseImg, maskUrl, w, h, label) {
    return new Promise((resolve) => {
      const prev = findVarnishLayerFor(baseImg);
      if (prev) { try { mc.remove(prev); } catch (_) {} }
      const Ctor = baseImg.constructor;
      const centerPt = baseImg.getCenterPoint ? baseImg.getCenterPoint() : { x: baseImg.left, y: baseImg.top };
      const dispW = (baseImg.width || w) * Math.abs(baseImg.scaleX || 1);
      const dispH = (baseImg.height || h) * Math.abs(baseImg.scaleY || 1);
      const done = (vObj) => {
        if (!vObj) return resolve(null);
        const vid = 'cf_varnish_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
        vObj._skipDownsample = true;
        vObj._isCfVarnish = true;
        vObj._cfParentId = baseImg.id;
        vObj.set({
          id: vid,
          name: '局部光油 · ' + (label || '智能亮面'),
          _layerName: '局部光油 · ' + (label || '智能亮面'),
          scaleX: dispW / Math.max(1, vObj.width || w),
          scaleY: dispH / Math.max(1, vObj.height || h),
          angle: baseImg.angle || 0,
          flipX: !!baseImg.flipX,
          flipY: !!baseImg.flipY,
          opacity: 0.48,
          inkMode: 'gloss',
          subPrintModel: 1,
          whiteLayerNum: 0,
          colorLayerNum: 0,
          varnishLayerNum: 1,
          thickness: 0,
          textureType: '',
          _isCustomizeTexture: false,
          isRaised: false,
          pixelWidth: w,
          pixelHeight: h,
          imageOriginSize: { width: w, height: h },
        });
        vObj.setPositionByOrigin(centerPt, 'center', 'center');
        vObj.setCoords();
        mc.add(vObj);
        try {
          const idx = (mc.getObjects() || []).indexOf(baseImg);
          if (idx >= 0 && typeof vObj.moveTo === 'function') vObj.moveTo(idx + 1);
        } catch (_) {}
        mc.setActiveObject(baseImg);
        mc.fire && mc.fire('object:modified', { target: vObj });
        mc.requestRenderAll();
        resolve(vObj);
      };
      if (Ctor && typeof Ctor.fromURL === 'function') {
        try {
          const ret = Ctor.fromURL(maskUrl, done, { crossOrigin: 'anonymous' });
          if (ret && typeof ret.then === 'function') ret.then(done, () => resolve(null));
          return;
        } catch (_) {}
      }
      resolve(null);
    });
  }

  async function generateSelectiveVarnish() {
    if (!started || S.busy) return;
    const mc = hostCanvas();
    const img = activeImage();
    if (!mc || !img) { toast('请先在画布选中一张图片'); return; }
    const reqImgId = img.id;
    const reqImgSig = computeImageContentSig(img);
    S.busy = true; paint();
    setStat('正在生成局部光油层…');
    try {
      // F23 / P1-09: 局部光油必须走签名校验后的 getCachedGeoForCurrent()，并在异步回包后复核原图存活与内容签名未变
      const cached = getCachedGeoForCurrent();
      const body = { preset: 'anime_smart', sensitivity: 55, expandPx: 1 };
      if (cached && cached.geoKey) {
        body.geoKey = cached.geoKey;
      } else {
        const src = await readFullSourceDataUrl(img);
        body.image = src.dataUrl;
        body.maxSide = 1600;
      }
      const resp = await fetch(getBridgeBase() + '/v1/vision/relief-varnish', {
        method: 'POST',
        headers: bridgeHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const j = await resp.json();
      if (!j || !j.ok || !j.maskImage) throw new Error((j && j.error) || '局部光油生成失败');

      // P1-09: 回包前复核目标图层未被删除、切换或修改，避免异步光油错写到其他图！
      const liveMc = hostCanvas();
      const liveImg = liveMc && (liveMc.getObjects() || []).find((o) => o && o === img && o.id === reqImgId);
      if (!liveMc || liveMc !== mc || !liveImg || (reqImgSig && computeImageContentSig(liveImg) !== reqImgSig)) {
        throw new Error('原图在生成期间已删除或修改，已放弃写入局部光油层');
      }

      S.lastVarnishUrl = j.maskImage;
      const vObj = await spawnVarnishLayer(mc, liveImg, j.maskImage, j.width, j.height, j.presetLabel);
      if (!vObj) throw new Error('无法添加局部光油图层');
      setStat('已开启局部光油层');
      toast('已添加局部光油层');
    } catch (e) {
      const m = '局部光油失败：' + (e.message || String(e));
      setStat(m, true); toast(m);
    } finally {
      S.busy = false; paint();
    }
  }

  function removeSelectiveVarnish() {
    const mc = hostCanvas();
    const img = activeImage();
    if (!mc || !img) return;
    const v = findVarnishLayerFor(img);
    if (!v) return;
    try {
      mc.remove(v);
      mc.requestRenderAll();
      setStat('已关闭局部光油层');
      toast('已关闭局部光油层');
    } catch (_) {}
    paint();
  }

  function toggleSelectiveVarnish() {
    if (!started || S.busy) return;
    const img = activeImage();
    if (!img) { toast('请先在画布选中一张图片'); return; }
    if (findVarnishLayerFor(img)) removeSelectiveVarnish();
    else generateSelectiveVarnish();
  }

  function hasWorkTarget() {
    if (isHeightPage()) return !!(window.__EM_MH && window.__EM_MH.host && window.__EM_MH.host.attached);
    return !!activeImage();
  }

  async function readCurrentSource() {
    const img = activeImage();
    if (img) {
      const r = await readFullSourceDataUrl(img);
      const mh = isHeightPage() ? window.__EM_MH : null;
      if (mh && mh.host && mh.host.W && mh.host.H) {
        r.targetW = mh.host.W; r.targetH = mh.host.H;
      }
      const pm = readPhysMm(img);
      if (pm) { r.physW = pm.physW; r.physH = pm.physH; }
      return { ...r, img };
    }
    if (isHeightPage() && window.__EM_MH && typeof window.__EM_MH.getColorDataUrl === 'function') {
      const url = window.__EM_MH.getColorDataUrl();
      if (!url) throw new Error('正在载入原图，请稍等 1 秒后再试');
      const im = await loadImg(url);
      const mh = window.__EM_MH;
      const lg = window.__EM_CF_LAST_GEO;
      return {
        dataUrl: url,
        w: im.naturalWidth, h: im.naturalHeight,
        targetW: (mh.host && mh.host.W) || im.naturalWidth,
        targetH: (mh.host && mh.host.H) || im.naturalHeight,
        physW: lg && lg.diag ? lg.diag.physW : 0,
        physH: lg && lg.diag ? lg.diag.physH : 0,
        img: null,
      };
    }
    throw new Error('请先在画布选中一张图片');
  }

  function recordGeoState(imgId, j, phys, imgObj) {
    const imgSig = imgObj ? computeImageContentSig(imgObj) : '';
    const el = imgObj
      ? (imgObj._originalElement || imgObj._element || (typeof imgObj.getElement === 'function' ? imgObj.getElement() : null))
      : (isHeightPage() && window.__EM_MH && window.__EM_MH.host ? window.__EM_MH.host.colorCanvas : null);
    // F23: 统一写入 colorSig（16×16 视觉内容摘要），与 magic-height.js 跨页精确匹配，杜绝错图继承
    const colorSig = computeVisualThumbSig(el);
    const entry = {
      v: 4,
      geoKey: j.geoKey || null,
      imgSig,
      colorSig,
      imgW: (j && j.width) || (imgObj && (imgObj.pixelWidth || imgObj.width)) || 0,
      imgH: (j && j.height) || (imgObj && (imgObj.pixelHeight || imgObj.height)) || 0,
      sceneMode: S.sceneMode,
      thicknessMm: S.thicknessMm,
      reliefStrength: S.reliefStrength,
      bgFlatten: effectiveBgFlatten(),
      bevelPx: S.bevelPx,
      diag: j.reliefDiag || null,
      physW: (j.reliefDiag && j.reliefDiag.physW) || (phys && phys.physW) || 85,
      physH: (j.reliefDiag && j.reliefDiag.physH) || (phys && phys.physH) || 85,
      ts: Date.now(),
    };
    if (imgId && entry.geoKey) H.geoCache.set(imgId, entry);
    if (entry.geoKey) window.__EM_CF_LAST_GEO = entry;
  }

  function scheduleAutoFastApply() {
    if (!started || !hasWorkTarget()) return;
    const cached = getCachedGeoForCurrent();
    if (!cached || !cached.geoKey) return;
    if (S.busy) { queuedAutoApply = true; return; }
    if (autoApplyTimer) clearTimeout(autoApplyTimer);
    autoApplyTimer = setTimeout(() => {
      autoApplyTimer = 0;
      if (!started || !hasWorkTarget()) return;
      if (S.busy) { queuedAutoApply = true; return; }
      const c = getCachedGeoForCurrent();
      if (c && c.geoKey) generateAndApply({ isAutoTune: true });
    }, 160);
  }

  async function generateAndApply(opts = {}) {
    if (!started || S.busy) return;
    if (!hasWorkTarget()) { toast(isHeightPage() ? '正在等待高度图编辑页就绪…' : '请先在画布选中一张图片'); return; }
    const forceReextract = !!opts.forceReextract;
    const isAutoTune = !!opts.isAutoTune;
    const inHeight = isHeightPage();
    const reqMhSession = (inHeight && window.__EM_MH && window.__EM_MH.host) ? window.__EM_MH.host.session : null;
    const curImg = activeImage();
    const reqImgId = curImg ? curImg.id : '';
    const reqImgSig = curImg ? computeImageContentSig(curImg) : '';
    const cached = !forceReextract ? getCachedGeoForCurrent() : null;

    if (autoApplyTimer) { clearTimeout(autoApplyTimer); autoApplyTimer = 0; }
    queuedAutoApply = false;

    if (S.proReady === false) {
      const ok = await probeProBridge();
      if (!ok) {
        const msg = '未检测到本地 Pro 显卡引擎（离线 Lite 模式请使用「浮雕精修」）';
        setStat(msg, true);
        toast(msg);
        return null;
      }
    }
    const token = ++epoch;
    S.busy = true;
    paint();
    const jobId = 'cf_' + Date.now() + '_' + token;
    const t0 = performance.now();

    const ac = new AbortController();
    activeAbort = ac;
    const timer = setTimeout(() => ac.abort(), 240000);
    let poll = 0;

    try {
      let j = null;
      let phys = curImg ? readPhysMm(curImg) : null;
      let preBackup = null;

      // 透明秒级重算路径（已生成过的图片切模式/调厚度/立体感自动走快速更新，0 GPU 重算）
      if (cached && cached.geoKey) {
        setProg(55, `正在切换 ${sceneModeLabel(S.sceneMode)} · ${S.thicknessMm.toFixed(1)}mm…`);
        setStat(`正在更新 ${sceneModeLabel(S.sceneMode)} · ${S.thicknessMm.toFixed(1)}mm…`);
        const solveResp = await fetch(getBridgeBase() + '/v1/vision/relief-solve', {
          method: 'POST',
          headers: bridgeHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            geoKey: cached.geoKey,
            mode: 'relief3d',
            sceneMode: S.sceneMode,
            thicknessMm: S.thicknessMm,
            physWidthMm: (phys && phys.physW) || cached.physW || 0,
            physHeightMm: (phys && phys.physH) || cached.physH || 0,
            reliefStrength: S.reliefStrength / 100,
            bevelPx: S.bevelPx,
            bgFlatten: effectiveBgFlatten(),
          }),
          signal: ac.signal,
        });
        if (solveResp.ok) {
          const sj = await solveResp.json();
          if (sj && sj.ok && sj.image) j = sj;
          else if (sj && sj.cacheMiss && curImg) H.geoCache.delete(curImg.id);
        }
      }

      // 完整生成路径（统一 v8.3 立体浮雕引擎，支持人物特化 / 全场景含背景双模式）
      if (!j) {
        setProg(6, '正在读取图片…');
        setStat(`正在生成 ${sceneModeLabel(S.sceneMode)} 浮雕…`);
        poll = setInterval(async () => {
          if (token !== epoch) return;
          try {
            const pr = await fetch(getBridgeBase() + '/v1/vision/progress?jobId=' + encodeURIComponent(jobId), { headers: bridgeHeaders() });
            const pj = await pr.json();
            if (token !== epoch || !pj || !pj.progress) return;
            setProg(pj.progress.pct, friendlyStage(pj.progress.stage));
          } catch (_) {}
        }, 280);

        const src = await readCurrentSource();
        if (token !== epoch) return;
        if (src.physW && src.physH) phys = { physW: src.physW, physH: src.physH };
        if (src.dataUrl && src.w && src.h) preBackup = { dataUrl: src.dataUrl, w: src.w, h: src.h };

        const body = {
          jobId,
          image: src.dataUrl,
          mode: 'relief3d',
          sceneMode: S.sceneMode,
          maxSide: S.maxSide,
          targetWidth: src.targetW || src.w,
          targetHeight: src.targetH || src.h,
          thicknessMm: S.thicknessMm,
          physWidthMm: src.physW || 0,
          physHeightMm: src.physH || 0,
          reliefStrength: S.reliefStrength / 100,
          hdFaces: true,
          bevelPx: S.bevelPx,
          bgFlatten: effectiveBgFlatten(),
          forceReextract,
        };
        const resp = await fetch(getBridgeBase() + '/v1/vision/relief-gen', {
          method: 'POST',
          headers: bridgeHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(body),
          signal: ac.signal,
        });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        j = await resp.json();
        if (token !== epoch) return;
        if (!j || !j.ok || !j.image) throw new Error((j && j.error) || '浮雕生成失败');
      }

      if (token !== epoch) return;
      S.lastGrayUrl = j.image;
      S.lastMeta = { w: j.width, h: j.height, ms: j.elapsedMs, diag: j.reliefDiag || null, cacheHit: !!j.cacheHit };

      if (inHeight && window.__EM_MH && typeof window.__EM_MH.applyExternalGrayUrl === 'function') {
        setProg(95, '正在更新 3D 预览…');
        // P1-09 (F24): 透传请求发起时绑定的 Magic Height 会话号，防止网络请求期间切图导致跨会话串写！
        await window.__EM_MH.applyExternalGrayUrl(j.image, '3D 浮雕:' + S.thicknessMm.toFixed(1) + 'mm', { expectedSession: reqMhSession });
        try {
          const ao = activeImage();
          if (ao && typeof ao.set === 'function') ao.set({ thickness: Math.max(0.3, Math.min(5.0, S.thicknessMm)) });
        } catch (_) {}
        recordGeoState(curImg && curImg.id, j, phys, curImg);
        const sec = ((performance.now() - t0) / 1000).toFixed(1);
        const msg = `${isAutoTune ? '已更新' : '已完成'} · ${sceneModeLabel(S.sceneMode)} · ${S.thicknessMm.toFixed(1)}mm (${sec}s)`;
        setStat(msg); toast(msg);
      } else if (curImg) {
        const liveMc = hostCanvas();
        const stillLive = liveMc && (liveMc.getObjects() || []).some((o) => o && o === curImg && o.id === reqImgId);
        if (!stillLive || (reqImgSig && computeImageContentSig(curImg) !== reqImgSig)) {
          throw new Error('原图在浮雕生成期间已变动或删除，已放弃写入');
        }
        setProg(92, '正在应用到画布…');
        const wr = await applyToStudioCustomize(curImg, j.image, S.thicknessMm);
        const finalId = wr.finalId || curImg.id;

        // 若此前有过旧护色备份，自动还原为 100% 原始彩图
        const finalImg = findImageById(finalId) || activeImage();
        if (finalImg && H.colorBackups.has(finalId)) {
          try { await restoreOrigColorInternal(finalImg); } catch (_) {}
        }
        recordGeoState(finalId, j, phys, finalImg || curImg);

        try { if (window.__EM_SOFT_ULTRA && window.__EM_SOFT_ULTRA.refresh) setTimeout(() => window.__EM_SOFT_ULTRA.refresh(), 220); } catch (_) {}
        const sec = ((performance.now() - t0) / 1000).toFixed(1);
        const msg = `${isAutoTune ? '已更新' : '已完成'} · ${sceneModeLabel(S.sceneMode)} · ${S.thicknessMm.toFixed(1)}mm (${sec}s)`;
        setStat(msg); toast(msg);
      }
      return j;
    } catch (e) {
      if (token === epoch) {
        const msg = e && e.name === 'AbortError' ? '已停止生成' : ('生成失败：' + (e.message || String(e)));
        setStat(msg, true);
        toast(msg);
      }
    } finally {
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      if (activeAbort === ac) activeAbort = null;
      S.busy = false;
      setProg(null);
      paint();
      if (queuedAutoApply && started && token === epoch) {
        queuedAutoApply = false;
        if (getCachedGeoForCurrent()) {
          setTimeout(() => generateAndApply({ isAutoTune: true }), 40);
        }
      }
    }
  }

  function downloadDataUrl(url, name, okMsg) {
    if (!url) return;
    if (window.anker_msg && typeof window.anker_msg.postMessage === 'function') {
      try {
        window.anker_msg.postMessage(JSON.stringify({
          action: 'command_web_download_image',
          data: { format: 0, image_name: encodeURIComponent(name), image: url },
        }));
        toast(okMsg || '已交给系统保存');
        return;
      } catch (_) {}
    }
    const a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
  }

  function exportHeightmapPng() {
    if (!S.lastGrayUrl) return toast('请先生成一次浮雕');
    const name = 'em_relief_' + (S.lastMeta ? (S.lastMeta.w + 'x' + S.lastMeta.h) : 'hd') + '.png';
    downloadDataUrl(S.lastGrayUrl, name, '已将高度图交给系统保存');
  }

  function stopTask() {
    const wasBusy = !!S.busy;
    ++epoch;
    queuedAutoApply = false;
    if (autoApplyTimer) { clearTimeout(autoApplyTimer); autoApplyTimer = 0; }
    if (activeAbort) { try { activeAbort.abort(); } catch (_) {} activeAbort = null; }
    if (wasBusy) fetch(getBridgeBase() + '/v1/vision/abort', { method: 'POST', headers: bridgeHeaders() }).catch(() => {});
    S.busy = false;
    setProg(null);
    setStat(wasBusy ? '已停止' : '');
    paint();
  }

  function paint() {
    if (!H.panel) return;
    const hasImg = hasWorkTarget(), inHeight = isHeightPage();
    const curImg = activeImage();
    const cached = getCachedGeoForCurrent();
    const hasBackup = !!(curImg && !inHeight && H.colorBackups.has(curImg.id));

    const targetKey = inHeight ? 'height' : (curImg ? curImg.id : '');
    if (targetKey !== lastTargetKey) {
      lastTargetKey = targetKey;
      if (!S.busy) statSticky = false;
    }
    if (!S.busy && !statSticky) {
      const st = control('cf-stat');
      if (st) {
        const idleMsg = !hasImg
          ? (inHeight ? '等待高度图编辑页就绪…' : '请先在画布选中一张图片')
          : (cached ? '已生成浮雕 · 切模式/厚度/立体感可秒级重算' : '已选中图片 · 点击下方即可一键生成');
        if (st.textContent !== idleMsg) { st.textContent = st.title = idleMsg; st.style.color = ''; }
      }
    }

    for (const b of H.panel.body.querySelectorAll('[data-sm]')) {
      b.classList.toggle('on', b.dataset.sm === S.sceneMode);
      b.disabled = S.busy;
    }
    const smHint = control('v-cf-sm');
    if (smHint) {
      smHint.textContent = S.sceneMode === 'stratified'
        ? (S.stratBgFlat ? '背景压平·人物暴凸' : '背景浅雕·人物高凸')
        : '抠图/纯底推荐';
    }

    for (const b of H.panel.body.querySelectorAll('[data-mm]')) {
      b.classList.toggle('on', Math.abs(parseFloat(b.dataset.mm) - S.thicknessMm) < 0.06);
      b.disabled = S.busy;
    }
    for (const b of H.panel.body.querySelectorAll('[data-rs]')) {
      b.classList.toggle('on', Math.abs(parseInt(b.dataset.rs, 10) - S.reliefStrength) <= 8);
      b.disabled = S.busy;
    }

    const thickEl = control('cf-thick'), thickOut = control('v-cf-thick');
    if (thickEl) { thickEl.value = String(S.thicknessMm); thickEl.disabled = S.busy; }
    if (thickOut) thickOut.textContent = S.thicknessMm.toFixed(1) + 'mm';

    const liteBox = control('cf-lite');
    if (liteBox) liteBox.hidden = S.proReady !== false;

    const go = control('cf-go'), stp = control('cf-stop');
    if (go) {
      go.disabled = S.busy || !hasImg;
      if (S.busy) go.textContent = '正在生成浮雕…';
      else go.textContent = inHeight ? '重新生成浮雕' : '一键生成浮雕';
    }
    if (stp) stp.hidden = !S.busy;

    // 折叠抽屉内的可选工具
    const bf = control('cf-bgflat'), bfLbl = control('cf-bgflat-lbl');
    if (bf) {
      bf.checked = effectiveBgFlatten();
      bf.disabled = S.busy;
    }
    if (bfLbl) {
      bfLbl.textContent = S.sceneMode === 'stratified'
        ? '彻底压平背景（只凸人物，不留背景浅雕）'
        : '自动压平平坦背景';
    }

    const exp = control('cf-exp');
    if (exp) exp.disabled = S.busy || !S.lastGrayUrl;

    const sizeTip = control('cf-size-tip');
    if (sizeTip) {
      const pm = (!inHeight && curImg) ? readPhysMm(curImg) : null;
      const maxDim = pm ? Math.max(pm.physW || 0, pm.physH || 0) : 0;
      const ratioPct = maxDim > 0 ? (S.thicknessMm / maxDim) * 100 : 99;
      const showSizeTip = !!(pm && maxDim >= 180 && ratioPct < 1.5);
      sizeTip.hidden = !showSizeTip;
      if (showSizeTip) {
        sizeTip.textContent = `提示：当前图约 ${Math.round(pm.physW)}×${Math.round(pm.physH)}mm（与 ${S.thicknessMm.toFixed(1)}mm 厚度高宽比 ${ratioPct.toFixed(1)}%），图越大坡度越缓、视觉越显平；日常立牌建议缩到 60~140mm。`;
      }
    }
  }

  function buildPanel() {
    if (H.panel) return;
    const p = window.EMUI && EMUI.createPanel({
      id: PLUGIN_ID, title: '3D 浮雕', badge: '检测中', width: 286,
      pages: ['editor2d', '2dStudio', 'height'],
      onClose: () => { S.open = false; syncRail(); },
    });
    if (!p) return;
    H.panel = p; H.shadow = p.shadow; H.host = p.host;
    p.body.innerHTML = `<style>
      .cf-sec-hd{display:flex;align-items:center;justify-content:space-between;margin:8px 0 5px;font-size:12px;font-weight:500;color:var(--em-fg)}
      .cf-sec-hd:first-of-type{margin-top:2px}
      .cf-sec-hd output{font-variant-numeric:tabular-nums;font-weight:600;color:var(--em-acc-fg,#1a7f3d);font-size:12px}
      .cf-segs-mm .em-seg{font-size:11px;padding:0 3px}
      .cf-segs-mm .em-seg[data-mm="2.5"]{flex:1.35}
      .cf-slider-row{display:flex;align-items:center;margin:2px 0 6px}
      .cf-slider-row input{width:100%;height:16px}
      #cf-stat{font-size:11px;color:var(--em-text-sub);margin:0 0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .cf-prog{margin:0 0 8px;padding:6px 8px;background:var(--em-bg-subtle);border-radius:8px}
      .cf-prog-t{height:5px;background:var(--em-line);border-radius:99px;overflow:hidden;margin-bottom:4px}
      .cf-prog-f{height:100%;width:6%;background:#22a675;border-radius:99px;transition:width .25s ease}
      .cf-prog-s{font-size:11px;color:var(--em-fg-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .cf-hero-row{display:flex;gap:6px;margin-top:10px}
      .cf-hero{flex:1;height:36px!important;min-height:36px!important;font-size:13px!important;font-weight:600!important;border-radius:9px!important;letter-spacing:.2px}
      .cf-stop{height:36px!important;min-height:36px!important;padding:0 12px!important;border-radius:9px!important;flex:0 0 auto!important}
      .cf-color-note{display:flex;align-items:center;justify-content:center;gap:6px;margin-top:6px;font-size:11px;color:var(--em-text-sub)}
      .cf-link{border:0!important;background:transparent!important;padding:0 2px!important;height:auto!important;min-height:0!important;font-size:11px!important;font-weight:500!important;color:var(--em-acc-fg,#1a7f3d)!important;text-decoration:underline;cursor:pointer}
      .cf-link:hover{opacity:.78;background:transparent!important}
      .cf-more-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 0}
      .cf-more-lbl{font-size:11.5px;color:var(--em-fg);display:flex;align-items:center;gap:6px}
      .cf-more-sub{font-size:10.5px;color:var(--em-text-sub);line-height:1.45}
      .cf-size-tip{margin-top:6px;padding:5px 7px;border-radius:6px;border:1px solid #fde68a;background:#fffbeb;color:#92400e;font-size:10px;line-height:1.4}
      .cf-lite{font-size:11px;color:#9a3412;background:#fff7ed;border:1px solid #fed7aa;border-radius:7px;padding:6px 8px;margin:0 0 7px;line-height:1.45}
      .cf-mini-btn{height:22px!important;min-height:22px!important;padding:0 8px!important;font-size:11px!important;border-radius:6px!important}
      .cf-at-ref{border:1px solid #d97706;background:#fff;color:#b45309;border-radius:4px;padding:1px 6px;font-size:10px;cursor:pointer;flex:none}
      [hidden]{display:none!important}
    </style>
    <div id="cf-stat" role="status">选中画布图片，点击下方一键生成</div>
    <div id="cf-lite" class="cf-lite" hidden>
      <div><b>当前为免配置 Lite 模式</b>（10 项主力开箱插件含「精准对齐」「快照复用」等已全部可用）。</div>
      <div style="margin-top:3px">本地 RTX 3D 浮雕需显卡 Pro 引擎：双击 <code>desktop/pro/Start-CraftKit-Pro.cmd</code> 一键配置启动即可热解锁，无需重启 Studio。</div>
      <button type="button" class="cf-at-ref" id="cf-reprobe" style="margin-top:5px">重新检测 Pro 连接</button>
    </div>
    <div id="cf-prog-wrap" class="cf-prog" hidden>
      <div class="cf-prog-t"><div id="cf-prog-fill" class="cf-prog-f"></div></div>
      <div id="cf-prog-txt" class="cf-prog-s">正在准备…</div>
    </div>

    <div class="cf-sec-hd"><span style="display:inline-flex;align-items:center;gap:5px"><span class="em-step-n">1</span>第一步：选浮雕模式</span><span id="v-cf-sm" style="font-size:10.5px;font-weight:500;color:var(--em-text-sub)">抠图/纯底推荐</span></div>
    <div class="em-segs" style="margin:0 0 6px">
      <button type="button" class="em-seg" data-sm="portrait" title="适合透明抠图、单人立绘、干净纯色背景">纯人物特化</button>
      <button type="button" class="em-seg" data-sm="stratified" title="双层分层浮雕：背景压成底层浅浮雕保留细节，人物独占上层高浮雕立体凸起">带背景突人</button>
    </div>

    <div class="cf-sec-hd"><span style="display:inline-flex;align-items:center;gap:5px"><span class="em-step-n">2</span>第二步：设厚度与立体感</span><output id="v-cf-thick">2.5mm</output></div>
    <div class="em-segs cf-segs-mm" style="margin:0 0 3px">
      <button type="button" class="em-seg" data-mm="1.5">1.5mm</button>
      <button type="button" class="em-seg" data-mm="2.5">2.5mm 推荐</button>
      <button type="button" class="em-seg" data-mm="3.5">3.5mm</button>
      <button type="button" class="em-seg" data-mm="5.0">5.0mm</button>
    </div>
    <div class="cf-slider-row">
      <input id="cf-thick" type="range" min="0.3" max="5.0" step="0.1" aria-label="微调打印厚度">
    </div>

    <div class="em-segs" style="margin:0" aria-label="立体感">
      <button type="button" class="em-seg" data-rs="45">柔和</button>
      <button type="button" class="em-seg" data-rs="75">标准</button>
      <button type="button" class="em-seg" data-rs="100">强立体</button>
    </div>
    <div id="cf-size-tip" class="cf-size-tip" hidden></div>

    <div class="cf-hero-row">
      <button type="button" class="em-btn em-btn-pri cf-hero" id="cf-go">一键生成浮雕</button>
      <button type="button" class="em-btn em-btn-danger cf-stop" id="cf-stop" hidden>停止</button>
    </div>

    <details class="em-adv" id="cf-more" style="margin-top:10px"><summary>更多功能</summary>
      <label class="chk" style="margin:6px 0"><input id="cf-bgflat" type="checkbox"> <span id="cf-bgflat-lbl">自动压平平坦背景</span></label>
      <button type="button" class="em-btn" id="cf-exp" disabled style="width:100%;height:28px">导出高度图 PNG</button>
      <div class="cf-more-sub" style="margin-top:6px">抠图/纯底用「纯人物特化」；带室内、窗景、云朵等背景切「带背景突人」——背景自动压成浅雕、人物独占高凸空间（已生成图切模式/立体感 1 秒直出）。受最大 5mm 物理厚度限制，画面尺寸越大坡度越缓、视觉越显平，日常立牌建议缩至 60~140mm。</div>
    </details>`;

    for (const b of p.body.querySelectorAll('[data-sm]')) {
      b.onclick = () => {
        const next = b.dataset.sm === 'stratified' ? 'stratified' : 'portrait';
        const changed = next !== S.sceneMode;
        S.sceneMode = next;
        paint();
        if (changed) scheduleAutoFastApply();
      };
    }
    for (const b of p.body.querySelectorAll('[data-mm]')) {
      b.onclick = () => {
        const next = parseFloat(b.dataset.mm);
        const changed = Math.abs(next - S.thicknessMm) >= 0.05;
        S.thicknessMm = next;
        paint();
        if (changed) scheduleAutoFastApply();
      };
    }
    for (const b of p.body.querySelectorAll('[data-rs]')) {
      b.onclick = () => {
        const next = parseInt(b.dataset.rs, 10);
        const changed = next !== S.reliefStrength;
        S.reliefStrength = next;
        paint();
        if (changed) scheduleAutoFastApply();
      };
    }
    const thickEl = control('cf-thick');
    if (thickEl) {
      thickEl.oninput = () => {
        S.thicknessMm = parseFloat(thickEl.value);
        paint();
      };
      thickEl.onchange = () => {
        S.thicknessMm = parseFloat(thickEl.value);
        paint();
        scheduleAutoFastApply();
      };
    }

    const rpBtn = control('cf-reprobe');
    if (rpBtn) rpBtn.onclick = () => {
      rpBtn.textContent = '检测中…';
      probeProBridge().finally(() => { if (rpBtn) rpBtn.textContent = '重新检测 Pro 连接'; });
    };
    control('cf-go').onclick = () => generateAndApply({ forceReextract: false, isAutoTune: false });
    control('cf-stop').onclick = stopTask;
    control('cf-bgflat').onchange = (e) => {
      if (S.sceneMode === 'stratified') S.stratBgFlat = e.target.checked;
      else S.bgFlatten = e.target.checked;
      paint();
      scheduleAutoFastApply();
    };
    control('cf-exp').onclick = exportHeightmapPng;
    paint();
  }

  function open() {
    if (EM && typeof EM.isEnabled === 'function' && !EM.isEnabled(PLUGIN_ID)) {
      if (EM.panel && typeof EM.panel.openLabs === 'function') EM.panel.openLabs();
      toast('「3D 浮雕工坊」默认关闭，请先在总控台「维护 → 实验室」确认风险并手动开启');
      return;
    }
    if (!started || !isSupportedPage()) return;
    buildPanel();
    if (!H.panel) return;
    H.panel.open();
    S.open = H.panel.isOpen();
    paint();
    probeProBridge();
    syncRail();
  }
  function close() { H.panel?.close(); S.open = false; syncRail(); }
  function toggle() { if (S.open) close(); else open(); }

  function injectIntoNativeCraftPanel() {
    if (!started || currentPage() === 'height' || !isSupportedPage()) {
      document.querySelectorAll('[' + CRAFT_BTN_ATTR + ']').forEach(el => el.remove());
      return;
    }
    const panels = document.querySelectorAll('[class*="_craftPanel_"]');
    for (const panel of panels) {
      if (!panel) continue;
      const uploadBox = Array.from(panel.querySelectorAll('div')).find(d =>
        /上传深度图|上传高度图|Upload Height Map|Upload Depth/i.test(d.textContent || '') &&
        d.querySelector && d.querySelector('input[type="file"]')
      );
      const existing = panel.querySelector('[' + CRAFT_BTN_ATTR + ']');
      if (!uploadBox) {
        if (existing) existing.remove();
        continue;
      }
      if (existing) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute(CRAFT_BTN_ATTR, '1');
      btn.textContent = '用本机一键生成 3D 浮雕';
      btn.title = '打开 3D 浮雕面板，一键生成高立体浮雕';
      btn.style.cssText = 'width:100%;margin-top:6px;height:30px;padding:0 10px;border-radius:6px;' +
        'border:1px solid #d6d9de;background:#f7f8fa;color:#1f2329;font:500 11.5px/1 "Microsoft YaHei",sans-serif;' +
        'cursor:pointer;display:flex;align-items:center;justify-content:center;transition:background .12s,border-color .12s';
      btn.onmouseenter = () => { btn.style.background = '#eef7f1'; btn.style.borderColor = '#86efac'; btn.style.color = '#15803d'; };
      btn.onmouseleave = () => { btn.style.background = '#f7f8fa'; btn.style.borderColor = '#d6d9de'; btn.style.color = '#1f2329'; };
      btn.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); open(); };
      uploadBox.parentElement.insertBefore(btn, uploadBox.nextSibling);
    }
  }

  function start() {
    if (started) return;
    started = true;
    recordKnownCustomObjects();
    installCraftSwitchGuard();
    injectIntoNativeCraftPanel();
    if (!H.craftObs && document.body && window.MutationObserver) {
      H.craftObs = new MutationObserver(() => injectIntoNativeCraftPanel());
      H.craftObs.observe(document.body, { childList: true, subtree: true });
    }
    H.offTimer = setInterval(() => {
      if (!isSupportedPage()) {
        if (S.open) close();
        document.querySelectorAll('[' + CRAFT_BTN_ATTR + ']').forEach(el => el.remove());
      } else {
        installCraftSwitchGuard();
        reconcileWipedCustomize();
        injectIntoNativeCraftPanel();
        if (S.open) paint();
      }
    }, 600);
    try { compat()?.patchPlugins?.(); } catch (_) {}
    syncRail();
  }

  function stop() {
    started = false;
    ++epoch;
    queuedAutoApply = false;
    if (autoApplyTimer) { clearTimeout(autoApplyTimer); autoApplyTimer = 0; }
    if (activeAbort) { try { activeAbort.abort(); } catch (_) {} activeAbort = null; }
    if (H.offTimer) { clearInterval(H.offTimer); H.offTimer = 0; }
    if (H.craftObs) { H.craftObs.disconnect(); H.craftObs = null; }
    uninstallCraftSwitchGuard();
    document.querySelectorAll('[' + CRAFT_BTN_ATTR + ']').forEach(el => el.remove());
    if (H.panel) { try { H.panel.destroy(); } catch (_) {} H.panel = H.shadow = H.host = null; }
    S.open = false;
    // CRITICAL: 绝不在 stop() 里调用 compat().actions.remove，确保左侧「浮雕」快捷入口热更不断
    syncRail();
  }

  window.__EM_CRAFT_FORGE = {
    version: VERSION,
    state: S,
    geoCache: H.geoCache,
    open, close, toggle, start, stop,
    generateAndApply, applySlopeColorBoost, restoreOrigColor,
    generateSelectiveVarnish, removeSelectiveVarnish, toggleSelectiveVarnish,
  };

  EM.register({
    id: PLUGIN_ID,
    name: '3D 浮雕工坊',
    desc: '本地一键生成纯几何 3D 浮雕高度图（默认关闭，须在总控台实验室确认风险后开启）',
    version: VERSION,
    defaultOn: false,
    start,
    stop,
  });
})();
