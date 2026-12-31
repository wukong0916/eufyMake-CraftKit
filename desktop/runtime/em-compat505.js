/*!
 * eufyMake Studio 5.0.5 适配层 (EM Compat 505)
 * ---------------------------------------------------------------
 * 作用：把 4.x 时代插件对宿主 DOM/内部结构的假设，翻译成 5.0.5 的语义定位。
 *   1. page()          —— 页面判定（5.x 首页是远程 /localIndex/?page=…，编辑器是 /editor/2d）
 *   2. find.*          —— 工作区 / 画布容器 / 右侧面板 的语义定位（不写死 CSS module 哈希）
 *   3. actions         —— 自带的快捷操作条（左侧竖排），不依赖宿主工具栏结构
 *   4. patchPlugins()  —— 给旧插件补上 5.0.5 的挂载点（宿主工具栏已重构，旧启发式失效）
 */
(function () {
  'use strict';
  var VERSION = '2.9.8';
  /* 版本幂等：同版本直接返回；新版本覆盖旧实例（否则软注入永远装不上新 compat）。 */
  var prev = window.__EM505__;
  if (prev && prev.version === VERSION) return;
  if (prev && typeof prev.__dispose === 'function') { try { prev.__dispose(); } catch (e) {} }

  function safe(fn, fallback) { try { return fn(); } catch (e) { return fallback; } }
  function q(sel, root) { try { return (root || document).querySelector(sel); } catch (e) { return null; } }
  function qa(sel, root) { try { return [].slice.call((root || document).querySelectorAll(sel)); } catch (e) { return []; } }
  function cls(el) { return el && typeof el.className === 'string' ? el.className : ''; }
  function has(el, re) { return !!el && re.test(cls(el)); }

  /* ------------------------------------------------------------ 页面判定 */
  function page() {
    var p = location.pathname || '';
    var s = location.search || '';
    if (/\/editor\/2d\b/.test(p)) {
      // 高度图（浮雕纹理）子页：宿主用 bit7v 系列类名，跨版本稳定。
      // 注意：只认高度图专属节点，_workspace_bit7v_1 会被本层的别名机制污染，不能作为判据。
      if (q('[class*="_displayCanvas_bit7v_"]') || q('[class*="_canvas3D_bit7v_"]') || q('[class*="_settingsPanel_bit7v_"]')) return 'height';
      return 'editor2d';
    }
    if (/loginvms|login/i.test(p)) return 'login';
    if (/\/localIndex\b/.test(p)) {
      var m = /[?&]page=([a-z0-9_]+)/i.exec(s);
      return m ? m[1] : 'localIndex';
    }
    if (/web_res|resources\/web\/dist/.test(location.href)) {
      var m2 = /[?&]page=([a-z0-9_]+)/i.exec(s);
      return m2 ? m2[1] : (/web_res/.test(p) ? '2dStudio' : 'offline');
    }
    return 'other';
  }

  /* ---------------------------------------------------- 语义定位（find） */
  function workspace() {
    return q('.uiCenterWrapWorkspace') || q('[class*="_workspace_"]') || q('[class*="_workspace_bit7v_"]') || null;
  }
  function canvasBox() {
    return q('[class*="_canvasBox_"]') || (function () {
      var c = q('canvas.lower-canvas');
      return c ? c.closest('div') : null;
    })();
  }
  function rightPanel() {
    return q('[class*="_craftPanel_"]') || q('[class*="_settingsPanel_"]') ||
      q('[class*="_positionPanel_"]') || q('[class*="_panel_"]');
  }
  function isAliveFabric(c) {
    return safe(function () {
      return !!(c && !c.disposed && !c.destroyed && typeof c.getObjects === 'function' &&
        typeof c.getActiveObject === 'function' && typeof c.requestRenderAll === 'function' &&
        c.upperCanvasEl && c.upperCanvasEl.isConnected);
    }, false);
  }

  function scoreMc(c) {
    if (!isAliveFabric(c)) return -1;
    return safe(function () {
      var rect = c.upperCanvasEl.getBoundingClientRect();
      var w = rect.width, h = rect.height;
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return -1;
      var weight = 1;
      if (c.lowerCanvasEl && c.lowerCanvasEl.isConnected) weight += 0.15;
      if (safe(function () { return c.getObjects().length; }, 0)) weight += 0.10;
      if (safe(function () { return c.getActiveObject(); }, null)) weight += 0.10;
      return w * h * weight * (w < 100 || h < 100 ? 0.15 : 1);
    }, -1);
  }

  function fabric() {
    var cached = safe(function () { return window.__emFabric; });
    if (scoreMc(cached) > 0) return cached;
    var best = null, bestScore = 0, candidates = new Set();
    function take(c) {
      if (!c || (typeof c !== 'object' && typeof c !== 'function') || candidates.has(c)) return;
      candidates.add(c);
      var score = scoreMc(c);
      if (score > bestScore) { best = c; bestScore = score; }
    }
    function get(obj, key) { return safe(function () { return obj && obj[key]; }); }
    function inspect(value) {
      take(value);
      if (!value || typeof value !== 'object') return;
      take(get(value, 'current'));
      take(get(value, 'canvas'));
      take(get(value, 'fabricCanvas'));
    }

    Object.getOwnPropertyNames(window).forEach(function (key) { take(get(window, key)); });
    qa('canvas').forEach(function (canvas) { take(get(canvas, '__fabric')); take(get(canvas, 'fabric')); });

    var stack = [], seen = new Set(), visited = 0;
    var nodes = document.getElementsByTagName('*');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      Object.keys(node).forEach(function (key) {
        if (key.indexOf('__reactContainer$') !== 0 && key !== '_reactRootContainer') return;
        var root = get(node, key);
        if (root) stack.push(get(root, 'current') || get(get(root, '_internalRoot'), 'current') ||
          (root.tag === 3 && get(root.stateNode, 'current')) || root);
      });
    }
    while (stack.length && visited < 5000) {
      var f = stack.pop();
      if (!f || seen.has(f)) continue;
      seen.add(f);
      visited++;
      inspect(f.stateNode);
      var props = f.memoizedProps;
      if (props && typeof props === 'object') {
        Object.keys(props).forEach(function (key) { if (key !== 'children') inspect(get(props, key)); });
      }
      var st = f.memoizedState;
      for (var j = 0; st && j < 24; j++, st = st.next) {
        inspect(st);
        inspect(st.memoizedState);
      }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    safe(function () { window.__emFabric = best; });
    return best;
  }

  /* 给未来版本兜底：把旧哈希别名补到新元素上（默认关闭——5.0.5 的哈希没变，
     别名反而会污染 page() 判定；需要时把条目加回即可） */
  var ALIAS = [];
  function applyAliases() {
    ALIAS.forEach(function (pair) {
      var el = pair[0]();
      if (el && !has(el, new RegExp('(^|\\s)' + pair[1] + '(\\s|$)')) && !q('.' + pair[1])) {
        el.classList.add(pair[1]);
      }
    });
  }

  /* ------------------------------------------------------ 左侧快捷条（按开源上手门槛由浅入深排序 · 中英双语）
     1. lite   : 零配置开箱即用（背景 / 快照 / 实边 / 导出 / 专注）
     2. hybrid : 通用进阶（对齐 / 分层，Lite 直接可用，可选本机桥增强）
     3. pro    : 本地 GPU 引擎（浮雕 / 超清）
     4. manage : 总控台入口 */
  var defs = [
    ['snap-align', '对齐', 'align', 'lite', 'snap-align', 'Align'],
    ['snapshot-vault', '快照', 'camera', 'lite', 'snapshot-vault', 'Snap'],
    ['tight-bounds', '实边', 'bounds', 'lite', 'tight-bounds', 'Edge'],
    ['canvas-bg', '背景', 'backdrop', 'lite', 'canvas-bg', 'BG'],
    ['psd-layers-import', '分层', 'psd', 'hybrid', 'psd-layers-native', 'PSD'],
    ['perf-focus', '专注', 'focus', 'hybrid', 'perf-focus', 'Focus'],
    ['craft-forge', '浮雕', 'relief', 'pro', 'craft-forge', 'Relief'],
    ['img-enhance', '超清', 'enhance', 'pro', 'img-enhance', 'HD AI'],
    ['em-panel', '插件', 'sliders', 'manage', null, 'Plugins'],
  ];
  var REJECT_RAIL_IDS = {
    'img-doctor': 1, 'img-upscale': 1, 'ps2026-bridge': 1,
    'magic-height': 1, 'magic-eraser': 1, 'hd-export': 1,
    'lineart-forge': 1, 'ink-channels': 1, 'edge-wall-color': 1, 'em-refresh-ui': 1
  };
  var meta = Object.create(null);
  var ACTION_PLUGIN_MAP = Object.create(null);
  defs.forEach(function (row, i) {
    meta[row[0]] = { short: row[1], shortEn: row[5] || row[1], icon: row[2], group: row[3], order: i };
    ACTION_PLUGIN_MAP[row[0]] = row[4] || row[0];
  });
  function railLang() { return (window.EM && typeof window.EM.getLang === 'function') ? window.EM.getLang() : 'zh'; }
  var groups = ['lite', 'hybrid', 'pro', 'manage'];
  var host = { root: null, rail: null, head: null, toggle: null, upBtn: null, dnBtn: null, items: null, foot: null, actions: new Map(), buttons: new Map(), visibleRows: 4, stride: 34 };
  var suppressed = new Set(), deferred = new Set(), disposed = false, offReady;
  var collapsed = safe(function () { return localStorage.getItem('em_rail_collapsed') === '1'; }, false);
  var railPages = ['editor2d', '2dStudio'];
  function later(fn, ms) {
    var id = setTimeout(function () { deferred.delete(id); if (!disposed) fn(); }, ms);
    deferred.add(id);
    return id;
  }

  var RAIL_CSS = [
    ':host{all:initial}',
    '#rail{box-sizing:border-box;position:fixed;width:54px;left:5px;top:8px;',
    'display:flex;flex-direction:column;align-items:center;gap:0;padding:3px;max-height:calc(100vh - 16px);',
    'background:rgba(255,255,255,.98);border:1px solid var(--em-border,#e5e7eb);border-radius:11px;',
    'box-shadow:0 2px 10px rgba(15,23,42,.07);pointer-events:auto;',
    'user-select:none;cursor:grab}',
    '#rail.dragging,#rail.dragging .em-rail-toggle{cursor:grabbing}',
    '#rail.collapsed{width:30px;padding:3px;border-radius:8px;box-shadow:0 1px 4px rgba(15,23,42,.08)}',
    '.em-rail-head{width:100%;flex:none;display:flex;justify-content:center;padding-bottom:2px;margin-bottom:1px;border-bottom:1px solid #eef0f3}',
    '#rail.collapsed .em-rail-head{padding-bottom:0;margin-bottom:0;border-bottom:0}',
    '.em-rail-step{box-sizing:border-box;width:100%;height:11px!important;min-height:0!important;max-height:11px!important;border:0!important;background:transparent!important;color:#94a3b8;',
    'margin:0;padding:0!important;border-radius:4px;flex:0 0 11px;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:background .12s,color .12s,opacity .12s}',
    '.em-rail-step:hover:not(.dim){background:#f1f5f9!important;color:#1f2329}',
    '.em-rail-step.dim{opacity:.24;cursor:default}',
    '.em-rail-step[hidden]{display:none!important}',
    '.em-rail-step svg{display:block;pointer-events:none}',
    '.em-rail-items{display:flex;flex-direction:column;align-items:center;gap:1px;width:100%;flex:0 0 auto;min-height:0;overflow-y:auto;overflow-x:hidden;scrollbar-width:none;scroll-snap-type:y mandatory;scroll-behavior:smooth}',
    '.em-rail-items::-webkit-scrollbar{display:none}',
    '.em-rail-items[hidden]{display:none}',
    '.em-rail-foot{display:flex;flex-direction:column;align-items:center;flex:none;width:100%;padding-top:2px;margin-top:2px;border-top:1px solid #eef0f3}',
    '.em-rail-foot[hidden]{display:none}',
    '.em-act,.em-rail-toggle{box-sizing:border-box;border:0;background:transparent;color:var(--em-text-sub,#5c6370);',
    'margin:0;padding:0;border-radius:7px;flex:none;display:flex;align-items:center;justify-content:center;',
    'transition:background .12s,color .12s}',
    '.em-rail-toggle{width:100%;height:17px;min-height:0;touch-action:none;cursor:grab}',
    '#rail.collapsed .em-rail-toggle{height:22px}',
    '.em-act{position:relative;width:46px;height:32px;flex-direction:column;gap:2px;cursor:pointer;scroll-snap-align:start}',
    '#rail.compact .em-act{height:28px;gap:1px}',
    '.em-act.group-start::before{content:"";position:absolute;top:-1.5px;left:9px;right:9px;height:1px;background:#e6eaf0;pointer-events:none}',
    '.em-act.has-dot::after{content:"";position:absolute;top:2.5px;right:5px;width:5px;height:5px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 1.5px #fff}',
    '.em-act:hover,.em-act:active,.em-rail-toggle:hover,.em-rail-toggle:active{background:var(--em-bg-subtle,#f4f6f8);color:var(--em-text,#1f2329)}',
    '.em-act.on{background:var(--em-acc-bg,#eaf8ee);color:var(--em-acc-fg,#15803d)}',
    '.em-act svg,.em-rail-toggle svg{display:block;pointer-events:none}',
    '.em-act span{font:500 9.5px/1 var(--em-font,-apple-system,"Microsoft YaHei",sans-serif);pointer-events:none;letter-spacing:.1px}',
    '#rail.compact .em-act span{font-size:9px}',
  ].join('');

  var POS_KEY = 'em_rail_pos_v2';
  var VIEWPORT_HEIGHT = 'calc(100vh - 16px)';
  function loadPos() {
    var p = safe(function () { return JSON.parse(localStorage.getItem(POS_KEY)); });
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
  }

  function detectSidebarSlot() {
    if (document.documentElement.dataset.emFocus === '1') {
      return { x: 6, gapTop: 56, gapBottom: Math.max(240, window.innerHeight - 16) };
    }
    var bar = q('[class*="_tabLeft_"]');
    if (!bar) {
      var menu = q('.menu-list-container');
      bar = menu && menu.parentElement;
    }
    var r = visibleRect(bar);
    var gapTop, gapBottom;
    if (!r || r.width < 44 || r.width > 96 || r.height <= 200) {
      gapTop = Math.min(500, Math.round(window.innerHeight * 0.46));
      return { x: 6, gapTop: gapTop, gapBottom: Math.max(gapTop + 180, window.innerHeight - 76) };
    }
    // 大型布局容器本身不占位；只收集栏内可见的小块，排除向右滑出的抽屉内容。
    var blocks = [], start = r.top + 4, end = r.bottom - 4;
    function collect(el) {
      var b = el.getBoundingClientRect();
      if (b.left >= r.right + 12 || b.right <= r.left || b.bottom <= start || b.top >= end) return;
      var css = getComputedStyle(el);
      if (css.display === 'none' || css.visibility === 'hidden' || parseFloat(css.opacity || '1') === 0) return;
      if (b.height > 150 && el.children.length) {
        Array.prototype.forEach.call(el.children, collect);
      } else if (b.width > 8 && b.height > 8) {
        blocks.push([Math.max(start, b.top), Math.min(end, b.bottom)]);
      }
    }
    Array.prototype.forEach.call(bar.children, collect);
    blocks.sort(function (a, b) { return a[0] - b[0]; });
    gapTop = gapBottom = start;
    var cursor = start;
    blocks.push([end, end]);
    blocks.forEach(function (pair) {
      if (pair[0] - cursor > gapBottom - gapTop) { gapTop = cursor; gapBottom = pair[0]; }
      cursor = Math.max(cursor, pair[1]);
    });
    if (gapBottom - gapTop <= 100) {
      gapTop = qa('.menu-item', bar).reduce(function (max, item) {
        var b = item.getBoundingClientRect();
        return b.width && b.height ? Math.max(max, b.bottom) : max;
      }, 0) || 520;
      gapBottom = window.innerHeight - 76;
    }
    var railWidth = host.rail.getBoundingClientRect().width || (collapsed ? 36 : 52);
    return { x: Math.max(2, Math.round(r.left + (r.width - railWidth) / 2)), gapTop: gapTop, gapBottom: gapBottom };
  }

  function clampRailPos(x, y) {
    var rail = host.rail;
    if (!rail) return null;
    var rect = rail.getBoundingClientRect();
    if (!rect.width) return null;
    if (!Number.isFinite(x)) x = rect.left;
    if (!Number.isFinite(y)) y = rect.top;
    var left = Math.round(Math.max(2, Math.min(x, Math.max(2, window.innerWidth - rect.width - 4))));
    var top = Math.round(Math.max(8, Math.min(y, Math.max(8, window.innerHeight - rect.height - 8))));
    rail.style.left = left + 'px';
    rail.style.top = top + 'px';
    rail.style.transform = 'none';
    return { x: left, y: top };
  }

  function syncStepButtons() {
    if (!host.items || !host.upBtn || !host.dnBtn) return;
    var overflow = !collapsed && (host.items.scrollHeight > host.items.clientHeight + 3);
    host.upBtn.hidden = !overflow;
    host.dnBtn.hidden = !overflow;
    if (!overflow) return;
    var atTop = host.items.scrollTop <= 2;
    var atBot = host.items.scrollTop + host.items.clientHeight >= host.items.scrollHeight - 2;
    host.upBtn.classList.toggle('dim', atTop);
    host.dnBtn.classList.toggle('dim', atBot);
  }

  function applyRailViewportHeight(avail) {
    if (!host.rail || !host.items) return;
    if (collapsed) {
      host.rail.classList.remove('compact');
      host.items.style.height = '';
      if (host.upBtn) host.upBtn.hidden = true;
      if (host.dnBtn) host.dnBtn.hidden = true;
      return;
    }
    var count = host.items.childElementCount;
    var compact = avail < 190;
    host.rail.classList.toggle('compact', compact);
    var rowH = compact ? 28 : 32;
    var rowGap = 1;
    var stride = rowH + rowGap;
    host.stride = stride;
    var hasFoot = !!(host.foot && !host.foot.hidden && host.foot.childElementCount);
    var headH = 20; // 17px toggle + 2px pad + 1px border
    var footH = hasFoot ? (rowH + 5) : 0; // rowH + 2px pad + 2px margin + 1px border
    var padBorder = 8; // 3px*2 pad + 1px*2 border
    var chromeNoStep = headH + footH + padBorder;
    var naturalItemsH = count > 0 ? (count * stride - rowGap) : 0;

    if (naturalItemsH + chromeNoStep <= avail || count <= 1) {
      host.visibleRows = Math.max(1, count);
      host.items.style.height = naturalItemsH ? (naturalItemsH + 'px') : '';
      if (host.upBtn) host.upBtn.hidden = true;
      if (host.dnBtn) host.dnBtn.hidden = true;
    } else {
      var stepChrome = 22; // 11px up + 11px down
      var maxItemsAvail = Math.max(rowH, avail - chromeNoStep - stepChrome);
      var rows = Math.max(1, Math.min(count, Math.floor((maxItemsAvail + rowGap) / stride)));
      host.visibleRows = rows;
      host.items.style.height = (rows * stride - rowGap) + 'px';
      // 滚轮或缩放后把 scrollTop 贴齐到整行槽位，绝不出现半截图标
      var snapped = Math.round(host.items.scrollTop / stride) * stride;
      if (Math.abs(host.items.scrollTop - snapped) > 1) host.items.scrollTop = snapped;
    }
    syncStepButtons();
  }

  function positionRail() {
    var rail = host.rail;
    if (!rail || rail.classList.contains('dragging')) return;
    var inFocus = document.documentElement.dataset.emFocus === '1';
    var p = inFocus ? null : loadPos();
    if (p) {
      rail.style.height = '';
      rail.style.maxHeight = VIEWPORT_HEIGHT;
      applyRailViewportHeight(Math.max(160, window.innerHeight - 20));
      clampRailPos(p.x, p.y);
      return;
    }
    var slot = detectSidebarSlot(), gapTop = slot.gapTop, gapBottom = slot.gapBottom;
    var avail = Math.max(64, gapBottom - gapTop - 6);
    rail.style.height = '';
    rail.style.maxHeight = Math.max(120, avail) + 'px';
    applyRailViewportHeight(avail);
    var h = rail.getBoundingClientRect().height;
    var y = (inFocus || collapsed) ? (gapTop + (inFocus ? 0 : 8)) : Math.round((gapTop + gapBottom - h) / 2);
    clampRailPos(slot.x, Math.max(gapTop, Math.min(y, Math.max(gapTop, gapBottom - h - 4))));
  }

  function resetPos() {
    safe(function () { localStorage.removeItem(POS_KEY); });
    if (host.rail) {
      host.rail.style.left = host.rail.style.top = host.rail.style.maxHeight = host.rail.style.height = '';
      host.rail.__sig = '';
    }
    render();
  }
  function syncPanels() {
    var ui = window.EMUI;
    if (ui && typeof ui.scan === 'function') ui.scan();
  }
  function setCollapsed(next, opts) {
    var v = !!next;
    var changed = collapsed !== v;
    collapsed = v;
    if (!(opts && opts.silentPersist) && document.documentElement.dataset.emFocus !== '1') {
      safe(function () { localStorage.setItem('em_rail_collapsed', collapsed ? '1' : '0'); });
    }
    if (collapsed && window.EMUI && typeof window.EMUI.closeDocked === 'function') {
      safe(function () { window.EMUI.closeDocked(); });
    }
    render();
    if (changed) syncPanels();
    safe(function () { if (window.__EM_PF && typeof window.__EM_PF.syncPill === 'function') window.__EM_PF.syncPill(); });
    return collapsed;
  }

  function ensureRail() {
    if (host.root && host.root.isConnected) return host.root;
    if (disposed || !document.body) return null;
    var stale = document.getElementById('em-rail-host');
    if (stale) stale.remove();
    var root = document.createElement('div');
    root.id = 'em-rail-host';
    root.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000';
    var sh = root.attachShadow({ mode: 'open' });
    sh.innerHTML = '<style>' + RAIL_CSS + '</style><div id="rail">' +
      '<div class="em-rail-head"><button type="button" class="em-rail-toggle" aria-controls="em-rail-items"></button></div>' +
      '<button type="button" class="em-rail-step" id="em-rail-up" hidden title="上一页插件" aria-label="上一页插件">' +
        '<svg width="10" height="7" viewBox="0 0 10 7" fill="none"><path d="M1.5 5.2L5 1.8L8.5 5.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '</button>' +
      '<div class="em-rail-items" id="em-rail-items" title="滚轮或点上下箭头切换整页插件"></div>' +
      '<button type="button" class="em-rail-step" id="em-rail-dn" hidden title="下一页插件" aria-label="下一页插件">' +
        '<svg width="10" height="7" viewBox="0 0 10 7" fill="none"><path d="M1.5 1.8L5 5.2L8.5 1.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '</button>' +
      '<div class="em-rail-foot" id="em-rail-foot"></div></div>';
    document.body.appendChild(root);
    host.root = root;
    host.rail = sh.querySelector('#rail');
    host.head = sh.querySelector('.em-rail-head');
    host.toggle = sh.querySelector('.em-rail-toggle');
    host.upBtn = sh.querySelector('#em-rail-up');
    host.dnBtn = sh.querySelector('#em-rail-dn');
    host.items = sh.querySelector('.em-rail-items');
    host.foot = sh.querySelector('.em-rail-foot');
    function stepScroll(dir) {
      if (!host.items) return;
      var pageDelta = Math.max(1, host.visibleRows || 4) * (host.stride || 34);
      var maxTop = Math.max(0, host.items.scrollHeight - host.items.clientHeight);
      var next = Math.max(0, Math.min(maxTop, Math.round((host.items.scrollTop + dir * pageDelta) / (host.stride || 34)) * (host.stride || 34)));
      host.items.scrollTo({ top: next, behavior: 'smooth' });
    }
    host.upBtn.addEventListener('click', function (ev) { ev.stopPropagation(); stepScroll(-1); });
    host.dnBtn.addEventListener('click', function (ev) { ev.stopPropagation(); stepScroll(1); });
    host.items.addEventListener('wheel', function (ev) {
      if (host.items.scrollHeight <= host.items.clientHeight + 3) return;
      ev.preventDefault();
      var dir = ev.deltaY > 0 ? 1 : -1;
      var stride = host.stride || 34;
      var maxTop = Math.max(0, host.items.scrollHeight - host.items.clientHeight);
      var curRow = Math.round(host.items.scrollTop / stride);
      var nextTop = Math.max(0, Math.min(maxTop, (curRow + dir) * stride));
      host.items.scrollTo({ top: nextTop, behavior: 'smooth' });
    }, { passive: false });
    host.items.addEventListener('scroll', syncStepButtons, { passive: true });
    host.buttons.clear();
    // 单击折叠会改变按钮的纵坐标；等双击窗口过去后再移动它。
    var clickTimer;
    function cancelClick() { clearTimeout(clickTimer); deferred.delete(clickTimer); }
    function flip() {
      setCollapsed(!collapsed);
    }
    host.toggle.addEventListener('click', function (ev) {
      cancelClick();
      if (!ev.detail) flip();
      else if (ev.detail === 1) clickTimer = later(flip, 300);
    });
    host.toggle.addEventListener('dblclick', function (ev) {
      ev.preventDefault();
      cancelClick();
      resetPos();
    });
    bindRailDrag();
    return root;
  }

  function bindRailDrag() {
    var rail = host.rail, drag, suppressClick = false;
    rail.addEventListener('pointerdown', function (ev) {
      if (drag || ev.button !== 0 || ev.target.closest('.em-act') || ev.target.closest('.em-rail-step')) return;
      suppressClick = false;
      var rect = rail.getBoundingClientRect();
      drag = { id: ev.pointerId, startX: ev.clientX, startY: ev.clientY,
        origLeft: rect.left, origTop: rect.top, moved: false };
      safe(function () { ev.target.setPointerCapture(ev.pointerId); });
    });
    rail.addEventListener('pointermove', function (ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      var dx = ev.clientX - drag.startX, dy = ev.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.abs(dx) + Math.abs(dy) < 3) return;
        drag.moved = true;
        rail.classList.add('dragging');
        rail.style.height = '';
        rail.style.maxHeight = VIEWPORT_HEIGHT;
      }
      clampRailPos(drag.origLeft + dx, drag.origTop + dy);
    });
    function up(ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      var moved = drag.moved;
      drag = null;
      rail.classList.remove('dragging');
      if (moved) {
        suppressClick = true;
        later(function () { suppressClick = false; }, 0);
        var pt = clampRailPos();
        if (pt) safe(function () { localStorage.setItem(POS_KEY, JSON.stringify(pt)); });
        syncPanels();
      }
    }
    rail.addEventListener('pointerup', up);
    rail.addEventListener('pointercancel', up);
    rail.addEventListener('lostpointercapture', up);
    rail.addEventListener('click', function (ev) {
      if (suppressClick && ev.detail) { ev.preventDefault(); ev.stopImmediatePropagation(); }
    }, true);
  }

  function isActionEnabled(a) {
    if (a.id === 'em-panel' || a.id === 'em-refresh-ui') return true;
    var pid = a.pluginId || ACTION_PLUGIN_MAP[a.id] || a.id;
    var em = window.EM;
    var enabled = em && em.state && em.state.enabled;
    return !enabled || enabled[pid] !== false;
  }

  function isActionVisible(a, pg) {
    if (!isActionEnabled(a) || (a.page && a.page.indexOf(pg) < 0)) return false;
    // 纯前端 Lite 电脑（未连接本地 GPU 桥）自动折叠需要本地显卡引擎的侧栏入口，让左侧栏 6 项一屏排满零滚动；
    // 仍可在「插件总控台 → 全部」中查看。若用户手动打开了面板则保持显示。
    if (actionGroup(a) === 'pro' && window.__EM_BRIDGE_ONLINE__ === false) {
      return !!safe(function () { return a.active && a.active(); }, false);
    }
    return true;
  }
  function actionGroup(a) {
    return meta[a.id] ? meta[a.id].group : groups.indexOf(a.group) >= 0 ? a.group : 'edit';
  }
  function order(a) { return meta[a.id] ? meta[a.id].order : defs.length; }

  function makeButton(a, ui) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'em-act';
    b.setAttribute('data-em-act', a.id);
    b.title = a.label + (a.hint ? ' · ' + a.hint : '');
    var m = meta[a.id];
    var icon = (m && m.icon) || a.icon || 'dot';
    if (ui && ui.icon) b.innerHTML = ui.icon(icon, 16);
    var label = document.createElement('span');
    var isEn = railLang() === 'en';
    label.textContent = (m && (isEn ? m.shortEn : m.short)) || a.short || String(a.label).slice(0, isEn ? 6 : 2);
    b.appendChild(label);
    b.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (disposed || collapsed || lastModalBlocked || host.actions.get(a.id) !== a || !isActionVisible(a, page())) return;
      try {
        a.onClick();
      } catch (e) { if (window.EM && EM.toast) EM.toast(a.label + ' 出错: ' + (e && e.message)); }
      later(render, 80);
    });
    if (a.id === 'canvas-bg') {
      b.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (window.__EM_CANVAS_BG && typeof window.__EM_CANVAS_BG.toggleBar === 'function') {
          window.__EM_CANVAS_BG.toggleBar();
        }
      });
    }
    return b;
  }

  var PREVIEW = '[class*="_mockupPreviewModal_"],[class*="_imagePreviewOverlay_"],' +
    '[class*="_printTipDialogLayout_"],[class*="_snapshotModel_"]';
  var BACKDROP = '.MuiBackdrop-root:not(.MuiBackdrop-invisible),[class*="_modalOverlay_"],[class*="_dialogOverlay_"],[class*="_backdrop_"]';
  var FLOATING = 'div[id^="em-"],[data-em-mh-panel],[data-em-mh-colorwin],[data-em-magic-panel],[data-em-hdex-port-panel],[data-em-lineart-panel]';
  var modalHidden = new Map(), lastModalBlocked = false, lastPage = null;
  function visibleRect(el) {
    if (!el || !el.isConnected) return null;
    var style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') <= 0.04) return null;
    return el.getBoundingClientRect();
  }
  function isHostModalOpen(pg) {
    if (railPages.indexOf(pg || page()) < 0) return false;
    return qa(PREVIEW).some(function (el) {
      var r = visibleRect(el);
      return r && r.width > 240 && r.height > 180;
    }) || qa(BACKDROP).some(function (el) {
      if (/^em-/.test(el.id)) return false;
      var r = visibleRect(el);
      return r && r.width >= window.innerWidth * 0.45 && r.height >= window.innerHeight * 0.45;
    });
  }

  function syncModalEvasion(blocked) {
    if (!blocked) {
      modalHidden.forEach(function (value, el) { el.style.visibility = value; });
      modalHidden.clear();
      return;
    }
    if (host.root && host.root.style.display !== 'none') host.root.style.display = 'none';
    function hide(el) {
      if (!el || el.id === 'em-rail-host' || el.id === 'em-plugin-host' || el.id === 'em-toast') return;
      if (!modalHidden.has(el)) modalHidden.set(el, el.style.visibility);
      if (el.style.visibility !== 'hidden') el.style.visibility = 'hidden';
    }
    qa(FLOATING).forEach(hide);
  }

  /* ------------------------------------------------------ 上下文随手流程条（无面板打开时按场景主动递出下一步） */
  var FLOW_OFF_KEY = 'em_flow_bar_off_v1';
  var flowHost = {
    root: null, bar: null, sig: '', visible: false,
    disabled: safe(function () { return localStorage.getItem(FLOW_OFF_KEY) === '1'; }, false),
    mc: null, onEvt: null, onBusy: null, onIdle: null,
    snapSubMode: 'align', // 'align' | 'edit' (manual switch when snapshot is present)
    hideTimer: 0
  };
  var FLOW_CSS = [
    ':host{all:initial}',
    '#em-flow-bar{box-sizing:border-box;position:fixed;bottom:24px;left:80px;',
    'display:inline-flex;align-items:center;gap:4px;height:36px;padding:0 6px 0 10px;max-width:calc(100vw - 460px);',
    'background:rgba(255,255,255,.97);backdrop-filter:blur(8px);border:1px solid rgba(15,23,42,.11);border-radius:10px;',
    'box-shadow:0 4px 16px rgba(15,23,42,.10),0 1px 2px rgba(15,23,42,.05);pointer-events:auto;user-select:none;',
    'font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif;transition:opacity .15s}',
    '#em-flow-bar.busy{opacity:.42;pointer-events:none}',
    '#em-flow-bar[hidden]{display:none!important}',
    '.fb-tag{display:inline-flex;align-items:center;gap:4px;font:600 11px/1 inherit;color:#475569;padding-right:5px;border-right:1px solid #e5e7eb;white-space:nowrap}',
    '.fb-dot{width:6px;height:6px;border-radius:50%;background:#16a34a;flex:none}',
    '.fb-tag.design .fb-dot{background:#2563eb}',
    '.fb-tag.multi .fb-dot{background:#7c3aed}',
    '.fb-tag.empty .fb-dot{background:#64748b}',
    '.fb-btn{box-sizing:border-box;height:25px;padding:0 9px;border-radius:999px;border:1px solid #e2e8f0;background:#fff;color:#1f2329;',
    'font:600 11px/1 inherit;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:3px;transition:background .12s,border-color .12s,color .12s}',
    '.fb-btn:hover{background:#f1f5f9;border-color:#cbd5e1}',
    '.fb-btn.pri{background:#111827;border-color:#111827;color:#fff}',
    '.fb-btn.pri:hover{background:#1f2937}',
    '.fb-btn.ok{background:#ecfdf5;border-color:#86efac;color:#15803d}',
    '.fb-btn.ok:hover{background:#dcfce7}',
    '.fb-btn.sub{background:#f8fafc;border-color:#e2e8f0;color:#64748b}',
    '.fb-btn.sub:hover{background:#f1f5f9;color:#1f2329}',
    '.fb-x{box-sizing:border-box;width:21px;height:21px;margin-left:1px;border-radius:999px;border:0;background:transparent;color:#94a3b8;',
    'font:600 13px/1 inherit;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}',
    '.fb-x:hover{background:#f1f5f9;color:#334155}',
  ].join('');

  function isFlowDesignObj(o) {
    if (!o || o._emSnapHelper || o._emRegOutline || o._emCanvasBgHelper || o.isClipOutline || o._emSnapRefBg) return false;
    if (o.isWorkspaceBg || o.isBackgroundImage || o.isBgImage || o.isCameraBg) return false;
    if (/^(workspace|contour_)|WorkspaceBG/i.test(o.id || '')) return false;
    return o.selectable !== false || o.type === 'image' || o.type === 'group' || o.isSVG;
  }
  function isCanvasInteracting(mc) {
    if (!mc) return false;
    if (mc._currentTransform) return true;
    var dring = safe(function () { return mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.DringPlugin && mc.editor.pluginMap.DringPlugin.dragMode; }, false);
    return !!dring;
  }
  function hasFlowSnapshot(objs, mc) {
    // 严格识别真实相机快照/参考底图：绝不把抓手拖动画布（DringPlugin 临时设全图层 selectable=false）或锁定图层误判为快照！
    var dring = safe(function () { return mc && mc.editor && mc.editor.pluginMap && mc.editor.pluginMap.DringPlugin && mc.editor.pluginMap.DringPlugin.dragMode; }, false);
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      if (!o || o.type !== 'image' || o._emSnapHelper || o._emCanvasBgHelper || o.id === 'workspace') continue;
      if (o._emSnapRefBg || o.isBackgroundImage || o.isBgImage || o.isCameraBg) return true;
      if (/^workspace\d+-|snapshot|camera|bgimage/i.test(String(o.id || '') + String(o.name || ''))) return true;
      if (!dring && o.selectable === false && !o._isLock && !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(o.id || ''))) return true;
    }
    return false;
  }
  function anyPluginPanelOpen() {
    var em = window.EM;
    if (em && em.panel && em.panel.isOpen && em.panel.isOpen()) return true;
    var list = [
      window.__EM_SNAP, window.__EM_SNAP_VAULT, window.__EM_TIGHT_BOUNDS,
      window.__EM_CRAFT_FORGE, window.__EM_ENHANCE,
      em && em.magic, em && em.hdexport
    ];
    for (var i = 0; i < list.length; i++) {
      if (pluginOpen(list[i])) return true;
    }
    if (psdOpen()) return true;
    return false;
  }
  function isPluginOn(id) {
    var em = window.EM;
    return !em || typeof em.isEnabled !== 'function' || em.isEnabled(id);
  }
  function openSnapAndRun(fnName) {
    var sp = window.__EM_SNAP || (window.EM && window.EM.snap);
    if (!sp) return;
    if (!pluginOpen(sp) && typeof sp.open === 'function') sp.open();
    if (fnName && typeof sp[fnName] === 'function') {
      later(function () { safe(function () { sp[fnName](); }); }, 90);
    }
  }
  function ensureFlowBar() {
    if (flowHost.root && flowHost.root.isConnected) return flowHost.root;
    if (disposed || !document.body) return null;
    var stale = document.getElementById('em-flow-host');
    if (stale) stale.remove();
    var root = document.createElement('div');
    root.id = 'em-flow-host';
    root.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147482990;pointer-events:none';
    var sh = root.attachShadow({ mode: 'open' });
    sh.innerHTML = '<style>' + FLOW_CSS + '</style><div id="em-flow-bar" hidden></div>';
    document.body.appendChild(root);
    flowHost.root = root;
    flowHost.bar = sh.querySelector('#em-flow-bar');
    flowHost.sig = '';
    return root;
  }
  function positionFlowBar() {
    if (!flowHost.bar || flowHost.bar.hidden) return;
    var box = canvasBox();
    var r = visibleRect(box);
    var leftBase = (r && r.width > 260) ? Math.round(r.left + 16) : 78;
    // 若安可/E宝正好停靠在画布左下角区域，自动右让到小助手右侧，绝不重叠
    var mh = document.getElementById('em-mascot-buddy-host');
    var mw = mh && mh.isConnected && mh.style.display !== 'none' && mh.shadowRoot && mh.shadowRoot.getElementById('mb-wrap');
    if (mw) {
      var mr = visibleRect(mw);
      if (mr && mr.bottom > window.innerHeight - 130 && mr.left < leftBase + 260) {
        leftBase = Math.max(leftBase, Math.round(mr.right + 12));
      }
    }
    var barW = flowHost.bar.offsetWidth || 380;
    var rightLimit = (r && r.width > 260) ? Math.round(r.right - 430) : (window.innerWidth - 460);
    var narrow = (leftBase + barW > rightLimit);
    flowHost.bar.style.left = Math.max(74, Math.min(window.innerWidth - barW - 12, leftBase)) + 'px';
    flowHost.bar.style.bottom = narrow ? '68px' : '24px';
    flowHost.bar.style.maxWidth = Math.max(240, window.innerWidth - leftBase - 24) + 'px';
  }
  function renderFlowBar(pg, blocked) {
    if (disposed) return;
    var hide = flowHost.disabled || blocked || railPages.indexOf(pg) < 0 ||
      document.documentElement.dataset.emFocus === '1' || anyPluginPanelOpen();
    if (hide) {
      if (flowHost.bar && !flowHost.bar.hidden) { flowHost.bar.hidden = true; flowHost.visible = false; }
      return;
    }
    var mc = fabric();
    if (!mc || typeof mc.getObjects !== 'function') {
      if (flowHost.bar) { flowHost.bar.hidden = true; flowHost.visible = false; }
      return;
    }
    if (flowHost.mc !== mc) {
      if (flowHost.mc && typeof flowHost.mc.off === 'function') {
        if (flowHost.onEvt) {
          ['selection:created', 'selection:updated', 'selection:cleared', 'object:added', 'object:removed'].forEach(function (e) {
            safe(function () { flowHost.mc.off(e, flowHost.onEvt); });
          });
        }
        if (flowHost.onBusy) {
          ['object:moving', 'object:scaling', 'object:rotating'].forEach(function (e) {
            safe(function () { flowHost.mc.off(e, flowHost.onBusy); });
          });
        }
        if (flowHost.onIdle) safe(function () { flowHost.mc.off('mouse:up', flowHost.onIdle); });
      }
      flowHost.mc = mc;
      flowHost.onEvt = function () { later(function () { renderFlowBar(page(), lastModalBlocked); }, 35); };
      flowHost.onBusy = function () { if (flowHost.bar) flowHost.bar.classList.add('busy'); };
      flowHost.onIdle = function () {
        if (flowHost.bar) flowHost.bar.classList.remove('busy');
        later(function () { renderFlowBar(page(), lastModalBlocked); }, 45);
      };
      if (typeof mc.on === 'function') {
        ['selection:created', 'selection:updated', 'selection:cleared', 'object:added', 'object:removed'].forEach(function (e) {
          safe(function () { mc.on(e, flowHost.onEvt); });
        });
        ['object:moving', 'object:scaling', 'object:rotating'].forEach(function (e) {
          safe(function () { mc.on(e, flowHost.onBusy); });
        });
        safe(function () { mc.on('mouse:up', flowHost.onIdle); });
      }
    }
    // 拖动图片 / 缩放旋转 / 空格抓手平移画布时：冻结工具条当前状态并轻度淡化，绝不在拖拽中途跳变界面！
    var busyNow = isCanvasInteracting(mc);
    if (flowHost.bar) flowHost.bar.classList.toggle('busy', busyNow);
    if (busyNow) return;

    var objs = safe(function () { return mc.getObjects(); }, []) || [];
    var hasSnap = hasFlowSnapshot(objs, mc);
    if (!hasSnap) flowHost.snapSubMode = 'align';
    var designCount = 0;
    for (var i = 0; i < objs.length; i++) {
      if (isFlowDesignObj(objs[i]) && objs[i].visible !== false) designCount++;
    }
    var act = safe(function () { return mc.getActiveObject(); }, null);
    var selCount = 0;
    if (act) {
      if (/^activeSelection$/i.test(act.type || '') && typeof act.getObjects === 'function') {
        selCount = act.getObjects().filter(isFlowDesignObj).length;
      } else if (isFlowDesignObj(act)) {
        selCount = 1;
      }
    }
    var hasSel = selCount > 0;
    var isEn = railLang() === 'en';
    var proOn = window.__EM_BRIDGE_ONLINE__ === true;
    var sp = window.__EM_SNAP || (window.EM && window.EM.snap);
    var xrayOn = !!(sp && sp.state && sp.state.xray);
    var bgMode = (window.__EM_CANVAS_BG && typeof window.__EM_CANVAS_BG.getMode === 'function') ? window.__EM_CANVAS_BG.getMode() : 'white';
    var mode = '';
    var tag = '';
    var btns = [];

    if (hasSnap && (hasSel || designCount > 0) && sp && isPluginOn('snap-align') && !(flowHost.snapSubMode === 'edit' && hasSel)) {
      mode = 'align';
      tag = isEn ? 'Snap Align' : '快照对齐';
      btns.push({ id: 'fine', cls: 'pri', lbl: isEn ? 'Anchor Align' : '锚点对齐', tip: '打开精准对齐面板（锚点磁吸 / 微出血 / 自动对齐）', fn: function () { openSnapAndRun(null); } });
      btns.push({ id: 'center', cls: '', lbl: isEn ? 'Center' : '居中对齐', tip: '自动定心到材料几何中心（不改角度和尺寸）', fn: function () { openSnapAndRun('centerAlign'); } });
      btns.push({ id: 'level', cls: '', lbl: isEn ? 'Level' : '沿边拉平', tip: '自动识别下方材料直边并贴合角度', fn: function () { openSnapAndRun('levelToEdge'); } });
      if (proOn) {
        btns.push({ id: 'auto', cls: '', lbl: isEn ? 'Overprint' : '二次套印', tip: '已有印品二次高精度套印（严格锁 100% 尺寸）', fn: function () { openSnapAndRun('autoAlign'); } });
      }
      btns.push({ id: 'xray', cls: xrayOn ? 'ok' : '', lbl: isEn ? 'X-Ray' : '半透', tip: '快速开关半透叠看底材', fn: function () { if (typeof sp.toggleXray === 'function') sp.toggleXray(); renderFlowBar(pg, blocked); } });
      if (window.__EM_SNAP_VAULT && isPluginOn('snapshot-vault')) {
        btns.push({ id: 'vault', cls: '', lbl: isEn ? 'Save Snap' : '存快照', tip: '保存当前快照以便停印救回或跨画布复用', fn: function () { window.__EM_SNAP_VAULT.open(); } });
      }
      if (hasSel) {
        btns.push({ id: 'toedit', cls: 'sub', lbl: isEn ? 'Edit ⇄' : '修图 ⇄', tip: '临时切到图层修整工具（不影响已载入的快照）', fn: function () { flowHost.snapSubMode = 'edit'; renderFlowBar(pg, blocked); } });
      }
    } else if (hasSel) {
      var multi = selCount >= 2;
      mode = multi ? 'multi' : 'design';
      tag = multi ? (isEn ? (selCount + ' Layers') : ('已选 ' + selCount + ' 图')) : (isEn ? 'Quick Tools' : '图层快捷');
      if (hasSnap) {
        btns.push({ id: 'toalign', cls: 'ok', lbl: isEn ? '← Align' : '← 回对齐', tip: '切回实物快照精准对齐工具栏', fn: function () { flowHost.snapSubMode = 'align'; renderFlowBar(pg, blocked); } });
      }
      // 去掉与官方顶部浮条重复的「魔术擦 / 高清导出」，只保留高频独有功能
      if (!hasSnap && sp && isPluginOn('snap-align')) {
        btns.push({ id: 'align', cls: '', lbl: isEn ? 'Align' : '精准对齐', tip: '打开精准对齐（拍快照后自动识别底材）', fn: function () { openSnapAndRun(null); } });
      }
      if (window.__EM_TIGHT_BOUNDS && isPluginOn('tight-bounds')) {
        btns.push({
          id: 'trim',
          cls: multi ? 'pri' : '',
          lbl: multi ? (isEn ? 'Edge Align' : '实边拼版') : (isEn ? 'Edge/Trim' : '实边/去杂'),
          tip: multi ? '多图按真实图形实边拼版对齐与设间距' : '实边吸附对齐与透明空边去杂精裁',
          fn: function () { window.__EM_TIGHT_BOUNDS.open(); }
        });
      }
      if (!hasSnap && !multi && window.__EM_SNAP_VAULT && isPluginOn('snapshot-vault')) {
        btns.push({ id: 'vault', cls: '', lbl: isEn ? 'Snap Reuse' : '快照复用', tip: '停印一键救回或载入已存治具快照', fn: function () { window.__EM_SNAP_VAULT.open(); } });
      }
      if (window.__EM_CANVAS_BG && isPluginOn('canvas-bg')) {
        btns.push({ id: 'bg', cls: bgMode !== 'white' ? 'ok' : '', lbl: isEn ? 'BG' : '切背景', tip: '循环切换预览背景（纯白/棋盘/深灰/纯黑/绿幕绿/桃粉色）', fn: function () { window.__EM_CANVAS_BG.cycleMode(); renderFlowBar(pg, blocked); } });
      }
      if (!multi && proOn && window.__EM_ENHANCE && isPluginOn('img-enhance')) {
        btns.push({ id: 'up', cls: '', lbl: isEn ? 'AI HD' : 'AI超清', tip: '本地 GPU 无损超分去噪', fn: function () { window.__EM_ENHANCE.open(); } });
      }
      if (!multi && proOn && window.__EM_CRAFT_FORGE && isPluginOn('craft-forge')) {
        btns.push({ id: 'relief', cls: '', lbl: isEn ? '3D Relief' : '3D浮雕', tip: '本地一键生成纯几何 3D 浮雕高度图', fn: function () { window.__EM_CRAFT_FORGE.open(); } });
      }
    } else if (designCount === 0) {
      mode = 'empty';
      tag = isEn ? 'Quick Start' : '快速开始';
      if (window.__EM_PSD__ && isPluginOn('psd-layers-native')) {
        btns.push({ id: 'psd', cls: 'pri', lbl: isEn ? 'Import PSD' : '导入 PSD', tip: '无损导入多图层 PSD（保留蒙版与效果）', fn: function () { window.__EM_PSD__.open(); } });
      }
      if (window.__EM_SNAP_VAULT && isPluginOn('snapshot-vault')) {
        btns.push({ id: 'loadsnap', cls: '', lbl: isEn ? 'Load Snap' : '载入快照', tip: '恢复上次停印快照或载入已存治具快照', fn: function () { window.__EM_SNAP_VAULT.open(); } });
      }
      if (window.__EM_CANVAS_BG && isPluginOn('canvas-bg')) {
        btns.push({ id: 'bg', cls: bgMode !== 'white' ? 'ok' : '', lbl: isEn ? 'BG' : '切背景', tip: '切换预览背景（含绿幕绿/桃粉色）方便查看白图/透明图', fn: function () { window.__EM_CANVAS_BG.cycleMode(); renderFlowBar(pg, blocked); } });
      }
    }

    if (!btns.length) {
      // 切换选中图层的 180ms 防抖宽限期，避免在两张图间点选时工具栏闪隐再闪现
      if (flowHost.bar && !flowHost.bar.hidden && !flowHost.hideTimer) {
        flowHost.hideTimer = later(function () {
          flowHost.hideTimer = 0;
          var mcNow = fabric();
          var actNow = mcNow && safe(function () { return mcNow.getActiveObject(); }, null);
          if (!actNow && flowHost.bar) { flowHost.bar.hidden = true; flowHost.visible = false; }
        }, 180);
      }
      return;
    }
    if (flowHost.hideTimer) { clearTimeout(flowHost.hideTimer); deferred.delete(flowHost.hideTimer); flowHost.hideTimer = 0; }
    if (!ensureFlowBar()) return;
    var sig = JSON.stringify([mode, tag, btns.map(function (b) { return b.id + ':' + b.cls + ':' + b.lbl; })]);
    if (flowHost.sig !== sig) {
      flowHost.sig = sig;
      flowHost.bar.textContent = '';
      var tagEl = document.createElement('span');
      tagEl.className = 'fb-tag ' + mode;
      tagEl.innerHTML = '<i class="fb-dot"></i>' + tag;
      flowHost.bar.appendChild(tagEl);
      btns.forEach(function (item) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'fb-btn' + (item.cls ? (' ' + item.cls) : '');
        b.setAttribute('data-fb', item.id);
        b.textContent = item.lbl;
        b.title = item.tip || item.lbl;
        b.addEventListener('click', function (ev) {
          ev.stopPropagation();
          safe(item.fn);
          later(render, 120);
        });
        flowHost.bar.appendChild(b);
      });
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'fb-x';
      closeBtn.textContent = '×';
      closeBtn.title = isEn ? 'Hide Flow Bar (re-enable in Console → Tools)' : '暂时收起随手流程条（总控台→维护 或 右键小助手可随时重开）';
      closeBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        setFlowBarEnabled(false);
        if (window.EM && window.EM.toast) {
          window.EM.toast(isEn ? 'Flow Bar hidden · Re-enable in Console → Tools' : '已收起随手流程条 · 总控台「维护」或右键安可可随时重开', 2400);
        }
      });
      flowHost.bar.appendChild(closeBtn);
    }
    flowHost.bar.hidden = false;
    flowHost.visible = true;
    positionFlowBar();
  }
  function setFlowBarEnabled(on) {
    flowHost.disabled = !on;
    safe(function () {
      if (on) localStorage.removeItem(FLOW_OFF_KEY);
      else localStorage.setItem(FLOW_OFF_KEY, '1');
    });
    renderFlowBar(page(), lastModalBlocked);
    return !flowHost.disabled;
  }

  function render() {
    if (disposed) return;
    var pg = page(), blocked = isHostModalOpen(pg);
    if (pg !== lastPage) {
      lastPage = pg;
      safe(applyAliases);
      if (window.EMUI && typeof window.EMUI.scan === 'function') safe(window.EMUI.scan);
    }
    lastModalBlocked = blocked;
    syncModalEvasion(blocked);
    if (blocked || railPages.indexOf(pg) < 0) {
      if (host.root && host.root.style.display !== 'none') host.root.style.display = 'none';
      renderFlowBar(pg, blocked);
      return;
    }
    if (!ensureRail()) return;
    var wasHidden = host.root.style.display === 'none';
    if (wasHidden) host.root.style.display = '';
    var ui = window.EMUI;
    var actions = collapsed ? [] : Array.from(host.actions.values()).filter(function (a) { return isActionVisible(a, pg); });
    actions.sort(function (a, b) { return order(a) - order(b); });
    var sig = JSON.stringify([collapsed, railLang(), ui && ui.version, window.__EM_BRIDGE_ONLINE__ === false, actions.map(function (a) { return a.id; })]);
    var changed = host.rail.__sig !== sig;
    if (changed) {
      host.rail.__sig = sig;
      host.rail.classList.toggle('collapsed', collapsed);
      host.toggle.title = collapsed ? '展开快捷栏' : '收起快捷栏';
      host.toggle.setAttribute('aria-label', host.toggle.title);
      host.toggle.title += ' · 拖动移位，双击归位';
      host.toggle.setAttribute('aria-expanded', String(!collapsed));
      host.toggle.innerHTML = ui && ui.icon ? ui.icon(collapsed ? 'chevronRight' : 'chevronLeft', 16) : (collapsed ? '›' : '‹');
      host.items.hidden = collapsed;
      host.items.textContent = '';
      if (host.foot) { host.foot.hidden = collapsed; host.foot.textContent = ''; }
      host.buttons.clear();
      var priorGroup = false;
      groups.forEach(function (group) {
        var members = actions.filter(function (a) { return actionGroup(a) === group; });
        if (!members.length) return;
        if (group === 'manage' && host.foot) {
          members.forEach(function (a) {
            var button = makeButton(a, ui);
            host.buttons.set(a.id, button);
            host.foot.appendChild(button);
          });
          return;
        }
        members.forEach(function (a, idx) {
          var button = makeButton(a, ui);
          if (priorGroup && idx === 0) button.classList.add('group-start');
          host.buttons.set(a.id, button);
          host.items.appendChild(button);
        });
        priorGroup = true;
      });
      if (host.foot && !host.foot.childElementCount) host.foot.hidden = true;
    }
    positionRail();
    if (changed || wasHidden) syncPanels();
    actions.forEach(function (a) {
      var button = host.buttons.get(a.id);
      var on = !!safe(function () { return a.active && a.active(); }, false);
      var dot = !!safe(function () { return a.badgeDot && a.badgeDot(); }, false);
      if (button) {
        button.classList.toggle('on', on);
        button.classList.toggle('has-dot', dot);
      }
    });
    renderFlowBar(pg, blocked);
  }

  function addAction(a) {
    if (disposed || !a || !a.id || !a.label || typeof a.onClick !== 'function') return;
    if (REJECT_RAIL_IDS[a.id] || !meta[a.id]) return;
    suppressed.delete(a.id);
    if (host.actions.has(a.id)) return;
    host.actions.set(a.id, a);
    if (host.rail) host.rail.__sig = null;
    patchPlugins();
  }

  function removeAction(id) {
    suppressed.add(id);
    var removed = host.actions.delete(id);
    if (removed) render();
    return removed;
  }

  function pluginOpen(p) {
    if (!p) return false;
    if (typeof p.isOpen === 'function') return !!p.isOpen();
    if (p.state) return !!(p.state.open || p.state.active);
    return false;
  }
  function togglePlugin(p) {
    if (!p) return;
    if (typeof p.toggle === 'function') p.toggle();
    else if (pluginOpen(p) && typeof p.close === 'function') p.close();
    else if (typeof p.open === 'function') p.open();
    else if (typeof p.enter === 'function') {
      if (pluginOpen(p) && typeof p.exit === 'function') p.exit();
      else p.enter();
    }
  }

  function psdOpen() {
    var psd = window.__EM_PSD__;
    if (psd && typeof psd.isOpen === 'function') return !!psd.isOpen();
    return ['em-psd-host', 'em-psd-panel'].some(function (id) {
      var h = document.getElementById(id);
      if (!h) return false;
      var panel = q('.em-panel', h.shadowRoot || h) || (id === 'em-psd-panel' && h);
      var r = visibleRect(panel);
      return !!(r && r.width > 0 && r.height > 0);
    });
  }

  function patchPlugins() {
    if (disposed) return;
    var em = window.EM;
    if (!em) { render(); return; }
    var editPages = ['editor2d', '2dStudio'];
    function add(id, label, hint, onClick, active, badgeDot) {
      var current = host.actions.get(id);
      var m = meta[id];
      var pid = ACTION_PLUGIN_MAP[id];
      if (pid && suppressed.has(id) && typeof em.isEnabled === 'function' && em.isEnabled(pid)) {
        suppressed.delete(id);
      }
      if (!m || REJECT_RAIL_IDS[id] || suppressed.has(id) || (current && current.__runtime === em)) return;
      // 即使旧插件先注册过同名入口，仍以这里的 toggle / active 语义为准。
      host.actions.set(id, { id: id, label: label, hint: hint, page: editPages, onClick: onClick, active: active, badgeDot: badgeDot,
        pluginId: ACTION_PLUGIN_MAP[id], group: m.group, icon: m.icon, short: m.short, __runtime: em });
      if (current && host.rail) host.rail.__sig = null;
    }
    if (window.__EM_PSD__) add('psd-layers-import', 'PSD 分层导入', '保留图层与效果', function () {
      var psd = window.__EM_PSD__;
      if (!psd) return;
      if (typeof psd.toggle === 'function') psd.toggle();
      else if (psdOpen() && typeof psd.close === 'function') psd.close();
      else if (typeof psd.open === 'function') psd.open();
    }, psdOpen);
    if (window.__EM_SNAP || em.snap) add('snap-align', '精准对齐', '锚点磁吸、5路居中/沿边/二次套印与无损微出血',
      function () { togglePlugin(window.__EM_SNAP || em.snap); }, function () {
        var s = window.__EM_SNAP || em.snap;
        return !!(pluginOpen(s) || (s && s.state && (s.state.xray || s.state.bleedCheck || s.state.pickMode)));
      });
    if (window.__EM_ENHANCE || em.enhance) add('img-enhance', '本地 AI 超清', '本地 GPU 超分与去噪护字，解除官方像素上限',
      function () { togglePlugin(window.__EM_ENHANCE || em.enhance); },
      function () { return pluginOpen(window.__EM_ENHANCE || em.enhance); });
    if (window.__EM_CRAFT_FORGE) add('craft-forge', '3D 浮雕工坊 (实验)', '🧪 实验室·需先确认风险后开启：本地一键生成纯几何 3D 浮雕高度图',
      function () { togglePlugin(window.__EM_CRAFT_FORGE); },
      function () { return pluginOpen(window.__EM_CRAFT_FORGE); });
    if (window.__EM_CANVAS_BG) add('canvas-bg', '背景替换', '左键循环：纯白 → 浅棋盘 → 深灰 → 纯黑 → 绿幕绿 → 桃粉色（右键开8色板，不影响打印）',
      function () {
        var bg = window.__EM_CANVAS_BG;
        if (bg && typeof bg.cycleMode === 'function') bg.cycleMode();
      },
      function () {
        var bg = window.__EM_CANVAS_BG;
        return !!(bg && typeof bg.getMode === 'function' && bg.getMode() !== 'white');
      });
    if (window.__EM_TIGHT_BOUNDS) add('tight-bounds', '实边吸附 · 去杂裁边', '独立实边磁吸对齐 + 透明空边去杂精裁',
      function () { togglePlugin(window.__EM_TIGHT_BOUNDS); },
      function () { return pluginOpen(window.__EM_TIGHT_BOUNDS); });
    if (window.__EM_SNAP_VAULT) add('snapshot-vault', '快照复用', '停印一键恢复上次快照 / 跨画布复用已存治具快照',
      function () { togglePlugin(window.__EM_SNAP_VAULT); },
      function () { return pluginOpen(window.__EM_SNAP_VAULT); },
      function () { return !!(window.__EM_SNAP_VAULT && window.__EM_SNAP_VAULT.state && window.__EM_SNAP_VAULT.state.lastTemp); });
    if (window.__EM_PF) add('perf-focus', '专注大画布视图', '收起原生侧栏扩画布，保留可开合插件侧边栏',
      function () {
        var pf = window.__EM_PF;
        if (pf && typeof pf.setFocusMode === 'function') pf.setFocusMode(!(pf.state && pf.state.focusOn));
      },
      function () { return !!(window.__EM_PF && window.__EM_PF.state && window.__EM_PF.state.focusOn); });
    if (em.lineart) add('lineart-forge', 'AI 线稿转矢量', '通用线稿 / 色块矢量 / 规则几何',
      function () { togglePlugin(em.lineart); }, function () { return pluginOpen(em.lineart); });
    if (em.magic) add('magic-eraser', '魔术擦除', '带容差的魔术橡皮',
      function () { togglePlugin(em.magic); }, function () { return pluginOpen(em.magic); });
    if (em.hdexport) add('hd-export', '高清导出', '按 DPI 重渲染导出',
      function () { togglePlugin(em.hdexport); }, function () { return pluginOpen(em.hdexport); });
    if (window.__EM_INK) add('ink-channels', '墨水通道', '白墨、彩墨、光油开关',
      function () { togglePlugin(window.__EM_INK); }, function () {
        var k = window.__EM_INK;
        return !!(pluginOpen(k) || (k && k.state && (k.state.white === false || k.state.color === false || k.state.gloss === false)));
      });
    if (em.refreshUI) add('em-refresh-ui', '刷新界面 UI', '热更插件与界面布局，不动画布 (Alt+Shift+R)',
      function () { if (window.EM && typeof window.EM.refreshUI === 'function') window.EM.refreshUI(); });
    if (em.panel) add('em-panel', '插件管理', 'Ctrl+Shift+P', function () { em.panel.toggle(); },
      function () { return em.panel.isOpen(); });
    render();
  }

  /* ------------------------------------------------------ 共用工具栏监听 */
  var subscribers = new Set(), pendingInitial = new Set(), observer;
  var debounceTimer = 0, maxTimer = 0, initialFrame = 0;
  function dispatchToolbar() {
    clearTimeout(debounceTimer);
    clearTimeout(maxTimer);
    debounceTimer = maxTimer = 0;
    cancelAnimationFrame(initialFrame);
    initialFrame = 0;
    pendingInitial.clear();
    Array.from(subscribers).forEach(function (sub) {
      if (subscribers.has(sub)) safe(sub.fn);
    });
  }
  var gateTimer = 0;
  function onMutation(records) {
    if (disposed) return;
    // 浮层可以只切换已有节点的 class/style；工具栏仍只响应结构变化。
    var structural = !records || records.some(function (r) { return r.type === 'childList'; });
    if (!gateTimer && (structural || lastModalBlocked || records.some(function (r) {
      return r.target.matches && r.target.matches(PREVIEW + ',' + BACKDROP);
    }))) {
      gateTimer = later(function () {
        gateTimer = 0;
        var pg = page();
        // 弹窗中途也可能有插件新建宿主节点，需要同步收起。
        if (lastModalBlocked || pg !== lastPage || isHostModalOpen(pg)) render();
      }, 50);
    }
    if (!structural || !subscribers.size) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(dispatchToolbar, 120);
    if (!maxTimer) maxTimer = setTimeout(dispatchToolbar, 300);
  }
  function startWatch() {
    if (!observer && document.body && window.MutationObserver) {
      observer = new MutationObserver(onMutation);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    }
  }
  function stopWatch() {
    document.removeEventListener('DOMContentLoaded', startWatch);
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(debounceTimer);
    clearTimeout(maxTimer);
    cancelAnimationFrame(initialFrame);
    debounceTimer = maxTimer = initialFrame = 0;
    pendingInitial.clear();
  }
  function watchToolbar(fn, opts) {
    var sub = { fn: fn };
    function off() {
      subscribers.delete(sub);
      pendingInitial.delete(sub);
      // 最后一个工具栏订阅取消后，仍需监听宿主模态变化。
    }
    off.stop = off;
    if (typeof fn !== 'function' || disposed) return off;
    subscribers.add(sub);
    if (!document.body) document.addEventListener('DOMContentLoaded', startWatch, { once: true });
    else startWatch();
    if (!opts || opts.immediate !== false) {
      pendingInitial.add(sub);
      if (!initialFrame) initialFrame = requestAnimationFrame(function () {
        initialFrame = 0;
        var batch = Array.from(pendingInitial);
        pendingInitial.clear();
        batch.forEach(function (item) { if (subscribers.has(item)) safe(item.fn); });
      });
    }
    return off;
  }

  /* -------------------------------------------------------------- 生命周期 */
  var lastTick = 0;
  function tickGate(now) {
    if (disposed) return;
    var pg = page();
    if (pg !== lastPage || isHostModalOpen(pg) !== lastModalBlocked) render();
    else {
      if (railPages.indexOf(pg) >= 0) renderFlowBar(pg, lastModalBlocked);
      if (now - lastTick >= 1200) {
        lastTick = now;
        safe(patchPlugins);
      }
    }
  }
  var stopTicker = (function () {
    if (window.EMUI && EMUI.every) {
      var handle = EMUI.every(600, tickGate);
      return function () { handle.stop(); };
    }
    var interval = setInterval(function () { tickGate(performance.now()); }, 600);
    return function () { clearInterval(interval); };
  })();

  function boot() { startWatch(); later(patchPlugins, 60); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
  if (window.EM && EM.on) {
    offReady = EM.on('ready', function () { safe(patchPlugins); });
    var offSnapLoad = EM.on('snapshot:loaded', function () { flowHost.snapSubMode = 'align'; later(render, 120); });
    var offBridgeHp = EM.on('bridge:health', function () { later(render, 40); });
  }

  function onResize() { render(); syncPanels(); }
  window.addEventListener('resize', onResize);

  function dispose() {
    if (disposed) return;
    syncModalEvasion(false);
    disposed = true;
    stopTicker();
    if (typeof offReady === 'function') offReady();
    if (typeof offSnapLoad === 'function') offSnapLoad();
    if (typeof offBridgeHp === 'function') offBridgeHp();
    if (flowHost.mc && typeof flowHost.mc.off === 'function') {
      if (flowHost.onEvt) {
        ['selection:created', 'selection:updated', 'selection:cleared', 'object:added', 'object:removed'].forEach(function (e) {
          safe(function () { flowHost.mc.off(e, flowHost.onEvt); });
        });
      }
      if (flowHost.onBusy) {
        ['object:moving', 'object:scaling', 'object:rotating'].forEach(function (e) {
          safe(function () { flowHost.mc.off(e, flowHost.onBusy); });
        });
      }
      if (flowHost.onIdle) safe(function () { flowHost.mc.off('mouse:up', flowHost.onIdle); });
    }
    if (flowHost.hideTimer) { clearTimeout(flowHost.hideTimer); flowHost.hideTimer = 0; }
    flowHost.mc = flowHost.onEvt = flowHost.onBusy = flowHost.onIdle = null;
    document.removeEventListener('DOMContentLoaded', boot);
    window.removeEventListener('resize', onResize);
    stopWatch();
    subscribers.clear();
    deferred.forEach(function (id) { clearTimeout(id); });
    deferred.clear();
    if (host.root) host.root.remove();
    host.root = host.rail = host.toggle = host.items = null;
    if (flowHost.root) flowHost.root.remove();
    flowHost.root = flowHost.bar = null;
    host.actions.clear();
    host.buttons.clear();
    suppressed.clear();
  }

  window.EM505 = window.__EM505__ = {
    version: VERSION,
    __dispose: dispose,
    page: page,
    find: { workspace: workspace, canvasBox: canvasBox, rightPanel: rightPanel, fabric: fabric, scoreFabric: scoreMc },
    actions: {
      add: addAction, render: render, remove: removeAction, resetPos: resetPos,
      isCollapsed: function () { return collapsed; },
      setCollapsed: setCollapsed,
      toggleCollapsed: function () { return setCollapsed(!collapsed); },
    },
    flowBar: {
      isEnabled: function () { return !flowHost.disabled; },
      setEnabled: setFlowBarEnabled,
      render: function () { renderFlowBar(page(), lastModalBlocked); },
    },
    watchToolbar: watchToolbar,
    patchPlugins: patchPlugins,
    alias: applyAliases,
  };
  console.log('[EM505] compat ' + VERSION + ' loaded');
})();
