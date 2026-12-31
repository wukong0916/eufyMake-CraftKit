/*! em-ui.js — eufyMake 插件统一浅色设计系统与面板管理器 */
(function () {
  'use strict';

  var VERSION = '3.7.0';
  var prev = window.EMUI;
  if (prev && prev.version === VERSION) {
    try { prev.__rebind(); } catch (e) {}
    return;
  }
  if (prev && typeof prev.__dispose === 'function') { try { prev.__dispose(); } catch (e) {} }

  function safe(fn, fb) { try { return fn(); } catch (e) { return fb; } }

  /* ================================================================ tokens */
  var CSS = [
    ':host{',
    `--em-font:'Mont For Anker',-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;`,
    '--em-bg:#ffffff;--em-bg-subtle:#f6f7f9;--em-border:#e5e7eb;--em-text:#1f2329;--em-text-sub:#646a73;',
    '--em-accent:#1f1f1f;--em-green:#33bf5a;--em-danger:#e5484d;--em-radius:12px;--em-panel-w:296px;',
    '--em-fg:var(--em-text);--em-fg-2:var(--em-text-sub);--em-fg-3:var(--em-text-sub);',
    '--em-bg-2:var(--em-bg-subtle);--em-bg-3:#eff0f2;--em-line:var(--em-border);--em-line-2:#d6d9de;',
    '--em-acc:var(--em-green);--em-acc-bg:#eaf8ee;--em-acc-line:#9adcae;--em-acc-fg:#1a7f3d;',
    '--em-pri:var(--em-accent);--em-pri-h:#333333;',
    '--em-ok:#128a4a;--em-warn:#b45309;--em-warn-bg:#fff8ef;--em-bad:var(--em-danger);',
    '--em-r:var(--em-radius);--em-r-s:8px;--em-r-xs:6px;',
    '--em-sh:0 4px 16px rgba(0,0,0,.08),0 12px 32px rgba(0,0,0,.10);--em-sh-s:0 1px 3px rgba(0,0,0,.10);',
    'color:var(--em-fg);font:400 12.5px/1.5 var(--em-font);',
    '-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;',
    '}',
    '[hidden]{display:none!important}',
    ':host([data-em-gated="1"]){display:none!important;visibility:hidden!important;pointer-events:none!important}',

    /* ---------------------------------------------------------- 面板外壳 */
    '.em-panel,.wrap,.card,.panel,#em-panel{',
    'background:var(--em-bg);color:var(--em-fg);border:1px solid var(--em-line);border-radius:var(--em-r);',
    'box-shadow:var(--em-sh);overflow:hidden;font:400 12.5px/1.5 var(--em-font);',
    'contain:layout style;max-height:calc(100vh - 24px);display:flex;flex-direction:column;',
    '}',
    '.em-panel{box-sizing:border-box;position:fixed;left:8px;top:8px;pointer-events:auto;',
    'width:var(--em-panel-w);max-width:min(calc(100vw - 16px),var(--em-fit-w,100vw));max-height:calc(100vh - 16px)}',
    '.em-panel.em-docked{border-radius:10px;box-shadow:0 6px 22px rgba(0,0,0,.10),0 1px 4px rgba(0,0,0,.06);',
    'border-color:var(--em-line)}',
    '.em-panel.em-docked>.em-hd{height:34px;padding:0 8px 0 11px;background:var(--em-bg-subtle);cursor:grab}',
    '.em-panel.em-docked>.em-hd b{font-size:12.5px}',
    '.em-panel *{box-sizing:border-box}',

    /* 顶栏 */
    '.em-hd,.hd{display:flex;align-items:center;gap:6px;height:32px;padding:0 6px 0 10px;',
    'background:var(--em-bg);border-bottom:1px solid var(--em-line);',
    'font-weight:600;font-size:12.5px;letter-spacing:0;cursor:move;user-select:none;',
    'flex:0 0 auto;color:var(--em-fg)}',
    '.em-hd{touch-action:none}',
    '.em-hd b,.hd b{font-weight:600;font-size:12.5px}',
    '.em-hd .sp,.hd .sp{flex:1}',
    '.em-hd i,.hd i,.hd .meta,.hd .ver{font-style:normal;font-weight:400;font-size:11px;',
    'color:var(--em-fg-3);font-variant-numeric:tabular-nums;letter-spacing:0}',
    '.em-close,.x,.close,.btn-x{width:22px;min-height:22px;height:22px;display:flex;align-items:center;justify-content:center;',
    'border-radius:var(--em-r-xs);border:0;background:transparent;color:var(--em-fg-3);',
    'font-size:14px;line-height:1;cursor:pointer;padding:0;transition:background .12s,color .12s;flex:0 0 auto}',
    '.em-pin{width:22px;min-height:22px;height:22px;display:flex;align-items:center;justify-content:center;',
    'border-radius:var(--em-r-xs);border:0;background:transparent;color:var(--em-fg-3);',
    'cursor:pointer;padding:0;transition:background .12s,color .12s;flex:0 0 auto}',
    '.em-pin:hover{background:var(--em-bg-3);color:var(--em-fg)}',
    '.em-pin.on{background:var(--em-acc-bg);color:var(--em-acc-fg)}',
    '.em-pin svg{width:12px;height:12px;display:block}',
    '.em-dock-btn{width:22px;min-height:22px;height:22px;display:flex;align-items:center;justify-content:center;',
    'border-radius:var(--em-r-xs);border:0;background:transparent;color:var(--em-fg-3);',
    'cursor:pointer;padding:0;transition:background .12s,color .12s;flex:0 0 auto}',
    '.em-dock-btn:hover{background:var(--em-bg-3);color:var(--em-fg)}',
    '.em-dock-btn.on{background:var(--em-acc-bg);color:var(--em-acc-fg)}',
    '.em-dock-btn svg{width:13px;height:13px;display:block}',

    /* 内容区 */
    '.em-bd,.bd,.body,.content{padding:8px 10px;overflow:auto;flex:1 1 auto;min-height:0}',
    '.em-ft,.foot,.ft{flex:0 0 auto;padding:0 10px 8px}',
    '.em-sec,.sec,h4{margin:6px 0 4px;font-size:11px;font-weight:600;letter-spacing:.4px;',
    'text-transform:none;color:var(--em-fg-3)}',
    /* 统一 1-2-3 步骤引导头 */
    '.em-step-hd{display:flex;align-items:center;gap:5px;margin:7px 0 4px;font-size:11.5px;font-weight:700;color:var(--em-fg);line-height:1.25}',
    '.em-step-hd:first-child{margin-top:0}',
    '.em-step-n{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:999px;background:#eaf8ee;border:1px solid #9adcae;color:#15803d;font-size:10px;font-weight:700;flex:none;font-variant-numeric:tabular-nums}',
    '.em-step-hd.done .em-step-n{background:#16a34a;border-color:#16a34a;color:#fff}',
    '.em-step-hd.active .em-step-n{background:#111827;border-color:#111827;color:#fff}',
    '.em-step-sub{margin-left:auto;font-size:10px;font-weight:400;color:var(--em-fg-3);white-space:nowrap}',

    /* 行 */
    '.em-row,.row{display:flex;align-items:center;gap:6px;margin:0 0 6px;font-size:12px;color:var(--em-fg-2)}',
    '.em-row:last-child,.row:last-child{margin-bottom:0}',
    '.row label,.lb,.k{color:var(--em-fg-2);font-size:12px}',
    '.v,.val{color:var(--em-fg);font-variant-numeric:tabular-nums;font-weight:500;',
    'min-width:36px;text-align:right;font-size:12px}',
    '.kv{display:flex;justify-content:space-between;gap:10px;font-size:11.5px;color:var(--em-fg-2);padding:2px 0}',

    /* -------------------------------------------------------------- 按钮 */
    'button,.btn,.em-btn{min-height:26px;height:26px;padding:0 9px;border-radius:var(--em-r-s);',
    'border:1px solid var(--em-line-2);background:#fff;color:var(--em-fg);',
    'font:600 11.5px/1 var(--em-font);cursor:pointer;white-space:nowrap;',
    'transition:background .12s,border-color .12s,color .12s,box-shadow .12s}',
    'button:hover,.btn:hover,.em-btn:hover{background:#fafafa;border-color:rgba(0,0,0,.28)}',
    'button:active,.btn:active,.em-btn:active{background:var(--em-bg-3)}',
    'button:disabled,.em-btn:disabled,.em-seg:disabled{opacity:.42;cursor:default}',
    '.em-close:hover,.x:hover,.close:hover,.btn-x:hover{background:var(--em-bg-3);color:var(--em-text);border-color:transparent}',
    'button:focus-visible,.btn:focus-visible{outline:2px solid var(--em-acc);outline-offset:1px}',
    '.mini button{background:var(--em-bg);color:var(--em-text);border-color:var(--em-line-2);box-shadow:none}',
    '.mini button:hover{background:var(--em-bg-subtle);color:var(--em-text)}',
    /* Keep the higher-specificity legacy controls readable on the shared light panel. */
    ':host(#em-psd-panel) .drop{border-color:var(--em-line-2);color:var(--em-text-sub)}',
    ':host(#em-psd-panel) .drop b{color:var(--em-text)}',
    ':host(#em-psd-panel) .drop:hover,:host(#em-psd-panel) .drop.hot{background:var(--em-acc-bg);color:var(--em-acc-fg);border-color:var(--em-acc-line)}',
    ':host(#em-psd-panel) .status,:host(#em-psd-panel) .log{color:var(--em-text-sub)}',
    ':host(#em-psd-panel) .status button,:host(#em-psd-panel) .engine,:host(#em-psd-panel) .row input[type=number]{background:var(--em-bg);color:var(--em-text);border-color:var(--em-line-2)}',
    ':host(#em-psd-panel) .hd .x,:host(#em-psd-panel) .hd .x:hover{color:var(--em-text-sub);padding:0}',
    ':host(#em-psd-panel) .log .ok{color:var(--em-ok)}:host(#em-psd-panel) .log .warn{color:var(--em-warn)}:host(#em-psd-panel) .log .err{color:var(--em-danger)}',
    ':host([data-em-mh-panel]) .row b.val{color:var(--em-text)}',
    ':host([data-em-mh-panel]) .hd .tag,:host([data-em-mh-panel]) .foot .u{color:var(--em-acc-fg);border-color:var(--em-acc-line)}',
    ':host([data-em-mh-panel]) .b:not(.seg){background:var(--em-bg);border-color:var(--em-border);color:var(--em-text)}',
    ':host([data-em-mh-panel]) .b:not(.seg):hover{background:var(--em-bg-subtle)}',
    ':host([data-em-mh-panel]) .b.on:not(.seg){background:var(--em-acc-bg);border-color:var(--em-acc-line);color:var(--em-acc-fg)}',
    ':host([data-em-mh-panel]) .b.warn:not(.seg){color:var(--em-danger)}',
    ':host([data-em-mh-panel]) .stat{color:var(--em-ok)}',
    '.em-btn-pri{background:var(--em-accent);color:#fff;border-color:var(--em-accent)}',
    '.em-btn-pri:hover,.em-btn-pri:active{background:var(--em-pri-h);color:#fff;border-color:var(--em-pri-h)}',
    '.em-btn-pri:disabled:hover,.em-btn-pri:disabled:active{background:var(--em-accent);border-color:var(--em-accent)}',
    '.em-btn-ghost{background:transparent;border-color:transparent}',
    '.em-btn-ghost:hover,.em-btn-ghost:active{background:var(--em-bg-subtle);border-color:transparent}',
    '.em-btn-danger{background:var(--em-danger);color:#fff;border-color:var(--em-danger)}',
    '.em-btn-danger:hover,.em-btn-danger:active{background:#c8373c;color:#fff;border-color:#c8373c}',
    '.em-btn-danger:disabled:hover,.em-btn-danger:disabled:active{background:var(--em-danger);border-color:var(--em-danger)}',
    '.big,.pri,button.pri,button.big{width:100%;height:30px;background:var(--em-pri);',
    'border-color:var(--em-pri);color:#fff;font-size:12px;font-weight:600;letter-spacing:.2px}',
    '.big:hover,.pri:hover,button.pri:hover,button.big:hover{background:var(--em-pri-h);border-color:var(--em-pri-h)}',
    '.big:active,.pri:active,button.pri:active{background:#000}',
    '.em-btn.on,button.on{background:var(--em-acc-bg);border-color:var(--em-acc-line);color:var(--em-acc-fg)}',
    '.em-btn-row,.mini,.btns,.btns2{display:flex;gap:6px;margin-top:6px}',
    '.em-btn-row>*{flex:1 1 0;min-width:0}.mini>button,.btns>button,.btns2>button{flex:1}',

    /* ------------------------------------------------------ 分段 / 胶囊 */
    '.em-segs,.chips,.tabs,.segs{display:flex;gap:5px;margin:0 0 6px}',
    '.em-seg,.chip,.tab,.seg{flex:1;min-height:26px;height:26px;display:flex;align-items:center;justify-content:center;',
    'border-radius:var(--em-r-s);background:#fff;border:1px solid var(--em-line-2);',
    'color:var(--em-fg-2);font-size:11.5px;cursor:pointer;user-select:none;',
    'transition:background .12s,border-color .12s,color .12s}',
    '.em-seg:hover,.chip:hover,.tab:hover,.seg:hover{background:var(--em-bg-2);color:var(--em-fg)}',
    '.em-seg.on,.chip.on,.tab.on,.seg.on,.chip.active,.tab.active{background:var(--em-acc-bg);',
    'border-color:var(--em-acc-line);color:var(--em-acc-fg);font-weight:600}',
    '.em-badge,.tag,.badge{display:inline-flex;align-items:center;height:20px;padding:0 7px;',
    'border-radius:5px;background:var(--em-bg-3);color:var(--em-fg-2);font-size:10.5px;font-weight:500}',

    '.em-badge[hidden]{display:none}',
    '.em-badge-ok{background:var(--em-acc-bg);color:var(--em-acc-fg)}',
    '.em-badge-warn{background:var(--em-warn-bg);color:var(--em-warn)}',
    '.em-badge-err{background:#fff0f0;color:#b4232a}',
    /* ------------------------------------------------------------ 表单控件 */
    'input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:20px;',
    'background:transparent;flex:1;min-width:60px;cursor:pointer;margin:0}',
    'input[type=range]::-webkit-slider-runnable-track{height:4px;border-radius:2px;background:var(--em-bg-3)}',
    'input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:13px;height:13px;margin-top:-4.5px;',
    'border-radius:50%;background:var(--em-pri);border:0;box-shadow:0 0 0 0 rgba(51,191,90,.28);',
    'transition:box-shadow .12s}',
    'input[type=range]:hover::-webkit-slider-thumb{box-shadow:0 0 0 4px rgba(51,191,90,.18)}',
    'input[type=range]:active::-webkit-slider-thumb{box-shadow:0 0 0 6px rgba(51,191,90,.22)}',
    'input[type=text],input[type=number],select{height:26px;border-radius:var(--em-r-s);',
    'border:1px solid var(--em-line-2);background:#fff;color:var(--em-fg);',
    'font:400 11.5px var(--em-font);padding:0 6px;outline:none}',
    'input[type=text]:focus,input[type=number]:focus,select:focus{border-color:var(--em-acc);box-shadow:0 0 0 3px rgba(51,191,90,.14)}',
    'input[type=checkbox],input[type=radio]{-webkit-appearance:none;appearance:none;width:15px;height:15px;',
    'border:1px solid var(--em-line-2);border-radius:4px;background:#fff;position:relative;',
    'cursor:pointer;flex:0 0 auto;margin:0;transition:background .12s,border-color .12s}',
    'input[type=checkbox]:checked{background:var(--em-pri);border-color:var(--em-pri)}',
    'input[type=checkbox]:checked::after{content:"";position:absolute;left:4.5px;top:1.5px;width:4px;height:8px;',
    'border:2px solid #fff;border-top:0;border-left:0;transform:rotate(42deg)}',
    'input[type=radio]{border-radius:50%}',
    'input[type=radio]:checked{border:4px solid var(--em-pri)}',
    '.cb,.chk,.chks{display:flex;align-items:center;gap:6px;margin:4px 0;font-size:11.5px;color:var(--em-fg-2);cursor:pointer}',
    '.chks{flex-wrap:wrap}',

    /* 开关 */
    '.em-sw,.em-sw:hover,.em-sw:active{box-sizing:border-box;border:0;padding:0;width:36px;min-height:20px;height:20px;border-radius:10px;background:#d5d7db;position:relative;',
    'cursor:pointer;flex:0 0 auto;transition:background .15s}',
    '.em-sw.on,.em-sw.on:hover,.em-sw.on:active{background:var(--em-acc)}',
    '.em-sw i{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;',
    'background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s}',
    '.em-sw.on i{transform:translateX(16px)}',

    /* ---------------------------------------------------------- 状态与提示 */
    '.em-card-subtle,.stat{background:var(--em-bg-2);border:1px solid var(--em-line);border-radius:var(--em-r-s);',
    'padding:6px 8px;margin:6px 0;color:var(--em-fg-2);font-size:11px;line-height:1.45;',
    'white-space:pre-wrap;font-variant-numeric:tabular-nums}',
    '.stat b{color:var(--em-fg);font-weight:600}',
    '.em-tip,.hint,.tip,.note{color:var(--em-fg-3);font-size:11px;line-height:1.4;margin:4px 0}',
    '.hint b,.tip b{color:var(--em-fg-2)}',
    '.ok{color:var(--em-ok)}.warn{color:var(--em-warn)}.bad{color:var(--em-bad)}',
    '.out{font-variant-numeric:tabular-nums}',

    /* 折叠 */
    '.em-panel.em-folded>.em-bd,.em-panel.em-folded>.em-ft,.em-folded>.bd,.em-folded>.body,.em-folded>.content,.em-folded>.foot,.em-folded>.ft{display:none!important}',
    '.em-panel.em-folded>.em-hd,.em-folded>.hd{border-bottom-color:transparent}',
    'details{margin:6px 0}',
    'details.em-adv{border:0;border-top:1px solid var(--em-border);margin:6px 0 0;padding:4px 0 0}',
    'details.em-adv>summary{padding:2px 0}',
    'summary:focus-visible{outline:2px solid var(--em-green);outline-offset:1px}',
    'details>summary{font-size:11.5px;color:var(--em-fg-2);cursor:pointer;padding:3px 0;',
    'list-style:none;outline:none;user-select:none}',
    'details>summary::-webkit-details-marker{display:none}',
    'details>summary::before{content:"▸";display:inline-block;width:13px;color:var(--em-fg-3);',
    'transition:transform .15s}',
    'details[open]>summary::before{transform:rotate(90deg)}',

    /* 进度 */
    '.em-bar-bg,.bar-bg{height:4px;border-radius:2px;background:var(--em-bg-3);overflow:hidden}',
    '.em-bar-bg>i,.bar-bg>i{display:block;height:100%;width:0;background:var(--em-acc);transition:width .18s}',

    /* canvas 预览 */
    'canvas{max-width:100%;border-radius:var(--em-r-xs);display:block}',

    /* 滚动条 —— 与宿主一致的细灰条 */
    '*::-webkit-scrollbar{width:8px;height:8px}',
    '*::-webkit-scrollbar-thumb{background:rgba(0,0,0,.18);border-radius:4px;border:2px solid transparent;background-clip:content-box}',
    '*::-webkit-scrollbar-thumb:hover{background:rgba(0,0,0,.3);background-clip:content-box}',
    '*::-webkit-scrollbar-track{background:transparent}',
  ].join('');

  var sheet = safe(function () {
    var result = new CSSStyleSheet();
    result.replaceSync(CSS);
    result.__emui = true;
    return result;
  }, null);
  var roots = new Map();
  var stopped = false;
  var LEGACY_HOST = 'div[id^="em-"],[data-em-mh-panel],[data-em-mh-colorwin],' +
    '[data-em-magic-panel],[data-em-hdex-port-panel],[data-em-lineart-panel]';

  function ensureLightTheme(root) {
    if (!root || stopped) return root;
    if (!roots.has(root)) roots.set(root, false);
    // Prevent the old deferred sweep from replacing our already-adopted sheet.
    if (drainLegacy) root.__emSkin = '2.1.5';
    safe(function () {
      var sheets = root.adoptedStyleSheets || [];
      if (sheet && 'adoptedStyleSheets' in root) {
        if (sheets.indexOf(sheet) === -1) {
          root.adoptedStyleSheets = sheets.filter(function (s) { return !s.__emui; }).concat(sheet);
        }
        return;
      }
      if (root.querySelector('style[data-em-ui="' + VERSION + '"]')) return;
      root.querySelectorAll('style[data-em-ui]').forEach(function (s) { s.remove(); });
      var style = document.createElement('style');
      style.setAttribute('data-em-ui', VERSION);
      style.textContent = CSS;
      root.appendChild(style);
    });
    return root;
  }

  function removeTheme(root) {
    safe(function () {
      var sheets = root.adoptedStyleSheets || [];
      if (sheet && sheets.indexOf(sheet) !== -1) root.adoptedStyleSheets = sheets.filter(function (s) { return s !== sheet; });
      root.querySelectorAll('style[data-em-ui="' + VERSION + '"]').forEach(function (s) { s.remove(); });
    });
  }

  var isWebExtUI = !!(typeof __CRAFTKIT_CAP__ !== 'undefined' && __CRAFTKIT_CAP__ && __CRAFTKIT_CAP__.target === 'web-ext');
  var proto = Element.prototype;
  var attach = proto.attachShadow;
  // v2.1.5's prototype wrapper cannot be unregistered by its own dispose.
  // Drain the roots it still sees, before installing our theme, so it cannot bind them again.
  var drainLegacy = attach && (attach.__emLegacyDrain || (attach.__emui && prev && prev.version === '2.1.5' && prev.__dispose));
  if (drainLegacy) attach.__emLegacyDrain = drainLegacy;
  function attachThemed(init) {
    var root = attach.apply(this, arguments);
    if (typeof drainLegacy === 'function') safe(drainLegacy);
    if (this.matches(LEGACY_HOST)) ensureLightTheme(root);
    return root;
  }
  // B5: In web-ext mode, avoid monkey-patching global Element.prototype.attachShadow; theme CraftKit roots directly.
  if (attach && !isWebExtUI) safe(function () { proto.attachShadow = attachThemed; });

  var PATHS = {
    psd: 'M6 2.75h8l5 5V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.75a1 1 0 0 1 1-1ZM14 3v5h5|M8 12h8m-8 3h8m-8 3h5',
    align: 'M12 3v3.5m0 11V21M3 12h3.5m11 0H21|M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z|M7 4H4v3m13-3h3v3M4 17v3h3m13-3v3h-3',
    enhance: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13Z|M7.5 15.5l2.8-3.4 2.2 2.4 2.2-2.9 1.8 3.9|M9.5 8.5h.01|M15.5 7.5v3m-1.5-1.5h3',
    eraser: 'M3.6 15.4 13 6a2 2 0 0 1 2.8 0l4.6 4.6a2 2 0 0 1 0 2.8L13 21H8z|M8.4 10.6l7.5 7.5M13 21h8',
    repair: 'M4 19 15 8l3 3L7 22z|M12 11l3 3M7 3v4M5 5h4M18 2v4m-2-2h4m1 11v4m-2-2h4',
    expand: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M4 4l5 5m11-5-5 5m5 11-5-5M4 20l5-5',
    line: 'M3 21l3-8 9-9 5 5-9 9zM3 21l6-6m4-9 5 5|M13 21c4 0 6-1 8-4',
    relief: 'M3 15l4-5 3 2 5-8 6 11-9 5z|M3 18l9 4 9-4m-11-6 2 8m3-16 2 10 4 1',
    ink: 'M12 3c-3 4-5 6.5-5 9a5 5 0 0 0 10 0c0-2.5-2-5-5-9Z|M3 14a9 9 0 0 0 5 7m13-7a9 9 0 0 1-5 7',
    download: 'M12 3v12m-4-4 4 4 4-4|M4 16v4h16v-4',
    ps: 'M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z|M7 16V8h2.5a2 2 0 0 1 0 4H7m10-3.5h-2a1.75 1.75 0 0 0 0 3.5h.75a1.75 1.75 0 0 1 0 3.5H14',
    sidewall: 'M3 8 12 3l9 5v8l-9 5-9-5zM3 8l9 5 9-5m-9 5v8|M16 11v7m-2-6v7',
    camera: 'M4 8.5A2 2 0 0 1 6 6.5h2.2l1.3-2h5l1.3 2H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z|M12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z',
    backdrop: 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13Z|M12 4v16M4 12h16|M7 7h2v2H7z|M15 15h2v2h-2z',
    bounds: 'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8m8 0h2.5A1.5 1.5 0 0 1 20 5.5V8m0 8v2.5a1.5 1.5 0 0 1-1.5 1.5H16m-8 0H5.5A1.5 1.5 0 0 1 4 18.5V16|M8.5 8.5h7v7h-7z',
    focus: 'M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9m6 0h3.5A1.5 1.5 0 0 1 20 5.5V9m0 6v3.5a1.5 1.5 0 0 1-1.5 1.5H15m-6 0H5.5A1.5 1.5 0 0 1 4 18.5V15',
    sliders: 'M4 6h5m4 0h7M4 12h10m4 0h2M4 18h3m4 0h9|M9 4v4m5 2v4m-7 2v4',
    chevronLeft: 'M15 5l-7 7 7 7',
    chevronRight: 'M9 5l7 7-7 7',
    chevron: 'M6 9l6 6 6-6',
    refresh: 'M20 10a8 8 0 1 0-.5 6m.5-12v6h-6',
    close: 'M6 6l12 12M18 6 6 18',
    dot: 'M12 12h.01',
    sparkle: 'M12 3.5l1.9 4.9 4.9 1.9-4.9 1.9L12 17l-1.9-4.8L5.2 10.3l4.9-1.9L12 3.5Z|M18.5 15.5l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9z',
  };
  PATHS.layers = PATHS.psd;
  function icon(name, size) {
    var d = Object.prototype.hasOwnProperty.call(PATHS, name) ? PATHS[name] : PATHS.dot;
    var s = Number(size) > 0 && isFinite(Number(size)) ? Number(size) : 16;
    return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" ' +
      'stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" ' +
      'aria-hidden="true">' + d.split('|').map(function (p) { return '<path d="' + p + '"/>'; }).join('') + '</svg>';
  }

  var PM_KEY = 'em_panel_pos_v2', DOCK_KEY = 'em_panel_dock_v1', MARGIN = 8;
  var managed = new Map(); // storage key -> record (legacy public .panels shape)
  var byElement = new Map();
  var standaloneFolds = new Map(); // Legacy panels that handle dragging themselves.
  var escPanels = new Map(), created = new Map(), externalDocks = new Map();
  var gated = new Map();
  var noDrag = 'button,input,select,textarea,a,[data-no-drag],.em-close,.em-dock-btn,.em-pin,.x,.close,.btn-x';
  var zSeq = 2147483004;

  var ICON_UNDOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="M13 12h5m-2-2 2 2-2 2"/></svg>';
  var ICON_DOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="M18 12h-5m2-2-2 2 2 2"/></svg>';

  function loadPos() {
    return safe(function () {
      return Object.assign(Object.create(null), JSON.parse(localStorage.getItem(PM_KEY) || '{}'));
    }, Object.create(null));
  }
  function savePos(o) { safe(function () { localStorage.setItem(PM_KEY, JSON.stringify(o)); }); }
  function loadDockMap() {
    return safe(function () {
      return Object.assign(Object.create(null), JSON.parse(localStorage.getItem(DOCK_KEY) || '{}'));
    }, Object.create(null));
  }
  function saveDockPref(key, mode) {
    var m = loadDockMap();
    if (mode) m[key] = mode; else delete m[key];
    safe(function () { localStorage.setItem(DOCK_KEY, JSON.stringify(m)); });
  }
  function canDockPage() {
    var pg = safe(function () { return (window.EM && window.EM.page()) || (window.EM505 && window.EM505.page()); }, '');
    return pg === 'editor2d' || pg === '2dStudio';
  }
  function leftDockEdge() {
    var edge = 0;
    var host = document.getElementById('em-rail-host');
    if (host && getComputedStyle(host).display !== 'none') {
      var rail = host.shadowRoot && host.shadowRoot.getElementById('rail');
      var rr = rail && rail.getBoundingClientRect();
      if (rr && rr.width > 0 && rr.height > 0 && rr.left < 140) edge = Math.max(edge, Math.round(rr.right));
    }
    if (document.documentElement.dataset.emFocus !== '1') {
      var leftTool = document.querySelector('.uiLeftTool') || document.querySelector('[class*="_tabLeft_"]');
      if (leftTool) {
        var cs = getComputedStyle(leftTool);
        if (cs.display !== 'none' && cs.visibility !== 'hidden') {
          var lr = leftTool.getBoundingClientRect();
          if (lr && lr.width > 0 && lr.right <= 96) edge = Math.max(edge, Math.round(lr.right));
        }
      }
    }
    return edge;
  }
  function getDockRect(preferredWidth) {
    var edge = leftDockEdge();
    var left = edge ? edge + 6 : 8;
    var top = 56;
    var bottom = 12;
    var maxW = Math.max(240, window.innerWidth - left - 16);
    var capByViewport = Math.max(264, Math.min(390, Math.round(window.innerWidth * 0.27)));
    var w = Number(preferredWidth) > 0 ? Number(preferredWidth) : 300;
    w = Math.round(Math.min(Math.max(264, w), Math.min(capByViewport, maxW)));
    var h = Math.max(220, window.innerHeight - top - bottom);
    return { x: left, y: top, width: w, height: h };
  }
  function applyDockedRect(el, preferredWidth) {
    if (!el || !el.isConnected) return null;
    var r = getDockRect(preferredWidth);
    setXY(el, r.x, r.y);
    setStyle(el, 'width', r.width + 'px');
    // 内容自适应高度（上限视窗高），短面板不再拉出大片空白，长面板自动内部滚动！
    el.style.removeProperty('height');
    setStyle(el, 'max-height', r.height + 'px');
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  function clearDockedStyles(el, preferredWidth) {
    if (!el) return;
    el.style.removeProperty('height');
    el.style.removeProperty('max-height');
    if (preferredWidth != null) {
      el.style.width = typeof preferredWidth === 'number' ? preferredWidth + 'px' : String(preferredWidth);
    } else {
      el.style.removeProperty('width');
    }
  }
  function registerExternalDock(id, ctrl) {
    if (!id) return function () {};
    if (!ctrl) { externalDocks.delete(id); return function () {}; }
    externalDocks.set(id, ctrl);
    return function () { if (externalDocks.get(id) === ctrl) externalDocks.delete(id); };
  }
  function closeDocked(exceptId) {
    created.forEach(function (other, key) {
      if (exceptId && (key === exceptId || key === 'em-' + exceptId + '-host')) return;
      if (other && other.isOpen() && other.isDocked && other.isDocked()) safe(other.close);
    });
    externalDocks.forEach(function (ctrl, key) {
      if (exceptId && key === exceptId) return;
      if (ctrl && typeof ctrl.isOpen === 'function' && ctrl.isOpen() &&
          (!ctrl.isDocked || ctrl.isDocked()) && typeof ctrl.close === 'function') {
        safe(ctrl.close);
      }
    });
  }

  function railEdge() {
    var host = document.getElementById('em-rail-host');
    var rail = host && host.shadowRoot && host.shadowRoot.getElementById('rail');
    var rect = rail && rail.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0 && rect.left < 140) return Math.round(rect.right);
    var bar = document.querySelector('[class*="_tabLeft_"]');
    var r = bar && bar.getBoundingClientRect();
    return r && r.width > 0 && r.right <= 84 ? Math.round(r.right) : 0;
  }

  function setStyle(el, key, val) {
    if (el.style.getPropertyValue(key) !== val) el.style.setProperty(key, val);
  }

  function setXY(el, x, y) {
    setStyle(el, 'position', 'fixed');
    setStyle(el, 'left', x + 'px');
    setStyle(el, 'top', y + 'px');
    setStyle(el, 'right', 'auto');
    setStyle(el, 'bottom', 'auto');
    setStyle(el, 'margin', '0px');
    setStyle(el, 'transform', 'none');
    var rec = byElement.get(el);
    if (rec) { rec.x = x; rec.y = y; }
  }

  function leftBound(edge, placement) {
    var near = placement && placement.nearPlaced;
    var minX = Math.max(MARGIN, edge ? edge + (near ? 8 : 12) : MARGIN);
    return near && placement.nearTop ? Math.min(minX, 72) : minX;
  }

  function clampToViewport(el, placement) {
    if (!el || !el.isConnected) return null;
    var rec = byElement.get(el);
    if (rec && rec.dragging) return null;
    if (rec && rec.docked && canDockPage()) {
      return applyDockedRect(el, rec.dockWidth);
    }
    var minX = leftBound(railEdge(), placement || rec);
    var rect = el.getBoundingClientRect();
    if (rect.width < 50) return null;
    if (el.classList.contains('em-panel')) {
      setStyle(el, '--em-fit-w', Math.max(50, window.innerWidth - minX - MARGIN) + 'px');
      rect = el.getBoundingClientRect();
    }
    var maxX = window.innerWidth - rect.width - MARGIN;
    // Semantic panels can shrink; for an oversized legacy panel, keep its header past the rail.
    var x = Math.min(Math.max(minX, rect.left), Math.max(minX, maxX));
    var y = Math.max(MARGIN, Math.min(rect.top, window.innerHeight - rect.height - MARGIN));
    x = Math.round(x);
    y = Math.round(y);
    setXY(el, x, y);
    return { x: x, y: y };
  }

  function positionNear(panelEl, anchorElOrRect, opts) {
    var el = panelEl;
    if (el && el.panel instanceof Element) el = el.panel;
    else if (el && el.shadowRoot && !byElement.has(el)) el = el.shadowRoot.querySelector('.em-panel,.wrap,.card,.panel');
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    var rec = byElement.get(el);
    if (rec && rec.docked && canDockPage()) {
      return applyDockedRect(el, rec.dockWidth);
    }
    var force = !!(opts && (opts.forceNear || opts.force));
    if (!force && rec && (rec.userPinned || Number.isFinite((loadPos()[rec.key] || {}).x))) {
      return visible(el) ? clampToViewport(el) : { x: rec.x, y: rec.y };
    }
    var anchor = anchorElOrRect;
    var r = anchor && typeof anchor.getBoundingClientRect === 'function' ? anchor.getBoundingClientRect() : anchor;
    if (!r || (rec && rec.dragging)) return clampToViewport(el);
    var left = Number.isFinite(r.left) ? r.left : r.x;
    var anchorTop = Number.isFinite(r.top) ? r.top : r.y;
    var width = Number.isFinite(r.width) ? r.width : r.right - left;
    var height = Number.isFinite(r.height) ? r.height : r.bottom - anchorTop;
    if (![left, anchorTop, width, height].every(Number.isFinite) || width < 0 || height < 0 || (!width && !height)) {
      return clampToViewport(el);
    }
    var cx = left + width / 2;
    var anchorBottom = Number.isFinite(r.bottom) ? r.bottom : anchorTop + height;
    var bar = anchor.closest && anchor.closest('[class*="_buttonContainer_"]');
    if (bar) anchorBottom = Math.max(anchorBottom, bar.getBoundingClientRect().bottom);
    var gap = opts && Number.isFinite(opts.gap) ? opts.gap : opts && Number.isFinite(opts.offsetY) ? opts.offsetY : 8;

    var hidden = getComputedStyle(el).display === 'none';
    var style = el.style, rect;
    if (hidden) {
      var display = style.display, vis = style.visibility;
      var dp = style.getPropertyPriority('display'), vp = style.getPropertyPriority('visibility');
      try {
        style.setProperty('visibility', 'hidden', 'important');
        style.setProperty('display', 'flex', 'important');
        rect = el.getBoundingClientRect();
      } finally {
        style.setProperty('display', display, dp);
        style.setProperty('visibility', vis, vp);
      }
    } else rect = el.getBoundingClientRect();
    var pw = rect.width || parseFloat(style.width) || 296;
    var ph = rect.height || 220;
    var x = Math.round(cx - pw / 2), y = Math.round(anchorBottom + gap);
    if (y + ph > window.innerHeight - MARGIN && anchorTop - gap - ph >= MARGIN) {
      y = Math.round(anchorTop - gap - ph);
    }
    // Preserve the near-placement rail allowance during later scans and resize clamps.
    var placement = rec || {};
    placement.nearPlaced = true;
    placement.nearTop = false;
    var edge = railEdge(), minX = leftBound(edge, placement);
    if (cx - pw / 2 < minX && anchorBottom < 140) {
      placement.nearTop = true;
      minX = Math.min(minX, 72);
    }
    x = Math.min(Math.max(minX, x), Math.max(minX, window.innerWidth - pw - MARGIN));
    y = Math.min(Math.max(MARGIN, y), Math.max(MARGIN, window.innerHeight - ph - MARGIN));
    setXY(el, x, y);
    if (rec) { rec.autoSlot = false; rec.userPinned = false; }
    if (!hidden && visible(el)) clampToViewport(el, placement);
    return { x: x, y: y };
  }

  function autoSlot(el) {
    var x0 = Math.max(76, railEdge() + 12);
    var x = x0, y = 72, colWidth = 0;
    var rect = el.getBoundingClientRect();
    var width = rect.width || 296, height = rect.height || 60;
    byElement.forEach(function (rec) {
      if (rec.el === el || !rec.autoSlot || !rec.el.isConnected) return;
      var r = rec.el.getBoundingClientRect();
      if (!r.width) return;
      if (y > 72 && y + r.height + 10 > window.innerHeight - MARGIN) {
        x += colWidth + 10; y = 72; colWidth = 0;
      }
      y += r.height + 10;
      colWidth = Math.max(colWidth, r.width);
    });
    if (y > 72 && y + height > window.innerHeight - MARGIN) { x += colWidth + 10; y = 72; }
    if (x + width + MARGIN > window.innerWidth) { x = x0; y = 72; }
    return { x: x, y: y };
  }

  function raise(el) {
    var z = String(++zSeq);
    setStyle(el, 'z-index', z);
    var root = el.getRootNode();
    if (root.host && root.host.id === 'em-plugin-host') setStyle(root.host, 'z-index', z);
    return Number(z);
  }

  var resizeObserver = window.ResizeObserver ? new ResizeObserver(function (entries) {
    entries.forEach(function (entry) {
      var rec = byElement.get(entry.target);
      if (rec && !rec.dragging) rec.handle.clamp();
    });
  }) : null;

  function bindHeaderFold(el, header, handle) {
    if (!el || !header || el.__emFoldBound || el.hasAttribute('data-no-fold')) return;
    var body = el.querySelector('.em-bd,.bd,.body,.content');
    if (!body) return;
    var rec = byElement.get(el), previous = null;
    function restoreBody() {
      if (!previous) return;
      body.style.setProperty('display', previous.display, previous.priority);
      previous = null;
    }
    function setFolded(folded) {
      folded = !!folded;
      el.classList.toggle('em-folded', folded);
      if (folded && !previous && getComputedStyle(body).display !== 'none') {
        // Legacy markup can nest the body below an extra wrapper.
        previous = { display: body.style.display, priority: body.style.getPropertyPriority('display') };
        body.style.setProperty('display', 'none', 'important');
      } else if (!folded) restoreBody();
      if (handle && typeof handle.clamp === 'function') handle.clamp();
    }
    function onDblClick(ev) {
      if (ev.target && ev.target.closest && ev.target.closest(noDrag)) return;
      setFolded(!el.classList.contains('em-folded'));
    }
    function unbind() {
      header.removeEventListener('dblclick', onDblClick);
      el.classList.remove('em-folded');
      restoreBody();
      delete el.__emFoldBound;
      standaloneFolds.delete(el);
    }
    el.__emFoldBound = true;
    header.addEventListener('dblclick', onDblClick);
    if (rec) { rec.unfold = unbind; rec.setFolded = setFolded; }
    else standaloneFolds.set(el, unbind);
  }

  function makeDraggable(el, handleEl, storageKey) {
    if (!el || stopped) return null;
    if (typeof handleEl === 'string' && storageKey == null) { storageKey = handleEl; handleEl = null; }
    var header = handleEl || el.querySelector('.em-hd,.hd,header');
    var existing = byElement.get(el);
    if (existing) {
      bindHeaderFold(el, header, existing.handle);
      return existing.handle;
    }
    if (standaloneFolds.has(el)) standaloneFolds.get(el)();
    var root = el.getRootNode();
    var baseKey = storageKey || (root.host && root.host.id) || el.id || 'em-panel';
    var key = baseKey;
    for (var i = 2; managed.has(key); i++) key = baseKey + '-' + i;
    // Capturing on the panel retargets clicks away from its double-clickable header.
    var captor = header || el;
    var savedStyles = ['position','left','right','top','bottom','margin','transform','cursor','z-index','--em-fit-w'].map(function (k) {
      return [k, el.style.getPropertyValue(k), el.style.getPropertyPriority(k)];
    });
    var touchAction = header && header.style.getPropertyValue('touch-action');
    var saved = loadPos()[key];
    var pinned = !!(saved && Number.isFinite(saved.x) && Number.isFinite(saved.y));
    var rec = { key: key, root: root, el: el, dragging: false, userPinned: pinned, autoSlot: !pinned,
      nearPlaced: false, connected: el.isConnected };
    var drag = null;
    var handle = rec.handle = {
      key: key,
      clamp: function () {
        if (el.isConnected) rec.connected = true;
        return clampToViewport(el);
      },
      raise: function () { return raise(el); },
      reset: function () {
        var positions = loadPos();
        delete positions[key];
        savePos(positions);
        rec.userPinned = rec.nearPlaced = false;
        rec.autoSlot = true;
        var slot = autoSlot(el);
        setXY(el, slot.x, slot.y);
        return handle.clamp();
      },
      destroy: destroy,
    };
    byElement.set(el, rec);
    managed.set(key, rec);
    el.__emPanel = key;
    el.__emDragBound = true;
    if (root.host) ensureLightTheme(root);
    if (resizeObserver) resizeObserver.observe(el);
    if (header) header.style.setProperty('touch-action', 'none');

    if (pinned) setXY(el, saved.x, saved.y);
    else {
      var slot = autoSlot(el);
      setXY(el, slot.x, slot.y);
    }
    handle.clamp();

    function inHandle(ev) {
      var target = ev.target;
      if (target.closest && target.closest(noDrag)) return false;
      if (header) return header.contains(target);
      var dy = ev.clientY - el.getBoundingClientRect().top;
      return dy >= 0 && dy <= 44;
    }
    function down(ev) {
      if (drag || ev.button !== 0 || !inHandle(ev)) return;
      var rect = el.getBoundingClientRect();
      drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, ox: rect.left, oy: rect.top, dx: 0, dy: 0, moved: false };
      rec.dragging = true;
      setStyle(el, 'cursor', 'grabbing');
      safe(function () { captor.setPointerCapture(ev.pointerId); });
      ev.preventDefault();
    }
    function move(ev) {
      if (!drag || ev.pointerId !== drag.id) return;
      var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
      if (rec.docked) {
        if (Math.hypot(dx, dy) < 18) return;
        if (typeof rec.onDetach === 'function') rec.onDetach();
      } else if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      drag.moved = true; drag.dx = dx; drag.dy = dy;
      setStyle(el, 'transform', 'translate3d(' + dx + 'px,' + dy + 'px,0)');
    }
    function end(ev) {
      if (!drag || (ev && ev.pointerId !== drag.id)) return;
      var d = drag;
      drag = null; rec.dragging = false;
      safe(function () { if (captor.hasPointerCapture(d.id)) captor.releasePointerCapture(d.id); });
      setStyle(el, 'cursor', savedStyles[7][1]);
      if (!d.moved) return;
      rec.userPinned = true;
      rec.nearPlaced = false;
      rec.autoSlot = false;
      setXY(el, d.ox + d.dx, d.oy + d.dy);
      var point = handle.clamp();
      if (point) {
        var positions = loadPos();
        positions[key] = point;
        savePos(positions);
      }
    }
    function destroy() {
      if (byElement.get(el) !== rec) return;
      if (drag) safe(function () { if (captor.hasPointerCapture(drag.id)) captor.releasePointerCapture(drag.id); });
      drag = null;
      rec.dragging = false;
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      el.removeEventListener('lostpointercapture', end);
      if (rec.unfold) rec.unfold();
      if (resizeObserver) resizeObserver.unobserve(el);
      if (header) header.style.setProperty('touch-action', touchAction);
      savedStyles.forEach(function (s) { el.style.setProperty(s[0], s[1], s[2]); });
      delete el.__emDragBound;
      delete el.__emPanel;
      byElement.delete(el);
      managed.delete(key);
    }
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    bindHeaderFold(el, header, handle);
    return handle;
  }

  function visible(el) {
    if (!el.isConnected) return false;
    var style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' &&
      el.getBoundingClientRect().width > 0;
  }

  function bindEscClose(el, onClose) {
    if (!el || typeof onClose !== 'function' || stopped) return function () {};
    var rec = { close: onClose, connected: el.isConnected };
    escPanels.set(el, rec);
    return function () { if (escPanels.get(el) === rec) escPanels.delete(el); };
  }

  function zOrder(el) {
    var inner = Number(getComputedStyle(el).zIndex) || 0;
    var root = el.getRootNode();
    var hostZ = root.host && getComputedStyle(root.host).zIndex;
    return hostZ && hostZ !== 'auto' ? [Number(hostZ) || 0, inner] : [inner, 0];
  }

  function onKeyDown(ev) {
    if (ev.key === 'Escape' && escPanels.size) {
      // The picker's capture listener must consume Esc before any panel closes.
      var snap = window.__EM_SNAP;
      if (snap && snap.state && snap.state.pickMode) return;
      var top = null, topZ = [];
      new Set([].concat(Array.from(byElement.keys()), Array.from(escPanels.keys()))).forEach(function (el) {
        if (!visible(el)) return;
        var z = zOrder(el);
        if (!top || z[0] > topZ[0] || (z[0] === topZ[0] && z[1] >= topZ[1])) { top = el; topZ = z; }
      });
      var rec = escPanels.get(top);
      if (rec) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        safe(rec.close);
      }
    }
    if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === 'p') queueScan();
  }

  function createPanel(opts) {
    if (!opts || !opts.id || !document.body || stopped) return null;
    var id = 'em-' + opts.id + '-host';
    var old = created.get(id);
    if (old && old.host.isConnected) return old;
    if (old) old.destroy();
    var host = document.getElementById(id) || document.createElement('div');
    host.id = id;
    var pages = opts.pages == null ? 'editor2d,2dStudio'
      : (Array.isArray(opts.pages) ? opts.pages.join(',') : String(opts.pages));
    host.setAttribute('data-em-pages', pages);
    var shadow = ensureLightTheme(host.shadowRoot || host.attachShadow({ mode: 'open' }));
    var panel = shadow.querySelector('.em-panel') || document.createElement('div');
    // A hot rebind may already have adopted the old shell as a legacy panel.
    var adopted = byElement.get(panel);
    if (adopted) adopted.handle.destroy();
    panel.className = 'em-panel' + (opts.className ? ' ' + opts.className : '');
    panel.style.display = 'none';
    if (opts.width != null) panel.style.width = typeof opts.width === 'number' ? opts.width + 'px' : opts.width;
    panel.innerHTML = '<div class="em-hd"><b></b><span class="sp"></span><span class="em-badge" hidden></span>' +
      '<button type="button" class="em-dock-btn" aria-label="停靠或拆出浮窗" title="拆出为浮窗（或拖动标题栏脱离侧边栏）">' + ICON_UNDOCK + '</button>' +
      '<button type="button" class="em-pin" aria-label="固定面板" aria-pressed="false" title="固定本面板（不固定时，打开其他工具会自动收起当前面板避免重叠）">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg></button>' +
      '<button type="button" class="em-close" aria-label="关闭">×</button></div><div class="em-bd"></div>';
    var header = panel.querySelector('.em-hd'), body = panel.querySelector('.em-bd');
    var badge = header.querySelector('.em-badge'), dockBtn = header.querySelector('.em-dock-btn');
    var pinBtn = header.querySelector('.em-pin'), closeBtn = header.querySelector('.em-close');
    header.querySelector('b').textContent = opts.title || opts.id;
    if (!panel.parentNode) shadow.appendChild(panel);
    if (!host.isConnected) document.body.appendChild(host);
    var drag = makeDraggable(panel, header, opts.storageKey || id);
    bindHeaderFold(panel, header, drag);
    var off = opts.escClose !== false ? bindEscClose(panel, close) : function () {};
    gateHosts();

    var dockable = opts.dockable !== false;
    var dockWidth = typeof opts.width === 'number' ? opts.width : (parseFloat(opts.width) || 306);
    var preferDocked = dockable && loadDockMap()[id] !== 'float';
    var pinned = false;
    var rec = byElement.get(panel);
    if (rec) {
      rec.dockWidth = dockWidth;
      rec.onDetach = function () { setDocked(false, true); };
    }
    function isDocked() { return !!(dockable && preferDocked && canDockPage()); }
    function syncDockUI() {
      var dockedNow = isDocked();
      if (rec) rec.docked = dockedNow;
      panel.classList.toggle('em-docked', dockedNow);
      if (dockBtn) {
        dockBtn.hidden = !dockable || !canDockPage();
        dockBtn.classList.toggle('on', !dockedNow);
        dockBtn.innerHTML = dockedNow ? ICON_UNDOCK : ICON_DOCK;
        dockBtn.title = dockedNow ? '拆出为浮窗（或拖动标题栏脱离侧边栏）' : '停靠回左侧边栏';
        dockBtn.setAttribute('aria-label', dockedNow ? '拆出为浮窗' : '停靠回侧边栏');
      }
      if (pinBtn) pinBtn.hidden = dockedNow;
      if (dockedNow) {
        if (isFolded()) setFolded(false);
        if (isOpen()) applyDockedRect(panel, dockWidth);
      } else {
        clearDockedStyles(panel, opts.width);
      }
    }
    function setDocked(v, persist) {
      if (!dockable) return;
      preferDocked = !!v;
      if (persist !== false) saveDockPref(id, preferDocked ? 'dock' : 'float');
      if (preferDocked && canDockPage() && isOpen()) closeDocked(id);
      syncDockUI();
      if (isOpen()) {
        if (isDocked()) applyDockedRect(panel, dockWidth);
        else {
          var saved = loadPos()[opts.storageKey || id];
          if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) setXY(panel, saved.x, saved.y);
          else {
            var r = getDockRect(dockWidth);
            setXY(panel, r.x + 28, r.y + 18);
          }
          drag.clamp();
        }
        drag.raise();
      }
    }
    function onDockClick(ev) { ev.stopPropagation(); setDocked(!preferDocked, true); }
    function isOpen() { return host.isConnected && panel.style.display !== 'none'; }
    function isPinned() { return pinned; }
    function setPinned(v) {
      pinned = !!v;
      if (pinBtn) {
        pinBtn.classList.toggle('on', pinned);
        pinBtn.setAttribute('aria-pressed', String(pinned));
        pinBtn.title = pinned ? '已固定（点击取消固定）' : '固定本面板（不固定时，打开其他工具会自动收起当前面板避免重叠）';
      }
    }
    function onPinClick(ev) { ev.stopPropagation(); setPinned(!pinned); }
    function isFolded() { return panel.classList.contains('em-folded'); }
    function setFolded(value) {
      var r = byElement.get(panel);
      if (r && r.setFolded) r.setFolded(value);
    }
    function open() {
      var curPage = safe(function () { return window.EM && window.EM.page(); });
      if (curPage && !hostAllowedOnPage(host, curPage)) return;
      syncDockUI();
      if (isDocked()) {
        // 侧边栏单槽位：打开新侧边栏工具时自动切换，不影响已拆出的浮窗
        closeDocked(id);
      } else if (opts.exclusive !== false) {
        created.forEach(function (other) {
          if (other !== instance && other.exclusive !== false && other.isOpen() && !other.isPinned() && !(other.isDocked && other.isDocked())) {
            safe(other.close);
          }
        });
      }
      host.removeAttribute('data-em-gated');
      restoreGate(host);
      if (!isOpen() && isFolded()) setFolded(false);
      panel.style.display = 'flex';
      if (isDocked()) applyDockedRect(panel, dockWidth);
      else drag.clamp();
      drag.raise();
    }
    function close() {
      if (!isOpen()) return;
      panel.style.display = 'none';
      if (typeof opts.onClose === 'function') opts.onClose();
    }
    function setBadge(label, kind) {
      badge.textContent = label == null ? '' : label;
      badge.hidden = !badge.textContent;
      badge.className = 'em-badge' + (/^(ok|warn|err)$/.test(kind) ? ' em-badge-' + kind : '');
    }
    function destroy() {
      off();
      drag.destroy();
      if (dockBtn) dockBtn.removeEventListener('click', onDockClick);
      if (pinBtn) pinBtn.removeEventListener('click', onPinClick);
      closeBtn.removeEventListener('click', close);
      restoreGate(host);
      host.remove();
      removeTheme(shadow);
      roots.delete(shadow);
      if (created.get(id) === instance) created.delete(id);
    }
    if (dockBtn) dockBtn.addEventListener('click', onDockClick);
    if (pinBtn) pinBtn.addEventListener('click', onPinClick);
    closeBtn.addEventListener('click', close);
    if (opts.badge != null) setBadge(opts.badge);
    syncDockUI();
    var instance = { host: host, shadow: shadow, panel: panel, header: header, body: body, closeBtn: closeBtn,
      exclusive: opts.exclusive !== false, dockable: dockable,
      open: open, close: close, toggle: function () { if (isOpen()) close(); else open(); }, isOpen: isOpen,
      isDocked: isDocked, setDocked: setDocked, syncDock: syncDockUI,
      isPinned: isPinned, setPinned: setPinned,
      setFolded: setFolded, isFolded: isFolded, setBadge: setBadge, clamp: drag.clamp, destroy: destroy };
    created.set(id, instance);
    return instance;
  }

  var MH_HOST_SEL = '#em-mh-panel,#em-mh-colorwin,#em-mh-zoombar,[data-em-mh-panel],[data-em-mh-colorwin]';
  function ensureGateStyle() {
    if (!document.head || document.getElementById('em-ui-gate-style')) return;
    var st = document.createElement('style');
    st.id = 'em-ui-gate-style';
    st.textContent = '[data-em-gated="1"]{display:none!important;visibility:hidden!important;pointer-events:none!important}';
    document.head.appendChild(st);
  }
  function hostAllowedOnPage(host, page) {
    if (!host || !page) return true;
    if (host.id === 'em-plugin-host' || host.id === 'em-rail-host' || host.id === 'em-toast') return true;
    if (host.matches && host.matches(MH_HOST_SEL)) return page === 'height';
    var attr = host.getAttribute && host.getAttribute('data-em-pages');
    if (attr) {
      var list = attr.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
      if (list.indexOf('*') >= 0 || list.indexOf('all') >= 0) return true;
      return list.indexOf(page) >= 0;
    }
    return page === 'editor2d' || page === '2dStudio';
  }

  function restoreGate(host) {
    if (!host) return;
    host.removeAttribute('data-em-gated');
    if (gated.has(host)) { host.style.visibility = gated.get(host); gated.delete(host); }
    if (host.__emGateHidden) { host.style.visibility = ''; host.__emGateHidden = false; }
  }

  function gateHosts() {
    var page = safe(function () { return window.EM.page(); });
    if (!page) return;
    ensureGateStyle();
    var seen = new Set();
    function check(host) {
      if (!host || !host.isConnected || seen.has(host)) return;
      seen.add(host);
      if (host.id === 'em-plugin-host' || host.id === 'em-rail-host' || host.id === 'em-toast') return;
      if (hostAllowedOnPage(host, page)) {
        restoreGate(host);
      } else {
        if (host.getAttribute('data-em-gated') !== '1') host.setAttribute('data-em-gated', '1');
      }
    }
    roots.forEach(function (_, root) { check(root.host); });
    document.querySelectorAll(LEGACY_HOST).forEach(check);
  }

  function sweepExisting() {
    document.querySelectorAll(LEGACY_HOST).forEach(function (host) {
      if (host.shadowRoot) ensureLightTheme(host.shadowRoot);
    });
  }

  function bindLegacyPanel(root) {
    var el = root.querySelector('.em-panel,#em-panel,.wrap,.card,[data-em-panel],.panel');
    if (!el || (el.__emDragBound && el.__emFoldBound) || !visible(el)) return;
    var header = el.querySelector('.em-hd,.hd,header');
    if (!header) return;
    // Keep custom legacy dragging intact, but share the same fold behavior.
    var ownDrag = root.host.matches('#em-id-hospital,#em-up-hospital,[data-em-mh-panel],[data-em-mh-colorwin]');
    var rec = byElement.get(el);
    var handle = rec && rec.handle;
    if (!handle && !el.__emDragBound && !ownDrag && el.getBoundingClientRect().width >= 200) {
      handle = makeDraggable(el, header);
    }
    bindHeaderFold(el, header, handle);
  }

  function scan() {
    if (stopped) return;
    gateHosts();
    created.forEach(function (instance) {
      if (!instance.host.isConnected) { instance.destroy(); return; }
      if (typeof instance.syncDock === 'function') safe(instance.syncDock);
    });
    externalDocks.forEach(function (ctrl) {
      if (ctrl && typeof ctrl.syncDock === 'function') safe(ctrl.syncDock);
    });
    byElement.forEach(function (rec) {
      if (rec.el.isConnected) rec.handle.clamp();
      else if (rec.connected) rec.handle.destroy();
    });
    standaloneFolds.forEach(function (off, el) { if (!el.isConnected) off(); });
    escPanels.forEach(function (rec, el) {
      if (el.isConnected) rec.connected = true;
      else if (rec.connected) escPanels.delete(el);
    });
    roots.forEach(function (seen, root) {
      if (!root.host || !root.host.isConnected) {
        if (seen) { restoreGate(root.host); removeTheme(root); roots.delete(root); }
        return;
      }
      roots.set(root, true);
      ensureLightTheme(root);
      root.querySelectorAll('style[data-emk]').forEach(function (s) { s.remove(); });
      bindLegacyPanel(root);
    });
  }

  function resetLayout() {
    safe(function () { localStorage.removeItem(PM_KEY); });
    safe(function () { localStorage.removeItem(DOCK_KEY); });
    safe(function () { localStorage.removeItem('em_fab_pos_v1'); });
    safe(function () {
      var c5 = window.EM505 || window.__EM505__;
      if (c5 && c5.actions && typeof c5.actions.resetPos === 'function') c5.actions.resetPos();
    });
    safe(function () {
      if (window.EM && EM.panel && typeof EM.panel.resetFabPos === 'function') EM.panel.resetFabPos();
    });
    created.forEach(function (inst) {
      if (inst && inst.dockable && typeof inst.setDocked === 'function') safe(function () { inst.setDocked(true, false); });
    });
    externalDocks.forEach(function (ctrl) {
      if (ctrl && typeof ctrl.setDocked === 'function') safe(function () { ctrl.setDocked(true, false); });
    });
    byElement.forEach(function (rec) { rec.autoSlot = false; });
    byElement.forEach(function (rec) {
      rec.userPinned = rec.nearPlaced = false;
      rec.autoSlot = true;
      if (rec.docked && canDockPage()) {
        applyDockedRect(rec.el, rec.dockWidth);
      } else {
        var slot = autoSlot(rec.el);
        setXY(rec.el, slot.x, slot.y);
        rec.handle.clamp();
      }
    });
    scan();
  }

  var jobs = new Set(), frame = 0;
  function every(ms, fn, opts) {
    var job = { ms: Math.max(16, ms | 0), fn: fn, last: 0, when: opts && opts.when };
    if (!stopped) jobs.add(job);
    return { stop: function () { jobs.delete(job); } };
  }
  function loop(now) {
    if (stopped) return;
    if (!document.hidden) Array.from(jobs).forEach(function (job) {
      if (!jobs.has(job) || now - job.last < job.ms) return;
      job.last = now;
      if (!job.when || safe(job.when, true)) safe(function () { job.fn(now); });
    });
    if (!stopped) frame = requestAnimationFrame(loop);
  }

  var resizeTimer = 0, scanTimer = 0;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(scan, 120);
  }
  function queueScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(function () { scanTimer = 0; scan(); }, 60);
  }
  function onPointerDown(ev) {
    var path = ev.composedPath();
    for (var i = 0; i < path.length; i++) {
      if (byElement.has(path[i])) { raise(path[i]); break; }
    }
    queueScan();
  }

  function rebind() { sweepExisting(); scan(); }

  /* ================================================= 无损激活确认弹窗 (防误刷清空画布) */
  function countUserCanvasObjects() {
    var c = safe(function () {
      return (window.EM505 && window.EM505.find && window.EM505.find.fabric && window.EM505.find.fabric()) || window.__emFabric;
    }, null);
    if (!c || typeof c.getObjects !== 'function') return -1;
    var objs = c.getObjects() || [];
    var cnt = 0;
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      if (!o) continue;
      var id = String(o.id || '');
      if (id === 'workspace' || id.indexOf('workspace') === 0 || id.indexOf('_em') === 0 || o._emOverlay || o.__emHelper) continue;
      if (o.visible === false && o.selectable === false && o.evented === false) continue;
      cnt++;
    }
    return cnt;
  }

  function escHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  var safeReloadHost = null;
  function confirmSafeReload(opts) {
    opts = opts || {};
    var feature = opts.feature || '底层功能钩子';
    var detail = opts.detail || '';
    var onReload = typeof opts.onReload === 'function' ? opts.onReload : function () { location.reload(); };
    var cnt = countUserCanvasObjects();
    var hasWork = cnt !== 0;

    if (safeReloadHost) { safe(function () { safeReloadHost.remove(); }); safeReloadHost = null; }
    var host = document.createElement('div');
    host.id = 'em-safe-reload-modal';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483645;pointer-events:auto';
    var sh = host.attachShadow({ mode: 'open' });
    var badgeHtml = hasWork
      ? '<span class="sr-badge warn">画布防丢失保护</span>'
      : '<span class="sr-badge ok">当前为空画布 · 可安全激活</span>';
    var bulletsHtml = hasWork
      ? ('<li>检测到当前画布已有 <b>' + (cnt > 0 ? cnt + ' 个设计图层' : '正在编辑的内容') + '</b>，直接刷新会清空未保存的改动。</li>' +
         '<li>建议先 <b>按 Ctrl+S 保存项目</b> 后再点「我已保存，立即刷新」；或直接点下方<b>「暂不刷新」</b>，之后新开/重开画布时会自动无感生效。</li>' +
         (detail ? '<li>' + escHtml(detail) + '</li>' : ''))
      : ('<li>当前画布尚未放置内容，轻载 1 次即可立刻激活「' + escHtml(feature) + '」，不会丢失任何设计。</li>' +
         '<li>后续新打开画布会自动挂载，无需再次手动刷新。</li>' +
         (detail ? '<li>' + escHtml(detail) + '</li>' : ''));

    sh.innerHTML =
      '<style>' +
      ':host{font-family:"Mont For Anker",-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}' +
      '.sr-back{position:fixed;inset:0;background:rgba(15,23,42,.42);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:16px;animation:srFade .14s ease-out}' +
      '@keyframes srFade{from{opacity:0}to{opacity:1}}' +
      '.sr-card{width:388px;max-width:calc(100vw - 32px);background:#fff;border:1px solid #e5e7eb;border-radius:14px;box-shadow:0 20px 50px rgba(15,23,42,.22),0 2px 10px rgba(15,23,42,.08);overflow:hidden;color:#1f2329}' +
      '.sr-hd{padding:14px 16px 10px;display:flex;align-items:flex-start;justify-content:space-between;gap:10px}' +
      '.sr-badge{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:600;margin-bottom:6px}' +
      '.sr-badge.warn{background:#fff7ed;color:#c2410c;border:1px solid #fed7aa}' +
      '.sr-badge.ok{background:#ecfdf5;color:#15803d;border:1px solid #bbf7d0}' +
      '.sr-title{font-size:14.5px;font-weight:700;line-height:1.35;color:#111827}' +
      '.sr-x{width:26px;height:26px;border:0;border-radius:7px;background:transparent;color:#6b7280;font-size:16px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex:none}' +
      '.sr-x:hover{background:#f3f4f6;color:#111827}' +
      '.sr-bd{padding:0 16px 14px}' +
      '.sr-list{margin:0;padding:10px 12px 10px 26px;background:#f8fafc;border:1px solid #eef0f3;border-radius:10px;font-size:12px;line-height:1.65;color:#475569}' +
      '.sr-list li{margin:3px 0}.sr-list b{color:#111827}' +
      '.sr-ft{padding:10px 16px 14px;display:flex;align-items:center;justify-content:flex-end;gap:8px;border-top:1px solid #f1f5f9;background:#fafbfc}' +
      '.sr-btn{height:32px;padding:0 13px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid #d6d9de;background:#fff;color:#374151;transition:background .12s,border-color .12s}' +
      '.sr-btn:hover{background:#f3f4f6;border-color:#cbd5e1}' +
      '.sr-btn.warn{border-color:#fdba74;color:#b45309;background:#fffbf5}' +
      '.sr-btn.warn:hover{background:#fff7ed;border-color:#f97316}' +
      '.sr-btn.pri{background:#1f1f1f;border-color:#1f1f1f;color:#fff}' +
      '.sr-btn.pri:hover{background:#333}' +
      '</style>' +
      '<div class="sr-back" id="sr-back">' +
      '  <div class="sr-card" role="dialog" aria-modal="true">' +
      '    <div class="sr-hd">' +
      '      <div>' + badgeHtml + '<div class="sr-title">' + (hasWork ? ('激活「' + escHtml(feature) + '」需刷新当前页') : ('立即激活「' + escHtml(feature) + '」？')) + '</div></div>' +
      '      <button type="button" class="sr-x" id="sr-x" title="关闭">×</button>' +
      '    </div>' +
      '    <div class="sr-bd"><ul class="sr-list">' + bulletsHtml + '</ul></div>' +
      '    <div class="sr-ft">' +
      (hasWork
        ? '<button type="button" class="sr-btn warn" id="sr-go">我已保存，立即刷新</button><button type="button" class="sr-btn pri" id="sr-later">暂不刷新（下次自动生效）</button>'
        : '<button type="button" class="sr-btn" id="sr-later">暂不刷新</button><button type="button" class="sr-btn pri" id="sr-go">立即安全激活</button>') +
      '    </div>' +
      '  </div>' +
      '</div>';

    document.body.appendChild(host);
    safeReloadHost = host;

    return new Promise(function (resolve) {
      function done(reloaded) {
        window.removeEventListener('keydown', onEsc, true);
        if (safeReloadHost === host) safeReloadHost = null;
        safe(function () { host.remove(); });
        resolve(reloaded);
      }
      function onEsc(e) {
        if (e.key === 'Escape') { e.preventDefault(); done(false); }
      }
      window.addEventListener('keydown', onEsc, true);
      sh.getElementById('sr-x').onclick = function () { done(false); };
      sh.getElementById('sr-later').onclick = function () {
        done(false);
        if (window.EM && window.EM.toast) window.EM.toast('已保持当前画布不动，下次新开或重开画布会自动生效', 2600);
      };
      sh.getElementById('sr-back').onclick = function (e) { if (e.target.id === 'sr-back') done(false); };
      sh.getElementById('sr-go').onclick = function () {
        done(true);
        if (window.EM && window.EM.toast) window.EM.toast('正在刷新以激活「' + feature + '」…', 1500);
        setTimeout(function () { safe(onReload); }, 180);
      };
    });
  }

  function dispose() {
    if (stopped) return;
    stopped = true;
    if (safeReloadHost) { safe(function () { safeReloadHost.remove(); }); safeReloadHost = null; }
    cancelAnimationFrame(frame);
    clearTimeout(resizeTimer);
    clearTimeout(scanTimer);
    jobs.clear();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('DOMContentLoaded', rebind);
    if (resizeObserver) resizeObserver.disconnect();
    byElement.forEach(function (rec) { rec.handle.destroy(); });
    standaloneFolds.forEach(function (off) { off(); });
    escPanels.clear();
    created.clear();
    externalDocks.clear();
    gated.forEach(function (_, host) { restoreGate(host); });
    document.querySelectorAll('[data-em-gated="1"]').forEach(function (el) { el.removeAttribute('data-em-gated'); });
    var gs = document.getElementById('em-ui-gate-style');
    if (gs) gs.remove();
    roots.forEach(function (_, root) { removeTheme(root); });
    roots.clear();
    if (proto.attachShadow === attachThemed) safe(function () { proto.attachShadow = attach; });
  }

  window.EMUI = {
    version: VERSION, sheet: sheet, css: CSS,
    ensureLightTheme: ensureLightTheme, adopt: ensureLightTheme,
    icon: icon, every: every, scan: scan, resetLayout: resetLayout,
    clampToViewport: clampToViewport, positionNear: positionNear, makeDraggable: makeDraggable, bindEscClose: bindEscClose, createPanel: createPanel,
    canDockPage: canDockPage, getDockRect: getDockRect, applyDockedRect: applyDockedRect, clearDockedStyles: clearDockedStyles,
    registerExternalDock: registerExternalDock, closeDocked: closeDocked,
    confirmSafeReload: confirmSafeReload,
    closeAllPanels: function (exceptId) {
      created.forEach(function (inst, key) {
        if (exceptId && (key === exceptId || key === 'em-' + exceptId + '-host')) return;
        if (inst && inst.isOpen()) safe(inst.close);
      });
      externalDocks.forEach(function (ctrl, key) {
        if (exceptId && key === exceptId) return;
        if (ctrl && typeof ctrl.isOpen === 'function' && ctrl.isOpen() && typeof ctrl.close === 'function') safe(ctrl.close);
      });
    },
    place: function (el) {
      var rec = byElement.get(el);
      if (rec) rec.handle.clamp();
      return !!rec;
    },
    panels: managed,
    list: function () {
      return Array.from(managed.values(), function (rec) {
        return { key: rec.key, x: rec.x, y: rec.y, w: Math.round(rec.el.getBoundingClientRect().width) };
      });
    },
    __rebind: rebind, __dispose: dispose,
  };

  window.addEventListener('resize', onResize);
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('keydown', onKeyDown, true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', rebind, { once: true });
  else rebind();
  every(700, scan, { when: function () { return roots.size || managed.size; } });
  frame = requestAnimationFrame(loop);
  if (window.EM) safe(function () { window.EM.ui = window.EMUI; });
  console.log('[EMUI] design kit ' + VERSION + ' ready');
})();
