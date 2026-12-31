/**
 * plugin-catalog.mjs — Single-source ordered plugin catalog & target-aware bundle composer
 * shared by desktop/host/build-bundle.mjs (Desktop CDP) and extension/build-extension.mjs (MV3 Web Extension).
 *
 * Security model (B1):
 *   - Execution target & capabilities are baked in at build time inside a private,
 *     Object.freeze()d lexical closure (__CRAFTKIT_CAP__), never trusting mutable window globals.
 *   - Desktop target requires CRITICAL_PLUGINS (snapshot-vault) and enforces __emCriticalReady.
 *   - Web Extension target strictly allows ONLY the 9 pure-frontend plugins, rejects any excluded plugin body,
 *     forbids loopback/bridge/hardware capabilities, and validates static extension asset handoff.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const PLUGIN_ID = Object.freeze({
  'magic-eraser.js': 'magic-eraser',
  'magic-height.js': 'magic-height',
  'img-enhance.js': 'img-enhance',
  'hd-export.js': 'hd-export',
  'snap-align.js': 'snap-align',
  'psd-layers.js': 'psd-layers-native',
  'craft-forge.js': 'craft-forge',
  'canvas-bg.js': 'canvas-bg',
  'tight-bounds.js': 'tight-bounds',
  'perf-focus.js': 'perf-focus',
  'snapshot-vault.js': 'snapshot-vault',
  'global-hub.js': 'global-hub',
  'mascot-buddy.js': 'mascot-buddy',
  'soft-ultra-unlock.js': 'soft-ultra-unlock',
});

export const ORPHAN_HOSTS = Object.freeze({
  'magic-eraser': ['em-magic-host', 'em-magic-eraser-host'],
  'magic-height': ['em-mh-host', 'em-mh-pv3d-bar', 'em-mh-3d-notice'],
  'img-enhance': ['em-enhance-host', 'em-img-enhance-host', 'em-img-doctor-host', 'em-img-upscale-host', 'em-id-hospital', 'em-up-hospital'],
  'hd-export': ['em-hdexport-host', 'em-hd-export-host'],
  'snap-align': ['em-snap-host', 'em-snap-align-host', 'em-snap-hud'],
  'psd-layers-native': ['em-psd-pill', 'em-psd-panel', 'em-psd-host'],
  'craft-forge': ['em-craft-forge-host'],
  'canvas-bg': ['em-canvas-bg-host'],
  'tight-bounds': ['em-tight-bounds-host'],
  'perf-focus': ['em-perf-focus-host', 'em-pf-focus-pill', 'em-pf-lottie-style'],
  'snapshot-vault': ['em-snapshot-vault-host'],
  'global-hub': ['em-global-hub-host'],
  'mascot-buddy': ['em-mascot-buddy-host'],
  'soft-ultra-unlock': [],
});

export const DESKTOP_ORDER = Object.freeze([
  'psd-layers.js',
  'tight-bounds.js',
  'magic-eraser.js',
  'canvas-bg.js',
  'img-enhance.js',
  'hd-export.js',
  'craft-forge.js',
  'magic-height.js',
  'snap-align.js',
  'snapshot-vault.js',
  'global-hub.js',
  'perf-focus.js',
  'mascot-buddy.js',
  'soft-ultra-unlock.js',
]);

// H03 / P1-02: Desktop hardware-safety plugins (failure MUST block __EM_BUNDLE_V commit)
export const DESKTOP_CRITICAL_PLUGINS = Object.freeze(['snapshot-vault.js']);

// B1: Exact 9 pure-frontend, zero-hardware, zero-loopback plugins allowed in Official Web Editor MV3 Extension
export const WEB_EXT_ORDER = Object.freeze([
  'psd-layers.js',
  'tight-bounds.js',
  'magic-eraser.js',
  'canvas-bg.js',
  'hd-export.js',
  'magic-height.js',
  'snap-align.js',
  'perf-focus.js',
  'mascot-buddy.js',
]);

export const WEB_EXT_EXCLUDED = Object.freeze([
  'edge-wall-color.js',
  'snapshot-vault.js',
  'soft-ultra-unlock.js',
  'craft-forge.js',
  'img-enhance.js',
  'global-hub.js',
]);

function readIf(p) {
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
}

export function scanStaticAssetsManifest(rtDir) {
  const spritesDir = path.join(rtDir, 'assets', 'sprites');
  const live2dDir = path.join(rtDir, 'assets', 'live2d');
  const packs = {};
  const assetRelPaths = [];
  if (fs.existsSync(spritesDir)) {
    for (const d of fs.readdirSync(spritesDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!d.isDirectory() || !/^[a-z0-9_-]{1,24}$/i.test(d.name)) continue;
      const list = fs.readdirSync(path.join(spritesDir, d.name))
        .filter((f) => /^[a-z0-9._-]{1,48}\.(webp|png|jpg)$/i.test(f))
        .sort();
      if (list.length) {
        packs[d.name] = list;
        for (const f of list) assetRelPaths.push(`assets/sprites/${d.name}/${f}`);
      }
    }
  }
  const live2d = fs.existsSync(live2dDir)
    ? fs.readdirSync(live2dDir).filter((f) => /^[a-z0-9._-]{1,64}\.(iki|json)$/i.test(f)).sort()
    : [];
  for (const f of live2d) assetRelPaths.push(`assets/live2d/${f}`);
  return { packs, live2d, assetRelPaths };
}

export function composeBundle({ target = 'desktop', desktopDir, staticManifest = null } = {}) {
  if (target !== 'desktop' && target !== 'web-ext') {
    throw new Error(`Unsupported CraftKit build target: ${target}`);
  }
  const rtDir = path.join(desktopDir, 'runtime');
  const pluginsDir = path.join(rtDir, 'plugins');
  const live2dRuntimeFile = path.join(rtDir, 'assets', 'live2d', 'iki-runtime.bundle.js');
  const isWeb = target === 'web-ext';
  const order = isWeb ? WEB_EXT_ORDER : DESKTOP_ORDER;

  if (isWeb) {
    // B1: Hard-verify allowlist/denylist disjointness and exact 9-plugin set
    const exclSet = new Set(WEB_EXT_EXCLUDED);
    if (order.length !== 9) throw new Error(`Web extension must have exactly 9 plugins, got ${order.length}`);
    for (const f of order) {
      if (exclSet.has(f)) throw new Error(`Forbidden plugin in web-ext build: ${f}`);
      if (!PLUGIN_ID[f]) throw new Error(`Unknown plugin ID for web-ext file: ${f}`);
    }
  }

  const capabilities = isWeb
    ? {
        target: 'web-ext',
        nativeBridge: false,
        loopback: false,
        hardwarePlugins: false,
        proBridge: false,
        staticAssetsOnly: true,
      }
    : {
        target: 'desktop',
        nativeBridge: true,
        loopback: true,
        hardwarePlugins: true,
        proBridge: true,
        staticAssetsOnly: false,
      };

  const parts = [];
  if (isWeb) {
    const manifestObj = staticManifest || scanStaticAssetsManifest(rtDir);
    if (!manifestObj.live2d.includes('anko.iki') || !manifestObj.packs.anko || !manifestObj.packs.anko.length) {
      throw new Error('Web extension build requires anko.iki and sprites/anko/* assets');
    }
    // B1 / B3 / B4 / B8: Wrap entire web-ext bundle inside a private lexical scope with frozen capabilities & validated asset snapshot
    parts.push(`(function () {
'use strict';
if (window.__EM_WEB_EXT_BOOTED__) return;
var __pPath = (location && location.pathname) || '';
if (!/^\\/editor\\/2d(?:\\/|$)/i.test(__pPath)) return;
var __CRAFTKIT_CAP__ = Object.freeze(${JSON.stringify(capabilities)});
var __CRAFTKIT_MANIFEST__ = Object.freeze({
  packs: Object.freeze(${JSON.stringify(manifestObj.packs)}),
  live2d: Object.freeze(${JSON.stringify(manifestObj.live2d)})
});
var __CRAFTKIT_STATIC_ASSETS__ = (function () {
  var rawBase = '';
  try {
    var root = document.documentElement;
    if (root && root.dataset && typeof root.dataset.craftkitAssetBase === 'string') {
      rawBase = root.dataset.craftkitAssetBase.trim();
      delete root.dataset.craftkitAssetBase;
      delete root.dataset.craftkitWebExt;
    }
  } catch (_) {}
  var validBase = (/^chrome-extension:\\/\\/[a-z0-9_-]{8,64}\\/assets\\/$/i.test(rawBase) ||
                   /^moz-extension:\\/\\/[a-z0-9-]{8,64}\\/assets\\/$/i.test(rawBase)) ? rawBase : '';
  return Object.freeze({
    baseUrl: validBase,
    valid: !!validBase,
    packs: __CRAFTKIT_MANIFEST__.packs,
    live2d: __CRAFTKIT_MANIFEST__.live2d
  });
})();
try { Object.defineProperty(window, '__EM_WEB_EXT__', { value: true, writable: false, configurable: false }); } catch (_) { window.__EM_WEB_EXT__ = true; }
window.__EM_WEB_EXT_BOOTED__ = true;
`);
  } else {
    parts.push(`var __CRAFTKIT_CAP__ = Object.freeze(${JSON.stringify(capabilities)});
var __CRAFTKIT_STATIC_ASSETS__ = null;`);
  }

  parts.push(
    '(function(){window.__emPluginErrors=window.__emPluginErrors||{};' +
      'window.__emRunPlugin=function(name,fn){try{fn();}catch(e){window.__emPluginErrors[name]=String((e&&e.stack)||e).slice(0,600);' +
      'try{console.error("[EM] plugin "+name+" 失败:",e&&e.message);}catch(_){}}}})();'
  );

  const runtimeSrc = readIf(path.join(rtDir, 'em-plugin-runtime.js'));
  if (runtimeSrc === null) throw new Error('Missing required runtime file: em-plugin-runtime.js');
  parts.push(runtimeSrc);

  const ui = readIf(path.join(rtDir, 'em-ui.js'));
  if (ui === null) throw new Error('Missing required runtime file: em-ui.js');
  parts.push(ui);

  const compat = readIf(path.join(rtDir, 'em-compat505.js'));
  if (compat === null) throw new Error('Missing required runtime file: em-compat505.js');
  parts.push(compat);

  // F08 / A8: Statically bundle @ikijs Live2D WebGL2 runtime (fail-closed if missing in web-ext or desktop)
  const ikiRuntime = readIf(live2dRuntimeFile);
  if (ikiRuntime === null) {
    throw new Error('Missing required Live2D runtime file: desktop/runtime/assets/live2d/iki-runtime.bundle.js');
  }
  parts.push('\n/* ==== bundled static live2d runtime (F08) ==== */');
  parts.push(`(function(){if(window.IkiLive2D&&window.IkiLive2D.IkiPlayer)return;\n${ikiRuntime}\nif(typeof IkiLive2D!=="undefined")window.IkiLive2D=IkiLive2D;})();`);

  const missing = [];
  parts.push('window.__emHotChanged = 0;');
  for (const f of order) {
    const body = readIf(path.join(pluginsDir, f));
    if (body === null) { missing.push(f); continue; }
    const pid = PLUGIN_ID[f] || f;
    const phash = crypto.createHash('sha1').update(body).digest('hex').slice(0, 8);
    const orphanHosts = ORPHAN_HOSTS[pid] || [];
    const psdCleanup = pid === 'psd-layers-native'
      ? "    try { if (typeof window.__EM_PSD_CLEANUP__ === 'function') window.__EM_PSD_CLEANUP__(); } catch (e) {}\n    try { delete window.__EM_PSD_LAYERS_VERSION__; } catch (e) { window.__EM_PSD_LAYERS_VERSION__ = ''; }\n"
      : '';
    const orphanCleanup = orphanHosts.length ? `    ${JSON.stringify(orphanHosts)}.forEach(function (__emId) {
      var __emNode = document.getElementById(__emId);
      if (__emNode) __emNode.remove();
    });\n` : '';
    parts.push('\n/* ==== plugin: ' + f + ' ==== */');
    parts.push(`window.__emRunPlugin(${JSON.stringify(f)}, function(){
  var __em = window.EM, __pl = __em && __em.state && __em.state.plugins;
  var __idx = __pl ? __pl.findIndex(function (p) { return p && p.id === ${JSON.stringify(pid)}; }) : -1;
  if (__idx >= 0) {
    var __old = __pl[__idx];
    if (__old.__hash === ${JSON.stringify(phash)} && !window.__EM_FORCE_UI_RELOAD__) return;
    try { if (typeof __old.stop === 'function') __old.stop(__em); } catch (e) {}
${psdCleanup}${orphanCleanup}    __pl.splice(__idx, 1);
  }
  try { if (window.__emPluginErrors) delete window.__emPluginErrors[${JSON.stringify(f)}]; } catch (e) {}
  window.__emHotChanged = (window.__emHotChanged || 0) + 1;
${body}
  __em = window.EM;
  __pl = __em && __em.state && __em.state.plugins;
  for (var __emI = __pl ? __pl.length - 1 : -1; __emI >= 0; __emI--) {
    var __emEntry = __pl[__emI];
    if (__emEntry && __emEntry.id === ${JSON.stringify(pid)}) {
      __emEntry.__hash = ${JSON.stringify(phash)};
      break;
    }
  }
});`);
  }

  if (isWeb) {
    // Web extension readiness check (strictly 9 web plugins, zero desktop hardware assertions)
    const reqIds = order.map((f) => PLUGIN_ID[f]);
    parts.push(`(function () {
  try {
    var __c = window.EM505 || window.__EM505__;
    if (__c && typeof __c.patchPlugins === 'function') __c.patchPlugins();
    if (__c && __c.actions && typeof __c.actions.render === 'function') __c.actions.render();
  } catch (e) {}
  try { delete window.__emHotChanged; } catch (e) { window.__emHotChanged = 0; }
  try { delete window.__EM_FORCE_UI_RELOAD__; } catch (e) { window.__EM_FORCE_UI_RELOAD__ = 0; }
  var __em = window.EM, __pl = (__em && __em.state && __em.state.plugins) || [];
  var __have = {};
  for (var i = 0; i < __pl.length; i++) if (__pl[i] && __pl[i].id) __have[__pl[i].id] = 1;
  var __req = ${JSON.stringify(reqIds)};
  var __missing = __req.filter(function (id) { return !__have[id]; });
  window.__emWebExtReady = { ok: !!(__em && __em.__emRuntime && __missing.length === 0), target: 'web-ext', count: __pl.length, missing: __missing };
})();
})();`);
  } else {
    // Desktop hardware-safety readiness gate (H03 / P1-02 — preserved 100% verbatim)
    parts.push(`(function () {
  try {
    var __c = window.EM505 || window.__EM505__;
    if (__c && typeof __c.patchPlugins === 'function') __c.patchPlugins();
    if (__c && __c.actions && typeof __c.actions.render === 'function') __c.actions.render();
  } catch (e) {}
  if (window.__emHotChanged) {
    try {
      var __emHost = document.getElementById('em-plugin-host');
      var __emRows = __emHost && __emHost.shadowRoot && __emHost.shadowRoot.querySelector('#em-rows');
      if (__emRows) __emRows.__sig = '';
    } catch (e) {}
    try {
      var __em = window.EM;
      if (__em && __em.panel && typeof __em.panel.isOpen === 'function' && __em.panel.isOpen() &&
          typeof __em.panel.toggle === 'function') __em.panel.toggle(true);
    } catch (e) {}
  }
  try { delete window.__emHotChanged; } catch (e) { window.__emHotChanged = 0; }
  try { delete window.__EM_FORCE_UI_RELOAD__; } catch (e) { window.__EM_FORCE_UI_RELOAD__ = 0; }
  // H03 / P1-02: 关键安全组件就绪自检 —— 任一失败立即抛错，禁止注入器提交 __EM_BUNDLE_V！
  var __critErrs = [];
  if (!window.EM || !window.EM.__emRuntime) __critErrs.push('runtime_not_ready');
  var __critFiles = ${JSON.stringify(DESKTOP_CRITICAL_PLUGINS)};
  for (var __ci = 0; __ci < __critFiles.length; __ci++) {
    var __cf = __critFiles[__ci];
    if (window.__emPluginErrors && window.__emPluginErrors[__cf]) {
      __critErrs.push(__cf + ': ' + window.__emPluginErrors[__cf]);
    }
  }
  if (!window.__EM_SNAP_VAULT) __critErrs.push('snapshot-vault_api_missing');
  window.__emCriticalReady = { ok: __critErrs.length === 0, errors: __critErrs };
  if (__critErrs.length > 0) {
    throw new Error('[CraftKit] Critical safety plugins failed to initialize: ' + __critErrs.join(' | '));
  }
})();`);
  }

  if (missing.length > 0) {
    throw new Error('Missing required plugin source file(s): ' + missing.join(', '));
  }

  const src = parts.join('\n');
  if (isWeb) {
    // Defense-in-depth post-composition check: ensure no excluded plugin header leaked into web bundle
    for (const ex of WEB_EXT_EXCLUDED) {
      if (src.includes('/* ==== plugin: ' + ex + ' ====')) {
        throw new Error(`Security assertion failed: excluded plugin ${ex} found in web-ext bundle`);
      }
    }
  }
  return {
    src,
    missing,
    target,
    plugins: [...order],
    version: crypto.createHash('sha1').update(src).digest('hex').slice(0, 12),
  };
}
