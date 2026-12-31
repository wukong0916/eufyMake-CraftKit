/*!
 * eufyMake Studio · 高度图「魔术高度编辑」插件  (EM plugin: magic-height)
 * ---------------------------------------------------------------
 * 目标界面: 2D 编辑器 → 工艺模式「浮雕纹理」→ 编辑高度地图
 *
 * 能力:
 *   1. 魔术棒选区: 在左侧灰度图上按 0-255 容差选取局部区域（连续 / 全局两档，
 *      Shift 加选 · Alt 减选），选区以半透明青色 + 黄色描边叠加。
 *   2. 魔术画笔: 有容差的画笔，只修改与落笔处灰阶相差 ≤ 容差的像素，
 *      可限制在选区内；笔触模式 减淡/加深/平整/擦除/填充。
 *      画笔大小/强度/硬度直接复用宿主「刷头设置」的三个滑杆。
 *   3. 显示增强: CSS 滤镜拉高画布对比度，让低对比灰度图的细节可见（不改像素）。
 *   4. 写入路径: 直接写 engine.localCommittedFBO 的 R8 贴图，
 *      宿主 rebuild() / exportLocalOnly() 都会带上，点「返回全局预览」即保存生效。
 *
 * 依赖宿主内部结构（WebGL2 高度图引擎），4.3.6cn 实测通过；
 * 5.0.5 复核：引擎仍在 src-*.js 的 Ha 类里（localCommittedFBO / createFBO /
 * readLocalCommittedBuffer / exportLocalOnly 全在），CSS module 类名
 * _workspace_bit7v_1 / _displayCanvas_bit7v_64 / _canvas3DContainer_bit7v_92 未变；
 * 但组件名被压缩（Qye → rV），已改为按 props 签名（engineRef / updateTrigger）定位。
 */
(function () {
  'use strict';
  // 重复注入时先把旧实例停掉，避免出现两个面板/两个叠加层
  if (window.__EM_MH && typeof window.__EM_MH.stop === 'function') {
    try { window.__EM_MH.stop(); } catch (e) {}
  }

  var VERSION = '5.4.0';
  var TAG = '[EM:height]';
  var PANEL_W = 246;
  var PANEL_POS_KEY = 'em-mh-panel-v5';
  var MAX_WORK_SIDE = 1024;
  function getBridgeBase() {
    if (window.EM && typeof window.EM.getBridgeBase === 'function') return window.EM.getBridgeBase();
    return 'http://127.0.0.1:' + (Number(window.__EM_BRIDGE_PORT__) || 17820);
  }

  var S = {
    enabled: true,
    dismissed: false,
    tool: 'wand',            // wand | brush | sam | off
    viewMode: 'gray',        // gray (默认纯灰度) | color | height | slope
    colorAlpha: 0.56,        // 彩图叠底透明度
    samGran: 'part',         // fine | part | whole
    samDeltaMm: 0.4,         // -1.5 .. +1.5 mm
    samBusy: false,
    samAvailable: null,      // null | true | false (auto-probed from Pro bridge)
    tolerance: 28,
    contiguous: true,
    pickMode: 'color',       // color = 按彩图颜色 | colorEdge = 按彩图轮廓 | edge = 按高度轮廓 | tol = 按明暗相近
    edgeSens: 72,            // 描边灵敏度 0-100（越大越容易把像素判为边界）
    hoverPreview: false,     // 默认关闭悬停预览，彻底消除移动卡顿与红粉闪烁
    showEdges: false,        // 把识别出的边界带画在图上（红），用来调灵敏度
    brushMode: 'darken',     // darken | lighten | flatten | erase | fill
    limitToSel: true,
    pbrTexKind: 'canvas',
    pbrTexAmp: 20,
    pbrTexPeriod: 12,
    bevelPx: 14,             // SDF 圆角倒角宽度 px (4..48)
    enhance: true,
    enhanceLevel: 1.45,
    tint: true,
    dimOutside: false,       // 默认不压暗选区外（视野清晰且省 56MB 显存）
    smooth3D: true,          // 默认开启实印平滑 3D 预览（Float32 位深去阶梯重构，绝不改真实高度图）
    colorWin: true,          // 默认打开独立彩图参考窗，方便对照原图点选部位
    cwW: 246, cwH: 308, cwZoom: 0, cwPanX: 0, cwPanY: 0,
    lastInfo: '',
  };

  var H = {
    attached: false,
    fiber: null,
    props: null,
    engine: null,
    core: null,
    gl: null,
    canvas: null,
    W: 0, H: 0,
    work: null,
    workSmall: null, workSmallW: 0, workSmallH: 0, workSmallVer: -1,
    sel: null,
    selCount: 0,
    selBox: null,
    selAvg: 0,
    selDrag: null,
    selCanvas: null,
    selDim: null,
    selVer: 0,
    selContour: {}, cwContour: {}, hoverContour: {},
    session: 0,
    edge: null,
    edgeW: 0, edgeH: 0,
    edgeThr: -1,
    edgeVer: -1,
    pixVer: 0, lastWand: null, wandFrame: 0, wandTimer: 0, pxLabels: [],
    hoverMask: null,
    hoverVer: 0,
    hoverTimer: 0,
    hoverAt: -1,
    pvAt: 0,
    pvTimer: 0,
    cachedThickMm: 0,
    thickAt: 0,
    yeEl: null,
    selUndo: [],
    fallbackPxUndo: [],
    lastActionKind: 'px',
    stroke: null,
    drag: null,
    ov: null,
    ovCtx: null,
    ovW: 0, ovH: 0, ovRect: null,
    rafId: 0,
    overlayDirty: true,
    cursor: null,
    syncTimer: 0,
    modeBtns: [],
    history: null,
    pendingBefore: null,
    stateSnapshot: null,
    covered: 0,
    suspended: false,
    // Physical heatmap & slope diagnostics cache
    diagCanvas: null,
    diagVer: -1,
    diagMode: '',
    diagKey: '',
    diagStats: null,
    slopeField: null,
    slopeW: 0,
    slopeH: 0,
    slopeVer: -1,
    // SAM semantic Float32 Poisson editing state
    samGeoKey: null,
    samMaskId: null,
    samMaskImg: null,
    samMaskStats: null,
    samPoints: [],
    samEdits: [],
  };

  /* ------------------------------------------------------------ utils */
  function safe(fn, fb) {
    try { return fn(); } catch (e) { try { console.warn(TAG, e && e.message); } catch (_) {} return fb; }
  }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function toast(msg, ms) {
    try { if (window.EM && EM.toast) EM.toast(msg, ms || 2200); } catch (e) {}
  }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }

  /* ------------------------------------------- 宿主历史桥接（保存关键） */
  // 宿主的「返回全局预览」只在 canUndo() 为真时才把当前像素写回对象
  // （nbe 组件里的 _e(): (c.current?.canUndo()||u.current) && await he()）。
  // 我们直接改 FBO 不经过宿主，所以必须往它的历史栈里 push 一条自己的记录，
  // 顺带让宿主左下角的撤销/重做箭头对魔术编辑也有效。
  function findHostHistory() {
    function isHistory(c) {
      return c && typeof c.push === "function" && typeof c.undo === "function" && typeof c.canUndo === "function";
    }
    if (isHistory(H.history)) return H.history;
    if (!H.fiber) return null;
    function inHooks(f) {
      if (typeof f.type !== "function") return null;
      for (var h = f.memoizedState, i = 0; h && i++ < 90; h = h.next) {
        var ref = h.memoizedState;
        if (ref && isHistory(ref.current)) return ref.current;
      }
      return null;
    }
    // 优先查当前高度图的组件链，避免误用编辑器中另一个项目的历史栈。
    var root = H.fiber, current = root, found = null;
    for (var i = 0; current && i++ < 400; current = current.return) {
      if ((found = inHooks(current))) return (H.history = found);
      root = current;
    }
    (function scan(f) {
      if (!f || found || (found = inHooks(f))) return;
      scan(f.child); scan(f.sibling);
    })(root);
    return (H.history = found);
  }

  function uploadTextureFull(tex, data, eng, w, h) {
    if (!tex) return;
    eng = eng || H.engine;
    var gl = eng.core.getGL();
    if (!gl || gl.isContextLost()) throw new Error('高度图画布暂不可用');
    var oldTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
    var oldAlignment = gl.getParameter(gl.UNPACK_ALIGNMENT);
    try {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w || H.W, h || H.H, gl.RED, gl.UNSIGNED_BYTE, data);
    } finally {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, oldAlignment);
      gl.bindTexture(gl.TEXTURE_2D, oldTex);
    }
  }

  function writeOriginal(target, data) {
    var eng = target.engine, core = eng.core;
    var tex = typeof core.getOriginalTexture === 'function' ? core.getOriginalTexture() : core.originalTexture;
    uploadTextureFull(tex, data, eng, target.w, target.h);
    if (core.originalGrayData && core.originalGrayData.length === data.length) core.originalGrayData.set(data);
  }

  function editTarget() {
    return { engine: H.engine, w: H.W, h: H.H, redrawRef: H.props && H.props.redrawRef };
  }

  function afterEdit(target, data) {
    var eng = target.engine;
    eng.rebuild();
    if (!H.attached || H.engine !== eng) {
      // 历史条目仍可在面板收起后被原生撤销/重做调用，不能依赖已清空的 H。
      var ref = target.redrawRef;
      if (ref && typeof ref.current === 'function') ref.current();
      return;
    }
    if (H.syncTimer) { clearTimeout(H.syncTimer); H.syncTimer = 0; }
    if (H.work !== data) H.work.set(data);
    redrawHost();
    markPixelsChanged();
    clearHover();
    H.overlayDirty = true;
    recountSel();
    refreshSelStats(false);
    schedulePreview(true);
  }

  function syncBaselineToEngine(data, clearStrokes, target) {
    target = target || editTarget();
    var eng = target.engine;
    uploadTextureFull(eng.localCommittedFBO.texture, data, eng, target.w, target.h);
    writeOriginal(target, data);
    if (clearStrokes && Array.isArray(eng.strokes)) eng.strokes.length = 0;
    afterEdit(target, data);
  }

  function syncPendingPixels() {
    if (!H.syncTimer) return !!H.work;
    clearTimeout(H.syncTimer); H.syncTimer = 0;
    return syncFromEngine(false);
  }

  function captureEditBaseline() {
    if (!syncPendingPixels()) return false;
    var eng = H.engine, strokes = Array.isArray(eng.strokes) ? eng.strokes.slice() : [];
    H.pendingBefore = {
      prevKind: H.lastActionKind,
      work: !strokes.length && H.stateSnapshot ? H.stateSnapshot : new Uint8Array(H.work),
      strokes: strokes,
      orig: strokes.length && eng.core.originalGrayData ? new Uint8Array(eng.core.originalGrayData) : null
    };
    return true;
  }

  function commitHostEdit(label) {
    var before = H.pendingBefore;
    H.pendingBefore = null;
    if (!before || !H.work) return false;
    // 有些笔触改变了中间值，最终却又恢复原值；不要烘焙或写入空历史。
    var i = 0;
    while (i < H.work.length && H.work[i] === before.work[i]) i++;
    if (i === H.work.length) return false;
    var target = editTarget(), after = new Uint8Array(H.work);
    syncBaselineToEngine(H.work, true, target);
    function refresh(snapshot, kind) {
      if (H.engine !== target.engine) return;
      H.stateSnapshot = snapshot;
      H.lastActionKind = kind || 'px';
      updateUndoUi();
    }
    var entry = {
      label: label,
      undo: function () {
        if (H.engine === target.engine) H.pxLabels.pop();
        var eng = target.engine;
        if (before.strokes.length && before.orig) {
          writeOriginal(target, before.orig);
          eng.strokes = before.strokes.slice();
          eng.rebuildFromStrokes();
          afterEdit(target, before.work);
          refresh(null, before.prevKind);
        } else {
          syncBaselineToEngine(before.work, true, target);
          refresh(before.work, before.prevKind);
        }
      },
      redo: function () {
        syncBaselineToEngine(after, true, target);
        if (H.engine === target.engine) H.pxLabels.push(label);
        refresh(after);
      }
    };
    var hist = findHostHistory();
    if (hist) hist.push(entry);
    else {
      H.fallbackPxUndo.push(entry);
      if (H.fallbackPxUndo.length > (H.work.length > 2600000 ? 6 : 20)) { H.fallbackPxUndo.shift(); H.pxLabels.shift(); }
    }
    H.pxLabels.push(label);
    refresh(after);
    return true;
  }

  /* --------------------------------------------------- fiber / 引擎定位 */
  function findWorkspace() { return document.querySelector('[class*="_workspace_"]'); }

  function findQye(ws) {
    if (!ws) return null;
    var key = null, keys = Object.keys(ws);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber$') === 0) { key = keys[i]; break; }
    }
    if (!key) return null;
    var root = ws[key];

    /* 5.0.5 起组件名被压缩（Qye → rV/其它），名字匹配不可靠。
       改为按 props 签名找：带 engineRef.current.core 的那个组件就是高度图引擎宿主。 */
    function looksLikeEngineHost(f) {
      if (!f || typeof f.type !== 'function') return false;
      var p = f.memoizedProps;
      if (!p || !p.engineRef) return false;
      var e = p.engineRef.current;
      return !!(e && e.core);
    }
    var up = root, n = 0;
    while (up && n++ < 24) {
      if (looksLikeEngineHost(up)) return up;
      var d = (function walk(node, depth) {
        for (var x = node; x; x = x.sibling) {
          if (depth > 10) return null;
          if (looksLikeEngineHost(x)) return x;
          var r = walk(x.child, depth + 1);
          if (r) return r;
        }
        return null;
      })(up.child, 0);
      if (d) return d;
      up = up.return;
    }

    /* 老命名兜底（4.x：Qye） */
    function walk(node, depth) {
      for (var n2 = node; n2; n2 = n2.sibling) {
        if (depth > 16) return null;
        if (typeof n2.type === 'function' && n2.type.name === 'Qye') return n2;
        var r = walk(n2.child, depth + 1);
        if (r) return r;
      }
      return null;
    }
    return walk(root, 0);
  }

  function findTransformRef(fiber) {
    var h = fiber && fiber.memoizedState, i = 0;
    while (h && i < 40) {
      var v = h.memoizedState;
      if (v && typeof v === 'object' && v.current && typeof v.current.scale === 'number') return v;
      h = h.next; i++;
    }
    return null;
  }

  function getView() {
    var ref = findTransformRef(H.fiber);
    return ref ? ref.current : null;
  }

  function getCanvas() {
    var fiber = H.fiber;
    if (fiber && fiber.memoizedState && fiber.memoizedState.memoizedState &&
        fiber.memoizedState.memoizedState.current &&
        fiber.memoizedState.memoizedState.current.tagName === 'CANVAS') {
      return fiber.memoizedState.memoizedState.current;
    }
    return document.querySelector('canvas[class*="_displayCanvas_"]');
  }

  /* ------------------------------------------------------- attach / 同步 */
  function attach() {
    var ws = findWorkspace();
    if (!ws) return false;
    var fiber = findQye(ws);
    if (!fiber) return false;
    var props = fiber.memoizedProps || {};
    var engine = props.engineRef && props.engineRef.current;
    if (!engine || !engine.core) return false;
    if (H.attached && engine === H.engine && H.canvas && H.canvas.isConnected && getCanvas() === H.canvas) {
      H.fiber = fiber; H.props = props;
      return true;
    }

    detach(false);

    H.fiber = fiber;
    H.props = props;
    H.engine = engine;
    H.core = engine.core;
    H.gl = safe(function () { return engine.core.getGL(); });
    H.canvas = getCanvas();
    H.initialFilter = H.canvas && H.canvas.style.filter;
    H.initialCursor = H.canvas && H.canvas.style.cursor;
    if (!H.canvas) { detach(false); return false; }

    if (!syncFromEngine(true)) { detach(false); return false; }
    H.attached = true;
    var session = ++H.session;
    // 进入高度图精修页时，自动收起画布页残留的「3D 浮雕」浮窗，避免多窗打架挡住画面
    try {
      if (window.__EM_CRAFT_FORGE && window.__EM_CRAFT_FORGE.state && window.__EM_CRAFT_FORGE.state.open &&
          typeof window.__EM_CRAFT_FORGE.close === 'function') {
        window.__EM_CRAFT_FORGE.close();
      }
    } catch (_) {}
    getThickMm(true);
    hookEngine();
    bindEvents();
    ensureOverlay();
    ensureZoomBar();
    ensure3DNotice();
    var stalePv3d = document.getElementById('em-mh-pv3d-bar');
    if (stalePv3d) stalePv3d.remove();
    ensure3DPan();
    bindContainerResize();
    applyEnhance();
    showPanel();
    bindHostModeButtons();
    startRaf();
    [250, 900, 1800].forEach(function (ms) {
      setTimeout(function () {
        if (H.session === session) {
          safe(ensure3DPan);
          safe(hook3DScene);
          safe(update3DNotice);
          if (S.smooth3D) safe(applySmooth3DPreview);
        }
      }, ms);
    });
    if (S.colorWin) showColorWinSoon();
    else acquireColor(false);
    H.colorRetries = [450, 1400, 2800].map(function (ms) {
      return setTimeout(function () {
        if (H.session === session && !H.colorCanvas) acquireColor(false);
      }, ms);
    });
    console.log(TAG, 'attached ' + H.W + 'x' + H.H);
    return true;
  }

  function detach(keepPanel) {
    if (H.selDrag) safe(commitSelHeight);
    if (H.stroke) safe(endStroke);
    ++H.session;
    H.lastWand = null;
    if (H.wandFrame) cancelAnimationFrame(H.wandFrame);
    if (H.wandTimer) clearTimeout(H.wandTimer);
    H.wandFrame = 0; H.wandTimer = 0;
    if (H.rafId) { cancelAnimationFrame(H.rafId); H.rafId = 0; }
    if (H.resizeObserver) { H.resizeObserver.disconnect(); H.resizeObserver = null; }
    if (H.unhookRedraw) H.unhookRedraw();
    if (H.unhookEngine) H.unhookEngine();
    if (H.syncTimer) clearTimeout(H.syncTimer);
    if (H.pvTimer) clearTimeout(H.pvTimer);
    if (H.colorRetries) H.colorRetries.forEach(clearTimeout);
    H.syncTimer = H.pvTimer = H.pvAt = 0;
    H.colorRetries = null;
    H.layoutSig = null;
    H.prevX = H.prevY = undefined;
    S.lastInfo = '';
    H.container = null;
    H.colorRequest = null;
    hideColorWin();
    H.colorCanvas = H.colorData = null; H.colorW = H.colorH = 0;
    S.cwZoom = S.cwPanX = S.cwPanY = 0;
    H.cwFitted = false;
    unbindEvents();
    unhook3DScene();
    teardown3DPan();
    restoreEnhance();
    if (UI.zoomHost) { UI.zoomHost.remove(); UI.zoomHost = UI.zoomValue = null; }
    if (UI.noticeHost) { UI.noticeHost.remove(); UI.noticeHost = null; }
    var leftoverNotice = document.getElementById('em-mh-3d-notice');
    if (leftoverNotice) leftoverNotice.remove();
    if (UI.pv3dHost) { UI.pv3dHost.remove(); UI.pv3dHost = UI.pv3dShadow = null; }
    var leftoverPv3d = document.getElementById('em-mh-pv3d-bar');
    if (leftoverPv3d) leftoverPv3d.remove();
    if (H.ov) H.ov.remove();
    H.ov = H.ovCtx = H.ovRect = null;
    H.ovW = H.ovH = 0;
    H.anchor = null;
    H.sel = null; H.selCount = 0; H.selBox = null; H.selAvg = 0; H.selDrag = null;
    H.selVer++;
    dropSelLayers();
    clearHover();
    H.selContour = {}; H.cwContour = {}; H.hoverContour = {};
    H.edge = H.edgeCanvas = H.scRgb = null; H.scSig = ''; H.workSmall = null; H.workSmallVer = -1;
    H.edgeVer = H.edgeCanvasVer = -1;
    H.work = null; H.selUndo = []; H.fallbackPxUndo = []; H.pxLabels = [];
    H.stroke = H.drag = null;
    H.attached = false;
    H.lastActionKind = 'px';
    H.history = H.pendingBefore = H.stateSnapshot = null;
    H.fiber = H.props = H.engine = H.core = H.gl = H.canvas = null;
    H.yeEl = null;
    H.modeBtns = [];
    H.cwSpace = false;
    // A09: 切换或离开高度图编辑目标时立刻清空 SAM 会话，杜绝把上一张图的 geoKey / 掩码带入新图
    H.samGeoKey = null;
    H.samPoints = [];
    H.samMaskId = null;
    H.samMaskImg = null;
    H.samMaskStats = null;
    H.samEdits = [];
    H.samTargetSig = '';
    if (!keepPanel) hidePanel();
  }

  function hookEngine() {
    var eng = H.engine;
    var cleanups = [];
    ['endStroke', 'removeLastStroke', 'rebuildFromStrokes'].forEach(function (name) {
      var original = eng[name];
      if (typeof original !== 'function') return;
      var own = Object.prototype.hasOwnProperty.call(eng, name);
      function wrapped() {
        var r = original.apply(this, arguments);
        if (H.attached && H.engine === eng) {
          if (name === 'endStroke') { H.lastActionKind = 'px'; H.pxLabels.push('原生画笔'); }
          if (name === 'removeLastStroke') H.pxLabels.pop();
          H.lastWand = null;
          H.stateSnapshot = null;
          scheduleSync();
        }
        return r;
      }
      eng[name] = wrapped;
      cleanups.push(function () {
        if (eng[name] === wrapped) {
          if (own) eng[name] = original;
          else delete eng[name];
        }
      });
    });
    H.unhookEngine = function () { cleanups.forEach(function (fn) { fn(); }); H.unhookEngine = null; };
  }

  function scheduleSync() {
    if (H.syncTimer) clearTimeout(H.syncTimer);
    H.syncTimer = setTimeout(function () {
      H.syncTimer = 0;
      syncFromEngine(false);
    }, 90);
  }

  function syncFromEngine(initial) {
    if (!H.engine) return false;
    var buf = safe(function () { return readGrayTopDown(); });
    if (!buf || !buf.gray) return false;
    var sizeChanged = H.W !== buf.width || H.H !== buf.height;
    H.W = buf.width; H.H = buf.height;
    H.work = buf.gray;
    H.stateSnapshot = null;   // 外部改动过，快照失效
    markPixelsChanged();
    clearHover();
    if (initial || sizeChanged) {
      H.sel = null; H.selCount = 0; H.selVer++;
      dropSelLayers();
      H.selUndo = []; H.fallbackPxUndo = []; H.pxLabels = []; H.lastActionKind = 'px';
    }
    H.overlayDirty = true;
    refreshSelStats();
    updateUndoUi();
    return true;
  }

  /* ------------------------------------------- 像素读写（自上而下行序） */
  // 注意：宿主自带的 readLocalCommittedBuffer() 会把行序上下翻转，而屏幕显示
  // 和 core.export() 用的都是「第 0 行 = 图像顶行」。为了点击位置、画面、
  // 保存出来的 PNG 三者一致，这里自己读/写，统一用自上而下的行序。
  function glOf() {
    if (H.gl) return H.gl;
    H.gl = safe(function () { return H.engine.core.getGL(); });
    return H.gl;
  }

  function readGrayTopDown() {
    var eng = H.engine, core = eng && eng.core, gl = glOf();
    if (!core || !gl || !eng.localCommittedFBO) return null;
    var W = core.imgWidth, Hh = core.imgHeight;
    var raw = new Uint8Array(W * Hh * 4);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, eng.localCommittedFBO.fb);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    gl.readPixels(0, 0, W, Hh, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    var out = new Uint8Array(W * Hh);
    for (var i = 0, n = W * Hh; i < n; i++) out[i] = raw[i * 4];
    return { gray: out, width: W, height: Hh };
  }

  function markPixelsChanged() { H.pixVer++; H.lastWand = null; }

  /* ------------------------------------------- 右侧彩色 / 3D 预览联动 */
  // 宿主的 3D 预览由组件 $ye 负责，它有一个 useEffect(..., [updateTrigger])：
  //   readGrayBuffer() → scene.updateFromBuffer(gray, {id,thickness}, normalMap) → getMaxGray
  // 原生笔刷每画一笔都会让 updateTrigger+1 触发它；我们直接改 FBO 绕过了 React，
  // 所以这里找到那个 effect 并调用它的 create()——等于用宿主自己的路径刷新预览，
  // 打印预览/成品与画布保持一致。
  function findYeFiber() {
    var el = document.querySelector('[class*="_canvas3DContainer_"]') ||
      (document.querySelector('[class*="_textureSceneWarp_"]') || {}).parentElement;
    if (!el) return null;
    var f = null;
    for (var g = 0; g < 6 && el; g++) {
      var k = Object.keys(el).find(function (x) { return x.indexOf('__reactFiber$') === 0; });
      if (k) { f = el[k]; break; }
      el = el.parentElement;
    }
    if (!f) return null;
    var n = 0;
    while (f && n < 60) {
      // 4.x: 组件名 $ye；5.0.5: 名字被压缩（实测 rV），靠 props 签名识别
      // props = { inkModeData, engineRef, updateTrigger, switchKey, activeObjId, onMaxGrayValueChange }
      var p = f.memoizedProps;
      var byName = f.type && typeof f.type !== 'string' &&
        (f.type.name === '$ye' || f.type.displayName === '$ye');
      var byProps = !!(p && typeof p.updateTrigger !== 'undefined' && 'engineRef' in p);
      if (byName || byProps) return f;
      f = f.return; n++;
    }
    return null;
  }

  function findTextureScene() {
    var ye = safe(findYeFiber);
    if (!ye) return null;
    function checkFiber(f) {
      if (!f || !f.memoizedState) return null;
      var h = f.memoizedState, i = 0;
      while (h && i++ < 60) {
        var v = h.memoizedState;
        if (v && typeof v === 'object') {
          var cand = (v.current && typeof v.current === 'object') ? v.current : v;
          if (cand && cand.scene && Array.isArray(cand.scene.children) && typeof cand.updateFromBuffer === 'function') {
            return { ts: cand, props: ye.memoizedProps || {} };
          }
        }
        h = h.next;
      }
      return null;
    }
    var found = checkFiber(ye);
    if (found) return found;
    // 顺查子 Fiber（TextureScene 实例可能挂在子组件 ref 上）
    var stack = [ye.child], seen = 0;
    while (stack.length && seen++ < 80) {
      var cur = stack.pop();
      if (!cur) continue;
      found = checkFiber(cur);
      if (found) return found;
      if (cur.sibling) stack.push(cur.sibling);
      if (cur.child) stack.push(cur.child);
    }
    return null;
  }

  /* ---------------- 3D 预览位深重构平滑（兼容 Studio 5.2.4 GPU Float32 uGrayMap 与 5.0.5 网格）
     根因：Studio 5.2.4 虽用 Float32Array (uGrayMap) 做 GPU 顶点位移和片元法线求导，但直接灌入了
     未平滑的 8-bit 整数 (0..255/255) 且 normalMap 用 NearestFilter，导致斜光下出现假同心圆木纹。
     本方案采用「有界残差位深重构」：对 uGrayMap 做掩码归一化平滑，但把单像素修正严格钳位在
     ±2.2/255 内——彻底消除 8-bit 整数平台台阶，同时 99%+ 保留发丝/五官锐利浮雕细节，绝不改 H.work！ */
  function get3DMeshEntry(hit) {
    if (!hit || !hit.ts) return null;
    var ts = hit.ts, props = hit.props || {};
    var actId = props.activeObjId != null ? String(props.activeObjId) : '';
    // Studio 5.2.4+: ts._meshMap (Map<objId, { mesh, material, geometry }>)
    if (ts._meshMap && typeof ts._meshMap.get === 'function') {
      var entry = actId ? ts._meshMap.get(actId) : null;
      if (!entry && ts._meshMap.size > 0) {
        ts._meshMap.forEach(function (v) { if (!entry && v && v.geometry) entry = v; });
      }
      if (entry && entry.geometry) {
        return { kind: 'ecs524', ts: ts, entry: entry, geom: entry.geometry, mat: entry.material, props: props };
      }
    }
    // Studio 5.0.5 fallback: ts.scene.children
    var children = (ts.scene && ts.scene.children) || [];
    var mesh = null;
    for (var ci = 0; ci < children.length; ci++) {
      var ch = children[ci];
      if (!ch || !ch.geometry || !ch.geometry._size) continue;
      if (actId && String(ch._id) === actId) { mesh = ch; break; }
      if (ch._type === 'texture') mesh = ch;
    }
    if (mesh && mesh.geometry) {
      return { kind: 'three505', ts: ts, mesh: mesh, geom: mesh.geometry, mat: mesh.material, props: props };
    }
    return null;
  }

  // O(N) 掩码归一化盒滤波（只对前景 >0 像素平均，外缘透明底 0 严格锁死不晕边）
  function maskedBoxBlurF32(src, W, Hh, r) {
    var n = W * Hh;
    var tmpS = new Float32Array(n), tmpC = new Uint16Array(n);
    var out = new Float32Array(n);
    var x, y, row, accS, accC, x0, x1, y0, y1, v;
    for (y = 0; y < Hh; y++) {
      row = y * W; accS = 0; accC = 0;
      for (x = 0; x <= r && x < W; x++) { v = src[row + x]; if (v > 0) { accS += v; accC++; } }
      for (x = 0; x < W; x++) {
        x0 = x - r; x1 = x + r;
        if (x > 0) {
          if (x1 < W) { v = src[row + x1]; if (v > 0) { accS += v; accC++; } }
          if (x0 - 1 >= 0) { v = src[row + x0 - 1]; if (v > 0) { accS -= v; accC--; } }
        }
        if (src[row + x] > 0 && accC > 0) { tmpS[row + x] = accS / accC; tmpC[row + x] = 1; }
      }
    }
    for (x = 0; x < W; x++) {
      accS = 0; accC = 0;
      for (y = 0; y <= r && y < Hh; y++) { var i0 = y * W + x; if (tmpC[i0]) { accS += tmpS[i0]; accC++; } }
      for (y = 0; y < Hh; y++) {
        y0 = y - r; y1 = y + r;
        if (y > 0) {
          if (y1 < Hh) { var ia = y1 * W + x; if (tmpC[ia]) { accS += tmpS[ia]; accC++; } }
          if (y0 - 1 >= 0) { var ib = (y0 - 1) * W + x; if (tmpC[ib]) { accS -= tmpS[ib]; accC--; } }
        }
        var cur = y * W + x;
        if (src[cur] > 0 && accC > 0) out[cur] = accS / accC;
      }
    }
    return out;
  }

  function notify3DScene(ts) {
    try {
      if (ts && typeof ts._notifyPreviewActivity === 'function') ts._notifyPreviewActivity();
      else if (ts && typeof ts.doRender === 'function') ts.doRender();
    } catch (_) {}
  }

  function applySmooth3DOn524(info, enable) {
    var geom = info.geom, mat = info.mat, ts = info.ts;
    var dt = geom && geom._displacementTexture;
    if (!dt || !dt.image || !dt.image.data) return false;
    var arr = dt.image.data;
    var w = dt.image.width | 0, h = dt.image.height | 0;
    if (!(w > 8 && h > 8 && arr.length === w * h)) return false;

    // 检测当前数据是否已被宿主 updateFromBuffer 覆写为新高度图
    if (!dt.__emRawF32 || dt.__emRawF32.length !== arr.length || !dt.__emSmoothed) {
      dt.__emRawF32 = new Float32Array(arr);
      dt.__emSmoothF32 = null;
    }

    if (!enable) {
      arr.set(dt.__emRawF32);
      dt.__emSmoothed = false;
      dt.needsUpdate = true;
      if (mat && mat.normalMap && mat.normalMap.__emOrigFilter) {
        mat.normalMap.magFilter = mat.normalMap.__emOrigFilter.mag;
        mat.normalMap.minFilter = mat.normalMap.__emOrigFilter.min;
        mat.normalMap.needsUpdate = true;
      }
      notify3DScene(ts);
      return true;
    }

    if (!dt.__emSmoothF32 || dt.__emSmoothF32.length !== arr.length) {
      var raw = dt.__emRawF32;
      // 自适应平滑半径：足以跨过 8-bit 平缓斜面的单级平台（512px→r=3, 1580px→r=6, 2048px→r=7）
      var rad = clamp(Math.round(Math.max(w, h) / 280), 3, 8);
      var b1 = maskedBoxBlurF32(raw, w, h, rad);
      var b2 = maskedBoxBlurF32(b1, w, h, Math.max(2, rad - 1));
      var out = new Float32Array(arr.length);
      // 有界残差位深重构（±2.2 LSB）：彻底抹平 8-bit 整数同心圆台阶，同时 99% 保护发丝/眼眸锐利边缘！
      var maxDelta = 2.2 / 255.0;
      for (var i = 0; i < raw.length; i++) {
        var rv = raw[i];
        if (rv <= 0) { out[i] = 0; continue; }
        var diff = b2[i] - rv;
        if (diff > maxDelta) diff = maxDelta;
        else if (diff < -maxDelta) diff = -maxDelta;
        var nv = rv + diff;
        out[i] = nv < 0 ? 0 : (nv > 1 ? 1 : nv);
      }
      dt.__emSmoothF32 = out;
    }

    arr.set(dt.__emSmoothF32);
    dt.__emSmoothed = true;
    dt.magFilter = 1006; // THREE.LinearFilter
    dt.minFilter = 1006;
    dt.needsUpdate = true;
    if (mat && mat.normalMap) {
      if (!mat.normalMap.__emOrigFilter) {
        mat.normalMap.__emOrigFilter = { mag: mat.normalMap.magFilter, min: mat.normalMap.minFilter };
      }
      mat.normalMap.magFilter = 1006;
      mat.normalMap.minFilter = 1006;
      mat.normalMap.needsUpdate = true;
    }
    notify3DScene(ts);
    return true;
  }

  function unhook3DScene() {
    var hk = H.ts3dHook;
    if (!hk) return;
    H.ts3dHook = null;
    try {
      for (var i = 0; i < hk.cleanups.length; i++) hk.cleanups[i]();
    } catch (_) {}
  }

  // 轻量挂钩 TextureScene.updateFromBuffer / updateGrayBuffer：宿主原生调厚度/亮暗/画笔刷新后自动同步平滑预览
  function hook3DScene() {
    var hit = safe(findTextureScene);
    if (!hit || !hit.ts) return false;
    var ts = hit.ts;
    if (H.ts3dHook && H.ts3dHook.ts === ts) return true;
    unhook3DScene();
    var cleanups = [];
    ['updateFromBuffer', 'updateGrayBuffer'].forEach(function (name) {
      var orig = ts[name];
      if (typeof orig !== 'function') return;
      var own = Object.prototype.hasOwnProperty.call(ts, name);
      function wrapped() {
        var r = orig.apply(this, arguments);
        if (H.attached && H.ts3dHook && H.ts3dHook.ts === ts) {
          // 宿主刚写入新的原始 8-bit uGrayMap，标记缓存失效并在开启 smooth3D 时即时重构
          try {
            if (ts._meshMap && typeof ts._meshMap.forEach === 'function') {
              ts._meshMap.forEach(function (ent) {
                var dt = ent && ent.geometry && ent.geometry._displacementTexture;
                if (dt) { dt.__emSmoothed = false; dt.__emSmoothF32 = null; }
              });
            }
          } catch (_) {}
          if (S.smooth3D) {
            safe(applySmooth3DPreview);
          }
        }
        return r;
      }
      ts[name] = wrapped;
      cleanups.push(function () {
        if (ts[name] === wrapped) {
          if (own) ts[name] = orig;
          else delete ts[name];
        }
      });
    });
    H.ts3dHook = { ts: ts, cleanups: cleanups };
    return true;
  }

  function applySmooth3DPreview() {
    if (!H.attached) return false;
    var hit = safe(findTextureScene);
    var info = get3DMeshEntry(hit);
    if (!info) return false;
    if (info.kind === 'ecs524') {
      return applySmooth3DOn524(info, S.smooth3D);
    }
    if (!S.smooth3D) return false;
    var ts = info.ts, mesh = info.mesh;
    if (!mesh || !mesh.geometry || !mesh.geometry.attributes || !mesh.geometry.attributes.position) return false;

    var bufObj = H.work && H.W > 0 && H.H > 0 ? { gray: H.work, width: H.W, height: H.H } : safe(readGrayBuffer);
    if (!bufObj || !bufObj.gray) return false;
    var gray = bufObj.gray, W = bufObj.width, Hh = bufObj.height;

    var sc = Math.min(1, 512 / Math.max(W, Hh));
    var sw = Math.max(16, Math.round(W * sc));
    var sh = Math.max(16, Math.round(Hh * sc));
    var srcF = new Float32Array(sw * sh);
    var msk = new Uint8Array(sw * sh);
    var maxV = 0;
    for (var y = 0; y < sh; y++) {
      var sy = Math.min(Hh - 1, Math.round((y + 0.5) * Hh / sh - 0.5));
      var sRow = sy * W, dRow = y * sw;
      for (var x = 0; x < sw; x++) {
        var sx = Math.min(W - 1, Math.round((x + 0.5) * W / sw - 0.5));
        var v = gray[sRow + sx];
        if (v > 0) {
          var vf = v / 255.0;
          srcF[dRow + x] = vf;
          msk[dRow + x] = 1;
          if (vf > maxV) maxV = vf;
        }
      }
    }
    if (maxV <= 0.004) return false;
    var smF = maskedBoxBlurF32(maskedBoxBlurF32(srcF, sw, sh, 2), sw, sh, 2);

    var posArr = mesh.geometry.attributes.position.array;
    var gSize = mesh.geometry._size;
    var gw = gSize.width, gh = gSize.height;
    var curMaxZ = 0;
    for (var zi = 2; zi < posArr.length; zi += 3) {
      if (posArr[zi] > curMaxZ) curMaxZ = posArr[zi];
    }
    var zScale = curMaxZ > 1e-4 ? (curMaxZ / maxV) : ((10 / (ts.widthMM || 335)) * 2.5 / maxV);
    for (var gy = 0; gy < gh; gy++) {
      var fy = (gy / Math.max(1, gh - 1)) * (sh - 1);
      var iy0 = fy | 0, iy1 = Math.min(sh - 1, iy0 + 1), wy = fy - iy0;
      for (var gx = 0; gx < gw; gx++) {
        var o = (gy * gw + gx) * 3;
        if (gx === 0 || gx === gw - 1 || gy === 0 || gy === gh - 1) { posArr[o + 2] = 0; continue; }
        var fx = (gx / Math.max(1, gw - 1)) * (sw - 1);
        var ix0 = fx | 0, ix1 = Math.min(sw - 1, ix0 + 1), wx = fx - ix0;
        var v00 = smF[iy0 * sw + ix0], v10 = smF[iy0 * sw + ix1];
        var v01 = smF[iy1 * sw + ix0], v11 = smF[iy1 * sw + ix1];
        var hVal = (v00 * (1 - wx) + v10 * wx) * (1 - wy) + (v01 * (1 - wx) + v11 * wx) * wy;
        posArr[o + 2] = hVal * zScale;
      }
    }
    mesh.geometry.attributes.position.needsUpdate = true;
    if (typeof mesh.geometry.computeVertexNormals === 'function') {
      try { mesh.geometry.computeVertexNormals(); } catch (_) {}
    }

    if (mesh.material && mesh.material.normalMap) {
      try {
        var oldNm = mesh.material.normalMap;
        var DataTexCtor = oldNm.constructor;
        var nData = new Uint8Array(sw * sh * 4);
        var nStrength = 1.65;
        for (var ny = 0; ny < sh; ny++) {
          var ym = ny > 0 ? ny - 1 : ny, yp = ny + 1 < sh ? ny + 1 : ny;
          for (var nx = 0; nx < sw; nx++) {
            var xm = nx > 0 ? nx - 1 : nx, xp = nx + 1 < sw ? nx + 1 : nx;
            var pi = (ny * sw + nx) * 4;
            if (!msk[ny * sw + nx]) {
              nData[pi] = 128; nData[pi + 1] = 128; nData[pi + 2] = 255; nData[pi + 3] = 255;
              continue;
            }
            var tl = smF[ym * sw + xm], tc = smF[ym * sw + nx], tr = smF[ym * sw + xp];
            var ml = smF[ny * sw + xm],                         mr = smF[ny * sw + xp];
            var bl = smF[yp * sw + xm], bc = smF[yp * sw + nx], br = smF[yp * sw + xp];
            var dX = (tr + 2 * mr + br - tl - 2 * ml - bl) * nStrength;
            var dY = (bl + 2 * bc + br - tl - 2 * tc - tr) * nStrength;
            var invL = 1.0 / Math.sqrt(dX * dX + dY * dY + 1.0);
            nData[pi]     = clamp(Math.round((-dX * invL * 0.5 + 0.5) * 255), 0, 255);
            nData[pi + 1] = clamp(Math.round(( dY * invL * 0.5 + 0.5) * 255), 0, 255);
            nData[pi + 2] = clamp(Math.round(( invL * 0.5 + 0.5) * 255), 0, 255);
            nData[pi + 3] = 255;
          }
        }
        var fmt = oldNm.format || 1023;
        var nextNm = new DataTexCtor(nData, sw, sh, fmt);
        nextNm.flipY = false;
        nextNm.magFilter = 1006;
        nextNm.minFilter = 1006;
        nextNm.needsUpdate = true;
        mesh.material.normalMap = nextNm;
        mesh.material.needsUpdate = true;
        try { oldNm.dispose(); } catch (_) {}
      } catch (_) {}
    }
    notify3DScene(ts);
    return true;
  }

  function setSmooth3D(on) {
    S.smooth3D = !!on;
    setPressed($('smooth-3d'), S.smooth3D);
    var ok = safe(applySmooth3DPreview);
    if (!ok) refreshColorPreview();
    toast(S.smooth3D ? '3D 预览：已开启实印平滑（消除 8-bit 假层纹，不改高度图）' : '3D 预览：已切回原始 8-bit 台阶', 1800);
  }

  function updatePreview3DBar() { /* v5.1 已移除顶部 3D 观感切换条 */ }
  function ensurePreview3DBar() { /* v5.1 已移除顶部 3D 观感切换条 */ }

  /* ------------------------------ 3D 实物预览自由拖动平移（v5.1）
     支持与左侧高度图 / 彩图参考完全一致的交互习惯：
       - 中键拖动 / 右键拖动：直接自由平移 3D 实物预览
       - 空格+左键 / Ctrl+左键 / Shift+左键：自由平移 3D 实物预览
       - 滚轮缩放：以鼠标指针位置为中心缩放（dollyToCursor）
       - 中键双击：平滑复位视角中心
     同时兼容 Studio 5.2.4 (camera-controls) 与 5.0.5 (Three.js OrbitControls) */
  function find3DControls() {
    var hit = safe(findTextureScene);
    if (!hit || !hit.ts) return null;
    var ts = hit.ts;
    var eng = ts._runtime && ts._runtime.engine;
    if (eng && Array.isArray(eng._sortedSystems)) {
      for (var i = 0; i < eng._sortedSystems.length; i++) {
        var sys = eng._sortedSystems[i];
        if (sys && sys.controls && sys.controls.mouseButtons) {
          var cv = ts.textureCanvas || sys.controls._domElement || (findVisible3DBox() && findVisible3DBox().querySelector('canvas'));
          return { kind: 'camctrl', ts: ts, sys: sys, ctrl: sys.controls, canvas: cv };
        }
      }
    }
    if (ts.controls) {
      var cv2 = ts.textureCanvas || (ts.renderer && ts.renderer.domElement) || (findVisible3DBox() && findVisible3DBox().querySelector('canvas'));
      return { kind: 'orbit', ts: ts, sys: null, ctrl: ts.controls, canvas: cv2 };
    }
    return null;
  }

  function apply3DPanConfig(info) {
    if (!info || !info.ctrl) return false;
    if (info.kind === 'camctrl') {
      var c = info.ctrl;
      // ACTION.ROTATE = 1, ACTION.TRUCK = 2, ACTION.DOLLY = 16
      if (c.mouseButtons) {
        if (c.mouseButtons.middle !== 2) c.mouseButtons.middle = 2;
        if (c.mouseButtons.right !== 2) c.mouseButtons.right = 2;
      }
      if (c.dollyToCursor !== true) c.dollyToCursor = true;
      if (typeof c.truckSpeed === 'number' && c.truckSpeed < 2.2) c.truckSpeed = 2.2;
      return true;
    }
    if (info.kind === 'orbit') {
      info.ctrl.enablePan = true;
      if ('screenSpacePanning' in info.ctrl) info.ctrl.screenSpacePanning = true;
      return true;
    }
    return false;
  }

  function teardown3DPan() {
    var p = H.pan3d;
    if (!p) return;
    H.pan3d = null;
    try {
      if (p.canvas) {
        p.canvas.removeEventListener('pointerdown', p.onDown, true);
        p.canvas.removeEventListener('contextmenu', p.onCtx, true);
        p.canvas.removeEventListener('auxclick', p.onAux, true);
        p.canvas.removeEventListener('dblclick', p.onDbl, true);
        if (p.canvas.style.cursor === 'grab' || p.canvas.style.cursor === 'grabbing') p.canvas.style.cursor = '';
      }
      window.removeEventListener('pointerup', p.onUp, true);
      window.removeEventListener('pointercancel', p.onUp, true);
      window.removeEventListener('keydown', p.onKeyDown, true);
      window.removeEventListener('keyup', p.onKeyUp, true);
      window.removeEventListener('blur', p.onBlur);
      if (p.ctrl && p.ctrl.mouseButtons && p.origLeft != null) {
        p.ctrl.mouseButtons.left = p.origLeft;
      }
    } catch (_) {}
  }

  function ensure3DPan() {
    var info = find3DControls();
    if (!info || !info.ctrl) return false;
    apply3DPanConfig(info);
    var cv = info.canvas;
    if (!cv || !cv.isConnected) return true;
    if (H.pan3d && H.pan3d.canvas === cv && H.pan3d.ctrl === info.ctrl) return true;
    teardown3DPan();

    var ctrl = info.ctrl;
    var ts = info.ts;
    var origLeft = (ctrl.mouseButtons && typeof ctrl.mouseButtons.left === 'number') ? ctrl.mouseButtons.left : 1;
    var spaceDown = false;
    var panActive = false;
    var lastMidUp = 0;

    function isPanMod(e) {
      return !!(spaceDown || (e && (e.ctrlKey || e.metaKey || e.shiftKey)));
    }
    function setLeftPan(on) {
      if (info.kind === 'camctrl' && ctrl.mouseButtons) {
        ctrl.mouseButtons.left = on ? 2 : origLeft;
      }
    }
    function notify3D() {
      try { if (ts && typeof ts._notifyPreviewActivity === 'function') ts._notifyPreviewActivity(); } catch (_) {}
    }
    function resetTarget() {
      try {
        if (typeof ctrl.setTarget === 'function') ctrl.setTarget(0, 0, 0, true);
        else if (ctrl.target && typeof ctrl.target.set === 'function') { ctrl.target.set(0, 0, 0); if (ctrl.update) ctrl.update(); }
        notify3D();
        toast('3D 预览视角已回中', 1400);
      } catch (_) {}
    }

    function onDown(e) {
      apply3DPanConfig(info);
      if (e.button === 1 || e.button === 2) {
        panActive = true;
        cv.style.cursor = 'grabbing';
        if (e.button === 1) e.preventDefault();
        notify3D();
      } else if (e.button === 0 && isPanMod(e)) {
        panActive = true;
        setLeftPan(true);
        cv.style.cursor = 'grabbing';
        notify3D();
      } else {
        setLeftPan(false);
      }
    }
    function onUp(e) {
      if (e && e.button === 1 && e.target === cv) {
        var t = now();
        if (t - lastMidUp < 360) { lastMidUp = 0; resetTarget(); }
        else lastMidUp = t;
      }
      if (panActive) {
        panActive = false;
        setLeftPan(spaceDown);
        cv.style.cursor = spaceDown ? 'grab' : '';
      }
    }
    function onCtx(e) { e.preventDefault(); }
    function onAux(e) { if (e.button === 1) e.preventDefault(); }
    function onDbl(e) {
      if (e.altKey || e.button === 1) { e.preventDefault(); resetTarget(); }
    }
    function onKeyDown(e) {
      if (e.code !== 'Space') return;
      var org = e.composedPath && e.composedPath()[0];
      if (org && (org.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(org.tagName))) return;
      if (!spaceDown) {
        spaceDown = true;
        setLeftPan(true);
        if (!panActive) cv.style.cursor = 'grab';
      }
    }
    function onKeyUp(e) {
      if (e.code !== 'Space') return;
      spaceDown = false;
      if (!panActive) {
        setLeftPan(false);
        cv.style.cursor = '';
      }
    }
    function onBlur() {
      spaceDown = false;
      panActive = false;
      setLeftPan(false);
      cv.style.cursor = '';
    }

    cv.addEventListener('pointerdown', onDown, true);
    cv.addEventListener('contextmenu', onCtx, true);
    cv.addEventListener('auxclick', onAux, true);
    cv.addEventListener('dblclick', onDbl, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onUp, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', onBlur);
    H.pan3d = {
      canvas: cv, ctrl: ctrl, origLeft: origLeft, resetTarget: resetTarget,
      onDown: onDown, onUp: onUp, onCtx: onCtx, onAux: onAux, onDbl: onDbl,
      onKeyDown: onKeyDown, onKeyUp: onKeyUp, onBlur: onBlur
    };
    return true;
  }

  function findVisible3DBox() {
    var list = document.querySelectorAll('[class*="_canvas3DContainer_"], [class*="_textureSceneWarp_"]');
    for (var i = 0; i < list.length; i++) {
      var r = list[i].getBoundingClientRect();
      if (r.width >= 180 && r.height >= 120) return list[i];
    }
    return null;
  }

  function refreshColorPreview() {
    if (!H.attached || !H.engine) return false;
    var ye = safe(findYeFiber);
    if (!ye || !ye.memoizedState) return false;
    var trig = ye.memoizedProps ? ye.memoizedProps.updateTrigger : undefined;
    var h = ye.memoizedState, i = 0, eff = null;
    while (h && i < 40) {
      var v = h.memoizedState;
      if (v && typeof v === 'object' && typeof v.create === 'function' &&
          v.deps && v.deps.length === 1 && v.deps[0] === trig) eff = v;  // 取最后一个匹配（[updateTrigger] 在源码里最后）
      h = h.next; i++;
    }
    if (!eff) return false;
    var ok = !!safe(function () { eff.create(); return true; }, false);
    if (S.smooth3D) {
      // 等宿主异步更新完几何体与法线贴图后叠加实印平滑法线
      setTimeout(function () { if (H.attached && S.smooth3D) safe(applySmooth3DPreview); }, 60);
      setTimeout(function () { if (H.attached && S.smooth3D) safe(applySmooth3DPreview); }, 260);
    }
    return ok;
  }

  function schedulePreview(force) {
    var t = now();
    if (!force && t - H.pvAt < 240) {
      if (H.pvTimer) return;
      H.pvTimer = setTimeout(function () {
        H.pvTimer = 0;
        H.pvAt = now();
        refreshColorPreview();
      }, 260);
      return;
    }
    H.pvAt = t;
    refreshColorPreview();
  }

  /* ------------------------------------------------------ 高性能工作网格与边缘（v5.0） */
  // 超大图（如 3544×4000 = 1400 万像素）在 <= 1024px 工作网格上做泛洪与边界提取，速度提升 ~15 倍且边缘精确到 <0.08mm
  function workGridDims(W, Hh, cap) {
    cap = cap || MAX_WORK_SIDE;
    var m = Math.max(W, Hh);
    if (m <= cap) return { w: W, h: Hh, scaled: false };
    var sc = cap / m;
    return { w: Math.max(16, Math.round(W * sc)), h: Math.max(16, Math.round(Hh * sc)), scaled: true };
  }

  function ensureWorkSmall() {
    var W = H.W, Hh = H.H, work = H.work;
    var dims = workGridDims(W, Hh, MAX_WORK_SIDE);
    if (!dims.scaled) return { buf: work, w: W, h: Hh, scaled: false };
    if (H.workSmall && H.workSmallW === dims.w && H.workSmallH === dims.h && H.workSmallVer === H.pixVer) {
      return { buf: H.workSmall, w: dims.w, h: dims.h, scaled: true };
    }
    var sw = dims.w, sh = dims.h;
    var out = (H.workSmall && H.workSmall.length === sw * sh) ? H.workSmall : new Uint8Array(sw * sh);
    var xMap = new Int32Array(sw);
    for (var x = 0; x < sw; x++) xMap[x] = Math.min(W - 1, Math.floor((x + 0.5) * W / sw));
    for (var y = 0; y < sh; y++) {
      var sRow = Math.min(Hh - 1, Math.floor((y + 0.5) * Hh / sh)) * W;
      var dRow = y * sw;
      for (var x2 = 0; x2 < sw; x2++) out[dRow + x2] = work[sRow + xMap[x2]];
    }
    H.workSmall = out; H.workSmallW = sw; H.workSmallH = sh; H.workSmallVer = H.pixVer;
    return { buf: out, w: sw, h: sh, scaled: true };
  }

  function upsampleMask(small, sw, sh, W, Hh) {
    if (sw === W && sh === Hh) {
      var cnt0 = 0;
      for (var i0 = 0; i0 < small.length; i0++) if (small[i0]) cnt0++;
      return { mask: small, count: cnt0 };
    }
    var out = new Uint8Array(W * Hh);
    var xMap = new Int32Array(W);
    for (var x = 0; x < W; x++) xMap[x] = Math.min(sw - 1, (x * sw / W) | 0);
    var cnt = 0;
    for (var y = 0; y < Hh; y++) {
      var sRow = Math.min(sh - 1, (y * sh / Hh) | 0) * sw;
      var dRow = y * W;
      for (var x2 = 0; x2 < W; x2++) {
        var v = small[sRow + xMap[x2]];
        if (v) { out[dRow + x2] = 1; cnt++; }
      }
    }
    return { mask: out, count: cnt };
  }

  function edgeThreshold() {
    return clamp(Math.round(150 - S.edgeSens * 1.35), 6, 200);
  }

  // 构建 3x3 轻柔高斯平滑后的原彩图工作网格（消除噪点与细碎褶皱干扰，供智能轮廓选择复用）
  function ensureSmoothColorGrid(W, Hh) {
    var cd = H.colorData, cw = H.colorW, ch = H.colorH;
    if (!cd || !(cw > 0 && ch > 0)) return null;
    var sig = cw + 'x' + ch + '@' + W + 'x' + Hh;
    if (H.scRgb && H.scSig === sig) return H.scRgb;
    var n = W * Hh;
    var raw = new Uint8Array(n * 4);
    var xMap = new Int32Array(W), yMap = new Int32Array(Hh);
    var sx = cw / W, sy = ch / Hh, x, y;
    for (x = 0; x < W; x++) xMap[x] = Math.min(cw - 1, Math.floor((x + 0.5) * sx));
    for (y = 0; y < Hh; y++) yMap[y] = Math.min(ch - 1, Math.floor((y + 0.5) * sy)) * cw;
    for (y = 0; y < Hh; y++) {
      var sRow = yMap[y], dRow = y * W;
      for (x = 0; x < W; x++) {
        var sp = (sRow + xMap[x]) * 4, dp = (dRow + x) * 4;
        raw[dp] = cd[sp]; raw[dp + 1] = cd[sp + 1]; raw[dp + 2] = cd[sp + 2]; raw[dp + 3] = cd[sp + 3];
      }
    }
    // 1-pass [1,2,1] 可分离 3x3 高斯平滑 RGB（Alpha 保持原始锐利轮廓）
    var tmp = new Uint8Array(n * 4);
    var out = new Uint8Array(n * 4);
    for (y = 0; y < Hh; y++) {
      var row = y * W;
      for (x = 0; x < W; x++) {
        var xm = x > 0 ? x - 1 : 0, xp = x < W - 1 ? x + 1 : W - 1;
        var p0 = (row + xm) * 4, p1 = (row + x) * 4, p2 = (row + xp) * 4;
        tmp[p1]     = (raw[p0]     + (raw[p1]     << 1) + raw[p2]     + 2) >> 2;
        tmp[p1 + 1] = (raw[p0 + 1] + (raw[p1 + 1] << 1) + raw[p2 + 1] + 2) >> 2;
        tmp[p1 + 2] = (raw[p0 + 2] + (raw[p1 + 2] << 1) + raw[p2 + 2] + 2) >> 2;
        tmp[p1 + 3] = raw[p1 + 3];
      }
    }
    for (y = 0; y < Hh; y++) {
      var ym = y > 0 ? y - 1 : 0, yp = y < Hh - 1 ? y + 1 : Hh - 1;
      var r0 = ym * W, r1 = y * W, r2 = yp * W;
      for (x = 0; x < W; x++) {
        var q0 = (r0 + x) * 4, q1 = (r1 + x) * 4, q2 = (r2 + x) * 4;
        out[q1]     = (tmp[q0]     + (tmp[q1]     << 1) + tmp[q2]     + 2) >> 2;
        out[q1 + 1] = (tmp[q0 + 1] + (tmp[q1 + 1] << 1) + tmp[q2 + 1] + 2) >> 2;
        out[q1 + 2] = (tmp[q0 + 2] + (tmp[q1 + 2] << 1) + tmp[q2 + 2] + 2) >> 2;
        out[q1 + 3] = tmp[q1 + 3];
      }
    }
    H.scRgb = out;
    H.scSig = sig;
    return out;
  }

  // 色相/色度加权感知色差：对同类色阴影过渡（如白丝高光→暗部）宽容，对微弱色相变化（如中性白丝→暖桃肤色→金发）极高灵敏！
  function chromaWeightedDist(r1, g1, b1, r2, g2, b2) {
    var y1 = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;
    var y2 = 0.299 * r2 + 0.587 * g2 + 0.114 * b2;
    var dy = y1 - y2;
    var dr = (r1 - y1) - (r2 - y2);
    var dg = (g1 - y1) - (g2 - y2);
    var db = (b1 - y1) - (b2 - y2);
    var dLum = dy * dy * 0.22;
    var dChr = (dr * dr + dg * dg + db * db) * 4.5;
    return Math.sqrt(dLum + dChr);
  }

  function edgeBarrier() {
    var wg = ensureWorkSmall();
    var W = wg.w, Hh = wg.h, work = wg.buf, n = W * Hh;
    var useColor = S.pickMode === 'colorEdge' && H.colorData && H.colorW > 0 && H.colorH > 0;
    // 轮廓灵敏度 0..100 -> 平滑多尺度感知梯度阈值（越大越灵敏）
    var thr = useColor ? clamp(Math.round(86 - S.edgeSens * 0.72), 10, 110) : edgeThreshold();
    var modeSig = useColor ? ('c3:' + H.colorW + 'x' + H.colorH + '@' + W + 'x' + Hh) : ('g:' + W + 'x' + Hh);
    if (!H.edge || H.edge.length !== n) { H.edge = new Uint8Array(n); H.edgeThr = -1; H.edgeVer = -1; H.edgeModeSig = ''; }
    if (H.edgeThr === thr && H.edgeVer === H.pixVer && H.edgeModeSig === modeSig) {
      return { buf: H.edge, grad: H.edgeD, thr: thr, w: W, h: Hh };
    }
    if (!H.edgeD || H.edgeD.length !== n) H.edgeD = new Uint8Array(n);
    var e = H.edge, d = H.edgeD;
    var x, y, row, i, v, t, dv;

    if (useColor) {
      var rgb = ensureSmoothColorGrid(W, Hh);
      var lum = new Float32Array(n);
      var wMin = 255, wMax = 0;
      for (i = 0; i < n; i++) {
        var lp = i * 4;
        lum[i] = 0.299 * rgb[lp] + 0.587 * rgb[lp + 1] + 0.114 * rgb[lp + 2];
        var wv = work[i];
        if (wv < wMin) wMin = wv;
        if (wv > wMax) wMax = wv;
      }
      var hasRelief = (wMax - wMin) > 12;
      // 三通道融合轮廓势场：
      //   1) 多尺度感知色差梯度（锐利线稿 + 柔光渐变边 + Alpha 透明轮廓）
      //   2) 四方向暗缝/谷底检测 min(L-, L+) - L（专抓相邻同色部位的 AO 夹缝如两腿/脚趾/膝盖与下巴，对平滑圆柱明暗过渡响应=0！）
      //   3) 3D 高度断崖（前景膝盖与后景脸部即使颜色接近也能精准切开）
      for (y = 0; y < Hh; y++) {
        row = y * W;
        var ym1 = y > 0 ? y - 1 : 0, yp1 = y < Hh - 1 ? y + 1 : Hh - 1;
        var ym2 = y > 1 ? y - 2 : 0, yp2 = y < Hh - 2 ? y + 2 : Hh - 1;
        var ym4 = y > 3 ? y - 4 : 0, yp4 = y < Hh - 4 ? y + 4 : Hh - 1;
        var ym5 = y > 4 ? y - 5 : 0, yp5 = y < Hh - 5 ? y + 5 : Hh - 1;
        var rm1 = ym1 * W, rp1 = yp1 * W, rm2 = ym2 * W, rp2 = yp2 * W, rm4 = ym4 * W, rp4 = yp4 * W, rm5 = ym5 * W, rp5 = yp5 * W;
        for (x = 0; x < W; x++) {
          i = row + x;
          var xm1 = x > 0 ? x - 1 : 0, xp1 = x < W - 1 ? x + 1 : W - 1;
          var xm2 = x > 1 ? x - 2 : 0, xp2 = x < W - 2 ? x + 2 : W - 1;
          var xm4 = x > 3 ? x - 4 : 0, xp4 = x < W - 4 ? x + 4 : W - 1;
          var xm5 = x > 4 ? x - 5 : 0, xp5 = x < W - 5 ? x + 5 : W - 1;
          var pL1 = (row + xm1) * 4, pR1 = (row + xp1) * 4;
          var pT1 = (rm1 + x) * 4,   pB1 = (rp1 + x) * 4;
          var pL2 = (row + xm2) * 4, pR2 = (row + xp2) * 4;
          var pT2 = (rm2 + x) * 4,   pB2 = (rp2 + x) * 4;
          var gx1 = chromaWeightedDist(rgb[pR1], rgb[pR1 + 1], rgb[pR1 + 2], rgb[pL1], rgb[pL1 + 1], rgb[pL1 + 2]) * 0.55;
          var gy1 = chromaWeightedDist(rgb[pB1], rgb[pB1 + 1], rgb[pB1 + 2], rgb[pT1], rgb[pT1 + 1], rgb[pT1 + 2]) * 0.55;
          var g1 = Math.sqrt(gx1 * gx1 + gy1 * gy1);
          var gx2 = chromaWeightedDist(rgb[pR2], rgb[pR2 + 1], rgb[pR2 + 2], rgb[pL2], rgb[pL2 + 1], rgb[pL2 + 2]) * 0.45;
          var gy2 = chromaWeightedDist(rgb[pB2], rgb[pB2 + 1], rgb[pB2 + 2], rgb[pT2], rgb[pT2 + 1], rgb[pT2 + 2]) * 0.45;
          var g2 = Math.sqrt(gx2 * gx2 + gy2 * gy2);
          var ga = Math.max(Math.abs(rgb[pR1 + 3] - rgb[pL1 + 3]), Math.abs(rgb[pB1 + 3] - rgb[pT1 + 3])) * 2.0;

          // 四方向暗谷线检测（r=2 抓细线稿与趾缝，r=4 抓柔和 AO 夹缝如膝盖/双腿交界）
          var lc = lum[i];
          var vh2 = Math.min(lum[row + xm2], lum[row + xp2]) - lc;
          var vv2 = Math.min(lum[rm2 + x], lum[rp2 + x]) - lc;
          var vd1 = Math.min(lum[rm2 + xm2], lum[rp2 + xp2]) - lc;
          var vd2 = Math.min(lum[rm2 + xp2], lum[rp2 + xm2]) - lc;
          var vh4 = Math.min(lum[row + xm4], lum[row + xp4]) - lc;
          var vv4 = Math.min(lum[rm4 + x], lum[rp4 + x]) - lc;
          var valley = Math.max(0, vh2, vv2, vd1, vd2, vh4 * 0.88, vv4 * 0.88) * 2.0;

          // 3D 高度图多尺度断崖辅助（r=2 抓锐利台阶 + r=5 抓圆角倒角后的前后遮挡断崖，平滑长肢斜坡不受影响）
          var gd = 0;
          if (hasRelief) {
            var hgx2 = Math.abs(work[row + xp2] - work[row + xm2]);
            var hgy2 = Math.abs(work[rp2 + x] - work[rm2 + x]);
            var hgx5 = Math.abs(work[row + xp5] - work[row + xm5]);
            var hgy5 = Math.abs(work[rp5 + x] - work[rm5 + x]);
            var gd2 = (hgx2 > hgy2 ? hgx2 : hgy2) * 1.25;
            var gd5 = (hgx5 > hgy5 ? hgx5 : hgy5) * 0.85;
            gd = gd2 > gd5 ? gd2 : gd5;
          }

          dv = g1 > g2 ? g1 : g2;
          if (ga > dv) dv = ga;
          if (valley > dv) dv = valley;
          if (gd > dv) dv = gd;
          d[i] = dv > 255 ? 255 : (dv | 0);
        }
      }
      // 1) 初筛强轮廓（要求有相邻支撑像素，自动滤掉孤立噪点）
      var rawE = new Uint8Array(n);
      for (y = 0; y < Hh; y++) {
        row = y * W;
        for (x = 0; x < W; x++) {
          i = row + x;
          if (d[i] < thr) continue;
          var nb = 0;
          if (x > 0 && d[i - 1] >= thr) nb++;
          if (x < W - 1 && d[i + 1] >= thr) nb++;
          if (y > 0 && d[i - W] >= thr) nb++;
          if (y < Hh - 1 && d[i + W] >= thr) nb++;
          if (nb >= 1) rawE[i] = 1;
        }
      }
      // 2) 1px 方向性断口桥接（闭合柔边轮廓上的针孔缺口，根治膝盖漏进脸部的串色！）
      var bridgeThr = Math.max(6, Math.round(thr * 0.48));
      for (y = 0; y < Hh; y++) {
        row = y * W;
        for (x = 0; x < W; x++) {
          i = row + x;
          if (rawE[i]) { e[i] = 1; continue; }
          if (d[i] < bridgeThr || x === 0 || x === W - 1 || y === 0 || y === Hh - 1) { e[i] = 0; continue; }
          var bridged =
            (rawE[i - 1] && rawE[i + 1]) ||
            (rawE[i - W] && rawE[i + W]) ||
            (rawE[i - W - 1] && rawE[i + W + 1]) ||
            (rawE[i - W + 1] && rawE[i + W - 1]);
          e[i] = bridged ? 1 : 0;
        }
      }
    } else {
      var R = 2;
      for (y = 0; y < Hh; y++) {
        row = y * W;
        for (x = 0; x < W; x++) {
          i = row + x; v = work[i]; dv = 0;
          if (x >= R) { t = work[i - R]; t = t > v ? t - v : v - t; dv = t; }
          if (x < W - R) { t = work[i + R]; t = t > v ? t - v : v - t; if (t > dv) dv = t; }
          if (y >= R) { t = work[i - R * W]; t = t > v ? t - v : v - t; if (t > dv) dv = t; }
          if (y < Hh - R) { t = work[i + R * W]; t = t > v ? t - v : v - t; if (t > dv) dv = t; }
          d[i] = dv > 255 ? 255 : dv;
        }
      }
      for (y = 0; y < Hh; y++) {
        row = y * W;
        for (x = 0; x < W; x++) {
          i = row + x;
          var cv = d[i];
          if (cv < thr) { e[i] = 0; continue; }
          var peakX = (x === 0 || cv >= d[i - 1]) && (x === W - 1 || cv >= d[i + 1]);
          var peakY = (y === 0 || cv >= d[i - W]) && (y === Hh - 1 || cv >= d[i + W]);
          if (!peakX && !peakY) { e[i] = 0; continue; }
          var nb2 = 0;
          if (x > 0 && d[i - 1] >= thr) nb2++;
          if (x < W - 1 && d[i + 1] >= thr) nb2++;
          if (y > 0 && d[i - W] >= thr) nb2++;
          if (y < Hh - 1 && d[i + W] >= thr) nb2++;
          e[i] = nb2 >= 2 ? 1 : 0;
        }
      }
    }
    H.edgeW = W; H.edgeH = Hh;
    H.edgeThr = thr;
    H.edgeVer = H.pixVer;
    H.edgeModeSig = modeSig;
    return { buf: e, grad: d, thr: thr, w: W, h: Hh };
  }

  // 自动填补选区内部微小孔洞与褶皱裂隙（保留真正大面积镂空，消除锯齿沟槽）
  function fillSmallMaskHoles(mask, W, Hh) {
    var x0 = W, y0 = Hh, x1 = -1, y1 = -1, selArea = 0, x, y, i;
    for (y = 0; y < Hh; y++) {
      var row = y * W;
      for (x = 0; x < W; x++) {
        if (mask[row + x]) {
          selArea++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (selArea < 16 || x1 <= x0 + 1 || y1 <= y0 + 1) return;
    // 在选区外接框四周扩 1px，做一次外部 4-连通泛洪，剩余未触及的 0 像素即为内部封孔
    var bx0 = Math.max(0, x0 - 1), by0 = Math.max(0, y0 - 1);
    var bx1 = Math.min(W - 1, x1 + 1), by1 = Math.min(Hh - 1, y1 + 1);
    var bw = bx1 - bx0 + 1, bh = by1 - by0 + 1, bn = bw * bh;
    var vis = new Uint8Array(bn);
    var q = new Int32Array(bn);
    var qh = 0, qt = 0;
    var push = function (lx, ly) {
      var bi = ly * bw + lx;
      if (vis[bi]) return;
      if (mask[(by0 + ly) * W + (bx0 + lx)]) return;
      vis[bi] = 1;
      q[qt++] = bi;
    };
    for (x = 0; x < bw; x++) { push(x, 0); push(x, bh - 1); }
    for (y = 1; y < bh - 1; y++) { push(0, y); push(bw - 1, y); }
    while (qh < qt) {
      var cur = q[qh++];
      var lx = cur % bw, ly = (cur / bw) | 0;
      if (lx > 0) push(lx - 1, ly);
      if (lx + 1 < bw) push(lx + 1, ly);
      if (ly > 0) push(lx, ly - 1);
      if (ly + 1 < bh) push(lx, ly + 1);
    }
    var maxHole = Math.max(48, Math.min(2200, Math.round(selArea * 0.08)));
    for (var bi = 0; bi < bn; bi++) {
      if (vis[bi]) continue;
      var gx = bx0 + (bi % bw), gy = by0 + ((bi / bw) | 0);
      if (mask[gy * W + gx]) continue;
      // 统计单个封闭孔洞面积
      var hh = 0, ht = 0;
      vis[bi] = 1; q[ht++] = bi;
      while (hh < ht) {
        var c2 = q[hh++];
        var cx = c2 % bw, cy = (c2 / bw) | 0;
        var nbs = [
          cx > 0 ? c2 - 1 : -1,
          cx + 1 < bw ? c2 + 1 : -1,
          cy > 0 ? c2 - bw : -1,
          cy + 1 < bh ? c2 + bw : -1,
        ];
        for (var k = 0; k < 4; k++) {
          var nb = nbs[k];
          if (nb < 0 || vis[nb]) continue;
          if (mask[(by0 + ((nb / bw) | 0)) * W + (bx0 + (nb % bw))]) continue;
          vis[nb] = 1; q[ht++] = nb;
        }
      }
      if (ht <= maxHole) {
        for (i = 0; i < ht; i++) {
          var ci = q[i];
          mask[(by0 + ((ci / bw) | 0)) * W + (bx0 + (ci % bw))] = 1;
        }
      }
    }
  }

  /* -------------------------------------------------------- 区域填充 */
  // 扫描线填充（4 连通，支持任意分辨率工作网格）
  function scanFillGrid(W, Hh, seedIdx, ok) {
    var mask = new Uint8Array(W * Hh);
    if (!ok(seedIdx)) return mask;
    var stack = [seedIdx];
    while (stack.length) {
      var idx = stack.pop();
      if (mask[idx] || !ok(idx)) continue;
      var y = (idx / W) | 0;
      var row = y * W;
      var x1 = idx - row, x2 = x1;
      while (x1 > 0 && !mask[row + x1 - 1] && ok(row + x1 - 1)) x1--;
      while (x2 < W - 1 && !mask[row + x2 + 1] && ok(row + x2 + 1)) x2++;
      for (var x = x1; x <= x2; x++) mask[row + x] = 1;
      for (var d = -1; d <= 1; d += 2) {
        var yy = y + d;
        if (yy < 0 || yy >= Hh) continue;
        var base = yy * W, run = false;
        for (var xx = x1; xx <= x2; xx++) {
          if (!mask[base + xx] && ok(base + xx)) {
            if (!run) { stack.push(base + xx); run = true; }
          } else run = false;
        }
      }
    }
    return mask;
  }

  // 智能区域计算：优先按原彩图颜色（默认）或高速 <=1024px 工作网格计算，秒级响应无卡顿
  function computeMask(px, py) {
    if (!H.work || !(px >= 0 && py >= 0 && px < H.W && py < H.H)) return null;
    if (S.pickMode === 'color') {
      if (H.colorData && H.colorW > 0 && H.colorH > 0) return computeMaskColor(px, py);
      acquireColor(false);
      // 彩图尚未载入完成时临时退回按明暗容差选取
    }
    var wg = ensureWorkSmall();
    var W = wg.w, Hh = wg.h, work = wg.buf, n = W * Hh;
    var sx = clamp(Math.floor(px * W / H.W), 0, W - 1);
    var sy = clamp(Math.floor(py * Hh / H.H), 0, Hh - 1);
    var seed = work[sy * W + sx];
    var tol = clamp(S.tolerance | 0, 0, 255);
    var lo = seed - tol, hi = seed + tol;
    var edgeMode = S.pickMode === 'edge' || S.pickMode === 'colorEdge';
    var barrierObj = edgeMode ? edgeBarrier() : null;
    var barrier = barrierObj ? barrierObj.buf : null;
    var i, smallMask, fellBack = false;

    if (barrier && barrier[sy * W + sx]) {
      var best = -1, bestD = 1e9;
      for (var dy = -6; dy <= 6; dy++) {
        for (var dx = -6; dx <= 6; dx++) {
          var xx = sx + dx, yy = sy + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= Hh) continue;
          if (barrier[yy * W + xx]) continue;
          var dd = dx * dx + dy * dy;
          if (dd < bestD) { bestD = dd; best = yy * W + xx; }
        }
      }
      if (best < 0) {
        edgeMode = false; barrier = null; fellBack = true;
      } else {
        sx = best % W; sy = (best / W) | 0;
        seed = work[best];
        lo = seed - tol; hi = seed + tol;
      }
    }
    var seedIdx = sy * W + sx;
    var useDualColorContour = (S.pickMode === 'colorEdge' && edgeMode && H.colorData && H.colorW > 0 && H.colorH > 0);

    if (useDualColorContour) {
      // v5.3 智能轮廓选择：多尺度断口桥接边缘墙 + 色度加权容差门控 + 自动贴边吸线 + 内部微裂隙填孔！
      var rgb = ensureSmoothColorGrid(W, Hh);
      var sr = 0, sg = 0, sb = 0, saSum = 0, sCnt = 0;
      for (var oy = -1; oy <= 1; oy++) {
        for (var ox = -1; ox <= 1; ox++) {
          var nx = sx + ox, ny = sy + oy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= Hh) continue;
          var nIdx = ny * W + nx;
          if (barrier[nIdx] && (ox || oy)) continue;
          var np = nIdx * 4;
          sr += rgb[np]; sg += rgb[np + 1]; sb += rgb[np + 2]; saSum += rgb[np + 3]; sCnt++;
        }
      }
      if (sCnt > 0) { sr /= sCnt; sg /= sCnt; sb /= sCnt; saSum /= sCnt; }
      var seedTrans = saSum < 16;
      // 全局容差(0..255) 控制轮廓内部允许的色彩/阴影跨度：阴影过渡宽容，跨色相(如白丝→肤色→头发)强拦截
      var maxDist = Math.max(16, tol * 1.48);
      var edgeOk = seedTrans
        ? function (idx) { return !barrier[idx] && rgb[idx * 4 + 3] < 16; }
        : function (idx) {
            if (barrier[idx]) return false;
            var p = idx * 4;
            if (rgb[p + 3] < 16) return false;
            return chromaWeightedDist(rgb[p], rgb[p + 1], rgb[p + 2], sr, sg, sb) <= maxDist;
          };
      if (!S.contiguous) {
        smallMask = new Uint8Array(n);
        for (i = 0; i < n; i++) if (edgeOk(i)) smallMask[i] = 1;
      } else {
        smallMask = scanFillGrid(W, Hh, seedIdx, edgeOk);
      }
      // 1) 自动吸收 1px 轮廓边线（仅吸颜色相近的轮廓内侧像素，避免边缘缩水 1px）
      var absorb = new Uint8Array(smallMask);
      var absorbLim = maxDist * 1.25;
      for (var ay = 1; ay < Hh - 1; ay++) {
        var aRow = ay * W;
        for (var ax = 1; ax < W - 1; ax++) {
          var ai = aRow + ax;
          if (smallMask[ai] || !barrier[ai]) continue;
          if (!(smallMask[ai - 1] || smallMask[ai + 1] || smallMask[ai - W] || smallMask[ai + W])) continue;
          var ap = ai * 4;
          if (seedTrans) { if (rgb[ap + 3] < 24) absorb[ai] = 1; }
          else if (rgb[ap + 3] >= 16 && chromaWeightedDist(rgb[ap], rgb[ap + 1], rgb[ap + 2], sr, sg, sb) <= absorbLim) absorb[ai] = 1;
        }
      }
      smallMask = absorb;
      // 2) 自动填补内部小裂隙/褶皱孤岛（消除裤袜褶皱、脚趾阴影产生的细缝沟槽）
      fillSmallMaskHoles(smallMask, W, Hh);
    } else if (!S.contiguous) {
      smallMask = new Uint8Array(n);
      for (i = 0; i < n; i++) {
        if (barrier && barrier[i]) continue;
        var v = work[i];
        if (edgeMode || (v >= lo && v <= hi)) smallMask[i] = 1;
      }
    } else if (edgeMode) {
      smallMask = scanFillGrid(W, Hh, seedIdx, function (idx) { return !barrier[idx]; });
    } else {
      smallMask = scanFillGrid(W, Hh, seedIdx, function (idx) {
        var vv = work[idx];
        return vv >= lo && vv <= hi;
      });
    }
    var up = upsampleMask(smallMask, W, Hh, H.W, H.H);
    return { mask: up.mask, count: up.count, seed: seed, tol: tol, edgeMode: edgeMode, contour: useDualColorContour, fellBack: fellBack };
  }

  // 边界带可视化（复用 <=1024px 画布，秒绘零卡顿）
  function buildEdgeCanvas() {
    var thr = edgeThreshold();
    var ms = S.pickMode + ':' + (H.colorW || 0);
    if (H.edgeCanvas && H.edgeCanvasThr === thr && H.edgeCanvasVer === H.pixVer && H.edgeCanvasMode === ms) return H.edgeCanvas;
    var bo = edgeBarrier();
    var W = bo.w, Hh = bo.h, b = bo.buf;
    var cv = H.edgeCanvas || document.createElement('canvas');
    if (cv.width !== W || cv.height !== Hh) { cv.width = W; cv.height = Hh; }
    var ctx = cv.getContext('2d');
    var img = ctx.createImageData(W, Hh), d = img.data;
    for (var i = 0; i < b.length; i++) {
      if (!b[i]) continue;
      var o = i * 4;
      d[o] = 255; d[o + 1] = 82; d[o + 2] = 82; d[o + 3] = 200;
    }
    ctx.putImageData(img, 0, 0);
    H.edgeCanvas = cv;
    H.edgeCanvasThr = thr;
    H.edgeCanvasVer = H.pixVer;
    H.edgeCanvasMode = ms;
    return cv;
  }

  var SEL_LINE = { haloW: 3.2, halo: 'rgba(0,0,0,0.88)', lineW: 1.5, line: '#ffe83c' };
  var HOVER_LINE = { haloW: 3, halo: 'rgba(0,0,0,0.65)', lineW: 1.5, line: '#ff60d6' };

  // Grid includes a real neighboring row/column at the viewport border.
  // Merge collinear boundaries into single segments before stroking in CSS pixels.
  function traceGrid(path, grid, stride, start, cols, rows, endX, endY, ox, oy, sx, sy) {
    var x, y, row, prev, run, edge, a, b;
    for (y = 0; y < rows + (endY ? 1 : 0); y++) {
      row = start + y * stride;
      prev = y === 0 && start < stride ? -1 : row - stride;
      run = -1;
      var yy = oy + y * sy;
      for (x = 0; x <= cols; x++) {
        a = y === rows && endY === 2 ? 0 : grid[row + x] || 0;
        b = prev < 0 ? 0 : grid[prev + x] || 0;
        edge = x < cols && a !== b;
        if (edge && run < 0) run = x;
        else if (!edge && run >= 0) {
          path.moveTo(ox + run * sx, yy); path.lineTo(ox + x * sx, yy);
          run = -1;
        }
      }
    }
    for (x = 0; x < cols + (endX ? 1 : 0); x++) {
      run = -1;
      var xx = ox + x * sx, leftEdge = (start + x) % stride === 0;
      for (y = 0; y <= rows; y++) {
        row = start + y * stride + x;
        a = x === cols && endX === 2 ? 0 : grid[row] || 0;
        b = leftEdge && !(x === cols && endX === 2) ? 0 : grid[row - 1] || 0;
        edge = y < rows && a !== b;
        if (edge && run < 0) run = y;
        else if (!edge && run >= 0) {
          path.moveTo(xx, oy + run * sy); path.lineTo(xx, oy + y * sy);
          run = -1;
        }
      }
    }
  }

  function drawMaskContour(ctx, mask, maskVer, ox, oy, sx, sy, vw, vh, opts, cacheObj) {
    if (!mask || !(sx > 0 && sy > 0 && vw > 0 && vh > 0)) return false;
    var W = H.W, ht = H.H;
    var key = [maskVer, Math.round(ox * 2), Math.round(oy * 2), sx.toFixed(5), sy.toFixed(5),
      Math.round(vw), Math.round(vh)].join(',');
    if (cacheObj.key !== key) {
      cacheObj.key = key;
      cacheObj.path = null;
      if (ox + W * sx <= 0 || oy + ht * sy <= 0 || ox >= vw || oy >= vh) return false;
      var ix0 = clamp(Math.floor(-ox / sx), 0, W - 1), iy0 = clamp(Math.floor(-oy / sy), 0, ht - 1);
      var ix1 = clamp(Math.ceil((vw - ox) / sx) - 1, 0, W - 1);
      var iy1 = clamp(Math.ceil((vh - oy) / sy) - 1, 0, ht - 1);
      var cols = ix1 - ix0 + 1, rows = iy1 - iy0 + 1;
      var path = new Path2D();
      if (Math.min(sx, sy) >= 0.5 && cols * rows <= 450000) {
        traceGrid(path, mask, W, iy0 * W + ix0, cols, rows,
          ix1 === W - 1 ? 2 : 0, iy1 === ht - 1 ? 2 : 0, ox + ix0 * sx, oy + iy0 * sy, sx, sy);
      } else {
        var vx0 = Math.max(0, Math.floor(ox)), vy0 = Math.max(0, Math.floor(oy));
        var vx1 = Math.min(Math.ceil(vw) - 1, Math.ceil(ox + W * sx) - 1);
        var vy1 = Math.min(Math.ceil(vh) - 1, Math.ceil(oy + ht * sy) - 1);
        cols = vx1 - vx0 + 1; rows = vy1 - vy0 + 1;
        var gw = cols + 2, gh = rows + 2;
        var grid = cacheObj.grid;
        if (!grid || grid.length < gw * gh) grid = cacheObj.grid = new Uint8Array(gw * gh);
        var xs = cacheObj.xs;
        if (!xs || xs.length < gw) xs = cacheObj.xs = new Int32Array(gw);
        for (var gx = 0; gx < gw; gx++) {
          var ix = Math.floor((vx0 + gx - 0.5 - ox) / sx);
          xs[gx] = ix >= 0 && ix < W ? ix : -1;
        }
        for (var gy = 0; gy < gh; gy++) {
          var iy = Math.floor((vy0 + gy - 0.5 - oy) / sy), dst = gy * gw;
          if (iy < 0 || iy >= ht) grid.fill(0, dst, dst + gw);
          else {
            var base = iy * W;
            for (gx = 0; gx < gw; gx++) grid[dst + gx] = xs[gx] < 0 ? 0 : mask[base + xs[gx]];
          }
        }
        traceGrid(path, grid, gw, gw + 1, cols, rows, 1, 1, vx0, vy0, 1, 1);
      }
      cacheObj.path = path;
    }
    if (!cacheObj.path) return false;
    ctx.save();
    ctx.lineCap = 'square'; ctx.lineJoin = 'miter';
    ctx.lineWidth = opts.haloW; ctx.strokeStyle = opts.halo; ctx.stroke(cacheObj.path);
    ctx.lineWidth = opts.lineW; ctx.strokeStyle = opts.line; ctx.stroke(cacheObj.path);
    ctx.restore();
    return true;
  }

  function drawVisible(ctx, cv, ox, oy, sx, sy, vw, vh) {
    if (!cv || !(sx > 0 && sy > 0)) return false;
    var x0 = clamp(-ox / sx, 0, cv.width), y0 = clamp(-oy / sy, 0, cv.height);
    var x1 = clamp((vw - ox) / sx, 0, cv.width), y1 = clamp((vh - oy) / sy, 0, cv.height);
    if (x1 <= x0 || y1 <= y0) return false;
    ctx.drawImage(cv, x0, y0, x1 - x0, y1 - y0,
      ox + x0 * sx, oy + y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy);
    return true;
  }

  // 将任意分辨率的叠加画布（如 886×1000 原彩图 / <=1024px 选区或热力画布）精准对齐到 H.W×H.H
  function drawMapped(ctx, cv, ox, oy, sx, sy, vw, vh) {
    if (!cv || !(sx > 0 && sy > 0) || !H.W || !H.H || !cv.width || !cv.height) return false;
    return drawVisible(ctx, cv, ox, oy, sx * (H.W / cv.width), sy * (H.H / cv.height), vw, vh);
  }

  function clearHover() {
    if (H.hoverTimer) { clearTimeout(H.hoverTimer); H.hoverTimer = 0; }
    if (H.hoverMask) {
      H.hoverMask = null; H.hoverVer++; H.overlayDirty = true;
      refreshSelStats(false);
    }
    H.hoverAt = -1;
  }

  function hoverProbe(px, py) {
    if (!S.hoverPreview || S.tool !== 'wand' || !H.work ||
        !(px >= 0 && py >= 0 && px < H.W && py < H.H)) { clearHover(); return; }
    if (H.W * H.H > 4200000) return; // 保留大图保护：区域计算本身需要全图内存
    var ix = clamp(Math.floor(px), 0, H.W - 1), iy = clamp(Math.floor(py), 0, H.H - 1);
    var key = iy * H.W + ix;
    if (key === H.hoverAt) return;
    H.hoverAt = key;
    if (H.hoverTimer) clearTimeout(H.hoverTimer);
    H.hoverTimer = setTimeout(function () {
      H.hoverTimer = 0;
      var r = safe(function () { return computeMask(ix, iy); });
      if (!r || !r.count) { clearHover(); return; }
      H.hoverMask = r.mask; H.hoverVer++;
      H.overlayDirty = true;
      setPanelValue('stat', '悬停预览：' + r.count.toLocaleString() + ' 像素');
    }, 160);
  }

  /* -------------------------------------------------- 写入 FBO / 撤销 */
  function flushRect(x0, y0, x1, y1) {
    var eng = H.engine, W = H.W, Hh = H.H, work = H.work;
    if (!eng || !work) return;
    x0 = clamp(Math.floor(x0), 0, W - 1); x1 = clamp(Math.ceil(x1), 0, W - 1);
    y0 = clamp(Math.floor(y0), 0, Hh - 1); y1 = clamp(Math.ceil(y1), 0, Hh - 1);
    var w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w <= 0 || h <= 0) return;
    var gl = glOf();
    if (!gl || !eng.localCommittedFBO) return;
    var tmp = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      var s = (y0 + y) * W + x0;
      tmp.set(work.subarray(s, s + w), y * w);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, eng.localCommittedFBO.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, w, h, gl.RED, gl.UNSIGNED_BYTE, tmp);
    eng.rebuild();
    redrawHost();
    markPixelsChanged();
    H.overlayDirty = true;
    // 让右侧彩色/3D 预览跟着变（走宿主自己的 updateTrigger 刷新路径）
    schedulePreview(false);
  }

  function flushFull() {
    if (H.work) flushRect(0, 0, H.W - 1, H.H - 1);
  }

  function pushSelUndo(label) {
    H.lastWand = null;
    if (H.wandFrame) { cancelAnimationFrame(H.wandFrame); H.wandFrame = 0; }
    if (!H.work) return;
    // 二值快照压为每像素 1 bit，避免大图占满十份字节掩码。
    var bits = null;
    if (H.selCount) {
      bits = new Uint8Array(Math.ceil(H.sel.length / 8));
      for (var i = 0; i < H.sel.length; i++) if (H.sel[i]) bits[i >> 3] |= 1 << (i & 7);
    }
    H.selUndo.push({ prevKind: H.lastActionKind, label: label, bits: bits, count: H.selCount });
    if (H.selUndo.length > 10) H.selUndo.shift();
    H.lastActionKind = 'sel';
    updateUndoUi();
  }

  function canUndoSelection() { return H.lastActionKind === 'sel' && H.selUndo.length > 0; }

  function undo() {
    H.lastWand = null;
    if (H.selDrag) { commitSelHeight(); }
    if (H.stroke) { endStroke(); H.drag = null; }
    if (canUndoSelection()) {
      var entry = H.selUndo.pop();
      H.sel = entry.bits ? new Uint8Array(H.W * H.H) : null;
      if (H.sel) {
        for (var i = 0; i < H.sel.length; i++) H.sel[i] = (entry.bits[i >> 3] >> (i & 7)) & 1;
      }
      recountSel();
      H.lastActionKind = H.selUndo.length ? entry.prevKind : 'px';
      buildSelCanvas();
      clearHover();
      H.overlayDirty = true;
      refreshSelStats();
      updateUndoUi();
      toast('已撤销选区');
      return true;
    }
    var hist = findHostHistory();
    if (hist && hist.canUndo()) {
      H.stateSnapshot = null;
      hist.undo();
      if (H.attached && H.syncTimer) scheduleSync();
    } else if (!hist && H.fallbackPxUndo.length) H.fallbackPxUndo.pop().undo();
    else { toast('没有可撤销的步骤'); return false; }
    updateUndoUi();
    return true;
  }

  /* ------------------------------------------------------------ 选区 */
  function wandMask(px, py) {
    var r = computeMask(px, py);
    if (!r) return null;
    var tot = H.W * H.H;
    // 软边图没有闭合描边时，描边模式会一口气选中整张图 —— 这时自动改按容差选，
    // 结果更接近直觉（并提示原因），避免「点一下全选」。
    if (r.edgeMode && r.count > tot * 0.6) {
      var keep = S.pickMode;
      S.pickMode = 'tol';
      var r2 = computeMask(px, py);
      S.pickMode = keep;
      if (r2 && r2.count > 0 && r2.count < r.count) { r = r2; r.autoTol = true; }
    }
    return r;
  }

  function wandSelect(px, py, op) {
    H.lastWand = null;
    if (!syncPendingPixels()) return 0;
    var r = wandMask(px, py);
    if (!r) return 0;
    var mask = r.mask, count = r.count;
    pushSelUndo(op === 'add' ? '魔术加选' : (op === 'sub' ? '魔术减选' : '魔术选区'));
    if (op === 'replace') H.lastWand = { px: clamp(Math.floor(px), 0, H.W - 1),
      py: clamp(Math.floor(py), 0, H.H - 1), pixVer: H.pixVer };

    applyMaskToSel(mask, op);
    recountSel();
    buildSelCanvas();
    H.overlayDirty = true;
    S.lastInfo = r.color
      ? ('按彩图选色 ±' + r.tol + ' · ' + count.toLocaleString() + 'px')
      : (r.contour
        ? ('轮廓选择 · 容差' + r.tol + ' 灵敏' + S.edgeSens + ' · ' + count.toLocaleString() + 'px')
        : (r.edgeMode
          ? ('高度轮廓 · 灵敏' + S.edgeSens + ' · ' + count.toLocaleString() + 'px')
          : ('明暗选区 · 灰阶' + r.seed + ' ±' + r.tol + ' · ' + count.toLocaleString() + 'px')));
    if (r.fellBack) {
      toast('这一片边缘较碎，已自动按容差 ' + r.tol + ' 选取');
    } else if (r.autoTol) {
      toast('边缘较柔和，已自动按容差 ' + r.tol + ' 选取');
    }
    refreshSelStats();
    return count;
  }

  // 拖动容差滑杆时节流重算当前选区，大图也保持 60fps 顺滑
  function refreshWand() {
    H.edgeVer = H.edgeCanvasVer = -1;
    clearHover(); H.overlayDirty = true;
    if (!H.lastWand || !H.selCount || S.tool !== 'wand') return;
    if (H.wandTimer) return;
    H.wandTimer = setTimeout(function () {
      H.wandTimer = 0;
      if (H.wandFrame) cancelAnimationFrame(H.wandFrame);
      H.wandFrame = requestAnimationFrame(function () {
        H.wandFrame = 0;
        var seed = H.lastWand;
        if (S.tool !== 'wand' || !seed || seed.pixVer !== H.pixVer || !H.selCount) return;
        var r = wandMask(seed.px, seed.py);
        if (!r) return;
        H.sel = r.mask;
        recountSel(); buildSelCanvas(); H.overlayDirty = true;
        S.lastInfo = r.color ? ('彩图容差 ' + S.tolerance) : (r.edgeMode ? ('轮廓灵敏度 ' + S.edgeSens) : ('明暗容差 ' + S.tolerance));
        refreshSelStats();
      });
    }, 55);
  }

  // 把 mask 按 add/sub/replace 合并进 H.sel
  function applyMaskToSel(mask, op) {
    var i;
    if (op === 'add' && H.sel) {
      for (i = 0; i < mask.length; i++) if (mask[i]) H.sel[i] = 1;
    } else if (op === 'sub') {
      if (H.sel) for (i = 0; i < mask.length; i++) if (mask[i]) H.sel[i] = 0;
    } else {
      H.sel = mask;
    }
  }

  function recountSel() {
    var sel = H.sel, work = H.work, W = H.W, Hh = H.H;
    if (!sel || !W || !Hh) { H.selCount = 0; H.selBox = null; H.selAvg = 0; return; }
    var n = 0, sum = 0;
    var x0 = W, y0 = Hh, x1 = -1, y1 = -1;
    for (var y = 0; y < Hh; y++) {
      var row = y * W, rowHit = false;
      for (var x = 0; x < W; x++) {
        var idx = row + x;
        if (!sel[idx]) continue;
        n++;
        if (work) sum += work[idx];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        rowHit = true;
      }
      if (rowHit) {
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
    H.selCount = n;
    H.selBox = n ? [x0, y0, x1, y1] : null;
    H.selAvg = n ? (sum / n) : 0;
  }

  function invertSelection() {
    if (!H.work) return;
    pushSelUndo('反选');
    if (!H.sel) H.sel = new Uint8Array(H.W * H.H);
    for (var i = 0; i < H.sel.length; i++) H.sel[i] = H.sel[i] ? 0 : 1;
    recountSel(); buildSelCanvas(); H.overlayDirty = true; refreshSelStats();
    toast('已反选 · 占比 ' + (H.selCount * 100 / (H.W * H.H)).toFixed(1) + '%');
  }

  function clearSelection() {
    H.lastWand = null;
    if (H.selDrag) commitSelHeight();
    if (H.selCount && H.work && H.attached) pushSelUndo('取消选区');
    dropSelLayers();
    H.sel = null; H.selCount = 0; H.selBox = null; H.selAvg = 0; H.selVer++;
    S.lastInfo = '';
    clearHover();
    H.overlayDirty = true; refreshSelStats();
  }

  function dropSelLayers() {
    H.selCanvas = H.selDim = null;
  }

  function selectAll() {
    if (!H.work) return;
    pushSelUndo('全选');
    H.sel = new Uint8Array(H.W * H.H); H.sel.fill(1);
    recountSel(); buildSelCanvas(); H.overlayDirty = true; refreshSelStats();
  }

  // 高速选区叠加画布：<= 1024px 复用，避免 3544×4000 分配 113MB 导致卡顿
  function buildSelCanvas() {
    H.selVer++;
    clearHover();
    if (!H.sel || !H.selCount) { dropSelLayers(); return; }
    var W = H.W, Hh = H.H, sel = H.sel;
    var dims = workGridDims(W, Hh, MAX_WORK_SIDE);
    var sw = dims.w, sh = dims.h;
    var cv = H.selCanvas || document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    var ctx = cv.getContext('2d');
    var img = ctx.createImageData(sw, sh), d = img.data;
    var xMap = new Int32Array(sw);
    for (var x = 0; x < sw; x++) xMap[x] = Math.min(W - 1, Math.floor((x + 0.5) * W / sw));
    for (var y = 0; y < sh; y++) {
      var sRow = Math.min(Hh - 1, Math.floor((y + 0.5) * Hh / sh)) * W;
      var dRow = y * sw;
      for (var x2 = 0; x2 < sw; x2++) {
        if (!sel[sRow + xMap[x2]]) continue;
        var o = (dRow + x2) * 4;
        d[o] = 0; d[o + 1] = 214; d[o + 2] = 255; d[o + 3] = 68;
      }
    }
    ctx.putImageData(img, 0, 0);
    H.selCanvas = cv;
    H.selDim = S.dimOutside ? buildDimCanvas(sel) : null;
  }

  function buildDimCanvas(sel) {
    var W = H.W, Hh = H.H;
    var dims = workGridDims(W, Hh, MAX_WORK_SIDE);
    var sw = dims.w, sh = dims.h;
    var cv = H.selDim || document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    var ctx = cv.getContext('2d');
    var img = ctx.createImageData(sw, sh), d = img.data;
    var xMap = new Int32Array(sw);
    for (var x = 0; x < sw; x++) xMap[x] = Math.min(W - 1, Math.floor((x + 0.5) * W / sw));
    for (var y = 0; y < sh; y++) {
      var sRow = Math.min(Hh - 1, Math.floor((y + 0.5) * Hh / sh)) * W;
      var dRow = y * sw;
      for (var x2 = 0; x2 < sw; x2++) {
        if (sel[sRow + xMap[x2]]) continue;
        var o = (dRow + x2) * 4;
        d[o] = 0; d[o + 1] = 0; d[o + 2] = 0; d[o + 3] = 140;
      }
    }
    ctx.putImageData(img, 0, 0);
    return cv;
  }

  /* -------------------------------------------------------- 原图窗口 */
  // 彩色原图从右侧 3D 场景的材质贴图里取：这是本页唯一一份与高度图同源的
  // 彩色像素（three.js Texture.image，通常是 webp dataURL）。
  function acquireColor(force) {
    if (H.colorCanvas && !force) return true;
    var ye = null;
    try { ye = findYeFiber(); } catch (e) { }
    if (!ye) return false;
    var scene = null, h = ye.memoizedState, i = 0;
    while (h && i < 24) {
      var c = h.memoizedState && h.memoizedState.current;
      if (c && typeof c === 'object' && typeof c.updateFromBuffer === 'function') { scene = c; break; }
      h = h.next; i++;
    }
    if (!scene) return false;
    var src = null;
    try {
      var kids = (scene.scene && scene.scene.children) || [];
      for (var k = 0; k < kids.length; k++) {
        var mm = kids[k] && kids[k].material;
        var mp = mm && mm.map;
        if (mp && mp.image && typeof mp.image.src === 'string' && mp.image.src.length > 2000) {
          src = mp.image.src; break;
        }
      }
    } catch (e2) { }
    if (!src && scene.textureCache && scene.textureCache[0] && scene.textureCache[0].image) {
      var im0 = scene.textureCache[0].image;
      if (im0 && typeof im0.src === 'string' && im0.src.length > 2000) src = im0.src;
    }
    if (!src) return false;
    if (H.colorRequest && H.colorRequest.src === src) return true;
    var request = H.colorRequest = { src: src };
    var im = new Image();
    im.onerror = function () { if (H.colorRequest === request) H.colorRequest = null; };
    im.onload = function () {
      if (!H.attached || H.colorRequest !== request) return;
      H.colorRequest = null;
      try {
        var cv = document.createElement('canvas');
        cv.width = im.naturalWidth; cv.height = im.naturalHeight;
        var cx2 = cv.getContext('2d');
        cx2.drawImage(im, 0, 0);
        H.colorCanvas = cv;
        H.colorW = im.naturalWidth; H.colorH = im.naturalHeight;
        H.colorData = cx2.getImageData(0, 0, H.colorW, H.colorH).data;
        H.overlayDirty = true;
        if (UI.cwCanvas) {
          if (!(S.cwZoom > 0) || !H.cwFitted) fitColorWin();
          drawColorWin();
          updateColorStat();
        }
      } catch (e3) { console.warn(TAG, 'color decode failed', e3); }
    };
    im.src = src;
    return true;
  }

  // 高速彩色容差选取：直接在原彩图分辨率（<= 1024px）做扫描线填充并精确区分透明区，速度提升 16 倍
  function computeMaskColor(px, py) {
    if (!H.colorData || !H.work || !H.colorW || !H.colorH) return null;
    if (!(px >= 0 && py >= 0 && px < H.W && py < H.H)) return null;
    var cw = H.colorW, ch = H.colorH, cd = H.colorData;
    var dims = workGridDims(cw, ch, MAX_WORK_SIDE);
    var sw = dims.w, sh = dims.h, sn = sw * sh;
    var sx = clamp(Math.floor(px * sw / H.W), 0, sw - 1);
    var sy = clamp(Math.floor(py * sh / H.H), 0, sh - 1);
    var tol = clamp(S.tolerance | 0, 0, 255);
    var lim = tol * tol * 3;
    var cxScale = cw / sw, cyScale = ch / sh;
    var scx = Math.min(cw - 1, Math.floor((sx + 0.5) * cxScale));
    var scy = Math.min(ch - 1, Math.floor((sy + 0.5) * cyScale));
    var so = (scy * cw + scx) * 4;
    var sr = cd[so], sg = cd[so + 1], sb = cd[so + 2], sa = cd[so + 3];
    var seedTrans = sa < 16;

    var ok;
    if (!dims.scaled) {
      ok = seedTrans
        ? function (idx) { return cd[idx * 4 + 3] < 16; }
        : function (idx) {
            var o = idx * 4;
            if (cd[o + 3] < 16) return false;
            var dr = cd[o] - sr, dg = cd[o + 1] - sg, db = cd[o + 2] - sb;
            return dr * dr + dg * dg + db * db <= lim;
          };
    } else {
      var xMap = new Int32Array(sw), yMap = new Int32Array(sh);
      for (var xi = 0; xi < sw; xi++) xMap[xi] = Math.min(cw - 1, Math.floor((xi + 0.5) * cxScale));
      for (var yi = 0; yi < sh; yi++) yMap[yi] = Math.min(ch - 1, Math.floor((yi + 0.5) * cyScale)) * cw;
      ok = seedTrans
        ? function (idx) {
            var yy = (idx / sw) | 0;
            return cd[(yMap[yy] + xMap[idx - yy * sw]) * 4 + 3] < 16;
          }
        : function (idx) {
            var yy = (idx / sw) | 0;
            var o = (yMap[yy] + xMap[idx - yy * sw]) * 4;
            if (cd[o + 3] < 16) return false;
            var dr = cd[o] - sr, dg = cd[o + 1] - sg, db = cd[o + 2] - sb;
            return dr * dr + dg * dg + db * db <= lim;
          };
    }

    var smallMask, i;
    if (!S.contiguous) {
      smallMask = new Uint8Array(sn);
      for (i = 0; i < sn; i++) if (ok(i)) smallMask[i] = 1;
    } else {
      smallMask = scanFillGrid(sw, sh, sy * sw + sx, ok);
    }
    var up = upsampleMask(smallMask, sw, sh, H.W, H.H);
    return { mask: up.mask, count: up.count, seed: null, tol: tol, edgeMode: false, color: true, rgb: [sr, sg, sb] };
  }

  function wandSelectColor(px, py, op) {
    H.lastWand = null;
    if (!H.colorData) { toast('原图正在载入，请稍等 1 秒'); return 0; }
    var r = computeMaskColor(px, py);
    if (!r || !r.count) { toast('未选中相近色块，试试调大容差'); return 0; }
    pushSelUndo(op === 'add' ? '原图加选' : (op === 'sub' ? '原图减选' : '原图选色'));
    if (op === 'replace') H.lastWand = { px: clamp(Math.floor(px), 0, H.W - 1),
      py: clamp(Math.floor(py), 0, H.H - 1), pixVer: H.pixVer };
    applyMaskToSel(r.mask, op);
    recountSel(); buildSelCanvas(); H.overlayDirty = true;
    S.lastInfo = '按彩图选色 ±' + r.tol + ' · ' + r.count.toLocaleString() + 'px';
    refreshSelStats();
    return r.count;
  }

  var CW_CSS = [
    '.cw{width:var(--cw-w);height:var(--cw-h);max-width:calc(100vw - 16px);max-height:calc(100vh - 16px)}',
    '.cw .em-hd{height:35px;gap:4px}.cw .em-hd .em-btn{height:23px;padding:0 6px}',
    '.cw-view{position:relative;flex:1;min-height:0;background:#181a1f;overflow:hidden}',
    '.cw-view canvas{display:block;width:100%;height:100%;touch-action:none;cursor:crosshair}',
    '.cw-ft{flex:none;min-height:33px;padding:3px 13px 3px 8px;background:var(--em-bg-subtle);color:var(--em-text-sub);border-top:1px solid var(--em-border);font-size:11px;line-height:1.3}',
    '.cw-ft small{display:block;font-size:10px}.rs{position:absolute;right:1px;bottom:1px;width:13px;height:13px;border-right:2px solid var(--em-line-2);border-bottom:2px solid var(--em-line-2);cursor:nwse-resize;touch-action:none}'
  ].join('');

  function viewportSize() {
    var ww = window.innerWidth, wh = window.innerHeight, ws = findWorkspace();
    if (ws) {
      var r = ws.getBoundingClientRect();
      var left = Math.max(0, r.left), top = Math.max(0, r.top);
      var w = Math.min(ww, r.right) - left, h = Math.min(wh, r.bottom) - top;
      if (w > 200 && h > 200) return { w: w, h: h, left: left, top: top };
    }
    return { w: ww, h: wh, left: 0, top: 0 };
  }

  function pointerDrag(el, begin, move, finish) {
    var id = null, state;
    function down(e) {
      if (id !== null) return;
      state = begin(e);
      if (!state) return;
      id = e.pointerId;
      el.setPointerCapture(id);
      e.preventDefault(); e.stopPropagation();
    }
    function motion(e) { if (e.pointerId === id) move(e, state); }
    function end(e) {
      if (e.pointerId !== id) return;
      id = null;
      if (finish) finish(state);
      state = null;
    }
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', motion);
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (t) { el.addEventListener(t, end); });
    return function () {
      if (id !== null && el.hasPointerCapture(id)) el.releasePointerCapture(id);
      id = null;
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', motion);
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (t) { el.removeEventListener(t, end); });
    };
  }

  function positions() {
    return safe(function () { return JSON.parse(localStorage.getItem('em_panel_pos_v2')) || {}; }, {});
  }

  function fallbackDrag(panel, hd, clampPosition, key) {
    var pos = positions()[key];
    if (pos) {
      var left = parseFloat(pos.left != null ? pos.left : pos.x), top = parseFloat(pos.top != null ? pos.top : pos.y);
      if (isFinite(left) && isFinite(top)) { panel.style.left = left + 'px'; panel.style.top = top + 'px'; }
    }
    var off = pointerDrag(hd, function (e) {
      if (e.button !== 0 || e.target.closest('button,input')) return null;
      var r = panel.getBoundingClientRect();
      return { x: r.left - e.clientX, y: r.top - e.clientY };
    }, function (e, p) {
      panel.style.left = (p.x + e.clientX) + 'px';
      panel.style.top = (p.y + e.clientY) + 'px';
      p.moved = true;
      clampPosition();
    }, function (p) {
      if (!p.moved) return;
      safe(function () {
        var all = positions(), r = panel.getBoundingClientRect();
        all[key] = { x: r.left, y: r.top, left: r.left, top: r.top };
        localStorage.setItem('em_panel_pos_v2', JSON.stringify(all));
      });
    });
    return { clamp: clampPosition, raise: function () {}, destroy: off };
  }

  function ensureColorWin() {
    if (UI.cwHost && UI.cwHost.isConnected) return;
    var wrap = document.createElement('div');
    wrap.id = 'em-mh-colorwin';
    wrap.setAttribute('data-em-mh-colorwin', '1');
    var sh = wrap.attachShadow({ mode: 'open' });
    sh.innerHTML = '<style>' + CW_CSS + '</style>' +
      '<div class="em-panel cw"><div class="em-hd"><b>彩图参考</b><span class="sp"></span>' +
      button('zout', '−', 'em-btn em-btn-ghost', '缩小') + button('zin', '+', 'em-btn em-btn-ghost', '放大') +
      button('fit', '适应', 'em-btn em-btn-ghost') + button('cwx', '×', 'em-close', '关闭彩图参考') + '</div>' +
      '<div class="cw-view"><canvas tabindex="0" aria-label="彩图参考画布"></canvas></div>' +
      '<div class="cw-ft"><b data-k="cwst">正在加载彩图…</b><small>点击选色 · 滚轮缩放 · 中键 / Ctrl / 空格拖移</small></div>' +
      '<div class="rs" title="拖动调整窗口大小"></div></div>';
    applyTheme(sh);
    document.body.appendChild(wrap);
    UI.cwHost = wrap; UI.cwShadow = sh; UI.cwCanvas = sh.querySelector('canvas');
    var cwEl = UI.cwEl = sh.querySelector('.cw'), hd = sh.querySelector('.em-hd');
    sizeColorWin();
    var vpz = viewportSize();
    cwEl.style.position = 'fixed';
    cwEl.style.left = (vpz.left + vpz.w - cwEl.offsetWidth - 26) + 'px';
    cwEl.style.top = (vpz.top + 96) + 'px';
    cwEl.style.zIndex = '2147483001';
    UI.cwDrag = window.EMUI && EMUI.makeDraggable(cwEl, hd, 'em-mh-colorwin') ||
      fallbackDrag(cwEl, hd, clampColorWin, 'em-mh-colorwin');
    clampColorWin();
    bindColorWin();
    if (window.EMUI) UI.cwEsc = EMUI.bindEscClose(cwEl, closeColorWin);
    if (window.ResizeObserver) {
      UI.cwObserver = new ResizeObserver(drawColorWin);
      UI.cwObserver.observe(UI.cwCanvas);
    }
  }

  function sizeColorWin() {
    var vpz = viewportSize();
    UI.cwEl.style.setProperty('--cw-w', Math.min(S.cwW, vpz.w - 16) + 'px');
    UI.cwEl.style.setProperty('--cw-h', Math.min(S.cwH, vpz.h - 16) + 'px');
  }

  function clampColorWin() {
    var panel = UI.cwEl;
    if (!panel) return;
    var r = panel.getBoundingClientRect(), vpz = viewportSize();
    panel.style.left = (vpz.left + clamp(r.left - vpz.left, 8, Math.max(8, vpz.w - r.width - 8))) + 'px';
    panel.style.top = (vpz.top + clamp(r.top - vpz.top, 8, Math.max(8, vpz.h - r.height - 8))) + 'px';
  }

  function hideColorWin() {
    if (UI.cwEsc) UI.cwEsc();
    if (UI.cwObserver) UI.cwObserver.disconnect();
    if (UI.cwDrag) UI.cwDrag.destroy();
    if (UI.cwPanOff) UI.cwPanOff();
    if (UI.cwResizeOff) UI.cwResizeOff();
    if (UI.cwHost) UI.cwHost.remove();
    UI.cwHost = UI.cwShadow = UI.cwCanvas = UI.cwEl = UI.cwDrag = null;
    UI.cwObserver = UI.cwEsc = UI.cwPanOff = UI.cwResizeOff = null;
    H.cwAnchor = null;
  }

  function closeColorWin() {
    hideColorWin();
    S.colorWin = false;
    syncColorBtn();
  }

  function bindColorWin() {
    var sh = UI.cwShadow, cv = UI.cwCanvas, cwEl = UI.cwEl;
    function key(k) { return sh.querySelector('[data-k="' + k + '"]'); }
    cwEl.addEventListener('pointerup', clampColorWin);
    cwEl.addEventListener('lostpointercapture', clampColorWin);
    UI.cwResizeOff = pointerDrag(sh.querySelector('.rs'), function (e) {
      if (e.button !== 0) return null;
      return { x: e.clientX, y: e.clientY, w: cwEl.offsetWidth, h: cwEl.offsetHeight };
    }, function (e, p) {
      var vpz = viewportSize();
      S.cwW = clamp(p.w + e.clientX - p.x, Math.min(180, vpz.w - 16), vpz.w - 16);
      S.cwH = clamp(p.h + e.clientY - p.y, Math.min(150, vpz.h - 16), vpz.h - 16);
      sizeColorWin();
      UI.cwDrag.clamp(); clampColorWin(); drawColorWin();
    });
    key('zin').onclick = function () { zoomColor(S.cwZoom * 1.25); };
    key('zout').onclick = function () { zoomColor(S.cwZoom / 1.25); };
    key('fit').onclick = function () { fitColorWin(); drawColorWin(); };
    key('cwx').onclick = closeColorWin;
    cv.addEventListener('wheel', function (e) {
      swallow(e);
      var r = cv.getBoundingClientRect();
      zoomColor(S.cwZoom * wheelFactor(e), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    function isPan(e) { return e.button === 1 || (e.button === 0 && (e.ctrlKey || e.metaKey || H.cwSpace)); }
    UI.cwPanOff = pointerDrag(cv, function (e) {
      if (!H.colorCanvas || !isPan(e)) return null;
      cwGeometry();
      cv.focus({ preventScroll: true });
      cv.style.cursor = 'grabbing';
      return { x: e.clientX, y: e.clientY, panX: S.cwPanX, panY: S.cwPanY };
    }, function (e, p) {
      S.cwPanX = p.panX + e.clientX - p.x;
      S.cwPanY = p.panY + e.clientY - p.y;
      drawColorWin();
    }, function () { cv.style.cursor = ''; });
    cv.addEventListener('auxclick', function (e) { if (e.button === 1) e.preventDefault(); });
    cv.addEventListener('pointerdown', function (e) {
      if (e.defaultPrevented || e.button !== 0 || isPan(e)) return;
      var p = cwPoint(e);
      if (!p) return;
      e.preventDefault(); e.stopPropagation();
      cv.focus({ preventScroll: true });
      var imgX = p.x * H.W / H.colorW, imgY = p.y * H.H / H.colorH;
      if (S.tool === 'sam') {
        runSamPickAt(imgX, imgY, e.shiftKey ? 'add' : (e.altKey ? 'sub' : 'new'));
      } else if (S.pickMode === 'colorEdge') {
        wandSelect(imgX, imgY, e.shiftKey ? 'add' : (e.altKey ? 'sub' : 'replace'));
      } else {
        wandSelectColor(imgX, imgY, e.shiftKey ? 'add' : (e.altKey ? 'sub' : 'replace'));
      }
      H.cwAnchor = { ix: Math.floor(p.x), iy: Math.floor(p.y), t: now() };
      drawColorWin();
    });
  }

  function cwPoint(e) {
    if (!(S.cwZoom > 0) || !H.colorCanvas || !UI.cwCanvas) return null;
    var r = UI.cwCanvas.getBoundingClientRect(), g = cwGeometry();
    var x = (e.clientX - r.left - g.dx) / S.cwZoom;
    var y = (e.clientY - r.top - g.dy) / S.cwZoom;
    return x >= 0 && y >= 0 && x < H.colorW && y < H.colorH ? { x: x, y: y } : null;
  }

  function cwSize() {
    var r = UI.cwCanvas && UI.cwCanvas.getBoundingClientRect();
    return { bw: r && r.width || S.cwW, bh: r && r.height || S.cwH - 70 };
  }

  function cwGeometry() {
    var g = cwSize();
    g.dw = H.colorW * S.cwZoom; g.dh = H.colorH * S.cwZoom;
    var cx = (g.bw - g.dw) / 2, cy = (g.bh - g.dh) / 2;
    g.dx = panOffset(cx + S.cwPanX, g.dw, g.bw);
    g.dy = panOffset(cy + S.cwPanY, g.dh, g.bh);
    S.cwPanX = g.dx - cx; S.cwPanY = g.dy - cy;
    return g;
  }

  function cwFitScale() {
    var g = cwSize(), bw = g.bw, bh = g.bh;
    return H.colorW && H.colorH ? Math.max(0.0001, Math.min((bw - 6) / H.colorW, (bh - 6) / H.colorH)) : 0.35;
  }

  function cwClampZoom(scale, fit) {
    var cwMinZoom = Math.min(0.02, fit * 0.5), cwMaxZoom = Math.max(16, fit * 20);
    return clamp(scale, cwMinZoom, cwMaxZoom);
  }

  function fitColorWin() {
    if (!H.colorCanvas) return;
    var fit = cwFitScale();
    S.cwZoom = cwClampZoom(fit, fit);
    S.cwPanX = S.cwPanY = 0;
    H.cwFitted = !!UI.cwCanvas;
  }

  function zoomColor(target, mx, my) {
    if (!H.colorCanvas) return;
    if (!(S.cwZoom > 0)) fitColorWin();
    var g = cwGeometry(), fit = cwFitScale(), scale = cwClampZoom(target || S.cwZoom, fit);
    var ratio = scale / S.cwZoom;
    if (mx == null) mx = g.bw / 2;
    if (my == null) my = g.bh / 2;
    S.cwPanX = mx - (mx - g.dx) * ratio - (g.bw - H.colorW * scale) / 2;
    S.cwPanY = my - (my - g.dy) * ratio - (g.bh - H.colorH * scale) / 2;
    S.cwZoom = scale;
    drawColorWin();
  }

  function drawColorWin() {
    var cv = UI.cwCanvas;
    if (!cv) return;
    var r = cv.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return;
    if (H.colorCanvas && (!(S.cwZoom > 0) || !H.cwFitted)) fitColorWin();
    var g = cwGeometry(), ctx = cv.getContext('2d'), dpr = H.cwDpr = window.devicePixelRatio || 1;
    var w = Math.round(g.bw * dpr), h = Math.round(g.bh * dpr);
    if (cv.width !== w) cv.width = w;
    if (cv.height !== h) cv.height = h;
    ctx.setTransform(w / g.bw, 0, 0, h / g.bh, 0, 0);
    ctx.clearRect(0, 0, g.bw, g.bh);
    if (!H.colorCanvas) { updateColorStat(); return; }
    ctx.imageSmoothingEnabled = S.cwZoom < 2;
    drawVisible(ctx, H.colorCanvas, g.dx, g.dy, S.cwZoom, S.cwZoom, g.bw, g.bh);
    var sx = g.dw / H.W, sy = g.dh / H.H;
    if (H.selCount) {
      if (S.tint && H.selCanvas) {
        ctx.globalAlpha = 0.5;
        ctx.imageSmoothingEnabled = Math.min(sx, sy) < 2;
        drawVisible(ctx, H.selCanvas, g.dx, g.dy, g.dw / H.selCanvas.width, g.dh / H.selCanvas.height, g.bw, g.bh);
        ctx.globalAlpha = 1;
      }
      drawMaskContour(ctx, H.sel, H.selVer, g.dx, g.dy, sx, sy, g.bw, g.bh, SEL_LINE, H.cwContour);
    }
    var a = H.cwAnchor, age = a && (now() - a.t) / 700;
    if (a && age < 1) {
      var x = g.dx + (a.ix + 0.5) * S.cwZoom, y = g.dy + (a.iy + 0.5) * S.cwZoom;
      var s = 9 + 10 * age;
      ctx.globalAlpha = 1 - age * age;
      ctx.lineWidth = 3.2; ctx.strokeStyle = SEL_LINE.halo;
      ctx.strokeRect(x - s, y - s, s * 2, s * 2);
      ctx.lineWidth = 1.5; ctx.strokeStyle = SEL_LINE.line;
      ctx.strokeRect(x - s, y - s, s * 2, s * 2);
      ctx.globalAlpha = 1;
    } else H.cwAnchor = null;
    updateColorStat();
  }

  function updateColorStat() {
    var st = UI.cwShadow && UI.cwShadow.querySelector('[data-k="cwst"]');
    if (!st) return;
    var message = H.colorCanvas ? H.colorW + ' × ' + H.colorH + ' · ' + Math.round(S.cwZoom * 100) + '%' : '正在加载彩图…';
    if (st.textContent !== message) st.textContent = message;
  }

  function syncColorBtn() { setPressed($('cwin'), S.colorWin); }

  function showColorWinSoon() {
    ensureColorWin();
    placePanel();
    if (!H.colorCanvas) acquireColor(false);
    drawColorWin();
    syncColorBtn();
  }

  function toggleColorWin() {
    if (S.colorWin && UI.cwHost) { closeColorWin(); return; }
    if (!H.attached) return;
    S.colorWin = true;
    showColorWinSoon();
  }

  /* ------------------------------------------------------------ 画笔 */
  function brushRadiusPx() {
    var p = (H.fiber && H.fiber.memoizedProps) || {};
    var d = typeof p.diameter === 'number' ? p.diameter : 50;
    return Math.max(2, Math.round(d * Math.max(H.W, H.H) / 512) / 2);
  }

  function brushParams() {
    var p = (H.fiber && H.fiber.memoizedProps) || {};
    return {
      radius: brushRadiusPx(),
      strength: typeof p.strength === 'number' ? p.strength : 50,
      hardness: typeof p.hardness === 'number' ? p.hardness : 50,
      mode: S.brushMode,
      tol: S.tolerance,
      limit: S.limitToSel && !!H.sel,
    };
  }

  function stampAt(cx, cy, seed, prm, dirty) {
    var W = H.W, Hh = H.H, work = H.work, sel = prm.limit ? H.sel : null;
    var r = prm.radius;
    var inner = r * clamp(prm.hardness / 100, 0, 0.98);
    var x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(W - 1, Math.ceil(cx + r));
    var y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(Hh - 1, Math.ceil(cy + r));
    if (x1 < x0 || y1 < y0) return;
    var s = prm.strength / 100;
    var lo = seed - prm.tol, hi = seed + prm.tol;
    var amp = 0.55 * s;
    var touched = 0;
    for (var y = y0; y <= y1; y++) {
      var dy = y - cy, row = y * W;
      for (var x = x0; x <= x1; x++) {
        var dx = x - cx;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > r) continue;
        var i = row + x;
        if (sel && !sel[i]) continue;
        var v = work[i];
        if (v < lo || v > hi) continue;
        var fall = 1;
        if (dist > inner && r > inner) {
          var t = (dist - inner) / (r - inner);
          fall = 1 - t;
          fall = fall * fall * (3 - 2 * fall);
        }
        var k = amp * fall;
        var nv;
        if (prm.mode === 'darken') nv = v - 255 * k;
        else if (prm.mode === 'lighten') nv = v + 255 * k;
        else if (prm.mode === 'flatten') nv = v + (seed - v) * k;
        else if (prm.mode === 'erase') nv = v + (0 - v) * k;
        else nv = v + (255 - v) * k;
        nv = nv < 0 ? 0 : (nv > 255 ? 255 : nv);
        var iv = nv | 0;
        if (iv !== v) { work[i] = iv; touched++; }
      }
    }
    if (dirty) {
      dirty[0] = Math.min(dirty[0], x0); dirty[1] = Math.min(dirty[1], y0);
      dirty[2] = Math.max(dirty[2], x1); dirty[3] = Math.max(dirty[3], y1);
    }
    return touched;
  }

  function beginStroke(px, py) {
    if (!(px >= 0 && py >= 0 && px < H.W && py < H.H) || !captureEditBaseline()) return false;
    var ix = clamp(Math.floor(px), 0, H.W - 1), iy = clamp(Math.floor(py), 0, H.H - 1);
    var seed = H.work[iy * H.W + ix] | 0;
    H.stroke = {
      seed: seed,
      prm: brushParams(),
      lastX: px, lastY: py,
      dirty: [px, py, px, py],
      raf: 0,
      touched: 0,
    };
    H.stroke.touched += stampAt(px, py, seed, H.stroke.prm, H.stroke.dirty);
    scheduleFlush();
    return true;
  }

  function moveStroke(px, py) {
    var st = H.stroke;
    if (!st) return;
    var dx = px - st.lastX, dy = py - st.lastY;
    var dist = Math.sqrt(dx * dx + dy * dy);
    var spacing = Math.max(1, st.prm.radius * 0.22);
    if (dist < spacing) { st.lastX = px; st.lastY = py; return; }
    var steps = Math.min(64, Math.ceil(dist / spacing));
    for (var k = 1; k <= steps; k++) {
      var t = k / steps;
      st.touched += stampAt(st.lastX + dx * t, st.lastY + dy * t, st.seed, st.prm, st.dirty);
    }
    st.lastX = px; st.lastY = py;
    scheduleFlush();
  }

  function endStroke() {
    var st = H.stroke;
    if (!st) return;
    if (st.raf) { cancelAnimationFrame(st.raf); st.raf = 0; }
    doFlush();
    var touched = st.touched;
    H.stroke = null;
    H.overlayDirty = true;
    if (touched > 0) commitHostEdit('浮雕画笔');
    else { H.pendingBefore = null; toast('这一笔没有命中容差内的像素（容差 ' + S.tolerance + '）'); }
  }

  function scheduleFlush() {
    var st = H.stroke;
    if (!st || st.raf) return;
    st.raf = requestAnimationFrame(function () {
      st.raf = 0;
      doFlush();
    });
  }

  function doFlush() {
    var st = H.stroke;
    if (!st || !st.dirty) return;
    var d = st.dirty;
    if (d[2] < d[0] || d[3] < d[1]) { st.dirty = [1e9, 1e9, -1e9, -1e9]; return; }
    flushRect(d[0] - 1, d[1] - 1, d[2] + 1, d[3] + 1);
    st.dirty = [1e9, 1e9, -1e9, -1e9];
  }

  /* -------------------------------------------- 选区级快捷操作（可撤销） */
  function selectionFill(value) {
    if (!H.sel || !H.selCount) { toast('请先在左图点击选一个部位'); return; }
    if (H.selDrag) commitSelHeight();
    if (!captureEditBaseline()) return;
    var work = H.work, sel = H.sel;
    for (var i = 0; i < work.length; i++) if (sel[i]) work[i] = value;
    commitHostEdit(value === 0 ? '选区归零' : '选区拉满顶');
    toast(value === 0 ? '所选部位已归零 0.00mm' : ('所选部位已拉满至 ' + getThickMm(false).toFixed(2) + 'mm'));
  }

  function selectionFlatten() {
    if (!H.sel || !H.selCount) { toast('请先在左图点击选一个部位'); return; }
    if (H.selDrag) commitSelHeight();
    if (!captureEditBaseline()) return;
    var work = H.work, sel = H.sel;
    var sum = 0, n = 0, i;
    for (i = 0; i < work.length; i++) if (sel[i]) { sum += work[i]; n++; }
    var avg = n ? Math.round(sum / n) : 0;
    for (i = 0; i < work.length; i++) if (sel[i]) work[i] = avg;
    commitHostEdit('选区拉平');
    var mm = (avg / 255 * getThickMm(false)).toFixed(2);
    toast('所选部位已拉平至 ' + mm + 'mm（可继续拖「选区高度」微调）');
  }

  // 实时「选区高度」滑杆：不裁切内部起伏，平滑抬高或压低所选部位，松手写 1 条撤销记录
  function applySelHeightToWork(targetGray) {
    var dg = H.selDrag;
    if (!dg || !H.sel || !H.work) return;
    var W = H.W, sel = H.sel, work = H.work, base = dg.base, baseAvg = dg.baseAvg;
    var x0 = dg.box[0], y0 = dg.box[1], x1 = dg.box[2], y1 = dg.box[3];
    var t = clamp(targetGray, 0, 255);
    var y, x, row, idx, b, nv;
    if (t <= baseAvg) {
      var scaleDown = baseAvg > 0.5 ? (t / baseAvg) : 0;
      for (y = y0; y <= y1; y++) {
        row = y * W;
        for (x = x0; x <= x1; x++) {
          idx = row + x;
          if (!sel[idx]) continue;
          nv = base[idx] * scaleDown;
          work[idx] = nv < 0 ? 0 : (nv > 255 ? 255 : (nv + 0.5) | 0);
        }
      }
    } else {
      var denom = Math.max(1, 255 - baseAvg);
      var scaleUp = (255 - t) / denom;
      for (y = y0; y <= y1; y++) {
        row = y * W;
        for (x = x0; x <= x1; x++) {
          idx = row + x;
          if (!sel[idx]) continue;
          b = base[idx];
          nv = 255 - (255 - b) * scaleUp;
          work[idx] = nv < 0 ? 0 : (nv > 255 ? 255 : (nv + 0.5) | 0);
        }
      }
    }
    dg.target = t;
  }

  function previewSelHeight(targetGray) {
    if (!H.sel || !H.selCount || !H.selBox || !H.work) return;
    var t = clamp(Math.round(targetGray), 0, 255);
    if (!H.selDrag) {
      if (!captureEditBaseline()) return;
      H.selDrag = {
        base: new Uint8Array(H.work),
        baseAvg: H.selAvg,
        box: H.selBox.slice(),
        target: t,
        lastFlush: 0,
        timer: 0,
      };
    }
    applySelHeightToWork(t);
    var mm = (t / 255 * getThickMm(false)).toFixed(2);
    setPanelValue('sel-h-v', mm + 'mm');
    var dg = H.selDrag, tNow = now();
    var doFlushBox = function () {
      if (!H.selDrag) return;
      H.selDrag.lastFlush = now();
      var bx = H.selDrag.box;
      flushRect(bx[0], bx[1], bx[2], bx[3]);
    };
    if (tNow - dg.lastFlush >= 110) {
      if (dg.timer) { clearTimeout(dg.timer); dg.timer = 0; }
      doFlushBox();
    } else if (!dg.timer) {
      dg.timer = setTimeout(function () {
        if (H.selDrag) H.selDrag.timer = 0;
        doFlushBox();
      }, 115);
    }
  }

  function commitSelHeight() {
    var dg = H.selDrag;
    if (!dg) return;
    if (dg.timer) { clearTimeout(dg.timer); dg.timer = 0; }
    var target = dg.target;
    H.selDrag = null;
    var mm = (target / 255 * getThickMm(false)).toFixed(2);
    if (!commitHostEdit('选区高度 ' + mm + 'mm')) {
      H.pendingBefore = null;
    }
    recountSel();
    refreshSelStats();
  }

  // 一键「柔边平滑」：消除毛刺噪点与边缘硬断层，同时严格保护外围透明底（0 高度绝不外溢）
  function selectionSmooth() {
    if (!H.work || !H.W || !H.H) return;
    if (H.selDrag) commitSelHeight();
    if (!captureEditBaseline()) return;
    var W = H.W, Hh = H.H, work = H.work;
    var hasSel = !!(H.sel && H.selCount);
    var dims = workGridDims(W, Hh, MAX_WORK_SIDE);
    var sw = dims.w, sh = dims.h, sn = sw * sh;
    var srcF = new Float32Array(sn);
    var mskF = new Float32Array(sn);
    var xMap = new Int32Array(sw);
    var x, y, i;
    for (x = 0; x < sw; x++) xMap[x] = Math.min(W - 1, Math.floor((x + 0.5) * W / sw));
    for (y = 0; y < sh; y++) {
      var sRow = Math.min(Hh - 1, Math.floor((y + 0.5) * Hh / sh)) * W;
      var dRow = y * sw;
      for (x = 0; x < sw; x++) {
        var idx = sRow + xMap[x];
        srcF[dRow + x] = work[idx];
        mskF[dRow + x] = hasSel ? (H.sel[idx] ? 1 : 0) : (work[idx] > 0 ? 1 : 0);
      }
    }
    // 2-pass 分离盒滤波（等效高斯 r≈4px，在 1024px 网格上极快且无 8-bit 噪点）
    var sm = boxMeanF32(boxMeanF32(srcF, sw, sh, 3), sw, sh, 3);
    // 羽化选区边界（r=2），让选区边缘硬崖自然过渡为平滑坡面
    var blend = hasSel ? boxMeanF32(mskF, sw, sh, 2) : mskF;
    var rx = (sw - 1) / Math.max(1, W - 1);
    var ry = (sh - 1) / Math.max(1, Hh - 1);
    for (y = 0; y < Hh; y++) {
      var fy = y * ry, iy0 = fy | 0, iy1 = Math.min(sh - 1, iy0 + 1), wy = fy - iy0;
      var r0 = iy0 * sw, r1 = iy1 * sw, dRow2 = y * W;
      for (x = 0; x < W; x++) {
        var pIdx = dRow2 + x;
        var orig = work[pIdx];
        if (!hasSel && orig === 0) continue;
        var fx = x * rx, ix0 = fx | 0, ix1 = Math.min(sw - 1, ix0 + 1), wx = fx - ix0;
        var w00 = (1 - wx) * (1 - wy), w10 = wx * (1 - wy), w01 = (1 - wx) * wy, w11 = wx * wy;
        var a = blend[r0 + ix0] * w00 + blend[r0 + ix1] * w10 + blend[r1 + ix0] * w01 + blend[r1 + ix1] * w11;
        if (a <= 0.01) continue;
        // 选区外 0 高度透明背景严格锁定为 0，绝不把白边晕染到画布外
        if (hasSel && !H.sel[pIdx] && orig === 0) continue;
        var sv = sm[r0 + ix0] * w00 + sm[r0 + ix1] * w10 + sm[r1 + ix0] * w01 + sm[r1 + ix1] * w11;
        var nv = orig * (1 - a) + sv * a;
        work[pIdx] = nv < 0 ? 0 : (nv > 255 ? 255 : (nv + 0.5) | 0);
      }
    }
    commitHostEdit('柔边平滑');
    toast(hasSel ? '已柔化所选部位与边缘毛刺（可连点加强）' : '已全图柔化毛刺与台阶（可连点加强）');
  }

  /* ============================================================================
   * v3.1 实印高度图精修管线（严禁抖动！纯整数无噪写回 R8，边缘局部吸附不伤平滑曲面）
   * ========================================================================== */
  // 高度图严禁像素级抖动（3D 法线求导会把 ±1 抖动放大成斜向麻点网格！），严格单调写回
  function writeFloatWithBlueNoise(dstU8, srcF32, W, Hh, mask, blendAlpha) {
    var i, val;
    for (i = 0; i < W * Hh; i++) {
      if (mask && !mask[i]) continue;
      var a = blendAlpha ? blendAlpha[i] : 1;
      if (a <= 0.001) continue;
      var f = a < 0.999 ? (dstU8[i] * (1 - a) + srcF32[i] * a) : srcF32[i];
      val = Math.round(f);
      dstU8[i] = val < 0 ? 0 : (val > 255 ? 255 : val);
    }
  }

  // O(N) 可分离滑动窗盒均值（支持 Float32Array）
  function boxMeanF32(src, W, Hh, r) {
    var n = W * Hh, tmp = new Float32Array(n), out = new Float32Array(n);
    var x, y, row, acc, cnt, x0, x1, y0, y1;
    // 水平遍
    for (y = 0; y < Hh; y++) {
      row = y * W;
      acc = 0;
      for (x = 0; x <= r && x < W; x++) acc += src[row + x];
      for (x = 0; x < W; x++) {
        x0 = x - r; x1 = x + r;
        if (x > 0) {
          if (x1 < W) acc += src[row + x1];
          if (x0 - 1 >= 0) acc -= src[row + x0 - 1];
        }
        cnt = Math.min(W - 1, x1) - Math.max(0, x0) + 1;
        tmp[row + x] = acc / cnt;
      }
    }
    // 垂直遍
    for (x = 0; x < W; x++) {
      acc = 0;
      for (y = 0; y <= r && y < Hh; y++) acc += tmp[y * W + x];
      for (y = 0; y < Hh; y++) {
        y0 = y - r; y1 = y + r;
        if (y > 0) {
          if (y1 < Hh) acc += tmp[y1 * W + x];
          if (y0 - 1 >= 0) acc -= tmp[(y0 - 1) * W + x];
        }
        cnt = Math.min(Hh - 1, y1) - Math.max(0, y0) + 1;
        out[y * W + x] = acc / cnt;
      }
    }
    return out;
  }

  // 1. 选区形态学扩/缩（±px）：1 键吃掉 2~3px 识别残边误差！
  function morphSelection(deltaPx) {
    if (!H.sel || !H.selCount || !H.W) { toast('请先选一个区域'); return; }
    var r = Math.abs(deltaPx | 0);
    if (r < 1) return;
    pushSelUndo(deltaPx > 0 ? ('选区扩展 +' + r + 'px') : ('选区收缩 -' + r + 'px'));
    var W = H.W, Hh = H.H, n = W * Hh, dilate = deltaPx > 0;
    var src = H.sel, tmp = new Uint8Array(n), out = new Uint8Array(n);
    var x, y, row, acc, x0, x1, y0, y1, cnt;
    // 水平遍（1D 滑动计数 O(N)）
    for (y = 0; y < Hh; y++) {
      row = y * W; acc = 0;
      for (x = 0; x <= r && x < W; x++) acc += src[row + x];
      for (x = 0; x < W; x++) {
        x0 = x - r; x1 = x + r;
        if (x > 0) {
          if (x1 < W) acc += src[row + x1];
          if (x0 - 1 >= 0) acc -= src[row + x0 - 1];
        }
        cnt = Math.min(W - 1, x1) - Math.max(0, x0) + 1;
        tmp[row + x] = dilate ? (acc > 0 ? 1 : 0) : (acc === cnt ? 1 : 0);
      }
    }
    // 垂直遍
    for (x = 0; x < W; x++) {
      acc = 0;
      for (y = 0; y <= r && y < Hh; y++) acc += tmp[y * W + x];
      for (y = 0; y < Hh; y++) {
        y0 = y - r; y1 = y + r;
        if (y > 0) {
          if (y1 < Hh) acc += tmp[y1 * W + x];
          if (y0 - 1 >= 0) acc -= tmp[(y0 - 1) * W + x];
        }
        cnt = Math.min(Hh - 1, y1) - Math.max(0, y0) + 1;
        out[y * W + x] = dilate ? (acc > 0 ? 1 : 0) : (acc === cnt ? 1 : 0);
      }
    }
    H.sel = out;
    recountSel();
    buildSelCanvas();
    H.overlayDirty = true;
    refreshSelStats();
    toast((deltaPx > 0 ? '选区已扩展 +' : '选区已收缩 -') + r + 'px · ' + H.selCount.toLocaleString() + 'px');
  }

  // 2. 边缘限定原彩图引导吸附（Edge-Only Fast Guided Filter）：
  //    只在真实物体轮廓边缘带（高梯度区）把模糊/错位边界吸回原彩图；
  //    大面积平滑圆顶/渐变曲面 100% 原样不动，彻底杜绝 8-bit 同心圆层纹与网格纹！
  function applyGuidedRefine() {
    if (!H.work || !H.W) return;
    if (!captureEditBaseline()) return;
    var t0 = now();
    var W = H.W, Hh = H.H, n = W * Hh;
    var useColor = !!(H.colorData && H.colorW > 0 && H.colorH > 0);
    var guideFull = new Float32Array(n);
    var edgeGate = new Float32Array(n);
    var i, x, y;
    if (useColor) {
      var cd = H.colorData, cw = H.colorW, ch = H.colorH, sx = cw / W, sy = ch / Hh;
      for (y = 0; y < Hh; y++) {
        var cy = Math.min(ch - 1, (y * sy) | 0) * cw;
        var row = y * W;
        for (x = 0; x < W; x++) {
          var p = (cy + Math.min(cw - 1, (x * sx) | 0)) * 4;
          guideFull[row + x] = (cd[p] * 0.299 + cd[p + 1] * 0.587 + cd[p + 2] * 0.114) / 255;
        }
      }
    } else {
      for (i = 0; i < n; i++) guideFull[i] = H.work[i] / 255;
    }

    // 计算边缘门控：仅在彩图或高度图存在明显跃变的边缘处生效，平滑圆顶权重为 0（绝不产生同心层纹！）
    for (y = 1; y < Hh - 1; y++) {
      var row = y * W;
      for (x = 1; x < W - 1; x++) {
        i = row + x;
        var cg = Math.abs(guideFull[i + 1] - guideFull[i - 1]) + Math.abs(guideFull[i + W] - guideFull[i - W]);
        var hg = (Math.abs(H.work[i + 1] - H.work[i - 1]) + Math.abs(H.work[i + W] - H.work[i - W])) / 255;
        var g = Math.max(cg, hg * 1.4);
        edgeGate[i] = g > 0.055 ? clamp((g - 0.055) / 0.12, 0, 1) : 0;
      }
    }
    // 适度羽化边缘带（r=4），使边界两侧平滑过渡且不伤平滑大面
    edgeGate = boxMeanF32(edgeGate, W, Hh, 4);
    for (i = 0; i < n; i++) edgeGate[i] = clamp(edgeGate[i] * 2.4, 0, 1);

    var ds = (n > 2500000) ? 2 : 1;
    var sw = Math.max(16, Math.floor(W / ds)), sh = Math.max(16, Math.floor(Hh / ds)), sn = sw * sh;
    var I_s = new Float32Array(sn), P_s = new Float32Array(sn);
    for (y = 0; y < sh; y++) {
      var sy0 = Math.min(Hh - 1, y * ds) * W;
      var srow = y * sw;
      for (x = 0; x < sw; x++) {
        var idx = sy0 + Math.min(W - 1, x * ds);
        I_s[srow + x] = guideFull[idx];
        P_s[srow + x] = H.work[idx] / 255;
      }
    }
    var radius = Math.max(2, Math.round(6 / ds));
    var eps = 0.0018;

    var meanI = boxMeanF32(I_s, sw, sh, radius);
    var meanP = boxMeanF32(P_s, sw, sh, radius);
    var II = new Float32Array(sn), IP = new Float32Array(sn);
    for (i = 0; i < sn; i++) { II[i] = I_s[i] * I_s[i]; IP[i] = I_s[i] * P_s[i]; }
    var meanII = boxMeanF32(II, sw, sh, radius);
    var meanIP = boxMeanF32(IP, sw, sh, radius);
    var aS = new Float32Array(sn), bS = new Float32Array(sn);
    for (i = 0; i < sn; i++) {
      var varI = Math.max(0, meanII[i] - meanI[i] * meanI[i]);
      var covIP = meanIP[i] - meanI[i] * meanP[i];
      var a = covIP / (varI + eps);
      aS[i] = a;
      bS[i] = meanP[i] - a * meanI[i];
    }
    var maS = boxMeanF32(aS, sw, sh, radius);
    var mbS = boxMeanF32(bS, sw, sh, radius);

    var outF = new Float32Array(n);
    for (y = 0; y < Hh; y++) {
      var fy = Math.min(sh - 1, y / ds), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), wy = fy - y0;
      var row = y * W, r0 = y0 * sw, r1 = y1 * sw;
      for (x = 0; x < W; x++) {
        i = row + x;
        var eg = edgeGate[i];
        if (eg <= 0.01) { outF[i] = H.work[i]; continue; }
        var fx = Math.min(sw - 1, x / ds), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), wx = fx - x0;
        var w00 = (1 - wx) * (1 - wy), w10 = wx * (1 - wy), w01 = (1 - wx) * wy, w11 = wx * wy;
        var aVal = maS[r0 + x0] * w00 + maS[r0 + x1] * w10 + maS[r1 + x0] * w01 + maS[r1 + x1] * w11;
        var bVal = mbS[r0 + x0] * w00 + mbS[r0 + x1] * w10 + mbS[r1 + x0] * w01 + mbS[r1 + x1] * w11;
        var q = clamp(aVal * guideFull[i] + bVal, 0, 1) * 255;
        outF[i] = H.work[i] * (1 - eg) + q * eg;
      }
    }

    var mask = (H.sel && H.selCount) ? H.sel : null;
    writeFloatWithBlueNoise(H.work, outF, W, Hh, mask, null);
    commitHostEdit('原图边缘吸附');
    toast((useColor ? '已按原彩图吸附边缘（平滑曲面零层纹）' : '已精修轮廓边缘') + '（' + ((now() - t0) / 1000).toFixed(2) + 's）');
  }

  // 3. 游戏级 SDF 距离场圆角倒角（Felzenszwalb-Huttenlocher 精确 O(N) 欧氏距离变换）：
  //    给选区边缘加上平滑圆角斜坡，彻底告别 90° 悬崖飞墨和侧面露白！
  function edt1d(f, n, d, v, z) {
    var k = 0, q, s;
    v[0] = 0; z[0] = -1e20; z[1] = 1e20;
    for (q = 1; q < n; q++) {
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++; v[k] = q; z[k] = s; z[k + 1] = 1e20;
    }
    k = 0;
    for (q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      var dx = q - v[k];
      d[q] = dx * dx + f[v[k]];
    }
  }

  function applySdfBevel() {
    if (!H.sel || !H.selCount || !H.W) { toast('请先用魔术棒选中要加圆角倒角的区域'); return; }
    if (!captureEditBaseline()) return;
    var W = H.W, Hh = H.H, n = W * Hh, sel = H.sel, work = H.work;
    var R = clamp(S.bevelPx | 0, 3, 80);
    // 计算选区边界外围均值（作为倒角坡脚目标高度）
    var edgeSum = 0, edgeCnt = 0, x, y, i;
    for (y = 1; y < Hh - 1; y++) {
      var row = y * W;
      for (x = 1; x < W - 1; x++) {
        i = row + x;
        if (!sel[i] && (sel[i - 1] || sel[i + 1] || sel[i - W] || sel[i + W])) {
          edgeSum += work[i]; edgeCnt++;
        }
      }
    }
    var baseH = edgeCnt ? (edgeSum / edgeCnt) : 0;

    // 精确 2D 欧氏距离场（计算选区内每个像素到最近选区外边界的真实距离）
    var INF = 1e12, dist2 = new Float32Array(n);
    for (i = 0; i < n; i++) dist2[i] = sel[i] ? INF : 0;
    var maxDim = Math.max(W, Hh);
    var f = new Float32Array(maxDim), d = new Float32Array(maxDim);
    var v = new Int32Array(maxDim), z = new Float32Array(maxDim + 1);
    for (x = 0; x < W; x++) {
      for (y = 0; y < Hh; y++) f[y] = dist2[y * W + x];
      edt1d(f, Hh, d, v, z);
      for (y = 0; y < Hh; y++) dist2[y * W + x] = d[y];
    }
    for (y = 0; y < Hh; y++) {
      var rOff = y * W;
      for (x = 0; x < W; x++) f[x] = dist2[rOff + x];
      edt1d(f, W, d, v, z);
      for (x = 0; x < W; x++) dist2[rOff + x] = d[x];
    }

    var outF = new Float32Array(n);
    for (i = 0; i < n; i++) {
      if (!sel[i]) { outF[i] = work[i]; continue; }
      var dist = Math.sqrt(dist2[i]);
      if (dist >= R) { outF[i] = work[i]; continue; }
      var t = dist / R;
      // 陶瓷/珐琅圆弧倒角曲线 sin(t * pi/2)
      var profile = Math.sin(t * Math.PI * 0.5);
      outF[i] = baseH + (work[i] - baseH) * profile;
    }
    writeFloatWithBlueNoise(work, outF, W, Hh, sel, null);
    commitHostEdit('SDF 圆角倒角');
    toast('已生成 ' + R + 'px 圆弧倒角（防悬崖飞墨露白）');
  }

  // 4. 选区内高精度 PBR 程序化纹理叠加（彻底替代 Anker 糊边图案纹理识别）
  function hash2f(ix, iy) {
    var h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function valueNoise2D(x, y) {
    var ix = Math.floor(x), iy = Math.floor(y);
    var fx = x - ix, fy = y - iy;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    var a = hash2f(ix, iy), b = hash2f(ix + 1, iy), c = hash2f(ix, iy + 1), d = hash2f(ix + 1, iy + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }

  function applyPbrTexture() {
    if (!H.work || !H.W) return;
    if (!captureEditBaseline()) return;
    var W = H.W, Hh = H.H, n = W * Hh, work = H.work;
    var mask = (H.sel && H.selCount) ? H.sel : null;
    var kind = S.pbrTexKind || 'canvas';
    var amp = clamp(S.pbrTexAmp || 20, 4, 80);
    var per = clamp(S.pbrTexPeriod || 12, 4, 64);
    var outF = new Float32Array(n);
    var x, y, i, v, nx, ny;

    for (y = 0; y < Hh; y++) {
      var row = y * W;
      for (x = 0; x < W; x++) {
        i = row + x;
        if (mask && !mask[i]) { outF[i] = work[i]; continue; }
        if (kind === 'canvas') {
          // 油画帆布编织：经纬交错凹凸 + 微弱纤维起伏
          var u = (x / per) * Math.PI * 2, wv = (y / per) * Math.PI * 2;
          var weave = Math.sin(u) * Math.cos(wv) * 0.65 + (Math.sin(u * 2) + Math.sin(wv * 2)) * 0.18;
          v = weave + (valueNoise2D(x / (per * 0.9), y / (per * 0.9)) - 0.5) * 0.4;
        } else if (kind === 'leather') {
          // 细腻荔枝皮纹：光滑细胞凸包（无高频毛刺，手感极佳）
          nx = x / per; ny = y / per;
          var cx = Math.floor(nx), cy = Math.floor(ny), minD = 9;
          for (var oy = -1; oy <= 1; oy++) {
            for (var ox = -1; ox <= 1; ox++) {
              var px = cx + ox + hash2f(cx + ox, cy + oy) * 0.8 + 0.1;
              var py = cy + oy + hash2f(cx + ox + 17, cy + oy + 31) * 0.8 + 0.1;
              var dd = (nx - px) * (nx - px) + (ny - py) * (ny - py);
              if (dd < minD) minD = dd;
            }
          }
          v = (0.52 - Math.sqrt(minD)) * 2.2;
        } else if (kind === 'brush') {
          // 油画笔触：沿 35° 斜向拉长的厚涂刷痕
          var rx = (x * 0.82 + y * 0.57) / (per * 2.4);
          var ry = (-x * 0.57 + y * 0.82) / (per * 0.45);
          v = (valueNoise2D(rx, ry) * 0.65 + valueNoise2D(rx * 2.1, ry * 2.1) * 0.35 - 0.5) * 2.1;
        } else {
          // 金属拉丝：细腻单向拉丝微沟槽
          v = (valueNoise2D(x / (per * 5.0), y / (per * 0.35)) - 0.5) * 2.0;
        }
        outF[i] = clamp(work[i] + v * amp, 0, 255);
      }
    }
    writeFloatWithBlueNoise(work, outF, W, Hh, mask, null);
    var names = { canvas: '油画帆布', leather: '细腻皮纹', brush: '油画笔触', brushed: '金属拉丝' };
    commitHostEdit('叠纹理:' + (names[kind] || kind));
    toast('已叠加「' + (names[kind] || kind) + '」凹凸纹理（' + (mask ? '选区内精准贴边' : '全图') + '）');
  }

  // 5. 一键导入外部超高清高度图（SculptOK / Owl3D / ComfyUI 深度+法线图直写 Studio 切片缓冲区）
  function importExternalHeightmap() {
    if (!H.work || !H.W) return;
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/png,image/jpeg,image/webp,image/bmp';
    inp.onchange = function () {
      var file = inp.files && inp.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var im = new Image();
        im.onload = function () {
          if (!captureEditBaseline()) return;
          var W = H.W, Hh = H.H, n = W * Hh;
          var cv = document.createElement('canvas');
          cv.width = W; cv.height = Hh;
          var cx = cv.getContext('2d');
          cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
          cx.drawImage(im, 0, 0, W, Hh);
          var rgba = cx.getImageData(0, 0, W, Hh).data;
          var outF = new Float32Array(n);
          for (var i = 0; i < n; i++) {
            var o = i * 4;
            outF[i] = rgba[o] * 0.299 + rgba[o + 1] * 0.587 + rgba[o + 2] * 0.114;
          }
          var mask = (H.sel && H.selCount) ? H.sel : null;
          writeFloatWithBlueNoise(H.work, outF, W, Hh, mask, null);
          commitHostEdit('导入外部高度图');
          toast('已写入外部高度图 ' + im.naturalWidth + '×' + im.naturalHeight + ' → 实印缓冲区（Ctrl+Z 可撤）');
        };
        im.onerror = function () { toast('无法解码所选高度图文件'); };
        im.src = reader.result;
      };
      reader.readAsDataURL(file);
    };
    inp.click();
  }

  function bridgeHeaders(extra) {
    var h = Object.assign({}, extra || {});
    var tk = (typeof window.__EM_BRIDGE_TOKEN__ === 'string' && window.__EM_BRIDGE_TOKEN__.trim()) || '';
    if (tk) h['X-CraftKit-Token'] = tk;
    return h;
  }

  // 外部或 craft-forge 生成的灰度高度图直写当前 3D 详细编辑页（实时刷新右侧 3D 预览，Ctrl+Z 完整可撤）
  function applyExternalGrayUrl(dataUrl, label, opts) {
    if (!H.work || !H.W) return Promise.reject(new Error('未进入浮雕高度图编辑页'));
    var expectedSession = (opts && opts.expectedSession != null) ? opts.expectedSession : H.session;
    // P1-09 (F24): 请求发起时的会话与当前会话不匹配，立即拒绝跨图串写！
    if (H.session !== expectedSession || !H.attached) {
      return Promise.reject(new Error('浮雕编辑会话已切换，已放弃写入旧高度图'));
    }
    var reqSession = expectedSession;
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () {
        try {
          // F24: 解码完成前若编辑页已切换/卸载，拒绝把旧结果写进新高度图！
          if (H.session !== reqSession || !H.attached || !H.work || !H.W) {
            return reject(new Error('浮雕编辑会话已切换，已放弃写入旧高度图'));
          }
          if (!captureEditBaseline()) return reject(new Error('无法保存撤销基线'));
          var W = H.W, Hh = H.H, n = W * Hh;
          var cv = document.createElement('canvas'); cv.width = W; cv.height = Hh;
          var cx = cv.getContext('2d');
          cx.imageSmoothingEnabled = true; cx.imageSmoothingQuality = 'high';
          cx.drawImage(im, 0, 0, W, Hh);
          var rgba = cx.getImageData(0, 0, W, Hh).data;
          var outF = new Float32Array(n);
          for (var i = 0; i < n; i++) {
            var o = i * 4;
            outF[i] = rgba[o] * 0.299 + rgba[o + 1] * 0.587 + rgba[o + 2] * 0.114;
          }
          var mask = (H.sel && H.selCount) ? H.sel : null;
          writeFloatWithBlueNoise(H.work, outF, W, Hh, mask, null);
          commitHostEdit(label || 'RTX 雕塑浮雕');
          resolve({ w: W, h: Hh, masked: !!mask });
        } catch (err) { reject(err); }
      };
      im.onerror = function () { reject(new Error('高度图解码失败')); };
      im.src = dataUrl;
    });
  }

  function getColorDataUrl() {
    if (!H.colorCanvas) acquireColor(true);
    if (!H.colorCanvas) return null;
    try { return H.colorCanvas.toDataURL('image/png'); } catch (e) { return null; }
  }

  /* ---------------------------------------------------------- 叠加层 */
  function ensureOverlay() {
    if (H.ov && H.ov.parentNode) return H.ov;
    var stale = document.querySelectorAll('[data-em-mh-overlay]');
    for (var i = 0; i < stale.length; i++) {
      if (stale[i].parentNode) stale[i].parentNode.removeChild(stale[i]);
    }
    H.ov = null; H.ovCtx = null; H.ovRect = null;
    var cv = document.createElement('canvas');
    cv.setAttribute('data-em-mh-overlay', '1');
    cv.style.cssText = 'position:fixed;pointer-events:none;z-index:2147482000;display:none';
    document.body.appendChild(cv);
    H.ov = cv;
    H.ovCtx = cv.getContext('2d');
    return cv;
  }

  function layoutOverlay() {
    var cv = H.ov, canvas = H.canvas;
    if (!cv || !canvas || !canvas.isConnected) return null;
    var rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) { cv.style.display = 'none'; return null; }
    var dpr = window.devicePixelRatio || 1;
    var bw = Math.round(rect.width * dpr), bh = Math.round(rect.height * dpr);
    if (H.ovW !== bw || H.ovH !== bh) { H.ovW = bw; H.ovH = bh; cv.width = bw; cv.height = bh; }
    if (!H.ovRect || H.ovRect.left !== rect.left || H.ovRect.top !== rect.top ||
        H.ovRect.width !== rect.width || H.ovRect.height !== rect.height) {
      H.ovRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      cv.style.left = rect.left + 'px';
      cv.style.top = rect.top + 'px';
      cv.style.width = rect.width + 'px';
      cv.style.height = rect.height + 'px';
    }
    return rect;
  }

  /* ---------------- 物理热力图 / 陡坡体检 / 层纹模拟 & SAM 语义泊松推拉 (v3.6) */
  var TURBO_LUT = null;
  function getTurboLut() {
    if (TURBO_LUT) return TURBO_LUT;
    var stops = [
      [0.00, 48, 18, 59], [0.15, 65, 68, 173], [0.30, 40, 152, 232],
      [0.45, 36, 211, 157], [0.60, 154, 237, 68], [0.75, 246, 188, 38],
      [0.88, 234, 88, 22], [1.00, 152, 12, 28],
    ];
    var lut = new Uint8Array(256 * 3);
    for (var i = 0; i < 256; i++) {
      var t = i / 255, k = 0;
      while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
      var a = stops[k], b = stops[k + 1];
      var f = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0;
      lut[i * 3] = Math.round(a[1] + (b[1] - a[1]) * f);
      lut[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * f);
      lut[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * f);
    }
    TURBO_LUT = lut;
    return lut;
  }

  function readHostThickMm() {
    try {
      var set = document.querySelector('[class*="_settingsPanel_"]');
      if (set) {
        var m = (set.innerText || '').match(/厚度[\s\S]{0,24}?([0-9]+(?:\.[0-9]+)?)\s*mm/i);
        if (m) {
          var v = parseFloat(m[1]);
          if (isFinite(v) && v >= 0.2 && v <= 6.0) return v;
        }
      }
    } catch (_) {}
    return 0;
  }

  function getThickMm(force) {
    var tNow = now();
    if (!force && H.cachedThickMm > 0 && (tNow - H.thickAt) < 600) return H.cachedThickMm;
    var v = readHostThickMm();
    if (!v) {
      try {
        var mc = (window.EM505 && window.EM505.find && window.EM505.find.fabric && window.EM505.find.fabric()) || window.__emFabric;
        var ao = mc && mc.getActiveObject && mc.getActiveObject();
        if (ao && ao.thickness) v = clamp(Number(ao.thickness) || 0, 0.2, 6.0);
      } catch (_) {}
    }
    if (!v && window.__EM_CF_LAST_GEO && window.__EM_CF_LAST_GEO.thicknessMm) {
      v = clamp(Number(window.__EM_CF_LAST_GEO.thicknessMm) || 2.5, 0.2, 6.0);
    }
    H.cachedThickMm = v || 2.5;
    H.thickAt = tNow;
    return H.cachedThickMm;
  }

  function getReliefPhysInfo() {
    var thickMm = getThickMm(false), physW = 85, physH = 85;
    try {
      var mc = (window.EM505 && window.EM505.find && window.EM505.find.fabric && window.EM505.find.fabric()) || window.__emFabric;
      var ao = mc && mc.getActiveObject && mc.getActiveObject();
      if (ao && mc && mc.editor && typeof mc.editor.getCanvasDpi === 'function') {
        var dpi = mc.editor.getCanvasDpi() || 50;
        var w = (ao.width || 0) * Math.abs(ao.scaleX || 1);
        var h = (ao.height || 0) * Math.abs(ao.scaleY || 1);
        if (w > 4 && h > 4 && dpi > 10 && dpi < 600) {
          physW = Math.max(10, (w * 25.4) / dpi);
          physH = Math.max(10, (h * 25.4) / dpi);
        }
      }
    } catch (_) {}
    var lg = window.__EM_CF_LAST_GEO;
    if (lg && lg.physW && physW === 85) {
      physW = Number(lg.physW) || 85; physH = Number(lg.physH) || 85;
    } else if (H.W > 0 && H.H > 0) {
      var asp = H.W / H.H;
      if (asp >= 1) { physH = 85; physW = 85 * asp; } else { physW = 85; physH = 85 / asp; }
    }
    return { thickMm: thickMm, physW: physW, physH: physH };
  }

  function ensureSlopeField() {
    if (!H.work || !H.W || !H.H) return null;
    var phys = getReliefPhysInfo();
    var sk = H.pixVer + '_' + phys.thickMm.toFixed(2) + '_' + phys.physW.toFixed(1);
    if (H.slopeField && H.slopeVer === sk) return { deg: H.slopeField, sw: H.slopeW, sh: H.slopeH, phys: phys, stats: H.diagStats };
    var W = H.W, Hh = H.H;
    var sc = Math.min(1, 512 / Math.max(W, Hh));
    var sw = Math.max(32, Math.round(W * sc)), sh = Math.max(32, Math.round(Hh * sc));
    var bufA = new Float32Array(sw * sh), bufB = new Float32Array(sw * sh);
    var rx = W / sw, ry = Hh / sh;
    for (var y = 0; y < sh; y++) {
      var sy = Math.min(Hh - 1, Math.floor((y + 0.5) * ry)) * W;
      for (var x = 0; x < sw; x++) {
        bufA[y * sw + x] = H.work[sy + Math.min(W - 1, Math.floor((x + 0.5) * rx))];
      }
    }
    // 2-pass 3x3 separable smooth removes 8-bit contour noise while keeping true physical slopes crisp
    for (var pass = 0; pass < 2; pass++) {
      for (var y1 = 0; y1 < sh; y1++) {
        var r = y1 * sw;
        for (var x1 = 0; x1 < sw; x1++) {
          bufB[r + x1] = (bufA[r + (x1 > 0 ? x1 - 1 : 0)] + bufA[r + x1] + bufA[r + (x1 < sw - 1 ? x1 + 1 : sw - 1)]) / 3;
        }
      }
      for (var y2 = 0; y2 < sh; y2++) {
        var rm = (y2 > 0 ? y2 - 1 : 0) * sw, r0 = y2 * sw, rp = (y2 < sh - 1 ? y2 + 1 : sh - 1) * sw;
        for (var x2 = 0; x2 < sw; x2++) bufA[r0 + x2] = (bufB[rm + x2] + bufB[r0 + x2] + bufB[rp + x2]) / 3;
      }
    }
    var degArr = new Float32Array(sw * sh);
    var pxMm = Math.max(0.02, phys.physW / sw);
    var zScale = (phys.thickMm / 255.0) / pxMm;
    var RAD2DEG = 180 / Math.PI;
    var maxDeg = 0, warnN = 0, dangerN = 0, activeN = 0;
    for (var y3 = 0; y3 < sh; y3++) {
      var ym = (y3 > 0 ? y3 - 1 : 0) * sw, r3 = y3 * sw, yp = (y3 < sh - 1 ? y3 + 1 : sh - 1) * sw;
      for (var x3 = 0; x3 < sw; x3++) {
        var xm = x3 > 0 ? x3 - 1 : 0, xp = x3 < sw - 1 ? x3 + 1 : sw - 1;
        var gx = 0.5 * (bufA[r3 + xp] - bufA[r3 + xm]) * zScale;
        var gy = 0.5 * (bufA[yp + x3] - bufA[ym + x3]) * zScale;
        var d = Math.atan(Math.hypot(gx, gy)) * RAD2DEG;
        degArr[r3 + x3] = d;
        if (bufA[r3 + x3] > 3) {
          activeN++;
          if (d > maxDeg) maxDeg = d;
          if (d >= 38) warnN++;
          if (d >= 52) dangerN++;
        }
      }
    }
    H.slopeField = degArr; H.slopeW = sw; H.slopeH = sh; H.slopeVer = sk;
    H.diagStats = {
      maxDeg: maxDeg,
      warnPct: activeN ? (warnN * 100 / activeN) : 0,
      dangerPct: activeN ? (dangerN * 100 / activeN) : 0,
      estLayers: Math.max(1, Math.round(phys.thickMm / 0.08)),
      thickMm: phys.thickMm,
      physW: phys.physW,
      physH: phys.physH,
    };
    return { deg: degArr, sw: sw, sh: sh, phys: phys, stats: H.diagStats };
  }

  function ensureDiagCanvas() {
    if (S.viewMode === 'gray' || S.viewMode === 'color' || !H.work || !H.W || !H.H) return null;
    var phys = getReliefPhysInfo();
    var wg = ensureWorkSmall();
    var sw = wg.w, sh = wg.h, sn = sw * sh, sbuf = wg.buf;
    var key = S.viewMode + '_' + H.pixVer + '_' + phys.thickMm.toFixed(2) + '_' + sw + 'x' + sh;
    if (H.diagCanvas && H.diagKey === key) return H.diagCanvas;
    var cv = H.diagCanvas || document.createElement('canvas');
    if (cv.width !== sw || cv.height !== sh) { cv.width = sw; cv.height = sh; }
    var ctx = cv.getContext('2d');
    var img = ctx.createImageData(sw, sh), d = img.data;
    if (S.viewMode === 'height') {
      H.diagStats = { thickMm: phys.thickMm, physW: phys.physW, physH: phys.physH, maxDeg: 0, warnPct: 0, dangerPct: 0 };
      var lut = getTurboLut();
      for (var i = 0; i < sn; i++) {
        var v = sbuf[i] | 0, o = i * 4, lo = v * 3;
        d[o] = lut[lo]; d[o + 1] = lut[lo + 1]; d[o + 2] = lut[lo + 2]; d[o + 3] = v > 0 ? 235 : 0;
      }
    } else if (S.viewMode === 'slope') {
      var sf = ensureSlopeField();
      if (!sf) return null;
      var sfw = sf.sw, sfh = sf.sh, degs = sf.deg;
      var sxR = sfw / sw, syR = sfh / sh;
      for (var y = 0; y < sh; y++) {
        var sy = Math.min(sfh - 1, Math.floor((y + 0.5) * syR)) * sfw;
        var row = y * sw;
        for (var x = 0; x < sw; x++) {
          var v2 = sbuf[row + x] | 0;
          var o2 = (row + x) * 4;
          if (v2 <= 2) { d[o2 + 3] = 0; continue; }
          var dg = degs[sy + Math.min(sfw - 1, Math.floor((x + 0.5) * sxR))];
          if (dg < 26) {
            d[o2] = 34; d[o2 + 1] = 197; d[o2 + 2] = 94; d[o2 + 3] = 44;
          } else if (dg < 38) {
            var t1 = (dg - 26) / 12;
            d[o2] = Math.round(160 + 90 * t1); d[o2 + 1] = Math.round(215 - 15 * t1); d[o2 + 2] = 24; d[o2 + 3] = Math.round(95 + 65 * t1);
          } else if (dg < 52) {
            var t2 = (dg - 38) / 14;
            d[o2] = 249; d[o2 + 1] = Math.round(145 - 85 * t2); d[o2 + 2] = 22; d[o2 + 3] = Math.round(170 + 55 * t2);
          } else {
            d[o2] = 239; d[o2 + 1] = 28; d[o2 + 2] = 52; d[o2 + 3] = 232;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    H.diagCanvas = cv; H.diagKey = key;
    return cv;
  }

  function drawDiagLegend(ctx, vw, vh) {
    if (S.viewMode === 'gray' || S.viewMode === 'color' || !H.diagStats) return;
    var st = H.diagStats;
    var pad = 10, boxW = 224, boxH = 42;
    var bx = Math.max(pad, vw - boxW - pad), by = Math.max(pad, vh - boxH - pad);
    ctx.save();
    ctx.fillStyle = 'rgba(18,22,28,0.82)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, boxW, boxH, 8); else ctx.rect(bx, by, boxW, boxH);
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 10.5px "Microsoft YaHei",system-ui,sans-serif';
    if (S.viewMode === 'height') {
      ctx.fillText('高度热力 (0 ~ ' + st.thickMm.toFixed(2) + 'mm)', bx + 9, by + 15);
      var grad = ctx.createLinearGradient(bx + 9, 0, bx + boxW - 9, 0);
      grad.addColorStop(0.0, '#30123b'); grad.addColorStop(0.25, '#2898e8'); grad.addColorStop(0.5, '#24d39d');
      grad.addColorStop(0.75, '#f6bc26'); grad.addColorStop(1.0, '#980c1c');
      ctx.fillStyle = grad;
      ctx.fillRect(bx + 9, by + 20, boxW - 18, 6);
      ctx.fillStyle = '#cbd5e1'; ctx.font = '10px system-ui';
      ctx.fillText('0mm', bx + 9, by + 37);
      ctx.fillText((st.thickMm * 0.5).toFixed(1) + 'mm', bx + boxW * 0.43, by + 37);
      ctx.fillText(st.thickMm.toFixed(1) + 'mm', bx + boxW - 36, by + 37);
    } else if (S.viewMode === 'slope') {
      ctx.fillText('陡坡风险 · 最高 ' + st.maxDeg.toFixed(0) + '° · 过陡 ' + st.dangerPct.toFixed(1) + '%', bx + 9, by + 15);
      var items = [['#22c55e', '平缓'], ['#eab308', '偏陡'], ['#f97316', '较陡'], ['#ef1c34', '过陡']];
      var x = bx + 9;
      ctx.font = '10px "Microsoft YaHei",system-ui';
      for (var i = 0; i < items.length; i++) {
        ctx.fillStyle = items[i][0]; ctx.fillRect(x, by + 24, 8, 8);
        ctx.fillStyle = '#e2e8f0'; ctx.fillText(items[i][1], x + 11, by + 32);
        x += 52;
      }
    }
    ctx.restore();
  }

  function updateSamUi() {
    var st = $('sam-stat');
    var sl = $('sam-delta'), sv = $('sam-delta-v');
    if (sl) { sl.value = String(S.samDeltaMm); sl.disabled = S.samBusy || !H.samMaskId; }
    if (sv) sv.textContent = (S.samDeltaMm >= 0 ? '+' : '') + S.samDeltaMm.toFixed(2) + 'mm';
    ['fine', 'part', 'whole'].forEach(function (g) { setPressed($('sam-g-' + g), S.samGran === g); });
    var bApply = $('sam-apply'), bFlat = $('sam-flat'), bReset = $('sam-reset');
    if (bApply) {
      bApply.disabled = S.samBusy || !H.samMaskId;
      if (Math.abs(S.samDeltaMm) < 0.01) bApply.textContent = '应用微调';
      else bApply.textContent = (S.samDeltaMm > 0 ? '抬高 +' : '压低 ') + S.samDeltaMm.toFixed(1) + 'mm';
    }
    if (bFlat) bFlat.disabled = S.samBusy || !H.samMaskId;
    if (bReset) bReset.disabled = S.samBusy || (!H.samEdits.length && !H.samMaskId);
    if (st) {
      if (S.samBusy) st.textContent = '正在识别部位并平滑重算…';
      else if (H.samMaskStats) {
        st.textContent = '已选中部位（' + H.samMaskStats.areaPct + '% · 均高 ' + H.samMaskStats.avgHeightMm + 'mm）' +
          (H.samEdits.length ? ' · 已调 ' + H.samEdits.length + ' 处' : '');
      } else {
        st.textContent = '点击高度图或彩图窗任意部位，可单独平滑抬高或压低';
      }
    }
  }

  function computeSamTargetSig() {
    // P1-09 (F23): 与 craft-forge.js 完全一致的 16×16 完整 8-bit RGBA + 像素尺寸摘要，杜绝低位颜色与 Alpha 碰撞！
    try {
      if (!H.colorCanvas) acquireColor(true);
      if (!H.colorCanvas) return '';
      var nw = H.colorCanvas.naturalWidth || H.colorCanvas.width || 0;
      var nh = H.colorCanvas.naturalHeight || H.colorCanvas.height || 0;
      var cv = document.createElement('canvas');
      cv.width = 16; cv.height = 16;
      var cx = cv.getContext('2d', { willReadFrequently: true });
      cx.clearRect(0, 0, 16, 16);
      cx.drawImage(H.colorCanvas, 0, 0, 16, 16);
      var d = cx.getImageData(0, 0, 16, 16).data;
      var out = nw + 'x' + nh + ':';
      for (var i = 0; i < d.length; i += 4) {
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

  async function runSamPickAt(px, py, op) {
    if (S.samBusy || !H.W || !H.H) return;
    var reqSession = H.session;
    var curSig = computeSamTargetSig();
    if (H.samTargetSig && curSig && H.samTargetSig !== curSig) {
      H.samGeoKey = null; H.samPoints = []; H.samMaskId = null; H.samMaskImg = null; H.samMaskStats = null; H.samEdits = [];
    }
    var xn = clamp(px / H.W, 0, 1), yn = clamp(py / H.H, 0, 1);
    if (op === 'new' || !H.samPoints.length) H.samPoints = [[xn, yn, 1]];
    else H.samPoints.push([xn, yn, op === 'sub' ? 0 : 1]);

    S.samBusy = true; updateSamUi();
    try {
      // A09 / F23: 仅当 __EM_CF_LAST_GEO 具备非空且完全匹配的 colorSig 与尺寸时才继承，否则发送当前原图提取
      var lg = window.__EM_CF_LAST_GEO;
      var lgMatches = !!(lg && lg.geoKey && lg.colorSig && curSig && lg.colorSig === curSig &&
        (!lg.imgW || !H.W || (Math.abs(lg.imgW - H.W) <= 4 && Math.abs(lg.imgH - H.H) <= 4)));
      var gk = (H.samGeoKey && H.samTargetSig && curSig && H.samTargetSig === curSig) ? H.samGeoKey : (lgMatches ? lg.geoKey : '');
      var body = { points: H.samPoints, granularity: S.samGran, thicknessMm: getReliefPhysInfo().thickMm };
      if (gk) body.geoKey = gk;
      else {
        var cUrl = getColorDataUrl();
        if (!cUrl) throw new Error('正在载入原图，请稍等 1 秒再点');
        body.image = cUrl;
        toast('首次分析图片部位，稍候片刻即可快速调高…', 4000);
      }
      var capSam = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || (window.EM && window.EM.capabilities) || { loopback: true, proBridge: true };
      if (!capSam.loopback || !capSam.proBridge) {
        toast('网页扩展版未接入本机 AI 引擎，请使用纯前端魔棒 / 轮廓选区 / 容差画笔');
        return;
      }
      var resp = await fetch(getBridgeBase() + '/v1/vision/relief-sam-pick', {
        method: 'POST', headers: bridgeHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
      });
      var j = await resp.json();
      if (H.session !== reqSession || !H.attached) return;
      if (!j || !j.ok) {
        if (j && j.cacheMiss) {
          H.samGeoKey = null;
          var cUrl2 = getColorDataUrl();
          if (cUrl2) {
            body.geoKey = ''; body.image = cUrl2;
            toast('正在重新分析图片部位…', 3500);
            var r2 = await fetch(getBridgeBase() + '/v1/vision/relief-sam-pick', {
              method: 'POST', headers: bridgeHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
            });
            j = await r2.json();
            if (H.session !== reqSession || !H.attached) return;
          }
        }
      }
      if (!j || !j.ok) throw new Error((j && j.error) || '部位识别失败');
      H.samTargetSig = curSig;
      H.samGeoKey = j.geoKey;
      H.samMaskId = j.maskId;
      H.samMaskStats = { areaPct: j.areaPct, avgHeightMm: j.avgHeightMm, minHeightMm: j.minHeightMm, maxHeightMm: j.maxHeightMm };
      if (j.maskPreview) {
        var im = new Image();
        im.onload = function () {
          if (H.session !== reqSession || !H.attached || H.samMaskId !== j.maskId) return;
          H.samMaskImg = im;
          H.overlayDirty = true;
        };
        im.src = j.maskPreview;
      }
      toast('已选中部位（均高 ' + j.avgHeightMm + 'mm），拖滑杆后点应用即可', 2400);
    } catch (e) {
      if (H.session === reqSession) toast('部位选取失败：' + (e.message || String(e)), 3000);
    } finally {
      S.samBusy = false; updateSamUi(); H.overlayDirty = true;
    }
  }

  async function applySamEdit(mode, customDeltaMm) {
    var capSam = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || (window.EM && window.EM.capabilities) || { loopback: true, proBridge: true };
    if (!capSam.loopback || !capSam.proBridge) return;
    if (S.samBusy || !H.samMaskId || !H.samGeoKey) { toast('请先点击图片上的一个部位'); return; }
    var reqSession = H.session;
    var reqGeoKey = H.samGeoKey;
    var dMm = customDeltaMm != null ? customDeltaMm : S.samDeltaMm;
    var nextEdits = H.samEdits.filter(function (e) { return e.maskId !== H.samMaskId; });
    nextEdits.push({
      maskId: H.samMaskId,
      mode: mode || 'offset',
      deltaMm: mode === 'flatten' ? 0 : dMm,
      featherPx: 8,
    });
    S.samBusy = true; updateSamUi();
    try {
      var phys = getReliefPhysInfo();
      var lg = window.__EM_CF_LAST_GEO || {};
      var resp = await fetch(getBridgeBase() + '/v1/vision/relief-solve', {
        method: 'POST',
        headers: bridgeHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          geoKey: reqGeoKey,
          sceneMode: lg.sceneMode || 'portrait',
          thicknessMm: phys.thickMm,
          physWidthMm: phys.physW,
          physHeightMm: phys.physH,
          reliefStrength: (lg.reliefStrength != null ? lg.reliefStrength / 100 : 0.75),
          bgFlatten: lg.bgFlatten !== false,
          bevelPx: lg.bevelPx != null ? lg.bevelPx : 8,
          regionEdits: nextEdits,
        }),
      });
      var j = await resp.json();
      if (H.session !== reqSession || !H.attached || H.samGeoKey !== reqGeoKey) return;
      if (!j || !j.ok || !j.image) throw new Error((j && j.error) || '高度更新失败');
      await applyExternalGrayUrl(j.image, '点选调高:' + (mode === 'flatten' ? '拉平' : ((dMm >= 0 ? '+' : '') + dMm.toFixed(2) + 'mm')), { expectedSession: reqSession });
      H.samEdits = nextEdits;
      toast('已平滑更新部位高度（Ctrl+Z 可撤销）', 2200);
    } catch (e) {
      if (H.session === reqSession) toast('调高失败：' + (e.message || String(e)), 3000);
    } finally {
      S.samBusy = false; updateSamUi(); H.overlayDirty = true;
    }
  }

  async function resetSamEdits() {
    var capSam = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || (window.EM && window.EM.capabilities) || { loopback: true, proBridge: true };
    if (!capSam.loopback || !capSam.proBridge) return;
    var reqSession = H.session;
    var reqGeoKey = H.samGeoKey;
    H.samPoints = []; H.samMaskId = null; H.samMaskImg = null; H.samMaskStats = null;
    if (!H.samEdits.length || !reqGeoKey) { updateSamUi(); H.overlayDirty = true; return; }
    S.samBusy = true; updateSamUi();
    try {
      var phys = getReliefPhysInfo();
      var lg = window.__EM_CF_LAST_GEO || {};
      var resp = await fetch(getBridgeBase() + '/v1/vision/relief-solve', {
        method: 'POST',
        headers: bridgeHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          geoKey: reqGeoKey, sceneMode: lg.sceneMode || 'portrait', thicknessMm: phys.thickMm, physWidthMm: phys.physW, physHeightMm: phys.physH,
          reliefStrength: (lg.reliefStrength != null ? lg.reliefStrength / 100 : 0.75),
          bgFlatten: lg.bgFlatten !== false, bevelPx: lg.bevelPx != null ? lg.bevelPx : 8,
          regionEdits: [],
        }),
      });
      var j = await resp.json();
      // F24 / P2-08: 会话切换后丢弃过期回包；仅在后端返回有效灰图且成功提交后才清空编辑历史并提示成功！
      if (H.session !== reqSession || !H.attached || H.samGeoKey !== reqGeoKey) return;
      if (!j || !j.ok || !j.image) {
        throw new Error((j && j.cacheMiss) ? '几何缓存已过期，无法远程重置（可使用 Ctrl+Z 撤销）' : ((j && j.error) || '重置部位调高失败'));
      }
      await applyExternalGrayUrl(j.image, '重置点选调高', { expectedSession: reqSession });
      H.samEdits = [];
      toast('已重置全部部位调高');
    } catch (e) {
      if (H.session === reqSession) toast('重置失败：' + (e && e.message ? e.message : String(e)), 2800);
    }
    finally { S.samBusy = false; updateSamUi(); H.overlayDirty = true; }
  }

  function setViewMode(m) {
    if (m === 'color' && !H.colorCanvas) acquireColor(false);
    S.viewMode = m;
    ['color', 'gray', 'height', 'slope'].forEach(function (k) { setPressed($('vm-' + k), k === m); });
    H.overlayDirty = true;
  }

  function redrawOverlay() {
    var cv = H.ov, ctx = H.ovCtx;
    if (!cv || !ctx) return;
    var rect = layoutOverlay();
    if (!rect) return;
    var view = getView();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(cv.width / rect.width, 0, 0, cv.height / rect.height, 0, 0);
    var drew = false;
    if (view) {
      var f = canvasScaleFactors(H.canvas, rect);
      var ox = view.offsetX / f.sx, oy = view.offsetY / f.sy;
      var sx = view.scale / f.sx, sy = view.scale / f.sy, vw = rect.width, vh = rect.height;
      ctx.imageSmoothingEnabled = view.scale < 2;
      if (S.viewMode === 'color') {
        if (H.colorCanvas) {
          ctx.globalAlpha = S.colorAlpha;
          drew = drawMapped(ctx, H.colorCanvas, ox, oy, sx, sy, vw, vh) || drew;
          ctx.globalAlpha = 1;
        }
      } else if (S.viewMode !== 'gray') {
        var dc = ensureDiagCanvas();
        if (dc) {
          ctx.globalAlpha = S.viewMode === 'slope' ? 0.85 : 0.90;
          drew = drawMapped(ctx, dc, ox, oy, sx, sy, vw, vh) || drew;
          ctx.globalAlpha = 1;
          drawDiagLegend(ctx, vw, vh);
        }
      }
      if (S.tool === 'sam' && H.samMaskImg) {
        ctx.globalAlpha = 0.50;
        ctx.drawImage(H.samMaskImg, ox, oy, H.W * sx, H.H * sy);
        ctx.globalAlpha = 1;
        for (var pi = 0; pi < H.samPoints.length; pi++) {
          var pt = H.samPoints[pi];
          var px = ox + pt[0] * H.W * sx, py = oy + pt[1] * H.H * sy;
          ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2);
          ctx.fillStyle = pt[2] ? '#22c55e' : '#ef4444'; ctx.fill();
          ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke();
        }
        drew = true;
      }
      if (S.showEdges && S.tool === 'wand' && (S.pickMode === 'edge' || S.pickMode === 'colorEdge')) {
        ctx.globalAlpha = 0.72;
        drew = drawMapped(ctx, buildEdgeCanvas(), ox, oy, sx, sy, vw, vh) || drew;
        ctx.globalAlpha = 1;
      }
      if (H.selCount && S.dimOutside && H.selDim) drew = drawMapped(ctx, H.selDim, ox, oy, sx, sy, vw, vh) || drew;
      if (H.selCount && S.tint && H.selCanvas) drew = drawMapped(ctx, H.selCanvas, ox, oy, sx, sy, vw, vh) || drew;
      if (H.selCount) drew = drawMaskContour(ctx, H.sel, H.selVer, ox, oy, sx, sy, vw, vh, SEL_LINE, H.selContour) || drew;
      if (S.hoverPreview && S.tool === 'wand' && !H.drag) {
        drew = drawMaskContour(ctx, H.hoverMask, H.hoverVer, ox, oy, sx, sy, vw, vh, HOVER_LINE, H.hoverContour) || drew;
      }
    }
    // 指针标记：永远画在指针正下方（魔术棒=准星，魔术画笔=笔头圆环+准星）
    if (view && H.anchor) {
      var age = now() - H.anchor.t;
      var k = age / 800;
      if (k >= 1) { H.anchor = null; }
      else {
        var a = Math.max(0, 1 - k * k);
        var s = 9 + 10 * k;
        var ax = ox + (H.anchor.ix + 0.5) * sx, ay = oy + (H.anchor.iy + 0.5) * sy;
        ctx.globalAlpha = a;
        ctx.strokeStyle = 'rgba(0,0,0,.9)'; ctx.lineWidth = 3.4;
        ctx.strokeRect(ax - s, ay - s, s * 2, s * 2);
        ctx.strokeStyle = 'rgba(255,232,60,1)'; ctx.lineWidth = 1.6;
        ctx.strokeRect(ax - s, ay - s, s * 2, s * 2);
        ctx.globalAlpha = 1;
        drew = true;
      }
    }
    if (view && H.cursor) {
      var cx = H.cursor.x, cy = H.cursor.y;
      if (S.tool === 'brush') {
        var r = brushRadiusPx() * view.scale;
        if (r >= 2.5) {
          ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(0,0,0,.65)'; ctx.lineWidth = 3; ctx.stroke();
          ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.lineWidth = 1; ctx.stroke();
        }
      }
      // 准星：黑色描边 + 亮黄中心，任何底色上都看得见，且就在指针位置
      var arm = 7;
      ctx.beginPath();
      ctx.moveTo(cx - arm, cy); ctx.lineTo(cx - 2, cy);
      ctx.moveTo(cx + 2, cy); ctx.lineTo(cx + arm, cy);
      ctx.moveTo(cx, cy - arm); ctx.lineTo(cx, cy - 2);
      ctx.moveTo(cx, cy + 2); ctx.lineTo(cx, cy + arm);
      ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = 3; ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - arm, cy); ctx.lineTo(cx - 2, cy);
      ctx.moveTo(cx + 2, cy); ctx.lineTo(cx + arm, cy);
      ctx.moveTo(cx, cy - arm); ctx.lineTo(cx, cy - 2);
      ctx.moveTo(cx, cy + 2); ctx.lineTo(cx, cy + arm);
      ctx.strokeStyle = 'rgba(255,232,60,1)'; ctx.lineWidth = 1.2; ctx.stroke();
      drew = true;
    }
    cv.style.display = drew ? 'block' : 'none';
  }

  function hookRedrawRef() {
    var ref = H.props && H.props.redrawRef;
    var active = H.redrawHook;
    if (active && active.ref === ref && ref.current === active.wrapped) return;
    if (H.unhookRedraw) H.unhookRedraw();
    if (!ref || typeof ref.current !== 'function') return;
    var original = ref.current, canvas = H.canvas;
    function wrapped() {
      prepareHostContext(canvas, getView());
      return original.apply(this, arguments);
    }
    H.redrawHook = { ref: ref, wrapped: wrapped };
    H.unhookRedraw = function () {
      if (ref.current === wrapped) ref.current = original;
      H.redrawHook = H.unhookRedraw = null;
    };
    ref.current = wrapped;
  }

  function prepareHostContext(canvas, view) {
    var ctx = canvas && canvas.getContext('2d');
    if (!ctx) return null;
    var dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = !(view && view.scale >= 2);
    return ctx;
  }

  function redrawHost() {
    hookRedrawRef();
    var ref = H.props && H.props.redrawRef;
    if (ref && typeof ref.current === 'function') return ref.current();
    var view = getView(), ctx = prepareHostContext(H.canvas, view), source = H.engine && H.engine.canvas;
    if (ctx && view && source) {
      var dpr = window.devicePixelRatio || 1;
      ctx.clearRect(0, 0, H.canvas.width / dpr, H.canvas.height / dpr);
      ctx.drawImage(source, view.offsetX, view.offsetY, H.W * view.scale, H.H * view.scale);
    }
  }

  function bindContainerResize() {
    H.container = H.canvas.closest('[class*="_canvas2DContainer_"]') || H.canvas.parentElement;
    H.lastContainerW = H.lastContainerH = H.lastDpr = 0;
    H.hostCssW = H.canvas.clientWidth;
    H.hostCssH = H.canvas.clientHeight;
    hookRedrawRef();
    if (H.container && window.ResizeObserver) {
      H.resizeObserver = new ResizeObserver(resizeHost);
      H.resizeObserver.observe(H.container);
    }
    resizeHost();
  }

  function resizeHost() {
    var canvas = H.canvas, box = H.container;
    if (!H.attached || !canvas || !canvas.isConnected || !box) return;
    var cw = box.clientWidth, ch = box.clientHeight, dpr = window.devicePixelRatio || 1;
    if (cw < 20 || ch < 20 || (cw === H.lastContainerW && ch === H.lastContainerH && dpr === H.lastDpr)) return;
    var prevW = H.hostCssW, prevH = H.hostCssH;
    H.lastContainerW = H.hostCssW = cw;
    H.lastContainerH = H.hostCssH = ch;
    H.lastDpr = dpr;
    var bw = Math.round(cw * dpr), bh = Math.round(ch * dpr);
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    canvas.style.width = cw + 'px'; canvas.style.height = ch + 'px';
    var view = getView();
    if (view && prevW > 0 && prevH > 0) {
      view.offsetX += (cw - prevW) / 2;
      view.offsetY += (ch - prevH) / 2;
    }
    redrawHost();
    H.overlayDirty = true;
    updateZoomBar(canvas.getBoundingClientRect(), view);
  }

  function calcFitScale(rect) {
    return Math.min(rect.width / H.W, rect.height / H.H) * 0.9;
  }

  function panOffset(offset, size, viewport) {
    var pad = Math.min(64, Math.max(16, size * 0.25));
    return clamp(offset, Math.min(pad, size, viewport) - size, viewport - Math.min(pad, size, viewport));
  }

  function clampPan(view, rect) {
    view.offsetX = panOffset(view.offsetX, H.W * view.scale, rect.width);
    view.offsetY = panOffset(view.offsetY, H.H * view.scale, rect.height);
  }

  function zoomAt(targetScale, anchorX, anchorY, centerImage) {
    var view = getView(), canvas = H.canvas;
    if (!canvas || !view || !(view.scale > 0)) return;
    var rect = canvas.getBoundingClientRect(), fitScale = calcFitScale(rect);
    if (!(fitScale > 0)) return;
    var f = canvasScaleFactors(canvas, rect);
    var x = anchorX == null ? rect.width * f.sx / 2 : anchorX;
    var y = anchorY == null ? rect.height * f.sy / 2 : anchorY;
    var scale = clamp(targetScale, Math.min(0.05, fitScale * 0.5), Math.max(16, fitScale * 20));
    var ratio = scale / view.scale;
    view.offsetX = centerImage ? x - H.W * scale / 2 : x - (x - view.offsetX) * ratio;
    view.offsetY = centerImage ? y - H.H * scale / 2 : y - (y - view.offsetY) * ratio;
    view.scale = scale;
    clampPan(view, rect);
    clearHover();
    redrawHost();
    H.overlayDirty = true;
    updateZoomBar(rect, view);
  }

  function fitView() {
    if (H.canvas) zoomAt(calcFitScale(H.canvas.getBoundingClientRect()), null, null, true);
  }

  function ensureZoomBar() {
    var host = document.createElement('div');
    host.id = 'em-mh-zoombar';
    host.style.cssText = 'position:fixed;z-index:2147482005;display:none';
    var sh = host.attachShadow({ mode: 'open' });
    sh.innerHTML = '<style>.zoom{height:30px;display:flex;align-items:center;gap:2px;padding:0 3px;background:var(--em-bg,#fff);border:1px solid var(--em-border,#e5e7eb);border-radius:8px;box-shadow:var(--em-sh-s,0 2px 8px #0002)}.zoom .em-btn{height:24px;min-height:0;padding:0 6px}</style>' +
      '<div class="zoom" aria-label="高度图缩放">' +
      '<button type="button" class="em-btn em-btn-ghost" title="缩小">−</button>' +
      '<button type="button" class="em-btn em-btn-ghost" title="回到 100%">100%</button>' +
      '<button type="button" class="em-btn em-btn-ghost" title="放大">+</button>' +
      '<button type="button" class="em-btn em-btn-ghost">适应</button></div>';
    applyTheme(sh);
    var b = sh.querySelectorAll('button');
    b[0].onclick = function () { var v = getView(); if (v) zoomAt(v.scale / 1.25); };
    b[1].onclick = function () { zoomAt(1); };
    b[2].onclick = function () { var v = getView(); if (v) zoomAt(v.scale * 1.25); };
    b[3].onclick = fitView;
    UI.zoomHost = host; UI.zoomValue = b[1];
    document.body.appendChild(host);
  }

  function ensure3DNotice() {
    var old = document.getElementById('em-mh-3d-notice');
    if (old) old.remove();
    var host = document.createElement('div');
    host.id = 'em-mh-3d-notice';
    host.style.cssText = 'position:fixed;z-index:2147482005;display:none;pointer-events:auto';
    var sh = host.attachShadow({ mode: 'open' });
    sh.innerHTML =
      '<style>' +
      ':host{font-family:"Mont For Anker",-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}' +
      '.wrap{position:relative;display:inline-flex;align-items:center}' +
      '.pill{height:30px;display:inline-flex;align-items:center;gap:6px;padding:0 7px 0 10px;border-radius:999px;' +
      'background:rgba(24,26,31,.76);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);' +
      'border:1px solid rgba(255,255,255,.13);box-shadow:0 4px 16px rgba(0,0,0,.30),inset 0 1px 0 rgba(255,255,255,.06);' +
      'color:rgba(244,245,247,.88);font-size:11.5px;font-weight:500;letter-spacing:.15px;white-space:nowrap;' +
      'cursor:default;user-select:none;transition:background .15s,border-color .15s,color .15s}' +
      '.pill:hover{background:rgba(30,33,40,.88);border-color:rgba(255,255,255,.22);color:#fff}' +
      '.ico{width:14px;height:14px;flex:none;color:#eab308;display:flex;align-items:center;justify-content:center}' +
      '.ico svg{width:14px;height:14px;display:block}' +
      '.txt{line-height:1}' +
      '.sep{width:1px;height:11px;background:rgba(255,255,255,.14);margin:0 1px}' +
      '.x{width:18px;height:18px;border:0;border-radius:50%;background:transparent;color:rgba(255,255,255,.52);' +
      'font-size:13px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;transition:background .12s,color .12s}' +
      '.x:hover{background:rgba(255,255,255,.12);color:#fff}' +
      '.mini{width:30px;height:30px;border-radius:50%;border:1px solid rgba(255,255,255,.13);' +
      'background:rgba(24,26,31,.76);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);' +
      'box-shadow:0 4px 14px rgba(0,0,0,.28);color:#eab308;cursor:pointer;display:none;align-items:center;justify-content:center;padding:0;' +
      'transition:background .15s,border-color .15s,transform .15s}' +
      '.mini:hover{background:rgba(34,37,45,.92);border-color:rgba(255,255,255,.26);transform:scale(1.04)}' +
      '.mini svg{width:14px;height:14px;display:block}' +
      '.wrap.folded .pill{display:none}' +
      '.wrap.folded .mini{display:inline-flex}' +
      '.pop{position:absolute;top:36px;right:0;width:274px;padding:10px 12px;border-radius:10px;' +
      'background:rgba(22,24,29,.94);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);' +
      'border:1px solid rgba(255,255,255,.14);box-shadow:0 12px 32px rgba(0,0,0,.46);' +
      'color:rgba(229,231,235,.88);font-size:11.5px;line-height:1.58;' +
      'opacity:0;transform:translateY(-3px);pointer-events:none;transition:opacity .16s ease,transform .16s ease}' +
      '.wrap.tip-open .pop{opacity:1;transform:translateY(0);pointer-events:auto}' +
      '.pop-hd{font-size:12px;font-weight:600;color:#fff;margin-bottom:5px;display:flex;align-items:center;gap:5px}' +
      '.pop-hd i{width:6px;height:6px;border-radius:50%;background:#eab308;display:inline-block}' +
      '.pop p{margin:3px 0;color:rgba(209,213,219,.86)}' +
      '</style>' +
      '<div class="wrap" id="w">' +
      '  <div class="pill" id="p" role="note">' +
      '    <span class="ico"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.2"/><path d="M8 7.3v3.5"/><circle cx="8" cy="4.9" r=".55" fill="currentColor" stroke="none"/></svg></span>' +
      '    <span class="txt">3D 预览仅供参考 · 实际效果以实印成品为准</span>' +
      '    <span class="sep"></span>' +
      '    <button type="button" class="x" id="fold" title="收起为小图标">×</button>' +
      '  </div>' +
      '  <button type="button" class="mini" id="unfold" title="3D 预览仅供参考，实际效果以实印成品为准（点击展开）">' +
      '    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.2"/><path d="M8 7.3v3.5"/><circle cx="8" cy="4.9" r=".55" fill="currentColor" stroke="none"/></svg>' +
      '  </button>' +
      '  <div class="pop" id="pop">' +
      '    <div class="pop-hd"><i></i><span>为何预览与实印成品存在差异？</span></div>' +
      '    <p>· 预览网格受 8-bit 灰阶台阶与强斜光着色影响，可能显出假层纹或像素锯齿；</p>' +
      '    <p>· 实际打印经 UV 墨滴自然流平与切片堆叠后更柔和，立体感、光泽与色彩请以实印成品为准。</p>' +
      '  </div>' +
      '</div>';
    var wrap = sh.getElementById('w');
    var pill = sh.getElementById('p');
    var foldBtn = sh.getElementById('fold');
    var unfoldBtn = sh.getElementById('unfold');
    var hideT = 0;
    function showPop() { clearTimeout(hideT); wrap.classList.add('tip-open'); }
    function hidePopSoon() { clearTimeout(hideT); hideT = setTimeout(function () { wrap.classList.remove('tip-open'); }, 140); }
    pill.addEventListener('mouseenter', showPop);
    pill.addEventListener('mouseleave', hidePopSoon);
    sh.getElementById('pop').addEventListener('mouseenter', showPop);
    sh.getElementById('pop').addEventListener('mouseleave', hidePopSoon);
    pill.addEventListener('click', function (ev) {
      if (ev.target === foldBtn) return;
      wrap.classList.toggle('tip-open');
    });
    foldBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      wrap.classList.remove('tip-open');
      wrap.classList.add('folded');
      try { sessionStorage.setItem('em_mh_3d_notice_folded', '1'); } catch (_) {}
    });
    unfoldBtn.addEventListener('click', function () {
      wrap.classList.remove('folded');
      try { sessionStorage.removeItem('em_mh_3d_notice_folded'); } catch (_) {}
    });
    try { if (sessionStorage.getItem('em_mh_3d_notice_folded') === '1') wrap.classList.add('folded'); } catch (_) {}
    UI.noticeHost = host;
    document.body.appendChild(host);
    update3DNotice();
  }

  function update3DNotice() {
    var host = UI.noticeHost;
    if (!host) return;
    var box = safe(findVisible3DBox);
    if (!box) { host.style.display = 'none'; return; }
    var r = box.getBoundingClientRect();
    if (r.width < 220 || r.height < 140) { host.style.display = 'none'; return; }
    host.style.display = '';
    host.style.top = Math.round(r.top + 16) + 'px';
    host.style.right = Math.max(14, Math.round(window.innerWidth - r.right + 16)) + 'px';
  }

  function updateZoomBar(rect, view) {
    var host = UI.zoomHost;
    if (!host) return;
    host.style.display = view && rect.width >= 20 && rect.height >= 42 ? '' : 'none';
    // 停靠在左上角返回箭头右侧空白区，彻底避开左下角「插件」入口与小助手
    host.style.left = (rect.left + 58) + 'px';
    host.style.top = (rect.top + 16) + 'px';
    if (view) UI.zoomValue.textContent = Math.round(view.scale * 100) + '%';
  }

  function isPluginEvent(e) {
    return e.composedPath().some(function (node) {
      return node === UI.host || node === UI.cwHost || node === UI.zoomHost || node === UI.noticeHost || node === UI.pv3dHost;
    });
  }

  function wheelFactor(e) {
    var dy = e.deltaMode === 1 ? e.deltaY * 16 : (e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY);
    return Math.exp(-clamp(dy, -120, 120) * 0.0022);
  }

  function canvasHit(e, rect) {
    return e.clientX >= rect.left && e.clientY >= rect.top &&
      e.clientX < rect.right && e.clientY < rect.bottom;
  }

  function onWheel(e) {
    if (!H.attached || isPluginEvent(e)) return;
    var rect = H.canvas.getBoundingClientRect(), view = getView();
    if (!view || !canvasHit(e, rect)) return;
    // 不抢截覆盖在高度图上的其他工具或对话框。
    var hit = e.composedPath()[0];
    if (hit !== H.canvas && !(H.container && H.container.contains(hit))) return;
    var f = canvasScaleFactors(H.canvas, rect);
    swallow(e);
    zoomAt(view.scale * wheelFactor(e), (e.clientX - rect.left) * f.sx, (e.clientY - rect.top) * f.sy);
  }

  function startRaf() {
    if (H.rafId) return;
    var loop = function () {
      H.rafId = requestAnimationFrame(loop);
      if (!H.attached) return;
      if (!H.canvas || !H.canvas.isConnected) { detach(false); return; }
      hookRedrawRef();
      var dpr = window.devicePixelRatio || 1;
      if (dpr !== H.lastDpr || !H.resizeObserver) resizeHost();
      var view = getView(), rect = H.canvas.getBoundingClientRect();
      if (view && rect.width >= 20 && rect.height >= 20) {
        var x = view.offsetX, y = view.offsetY;
        if (x !== H.prevX || y !== H.prevY) {
          clampPan(view, rect);
          if (x !== view.offsetX || y !== view.offsetY) redrawHost();
        }
        H.prevX = view.offsetX; H.prevY = view.offsetY;
      }
      var viewSig = view ? [view.scale, view.offsetX, view.offsetY].join(',') : '';
      var sig = [rect.left, rect.top, rect.width, rect.height, dpr, H.canvas.width, H.canvas.height, viewSig].join(',');
      if (H.layoutSig !== sig) {
        H.layoutSig = sig;
        H.overlayDirty = true;
        clearHover();
        updateZoomBar(rect, view);
        update3DNotice();
      }
      if (H.anchor) H.overlayDirty = true;
      if (H.overlayDirty) { H.overlayDirty = false; redrawOverlay(); }
      if (UI.cwCanvas && (H.cwAnchor || dpr !== H.cwDpr)) drawColorWin();
    };
    H.rafId = requestAnimationFrame(loop);
  }

  function canvasScaleFactors(canvas, rect) {
    var dpr = window.devicePixelRatio || 1;
    var logicalW = canvas.width / dpr, logicalH = canvas.height / dpr;
    return { sx: rect.width > 0 ? logicalW / rect.width : 1, sy: rect.height > 0 ? logicalH / rect.height : 1 };
  }

  function eventToImage(e) {
    var canvas = H.canvas, view = getView();
    if (!canvas || !view) return null;
    var rect = canvas.getBoundingClientRect(), f = canvasScaleFactors(canvas, rect);
    var mx = e.clientX - rect.left, my = e.clientY - rect.top;
    var cx = mx * f.sx, cy = my * f.sy;
    var x = (cx - view.offsetX) / view.scale, y = (cy - view.offsetY) / view.scale;
    return { x: x, y: y, inside: canvasHit(e, rect) && x >= 0 && y >= 0 && x < H.W && y < H.H, mx: mx, my: my };
  }

  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }

  function onMouseDown(e) {
    if (!H.attached) return;
    // 宿主祖先容器会在捕获阶段 stopPropagation，按钮上挂的监听收不到，
    // 所以宿主按钮的识别也放到 window 捕获里按 composedPath 判断。
    if (isPluginEvent(e)) return;
    var el0 = e.composedPath()[0];
    if (el0 && el0.closest) {
      if (el0.closest(BACK_BUTTONS)) { leaveHeight(); return; }
      if (el0.closest(MODE_BUTTONS)) { surrenderTool(); return; }
    }
    if (S.tool === 'off') return;
    if (e.button === 1 || (e.button === 0 && (e.ctrlKey || e.metaKey))) return;
    if (e.button !== 0) return;
    if (el0 !== H.canvas && !(H.container && H.container.contains(el0))) return;
    var p = eventToImage(e);
    if (!p || !p.inside) return;
    swallow(e);

    if (S.tool === 'sam') {
      clearHover();
      var sop = e.shiftKey ? 'add' : (e.altKey ? 'sub' : 'new');
      runSamPickAt(p.x, p.y, sop);
    } else if (S.tool === 'wand') {
      clearHover();
      var op = e.shiftKey ? 'add' : (e.altKey ? 'sub' : 'replace');
      var n = wandSelect(p.x, p.y, op);
      var ix = clamp(Math.floor(p.x), 0, H.W - 1), iy = clamp(Math.floor(p.y), 0, H.H - 1);
      H.anchor = { ix: ix, iy: iy, t: now() };
      H.overlayDirty = true;
      if (!n) toast('未选中区域，可调大「选区容差」再试', 1800);
    } else {
      if (beginStroke(p.x, p.y)) H.drag = { mode: 'brush' };
    }
    showPixelReadout(p);
  }

  function onMouseMove(e) {
    if (!H.attached) return;
    var drag = H.drag && H.drag.mode === 'brush';
    var p = eventToImage(e);
    if (!p) return;
    if (!drag && (S.tool === 'off' || isPluginEvent(e) || !p.inside ||
        e.buttons === 4 || (e.buttons === 1 && (e.ctrlKey || e.metaKey)))) {
      if (S.tool !== 'off') setCursor('');
      setPanelValue('cursorv', '此处 —'); clearHover();
      if (H.cursor) { H.cursor = null; H.overlayDirty = true; }
      return;
    }
    H.cursor = { x: p.mx, y: p.my };
    H.overlayDirty = true;
    if (drag) {
      swallow(e);
      if (p.inside) moveStroke(p.x, p.y);
      else if (H.stroke) {
        H.stroke.lastX = clamp(p.x, 0, H.W - 1);
        H.stroke.lastY = clamp(p.y, 0, H.H - 1);
      }
      return;
    }
    setCursor(S.tool === 'brush' ? 'none' : 'crosshair');
    showPixelReadout(p);
    if (S.hoverPreview && S.tool === 'wand') hoverProbe(p.x, p.y);
    else clearHover();
  }

  // O(1) 实时高度读数：鼠标移动零重算，彻底消除卡顿
  function showPixelReadout(p) {
    if (!H.work || !p || !p.inside) return;
    var ix = clamp(Math.floor(p.x), 0, H.W - 1), iy = clamp(Math.floor(p.y), 0, H.H - 1);
    var v = H.work[iy * H.W + ix] | 0;
    var mm = (v / 255.0) * getThickMm(false);
    var el = $('cursorv');
    if (S.viewMode === 'slope' && H.slopeField && H.slopeW > 0 && H.slopeH > 0) {
      var sx = clamp(Math.floor(ix * H.slopeW / H.W), 0, H.slopeW - 1);
      var sy = clamp(Math.floor(iy * H.slopeH / H.H), 0, H.slopeH - 1);
      var deg = H.slopeField[sy * H.slopeW + sx];
      setPanelValue('cursorv', '此处 ' + mm.toFixed(2) + 'mm · ' + deg.toFixed(0) + '°');
      if (el) el.style.color = deg >= 52 ? '#dc2626' : (deg >= 38 ? '#d97706' : '');
    } else {
      setPanelValue('cursorv', '此处 ' + mm.toFixed(2) + 'mm');
      if (el && el.style.color) el.style.color = '';
    }
  }

  function onMouseUp(e) {
    if (!H.attached) return;
    if (H.drag && H.drag.mode === 'brush') {
      swallow(e);
      H.drag = null;
      endStroke();
      refreshSelStats();
    }
  }

  function onKeyDown(e) {
    if (!H.attached || e.defaultPrevented) return;
    var origin = e.composedPath()[0];
    var editable = origin && (origin.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(origin.tagName));
    if (editable) return;
    if (e.code === 'Space' && UI.cwHost) {
      H.cwSpace = true;
      if (origin === UI.cwCanvas || origin === document.body) e.preventDefault();
    }
    if (e.key === 'Escape' && !isPluginEvent(e)) {
      if (H.selCount) { clearSelection(); toast('已清除选区'); }
      else if (S.tool !== 'off') setTool('off');
      e.preventDefault();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && undoAvailable()) {
      swallow(e); undo();
    }
  }

  function onKeyUp(e) { if (e.code === 'Space') H.cwSpace = false; }
  function onBlur() {
    H.cwSpace = false;
    if (H.selDrag) commitSelHeight();
    if (H.stroke) { endStroke(); H.drag = null; }
    H.cursor = null;
    clearHover();
    H.overlayDirty = true;
  }

  function setCursor(c) {
    if (H.canvas && H.canvas.style.cursor !== c) H.canvas.style.cursor = c;
  }

  var WHEEL_CAPTURE = { capture: true, passive: false };
  var inputEvents = {
    mousedown: onMouseDown, mousemove: onMouseMove, mouseup: onMouseUp,
    keydown: onKeyDown, keyup: onKeyUp, click: onHostButtonClick
  };
  function bindEvents() {
    Object.keys(inputEvents).forEach(function (name) { window.addEventListener(name, inputEvents[name], true); });
    window.addEventListener('wheel', onWheel, WHEEL_CAPTURE);
    window.addEventListener('resize', onWinResize);
    window.addEventListener('blur', onBlur);
  }

  function unbindEvents() {
    Object.keys(inputEvents).forEach(function (name) { window.removeEventListener(name, inputEvents[name], true); });
    window.removeEventListener('wheel', onWheel, WHEEL_CAPTURE);
    window.removeEventListener('resize', onWinResize);
    window.removeEventListener('blur', onBlur);
    (H.modeBtns || []).forEach(function (b) { b.removeEventListener('click', onHostButtonClick, true); });
    H.cursor = null;
  }

  function onWinResize() {
    resizeHost();
    if (UI.cwEl) { sizeColorWin(); drawColorWin(); }
    placePanel();
  }

  function applyEnhance() {
    if (!H.canvas) return;
    var filter = S.enhance ? 'contrast(' + S.enhanceLevel.toFixed(2) + ') brightness(1.04)' : (H.initialFilter || '');
    if (H.canvas.style.filter !== filter) H.canvas.style.filter = filter;
  }

  function restoreEnhance() {
    if (H.canvas) { H.canvas.style.filter = H.initialFilter || ''; H.canvas.style.cursor = H.initialCursor || ''; }
  }

  /* ------------------------------------------------------------- UI */
  var UI = { host: null, shadow: null, visible: false };

  var CSS = [
    '[hidden]{display:none!important}.em-panel.mh-panel{width:' + PANEL_W + 'px!important;min-width:' + PANEL_W + 'px!important}',
    '.mh-panel .em-bd{padding:8px 10px 7px}',
    '.mh-mode-bar{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:3px;border-radius:9px;background:#f1f5f9;border:1px solid rgba(15,23,42,.06);margin-bottom:7px}',
    '.mh-mode-bar .em-seg{height:26px;min-height:26px;border:none;border-radius:7px;background:transparent;color:#475569;font-size:11.5px;font-weight:600;padding:0 6px}',
    '.mh-mode-bar .em-seg.on{background:#fff;color:#15803d;box-shadow:0 1px 3px rgba(15,23,42,.09)}',
    '.mh-core-tol{padding:6px 8px;border-radius:9px;background:#f8fafc;border:1px solid #e5e7eb;margin-bottom:7px}',
    '.mh-core-tol .mh-slider-row{margin:0}',
    '.mh-pick-wrap{margin-top:6px;padding-top:5px;border-top:1px solid #e5e7eb}',
    '.mh-pick-hd{display:flex;align-items:center;justify-content:space-between;font-size:10.5px;font-weight:600;color:#475569;margin-bottom:4px}',
    '.mh-pick-wrap .em-segs{margin:0;display:grid;grid-template-columns:1fr 1.24fr 1fr .82fr;gap:4px}',
    '.mh-pick-wrap .em-seg{height:23px;min-height:23px;font-size:10.5px;padding:0 2px;white-space:nowrap}',
    '.mh-pick-wrap .mh-slider-row{margin-top:5px}',
    '.mh-card{padding:7px 8px;border-radius:9px;background:#fff;border:1px solid #e5e7eb;margin-bottom:7px}',
    '.mh-card-hd{display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;font-size:11px;font-weight:600;color:#334155}',
    '.mh-step-sub{font-size:10px;font-weight:500;color:var(--em-text-sub,#646a73);font-variant-numeric:tabular-nums}',
    '.mh-panel .em-segs,.mh-panel .em-row,.mh-panel .em-btn-row{margin:4px 0}',
    '.mh-panel .em-seg,.mh-panel .em-btn-row button{padding:0 5px;font-size:11px;height:25px;min-height:25px}',
    '.mh-slider-row{display:flex;align-items:center;gap:6px;margin:4px 0}',
    '.mh-slider-row label{font-size:11px;font-weight:600;color:#334155;white-space:nowrap;flex:none}',
    '.mh-slider-row input[type=range]{flex:1;min-width:0}',
    '.mh-slider-row .v{min-width:40px;text-align:right;font-size:11px;font-weight:600;color:var(--em-fg,#1f2329);font-variant-numeric:tabular-nums}',
    '.mh-sel-bar{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin:6px 0 0}',
    '.mh-sel-bar .em-btn{height:23px;min-height:23px;padding:0 4px;font-size:11px}',
    '.mh-act-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin:5px 0 0}',
    '.mh-act-grid .em-btn{height:26px;min-height:26px;padding:0 2px;font-size:11px;font-weight:500}',
    '.mh-btn-zero{color:#c9353b!important;background:#fff5f5!important;border-color:#f5c2c7!important}',
    '.mh-btn-zero:hover:not(:disabled){background:#fee2e2!important}',
    '.mh-btn-soft{color:#15803d!important;background:#eef8f1!important;border-color:#a7e3bc!important}',
    '.mh-btn-soft:hover:not(:disabled){background:#dcf4e4!important}',
    '.mh-view-bar{display:grid;grid-template-columns:.95fr 1.15fr .85fr .95fr;gap:4px;margin:0 0 6px}',
    '.mh-view-bar .em-seg{height:25px;min-height:25px;padding:0 3px;font-size:10.5px}',
    '.mh-stat{font-size:10.5px;color:var(--em-text-sub,#646a73);margin:5px 0 0;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.mh-3d-tip{font-size:10px;color:#64748b;margin:0 0 4px;display:flex;align-items:center;justify-content:space-between;gap:4px}',
    '.mh-3d-acts{display:flex;align-items:center;gap:4px;flex:none}',
    '.mh-3d-tip button{height:20px;padding:0 7px;border-radius:999px;border:1px solid #d1d5db;background:#fff;color:#475569;font-size:10px;cursor:pointer;white-space:nowrap}',
    '.mh-3d-tip button:hover{border-color:#16a34a;color:#15803d}',
    '.mh-3d-tip button.on{background:#eaf8ee;border-color:#86efac;color:#15803d;font-weight:600}',
    '.mh-adv{margin:4px 0 0}',
    '.mh-adv-sec{font-size:10.5px;font-weight:600;color:var(--em-text-sub,#646a73);margin:7px 0 3px}',
    '.mh-checks{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 8px;margin-top:5px}',
    '.mh-checks .em-row{margin:0;font-size:10.5px}',
    '.mh-sam-acts [data-k="sam-apply"]{flex:1.8}',
    '.mh-sam-acts [data-k="sam-flat"],.mh-sam-acts [data-k="sam-reset"]{flex:0.9}',
    '.mh-footer{display:flex;align-items:center;gap:6px;padding:6px 10px!important;border-top:1px solid var(--em-border,#e5e7eb)}',
    '.mh-footer [data-k="cursorv"]{margin-right:auto;color:var(--em-text-sub,#646a73);font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.mh-footer button{flex:none;height:24px;min-height:24px;padding:0 10px;font-size:11px}'
  ].join('');

  function applyTheme(sh) {
    if (window.EMUI && EMUI.ensureLightTheme) { EMUI.ensureLightTheme(sh); return; }
    var style = document.createElement('style');
    style.textContent = ':host{--em-bg:#fff;--em-bg-subtle:#f6f7f9;--em-text:#1f2329;--em-text-sub:#646a73;--em-border:#e5e7eb;--em-line-2:#d6d9de;--em-danger:#e5484d;--em-acc-bg:#eaf8ee;--em-acc-fg:#1a7f3d;color:var(--em-text);font:12px system-ui}' +
      '.em-panel{box-sizing:border-box;position:fixed;display:flex;flex-direction:column;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);background:var(--em-bg);border:1px solid var(--em-border);border-radius:12px;box-shadow:0 8px 24px #0002;overflow:hidden}' +
      '.em-hd,.em-row,.em-segs,.em-btn-row{display:flex;align-items:center;gap:5px}.em-hd,.em-bd,.em-ft{padding:7px}.em-hd{cursor:move;touch-action:none}.em-bd{overflow:auto}.em-hd .sp,.em-seg,.em-btn-row button{flex:1}.em-row input[type=range]{flex:1;min-width:0}.em-tip,.em-badge{color:var(--em-text-sub)}.em-card-subtle{padding:5px;background:var(--em-bg-subtle)}' +
      '.em-btn,.em-seg,.em-close{min-height:23px;color:inherit;background:var(--em-bg-subtle);border:1px solid var(--em-border);border-radius:6px;cursor:pointer}.em-btn-danger{color:var(--em-danger)}.em-seg.on{color:var(--em-acc-fg);background:var(--em-acc-bg)}';
    sh.prepend(style);
  }

  function button(key, label, cls, title) {
    return '<button type="button" class="' + cls + '" data-k="' + key + '"' +
      (title ? ' title="' + title + '" aria-label="' + title + '"' : '') + '>' + label + '</button>';
  }

  function checkbox(key, label, checked) {
    return '<label class="em-row"><input type="checkbox" data-k="' + key + '"' + (checked ? ' checked' : '') + '>' + label + '</label>';
  }

  function panelHtml() {
    var seg = 'em-seg', btn = 'em-btn';
    return '<div class="em-panel mh-panel" style="display:none">' +
      '<div class="em-hd" data-k="hd"><b>浮雕精修</b><i>v5.4</i><span class="sp"></span>' +
        button('min', '−', 'em-close', '收起面板') + button('close', '×', 'em-close', '关闭浮雕精修') + '</div>' +
      '<div class="em-bd" data-k="body">' +
        '<div class="em-step-hd" style="margin:0 0 4px"><span class="em-step-n">1</span><span>第一步：选工具与容差</span><span class="em-step-sub" data-k="step1-sub">原图同色块</span></div>' +
        '<div class="mh-mode-bar" role="tablist">' +
          button('tab-wand', '魔棒选区', seg, '在左图或彩图参考上点选部位') +
          button('tab-brush', '容差画笔', seg, '用容差画笔局部微调高度') + '</div>' +
        '<div class="mh-core-tol">' +
          '<div class="mh-slider-row" data-k="tol-row">' +
            '<label for="mh-tol" title="全局底层容差：决定魔棒选区与容差画笔的色差/灰阶范围">全局容差</label>' +
            '<input id="mh-tol" type="range" min="0" max="255" step="1" value="' + S.tolerance + '" data-k="tol">' +
            '<b class="v" data-k="tol-v">' + S.tolerance + '</b></div>' +
          '<div class="mh-pick-wrap">' +
            '<div class="mh-pick-hd"><span>选区依据</span></div>' +
            '<div class="em-segs" data-k="pick-row">' +
              button('pick-color', '按彩图', seg, '按原彩图颜色选色块（推荐）') +
              button('pick-colorEdge', '轮廓选择', seg, '智能轮廓选择：结合多尺度边缘断口封闭与色度容差防串色，自动补齐内部细缝') +
              button('pick-edge', '高度边', seg, '按高度图轮廓线分块') +
              button('pick-tol', '明暗', seg, '按高度灰阶相近选取') + '</div>' +
            '<div class="mh-slider-row" data-k="edge-sens-row" hidden><label for="mh-edgesens">轮廓灵敏</label>' +
              '<input id="mh-edgesens" type="range" min="0" max="100" step="1" value="' + S.edgeSens + '" data-k="edge-sens">' +
              '<b class="v" data-k="edge-sens-v">' + S.edgeSens + '</b></div></div></div>' +
        '<div class="mh-card tb-wand">' +
          '<div class="mh-card-hd"><span style="display:inline-flex;align-items:center;gap:5px"><span class="em-step-n">2</span>第二步：点图选区并调高</span><span class="mh-step-sub">Shift加 · Alt减</span></div>' +
          '<div class="mh-slider-row"><label for="mh-selh">高度</label>' +
            '<input id="mh-selh" type="range" min="0" max="255" step="1" value="0" disabled data-k="sel-h">' +
            '<b class="v" data-k="sel-h-v">—</b></div>' +
          '<div class="mh-act-grid">' +
            button('selzero', '压到底', 'em-btn mh-btn-zero', '把所选部位压到底 (0mm)') +
            button('selflat', '拉平', btn, '把所选部位拉成均匀平面') +
            button('selsmooth', '柔滑', 'em-btn mh-btn-soft', '平滑毛刺与硬台阶（未选时对全图生效）') +
            button('selfull', '抬到顶', btn, '把所选部位抬到最高厚度') + '</div>' +
          '<div class="mh-sel-bar" data-k="sel-bar">' +
            button('selinv', '反选', btn) +
            button('selclr', '取消选区', btn) + '</div>' +
          '<div class="mh-stat" data-k="stat" role="status">点击左图或彩图选部位 · Shift加 · Alt减</div>' +
        '</div>' +
        '<div class="mh-card tb-brush" hidden>' +
          '<div class="mh-card-hd"><span style="display:inline-flex;align-items:center;gap:5px"><span class="em-step-n">2</span>第二步：选画笔模式涂抹</span><span class="mh-step-sub">笔头见最右栏</span></div>' +
          '<div class="em-segs">' +
            button('m-darken', '压低', seg) + button('m-lighten', '垫高', seg) +
            button('m-flatten', '抹平', seg) + button('m-erase', '擦到0', seg) + '</div>' +
          '<div class="mh-stat">拖动直接按上方「全局容差」修补高度</div>' +
        '</div>' +
        '<div class="mh-card tb-sam" hidden>' +
          '<div class="mh-card-hd"><span style="display:inline-flex;align-items:center;gap:5px"><span class="em-step-n">2</span>第二步：AI 语义调高</span><span class="mh-step-sub">本地 SAM</span></div>' +
          '<div class="em-segs">' +
            button('sam-g-fine', '细部', seg) +
            button('sam-g-part', '完整部位', seg) +
            button('sam-g-whole', '大块', seg) + '</div>' +
          '<div class="mh-slider-row"><label>高度</label>' +
            '<input type="range" min="-1.5" max="1.5" step="0.05" value="0.4" data-k="sam-delta">' +
            '<b class="v" data-k="sam-delta-v">+0.40mm</b></div>' +
          '<div class="em-btn-row mh-sam-acts">' +
            button('sam-apply', '抬高 +0.4mm', 'em-btn em-btn-pri') +
            button('sam-flat', '拉平', btn) +
            button('sam-reset', '重置', 'em-btn em-btn-danger') + '</div>' +
          '<div class="mh-stat" data-k="sam-stat" role="status"></div>' +
        '</div>' +
        '<div class="em-step-hd" style="margin:6px 0 4px"><span class="em-step-n">3</span><span>第三步：切视图与 3D 验收</span><span class="em-step-sub">中/右键拖移 3D</span></div>' +
        '<div class="mh-view-bar">' +
          button('vm-gray', '纯灰度', seg, '查看原始高度灰度图（默认）') +
          button('vm-color', '彩图叠底', seg, '在左图半透叠加原彩图，方便点选部位') +
          button('vm-height', '热力', seg, '蓝低红高，一眼验收毫米分布') +
          button('cwin', '彩图窗', seg, '显示/隐藏独立彩图参考窗') + '</div>' +
        '<div class="mh-3d-tip"><span>3D：中/右键拖移</span><span class="mh-3d-acts">' +
          button('smooth-3d', '实印平滑', '', '有界浮点位深重构：消除 8-bit 假层纹，保留发丝细节（绝不改真实高度图）') +
          button('reset-3d', '回中', '', '将 3D 实物预览平移回中心') + '</span></div>' +
        '<details class="em-adv mh-adv" data-k="adv"><summary>更多工具</summary>' +
          '<div class="mh-adv-sec">选区修边与检视</div>' +
          '<div class="em-btn-row">' +
            button('selexp', '扩+2px', btn, '选区外扩 2px 吃掉白边') +
            button('selshr', '缩-2px', btn, '选区收缩 2px') +
            button('edges-btn', '边界', seg) +
            button('vm-slope', '陡坡', seg, '按几何倾角标出过陡边缘') + '</div>' +
          '<div class="mh-adv-sec">圆角倒角</div>' +
          '<div class="mh-slider-row"><label>坡宽</label>' +
            '<input type="range" min="4" max="48" step="2" value="' + S.bevelPx + '" data-k="bevel-px">' +
            '<b class="v" data-k="bevel-v">' + S.bevelPx + 'px</b>' +
            button('bevel-btn', '倒角', btn) + '</div>' +
          '<div class="mh-adv-sec">浮雕与导入</div>' +
          '<div class="em-btn-row">' +
            button('rtx-forge', '重生成 3D 浮雕', btn) +
            button('imp-hmap', '导入高度图', btn) + '</div>' +
          '<div class="em-segs" data-k="sam-wrap" style="margin-top:4px">' +
            button('tab-sam', 'AI 语义点选调高 (Pro)', seg, '调用本地 SAM 引擎智能分割并平滑推拉部位高度') + '</div>' +
          '<div class="mh-checks">' +
            checkbox('cont', '仅选相连', S.contiguous) + checkbox('limit', '仅选区内涂', S.limitToSel) +
            checkbox('dim', '压暗未选', S.dimOutside) + checkbox('enh', '增强对比', S.enhance) +
          '</div></details></div>' +
      '<div class="em-ft mh-footer" data-k="foot"><span data-k="cursorv">此处 —</span>' +
        button('undo', '撤销', btn) + '</div></div>';
  }

  function ensurePanel() {
    if (UI.host && UI.host.isConnected) return;
    if (UI.host) destroyPanel();
    document.querySelectorAll('[data-em-mh-panel]').forEach(function (n) { n.remove(); });
    var wrap = document.createElement('div');
    wrap.id = 'em-mh-panel';
    wrap.setAttribute('data-em-mh-panel', '1');
    var sh = wrap.attachShadow({ mode: 'open' });
    sh.innerHTML = '<style>' + CSS + '</style>' + panelHtml();
    applyTheme(sh);
    document.body.appendChild(wrap);
    UI.host = wrap; UI.shadow = sh; UI.panel = sh.querySelector('.em-panel');
    UI.panel.style.position = 'fixed';
    UI.panel.style.left = '12px'; UI.panel.style.top = '48px'; UI.panel.style.zIndex = '2147483002';
    bindPanel();
  }

  function $(k) { return UI.shadow ? UI.shadow.querySelector('[data-k="' + k + '"]') : null; }

  function bindPanel() {
    function on(k, fn) { var el = $(k); if (el) el.addEventListener('click', fn); }
    if ($('adv')) $('adv').addEventListener('toggle', placePanel);
    if ($('tol')) {
      $('tol').addEventListener('input', function (e) {
        S.tolerance = +e.target.value;
        setPanelValue('tol-v', e.target.value);
        if (S.tool === 'wand') refreshWand(); else clearHover();
      });
    }
    if ($('edge-sens')) {
      $('edge-sens').addEventListener('input', function (e) {
        S.edgeSens = +e.target.value;
        setPanelValue('edge-sens-v', e.target.value);
        if (S.tool === 'wand' && (S.pickMode === 'edge' || S.pickMode === 'colorEdge')) refreshWand();
      });
    }
    on('smooth-3d', function () { setSmooth3D(!S.smooth3D); });
    on('reset-3d', function () {
      ensure3DPan();
      if (H.pan3d && typeof H.pan3d.resetTarget === 'function') H.pan3d.resetTarget();
    });
    var selH = $('sel-h');
    if (selH) {
      selH.addEventListener('input', function (e) { previewSelHeight(+e.target.value); });
      selH.addEventListener('change', function () { commitSelHeight(); });
      selH.addEventListener('pointerup', function () { commitSelHeight(); });
    }
    on('edges-btn', function () {
      S.showEdges = !S.showEdges;
      setPressed($('edges-btn'), S.showEdges);
      H.overlayDirty = true;
    });
    [['cont','contiguous'],['enh','enhance'],['dim','dimOutside'],['limit','limitToSel']].forEach(function (pair) {
      var el = $(pair[0]);
      if (!el) return;
      el.addEventListener('change', function (e) {
        S[pair[1]] = e.target.checked;
        if (pair[0] === 'enh') { applyEnhance(); return; }
        if (pair[0] === 'cont') { clearHover(); refreshWand(); return; }
        if (pair[0] === 'dim') {
          if (S.dimOutside && H.sel && H.selCount) H.selDim = buildDimCanvas(H.sel);
          else H.selDim = null;
          H.overlayDirty = true;
          return;
        }
        if (pair[0] === 'limit') refreshSelStats(false);
      });
    });
    on('vm-color', function () { setViewMode('color'); });
    on('vm-gray', function () { setViewMode('gray'); });
    on('vm-height', function () { setViewMode('height'); });
    on('vm-slope', function () { setViewMode(S.viewMode === 'slope' ? 'gray' : 'slope'); });
    on('pick-color', function () { setPickMode('color'); });
    on('pick-tol', function () { setPickMode('tol'); });
    on('pick-edge', function () { setPickMode('edge'); });
    on('pick-colorEdge', function () { setPickMode('colorEdge'); });
    on('tab-wand', function () { setTool('wand'); });
    on('tab-brush', function () { setTool('brush'); });
    on('tab-sam', function () { setTool(S.tool === 'sam' ? 'wand' : 'sam'); });
    on('sam-g-fine', function () { S.samGran = 'fine'; updateSamUi(); });
    on('sam-g-part', function () { S.samGran = 'part'; updateSamUi(); });
    on('sam-g-whole', function () { S.samGran = 'whole'; updateSamUi(); });
    if ($('sam-delta')) $('sam-delta').addEventListener('input', function (e) { S.samDeltaMm = parseFloat(e.target.value) || 0; updateSamUi(); });
    on('sam-apply', function () { applySamEdit('offset'); });
    on('sam-flat', function () { applySamEdit('flatten', 0); });
    on('sam-reset', resetSamEdits);
    on('selinv', invertSelection); on('selclr', clearSelection);
    on('selexp', function () { morphSelection(2); });
    on('selshr', function () { morphSelection(-2); });
    on('selflat', selectionFlatten);
    on('selsmooth', selectionSmooth);
    on('selzero', function () { selectionFill(0); });
    on('selfull', function () { selectionFill(255); });
    on('bevel-btn', applySdfBevel);
    on('rtx-forge', function () {
      var capRtx = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || (window.EM && window.EM.capabilities) || { proBridge: true };
      if (!capRtx.proBridge) { toast('网页扩展版不支持本地 RTX 浮雕工坊，请使用桌面进阶版'); return; }
      if (window.__EM_CRAFT_FORGE && typeof window.__EM_CRAFT_FORGE.open === 'function') window.__EM_CRAFT_FORGE.open();
      else toast('请先启用「3D 浮雕」插件');
    });
    on('imp-hmap', importExternalHeightmap);
    if ($('bevel-px')) $('bevel-px').addEventListener('input', function (e) { S.bevelPx = +e.target.value; setPanelValue('bevel-v', S.bevelPx + 'px'); });
    ['darken', 'lighten', 'flatten', 'erase'].forEach(function (m) {
      setPressed($('m-' + m), S.brushMode === m);
      on('m-' + m, function () { setBrushMode(m); });
    });
    ['color', 'colorEdge', 'edge', 'tol'].forEach(function (m) { setPressed($('pick-' + m), S.pickMode === m); });
    ['color', 'gray', 'height', 'slope'].forEach(function (k) { setPressed($('vm-' + k), S.viewMode === k); });
    setPressed($('smooth-3d'), S.smooth3D);
    updateToolUi();
    updateSamUi();
    probeSamBridge();
    syncColorBtn();
    on('undo', undo); on('cwin', toggleColorWin); on('close', close);
    on('min', function () {
      var hidden = $('body').hidden = !$('body').hidden;
      $('foot').hidden = hidden;
      $('min').textContent = hidden ? '+' : '−';
      var label = hidden ? '展开面板' : '收起面板';
      $('min').title = label; $('min').setAttribute('aria-label', label);
      placePanel();
    });
  }

  function setPressed(el, active) {
    if (!el) return;
    el.classList.toggle('on', active);
    el.setAttribute('aria-pressed', String(active));
  }

  function setPanelValue(k, v) {
    var el = $(k);
    if (el && el.textContent !== String(v)) el.textContent = v;
  }

  async function probeSamBridge() {
    var capSam = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || (window.EM && window.EM.capabilities) || { loopback: true, proBridge: true };
    if (!capSam.loopback || !capSam.proBridge) {
      S.samAvailable = false;
      if (S.tool === 'sam') S.tool = 'wand';
      var rtxBtn = $('rtx-forge');
      if (rtxBtn) rtxBtn.hidden = true;
      updateToolUi();
      return;
    }
    try {
      var ac = new AbortController();
      var tm = setTimeout(function () { ac.abort(); }, 2000);
      var r = await fetch(getBridgeBase() + '/v1/vision/health', { cache: 'no-store', headers: bridgeHeaders(), signal: ac.signal });
      clearTimeout(tm);
      var j = await r.json();
      S.samAvailable = !!(r.ok && j && j.ok && j.sam);
    } catch (_) {
      S.samAvailable = false;
    }
    if (!S.samAvailable && S.tool === 'sam') S.tool = 'wand';
    updateToolUi();
  }

  function updateToolUi() {
    var samWrap = $('sam-wrap');
    if (samWrap) samWrap.hidden = (S.samAvailable === false);
    setPressed($('tab-wand'), S.tool === 'wand');
    setPressed($('tab-brush'), S.tool === 'brush');
    setPressed($('tab-sam'), S.tool === 'sam');
    if (UI.shadow) {
      var edge = S.pickMode === 'edge' || S.pickMode === 'colorEdge';
      // 底层全局容差始终显示，不随工具/选区模式隐藏或被替换
      if ($('tol')) { $('tol').value = String(S.tolerance); setPanelValue('tol-v', S.tolerance); }
      if ($('edge-sens-row')) $('edge-sens-row').hidden = !edge;
      if ($('edge-sens')) { $('edge-sens').value = String(S.edgeSens); setPanelValue('edge-sens-v', S.edgeSens); }
      if ($('edges-btn')) setPressed($('edges-btn'), S.showEdges);
      var pickNames = { color: '原图同色块', colorEdge: '智能轮廓防溢', edge: '高度轮廓线', tol: '灰阶明暗' };
      setPanelValue('step1-sub', pickNames[S.pickMode] || '');
      UI.shadow.querySelector('.tb-wand').hidden = S.tool !== 'wand';
      UI.shadow.querySelector('.tb-brush').hidden = S.tool !== 'brush';
      var samEl = UI.shadow.querySelector('.tb-sam');
      if (samEl) samEl.hidden = S.tool !== 'sam';
      if (S.tool === 'sam') updateSamUi();
    }
  }

  function setTool(tool) {
    S.tool = tool;
    updateToolUi(); placePanel();
    setCursor(tool === 'brush' ? 'none' : ((tool === 'wand' || tool === 'sam') ? 'crosshair' : ''));
    H.cursor = null; clearHover();
    H.overlayDirty = true;
  }

  function setPickMode(m) {
    if ((m === 'color' || m === 'colorEdge') && !H.colorData) acquireColor(true);
    S.pickMode = m;
    ['color', 'colorEdge', 'edge', 'tol'].forEach(function (k) { setPressed($('pick-' + k), k === m); });
    updateToolUi(); refreshWand();
  }

  function setBrushMode(m) {
    S.brushMode = m;
    ['darken', 'lighten', 'flatten', 'erase'].forEach(function (x) { setPressed($('m-' + x), x === m); });
    if (S.tool !== 'brush') setTool('brush');
  }

  function undoAvailable() {
    if (canUndoSelection()) return true;
    var hist = findHostHistory();
    return hist ? hist.canUndo() : H.fallbackPxUndo.length > 0;
  }

  function updateUndoUi() {
    var el = $('undo');
    if (!el) return;
    var hist = findHostHistory();
    var pixel = hist ? hist.canUndo() : H.fallbackPxUndo.length > 0;
    if (hist && !pixel) H.pxLabels.length = 0;
    var selection = canUndoSelection(), available = selection || pixel;
    var topLabel = selection ? H.selUndo[H.selUndo.length - 1].label || '选区' :
      H.pxLabels[H.pxLabels.length - 1] || (H.fallbackPxUndo.length ? H.fallbackPxUndo[H.fallbackPxUndo.length - 1].label : '画布编辑');
    var totalCount = selection ? H.selUndo.length + H.pxLabels.length :
      Math.max(1, H.pxLabels.length || H.fallbackPxUndo.length);
    var message = available ? '撤销 (' + totalCount + ')' : '撤销';
    if (el.textContent !== message) el.textContent = message;
    el.disabled = !available;
    var title = available ? 'Ctrl+Z · 撤销 ' + topLabel + ' (' + totalCount + ')' : '暂无可撤销的步骤';
    if (el.title !== title) { el.title = title; el.setAttribute('aria-label', title); }
  }

  function updateSelHeightUi() {
    var sl = $('sel-h');
    if (!sl) return;
    var hasSel = H.selCount > 0;
    sl.disabled = !hasSel;
    if (hasSel) {
      if (!H.selDrag) {
        var g = clamp(Math.round(H.selAvg), 0, 255);
        sl.value = String(g);
        setPanelValue('sel-h-v', (g / 255 * getThickMm(false)).toFixed(2) + 'mm');
      }
    } else {
      sl.value = '0';
      setPanelValue('sel-h-v', '—');
    }
    ['selinv', 'selexp', 'selshr', 'selclr', 'selzero', 'selflat', 'selfull'].forEach(function (k) {
      var b = $(k);
      if (b) b.disabled = !hasSel;
    });
  }

  function refreshSelStats(updateColor) {
    if (H.selCount && H.W && H.H) {
      var pct = H.selCount / (H.W * H.H) * 100;
      var avgMm = (H.selAvg / 255 * getThickMm(false)).toFixed(2);
      setPanelValue('stat', '已选 ' + pct.toFixed(1) + '% · 均高 ' + avgMm + 'mm');
    } else {
      setPanelValue('stat', '点击左图任意色块选取 · Shift加选 · Alt减选');
    }
    var stat = $('stat');
    if (stat && stat.title !== S.lastInfo) stat.title = S.lastInfo;
    updateSelHeightUi();
    if (updateColor !== false && UI.cwHost) drawColorWin();
  }

  function placePanel() {
    if (!UI.visible || !UI.panel || !H.canvas) return;
    var vp = viewportSize();
    var preview = document.querySelector('[class*="_canvas3DContainer_"]')?.getBoundingClientRect();
    var saved = positions();
    if (saved[PANEL_POS_KEY]) {
      if (UI.panelDrag) UI.panelDrag.clamp();
    } else {
      var rect = UI.panel.getBoundingClientRect();
      var w = rect.width || PANEL_W, h = rect.height || 360;
      var xmin = vp.left + 8, ymin = vp.top + 8;
      var xmax = Math.max(xmin, vp.left + vp.w - w - 8);
      var ymax = Math.max(ymin, vp.top + vp.h - h - 8);
      // 默认贴在 3D 预览区右上角（紧邻右侧原设置栏），100% 不遮挡左侧 2D 画布，也尽量避开 3D 主体中心
      var tx = preview ? (preview.right - w - 10) : xmax;
      var ty = preview ? (preview.top + 12) : (vp.top + 12);
      UI.panel.style.left = clamp(tx, xmin, xmax) + 'px';
      UI.panel.style.top = clamp(ty, ymin, ymax) + 'px';
    }
    updatePreview3DBar();
    if (UI.cwEl) {
      if (saved['em-mh-colorwin']) { if (UI.cwDrag) UI.cwDrag.clamp(); }
      else {
        var pr = UI.panel.getBoundingClientRect();
        var cwR = UI.cwEl.getBoundingClientRect();
        var cwW = cwR.width || S.cwW, cwH = cwR.height || S.cwH;
        // 优先排在「浮雕精修」面板正下方（同宽齐边，完全不遮 2D 画布、3D 中心模型与左下角小助手）
        var availBelow = (vp.top + vp.h - 56) - (pr.bottom + 8);
        var cLeft, cTop;
        if (availBelow >= 210) {
          cLeft = clamp(pr.left, vp.left + 8, Math.max(vp.left + 8, vp.left + vp.w - cwW - 8));
          cTop = pr.bottom + 8;
          if (cwH > availBelow) {
            UI.cwEl.style.setProperty('--cw-h', Math.max(200, Math.floor(availBelow)) + 'px');
          }
        } else {
          // 矮屏（如 720p）下放在 3D 预览区左下内侧，同样避开主面板与 2D 高度图
          var bx = preview ? (preview.left + 10) : (vp.left + 10);
          cLeft = clamp(bx, vp.left + 8, Math.max(vp.left + 8, vp.left + vp.w - cwW - 8));
          cTop = clamp(vp.top + vp.h - cwH - 56, vp.top + 8, Math.max(vp.top + 8, vp.top + vp.h - cwH - 8));
        }
        UI.cwEl.style.left = cLeft + 'px';
        UI.cwEl.style.top = cTop + 'px';
      }
    }
  }

  function showPanel() {
    ensurePanel();
    UI.panel.style.display = 'flex';
    var wasVisible = UI.visible; UI.visible = true;
    if (!wasVisible) syncRail();
    if (!UI.panelDrag) {
      UI.panelDrag = window.EMUI && EMUI.makeDraggable(UI.panel, $('hd'), PANEL_POS_KEY) ||
        fallbackDrag(UI.panel, $('hd'), function () {
          var r = UI.panel.getBoundingClientRect();
          UI.panel.style.left = clamp(r.left, 8, Math.max(8, window.innerWidth - r.width - 8)) + 'px';
          UI.panel.style.top = clamp(r.top, 8, Math.max(8, window.innerHeight - r.height - 8)) + 'px';
        }, PANEL_POS_KEY);
    }
    placePanel(); UI.panelDrag.raise();
    updateUndoUi(); refreshSelStats();
  }

  function syncRail() { (window.EM505 || window.__EM505__)?.actions?.render?.(); }

  function hidePanel() {
    var wasVisible = UI.visible;
    if (UI.panel) UI.panel.style.display = 'none';
    UI.visible = false;
    if (wasVisible) syncRail();
  }

  function destroyPanel() {
    if (UI.panelDrag) UI.panelDrag.destroy();
    if (UI.host) UI.host.remove();
    UI.host = UI.shadow = UI.panel = UI.panelDrag = null;
    UI.visible = false;
  }

  /* ------------------------------ 宿主刷头设置按钮：接管/让出画布事件 */
  function isWorkspaceOnTop() {
    var ws = findWorkspace();
    if (!ws || !ws.isConnected) return false;
    var r = ws.getBoundingClientRect();
    if (r.width < 80 || r.height < 80) return false;
    var el = document.elementFromPoint(
      Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)
    );
    if (!el) return false;
    if (ws.contains(el) || el === ws) return true;
    // 命中的是我们自己的面板/原图窗口/叠加层时，不算"被别的页面盖住"
    var p = el;
    while (p) {
      if (p === UI.host || p === UI.cwHost || p === UI.zoomHost || p === UI.noticeHost || p === UI.pv3dHost || p === H.ov) return true;
      if (p.host && (p.host === UI.host || p.host === UI.cwHost || p.host === UI.zoomHost || p.host === UI.noticeHost || p.host === UI.pv3dHost || p.host === H.ov)) return true;
      p = p.parentNode;
    }
    return false;
  }

  var MODE_BUTTONS = 'button[class*="_modeBtn_"]';
  var BACK_BUTTONS = 'button[class*="_backToPreviewBtn_"],button[class*="_backBtn_"],' +
    'button[class*="_backToPreviewBtn_"],button[class*="_backBtn_"]';

  function surrenderTool() {
    if (S.tool === 'off') return;
    setTool('off');
    toast('已切回原生笔刷；点击面板工具可随时切回', 2000);
  }

  function leaveHeight() {
    H.covered = 0; H.leaveUntil = now() + 750;
    detach(true); hidePanel();
  }

  function onHostButtonClick(e) {
    var node = e.composedPath()[0];
    if (!H.attached || !node || !node.closest) return;
    if (node.closest(BACK_BUTTONS)) leaveHeight();
    else if (node.closest(MODE_BUTTONS)) surrenderTool();
  }

  function bindHostModeButtons() {
    var next = Array.from(document.querySelectorAll(MODE_BUTTONS + ',' + BACK_BUTTONS));
    H.modeBtns.forEach(function (b) { if (next.indexOf(b) < 0) b.removeEventListener('click', onHostButtonClick, true); });
    next.forEach(function (b) { if (H.modeBtns.indexOf(b) < 0) b.addEventListener('click', onHostButtonClick, true); });
    H.modeBtns = next;
  }

  /* ---------------------------------------------------------- 生命周期 */
  var tickTimer = 0;
  function tick() {
    if (!S.enabled) return;
    var ws = findWorkspace();
    if (!ws || !ws.isConnected) {
      if (H.attached) detach(false);
      S.dismissed = false;
      return;
    }
    if (S.dismissed || now() < H.leaveUntil) return;
    // 编辑面被预览页遮住时（内部仍是 1440×900、样式也 visible），收起面板退出接管
    if (!isWorkspaceOnTop()) {
      H.covered = (H.covered || 0) + 1;
      if (H.covered >= 2) {
        if (H.attached) detach(true);
        hidePanel();
        H.suspended = true;
      }
      return;
    }
    H.covered = 0;
    H.suspended = false;
    if (!H.attached) { attach(); return; }
    if (!UI.visible) showPanel();
    var props = H.fiber && H.fiber.memoizedProps;
    var eng = props && props.engineRef && props.engineRef.current;
    if (eng && eng !== H.engine) { attach(); return; }
    var canvas = getCanvas();
    if (canvas && canvas !== H.canvas) { detach(false); attach(); return; }
    if (props) H.props = props;
    hookRedrawRef();
    bindHostModeButtons();
    ensure3DPan();
    hook3DScene();
    applyEnhance();
    var prevThick = H.cachedThickMm;
    if (Math.abs(getThickMm(false) - prevThick) > 0.01) {
      updateSelHeightUi();
      if (S.viewMode === 'height' || S.viewMode === 'slope') H.overlayDirty = true;
    }
    updateUndoUi();
  }

  function open() {
    S.enabled = true;
    S.dismissed = false;
    H.leaveUntil = 0;
    if (!tickTimer) tickTimer = setInterval(function () { safe(tick); }, 400);
    if (H.attached) showPanel();
    else safe(tick);
    return H.attached;
  }

  function close() {
    if (S.dismissed) return;
    S.dismissed = true;
    detach(false);
    toast('浮雕精修已收起，点击左侧「浮雕」可随时重新打开');
  }

  function toggle() {
    if (H.attached && UI.visible && !S.dismissed) close();
    else open();
  }

  function start() { return open(); }

  function stop() {
    S.enabled = false;
    if (regTimer) { clearInterval(regTimer); regTimer = 0; }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = 0; }
    detach(false);
    destroyPanel();
  }

  /* ------------------------------------------------------------- 注册 */
  var PLUGIN_DEF = {
    id: 'magic-height',
    name: '浮雕高度精修',
    desc: '高度图魔棒选区、常驻容差、彩图参考与 3D 自由拖移（默认关闭，须在总控台实验室确认风险后开启）',
    version: VERSION,
    defaultOn: false,
    start: start,
    stop: stop,
  };

  function ensureRegistered() {
    if (!(window.EM && EM.register)) return false;
    var existing = null;
    try {
      existing = EM.state && EM.state.plugins && EM.state.plugins.find(function (p) {
        return p && p.id === PLUGIN_DEF.id;
      });
    } catch (e) {}
    if (existing) {
      Object.assign(existing, PLUGIN_DEF);
      // 已经被上次注入的实例注册过：本实例接管运行
      var on = true;
      try { on = EM.state.enabled[PLUGIN_DEF.id] !== false; } catch (e) {}
      if (on && !tickTimer) start();
      return true;
    }
    try { EM.register(PLUGIN_DEF); } catch (e) { return false; }
    return true;
  }

  // EM 运行时通常已就绪；万一被抢先注入，做一轮短重试
  if (!ensureRegistered()) {
    var regTries = 0;
    var regTimer = setInterval(function () {
      regTries++;
      if (ensureRegistered() || regTries > 20) { clearInterval(regTimer); regTimer = 0; }
    }, 500);
  }

  window.__EM_MH = {
    version: VERSION,
    state: S,
    host: H,
    attach: attach,
    detach: detach,
    sync: syncFromEngine,
    wandAt: function (x, y, op) { return wandSelect(x, y, op || 'replace'); },
    redraw: function () { H.overlayDirty = false; redrawOverlay(); return 'ok'; },
    brushAt: function (pts, mode) {
      if (mode) setBrushMode(mode);
      if (!pts || !pts.length) return 0;
      if (!beginStroke(pts[0][0], pts[0][1])) return 0;
      for (var i = 1; i < pts.length; i++) moveStroke(pts[i][0], pts[i][1]);
      endStroke();
      return 1;
    },
    info: function () {
      var hist = safe(findHostHistory);
      return {
        attached: H.attached, W: H.W, H: H.H, sel: H.selCount, undo: H.selUndo.length + H.fallbackPxUndo.length,
        tool: S.tool, tol: S.tolerance, view: getView(), work: !!H.work,
        hist: !!(hist && typeof hist.canUndo === 'function'),
        canUndoHost: !!(hist && hist.canUndo()),
        panel: UI.host ? { left: UI.panel.style.left, top: UI.panel.style.top } : null,
      };
    },
    hostHistory: function () { return findHostHistory(); },
    color: function () {
      return {
        on: S.colorWin, has: !!H.colorCanvas, w: H.colorW, h: H.colorH,
        zoom: S.cwZoom, open: !!(UI.cwHost && UI.cwHost.isConnected),
        rect: UI.cwHost ? [UI.cwEl.style.left, UI.cwEl.style.top, UI.cwEl.offsetWidth + 'px', UI.cwEl.offsetHeight + 'px'] : null
      };
    },
    acquireColor: function () { return acquireColor(true); },
    toggleColorWin: toggleColorWin,
    drawColorWin: drawColorWin,
    wandColorAt: function (x, y, op) { return wandSelectColor(x, y, op || 'replace'); },
    undo: undo,
    flushFull: flushFull,
    readAt: function (x, y) {
      if (!H.work || x < 0 || y < 0 || x >= H.W || y >= H.H) return -1;
      return H.work[y * H.W + x];
    },
    readRow: function (y, xs) {
      if (!H.work || y < 0 || y >= H.H) return null;
      var out = [];
      for (var i = 0; i < xs.length; i++) out.push(H.work[y * H.W + xs[i]]);
      return out;
    },
    applyExternalGrayUrl: applyExternalGrayUrl,
    getColorDataUrl: getColorDataUrl,
    refreshPreview: function () {
      if (!H.attached || !H.engine) return false;
      safe(function () { H.engine.rebuild(); });
      syncFromEngine(false);
      H.overlayDirty = true;
      return refreshColorPreview();
    },
    setSmooth3D: setSmooth3D,
    setViewMode: setViewMode,
    setTool: setTool,
    setPickMode: setPickMode,
    selectionSmooth: selectionSmooth,
    previewSelHeight: previewSelHeight,
    commitSelHeight: commitSelHeight,
    getThickMm: function () { return getThickMm(true); },
    diagStats: function () { var sf = ensureSlopeField(); return sf ? sf.stats : null; },
    applySmooth3DPreview: applySmooth3DPreview,
    placePanel: placePanel,
    open: open, close: close, toggle: toggle,
    start: start,
    stop: stop,
  };

  window.__EM_MAGIC_HEIGHT__ = true;
  console.log(TAG, 'plugin ' + VERSION + ' loaded');
})();
