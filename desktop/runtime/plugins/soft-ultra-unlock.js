/*!
 * eufyMake Studio - 软白墨超高质量浮雕解锁 (soft-ultra-unlock v1.2.2)
 * -------------------------------------------------------------------------
 * 配合宿主 CDP Fetch 拦截（em_inject.mjs / em_inject5.mjs），在保留软白墨真实墨路/固化参数的前提下，
 * 仅在用户主动启用本插件后解除前端 useDeviceCapabilities 中对 whiteBoxType === SOFT 隐藏「超高质量」浮雕
 * 与拦截打印前校验的限制。默认关闭（defaultOn: false），使用版本化独立授权键 em_allow_soft_ultra_v2，
 * 严禁旧版自动写入键污染且以插件总控台显式关闭状态为最高优先级（F17 / P1-07）。
 */
(function () {
  'use strict';
  const EM = window.EM;
  if (!EM || !EM.register) return;
  const PLUGIN_ID = 'soft-ultra-unlock';
  const VERSION = '1.2.2';
  const LS_KEY = 'em_allow_soft_ultra_v2';
  const LEGACY_LS_KEY = 'em_allow_soft_ultra';
  const CONSOLE_LS_KEY = 'em_plugin_state_v1';

  if (window.__EM_SOFT_ULTRA && typeof window.__EM_SOFT_ULTRA.stop === 'function') {
    try { window.__EM_SOFT_ULTRA.stop(); } catch (_) {}
  }

  function triggerQualityRefresh() {
    try {
      // 若画布质量组件在页，尝试通过已有 React effect 触发一次轻刷新（不改动画布内容）
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let el = null, n;
      while ((n = walker.nextNode())) {
        const t = n.nodeValue ? n.nodeValue.trim() : '';
        if (t === '质量' || t === 'Quality' || t === 'Print Quality') { el = n.parentElement; break; }
      }
      if (!el) return;
      const fk = Object.keys(el).find(x => x.indexOf('__reactFiber$') === 0);
      if (!fk) return;
      let f = el[fk];
      for (let i = 0; i < 30 && f; i++, f = f.return) {
        if (typeof f.type === 'function' && Function.prototype.toString.call(f.type).indexOf('ultraQualityPrint') !== -1) {
          // 寻找持有 EventCraftModeChange / Gt 的 ref（不触发任何画布对象写入）
          let h = f.memoizedState;
          let idx = 0;
          while (h && idx++ < 140) {
            const ms = h.memoizedState;
            if (ms && typeof ms === 'object' && typeof ms.current === 'function') {
              const fnStr = Function.prototype.toString.call(ms.current);
              if (fnStr.indexOf('printQuality_ultra_high') !== -1) {
                try { Promise.resolve(ms.current()).catch(() => {}); } catch (_) {}
                return;
              }
            }
            h = h.next;
          }
          return;
        }
      }
    } catch (_) {}
  }

  function setEnabled(on, silent) {
    window.__EM_ALLOW_SOFT_ULTRA__ = !!on;
    try {
      localStorage.setItem(LS_KEY, on ? '1' : '0');
      if (!on) localStorage.removeItem(LEGACY_LS_KEY);
    } catch (_) {}
    triggerQualityRefresh();
    if (!silent && EM.toast) {
      EM.toast(on ? '软白墨超高质量浮雕已解锁（未显示请刷新本页）' : '已恢复软白墨超高质量限制', 2200);
    }
  }

  let modBoundCanvas = null;
  function onCanvasCraftChange() {
    if (window.__EM_ALLOW_SOFT_ULTRA__ !== false && window.__EM_CAP_PATCHED__ === true) {
      setTimeout(triggerQualityRefresh, 180);
    }
  }
  function bindCraftWatch() {
    try {
      const c = (window.EM505 && window.EM505.find && window.EM505.find.fabric && window.EM505.find.fabric()) || window.__emFabric;
      if (c && c !== modBoundCanvas && typeof c.on === 'function') {
        if (modBoundCanvas && typeof modBoundCanvas.off === 'function') modBoundCanvas.off('object:modified', onCanvasCraftChange);
        modBoundCanvas = c;
        c.on('object:modified', onCanvasCraftChange);
      }
    } catch (_) {}
  }

  function start() {
    setEnabled(true, true);
    bindCraftWatch();
    setTimeout(bindCraftWatch, 1500);
  }

  function stop() {
    if (modBoundCanvas && typeof modBoundCanvas.off === 'function') {
      try { modBoundCanvas.off('object:modified', onCanvasCraftChange); } catch (_) {}
    }
    modBoundCanvas = null;
    setEnabled(false, true);
  }

  // F17 / P1-07 / F-P1-04: 严格白名单默认关闭！
  // 仅当插件总控台持久化/运行时状态显式为 true 且新版授权键 em_allow_soft_ultra_v2 === '1' 时才开启，
  // 其余情况（含缺失键走 defaultOn:false、或残留旧键）一律强制关闭并清零授权键，杜绝“总控台显示关、运行时已解锁”状态撕裂！
  (function initSafeDefaultState() {
    let explicitlyEnabledInConsole = false;
    let explicitlyDisabledInConsole = false;
    try {
      if (EM.state && EM.state.enabled && EM.state.enabled[PLUGIN_ID] === true) {
        explicitlyEnabledInConsole = true;
      } else if (EM.state && EM.state.enabled && EM.state.enabled[PLUGIN_ID] === false) {
        explicitlyDisabledInConsole = true;
      }
      const rawCfg = localStorage.getItem(CONSOLE_LS_KEY);
      if (rawCfg) {
        const parsed = JSON.parse(rawCfg);
        if (parsed && parsed.enabled) {
          if (parsed.enabled[PLUGIN_ID] === false) {
            explicitlyDisabledInConsole = true;
            explicitlyEnabledInConsole = false;
          } else if (parsed.enabled[PLUGIN_ID] === true && !explicitlyDisabledInConsole) {
            explicitlyEnabledInConsole = true;
          }
        }
      }
    } catch (_) {}
    try {
      if (explicitlyEnabledInConsole && !explicitlyDisabledInConsole && localStorage.getItem(LS_KEY) === '1') {
        window.__EM_ALLOW_SOFT_ULTRA__ = true;
      } else {
        window.__EM_ALLOW_SOFT_ULTRA__ = false;
        localStorage.setItem(LS_KEY, '0');
        localStorage.removeItem(LEGACY_LS_KEY);
      }
    } catch (_) {
      window.__EM_ALLOW_SOFT_ULTRA__ = false;
    }
  })();

  window.__EM_SOFT_ULTRA = {
    version: VERSION,
    isEnabled: () => window.__EM_ALLOW_SOFT_ULTRA__ === true,
    setEnabled,
    refresh: triggerQualityRefresh,
    start,
    stop,
  };

  function activateNow() {
    setEnabled(true, true);
    if (window.__EM_CAP_PATCHED__ === true) {
      triggerQualityRefresh();
      EM.toast && EM.toast('软白墨超高质量已就绪！画布含 3D 浮雕图层时，右侧「质量」即可选「超高质量」', 3000);
      return;
    }
    if (window.EMUI && typeof window.EMUI.confirmSafeReload === 'function') {
      window.EMUI.confirmSafeReload({
        feature: '软白墨超高质量',
        detail: '注：官方仅在画布包含 3D 浮雕/纹理图层（非纯平面/卷材/圆柱/水晶标）时显示「超高质量」选项。',
      });
      return;
    }
    EM.toast && EM.toast('请先按 Ctrl+S 保存当前画布，下次重新打开画布即自动生效（避免直接刷新清空未保存内容）', 3600);
  }

  EM.register({
    id: PLUGIN_ID,
    name: '软白墨超高质量',
    desc: '【默认关闭·按需开启】解除软白墨下「超高质量」浮雕隐藏与拦截（注：软白墨厚浮雕 >2.5mm 开超高质量易起泡针孔，建议配微切片高质量模式）',
    defaultOn: false,
    actionLabel: '生效',
    open: activateNow,
    start,
    stop,
  });
})();
