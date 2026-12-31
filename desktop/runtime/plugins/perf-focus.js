/*!
 * eufyMake Studio - 极速作业与专注视图 (perf-focus v1.2.0)
 * -------------------------------------------------------------------------
 * 安全重构版（彻底告别全局 * 样式导致页面消失的旧坑）：
 *   1. 「极速作业模式」（纯性能优化，绝不隐藏任何界面）：
 *      - 3D 高度图页按需渲染：操作时满帧流畅，松手 450ms 自动暂停 3D 空闲光源空转，降 GPU 发热；
 *      - 2D 画布多图拖放/缩放轻载加速；
 *      - 仅定向跳过装饰性 Lottie 过场容器（100% 放行所有报错、固件、打印与保存弹窗）。
 *   2. 「专注大画布视图」（纯视野最大化，保留可开合插件侧边栏）：
 *      - 收起 Studio 原生左右侧栏扩大画布，保留原生顶栏保存/打印与可随时展开收起的插件侧边栏；
 *      - 插件面板统一停靠在侧边栏内，不遮挡画布；顶部常驻「侧边栏开关 + 退出专注 (Alt+H)」胶囊。
 */
(function () {
  'use strict';
  const EM = window.EM;
  if (!EM || !EM.register) return;
  const PLUGIN_ID = 'perf-focus';
  const VERSION = '1.3.0';
  const LS_KEY = 'em_perf_focus_v1';
  const LOTTIE_STYLE_ID = 'em-pf-lottie-style';
  const FOCUS_STYLE_ID = 'em-pf-focus-style';
  const FOCUS_PILL_ID = 'em-pf-focus-pill';

  if (window.__EM_PF && typeof window.__EM_PF.stop === 'function') {
    try { window.__EM_PF.stop(); } catch (_) {}
  }

  const saved = (() => {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (_) { return {}; }
  })();

  const S = {
    started: false,
    open: false,
    perfOn: saved.perfOn !== false, // 默认开启安全性能加速
    skipLottie: saved.skipLottie !== false,
    focusOn: false,
  };
  const H = { panel: null, shadow: null };
  let idle3dTimer = 0, poll3dTimer = 0, dragCanvas = null, preFocusCollapsed = false;
  let pillFadeTimer = 0, pillHovered = false, pillWakeBound = false;

  function saveCfg() {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ perfOn: S.perfOn, skipLottie: S.skipLottie })); } catch (_) {}
  }

  /* ---- 1. 3D 按需渲染（仅在操作空闲 450ms 后停光源空转，操作瞬间恢复） ---- */
  function find3DSceneCtrl() {
    try {
      const container = document.querySelector('[class*="_canvas3DContainer_"]') ||
        (document.querySelector('[class*="_textureSceneWarp_"]') || {}).parentElement;
      if (!container) return null;
      const k = Object.keys(container).find(x => x.startsWith('__reactFiber$'));
      if (!k) return null;
      let f = container[k], n = 0;
      const seen = new Set();
      for (let up = 0; up < 10 && f && f.return; up++) f = f.return;
      let found = null;
      const walk = (node) => {
        if (!node || seen.has(node) || n++ > 140 || found) return;
        seen.add(node);
        for (let h = node.memoizedState, i = 0; h && i++ < 50; h = h.next) {
          const v = h.memoizedState;
          const c = v && typeof v === 'object' ? (v.current || v) : null;
          if (c && typeof c.isPlay === 'boolean' && c.scene && typeof c.updateFromBuffer === 'function') {
            found = c; return;
          }
        }
        walk(node.child); walk(node.sibling);
      };
      walk(f);
      return found;
    } catch (_) { return null; }
  }

  function set3DIdlePaused(paused) {
    const c = find3DSceneCtrl();
    if (!c) return;
    if (paused) {
      if (c.__emOrigPlay === undefined) c.__emOrigPlay = c.isPlay;
      c.isPlay = false;
    } else if (c.__emOrigPlay !== undefined) {
      const wasPaused = !c.isPlay;
      const restorePlay = !!c.__emOrigPlay;
      delete c.__emOrigPlay;
      c.isPlay = restorePlay;
      if (restorePlay && wasPaused && !c._isSharedMode && typeof c.startAnimationLoop === 'function') {
        try { c.startAnimationLoop(); } catch (_) {}
      }
      if (typeof c.doRender === 'function') {
        try { c.doRender(); } catch (_) {}
      }
    }
  }

  function onUser3DActivity() {
    if (!S.started || !S.perfOn) return;
    set3DIdlePaused(false);
    if (idle3dTimer) clearTimeout(idle3dTimer);
    idle3dTimer = setTimeout(() => {
      idle3dTimer = 0;
      if (S.started && S.perfOn) set3DIdlePaused(true);
    }, 450);
  }

  /* ---- 2. 定向跳过纯装饰性 Lottie（绝不使用全局 * 通配符，绝不碰弹窗！） ---- */
  function syncLottieStyle() {
    const old = document.getElementById(LOTTIE_STYLE_ID);
    if (S.started && S.perfOn && S.skipLottie) {
      if (!old) {
        const st = document.createElement('style');
        st.id = LOTTIE_STYLE_ID;
        st.textContent = 'lottie-player,[class*="LottiePlayer"]{animation-play-state:paused!important}';
        (document.head || document.documentElement).appendChild(st);
      }
    } else if (old) {
      old.remove();
    }
  }

  /* ---- 3. 2D 画布多图拖放轻载加速（仅开启 skipOffscreen，零视觉损失） ---- */
  function applyCanvasFastPath() {
    try {
      const c5 = window.EM505 || window.__EM505__;
      const mc = (c5 && c5.find && c5.find.fabric && c5.find.fabric()) || window.__emFabric;
      if (!mc || mc === dragCanvas) return;
      dragCanvas = mc;
      if (mc.__emOrigSkipOffscreen === undefined) mc.__emOrigSkipOffscreen = mc.skipOffscreen;
      if (S.perfOn) mc.skipOffscreen = true;
    } catch (_) {}
  }

  /* ---- 4. 专注大画布视图（真·PS Tab 式全幅大画布：收起左右边栏+工具面板，保留顶栏与常驻退出胶囊） ---- */
  function triggerCanvasReflow() {
    const sync = () => {
      try { window.dispatchEvent(new Event('resize')); } catch (_) {}
      try {
        const c5 = window.EM505 || window.__EM505__;
        const mc = (c5 && c5.find && c5.find.fabric && c5.find.fabric()) || window.__emFabric;
        if (mc) {
          if (typeof mc.calcOffset === 'function') mc.calcOffset();
          if (typeof mc.requestRenderAll === 'function') mc.requestRenderAll();
        }
      } catch (_) {}
    };
    requestAnimationFrame(() => { sync(); setTimeout(sync, 120); });
  }

  function ensureFocusStyle(on) {
    let st = document.getElementById(FOCUS_STYLE_ID);
    if (on) {
      if (!st) {
        st = document.createElement('style');
        st.id = FOCUS_STYLE_ID;
        st.textContent =
          'html[data-em-focus="1"] .uiLeftTool,' +
          'html[data-em-focus="1"] .uiCenterWrapRightTool{display:none!important}';
        (document.head || document.documentElement).appendChild(st);
      }
      document.documentElement.dataset.emFocus = '1';
    } else {
      delete document.documentElement.dataset.emFocus;
      if (st) st.remove();
    }
  }

  function railActions() {
    const c5 = window.EM505 || window.__EM505__;
    return c5 && c5.actions ? c5.actions : null;
  }

  function setPillDimmed(dim) {
    const pill = document.getElementById(FOCUS_PILL_ID);
    if (!pill) return;
    pill.style.opacity = dim ? '0.24' : '1';
    pill.style.transform = dim ? 'translateX(-50%) translateY(-42%)' : 'translateX(-50%) translateY(0)';
  }
  function wakePill(ms) {
    if (pillFadeTimer) { clearTimeout(pillFadeTimer); pillFadeTimer = 0; }
    setPillDimmed(false);
    if (!pillHovered && S.focusOn) {
      pillFadeTimer = setTimeout(() => {
        pillFadeTimer = 0;
        if (!pillHovered && S.focusOn) setPillDimmed(true);
      }, ms || 2600);
    }
  }
  function onFocusPointerMove(ev) {
    if (!S.focusOn) return;
    if (ev.clientY <= 34 && Math.abs(ev.clientX - window.innerWidth * 0.5) <= 190) {
      wakePill(2400);
    }
  }

  function syncPill() {
    const pill = document.getElementById(FOCUS_PILL_ID);
    if (!pill) return;
    const sbBtn = pill.querySelector('[data-act="sb"]');
    if (!sbBtn) return;
    const acts = railActions();
    const open = acts && typeof acts.isCollapsed === 'function' ? !acts.isCollapsed() : false;
    sbBtn.textContent = open ? '◧ 收起侧边栏' : '◧ 侧边栏';
    sbBtn.style.background = open ? 'rgba(51,191,90,.24)' : 'rgba(255,255,255,.08)';
    sbBtn.style.borderColor = open ? 'rgba(51,191,90,.7)' : 'rgba(255,255,255,.18)';
    sbBtn.style.color = open ? '#bbf7d0' : '#f3f4f6';
    wakePill(2600);
  }

  function toggleFocusSidebar() {
    const acts = railActions();
    if (acts && typeof acts.setCollapsed === 'function') {
      const nextCollapsed = !acts.isCollapsed();
      acts.setCollapsed(nextCollapsed, { silentPersist: true });
      syncPill();
      try { if (window.EMUI && typeof EMUI.scan === 'function') EMUI.scan(); } catch (_) {}
    }
  }

  function setFocusMode(on) {
    S.focusOn = !!on;
    const acts = railActions();
    if (S.focusOn) {
      preFocusCollapsed = !!(acts && typeof acts.isCollapsed === 'function' && acts.isCollapsed());
      try { if (window.EMUI && typeof EMUI.closeAllPanels === 'function') EMUI.closeAllPanels(); } catch (_) {}
      try { if (window.EM && EM.panel && EM.panel.isOpen && EM.panel.isOpen()) EM.panel.toggle(false); } catch (_) {}
      ensureFocusStyle(true);
      if (acts && typeof acts.setCollapsed === 'function') {
        acts.setCollapsed(true, { silentPersist: true });
      }
      ensureFocusPill();
      if (!pillWakeBound) {
        pillWakeBound = true;
        window.addEventListener('pointermove', onFocusPointerMove, { passive: true });
      }
      syncPill();
      wakePill(2800);
      try { if (window.EMUI && typeof EMUI.scan === 'function') EMUI.scan(); } catch (_) {}
      triggerCanvasReflow();
      const hk = EM.hotkeys ? EM.hotkeys.format('focus-toggle') : 'Alt+H';
      EM.toast && EM.toast(`已进入专注大画布（顶部条数秒后自动淡化，移至顶中或按 ${hk} 秒回）`, 2200);
    } else {
      ensureFocusStyle(false);
      if (pillFadeTimer) { clearTimeout(pillFadeTimer); pillFadeTimer = 0; }
      pillHovered = false;
      if (pillWakeBound) {
        pillWakeBound = false;
        window.removeEventListener('pointermove', onFocusPointerMove);
      }
      const pill = document.getElementById(FOCUS_PILL_ID);
      if (pill) pill.remove();
      if (acts && typeof acts.setCollapsed === 'function') {
        acts.setCollapsed(preFocusCollapsed, { silentPersist: true });
      } else {
        try { acts && acts.render && acts.render(); } catch (_) {}
      }
      try { if (window.EMUI && typeof EMUI.scan === 'function') EMUI.scan(); } catch (_) {}
      triggerCanvasReflow();
      EM.toast && EM.toast('已退出专注视图', 1500);
    }
    renderPanel();
  }

  function ensureFocusPill() {
    let pill = document.getElementById(FOCUS_PILL_ID);
    if (pill) return pill;
    pill = document.createElement('div');
    pill.id = FOCUS_PILL_ID;
    pill.style.cssText = 'position:fixed;top:2px;left:50%;transform:translateX(-50%) translateY(0);z-index:2147483640;' +
      'display:inline-flex;align-items:center;gap:5px;padding:2px 5px;border-radius:999px;' +
      'border:1px solid rgba(51,191,90,.42);background:rgba(17,24,39,.84);color:#fff;' +
      'font:600 11px/1 "Microsoft YaHei",sans-serif;box-shadow:0 3px 12px rgba(0,0,0,.22);backdrop-filter:blur(6px);' +
      'transition:opacity .28s ease,transform .28s ease';
    pill.onmouseenter = () => { pillHovered = true; wakePill(3000); };
    pill.onmouseleave = () => { pillHovered = false; wakePill(1600); };
    const mkBtn = (act, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.act = act;
      b.textContent = label;
      b.style.cssText = 'height:21px;padding:0 9px;border-radius:999px;border:1px solid rgba(255,255,255,.16);' +
        'background:rgba(255,255,255,.08);color:#fff;font:600 11px/1 "Microsoft YaHei",sans-serif;cursor:pointer;transition:background .12s,border-color .12s';
      return b;
    };
    const sbBtn = mkBtn('sb', '◧ 侧边栏');
    sbBtn.title = '在专注模式下随时展开或收起插件侧边栏';
    sbBtn.onclick = toggleFocusSidebar;
    const hk = EM.hotkeys ? EM.hotkeys.format('focus-toggle') : 'Alt+H';
    const exitBtn = mkBtn('exit', hk && hk !== '未设置' && hk !== 'Off' ? `⤢ 退出专注 (${hk})` : '⤢ 退出专注');
    exitBtn.style.background = 'rgba(255,255,255,.14)';
    exitBtn.onclick = () => setFocusMode(false);
    pill.append(sbBtn, exitBtn);
    document.body.appendChild(pill);
    return pill;
  }

  function refreshHotkeyLabels() {
    const hk = EM.hotkeys ? EM.hotkeys.format('focus-toggle') : 'Alt+H';
    const pill = document.getElementById(FOCUS_PILL_ID);
    const exitBtn = pill && pill.querySelector('[data-act="exit"]');
    if (exitBtn) exitBtn.textContent = hk && hk !== '未设置' && hk !== 'Off' ? `⤢ 退出专注 (${hk})` : '⤢ 退出专注';
    const hkEl = H.shadow && H.shadow.getElementById('pf-hk-badge');
    if (hkEl) hkEl.textContent = hk || '未设置';
  }

  function onKey(ev) {
    if (!S.started || (EM.hotkeys && EM.hotkeys.register)) return;
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && (ev.code === 'KeyH' || ev.key === 'h' || ev.key === 'H')) {
      const t = ev.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      ev.preventDefault();
      setFocusMode(!S.focusOn);
    }
  }

  function buildPanel() {
    if (H.panel) return;
    const p = window.EMUI?.createPanel({
      id: PLUGIN_ID, title: '极速作业与专注视图', badge: '安全版', width: 296,
      pages: ['editor2d', '2dStudio', 'height'],
      onClose: () => { S.open = false; },
    });
    if (!p) return;
    H.panel = p; H.shadow = p.shadow;
    p.body.innerHTML = `<style>
      .pf-card{background:var(--em-bg-subtle);border:1px solid var(--em-line);border-radius:9px;padding:8px 10px;margin-bottom:8px}
      .pf-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .pf-t{font-size:12px;font-weight:600;color:var(--em-fg)}
      .pf-d{font-size:11px;color:var(--em-fg-3);margin-top:3px;line-height:1.4}
    </style>
    <div class="pf-card">
      <div class="pf-row">
        <span class="pf-t">极速作业加速</span>
        <button type="button" class="em-sw" id="pf-perf"><i></i></button>
      </div>
      <div class="pf-d">3D 高度图空闲 0.45s 自动停帧降 GPU 占用（拖动瞬间恢复）+ 2D 画布视口裁剪加速。绝不隐藏任何界面。</div>
      <label class="chk" style="margin-top:6px"><input type="checkbox" id="pf-lottie"> 暂停装饰性 Lottie 动画（不拦截任何弹窗）</label>
    </div>
    <div class="pf-card" style="margin-bottom:0">
      <div class="pf-row">
        <span class="pf-t">专注大画布视图</span>
        <button type="button" class="em-btn em-btn-pri" id="pf-focus" style="height:26px">进入专注</button>
      </div>
      <div class="pf-d">隐藏 Studio 原生左右侧栏扩大画布，保留可随时开合的插件侧边栏（插件面板直接并入侧边栏）；按 <b id="pf-hk-badge">Alt+H</b> 秒回（总控台「维护」可改键）。</div>
    </div>`;
    const el = (id) => H.shadow.getElementById(id);
    el('pf-perf').onclick = () => {
      S.perfOn = !S.perfOn;
      saveCfg();
      syncLottieStyle();
      if (!S.perfOn) set3DIdlePaused(false); else set3DIdlePaused(true);
      renderPanel();
      EM.toast && EM.toast(S.perfOn ? '极速作业加速已开启' : '极速作业加速已关闭', 1600);
    };
    el('pf-lottie').onchange = (ev) => {
      S.skipLottie = ev.target.checked;
      saveCfg();
      syncLottieStyle();
    };
    el('pf-focus').onclick = () => setFocusMode(!S.focusOn);
    renderPanel();
  }

  function renderPanel() {
    if (!H.shadow) return;
    const el = (id) => H.shadow.getElementById(id);
    const sw = el('pf-perf'); if (sw) sw.classList.toggle('on', S.perfOn);
    const lt = el('pf-lottie'); if (lt) lt.checked = S.skipLottie;
    const fb = el('pf-focus'); if (fb) fb.textContent = S.focusOn ? '退出专注' : '进入专注';
    refreshHotkeyLabels();
  }

  function open() {
    if (!S.started) return;
    buildPanel();
    if (!H.panel) return;
    H.panel.open();
    S.open = H.panel.isOpen();
    renderPanel();
  }

  function start() {
    if (S.started) return;
    S.started = true;
    syncLottieStyle();
    applyCanvasFastPath();
    if (S.perfOn) set3DIdlePaused(true);
    poll3dTimer = setInterval(() => {
      if (S.started && S.perfOn) {
        applyCanvasFastPath();
        if (!idle3dTimer) set3DIdlePaused(true);
      }
    }, 2500);
    window.addEventListener('pointerdown', onUser3DActivity, true);
    window.addEventListener('pointermove', onUser3DActivity, true);
    window.addEventListener('wheel', onUser3DActivity, { passive: true, capture: true });
    if (EM.hotkeys && typeof EM.hotkeys.register === 'function') {
      EM.hotkeys.register({
        id: 'focus-toggle',
        label: '专注大画布开关',
        labelEn: 'Toggle Focus Canvas',
        pluginId: PLUGIN_ID,
        page: ['editor2d', '2dStudio'],
        defaultCombo: 'Alt+H',
        run: () => { if (S.started) setFocusMode(!S.focusOn); },
      });
      H.offHk = EM.on && EM.on('hotkeys:changed', refreshHotkeyLabels);
    } else {
      window.addEventListener('keydown', onKey, true);
    }
  }

  function stop() {
    S.started = false;
    if (H.offHk) { H.offHk(); H.offHk = null; }
    if (idle3dTimer) { clearTimeout(idle3dTimer); idle3dTimer = 0; }
    if (poll3dTimer) { clearInterval(poll3dTimer); poll3dTimer = 0; }
    if (pillFadeTimer) { clearTimeout(pillFadeTimer); pillFadeTimer = 0; }
    if (pillWakeBound) { pillWakeBound = false; window.removeEventListener('pointermove', onFocusPointerMove); }
    window.removeEventListener('pointerdown', onUser3DActivity, true);
    window.removeEventListener('pointermove', onUser3DActivity, true);
    window.removeEventListener('wheel', onUser3DActivity, true);
    window.removeEventListener('keydown', onKey, true);
    set3DIdlePaused(false);
    if (dragCanvas && dragCanvas.__emOrigSkipOffscreen !== undefined) {
      try { dragCanvas.skipOffscreen = dragCanvas.__emOrigSkipOffscreen; } catch (_) {}
      try { delete dragCanvas.__emOrigSkipOffscreen; } catch (_) {}
    }
    dragCanvas = null;
    if (S.focusOn) setFocusMode(false);
    const st = document.getElementById(LOTTIE_STYLE_ID); if (st) st.remove();
    ensureFocusStyle(false);
    const pill = document.getElementById(FOCUS_PILL_ID); if (pill) pill.remove();
    H.panel?.destroy(); H.panel = H.shadow = null;
    S.open = false;
  }

  window.__EM_PF = { version: VERSION, state: S, open, setFocusMode, toggleFocusSidebar, syncPill, start, stop };

  EM.register({
    id: PLUGIN_ID,
    name: '极速与专注视图',
    desc: '3D 空闲停帧降发热 + Alt+H 专注大画布（保留可开合插件侧边栏）',
    defaultOn: true,
    actionLabel: '设置',
    open,
    start,
    stop,
  });
})();
