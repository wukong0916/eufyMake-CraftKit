/*!
 * eufyMake Studio - 内置功能增强插件运行时 (EM Plugin Runtime)
 * ---------------------------------------------------------------
 * 注入方式: WebView2 CDP (Page.addScriptToEvaluateOnNewDocument) 或
 *           在 index.html 中加入 <script> 标签。
 * 兼容: 首页 (resources/web/dist) 与 2D 编辑器 (offline web_res)。
 *
 * 设计原则:
 *   1. 只新增, 不破坏: 所有入口 try/catch, 不覆盖宿主函数签名之外的行为。
 *   2. 早注入: 在宿主 bundle 之前执行, 可以包装 window.anker_msg 桥。
 *   3. UI 隔离: 面板放在 Shadow DOM 中, 不受宿主 CSS 影响, 也不影响宿主。
 */
(function () {
  'use strict';
  var VERSION = '0.7.1';
  // B1 / B2: Read build-time immutable capability contract from lexical scope (never trusting mutable window flags)
  var CAP = (typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__) || Object.freeze({
    target: 'desktop',
    nativeBridge: true,
    loopback: true,
    hardwarePlugins: true,
    proBridge: true,
    staticAssetsOnly: false,
  });
  var IS_WEB_EXT = CAP.target === 'web-ext';
  var STATIC_ASSETS = (typeof __CRAFTKIT_STATIC_ASSETS__ !== 'undefined' && __CRAFTKIT_STATIC_ASSETS__) || null;
  function getBridgeBase() {
    if (!CAP.loopback) return '';
    var p = Number(window.__EM_BRIDGE_PORT__) || 17820;
    return 'http://127.0.0.1:' + p;
  }
  // 自动为发往本机桥 (127.0.0.1:<port>) 的 fetch 请求附加本会话随机鉴权令牌（仅桌面允许回环模式启用）
  (function installBridgeTokenFetch() {
    if (!CAP.loopback) return;
    try {
      if (typeof window.fetch !== 'function' || window.fetch.__emTokenWrapped) return;
      var origFetch = window.fetch.bind(window);
      var wrapped = function (input, init) {
        try {
          var url = typeof input === 'string' ? input : (input && input.url) || '';
          var tk = window.__EM_BRIDGE_TOKEN__;
          var base = getBridgeBase() + '/';
          if (tk && url.indexOf(base) === 0) {
            var nextInit = Object.assign({}, init || {});
            var h = new Headers((init && init.headers) || (typeof input !== 'string' && input && input.headers) || undefined);
            if (!h.has('X-CraftKit-Token')) h.set('X-CraftKit-Token', tk);
            nextInit.headers = h;
            return origFetch(input, nextInit);
          }
        } catch (_) {}
        return origFetch(input, init);
      };
      wrapped.__emTokenWrapped = true;
      window.fetch = wrapped;
    } catch (_) {}
  })();
  var previous = window.EM;
  var previousOn = previous && previous.on;
  var previousState = previous && previous.state;
  var sweepTimers = [], stopSweep, purgeRetiredFlags;
  // 幂等：同版本重复注入直接退出；旧版本实例允许覆盖升级（宿主 reload 时也会走全新上下文）
  var prevVer = null;
  try { prevVer = window.EM && window.EM.version; } catch (e) {}

  /* 已下线插件守卫 —— 必须放在版本幂等 return 之前。
     原因：注入器会给每个页面挂 new-document 持久脚本，旧脚本里仍带着已删插件；
     reload 后旧脚本先跑、把插件注册回来，随后同版本 runtime 直接 return，
     插件就"复活"了。这里每次注入都扫一遍注册表 + 残留 DOM。 */
  (function retirePlugins() {
    var DROP = {
      'texture-kit': 1, 'ui-kit': 1, 'fps-hud': 1, 'bridge-stats': 1,
      'img-doctor': 1, 'img-upscale': 1, 'ps2026-bridge': 1,
      'lineart-forge': 1, 'ink-channels': 1, 'edge-wall-color': 1, 'perf-mode': 1
    };
    purgeRetiredFlags = function (enabled) {
      if (enabled) Object.keys(DROP).forEach(function (k) { try { delete enabled[k]; } catch (e) {} });
    };
    function sweep() {
      var env = window.EM, st = env && env.state, drop = [];
      safe(function () {
        if (!st || !Array.isArray(st.plugins)) return;
        var keep = st.plugins.filter(function (p) {
          if (p && DROP[p.id] === 1) { drop.push(p); return false; }
          return true;
        });
        if (drop.length) st.plugins = keep;
      });
      for (var i = 0; i < drop.length; i++) {
        try { drop[i].stop && drop[i].stop(env); } catch (e) {}
      }
      purgeRetiredFlags(st && st.enabled);
      // __EM_PS2026 也可能是高清导出的兼容别名，只由被淘汰的旧插件自身清理。
      ['__EM_TK', '__EM_ID', '__EM_UP', '__EM_LINEART', '__EM_INK', '__EM_EWC', '__EM_PERF'].forEach(function (key) {
        try {
          var old = window[key];
          if (old && drop.indexOf(old) < 0) {
            if (typeof old.stop === 'function') old.stop();
            else if (typeof old.__dispose === 'function') old.__dispose();
            else if (typeof old.dispose === 'function') old.dispose();
            else if (typeof old.close === 'function') old.close();
          }
        } catch (e) {}
        try { delete window[key]; } catch (e) { safe(function () { window[key] = null; }); }
      });
      ['em-tk-host', 'em-img-doctor-host', 'em-img-upscale-host', 'em-id-hospital', 'em-up-hospital', 'em-lineart-host', 'em-lineart-forge-host', 'em-ink-host', 'em-ewc-host', 'em-edge-wall-color-host', 'em-perf-mode-style', 'em-zen-ui-style', 'em-zen-restore-dot'].forEach(function (id) {
        safe(function () {
          var node = document.getElementById(id);
          if (node) node.remove();
        });
      });
      var actions = window.EM505 && window.EM505.actions;
      if (drop.length && actions && typeof actions.remove === 'function') {
        drop.forEach(function (p) { safe(function () { actions.remove(p.id); }); });
      }
    }
    sweep();
    if (prevVer === VERSION) return;
    // 升级时先让旧实例释放 __EM_SWEEP，避免新实例漏装延时清理。
    if (previous && typeof previous.__dispose === 'function') {
      try { previous.__dispose(); } catch (e) {}
    }
    [300, 1200, 3000].forEach(function (t) { sweepTimers.push(setTimeout(sweep, t)); });
    if (!window.__EM_SWEEP) {
      var interval = window.__EM_SWEEP = setInterval(sweep, 5000);
      stopSweep = function () {
        clearInterval(interval);
        if (window.__EM_SWEEP === interval) window.__EM_SWEEP = 0;
      };
      sweepTimers.push(setTimeout(stopSweep, 90000));
    }
  })();

  if (prevVer === VERSION) return;
  // 0.3.x 没有 dispose；移除旧 UI，但保留旧插件闭包和注册表。
  var staleHost = document.getElementById('em-plugin-host');
  if (staleHost) staleHost.remove();

  var LS_KEY = 'em_plugin_state_v1';
  var LANG_KEY = 'em_lang_v1';
  var LAB_RELIEF_ACK_KEY = 'em_lab_relief_ack_v1';
  var LAB_PLUGIN_IDS = { 'craft-forge': 1, 'magic-height': 1 };
  var state = {
    plugins: [],
    enabled: {},
    logs: [],
    lang: (function () {
      try {
        var s = localStorage.getItem(LANG_KEY);
        if (s === 'en' || s === 'zh') return s;
      } catch (e) {}
      return /^zh\b/i.test((navigator && navigator.language) || 'zh') ? 'zh' : 'en';
    })(),
    listeners: { 'bridge:out': [], 'bridge:in': [], ready: [], 'lang:change': [], 'plugin:toggle': [] },
  };
  function isLabReliefAcked() {
    return safe(function () { return localStorage.getItem(LAB_RELIEF_ACK_KEY) === '1'; }, false);
  }
  function setLabReliefAcked(on) {
    safe(function () {
      if (on) localStorage.setItem(LAB_RELIEF_ACK_KEY, '1');
      else localStorage.removeItem(LAB_RELIEF_ACK_KEY);
    });
  }
  function isLabGateBlocked(id) {
    return !!LAB_PLUGIN_IDS[id] && !isLabReliefAcked();
  }
  function getLang() { return state.lang === 'en' ? 'en' : 'zh'; }
  function t(zh, en) { return getLang() === 'en' ? (en || zh) : zh; }
  function setLang(next) {
    var v = next === 'en' ? 'en' : 'zh';
    if (state.lang === v) return v;
    state.lang = v;
    safe(function () { localStorage.setItem(LANG_KEY, v); });
    applyConsoleChromeLang();
    if (host.rows) host.rows.__sig = '';
    renderPanel();
    probeEnginePill();
    emit('lang:change', v);
    try {
      var c = window.EM505 || window.__EM505__;
      if (c && c.actions && typeof c.actions.render === 'function') c.actions.render();
    } catch (e) {}
    return v;
  }

  /* ---------------------------------------------------------------- utils */
  function safe(fn, fallback) {
    try { return fn(); } catch (e) {
      try { console.warn('[EM]', e && e.message); } catch (_) {}
      return fallback;
    }
  }
  function readStore() {
    return safe(function () { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); }, {}) || {};
  }
  function writeStore() {
    safe(function () { localStorage.setItem(LS_KEY, JSON.stringify({ enabled: state.enabled })); });
  }
  var persisted = readStore();
  var oldEnabled = previousState && previousState.enabled || {};
  state.enabled = Object.assign(Object.create(null), oldEnabled, persisted.enabled || {});
  purgeRetiredFlags(state.enabled); // 旧 localStorage 不应在升级时复活已下线开关。
  Object.keys(LAB_PLUGIN_IDS).forEach(function (lid) {
    if (isLabGateBlocked(lid)) state.enabled[lid] = false;
  });
  var inherited = previousState && Array.isArray(previousState.plugins) ? previousState.plugins.slice() : [];
  state.plugins = inherited.slice();
  state.plugins.forEach(function (def) {
    if (isLabGateBlocked(def.id)) state.enabled[def.id] = false;
    else if (typeof state.enabled[def.id] !== 'boolean') state.enabled[def.id] = !!def.defaultOn;
  });
  // 热升级 runtime 时继承尚未重跑插件的自定义监听器（排除旧 runtime 自身内部监听器，防 bridge:in/out 断联）
  if (previousState && previousState.listeners && typeof previousState.listeners === 'object') {
    Object.keys(previousState.listeners).forEach(function (evt) {
      var prevList = previousState.listeners[evt];
      if (!Array.isArray(prevList)) return;
      var dst = (state.listeners[evt] = state.listeners[evt] || []);
      for (var i = 0; i < prevList.length; i++) {
        var fn = prevList[i];
        if (typeof fn === 'function' && !fn.__emRuntimeInternal && dst.indexOf(fn) < 0) {
          dst.push(fn);
        }
      }
    });
  }
  var disposed = false, deferred = new Set(), localIntervals = new Set();
  function later(fn, ms) {
    var id = setTimeout(function () { deferred.delete(id); if (!disposed) fn(); }, ms);
    deferred.add(id);
    return id;
  }

  function emit(evt, payload) {
    var list = (state.listeners[evt] || []).slice();
    for (var i = 0; i < list.length; i++) {
      safe(function () { list[i](payload); });
    }
  }
  function on(evt, cb) {
    (state.listeners[evt] = state.listeners[evt] || []).push(cb);
    if (evt === 'ready' && state.ready) safe(cb);
    return function () {
      var list = state.listeners[evt];
      var i = list ? list.indexOf(cb) : -1;
      if (i >= 0) list.splice(i, 1);
      var cur = window.EM && window.EM.state && window.EM.state.listeners && window.EM.state.listeners[evt];
      if (cur && cur !== list) {
        var j = cur.indexOf(cb);
        if (j >= 0) cur.splice(j, 1);
      }
    };
  }

  function pageName() {
    // 5.0.5：优先用适配层的语义判定（首页 = /localIndex/?page=…，编辑器 = /editor/2d）
    var viaCompat = safe(function () { return window.__EM505__ ? window.__EM505__.page() : null; }, null);
    if (viaCompat) return viaCompat;
    var p = safe(function () { return new URLSearchParams(location.search).get('page'); }, null);
    if (p) return p;
    if (/\/editor\/2d\b/.test(location.pathname)) return 'editor2d';
    if (/\/localIndex\b/.test(location.pathname)) return 'localIndex';
    if (/web_res/.test(location.pathname)) return '2dStudio';
    return 'home';
  }

  /* ------------------------------------------------------- native bridge */
  var dispatch = { emit: emit };
  window.__EM_BRIDGE_DISPATCH__ = dispatch;
  var legacyForwarded = !!(previous && previous.__legacyBridgeForwarded);

  function forward(evt, payload) {
    var slot = window.__EM_BRIDGE_DISPATCH__;
    if (slot && typeof slot.emit === 'function') safe(function () { slot.emit(evt, payload); });
  }

  function hookBridge() {
    if (!CAP.nativeBridge) return false;
    var am = window.anker_msg;
    if (!am || (typeof am !== 'object' && typeof am !== 'function')) return false;
    if (am.__emHooked && !am.__emDispatchHook && previousOn) {
      // 旧 wrapper 捕获的是旧 emit，保留其调用链（可能已被墨水通道包装）。
      if (!legacyForwarded) {
        legacyForwarded = true;
        if (api) api.__legacyBridgeForwarded = true;
        var fwdOut = function (p) { forward('bridge:out', p); };
        var fwdIn = function (p) { forward('bridge:in', p); };
        fwdOut.__emRuntimeInternal = true;
        fwdIn.__emRuntimeInternal = true;
        previousOn('bridge:out', fwdOut);
        previousOn('bridge:in', fwdIn);
      }
      return true;
    }

    var record = am.__emDispatchHook;
    if (!record) {
      record = { post: null, original: null, receiver: false, wrappedRecv: null };
      Object.defineProperty(am, '__emDispatchHook', { value: record, configurable: true });
    }
    if (!record.post && typeof am.postMessage === 'function') {
      var origPost = am.postMessage;
      var post = function (payload) {
        forward('bridge:out', payload);
        return origPost.apply(this, arguments);
      };
      am.postMessage = post;
      if (am.postMessage === post) { record.post = post; record.original = origPost; }
    } else if (record.post && am.postMessage === record.original) {
      am.postMessage = record.post;
    }
    if (!record.receiver && !(record.wrappedRecv && am.receiveMessageFromClient === record.wrappedRecv)) {
      wrapReceiver(am, record);
    }
    if (record.post && !am.__emHooked) {
      Object.defineProperty(am, '__emHooked', { value: true, configurable: true });
    }
    return !!record.post && (record.receiver || !!record.wrappedRecv);
  }

  function wrapReceiver(am, record) {
    var descriptor = Object.getOwnPropertyDescriptor(am, 'receiveMessageFromClient');
    function wrap(fn) {
      if (typeof fn !== 'function' || fn.__emDispatchWrapped) return fn;
      var wrapped = function (msg) {
        forward('bridge:in', msg);
        return fn.apply(this, arguments);
      };
      wrapped.__emDispatchWrapped = true;
      return wrapped;
    }
    if (descriptor && (!descriptor.configurable || descriptor.get || descriptor.set || !descriptor.writable)) {
      // 不替换宿主 accessor；在能写入时包装现有函数。
      var current = am.receiveMessageFromClient;
      if (typeof current === 'function') {
        var wrapped = wrap(current);
        safe(function () { am.receiveMessageFromClient = wrapped; });
        if (am.receiveMessageFromClient === wrapped) record.wrappedRecv = wrapped;
      }
      return;
    }
    var value = wrap(am.receiveMessageFromClient);
    Object.defineProperty(am, 'receiveMessageFromClient', {
      configurable: true,
      enumerable: !descriptor || descriptor.enumerable,
      get: function () { return value; },
      set: function (fn) { value = wrap(fn); },
    });
    record.receiver = true;
  }

  function send(action, data) {
    if (!CAP.nativeBridge) return false;
    var am = window.anker_msg;
    if (!am || typeof am.postMessage !== 'function') return false;
    safe(function () { am.postMessage(JSON.stringify({ action: action, data: data || {} })); });
    return true;
  }

  /* --------------------------------------------------------------- toast */
  function toast(text, ms) {
    if (disposed || /^(魔术擦除|线稿工坊|高清导出)已就绪：/.test(text)) return;
    var box = document.getElementById('em-global-toast-top');
    if (!box && document.body) {
      box = document.createElement('div');
      box.id = 'em-global-toast-top';
      box.style.cssText = 'position:fixed;left:50%;bottom:64px;transform:translateX(-50%) translateY(6px);padding:8px 16px;border-radius:10px;background:rgba(15,23,42,.94);color:#fff;font:500 12.5px/1.45 "Microsoft YaHei",system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.28);opacity:0;transition:opacity .18s,transform .18s;z-index:2147483640;pointer-events:none;max-width:min(520px,90vw);text-align:center;';
      document.body.appendChild(box);
    }
    if (!box) return;
    box.textContent = text;
    box.style.opacity = '1';
    box.style.transform = 'translateX(-50%) translateY(0)';
    clearTimeout(box.__t);
    deferred.delete(box.__t);
    box.__t = later(function () {
      box.style.opacity = '0';
      box.style.transform = 'translateX(-50%) translateY(6px)';
    }, ms || 2600);
  }

  /* ------------------------------------------------------------------ UI */
  var host = { root: null, shadow: null, panel: null, open: false, rows: null };
  /* 只留本层独有的东西；面板壳/行/开关/日志的视觉全部交给 em-ui 设计系统 */
  var CSS = [
    ':host{all:initial}',
    '*{box-sizing:border-box}',
    '#em-fab{position:fixed;left:74px;bottom:24px;height:28px;padding:0 10px 0 8px;border-radius:999px;',
    'border:1px solid rgba(0,0,0,.14);background:rgba(255,255,255,.96);color:#1f2329;',
    'font:600 11.5px/1 var(--em-font,-apple-system,"Microsoft YaHei",sans-serif);letter-spacing:.2px;cursor:grab;',
    'box-shadow:0 2px 8px rgba(0,0,0,.12);z-index:2147483000;display:inline-flex;align-items:center;gap:5px;',
    'justify-content:center;user-select:none;touch-action:none;transition:background .12s,color .12s,border-color .12s,box-shadow .12s}',
    '#em-fab.dragging{cursor:grabbing;transition:none}',
    '#em-fab svg{flex:none;display:block}',
    '#em-fab:hover{color:#141414;border-color:rgba(0,0,0,.28);box-shadow:0 3px 12px rgba(0,0,0,.16)}',
    '#em-fab.on{background:#141414;color:#fff;border-color:#141414}',
    '#em-panel{pointer-events:auto;position:fixed;left:118px;top:64px}',
    '.em-name{font-weight:500;font-size:12px;color:var(--em-fg,#141414);line-height:1.25}',
    '.em-desc{color:var(--em-fg-3,rgba(0,0,0,.48));font-size:10.5px;margin-top:2px;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.em-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:3px;padding:3px;margin-bottom:7px;border-radius:9px;background:#f1f5f9;border:1px solid rgba(15,23,42,.06)}',
    '.em-tab{height:24px;border:none;border-radius:7px;background:transparent;color:#475569;font:600 11px/1 var(--em-font,sans-serif);cursor:pointer;transition:background .12s,color .12s,box-shadow .12s}',
    '.em-tab:hover{color:#0f172a}',
    '.em-tab.on{background:#fff;color:#15803d;box-shadow:0 1px 3px rgba(15,23,42,.08)}',
    '.em-maint-card{padding:8px 9px;border-radius:9px;background:#f8fafc;border:1px solid #e5e7eb;margin-bottom:7px}',
    '.em-maint-lbl{font:600 10.5px/1.2 var(--em-font,sans-serif);color:#475569;margin-bottom:6px;display:flex;align-items:center;justify-content:space-between}',
    '.em-skin-row{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}',
    '.em-skin-btn{height:26px;border-radius:7px;border:1px solid #d1d5db;background:#fff;color:#334155;font:600 11px/1 var(--em-font,sans-serif);cursor:pointer;transition:all .12s}',
    '.em-skin-btn:hover{border-color:#16a34a;color:#15803d}',
    '.em-skin-btn.on{background:#eaf8ee;border-color:#86efac;color:#15803d}',
    '.em-hk-list{display:flex;flex-direction:column;gap:4px;max-height:178px;overflow:auto;padding-right:2px}',
    '.em-hk-row{display:flex;align-items:center;gap:5px;font-size:11px;color:#334155}',
    '.em-hk-lbl{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.em-hk-key{min-width:74px;height:22px;padding:0 7px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font:600 10.5px/1 Consolas,ui-monospace,var(--em-font,sans-serif);cursor:pointer;white-space:nowrap;transition:all .12s}',
    '.em-hk-key:hover{border-color:#16a34a;color:#15803d}',
    '.em-hk-key.off{color:#94a3b8;border-style:dashed;font-weight:500}',
    '.em-hk-key.rec{background:#eaf8ee;border-color:#16a34a;color:#15803d;box-shadow:0 0 0 2px rgba(22,163,74,.18)}',
    '.em-hk-rst{width:20px;height:20px;padding:0;border-radius:5px;border:1px solid transparent;background:transparent;color:#64748b;font:600 11px/1 sans-serif;cursor:pointer;flex:none}',
    '.em-hk-rst:hover{background:#e2e8f0;color:#0f172a}',
    '.em-hk-rst[hidden]{display:none}',
    '.em-hk-link{border:none;background:transparent;color:#15803d;font:600 10px/1 var(--em-font,sans-serif);cursor:pointer;padding:2px 4px;border-radius:4px}',
    '.em-hk-link:hover{background:#dcfce7}',
    '.em-hk-hint{margin-top:5px;font-size:10px;color:#64748b;line-height:1.3}',
    '.em-lab-card{background:#fffbeb;border-color:#fcd34d}',
    '.em-lab-card.on{background:#fef2f2;border-color:#fca5a5}',
    '.em-lab-badge{padding:1px 6px;border-radius:999px;background:#fee2e2;color:#b91c1c;border:1px solid #fecaca;font:600 9.5px/1.35 var(--em-font,sans-serif)}',
    '.em-lab-warn{font-size:10.5px;line-height:1.45;color:#78350f;margin:0 0 7px}',
    '.em-lab-ack{display:flex;align-items:flex-start;gap:6px;padding:6px 7px;border-radius:7px;background:rgba(255,255,255,.78);border:1px solid #fde68a;font-size:10.5px;line-height:1.4;color:#451a03;cursor:pointer;margin-bottom:7px;user-select:none}',
    '.em-lab-ack input{margin:2px 0 0;width:13px;height:13px;flex:none;accent-color:#dc2626;cursor:pointer}',
    '.em-lab-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding-top:5px;border-top:1px dashed rgba(180,83,9,.22)}',
    '.em-lab-meta{min-width:0;flex:1}',
    '.em-lab-name{font:600 11.5px/1.25 var(--em-font,sans-serif);color:#1f2937}',
    '.em-lab-sub{font-size:10px;line-height:1.3;color:#92400e;margin-top:2px}',
    '.em-lab-ctl{display:flex;align-items:center;gap:5px;flex:none}',
    '.em-lab-card .em-sw:disabled{opacity:.42;cursor:not-allowed}',
    '.em-grp{margin:8px 0 2px;padding:1px 0;font:600 10px/1.2 var(--em-font,sans-serif);color:#15803d;letter-spacing:.25px;display:flex;align-items:center;gap:6px}',
    '.em-grp:first-child{margin-top:0}',
    '.em-grp::after{content:"";flex:1;height:1px;background:rgba(22,163,74,.16)}',
    '.em-eng-pill{font:500 10px/1 var(--em-font,sans-serif);padding:3px 7px;border-radius:999px;background:#f1f5f9;color:#64748b;margin-right:4px}',
    '.em-eng-pill.ok{background:#ecfdf5;color:#15803d}',
    '.em-lang-btn{height:20px;padding:0 6px;border-radius:6px;border:1px solid var(--em-line-2,#d0d5dd);background:#f8fafc;color:#334155;font:600 10px/1 var(--em-font,sans-serif);cursor:pointer;margin-right:4px}',
    '.em-lang-btn:hover{border-color:#16a34a;color:#15803d}',
    '.em-guide-btn{height:20px;padding:0 7px;border-radius:6px;border:1px solid #86efac;background:#ecfdf5;color:#15803d;font:600 10px/1 var(--em-font,sans-serif);cursor:pointer;margin-right:4px}',
    '.em-guide-btn:hover{background:#dcfce7;border-color:#16a34a}',
    '.em-onboard-tip{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;margin-bottom:6px;border-radius:8px;background:#f0fdf4;border:1px solid #bbf7d0;font-size:11px;color:#166534;line-height:1.35}',
    '.em-onboard-tip button{border:none;background:#16a34a;color:#fff;border-radius:6px;padding:3px 8px;font:600 10.5px/1.2 var(--em-font,sans-serif);cursor:pointer;flex:none}',
    '.em-onboard-tip .em-ob-x{background:transparent;color:#64748b;padding:2px 4px;font-size:13px}',
    '#em-guide-backdrop{position:fixed;inset:0;background:rgba(15,23,42,.44);z-index:2147483050;display:none;align-items:center;justify-content:center;pointer-events:auto;padding:16px}',
    '#em-guide-backdrop.on{display:flex}',
    '.em-guide-card{width:min(540px,92vw);max-height:84vh;background:#fff;border-radius:14px;border:1px solid #e5e7eb;box-shadow:0 20px 56px rgba(0,0,0,.22);display:flex;flex-direction:column;overflow:hidden;font:400 12.5px/1.5 var(--em-font,"Microsoft YaHei",sans-serif);color:#1f2329}',
    '.em-guide-hd{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid #e5e7eb;background:#fafafa}',
    '.em-guide-hd b{font-size:14px;font-weight:700}',
    '.em-guide-tabs{display:flex;gap:6px;padding:10px 14px 0;flex-wrap:wrap;border-bottom:1px solid #f1f5f9}',
    '.em-gtab{height:28px;padding:0 11px;border-radius:8px 8px 0 0;border:1px solid transparent;border-bottom:2px solid transparent;background:transparent;color:#64748b;font:600 11.5px/1 var(--em-font,sans-serif);cursor:pointer}',
    '.em-gtab:hover{color:#111827}',
    '.em-gtab.on{color:#15803d;border-bottom-color:#16a34a;background:#f0fdf4}',
    '.em-guide-bd{padding:14px 16px;overflow:auto;flex:1 1 auto}',
    '.em-gstep{display:flex;gap:10px;padding:9px 10px;border-radius:9px;background:#f8fafc;border:1px solid #e5e7eb;margin-bottom:8px}',
    '.em-gnum{width:22px;height:22px;border-radius:999px;background:#111827;color:#fff;font:700 11px/22px var(--em-font,sans-serif);text-align:center;flex:none;margin-top:1px}',
    '.em-gstep b{font-size:12.5px;color:#111827;display:block;margin-bottom:2px}',
    '.em-gstep p{margin:0;font-size:11.5px;color:#4b5563;line-height:1.45}',
    '.em-gacts{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;padding-top:10px;border-top:1px solid #f1f5f9}',
    '.em-gacts button{height:28px;padding:0 12px;border-radius:999px;border:1px solid #d1d5db;background:#fff;color:#111827;font:600 11.5px/1 var(--em-font,sans-serif);cursor:pointer}',
    '.em-gacts button:hover{border-color:#16a34a;color:#15803d;background:#f0fdf4}',
    '.em-gacts button.pri{background:#111827;border-color:#111827;color:#fff}',
    '.em-gacts button.pri:hover{background:#1f2937;color:#fff}',
    '.em-gkv{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:8px}',
    '.em-gkv div{padding:7px 8px;border-radius:8px;background:#f8fafc;border:1px solid #e5e7eb;font-size:11px;color:#4b5563}',
    '.em-gkv b{display:block;color:#111827;font-size:11.5px;margin-bottom:2px}',
    '#em-panel .em-row{display:flex;align-items:center;gap:6px;margin:0;padding:4.5px 0;border-top:1px solid var(--em-line,rgba(0,0,0,.05))}',
    '#em-panel .em-grp + .em-row{border-top:0}',
    '.em-row>div:first-child{flex:1;min-width:0}',
    '.em-act{height:22px;padding:0 8px;border-radius:999px;border:1px solid var(--em-line-2,#d0d5dd);background:#fff;color:var(--em-fg,#141414);font:500 10.5px/1 var(--em-font,sans-serif);cursor:pointer;flex:none}',
    '.em-act:hover{border-color:#16a34a;color:#15803d}',
    '.em-act[hidden]{display:none}',
    '.em-env{margin-top:8px;padding:6px 8px;border-radius:8px;background:var(--em-bg-2,#f7f8f9);',
    'border:1px solid var(--em-line,rgba(0,0,0,.08));font:10.5px/1.6 Consolas,ui-monospace,monospace;',
    'color:var(--em-fg-2,rgba(0,0,0,.62));word-break:break-all}',
    '.em-env b{color:var(--em-fg,#141414);font-weight:600}',
    '.em-env .bad{color:#c0392b}',
    '.em-log{margin-top:10px;max-height:150px;overflow:auto;background:var(--em-bg-2,#f7f8f9);',
    'border:1px solid var(--em-line,rgba(0,0,0,.08));border-radius:8px;padding:5px 7px;',
    'font:10.5px/1.5 Consolas,ui-monospace,monospace}',
    '.em-log div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--em-fg-3,rgba(0,0,0,.4))}',
    '.em-log .out{color:#1a7f3d}.em-log .in{color:#1d4ed8}',
    '#em-toast{position:fixed;left:50%;bottom:64px;transform:translateX(-50%) translateY(6px);',
    'background:#141414;color:#fff;padding:8px 14px;border-radius:10px;font:500 12px/1.4 var(--em-font,sans-serif);',
    'opacity:0;transition:opacity .18s,transform .18s;z-index:2147483000;pointer-events:none;',
    'box-shadow:0 8px 24px rgba(0,0,0,.22);max-width:60vw;text-align:center}',
    '#em-toast.on{opacity:1;transform:translateX(-50%) translateY(0)}',
  ].join('');

  function ensureHost() {
    if (disposed) return host;
    if (host.root && document.documentElement.contains(host.root)) return host;
    if (!document.body) return host;
    safe(function () {
      var existing = document.getElementById('em-plugin-host');
      if (existing) existing.remove();
      var root = document.createElement('div');
      root.id = 'em-plugin-host';
      root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000';
      var shadow = root.attachShadow({ mode: 'open' });
      shadow.innerHTML = '<style>' + CSS + '</style><div id="em-toast"></div>';
      document.body.appendChild(root);
      host.root = root;
      host.shadow = shadow;
      mountUI();
      bindPanelUI();
    });
    return host;
  }

  var FAB_POS_KEY = 'em_fab_pos_v1';
  function applyFabPos(fab) {
    if (!fab || fab.classList.contains('dragging')) return;
    var saved = safe(function () { return JSON.parse(localStorage.getItem(FAB_POS_KEY) || 'null'); }, null);
    if (saved && typeof saved.x === 'number' && typeof saved.y === 'number' && isFinite(saved.x) && isFinite(saved.y)) {
      var r = fab.getBoundingClientRect();
      var w = r.width || 62, h = r.height || 28;
      var x = Math.max(8, Math.min(Math.max(8, window.innerWidth - w - 8), Math.round(saved.x)));
      var y = Math.max(8, Math.min(Math.max(8, window.innerHeight - h - 8), Math.round(saved.y)));
      fab.style.left = x + 'px';
      fab.style.top = y + 'px';
      fab.style.bottom = 'auto';
      fab.style.right = 'auto';
    } else {
      fab.style.left = '74px';
      fab.style.top = 'auto';
      fab.style.bottom = '24px';
      fab.style.right = 'auto';
    }
  }
  function resetFabPos() {
    safe(function () { localStorage.removeItem(FAB_POS_KEY); });
    applyFabPos(host.shadow && host.shadow.querySelector('#em-fab'));
  }

  function mountUI() {
    var s = host.shadow;
    var fab = document.createElement('div');
    fab.id = 'em-fab';
    fab.setAttribute('role', 'button');
    fab.setAttribute('aria-label', '插件开关总控台');
    fab.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h5m4 0h7M4 12h10m4 0h2M4 18h3m4 0h9"/><path d="M9 4v4m5 2v4m-7 2v4"/></svg><span>插件</span>';
    fab.title = '插件总控台 (Ctrl+Shift+P) · 可拖动，双击归位，右键切换安可/E宝小助手';
    fab.style.pointerEvents = 'auto';
    fab.addEventListener('contextmenu', function (ev) {
      if (window.__EM_MASCOT && typeof window.__EM_MASCOT.setSkin === 'function' && isEnabled('mascot-buddy')) {
        ev.preventDefault();
        ev.stopPropagation();
        window.__EM_MASCOT.setSkin('anko');
        toast(t('已切回安可小助手（右键安可可随时换回极简按钮）', 'Switched back to Anko buddy (right-click to switch back)'));
      }
    });
    var dragState = null;
    fab.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return;
      var rect = fab.getBoundingClientRect();
      dragState = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, ox: rect.left, oy: rect.top, moved: false };
      safe(function () { fab.setPointerCapture(ev.pointerId); });
    });
    fab.addEventListener('pointermove', function (ev) {
      if (!dragState || ev.pointerId !== dragState.id) return;
      var dx = ev.clientX - dragState.sx, dy = ev.clientY - dragState.sy;
      if (!dragState.moved && dx * dx + dy * dy < 16) return;
      dragState.moved = true;
      fab.classList.add('dragging');
      var r = fab.getBoundingClientRect();
      var x = Math.max(8, Math.min(Math.max(8, window.innerWidth - r.width - 8), Math.round(dragState.ox + dx)));
      var y = Math.max(8, Math.min(Math.max(8, window.innerHeight - r.height - 8), Math.round(dragState.oy + dy)));
      fab.style.left = x + 'px';
      fab.style.top = y + 'px';
      fab.style.bottom = 'auto';
      fab.style.right = 'auto';
    });
    function finishFabDrag(ev) {
      if (!dragState || (ev && ev.pointerId !== dragState.id)) return;
      var moved = dragState.moved;
      safe(function () { if (fab.hasPointerCapture(dragState.id)) fab.releasePointerCapture(dragState.id); });
      dragState = null;
      fab.classList.remove('dragging');
      if (moved) {
        var r = fab.getBoundingClientRect();
        safe(function () { localStorage.setItem(FAB_POS_KEY, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top) })); });
      } else {
        togglePanel();
      }
    }
    fab.addEventListener('pointerup', finishFabDrag);
    fab.addEventListener('pointercancel', finishFabDrag);
    fab.addEventListener('dblclick', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      resetFabPos();
      toast('插件入口已归位');
    });
    s.appendChild(fab);
    applyFabPos(fab);

    var panel = document.createElement('div');
    panel.id = 'em-panel';
    panel.className = 'em-panel';
    panel.style.display = 'none';
    panel.innerHTML =
      '<div class="em-hd"><b id="em-hd-title">插件总控台</b><span class="sp"></span>' +
      '<span class="em-eng-pill" id="em-eng-pill" title="本地 GPU/PS 桥接状态">检测中…</span>' +
      '<button type="button" class="em-guide-btn" id="em-guide-btn" title="按场景一步步教你怎么用这些插件">指南</button>' +
      '<button type="button" class="em-lang-btn" id="em-lang-btn" title="Switch Chinese / English">EN</button>' +
      '<button type="button" class="em-dock-btn" id="em-console-dock" aria-label="停靠或拆出浮窗" title="拆出为浮窗（或拖动标题栏脱离侧边栏）"></button>' +
      '<button type="button" class="em-close" aria-label="关闭">×</button></div>' +
      '<div class="em-bd">' +
      '<div class="em-onboard-tip" id="em-onboard-tip" hidden><span>第一次用？30 秒看懂浮雕、对齐、快照怎么配合用</span>' +
      '<button type="button" id="em-ob-open">看指南</button><button type="button" class="em-ob-x" id="em-ob-dismiss" title="不再提示">×</button></div>' +
      '<div class="em-tabs" id="em-console-tabs" role="tablist">' +
      '<button type="button" class="em-tab on" data-ctab="core" role="tab">常用</button>' +
      '<button type="button" class="em-tab" data-ctab="all" role="tab">全部</button>' +
      '<button type="button" class="em-tab" data-ctab="maint" role="tab">维护</button>' +
      '</div>' +
      '<div id="em-pane-list">' +
      '<div id="em-rows"></div>' +
      '<div class="em-btn-row" style="display:flex;gap:6px;margin-top:8px">' +
      '<button type="button" class="em-btn em-btn-pri" id="em-refresh-ui" style="flex:1" title="热重载最新插件代码并刷新界面布局，不刷新画布 (Alt+Shift+R)">↻ 刷新界面</button>' +
      '<button type="button" class="em-btn" id="em-unlock-stuck" style="flex:1" title="官方 HD/去背 或本地 AI 卡死导致图片不能删改时，一键解锁图层">解除卡死</button>' +
      '</div></div>' +
      '<div id="em-pane-maint" hidden>' +
      '<div class="em-maint-card">' +
      '<div class="em-maint-lbl"><span id="em-skin-lbl">悬浮入口外观（首页 / 浮雕页）</span></div>' +
      '<div class="em-skin-row">' +
      '<button type="button" class="em-skin-btn" data-mskin="anko">安可Q版</button>' +
      '<button type="button" class="em-skin-btn" data-mskin="anko-live2d">安可Live2D</button>' +
      '<button type="button" class="em-skin-btn" data-mskin="anko-ssr">安可立绘</button>' +
      '<button type="button" class="em-skin-btn" data-mskin="ebo">E宝</button>' +
      '<button type="button" class="em-skin-btn" data-mskin="pill">极简</button>' +
      '</div></div>' +
      '<div class="em-maint-card">' +
      '<div class="em-maint-lbl"><span id="em-hk-lbl">自定义快捷键</span>' +
      '<button type="button" class="em-hk-link" id="em-hk-reset-all">恢复默认</button></div>' +
      '<div class="em-hk-list" id="em-hk-list"></div>' +
      '<div class="em-hk-hint" id="em-hk-hint">点击按键录入组合 · Backspace 禁用 · Esc 取消</div>' +
      '</div>' +
      '<div class="em-maint-card">' +
      '<div class="em-maint-lbl"><span id="em-maint-tools-lbl">排查与窗口维护</span></div>' +
      '<div class="em-btn-row" style="display:flex;gap:6px">' +
      '<button type="button" class="em-btn" id="em-reset" style="flex:1">重置位置</button>' +
      '<button type="button" class="em-btn" id="em-clean-mode" style="flex:1" title="一键临时暂停全部插件对照官方原版，排查是否由插件引起问题">纯净化对照</button>' +
      '</div>' +
      '<div class="em-btn-row" style="display:flex;gap:6px;margin-top:5px">' +
      '<button type="button" class="em-btn" id="em-flow-toggle" style="flex:1" title="开关画布底栏左侧的上下文随手流程条（选图或拍快照后一步直达常用插件）">随手流程条：开</button>' +
      '<button type="button" class="em-btn" id="em-copy-diag" style="flex:1" title="复制脱敏环境体检报告（不含设备序列号和隐私路径），便于反馈排错">复制诊断报告</button>' +
      '</div></div>' +
      '<div class="em-maint-card em-lab-card" id="em-lab-card" hidden>' +
      '<div class="em-maint-lbl"><span id="em-lab-title">🧪 实验室 · 实验性 3D 浮雕</span><span class="em-lab-badge" id="em-lab-badge">Beta · 需确认</span></div>' +
      '<div class="em-lab-warn" id="em-lab-warn">3D 浮雕生成与高度精修属于实验性功能：高厚度浮雕或陡崖区域若未核对 3D 预览、激光测高或基材起翘，可能引发层纹、起泡、耗材浪费或喷头刮蹭风险。默认关闭，需确认风险后由用户自行开启（详见 DISCLAIMER.md）。</div>' +
      '<label class="em-lab-ack"><input type="checkbox" id="em-lab-relief-ack"><span id="em-lab-relief-ack-txt">我已知晓实验性浮雕风险与免责声明，打印前会核对 3D 预览与高度并自负使用风险</span></label>' +
      '<div class="em-lab-row" id="em-lab-cf-row" hidden>' +
      '<div class="em-lab-meta"><div class="em-lab-name" id="em-lab-cf-name">本地 RTX 3D 浮雕工坊</div><div class="em-lab-sub" id="em-lab-cf-sub">需先勾选上方风险确认</div></div>' +
      '<div class="em-lab-ctl">' +
      '<button type="button" class="em-act" id="em-lab-cf-open" hidden>打开</button>' +
      '<button type="button" class="em-sw" id="em-lab-cf-sw" role="switch" aria-checked="false" aria-label="本地 RTX 3D 浮雕工坊" disabled><i></i></button>' +
      '</div></div>' +
      '<div class="em-lab-row" id="em-lab-mh-row" hidden>' +
      '<div class="em-lab-meta"><div class="em-lab-name" id="em-lab-mh-name">浮雕高度精修</div><div class="em-lab-sub" id="em-lab-mh-sub">需先勾选上方风险确认</div></div>' +
      '<div class="em-lab-ctl">' +
      '<button type="button" class="em-sw" id="em-lab-mh-sw" role="switch" aria-checked="false" aria-label="浮雕高度精修" disabled><i></i></button>' +
      '</div></div></div>' +
      '<details class="em-adv" id="em-diag"><summary id="em-diag-sum">高级诊断</summary>' +
      '<div class="em-env" id="em-env"></div><div class="em-log" id="em-log"></div>' +
      '</details></div></div>';
    s.appendChild(panel);
    var guideBackdrop = document.createElement('div');
    guideBackdrop.id = 'em-guide-backdrop';
    guideBackdrop.innerHTML =
      '<div class="em-guide-card" role="dialog" aria-label="插件新手引导">' +
      '<div class="em-guide-hd"><b>eufyMake 插件快速上手指南</b><button type="button" class="em-close" id="em-guide-close" aria-label="关闭">×</button></div>' +
      '<div class="em-guide-tabs" id="em-guide-tabs"></div>' +
      '<div class="em-guide-bd" id="em-guide-bd"></div></div>';
    s.appendChild(guideBackdrop);
    host.guide = guideBackdrop;
    host.panel = panel;
    host.rows = panel.querySelector('#em-rows');
    host.diag = panel.querySelector('#em-diag');
    host.log = panel.querySelector('#em-log');
    host.log.__lastSeq = 0;
    var obTip = panel.querySelector('#em-onboard-tip');
    var seenOb = safe(function () { return localStorage.getItem('em_guide_seen_v1') === '1'; }, false);
    if (obTip && !seenOb) obTip.hidden = false;
    function dismissOb() {
      safe(function () { localStorage.setItem('em_guide_seen_v1', '1'); });
      if (obTip) obTip.hidden = true;
    }
    panel.querySelector('#em-guide-btn').addEventListener('click', function () { dismissOb(); openGuide('start'); });
    if (panel.querySelector('#em-ob-open')) panel.querySelector('#em-ob-open').addEventListener('click', function () { dismissOb(); openGuide('start'); });
    if (panel.querySelector('#em-ob-dismiss')) panel.querySelector('#em-ob-dismiss').addEventListener('click', dismissOb);
    guideBackdrop.addEventListener('click', function (ev) { if (ev.target === guideBackdrop) closeGuide(); });
    guideBackdrop.querySelector('#em-guide-close').addEventListener('click', closeGuide);
    panel.querySelector('.em-close').addEventListener('click', function () { togglePanel(false); });
    var consoleDockBtn = panel.querySelector('#em-console-dock');
    if (consoleDockBtn) {
      consoleDockBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        setConsoleDocked(!consolePreferDocked, true);
      });
    }
    panel.querySelector('#em-lang-btn').addEventListener('click', function () {
      setLang(getLang() === 'en' ? 'zh' : 'en');
    });
    panel.querySelector('#em-refresh-ui').addEventListener('click', function () {
      refreshUI();
    });
    panel.querySelector('#em-unlock-stuck').addEventListener('click', function () {
      if (IS_WEB_EXT) {
        toast(t('网页版仅需刷新页面即可恢复画布', 'Refresh page to recover web canvas'));
        return;
      }
      if (window.__EM_ENHANCE && typeof window.__EM_ENHANCE.forceCancelAndUnlock === 'function') {
        window.__EM_ENHANCE.forceCancelAndUnlock();
      } else {
        if (CAP.loopback) fetch(getBridgeBase() + '/v1/vision/abort', { method: 'POST' }).catch(function () {});
        var c5 = window.EM505 || window.__EM505__;
        var mc = c5 && c5.find && c5.find.fabric && c5.find.fabric();
        var n = 0;
        if (mc && mc.getObjects) {
          mc.getObjects().forEach(function (o) {
            if (!o || o.id === 'workspace' || /^workspace\d+-|^contour_/i.test(o.id || '')) return;
            if (o.upscalerLoading || o._upscalerLoading || o.rbLoading || o._isLoading || o.isCropping) {
              o.set({ upscalerLoading: false, _upscalerLoading: false, rbLoading: false, _isLoading: false, isCropping: false, selectable: true, evented: true });
              if (o.setCoords) o.setCoords();
              n++;
            }
          });
          mc.requestRenderAll();
        }
        toast(n ? ('已强制解锁 ' + n + ' 个卡死图层') : '已中止后台任务并检查画布状态');
      }
    });
    panel.querySelector('#em-reset').addEventListener('click', function () {
      if (window.EMUI && typeof window.EMUI.resetLayout === 'function') {
        window.EMUI.resetLayout();
        toast('窗口位置已重置');
      }
    });
    var cleanBtn = panel.querySelector('#em-clean-mode');
    if (cleanBtn) {
      cleanBtn.addEventListener('click', function () {
        if (window.__EM_CLEAN_SAVED__) {
          var prev = window.__EM_CLEAN_SAVED__;
          window.__EM_CLEAN_SAVED__ = null;
          Object.keys(prev).forEach(function (id) { if (prev[id]) setEnabled(id, true); });
          cleanBtn.textContent = t('纯净化对照', 'Clean Compare');
          toast(t('已恢复之前启用的全部插件', 'Restored all plugins'));
        } else {
          var snap = {};
          state.plugins.forEach(function (p) {
            if (!p) return;
            snap[p.id] = isEnabled(p.id);
            if (snap[p.id]) setEnabled(p.id, false);
          });
          window.__EM_CLEAN_SAVED__ = snap;
          cleanBtn.textContent = t('恢复插件', 'Restore Plugins');
          toast(t('已临时停用全部插件，可与官方原版对比；再点恢复', 'All plugins paused for clean comparison'));
        }
      });
    }
    var flowToggleBtn = panel.querySelector('#em-flow-toggle');
    function syncFlowToggleBtn() {
      if (!flowToggleBtn) return;
      var off = safe(function () { return localStorage.getItem('em_flow_bar_off_v1') === '1'; }, false);
      flowToggleBtn.textContent = off ? t('随手流程条：关', 'Flow Bar: Off') : t('随手流程条：开', 'Flow Bar: On');
    }
    if (flowToggleBtn) {
      flowToggleBtn.addEventListener('click', function () {
        var c5 = window.EM505 || window.__EM505__;
        var off = safe(function () { return localStorage.getItem('em_flow_bar_off_v1') === '1'; }, false);
        var nextOn = off;
        if (c5 && c5.flowBar && typeof c5.flowBar.setEnabled === 'function') {
          c5.flowBar.setEnabled(nextOn);
        } else {
          safe(function () { if (nextOn) localStorage.removeItem('em_flow_bar_off_v1'); else localStorage.setItem('em_flow_bar_off_v1', '1'); });
        }
        syncFlowToggleBtn();
        toast(nextOn ? t('已开启画布随手流程条', 'Contextual Flow Bar enabled') : t('已隐藏画布随手流程条', 'Contextual Flow Bar hidden'), 1800);
      });
    }
    var diagCopyBtn = panel.querySelector('#em-copy-diag');
    if (diagCopyBtn) {
      diagCopyBtn.addEventListener('click', function () {
        var errs = window.__emPluginErrors || {};
        var report = {
          craftKitRuntime: VERSION,
          bundle: window.__EM_BUNDLE_V || 'unknown',
          page: pageName(),
          viewport: window.innerWidth + 'x' + window.innerHeight + '@' + (window.devicePixelRatio || 1).toFixed(2),
          platform: navigator.platform || '',
          plugins: state.plugins.map(function (p) { return p.id + ':' + (isEnabled(p.id) ? 'on' : 'off'); }),
          errors: errs,
        };
        var txt = JSON.stringify(report, null, 2);
        var done = function () { toast(t('已复制脱敏诊断报告（不含设备号与路径）', 'Sanitized diagnostics copied')); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(done).catch(function () { window.prompt('诊断报告（Ctrl+C 复制）：', txt); });
        } else {
          window.prompt('诊断报告（Ctrl+C 复制）：', txt);
        }
      });
    }
    host.diag.addEventListener('toggle', syncDiagnostics);
    panel.querySelectorAll('[data-ctab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        activeConsoleTab = btn.getAttribute('data-ctab') || 'core';
        syncConsoleTabs();
        renderPanel();
        if (activeConsoleTab === 'maint') {
          syncSkinButtons();
          renderHotkeyRows();
          syncLabCard();
          if (typeof syncFlowToggleBtn === 'function') syncFlowToggleBtn();
          if (host.diag && host.diag.open) syncDiagnostics();
        } else {
          cancelHotkeyRecord();
        }
        if (host.drag) host.drag.clamp();
      });
    });
    var labAckEl = panel.querySelector('#em-lab-relief-ack');
    var labCfSwEl = panel.querySelector('#em-lab-cf-sw');
    var labCfOpenEl = panel.querySelector('#em-lab-cf-open');
    var labMhSwEl = panel.querySelector('#em-lab-mh-sw');
    if (labAckEl) {
      labAckEl.addEventListener('change', function () {
        var checked = !!labAckEl.checked;
        setLabReliefAcked(checked);
        if (!checked) {
          var closedAny = false;
          Object.keys(LAB_PLUGIN_IDS).forEach(function (lid) {
            if (isEnabled(lid)) {
              setEnabled(lid, false);
              closedAny = true;
            }
          });
          syncLabCard();
          if (closedAny) {
            toast(t('已撤销风险确认，实验性 3D 浮雕功能已立即关闭', 'Risk acknowledgment revoked — experimental 3D relief plugins disabled'), 2400);
          }
        } else {
          syncLabCard();
          toast(t('风险已确认，现在可按需手动开启下方浮雕开关', 'Risk acknowledged — you may now toggle 3D relief plugins below'), 2200);
        }
      });
    }
    if (labCfSwEl) {
      labCfSwEl.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (!isLabReliefAcked()) {
          toast(t('请先勾选上方实验性浮雕风险与免责声明确认框', 'Please tick the 3D relief risk acknowledgment box first'), 2200);
          return;
        }
        var nextOn = !isEnabled('craft-forge');
        if (setEnabled('craft-forge', nextOn)) {
          toast(nextOn
            ? t('本地 RTX 3D 浮雕工坊已启用（左侧栏已出现「浮雕」入口）', '3D Relief Forge enabled (now visible on left rail)')
            : t('本地 RTX 3D 浮雕工坊已关闭', '3D Relief Forge disabled'), 2200);
        }
      });
    }
    if (labCfOpenEl) {
      labCfOpenEl.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (!isLabReliefAcked() || !isEnabled('craft-forge')) return;
        if (window.__EM_CRAFT_FORGE && typeof window.__EM_CRAFT_FORGE.open === 'function') safe(function () { window.__EM_CRAFT_FORGE.open(); });
      });
    }
    if (labMhSwEl) {
      labMhSwEl.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (!isLabReliefAcked()) {
          toast(t('请先勾选上方实验性浮雕风险与免责声明确认框', 'Please tick the 3D relief risk acknowledgment box first'), 2200);
          return;
        }
        var nextOn = !isEnabled('magic-height');
        if (setEnabled('magic-height', nextOn)) {
          toast(nextOn
            ? t('浮雕高度精修已启用（进入原生高度图编辑页自动加载）', 'Relief Sculptor enabled (activates inside native heightmap editor)')
            : t('浮雕高度精修已关闭（恢复原生高度图编辑页）', 'Relief Sculptor disabled (restores native heightmap editor)'), 2200);
        }
      });
    }
    panel.querySelectorAll('[data-mskin]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var sk = btn.getAttribute('data-mskin') || 'anko';
        if (!isEnabled('mascot-buddy')) setEnabled('mascot-buddy', true);
        if (window.__EM_MASCOT && typeof window.__EM_MASCOT.setSkin === 'function') {
          window.__EM_MASCOT.setSkin(sk);
          syncGate();
          syncSkinButtons();
          var names = { anko: t('安可Q版', 'Anko Chibi'), 'anko-live2d': t('安可·Live2D', 'Anko Live2D'), 'anko-ssr': t('安可·立绘', 'Anko SSR'), ebo: t('E宝', 'E-Bo'), pill: t('极简按钮', 'Minimal Pill') };
          toast(t('悬浮入口已切换为：', 'Floating entry: ') + (names[sk] || sk), 1800);
        }
      });
    });
    var hkResetAll = panel.querySelector('#em-hk-reset-all');
    if (hkResetAll) {
      hkResetAll.addEventListener('click', function () {
        cancelHotkeyRecord();
        hotkeys.resetAll();
        toast(t('已恢复全部默认快捷键', 'All hotkeys reset to defaults'), 1600);
      });
    }
    applyConsoleChromeLang();
    syncConsoleTabs();
    renderPanel();
    renderHotkeyRows();
    syncLabCard();
  }

  var GUIDE_TABS = [
    {
      id: 'start', title: '30秒看懂入口',
      steps: [
        { t: '画布「随手流程条」= 按当前状态主动递工具', p: '拍完/载入快照自动亮出「精准对齐 / 居中对齐 / 沿边拉平 / 半透」；选中普通图层自动给出「实边去杂 / 切背景 / 对齐」；打开任意插件面板时自动隐身绝不挡图。' },
        { t: '左侧竖排条自动适配精简版 / GPU 专业版', p: '普通电脑（Lite 版）自动隐藏需独显的插件按钮，零滚动一屏看完；接通本地 RTX 桥后自动显出「浮雕 / 超清」；所有面板统一停靠在同一左侧抽屉。' },
        { t: '首页直接刷海外作品 + 内嵌官方光栅卡工坊', p: '在 Studio 首页「工具」第一张卡或 2D 左侧栏底部可直接在 Studio 内打开官方光栅工坊（支持导出画布图与一键导入最新成品）；「探索为你推荐」旁可切美/欧区。' },
      ],
      shortcuts: [
        { k: 'Ctrl + Shift + P', v: '随时呼出/收起插件总控台' },
        { k: 'Alt + H', v: '专注大画布（保留可开合插件侧边栏）' },
        { k: 'Alt + Shift + R', v: '热更刷新插件 UI（不动画布）' },
      ],
      acts: [
        { label: '试一下专注大画布', pri: true, run: function () { runGuideAction('perf-focus'); } },
        { label: '切一下画布背景', run: function () { runGuideAction('canvas-bg'); } },
      ],
    },
    {
      id: 'relief', title: '做高清 3D 浮雕',
      steps: [
        { t: '第 1 步 · 先在「总控台 → 维护 → 实验室」确认风险并开启', p: '3D 浮雕工坊与浮雕高度精修默认关闭；请在总控台「维护」分页阅读风险提示并勾选确认后，按需开启对应开关。' },
        { t: '第 2 步 · 先用「超清」洗图去纹（可选 Pro）', p: 'AI 生成图或模糊图先选中，点左侧「超清」去噪、消锯齿并保护文字不扭曲。' },
        { t: '第 3 步 · 点「浮雕」直通自定义纹理（0 积分）', p: '选中干净背景/人物图点左侧「浮雕」，选厚度（1.5~5.0mm）点「一键生成」，纯几何高度图绝不改动原图色彩（日常立牌建议 60~140mm，图越大越显平）。' },
        { t: '第 4 步 · 高度图精修与 3D 实印平滑预览', p: '在自定义纹理编辑页可切「实印平滑」消除假阶梯视觉焦虑，并支持魔棒分层精修局部高度。（高危实验项目「叠色立体微切片」将作为后续大版本更新发布，本版暂未包含。）' },
      ],
      acts: [
        { label: '打开本地 AI 超清', run: function () { runGuideAction('img-enhance'); } },
        { label: '打开 RTX 浮雕工坊', pri: true, run: function () { runGuideAction('craft-forge'); } },
      ],
    },
    {
      id: 'align', title: '精准贴合 & 停印续打',
      steps: [
        { t: '第 1 步 · 锚点磁吸或自动居中/沿边到位', p: '把图粗拖到材料上：透明/异形件直接拖①②锚点磁吸角边；纯色/白纸/双色件可切「自动对齐」点「居中对齐 / 沿边拉平」，已有印品可用「二次套印」。' },
        { t: '第 2 步 · 空心锚环磁吸 + 0.01mm 实时体检卡', p: '拖 1/2 号空心锚环自动吸附材料直边并校准平行；松手自动报 0.01mm 距差与 0.01° 倾角，点胶囊一键拉平或贴边；点「圆镜」或右键画布可出盯梢圆镜。' },
        { t: '第 3 步 · 无损微出血 & 停印快照救场（防撞头保护）', p: '点「−内缩 / +外扩」按 0.02~1.0mm 无损整体缩放不改原图像素；停印后点「快照」一键救回（跨任务载入自带激光测高防撞喷头确认）。' },
      ],
      acts: [
        { label: '打开精准对齐', pri: true, run: function () { runGuideAction('snap-align'); } },
        { label: '打开快照复用', run: function () { runGuideAction('snapshot-vault'); } },
      ],
    },
    {
      id: 'daily', title: '修图 / PSD / 排错',
      steps: [
        { t: '无损导入多层 PSD', p: '点左侧「分层」，自动保留图层位置、透明度、剪贴蒙版与描边/投影等图层效果。' },
        { t: '白图导入消失看不见？点「背景」', p: '单击左侧「背景」直接在「纯白 → PS 棋盘 → 深灰 → 纯黑 → 绿幕绿 → 桃粉色」间循环切换（右键开 8 色板）；仅用于预览，打印与导出时自动还原纯白。' },
        { t: '官方抠图/超清转圈卡死图层不能删？', p: '打开总控台点底部「解除卡死」，立即中止卡住任务并恢复图层可选可删。' },
      ],
      acts: [
        { label: '打开 PSD 分层导入', pri: true, run: function () { runGuideAction('psd-layers-import'); } },
        { label: '打开高清导出', run: function () { runGuideAction('hd-export'); } },
      ],
    },
  ];
  var activeGuideTab = 'start';
  function runGuideAction(id) {
    var pg = pageName();
    if (pg !== 'editor2d' && pg !== '2dStudio') {
      toast('请先打开或新建一个 2D 设计画布即可使用该功能', 2400);
      return;
    }
    closeGuide();
    if (host.open) togglePanel(false);
    if (id === 'perf-focus' && window.__EM_PF) { window.__EM_PF.setFocusMode(!(window.__EM_PF.state && window.__EM_PF.state.focusOn)); return; }
    if (id === 'canvas-bg' && window.__EM_CANVAS_BG) { window.__EM_CANVAS_BG.cycleMode(); return; }
    if (id === 'craft-forge') {
      if (!isLabReliefAcked() || !isEnabled('craft-forge')) {
        openLabsTab();
        toast(t('「3D 浮雕工坊」默认关闭，请先在「维护 → 实验室」确认风险并手动开启', 'Unlock & enable 3D Relief Forge in Tools → Labs first'), 2600);
        return;
      }
      if (window.__EM_CRAFT_FORGE) window.__EM_CRAFT_FORGE.open();
      return;
    }
    if (id === 'img-enhance' && (window.__EM_ENHANCE || api.enhance)) { (window.__EM_ENHANCE || api.enhance).open(); return; }
    if (id === 'snap-align' && (window.__EM_SNAP || api.snap)) { (window.__EM_SNAP || api.snap).open(); return; }
    if (id === 'snapshot-vault' && window.__EM_SNAP_VAULT) { window.__EM_SNAP_VAULT.open(); return; }
    if (id === 'psd-layers-import' && window.__EM_PSD__) { window.__EM_PSD__.open(); return; }
    if (id === 'hd-export' && api.hdexport) { api.hdexport.open(); return; }
    toast('该插件尚未启用，可在总控台开启后再试');
  }
  function renderGuide() {
    if (!host.guide) return;
    var tabsEl = host.guide.querySelector('#em-guide-tabs');
    var bdEl = host.guide.querySelector('#em-guide-bd');
    if (!tabsEl || !bdEl) return;
    var cur = GUIDE_TABS.filter(function (x) { return x.id === activeGuideTab; })[0] || GUIDE_TABS[0];
    tabsEl.textContent = '';
    GUIDE_TABS.forEach(function (tab) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'em-gtab' + (tab.id === cur.id ? ' on' : '');
      b.textContent = tab.title;
      b.onclick = function () { activeGuideTab = tab.id; renderGuide(); };
      tabsEl.appendChild(b);
    });
    bdEl.textContent = '';
    cur.steps.forEach(function (st, i) {
      var box = document.createElement('div');
      box.className = 'em-gstep';
      box.innerHTML = '<div class="em-gnum">' + (i + 1) + '</div><div><b>' + esc(st.t) + '</b><p>' + esc(st.p) + '</p></div>';
      bdEl.appendChild(box);
    });
    if (cur.shortcuts && cur.shortcuts.length) {
      var kv = document.createElement('div');
      kv.className = 'em-gkv';
      kv.innerHTML = cur.shortcuts.map(function (s) {
        return '<div><b>' + esc(s.k) + '</b>' + esc(s.v) + '</div>';
      }).join('');
      bdEl.appendChild(kv);
    }
    if (cur.acts && cur.acts.length) {
      var row = document.createElement('div');
      row.className = 'em-gacts';
      cur.acts.forEach(function (a) {
        var b = document.createElement('button');
        b.type = 'button';
        if (a.pri) b.className = 'pri';
        b.textContent = a.label;
        b.onclick = a.run;
        row.appendChild(b);
      });
      bdEl.appendChild(row);
    }
  }
  function openGuide(tabId) {
    ensureHost();
    if (!host.guide) return;
    if (tabId) activeGuideTab = tabId;
    renderGuide();
    host.guide.classList.add('on');
  }
  function closeGuide() {
    if (host.guide) host.guide.classList.remove('on');
  }

  var activeConsoleTab = 'core';
  function syncConsoleTabs() {
    if (!host.panel) return;
    host.panel.querySelectorAll('[data-ctab]').forEach(function (b) {
      var id = b.getAttribute('data-ctab');
      b.classList.toggle('on', id === activeConsoleTab);
      b.setAttribute('aria-selected', String(id === activeConsoleTab));
    });
    var listPane = host.panel.querySelector('#em-pane-list');
    var maintPane = host.panel.querySelector('#em-pane-maint');
    if (listPane) listPane.hidden = (activeConsoleTab === 'maint');
    if (maintPane) maintPane.hidden = (activeConsoleTab !== 'maint');
  }
  function syncSkinButtons() {
    if (!host.panel) return;
    var cur = (window.__EM_MASCOT && window.__EM_MASCOT.state && window.__EM_MASCOT.state.skin) || 'anko';
    if (!isEnabled('mascot-buddy')) cur = 'pill';
    host.panel.querySelectorAll('[data-mskin]').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-mskin') === cur);
    });
  }
  function syncLabCard() {
    if (!host.panel) return;
    var card = host.panel.querySelector('#em-lab-card');
    if (!card) return;
    var hasCf = state.plugins.some(function (p) { return p && p.id === 'craft-forge'; });
    var hasMh = state.plugins.some(function (p) { return p && p.id === 'magic-height'; });
    card.hidden = !(hasCf || hasMh);
    if (!hasCf && !hasMh) return;
    var acked = isLabReliefAcked();
    var cfOn = hasCf && acked && isEnabled('craft-forge');
    var mhOn = hasMh && acked && isEnabled('magic-height');
    card.classList.toggle('on', cfOn || mhOn);
    var ackEl = host.panel.querySelector('#em-lab-relief-ack');
    if (ackEl) ackEl.checked = acked;

    var cfRow = host.panel.querySelector('#em-lab-cf-row');
    if (cfRow) {
      cfRow.hidden = !hasCf;
      var cfSw = host.panel.querySelector('#em-lab-cf-sw');
      if (cfSw) { cfSw.disabled = !acked; cfSw.classList.toggle('on', cfOn); cfSw.setAttribute('aria-checked', String(cfOn)); }
      var cfOpen = host.panel.querySelector('#em-lab-cf-open');
      if (cfOpen) { cfOpen.hidden = !cfOn; cfOpen.textContent = t('打开', 'Open'); }
      var cfSub = host.panel.querySelector('#em-lab-cf-sub');
      if (cfSub) {
        if (!acked) cfSub.textContent = t('需先勾选上方风险确认（默认关闭 · 需 Pro 独显桥）', 'Tick risk acknowledgment first (OFF by default · needs Pro GPU)');
        else if (cfOn) cfSub.textContent = t('已开启 · 左侧栏已出现「浮雕」入口，打印前请核对 3D 预览', 'Enabled · visible on left rail — check 3D preview before printing');
        else cfSub.textContent = t('已确认风险 · 打开开关即可启用 3D 浮雕工坊', 'Risk acknowledged · flip switch to enable 3D Relief Forge');
      }
    }
    var mhRow = host.panel.querySelector('#em-lab-mh-row');
    if (mhRow) {
      mhRow.hidden = !hasMh;
      var mhSw = host.panel.querySelector('#em-lab-mh-sw');
      if (mhSw) { mhSw.disabled = !acked; mhSw.classList.toggle('on', mhOn); mhSw.setAttribute('aria-checked', String(mhOn)); }
      var mhSub = host.panel.querySelector('#em-lab-mh-sub');
      if (mhSub) {
        if (!acked) mhSub.textContent = t('需先勾选上方风险确认（默认关闭）', 'Tick risk acknowledgment first (OFF by default)');
        else if (mhOn) mhSub.textContent = t('已开启 · 进入原生高度图编辑页自动加载精修面板', 'Enabled · activates inside native heightmap editor');
        else mhSub.textContent = t('已确认风险 · 打开开关即可启用高度图魔棒精修', 'Risk acknowledged · flip switch to enable Relief Sculptor');
      }
    }
  }
  function openLabsTab() {
    ensureHost();
    activeConsoleTab = 'maint';
    if (!host.open) togglePanel(true);
    syncConsoleTabs();
    syncSkinButtons();
    renderHotkeyRows();
    syncLabCard();
    if (host.drag) host.drag.clamp();
    var card = host.panel && host.panel.querySelector('#em-lab-card');
    if (card && typeof card.scrollIntoView === 'function') {
      safe(function () { card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
    }
  }

  function applyConsoleChromeLang() {
    if (!host.shadow) return;
    var fabSpan = host.shadow.querySelector('#em-fab span');
    if (fabSpan) fabSpan.textContent = t('插件', 'Plugins');
    var hd = host.shadow.querySelector('#em-hd-title');
    if (hd) hd.textContent = t('插件总控台', 'CraftKit Console');
    var gb = host.shadow.querySelector('#em-guide-btn');
    if (gb) gb.textContent = t('指南', 'Guide');
    var lb = host.shadow.querySelector('#em-lang-btn');
    if (lb) lb.textContent = getLang() === 'en' ? '中文' : 'EN';
    var tCore = host.shadow.querySelector('[data-ctab="core"]');
    if (tCore) tCore.textContent = t('常用', 'Core');
    var tAll = host.shadow.querySelector('[data-ctab="all"]');
    if (tAll) tAll.textContent = t('全部', 'All');
    var tMaint = host.shadow.querySelector('[data-ctab="maint"]');
    if (tMaint) tMaint.textContent = t('维护', 'Tools');
    var sLbl = host.shadow.querySelector('#em-skin-lbl');
    if (sLbl) sLbl.textContent = t('悬浮入口外观（首页 / 浮雕页）', 'Floating Entry Style');
    var hkLbl = host.shadow.querySelector('#em-hk-lbl');
    if (hkLbl) hkLbl.textContent = t('自定义快捷键', 'Custom Hotkeys');
    var hkRstAll = host.shadow.querySelector('#em-hk-reset-all');
    if (hkRstAll) hkRstAll.textContent = t('恢复默认', 'Reset All');
    var hkHint = host.shadow.querySelector('#em-hk-hint');
    if (hkHint) hkHint.textContent = t('点击按键录入组合 · Backspace 禁用 · Esc 取消', 'Click keycap to record · Backspace to disable · Esc to cancel');
    var mLbl = host.shadow.querySelector('#em-maint-tools-lbl');
    if (mLbl) mLbl.textContent = t('排查与窗口维护', 'Maintenance & Diagnostics');
    var sAnko = host.shadow.querySelector('[data-mskin="anko"]');
    if (sAnko) sAnko.textContent = t('安可Q版', 'Anko');
    var sL2d = host.shadow.querySelector('[data-mskin="anko-live2d"]');
    if (sL2d) sL2d.textContent = t('安可Live2D', 'Live2D');
    var sSsr = host.shadow.querySelector('[data-mskin="anko-ssr"]');
    if (sSsr) sSsr.textContent = t('安可立绘', 'Portrait');
    var sEbo = host.shadow.querySelector('[data-mskin="ebo"]');
    if (sEbo) sEbo.textContent = t('E宝', 'E-Bo');
    var sPill = host.shadow.querySelector('[data-mskin="pill"]');
    if (sPill) sPill.textContent = t('极简按钮', 'Pill');
    var rf = host.shadow.querySelector('#em-refresh-ui');
    if (rf) rf.textContent = t('↻ 刷新界面', '↻ Reload UI');
    var ul = host.shadow.querySelector('#em-unlock-stuck');
    if (ul) ul.textContent = t('解除卡死', 'Unlock');
    var rs = host.shadow.querySelector('#em-reset');
    if (rs) rs.textContent = t('重置位置', 'Reset Pos');
    var cm = host.shadow.querySelector('#em-clean-mode');
    if (cm && !window.__EM_CLEAN_SAVED__) cm.textContent = t('纯净化对照', 'Clean Compare');
    var cd = host.shadow.querySelector('#em-copy-diag');
    if (cd) cd.textContent = t('复制诊断报告', 'Copy Diagnostics');
    var ft = host.shadow.querySelector('#em-flow-toggle');
    if (ft) {
      var fOff = safe(function () { return localStorage.getItem('em_flow_bar_off_v1') === '1'; }, false);
      ft.textContent = fOff ? t('随手流程条：关', 'Flow Bar: Off') : t('随手流程条：开', 'Flow Bar: On');
    }
    var ds = host.shadow.querySelector('#em-diag-sum');
    if (ds) ds.textContent = t('高级诊断', 'Diagnostics');
    var labTitle = host.shadow.querySelector('#em-lab-title');
    if (labTitle) labTitle.textContent = t('🧪 实验室 · 实验性 3D 浮雕', '🧪 Experimental Labs · 3D Relief');
    var labBadge = host.shadow.querySelector('#em-lab-badge');
    if (labBadge) labBadge.textContent = t('Beta · 需确认', 'Beta · Opt-In');
    var labWarn = host.shadow.querySelector('#em-lab-warn');
    if (labWarn) labWarn.textContent = t(
      '3D 浮雕生成与高度精修属于实验性功能：高厚度浮雕或陡崖区域若未核对 3D 预览、激光测高或基材起翘，可能引发层纹、起泡、耗材浪费或喷头刮蹭风险。默认关闭，需确认风险后由用户自行开启（详见 DISCLAIMER.md）。',
      '3D Relief Forge and Relief Sculptor are experimental beta tools. Thick reliefs or steep slopes printed without verifying the 3D preview, laser height, and flat substrates may cause banding, blistering, wasted ink, or nozzle scraping. OFF by default — opt in at your own risk (see DISCLAIMER.md).'
    );
    var labAckTxt = host.shadow.querySelector('#em-lab-relief-ack-txt');
    if (labAckTxt) labAckTxt.textContent = t(
      '我已知晓实验性浮雕风险与免责声明，打印前会核对 3D 预览与高度并自负使用风险',
      'I understand the experimental 3D relief risks & disclaimer, will inspect the 3D preview before printing, and assume full risk'
    );
    var cfName = host.shadow.querySelector('#em-lab-cf-name');
    if (cfName) cfName.textContent = t('本地 RTX 3D 浮雕工坊', 'Local RTX 3D Relief Forge');
    var mhName = host.shadow.querySelector('#em-lab-mh-name');
    if (mhName) mhName.textContent = t('浮雕高度精修', 'Relief Height Sculptor');
    syncLabCard();
  }

  var CONSOLE_DOCK_W = 316;
  var CONSOLE_UNDOCK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="M13 12h5m-2-2 2 2-2 2"/></svg>';
  var CONSOLE_DOCK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="M18 12h-5m2-2-2 2 2 2"/></svg>';
  var consolePreferDocked = safe(function () {
    var m = JSON.parse(localStorage.getItem('em_panel_dock_v1') || '{}');
    return m['em-plugin-host'] !== 'float';
  }, true);
  function isConsoleDocked() {
    var ui = window.EMUI;
    return !!(consolePreferDocked && ui && typeof ui.canDockPage === 'function' && ui.canDockPage());
  }
  function syncConsoleDock() {
    var ui = window.EMUI;
    if (!host.panel || !ui) return;
    var can = typeof ui.canDockPage === 'function' && ui.canDockPage();
    var dockedNow = !!(consolePreferDocked && can);
    var rec = ui.panels && ui.panels.get && ui.panels.get('em-plugin-host');
    if (rec) {
      rec.docked = dockedNow;
      rec.dockWidth = CONSOLE_DOCK_W;
      rec.onDetach = function () { setConsoleDocked(false, true); };
    }
    host.panel.classList.toggle('em-docked', dockedNow);
    var btn = host.panel.querySelector('#em-console-dock');
    if (btn) {
      btn.hidden = !can;
      btn.classList.toggle('on', !dockedNow);
      btn.innerHTML = dockedNow ? CONSOLE_UNDOCK_SVG : CONSOLE_DOCK_SVG;
      btn.title = dockedNow ? t('拆出为浮窗（或拖动标题栏脱离侧边栏）', 'Undock to floating window') : t('停靠回左侧边栏', 'Dock to left sidebar');
    }
    if (dockedNow) {
      if (host.open && typeof ui.applyDockedRect === 'function') ui.applyDockedRect(host.panel, CONSOLE_DOCK_W);
    } else if (typeof ui.clearDockedStyles === 'function') {
      ui.clearDockedStyles(host.panel, CONSOLE_DOCK_W);
    }
  }
  function setConsoleDocked(v, persist) {
    consolePreferDocked = !!v;
    if (persist !== false) {
      safe(function () {
        var m = JSON.parse(localStorage.getItem('em_panel_dock_v1') || '{}') || {};
        m['em-plugin-host'] = consolePreferDocked ? 'dock' : 'float';
        localStorage.setItem('em_panel_dock_v1', JSON.stringify(m));
      });
    }
    var ui = window.EMUI;
    if (isConsoleDocked() && host.open && ui && typeof ui.closeDocked === 'function') ui.closeDocked('em-plugin-host');
    syncConsoleDock();
    if (host.open && host.drag) {
      if (!isConsoleDocked() && ui && typeof ui.getDockRect === 'function') {
        var r = ui.getDockRect(CONSOLE_DOCK_W);
        host.panel.style.left = (r.x + 28) + 'px';
        host.panel.style.top = (r.y + 18) + 'px';
      }
      host.drag.clamp();
      host.drag.raise();
    }
  }

  function bindPanelUI() {
    var ui = window.EMUI;
    if (!host.panel || !ui || host.ui === ui || !ui.makeDraggable) return;
    ui.ensureLightTheme(host.shadow);
    host.drag = ui.makeDraggable(host.panel, host.panel.querySelector('.em-hd'), 'em-plugin-host');
    host.unbindEsc = ui.bindEscClose(host.panel, function () { togglePanel(false); });
    if (typeof host.unbindDock === 'function') safe(host.unbindDock);
    if (typeof ui.registerExternalDock === 'function') {
      host.unbindDock = ui.registerExternalDock('em-plugin-host', {
        isOpen: function () { return !!host.open; },
        isDocked: isConsoleDocked,
        close: function () { togglePanel(false); },
        syncDock: syncConsoleDock,
        setDocked: setConsoleDocked,
      });
    }
    host.ui = ui;
    syncConsoleDock();
  }

  function syncDiagnostics() {
    if (!host.open || !host.diag || !host.diag.open) return;
    safe(syncEnv);
    syncLog();
  }

  function syncEnv() {
    var el = host.shadow && host.shadow.querySelector('#em-env');
    if (!el) return;
    var errs = window.__emPluginErrors || {};
    var names = Object.keys(errs);
    var hosts = document.querySelectorAll('div[id^="em-"]').length;
    var pg = '';
    try { pg = pageName(); } catch (e) {}
    el.innerHTML =
      'bundle <b>' + esc(window.__EM_BUNDLE_V || '?') + '</b> · runtime <b>v' + esc(VERSION) + '</b>' +
      (window.EMUI ? ' · ui <b>' + esc(window.EMUI.version) + '</b>' : '') +
      '<br>page <b>' + esc(pg) + '</b> · 插件 <b>' + esc(state.plugins.length) + '</b> · 宿主 <b>' + esc(hosts) + '</b>' +
      (names.length ? '<br><span class="bad">异常 ' + esc(names.length) + '：' + esc(names.join(', ')) + '</span>'
                    : '<br>无注入异常');
  }

  function togglePanel(force) {
    if (disposed) return;
    if (!host.panel) ensureHost();
    if (!host.panel) return;
    host.open = typeof force === 'boolean' ? force : !host.open;
    if (host.open) {
      bindPanelUI();
      if (isConsoleDocked() && window.EMUI && typeof window.EMUI.closeDocked === 'function') {
        window.EMUI.closeDocked('em-plugin-host');
      }
    }
    host.panel.style.display = host.open ? 'flex' : 'none';
    var fab = host.shadow && host.shadow.querySelector('#em-fab');
    if (fab) fab.classList.toggle('on', host.open);
    if (host.open) {
      syncConsoleTabs();
      renderPanel();
      syncSkinButtons();
      renderHotkeyRows();
      syncDiagnostics();
      probeEnginePill();
      syncConsoleDock();
      if (host.drag) { host.drag.clamp(); host.drag.raise(); }
    } else {
      cancelHotkeyRecord();
    }
  }

  function probeEnginePill() {
    var el = host.shadow && host.shadow.querySelector('#em-eng-pill');
    if (!CAP.loopback) {
      window.__EM_BRIDGE_ONLINE__ = false;
      window.__EM_VISION_READY__ = false;
      window.__EM_BRIDGE_AUTH_ERROR__ = false;
      if (el) {
        el.textContent = t('网页扩展版', 'Web Extension');
        el.classList.add('ok');
      }
      return;
    }
    var bridgeBase = getBridgeBase();
    function applyHealth(online, vReady, authErr) {
      var changed = (window.__EM_BRIDGE_ONLINE__ !== online) || (window.__EM_VISION_READY__ !== vReady) || (window.__EM_BRIDGE_AUTH_ERROR__ !== !!authErr);
      window.__EM_BRIDGE_ONLINE__ = online;
      window.__EM_VISION_READY__ = vReady;
      window.__EM_BRIDGE_AUTH_ERROR__ = !!authErr;
      if (el) {
        if (authErr) {
          el.textContent = t('桥接未鉴权', 'Bridge Auth');
          el.classList.remove('ok');
        } else if (online) {
          el.textContent = vReady ? t('RTX 引擎就绪', 'RTX Ready') : t('本地桥接在线', 'Bridge On');
          el.classList.add('ok');
        } else {
          el.textContent = t('纯前端模式', 'Lite Mode');
          el.classList.remove('ok');
        }
      }
      if (changed) {
        emit('bridge:health', { online: online, visionReady: vReady, authError: !!authErr });
        safe(function () { renderPanel(); });
        safe(function () {
          var c5 = window.EM505 || window.__EM505__;
          if (c5 && c5.actions && typeof c5.actions.render === 'function') c5.actions.render();
        });
      }
    }
    fetchWithTimeout(bridgeBase + '/v1/vision/health', { cache: 'no-store', credentials: 'omit' }, 1100)
      .then(function (r) {
        if (r && r.status === 401) {
          // P1-06: 明确区分 401 鉴权失败，严禁回退未鉴权 /health 误显“本地桥接在线”！
          applyHealth(false, false, true);
          return null;
        }
        return r && r.ok ? r.json() : null;
      })
      .then(function (d) {
        if (!d) return;
        if (d.ok || d.python || d.capabilities) {
          var caps = d.capabilities || {};
          var vReady = !!(d.ok || caps.upscale || caps.relief || (d.vision && d.vision.ready) || d.ready);
          applyHealth(true, vReady, false);
          return;
        }
        return fetchWithTimeout(bridgeBase + '/health', { cache: 'no-store', credentials: 'omit' }, 900)
          .then(function (r2) { return r2 && r2.ok ? r2.json() : null; })
          .then(function (d2) {
            if (d2 && d2.authRequired) {
              applyHealth(false, false, true);
              return;
            }
            var on2 = !!(d2 && d2.ok);
            var vr2 = !!(on2 && d2.vision && d2.vision.ready);
            applyHealth(on2, vr2, false);
          });
      })
      .catch(function () { applyHealth(false, false, false); });
  }

  var PRO_GPU_PLUGIN_IDS = { 'craft-forge': 1, 'img-enhance': 1 };
  var CORE_PLUGIN_IDS_PRO = [
    'snap-align', 'tight-bounds', 'snapshot-vault', 'canvas-bg',
    'psd-layers-native', 'img-enhance', 'perf-focus'
  ];
  var CORE_PLUGIN_IDS_LITE = [
    'snap-align', 'snapshot-vault', 'tight-bounds', 'canvas-bg',
    'psd-layers-native', 'perf-focus'
  ];
  var PLUGIN_GROUPS = [
    { key: 'align', title: '贴合与画布', titleEn: 'Align & Canvas', ids: ['snap-align', 'tight-bounds', 'snapshot-vault', 'psd-layers-native', 'hd-export', 'magic-eraser', 'canvas-bg'] },
    { key: 'quality', title: '画质与可选控制', titleEn: 'Quality & Controls', ids: ['img-enhance', 'soft-ultra-unlock'] },
    { key: 'view', title: '视图与扩展', titleEn: 'View & Extensions', ids: ['perf-focus', 'global-hub', 'mascot-buddy'] },
  ];
  var CONCISE_ZH = {
    'psd-layers-native': '多图层 PSD 原位带蒙版导入',
    'tight-bounds': '独立实边磁吸对齐 + 透明空边去杂',
    'magic-eraser': '带容差羽化的魔术橡皮擦',
    'canvas-bg': '纯白/棋盘/黑/绿幕绿/桃粉色预览背景切换',
    'img-enhance': '本地 GPU 超清放大，无尺寸上限',
    'hd-export': '高 DPI 无损导出与直连 PS',
    'craft-forge': '一键生成纯几何 3D 浮雕高度图（🧪 实验室·默认关闭）',
    'magic-height': '高度图魔棒选区、调高与 3D 拖移（🧪 实验室·默认关闭）',
    'soft-ultra-unlock': '软白墨解锁「超高质量」浮雕（默认关闭）',
    'snap-align': '锚点磁吸、居中/沿边/二次套印与组合图对齐',
    'snapshot-vault': '停印救回快照与 3 张治具复用，打印前安全提醒',
    'global-hub': '首页美/欧作品与内置光栅工具',
    'perf-focus': '3D 降噪省电与 Alt+H 专注大画布',
    'mascot-buddy': '安可Q版 / 安可Live2D(动态全身) / 安可立绘 / E宝 / 极简入口切换',
  };
  var PLUGIN_EN = {
    'psd-layers-native': { name: 'PSD Layered Import', desc: 'Multi-layer PSD import with masks' },
    'tight-bounds': { name: 'Real-Edge Snap & Trim', desc: 'Real-edge snap + separate dust trim', act: 'Open' },
    'magic-eraser': { name: 'Magic Eraser', desc: 'Tolerance & feather eraser in toolbar' },
    'canvas-bg': { name: 'Background Switch', desc: 'Cycle preview background incl. green-screen & peach-pink', act: 'Swatches' },
    'img-enhance': { name: 'Local AI Upscaler', desc: 'Local GPU upscaling, no size cap' },
    'hd-export': { name: 'HD Export & PS', desc: '300-1200 DPI lossless export & PS sync' },
    'craft-forge': { name: '3D Relief Forge', desc: '1-click local geometry-only 3D relief (Experimental · Opt-In)' },
    'magic-height': { name: 'Relief Sculptor', desc: 'Heightmap wand, brush & 3D pan (Experimental · Opt-In)' },
    'soft-ultra-unlock': { name: 'Soft-Ink Ultra Relief', desc: 'Unlock Ultra High Quality on Soft Ink (OFF by default)', act: 'Apply' },
    'snap-align': { name: 'Precision Align', desc: 'Auto-register, group align & micro-bleed' },
    'snapshot-vault': { name: 'Snapshot Reuse', desc: 'Recover last snapshot & 3 jig slots with print guards', act: 'Open' },
    'global-hub': { name: 'Global Hub & Lenticular', desc: 'US/EU gallery & built-in Lenticular Lab', act: 'Browse' },
    'perf-focus': { name: 'Speed & Focus View', desc: 'Idle 3D pause & Alt+H Focus Canvas', act: 'Open' },
    'mascot-buddy': { name: 'Desktop Buddy', desc: 'Switch Anko Chibi / Anko SSR / E-Bo / minimal pill', act: 'Style' },
  };

  /* 行只建一次；支持「常用 / 全部 / 维护」三分页，默认展示核心 8 项，信息清爽零截断 */
  function renderPanel() {
    var box = host.rows;
    if (!box) return;
    var visionReady = !!window.__EM_VISION_READY__;
    var want = JSON.stringify([getLang(), activeConsoleTab, visionReady, state.plugins.map(function (p) { return p.id; })]);
    if (box.__sig !== want) {
      box.__sig = want;
      box.__switches = new Map();
      box.__actions = new Map();
      box.textContent = '';
      var byId = Object.create(null);
      state.plugins.forEach(function (pl) { if (pl && pl.id) byId[pl.id] = pl; });
      var used = Object.create(null);
      var isEn = getLang() === 'en';
      function appendPluginRow(pl) {
        used[pl.id] = true;
        var enMeta = isEn && PLUGIN_EN[pl.id];
        var row = document.createElement('div');
        row.className = 'em-row';
        row.setAttribute('data-em-plugin', pl.id);
        var left = document.createElement('div');
        var nm = document.createElement('div');
        nm.className = 'em-name';
        nm.textContent = (enMeta && enMeta.name) || pl.name || pl.id;
        if (PRO_GPU_PLUGIN_IDS[pl.id] && !visionReady) {
          var badge = document.createElement('span');
          badge.style.cssText = 'display:inline-block;margin-left:5px;padding:1px 5px;border-radius:4px;font:600 9.5px/1.3 inherit;background:#fef3c7;color:#92400e;border:1px solid #fde68a;vertical-align:middle';
          badge.textContent = isEn ? 'Pro GPU' : '需本地独显扩展';
          badge.title = isEn ? 'Optional Pro local GPU bridge (desktop/pro/README_PRO.md)' : '可选 Pro 扩展：需启动本地 Python+显卡服务（普通电脑可忽略，不影响其它功能）';
          nm.appendChild(badge);
        }
        left.appendChild(nm);
        var fullDesc = (enMeta && enMeta.desc) || pl.desc || '';
        var shortDesc = isEn ? fullDesc : (CONCISE_ZH[pl.id] || fullDesc);
        if (shortDesc) {
          var ds = document.createElement('div');
          ds.className = 'em-desc';
          ds.textContent = shortDesc;
          ds.title = fullDesc || shortDesc;
          left.appendChild(ds);
        }
        row.appendChild(left);
        if (typeof pl.open === 'function') {
          var act = document.createElement('button');
          act.type = 'button';
          act.className = 'em-act';
          act.textContent = (enMeta && enMeta.act) || pl.actionLabel || t('打开', 'Open');
          act.addEventListener('click', function (ev) {
            ev.stopPropagation();
            if (!isEnabled(pl.id)) setEnabled(pl.id, true);
            safe(function () { pl.open(); });
          });
          box.__actions.set(pl.id, act);
          row.appendChild(act);
        }
        var sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'em-sw';
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-label', (enMeta && enMeta.name) || pl.name || pl.id);
        sw.setAttribute('data-em-sw', pl.id);
        box.__switches.set(pl.id, sw);
        sw.appendChild(document.createElement('i'));
        sw.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var on = !isEnabled(pl.id);
          setEnabled(pl.id, on);
          toast(((enMeta && enMeta.name) || pl.name || pl.id) + (on ? t(' 已启用', ' enabled') : t(' 已停用', ' disabled')));
        });
        row.appendChild(sw);
        box.appendChild(row);
      }
      if (activeConsoleTab === 'core') {
        var coreIds = visionReady ? CORE_PLUGIN_IDS_PRO : CORE_PLUGIN_IDS_LITE;
        coreIds.forEach(function (id) {
          if (byId[id]) appendPluginRow(byId[id]);
        });
      } else {
        PLUGIN_GROUPS.forEach(function (g) {
          var list = g.ids.map(function (id) { return byId[id]; }).filter(Boolean);
          if (!list.length) return;
          var hd = document.createElement('div');
          hd.className = 'em-grp';
          hd.textContent = isEn ? (g.titleEn || g.title) : g.title;
          box.appendChild(hd);
          list.forEach(appendPluginRow);
        });
        var rest = state.plugins.filter(function (pl) { return pl && !used[pl.id] && !LAB_PLUGIN_IDS[pl.id]; });
        if (rest.length) {
          var hdOther = document.createElement('div');
          hdOther.className = 'em-grp';
          hdOther.textContent = t('其他扩展', 'Other Extensions');
          box.appendChild(hdOther);
          rest.forEach(appendPluginRow);
        }
      }
    }
    state.plugins.forEach(function (pl) {
      var on = isEnabled(pl.id);
      var sw = box.__switches.get(pl.id);
      if (sw) {
        sw.classList.toggle('on', on);
        sw.setAttribute('aria-checked', String(on));
      }
      var act = box.__actions && box.__actions.get(pl.id);
      if (act) act.hidden = !on;
    });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /* 日志：只追加新行，250ms 合并一次，面板关着就完全不碰 DOM */
  var logTimer = 0, logSeq = 0;
  function syncLog() {
    if (!host.open || !host.diag || !host.diag.open) return;
    var el = host.log;
    var last = el.__lastSeq || 0;
    if (logSeq <= last) return;
    var frag = document.createDocumentFragment();
    for (var i = Math.max(0, state.logs.length - 80); i < state.logs.length; i++) {
      var l = state.logs[i];
      if (l.seq <= last) continue;
      var d = document.createElement('div');
      d.className = l.dir === 'out' ? 'out' : 'in';
      d.textContent = (l.dir === 'out' ? '→ ' : '← ') + l.text;
      frag.appendChild(d);
    }
    el.__lastSeq = logSeq;
    el.appendChild(frag);
    while (el.childNodes.length > 80) el.removeChild(el.firstChild);
    el.scrollTop = el.scrollHeight;
  }
  function renderLog() {
    if (logTimer || !host.open || !host.diag || !host.diag.open) return;
    logTimer = later(function () {
      logTimer = 0;
      syncDiagnostics();
    }, 250);
  }

  function isEnabled(id) { return !!state.enabled[id]; }

  function setEnabled(id, on) {
    if (on && isLabGateBlocked(id)) {
      state.enabled[id] = false;
      writeStore();
      renderPanel();
      syncLabCard();
      toast(t(
        '3D 浮雕属于实验性功能，请先在「总控台 → 维护 → 实验室」阅读并勾选风险确认后再开启',
        '3D Relief tools are experimental — acknowledge the warning in Console → Tools → Labs first'
      ), 3200);
      openLabsTab();
      return false;
    }
    state.enabled[id] = !!on;
    writeStore();
    renderPanel();
    syncLabCard();
    var pl = state.plugins.filter(function (x) { return x.id === id; })[0];
    if (pl) safe(function () { on ? pl.start && pl.start(api) : pl.stop && pl.stop(api); });
    if (!on && id === 'craft-forge' && window.__EM_CRAFT_FORGE && typeof window.__EM_CRAFT_FORGE.close === 'function') {
      safe(function () { window.__EM_CRAFT_FORGE.close(); });
    }
    if (!on && id === 'magic-height' && window.__EM_MH && typeof window.__EM_MH.close === 'function') {
      safe(function () { window.__EM_MH.close(); });
    }
    emit('plugin:toggle', { id: id, enabled: !!on });
    safe(function () {
      var compat = window.EM505;
      if (compat && compat.actions && typeof compat.actions.render === 'function') compat.actions.render();
    });
    return true;
  }

  /* ------------------------------------------------------------- public API */
  function register(def) {
    if (!def || !def.id) return;
    if (state.plugins.some(function (p) { return p.id === def.id; })) return;
    state.plugins.push(def);
    state.enabled[def.id] = isLabGateBlocked(def.id)
      ? false
      : (typeof state.enabled[def.id] === 'boolean' ? state.enabled[def.id] : !!def.defaultOn);
    if (host.panel) {
      renderPanel();
      syncLabCard();
    }
    if (state.ready && state.enabled[def.id]) {
      safe(function () { def.start && def.start(api); });
    }
    safe(function () {
      var compat = window.EM505;
      if (compat && compat.actions && typeof compat.actions.render === 'function') compat.actions.render();
    });
  }

  /* 统一调度器：em-ui 的 rAF 调度（页面隐藏自动停）；没有就用 setInterval 兜底 */
  function every(ms, fn, opts) {
    if (window.EMUI && window.EMUI.every) return window.EMUI.every(ms, fn, opts);
    var id = setInterval(function () { safe(fn); }, ms);
    localIntervals.add(id);
    return { stop: function () { clearInterval(id); localIntervals.delete(id); } };
  }

  var refreshingUI = false;
  function resyncHostLayout() {
    safe(function () { if (window.EMUI && typeof window.EMUI.__rebind === 'function') window.EMUI.__rebind(); });
    safe(function () { if (window.EMUI && typeof window.EMUI.scan === 'function') window.EMUI.scan(); });
    safe(function () { window.dispatchEvent(new Event('resize')); });
    safe(function () {
      var c5 = window.EM505 || window.__EM505__;
      var mc = c5 && c5.find && typeof c5.find.fabric === 'function' ? c5.find.fabric() : null;
      if (mc) {
        if (typeof mc.calcOffset === 'function') mc.calcOffset();
        if (typeof mc.requestRenderAll === 'function') mc.requestRenderAll();
        // 同步刷新宿主右侧 React 工艺栏 / 尺寸属性栏（不动画布内容与坐标）
        var active = typeof mc.getActiveObject === 'function' ? mc.getActiveObject() : null;
        if (active && active.id !== 'workspace') {
          var cp = mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.CraftPlugin;
          try {
            mc.discardActiveObject();
            mc.requestRenderAll();
            requestAnimationFrame(function () {
              safe(function () {
                mc.setActiveObject(active);
                mc.fire && mc.fire('selection:created', { selected: [active], target: active });
                if (cp && typeof cp._notifyStateChange === 'function' && active.id) {
                  var mode = active._isCustomizeTexture ? 'customize'
                    : (active._isBrushstroke ? 'brushstroke'
                      : (active.textureType || (active.isRaised ? 'raised' : 'flat')));
                  cp._notifyStateChange(active.id, mode);
                }
                mc.requestRenderAll();
              });
            });
          } catch (_) {}
        }
      }
      if (c5 && c5.actions && typeof c5.actions.render === 'function') c5.actions.render();
    });
    // 浮雕高度图详情页：同步刷新右侧 3D 预览与高度图渲染
    safe(function () {
      if (window.__EM_MH && typeof window.__EM_MH.refreshPreview === 'function') {
        window.__EM_MH.refreshPreview();
      }
    });
    if (host.rows) host.rows.__sig = '';
    safe(renderPanel);
    safe(syncDiagnostics);
  }

  function fetchWithTimeout(url, opts, ms) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms || 2500);
    return fetch(url, Object.assign({}, opts || {}, { signal: ctrl.signal }))
      .finally(function () { clearTimeout(timer); });
  }

  async function refreshUI(opts) {
    if (disposed || refreshingUI) return false;
    refreshingUI = true;
    var btn = host.panel && host.panel.querySelector('#em-refresh-ui');
    if (btn) btn.disabled = true;
    var silent = !!(opts && opts.silent);
    var bridgeUrl = getBridgeBase();
    try {
      var psdBusy = false;
      if (CAP.loopback && bridgeUrl) {
        try {
          var hRes = await fetchWithTimeout(bridgeUrl + '/health', { cache: 'no-store', credentials: 'omit' }, 1500);
          if (hRes && hRes.ok) {
            var hData = await hRes.json();
            psdBusy = !!(hData && hData.busy);
          }
        } catch (e) {}

        if (psdBusy) {
          resyncHostLayout();
          if (!silent) toast('PSD 正在导入中，已仅刷新界面布局（不打断导入）');
          return true;
        }

        // F08: 正式发行版彻底移除 HTTP 源码 eval 执行！
        // 仅按需通知本地桥重新编译磁盘 bundle（由受信 CDP 注入器校验后推送），并在页面内安全重挂已启用插件与布局。
        try {
          await fetchWithTimeout(bridgeUrl + '/v1/plugins/reload', {
            method: 'POST', cache: 'no-store', credentials: 'omit'
          }, 2500);
        } catch (e) {}
      }

      var list = state.plugins.slice();
      list.forEach(function (pl) {
        if (!pl || !isEnabled(pl.id)) return;
        safe(function () { if (typeof pl.stop === 'function') pl.stop(window.EM || api); });
        safe(function () { if (typeof pl.start === 'function') pl.start(window.EM || api); });
      });

      var liveEm = window.EM || api;
      resyncHostLayout();
      probeEnginePill();
      if (!silent && liveEm && typeof liveEm.toast === 'function') {
        liveEm.toast('界面与插件 UI 已安全重挂刷新（画布内容未变）');
      }
      return true;
    } finally {
      refreshingUI = false;
      var curBtn = host.panel && host.panel.querySelector('#em-refresh-ui');
      if (curBtn) curBtn.disabled = false;
    }
  }

  /* ------------------------------------------------------ 统一可自定义快捷键 */
  var HK_STORE_KEY = 'em_hotkeys_v1';
  var IS_MAC = /Mac|iPhone|iPad/i.test((navigator.platform || '') + ' ' + (navigator.userAgent || ''));
  var hotkeyDefs = [];
  var hotkeyMap = Object.create(null);
  var hotkeyOverrides = safe(function () {
    return Object.assign(Object.create(null), JSON.parse(localStorage.getItem(HK_STORE_KEY) || '{}'));
  }, Object.create(null));
  var recordingHotkeyId = null;

  function saveHotkeyOverrides() {
    safe(function () { localStorage.setItem(HK_STORE_KEY, JSON.stringify(hotkeyOverrides)); });
  }
  function normalizeKeyToken(raw) {
    if (!raw) return '';
    var s = String(raw).trim();
    if (/^Key([A-Z])$/i.test(s)) return s.slice(3).toUpperCase();
    if (/^Digit([0-9])$/.test(s)) return s.slice(5);
    if (/^F([1-9]|1[0-2])$/i.test(s)) return s.toUpperCase();
    var map = {
      ' ': 'Space', Space: 'Space', Spacebar: 'Space', Tab: 'Tab', Enter: 'Enter',
      Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
      Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
      ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
      Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn', Insert: 'Ins'
    };
    if (map[s]) return map[s];
    if (s.length === 1) return s.toUpperCase();
    return s;
  }
  function normalizeCombo(combo) {
    if (!combo || typeof combo !== 'string') return '';
    var parts = combo.split('+').map(function (x) { return x.trim(); }).filter(Boolean);
    if (!parts.length) return '';
    var ctrl = false, alt = false, shift = false, key = '';
    parts.forEach(function (p) {
      var lo = p.toLowerCase();
      if (lo === 'ctrl' || lo === 'control' || lo === 'cmd' || lo === 'meta' || lo === 'mod') ctrl = true;
      else if (lo === 'alt' || lo === 'opt' || lo === 'option') alt = true;
      else if (lo === 'shift') shift = true;
      else key = normalizeKeyToken(p);
    });
    if (!key) return '';
    return (ctrl ? 'Ctrl+' : '') + (alt ? 'Alt+' : '') + (shift ? 'Shift+' : '') + key;
  }
  function eventToCombo(ev) {
    if (!ev) return '';
    var code = ev.code || '';
    if (/^(Control|Shift|Alt|Meta)(Left|Right)?$/.test(code) ||
        /^(Control|Shift|Alt|Meta)$/.test(ev.key || '')) return '';
    var key = '';
    if (/^Key[A-Z]$/.test(code) || /^Digit[0-9]$/.test(code) || /^F([1-9]|1[0-2])$/.test(code) ||
        /^(Space|Tab|Enter|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Insert)$/.test(code)) {
      key = normalizeKeyToken(code);
    } else {
      key = normalizeKeyToken(ev.key || '');
    }
    if (!key || key === 'Unidentified' || key === 'Process' || key === 'Dead') return '';
    return ((ev.ctrlKey || ev.metaKey) ? 'Ctrl+' : '') + (ev.altKey ? 'Alt+' : '') + (ev.shiftKey ? 'Shift+' : '') + key;
  }
  function isTypingTarget(ev) {
    var path = ev && ev.composedPath ? ev.composedPath() : null;
    var node = (path && path[0]) || (ev && ev.target);
    return !!(node && (node.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)));
  }
  function getHotkey(id) {
    if (Object.prototype.hasOwnProperty.call(hotkeyOverrides, id)) return hotkeyOverrides[id];
    var d = hotkeyMap[id];
    return d ? d.defaultCombo : '';
  }
  function formatHotkey(idOrCombo) {
    var raw = hotkeyMap[idOrCombo] ? getHotkey(idOrCombo) : normalizeCombo(idOrCombo);
    if (!raw) return t('未设置', 'Off');
    return IS_MAC ? raw.replace(/^Ctrl\+/, 'Cmd+') : raw;
  }
  function setHotkey(id, combo) {
    var d = hotkeyMap[id];
    if (!d) return false;
    var norm = normalizeCombo(combo);
    if (norm) {
      hotkeyDefs.forEach(function (other) {
        if (other.id !== id && getHotkey(other.id) === norm) {
          hotkeyOverrides[other.id] = '';
          toast(t('快捷键冲突：已自动取消「' + other.label + '」的旧绑定', 'Cleared conflict on ' + (other.labelEn || other.label)), 2200);
        }
      });
    }
    if (norm === d.defaultCombo) delete hotkeyOverrides[id];
    else hotkeyOverrides[id] = norm;
    saveHotkeyOverrides();
    renderHotkeyRows();
    updateRuntimeHotkeyHints();
    emit('hotkeys:changed', { id: id, combo: norm });
    return true;
  }
  function registerHotkey(def) {
    if (!def || !def.id) return;
    var normDef = normalizeCombo(def.defaultCombo || '');
    var entry = {
      id: String(def.id),
      label: def.label || def.id,
      labelEn: def.labelEn || def.label || def.id,
      pluginId: def.pluginId || null,
      page: def.page || null,
      defaultCombo: normDef,
      run: typeof def.run === 'function' ? def.run : null,
    };
    var prevEntry = hotkeyMap[entry.id];
    if (prevEntry) {
      Object.assign(prevEntry, entry);
    } else {
      hotkeyMap[entry.id] = entry;
      hotkeyDefs.push(entry);
    }
    if (host.open && activeConsoleTab === 'maint') renderHotkeyRows();
  }
  function matchHotkey(ev, id) {
    if (recordingHotkeyId || !ev || ev.repeat) return false;
    var want = getHotkey(id);
    if (!want) return false;
    return eventToCombo(ev) === want;
  }
  function cancelHotkeyRecord() {
    if (!recordingHotkeyId) return;
    recordingHotkeyId = null;
    renderHotkeyRows();
  }
  function renderHotkeyRows() {
    var listEl = host.panel && host.panel.querySelector('#em-hk-list');
    if (!listEl) return;
    listEl.textContent = '';
    var isEn = getLang() === 'en';
    hotkeyDefs.forEach(function (d) {
      var cur = getHotkey(d.id);
      var isRec = recordingHotkeyId === d.id;
      var isCustom = cur !== d.defaultCombo;
      var row = document.createElement('div');
      row.className = 'em-hk-row';
      var lbl = document.createElement('span');
      lbl.className = 'em-hk-lbl';
      lbl.textContent = isEn ? d.labelEn : d.label;
      lbl.title = (isEn ? d.labelEn : d.label) + (d.defaultCombo ? ' (' + t('默认 ', 'Default ') + formatHotkey(d.defaultCombo) + ')' : '');
      var keyBtn = document.createElement('button');
      keyBtn.type = 'button';
      keyBtn.className = 'em-hk-key' + (isRec ? ' rec' : (!cur ? ' off' : ''));
      keyBtn.textContent = isRec ? t('请按键…', 'Press keys…') : formatHotkey(d.id);
      keyBtn.title = t('点击录制新快捷键（Backspace 禁用，Esc 取消）', 'Click to record (Backspace disables, Esc cancels)');
      keyBtn.onclick = function (ev) {
        ev.stopPropagation();
        recordingHotkeyId = isRec ? null : d.id;
        renderHotkeyRows();
      };
      var rstBtn = document.createElement('button');
      rstBtn.type = 'button';
      rstBtn.className = 'em-hk-rst';
      rstBtn.textContent = '↺';
      rstBtn.title = t('恢复默认：', 'Reset to ') + formatHotkey(d.defaultCombo);
      rstBtn.hidden = !isCustom;
      rstBtn.onclick = function (ev) {
        ev.stopPropagation();
        if (recordingHotkeyId === d.id) recordingHotkeyId = null;
        setHotkey(d.id, d.defaultCombo);
      };
      row.appendChild(lbl);
      row.appendChild(keyBtn);
      row.appendChild(rstBtn);
      listEl.appendChild(row);
    });
  }
  function updateRuntimeHotkeyHints() {
    if (!host.shadow) return;
    var fab = host.shadow.querySelector('#em-fab');
    if (fab) fab.title = '插件总控台 (' + formatHotkey('console-toggle') + ') · 可拖动，双击归位，右键切换安可/E宝小助手';
    var rf = host.shadow.querySelector('#em-refresh-ui');
    if (rf) rf.title = '热重载最新插件代码并刷新界面布局，不刷新画布 (' + formatHotkey('reload-ui') + ')';
  }
  var hotkeys = {
    register: registerHotkey,
    get: getHotkey,
    set: setHotkey,
    format: formatHotkey,
    match: matchHotkey,
    isRecording: function () { return !!recordingHotkeyId; },
    list: function () { return hotkeyDefs.map(function (d) { return Object.assign({ combo: getHotkey(d.id) }, d); }); },
    reset: function (id) { var d = hotkeyMap[id]; if (d) setHotkey(id, d.defaultCombo); },
    resetAll: function () {
      hotkeyOverrides = Object.create(null);
      saveHotkeyOverrides();
      renderHotkeyRows();
      updateRuntimeHotkeyHints();
      emit('hotkeys:changed', { id: '*', combo: '' });
    },
  };
  registerHotkey({ id: 'console-toggle', label: '插件总控台', labelEn: 'Toggle Console', defaultCombo: 'Ctrl+Shift+P', run: function () { togglePanel(); } });
  registerHotkey({ id: 'reload-ui', label: '热重载刷新界面', labelEn: 'Reload Plugin UI', defaultCombo: 'Alt+Shift+R', run: function () { refreshUI(); } });

  var api = Object.assign(previous || {}, {
    version: VERSION,
    register: register,
    on: on,
    emit: emit,
    send: send,
    toast: toast,
    page: pageName,
    every: every,
    isEnabled: isEnabled,
    setEnabled: setEnabled,
    refreshUI: refreshUI,
    hotkeys: hotkeys,
    __dispose: dispose,
    log: function (dir, text) {
      state.logs.push({ seq: ++logSeq, dir: dir, text: text, t: Date.now() });
      if (state.logs.length > 400) state.logs.shift();
      renderLog();
    },
    panel: { toggle: togglePanel, isOpen: function () { return host.open; }, resetFabPos: resetFabPos, openGuide: openGuide, closeGuide: closeGuide, openLabs: openLabsTab },
    isLabUnlocked: isLabReliefAcked,
    hasProBridge: function () { return window.__EM_BRIDGE_ONLINE__ === true; },
    getLang: getLang,
    setLang: setLang,
    t: t,
    state: state,
  });
  Object.defineProperty(api, 'ui', { enumerable: true, configurable: true,
    get: function () { return window.EMUI || null; }, set: function () {} });

  /* ------------------------------------------------------------ lifecycle */
  function bridgeAction(payload) {
    if (typeof payload === 'string') {
      try { var obj = JSON.parse(payload); if (obj && obj.action != null) return String(obj.action); } catch (e) {}
      return payload.slice(0, 40);
    }
    if (payload != null) {
      try {
        if (payload.action != null) return String(payload.action);
        return String(payload).slice(0, 40);
      } catch (e) {}
    }
    return '';
  }

  var logOutCb = function (payload) { api.log('out', bridgeAction(payload)); };
  var logInCb = function (payload) { api.log('in', bridgeAction(payload)); };
  logOutCb.__emRuntimeInternal = true;
  logInCb.__emRuntimeInternal = true;
  on('bridge:out', logOutCb);
  on('bridge:in', logInCb);

  function onKeyDown(e) {
    if (recordingHotkeyId) {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      if (e.key === 'Escape' || e.code === 'Escape') {
        cancelHotkeyRecord();
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        var rid = recordingHotkeyId;
        recordingHotkeyId = null;
        setHotkey(rid, '');
        toast(t('已禁用该快捷键', 'Hotkey disabled'), 1500);
        return;
      }
      var combo = eventToCombo(e);
      if (!combo) return;
      var hasMod = e.ctrlKey || e.metaKey || e.altKey || e.shiftKey;
      var isFKey = /^F([1-9]|1[0-2])$/.test(combo);
      if (!hasMod && !isFKey) {
        toast(t('请搭配 Ctrl / Alt / Shift 或使用 F1–F12，避免影响打字', 'Use Ctrl/Alt/Shift or F1–F12 to avoid typing conflicts'), 2200);
        return;
      }
      var targetId = recordingHotkeyId;
      recordingHotkeyId = null;
      setHotkey(targetId, combo);
      toast(t('快捷键已更新为：', 'Hotkey set to: ') + formatHotkey(combo), 1600);
      return;
    }
    if (!isTypingTarget(e) && !e.repeat) {
      var curCombo = eventToCombo(e);
      if (curCombo) {
        var pg = pageName();
        for (var i = 0; i < hotkeyDefs.length; i++) {
          var d = hotkeyDefs[i];
          if (!d.run) continue;
          if (d.pluginId && !isEnabled(d.pluginId)) continue;
          if (d.page && d.page.indexOf(pg) < 0) continue;
          if (getHotkey(d.id) === curCombo) {
            e.preventDefault();
            e.stopPropagation();
            if (e.stopImmediatePropagation) e.stopImmediatePropagation();
            safe(d.run);
            return;
          }
        }
      }
    }
    if (e.key === 'Escape' && host.open && (!host.ui || host.ui !== window.EMUI)) {
      var snap = window.__EM_SNAP || api.snap;
      if (snap && snap.state && snap.state.pickMode) return;
      e.preventDefault();
      e.stopPropagation();
      togglePanel(false);
    }
  }
  window.addEventListener('keydown', onKeyDown, true);

  /* 插件开关总控台在所有功能页常驻可点；
     在 2D 设计画布页若左侧插件工具条（#em-rail-host，已自带「插件」入口）可见或处于专注模式时，
     自动隐藏左下角重复的「插件」黑胶囊，避免入口重复与画面杂乱；首页/浮雕详情页等无左侧条的页面继续保留。 */
  function isWebEditorRoute() {
    var p = (location && location.pathname) || '';
    return /^\/editor\/2d(?:\/|$)/i.test(p);
  }
  var webRouteActive = true;
  function syncWebRouteLifecycle() {
    if (!IS_WEB_EXT) return true;
    var onEd = isWebEditorRoute();
    if (onEd === webRouteActive) return onEd;
    webRouteActive = onEd;
    if (!onEd) {
      // B4: Leaving /editor/2d via SPA navigation -> stop all active plugins & clear stale canvas references
      state.plugins.forEach(function (pl) {
        if (pl && typeof pl.stop === 'function') safe(function () { pl.stop(api); });
      });
      safe(function () { window.__emFabric = null; });
      if (host.open) togglePanel(false);
    } else {
      state.plugins.forEach(function (pl) {
        if (pl && isEnabled(pl.id) && typeof pl.start === 'function') safe(function () { pl.start(api); });
      });
    }
    return onEd;
  }

  function syncGate() {
    var p = pageName();
    var ok = IS_WEB_EXT ? syncWebRouteLifecycle() : (p !== 'login');
    var fab = host.shadow && host.shadow.querySelector('#em-fab');
    if (host.root && host.root.style.visibility === 'hidden') host.root.style.visibility = '';
    var hasRailEntry = false;
    if (p === 'editor2d' || p === '2dStudio') {
      if (document.getElementById('em-pf-focus-pill')) {
        hasRailEntry = true;
      } else {
        var rh = document.getElementById('em-rail-host');
        var rEl = rh && rh.isConnected && rh.style.display !== 'none' && rh.shadowRoot && rh.shadowRoot.querySelector('#rail');
        if (rEl && rEl.style.display !== 'none') {
          var rr = rEl.getBoundingClientRect();
          if (rr.width > 10 && rr.height > 10) hasRailEntry = true;
        }
      }
    }
    var mascotOwnsFab = !!(window.__EM_MASCOT && typeof window.__EM_MASCOT.replacesFab === 'function' && window.__EM_MASCOT.replacesFab());
    var showFab = ok && !hasRailEntry && !mascotOwnsFab;
    if (fab) {
      fab.style.display = showFab ? '' : 'none';
      if (fab.style.visibility === 'hidden') fab.style.visibility = '';
      if (showFab) applyFabPos(fab);
    }
    if (host.panel && host.panel.style.visibility === 'hidden') host.panel.style.visibility = '';
    bindPanelUI();
    if (!ok && host.open) togglePanel(false);
    if (!ok && host.panel) host.panel.style.display = 'none';
  }

  var gateTicker, hookTimer;
  function boot() {
    ensureHost();
    safe(hookBridge);
    var plugins = state.plugins.slice();
    state.ready = true;
    emit('ready', api);
    plugins.forEach(function (pl) {
      var wasRunning = previousState && previousState.ready && inherited.indexOf(pl) !== -1
        && oldEnabled[pl.id] && pl !== restartInk;
      if (isEnabled(pl.id) && !wasRunning) safe(function () { pl.start && pl.start(api); });
      else if (!isEnabled(pl.id) && wasRunning) safe(function () { pl.stop && pl.stop(api); });
    });
    syncLabCard();
    safe(function () {
      var compat = window.EM505;
      if (compat && compat.actions && typeof compat.actions.render === 'function') compat.actions.render();
    });
    emit('plugin:toggle', { id: 'craft-forge', enabled: isEnabled('craft-forge') });
    emit('plugin:toggle', { id: 'magic-height', enabled: isEnabled('magic-height') });
    // 关闭已停用实例（不重跑其余插件），防止刷新后出现面板/浮标。
    later(function () {
      [['img-enhance', window.__EM_ENHANCE], ['snap-align', window.__EM_SNAP], ['psd-layers-native', null]].forEach(function (row) {
        if (isEnabled(row[0])) return;
        var api = row[1];
        var node = api ? api.host && api.host.node : row[0] === 'psd-layers-native' && document.getElementById('em-psd-pill');
        if (!node || !node.isConnected) return;
        var def = state.plugins.find(function (p) { return p.id === row[0]; });
        if (def && def.stop) safe(function () { def.stop(window.EM); });
      });
    }, 250);
    syncGate();
    later(probeEnginePill, 350);
    gateTicker = every(800, function () { safe(hookBridge); syncGate(); if (host.open && host.diag.open) syncDiagnostics(); });
  }

  function readyToBoot() { later(boot, 200); }
  function dispose() {
    if (disposed) return;
    disposed = true;
    // B4: Stop all registered plugins cleanly on runtime teardown
    state.plugins.forEach(function (pl) {
      if (pl && typeof pl.stop === 'function') safe(function () { pl.stop(api); });
    });
    window.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('DOMContentLoaded', readyToBoot);
    sweepTimers.forEach(clearTimeout);
    if (stopSweep) stopSweep();
    clearInterval(hookTimer);
    if (gateTicker) gateTicker.stop();
    localIntervals.forEach(function (id) { clearInterval(id); });
    localIntervals.clear();
    deferred.forEach(function (id) { clearTimeout(id); });
    deferred.clear();
    if (host.unbindEsc) host.unbindEsc();
    if (host.unbindDock) host.unbindDock();
    if (host.drag) host.drag.destroy();
    if (host.root) host.root.remove();
    var topToast = document.getElementById('em-global-toast-top');
    if (topToast) topToast.remove();
    host.root = host.shadow = host.panel = host.rows = host.diag = host.log = host.ui = host.drag = host.unbindEsc = host.unbindDock = null;
    host.open = false;
    if (window.__EM_BRIDGE_DISPATCH__ === dispatch) window.__EM_BRIDGE_DISPATCH__ = null;
  }

  // 老版未挂钩的 function bridge 可能已被墨水插件包装。先拆掉旧包装，
  // 启动时再安装通道插件，停用通道后也不会丢掉 runtime 日志。
  var restartInk = null, inkWasOpen = false;
  if (previousState && previousState.ready && oldEnabled['ink-channels'] &&
      window.anker_msg && !window.anker_msg.__emHooked) {
    restartInk = inherited.filter(function (p) { return p.id === 'ink-channels'; })[0];
    if (restartInk) safe(function () {
      var ink = window.__EM_INK;
      inkWasOpen = !!(ink && ink.state && ink.state.open);
      restartInk.stop(api);
    });
  }
  if (CAP.nativeBridge) {
    safe(hookBridge);
    hookTimer = setInterval(function () {
      if (safe(hookBridge)) clearInterval(hookTimer);
    }, 120);
    later(function () { clearInterval(hookTimer); }, 60000);
  }
  if (IS_WEB_EXT) {
    window.addEventListener('popstate', syncGate);
    window.addEventListener('pageshow', syncGate);
    window.addEventListener('pagehide', function () {
      if (webRouteActive) {
        webRouteActive = false;
        state.plugins.forEach(function (pl) {
          if (pl && typeof pl.stop === 'function') safe(function () { pl.stop(api); });
        });
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', readyToBoot, { once: true });
  else readyToBoot();

  window.__EM_RUNTIME__ = true;
  Object.defineProperty(api, 'capabilities', { value: CAP, writable: false, configurable: false, enumerable: true });
  Object.defineProperty(api, 'getStaticAssets', { value: function () { return STATIC_ASSETS; }, writable: false, configurable: false });
  api.probeBridge = probeEnginePill;
  api.getBridgeBase = getBridgeBase;
  api.__emRuntime = true;          // 幂等标记：注入器据此跳过重复注入
  window.EM = api;
  console.log('[EM] plugin runtime ' + VERSION + ' (' + CAP.target + ') loaded on ' + pageName());
})();
