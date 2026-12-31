/*!
 * eufyMake Studio - 背景替换 (canvas-bg v2.2.0)
 * -------------------------------------------------------------------
 * 解决纯白画布下白色图案/透明边缘/抠图毛刺看不清的痛点：
 *   支持一键切换 纯白 / 浅棋盘 / 深棋盘 / 中灰 / 深灰 / 纯黑 / 绿幕绿 / 桃粉色。
 *   纯渲染层覆写（零额外图层对象，不进入图层列表、Ctrl+A 全选绝不选中、
 *   仅在主交互视口 lowerCanvasEl 绘制，导出/快照/切片/打印 100% 还原纯白）。
 */
(function () {
  'use strict';
  const EM = window.EM;
  if (!EM || !EM.register) return;
  const old = window.__EM_CANVAS_BG;
  if (old && typeof old.__dispose === 'function') { try { old.__dispose(); } catch (_) {} }

  const LS_KEY = 'em_canvas_bg_v1';
  const PRESETS = [
    { id: 'white', label: '纯白（默认）', swatch: '#ffffff', fill: null },
    { id: 'ps-light', label: 'PS 透明棋盘格（浅）', swatch: 'conic-gradient(#d6d9df 25%,#ffffff 0 50%,#d6d9df 0 75%,#ffffff 0)', checker: ['#ffffff', '#d6d9df'] },
    { id: 'ps-dark', label: 'PS 透明棋盘格（深）', swatch: 'conic-gradient(#2c313a 25%,#3b424e 0 50%,#2c313a 0 75%,#3b424e 0)', checker: ['#3b424e', '#2c313a'] },
    { id: 'gray', label: '中灰（看白墨/浅色）', swatch: '#8c939e', fill: '#8c939e' },
    { id: 'dark', label: '深灰（高对比看白图）', swatch: '#2b2f36', fill: '#2b2f36' },
    { id: 'black', label: '纯黑（白墨反显）', swatch: '#121418', fill: '#121418' },
    { id: 'chroma-green', label: '绿幕绿（抠图/白边反显）', swatch: '#00b140', fill: '#00b140' },
    { id: 'peach-pink', label: '桃粉色（浅色/深边反显）', swatch: '#ff8da1', fill: '#ff8da1' },
  ];

  let mode = 'white';
  try {
    const saved = localStorage.getItem(LS_KEY);
    if (saved && PRESETS.some(p => p.id === saved)) mode = saved;
  } catch (_) {}

  let running = false, mc = null, patchedWs = null, barHost = null, barShadow = null;
  let ticker = null, offBridge = null, suspendedForPrint = false;
  const patternCache = new Map();

  const compat = () => window.EM505 || window.__EM505__;
  const is2dPage = () => {
    const pg = compat()?.page?.() || EM?.page?.() || 'editor2d';
    return pg === 'editor2d' || pg === '2dStudio';
  };
  const safe = (fn, fb) => { try { return fn(); } catch (_) { return fb; } };

  function getCheckerTile(c1, c2) {
    const key = c1 + '|' + c2;
    if (patternCache.has(key)) return patternCache.get(key);
    const cv = document.createElement('canvas');
    cv.width = cv.height = 16;
    const g = cv.getContext('2d');
    g.fillStyle = c1; g.fillRect(0, 0, 16, 16);
    g.fillStyle = c2; g.fillRect(0, 0, 8, 8); g.fillRect(8, 8, 8, 8);
    patternCache.set(key, cv);
    return cv;
  }

  function getNativeFill(ctx, preset, zoom) {
    if (!preset.checker) return preset.fill;
    const tile = getCheckerTile(preset.checker[0], preset.checker[1]);
    const pat = ctx.createPattern(tile, 'repeat');
    if (pat && typeof pat.setTransform === 'function' && typeof DOMMatrix === 'function') {
      const inv = 1 / Math.max(0.25, Number(zoom) || 1);
      try { pat.setTransform(new DOMMatrix().scale(inv, inv)); } catch (_) {}
    }
    return pat || preset.checker[1];
  }

  function removeLegacyHelpers(canvas) {
    const c = canvas || mc;
    if (!c || c.disposed) return;
    try {
      let removed = false;
      for (const o of c.getObjects().slice()) {
        if (o && (o._emCanvasBgHelper || o.id === 'em-canvas-bg-helper')) {
          c.remove(o);
          removed = true;
        }
      }
      if (removed) c.requestRenderAll();
    } catch (_) {}
  }

  function unpatchWorkspace(ws) {
    const target = ws || patchedWs;
    if (!target) return;
    try {
      if (target._emCanvasBgPatched) {
        // 清理旧版 _render 补丁（兼容热更升级）
        if (target._emCanvasBgOrigRender && !target._emCanvasBgTopRender) {
          if (target._emCanvasBgHadOwnRender) target._render = target._emCanvasBgOrigRender;
          else delete target._render;
        }
        // 还原顶层 render 补丁
        if (target._emCanvasBgTopRender) {
          if (target._emCanvasBgHadOwnRender) target.render = target._emCanvasBgOrigRender;
          else delete target.render;
        }
        delete target._emCanvasBgPatched;
        delete target._emCanvasBgOrigRender;
        delete target._emCanvasBgHadOwnRender;
        delete target._emCanvasBgTopRender;
        target.dirty = true;
      }
    } catch (_) {}
    if (target === patchedWs) patchedWs = null;
  }

  function patchWorkspace(ws, canvas) {
    if (!ws) return;
    // 若残留旧版 _render 补丁，先卸载再挂新版顶层 render 补丁
    if (ws._emCanvasBgPatched && !ws._emCanvasBgTopRender) unpatchWorkspace(ws);
    if (ws._emCanvasBgPatched) return;
    const hadOwn = Object.prototype.hasOwnProperty.call(ws, 'render');
    const origRender = ws.render;
    if (typeof origRender !== 'function') return;
    Object.defineProperty(ws, '_emCanvasBgHadOwnRender', { value: hadOwn, configurable: true, enumerable: false });
    Object.defineProperty(ws, '_emCanvasBgOrigRender', { value: origRender, configurable: true, enumerable: false });
    Object.defineProperty(ws, '_emCanvasBgTopRender', { value: true, configurable: true, enumerable: false });
    Object.defineProperty(ws, '_emCanvasBgPatched', { value: true, configurable: true, enumerable: false });
    Object.defineProperty(ws, 'render', {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function (ctx) {
        const isLiveViewport = !!(ctx && canvas && ctx.canvas === canvas.lowerCanvasEl);
        const wantOverlay = running && !suspendedForPrint && is2dPage() && mode !== 'white' && isLiveViewport;
        const ret = origRender.call(this, ctx);
        if (!wantOverlay) return ret;
        const preset = PRESETS.find(p => p.id === mode);
        if (!preset || preset.id === 'white') return ret;
        try {
          const zoom = (typeof canvas.getZoom === 'function' ? canvas.getZoom() : 1) || 1;
          ctx.save();
          this.transform(ctx);
          ctx.fillStyle = getNativeFill(ctx, preset, zoom);
          if (this.type === 'polygon' && Array.isArray(this.points) && this.points.length >= 3) {
            const off = this.pathOffset || { x: 0, y: 0 };
            ctx.beginPath();
            for (let i = 0; i < this.points.length; i++) {
              const pt = this.points[i];
              const px = pt.x - off.x, py = pt.y - off.y;
              if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.fill();
          } else {
            const w = this.width || 0, h = this.height || 0;
            if (w > 0 && h > 0) ctx.fillRect(-w / 2, -h / 2, w, h);
          }
          ctx.restore();
        } catch (_) {}
        return ret;
      },
    });
    patchedWs = ws;
  }

  function applyBg() {
    const c = safe(() => compat().find.fabric());
    if (!c || c.disposed || c.destroyed) return;
    mc = c;
    // 清理历史版本遗留的实体图层矩形，确保画布零多余图层
    removeLegacyHelpers(c);

    const ws = c.getObjects().find(o => o && o.id === 'workspace');
    if (!ws) return;

    if (!running || !is2dPage() || suspendedForPrint || mode === 'white') {
      if (patchedWs && patchedWs !== ws) unpatchWorkspace(patchedWs);
      if (ws._emCanvasBgPatched) unpatchWorkspace(ws);
      ws.dirty = true;
      c.requestRenderAll();
      return;
    }

    if (patchedWs && patchedWs !== ws) unpatchWorkspace(patchedWs);
    patchWorkspace(ws, c);
    ws.dirty = true;
    c.requestRenderAll();
  }

  const QUICK_CYCLE = ['white', 'ps-light', 'dark', 'black', 'chroma-green', 'peach-pink'];
  function setMode(id, notify) {
    if (!PRESETS.some(p => p.id === id)) return;
    mode = id;
    suspendedForPrint = false;
    try { localStorage.setItem(LS_KEY, mode); } catch (_) {}
    applyBg();
    renderBar();
    try { compat()?.actions?.render?.(); } catch (_) {}
    if (notify) {
      const p = PRESETS.find(x => x.id === mode);
      EM.toast && EM.toast('画布背景：' + (p ? p.label : mode), 1400);
    }
  }
  function cycleMode() {
    const idx = QUICK_CYCLE.indexOf(mode);
    const next = QUICK_CYCLE[(idx + 1) % QUICK_CYCLE.length];
    setMode(next, true);
    return next;
  }

  function removeLegacyBar() {
    const existing = document.getElementById('em-canvas-bg-host');
    if (existing) existing.remove();
    barHost = barShadow = null;
  }

  function ensureBar() {
    if (barHost && barHost.isConnected) return;
    const existing = document.getElementById('em-canvas-bg-host');
    if (existing) existing.remove();
    const host = document.createElement('div');
    host.id = 'em-canvas-bg-host';
    host.setAttribute('data-em-pages', 'editor2d,2dStudio');
    // 贴近左侧「背景」按钮弹出，彻底避开底部随手流程条与小助手
    let posCss = 'left:70px;bottom:70px';
    try {
      const railRoot = document.getElementById('em-rail-host')?.shadowRoot;
      const btn = railRoot && railRoot.querySelector('[data-em-act="canvas-bg"]');
      if (btn) {
        const r = btn.getBoundingClientRect();
        if (r && r.width > 0 && r.height > 0) {
          const topPx = Math.max(12, Math.min(window.innerHeight - 44, Math.round(r.top + (r.height - 28) / 2)));
          const leftPx = Math.min(window.innerWidth - 260, Math.round(r.right + 8));
          posCss = `left:${leftPx}px;top:${topPx}px`;
        }
      }
    } catch (_) {}
    host.style.cssText = `position:fixed;${posCss};z-index:2147482999;pointer-events:auto`;
    const sh = host.attachShadow({ mode: 'open' });
    sh.innerHTML = `<style>
      :host{all:initial}
      .bg-pill{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 7px;border-radius:999px;
        background:rgba(255,255,255,.96);border:1px solid rgba(0,0,0,.14);box-shadow:0 2px 8px rgba(0,0,0,.10);
        font:600 11px/1 -apple-system,"Microsoft YaHei",sans-serif;color:#646a73;user-select:none}
      .bg-lbl{margin-right:2px;font-size:10.5px}
      .sw{width:16px;height:16px;border-radius:50%;border:1px solid rgba(0,0,0,.22);padding:0;cursor:pointer;
        background-size:8px 8px;transition:transform .1s,box-shadow .1s;flex:none}
      .sw:hover{transform:scale(1.14)}
      .sw.on{box-shadow:0 0 0 2px #fff,0 0 0 3.5px #16a34a}
      .bg-x{width:18px;height:18px;border:0;background:transparent;color:#94a3b8;font:600 13px/1 sans-serif;
        border-radius:50%;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;margin-left:2px;padding:0}
      .bg-x:hover{background:#f1f5f9;color:#1f2329}
    </style><div class="bg-pill"><span class="bg-lbl">背景</span></div>`;
    const pill = sh.querySelector('.bg-pill');
    for (const p of PRESETS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sw';
      b.dataset.id = p.id;
      b.title = '背景替换：' + p.label + '（仅预览，不影响打印）';
      b.style.background = p.swatch;
      if (p.checker) b.style.backgroundSize = '8px 8px';
      b.onclick = (ev) => { ev.stopPropagation(); setMode(p.id, true); };
      pill.appendChild(b);
    }
    const xb = document.createElement('button');
    xb.type = 'button';
    xb.className = 'bg-x';
    xb.title = '收起色板';
    xb.textContent = '×';
    xb.onclick = (ev) => { ev.stopPropagation(); removeLegacyBar(); };
    pill.appendChild(xb);
    document.body.appendChild(host);
    barHost = host;
    barShadow = sh;
    renderBar();
  }
  function toggleBar() {
    if (barHost && barHost.isConnected) removeLegacyBar();
    else if (running && is2dPage()) ensureBar();
  }

  function renderBar() {
    if (!barHost || !barShadow) return;
    barHost.style.display = is2dPage() ? '' : 'none';
    for (const b of barShadow.querySelectorAll('.sw')) {
      b.classList.toggle('on', b.dataset.id === mode);
    }
  }

  function suspendForPrint() {
    if (mode === 'white') return;
    suspendedForPrint = true;
    removeLegacyHelpers();
    if (patchedWs) unpatchWorkspace(patchedWs);
    try { mc && !mc.disposed && mc.requestRenderAll(); } catch (_) {}
    // Auto-resume display background 3s later when user returns from print/preview
    setTimeout(() => { suspendedForPrint = false; applyBg(); }, 3000);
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
    if (ev.composedPath && ev.composedPath().some(isPrintTriggerEl)) suspendForPrint();
  }
  function onBridgeOut(payload) {
    const s = typeof payload === 'string' ? payload : safe(() => JSON.stringify(payload), '');
    if (s && /command_print|start_print|slice_task/i.test(s)) suspendForPrint();
  }

  function start() {
    if (running) return;
    running = true;
    window.__EM_CANVAS_BG = api;
    removeLegacyBar();
    applyBg();
    window.addEventListener('pointerdown', onPrePrint, true);
    offBridge = EM.on && EM.on('bridge:out', onBridgeOut);
    if (EM.hotkeys && typeof EM.hotkeys.register === 'function') {
      EM.hotkeys.register({
        id: 'canvas-bg-cycle',
        label: '切换画布背景',
        labelEn: 'Cycle Canvas Background',
        pluginId: 'canvas-bg',
        page: ['editor2d', '2dStudio'],
        defaultCombo: 'Alt+B',
        run: () => { if (running && is2dPage()) cycleMode(); },
      });
    }
    ticker = EM.every && EM.every(900, () => {
      if (!running) return;
      if (is2dPage() && !suspendedForPrint) {
        const c = safe(() => compat().find.fabric());
        if (c && !c.disposed) {
          removeLegacyHelpers(c);
          const ws = c.getObjects().find(o => o && o.id === 'workspace');
          if (mode !== 'white' && ws && !ws._emCanvasBgPatched) applyBg();
        }
      }
    });
    try { compat()?.actions?.render?.(); } catch (_) {}
  }
  function stop() {
    if (!running) return;
    running = false;
    window.removeEventListener('pointerdown', onPrePrint, true);
    if (offBridge) { offBridge(); offBridge = null; }
    if (ticker) { ticker.stop(); ticker = null; }
    removeLegacyHelpers();
    unpatchWorkspace();
    try { mc && !mc.disposed && mc.requestRenderAll(); } catch (_) {}
    removeLegacyBar();
    if (window.__EM_CANVAS_BG === api) delete window.__EM_CANVAS_BG;
    try { compat()?.actions?.render?.(); } catch (_) {}
  }

  const api = { version: '2.2.0', setMode, cycleMode, toggleBar, open: toggleBar, getMode: () => mode, presets: PRESETS, applyBg, __dispose: stop };
  const def = {
    id: 'canvas-bg', name: '背景替换',
    desc: '一键切换纯白/棋盘格/灰/黑/绿幕绿/桃粉色预览背景，打印时自动还原',
    defaultOn: true, actionLabel: '色板', open: toggleBar, start, stop,
  };
  const plugins = EM.state && EM.state.plugins;
  if (Array.isArray(plugins)) {
    const i = plugins.findIndex(p => p && p.id === def.id);
    if (i >= 0) { safe(() => plugins[i].stop(EM)); plugins.splice(i, 1); }
  }
  EM.register(def);
})();
