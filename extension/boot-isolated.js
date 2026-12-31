/**
 * boot-isolated.js — MV3 ISOLATED-world static asset base handoff (document_start).
 * Passes ONLY the read-only extension asset base URL (`chrome-extension://<id>/assets/`)
 * to the MAIN-world bundle, which immediately validates, snapshots into a private closure,
 * and deletes the DOM attribute. Zero privileged APIs, zero network calls.
 */
(() => {
  'use strict';
  const pathname = (typeof location !== 'undefined' && location.pathname) || '';
  if (!/^\/editor\/2d(?:\/|$)/i.test(pathname)) return;
  let assetBase = '';
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
      assetBase = chrome.runtime.getURL('assets/');
    } else if (typeof browser !== 'undefined' && browser.runtime && typeof browser.runtime.getURL === 'function') {
      assetBase = browser.runtime.getURL('assets/');
    }
  } catch (_) {}
  if (!assetBase) return;

  function stamp() {
    const root = document.documentElement;
    if (!root) return false;
    try {
      root.dataset.craftkitWebExt = '1';
      root.dataset.craftkitAssetBase = assetBase;
      return true;
    } catch (_) {
      return false;
    }
  }

  if (!stamp()) {
    const obs = new MutationObserver(() => {
      if (stamp()) obs.disconnect();
    });
    try {
      obs.observe(document, { childList: true });
      setTimeout(() => { try { obs.disconnect(); } catch (_) {} }, 5000);
    } catch (_) {}
  }
})();
