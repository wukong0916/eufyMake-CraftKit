/*!
 * eufyMake Studio - 快照保险箱 (snapshot-vault v1.8.2)
 * -------------------------------------------------------------------------
 *   1. 保留 1 份临时「最近一次快照」用于停印意外中止时一键原位救回；
 *   2. 手动按需「存当前快照」（最多保留 3 张，跨画布/治具复用，支持导出/导入 .emsnap.json）；
 *   3. 统一 Studio 浅色安全确认弹窗（Shadow DOM 隔离），在载入、打印准备、正式开打及底层 command_print
 *      全链路采用内核级故障闭合（Fail-Closed）状态机守护喷头（F02/F03/F29/P0-02/P0-03/P1-08）：
 *      - 严格十进制激光测高解析 + 强 SN 绑定，禁止无 SN 历史快照或跨设备直接回放测高；
 *      - 单次原子打印许可（Single-Use Permit）绑定设备 SN + 重拍代次 + 复用代次 + 快照指纹；
 *      - 重拍计数与 reqId 强校验，连续重拍旧回执绝不误解除，重拍期间已打开弹窗确认自动失效；
 *      - 安全内核挂在 window 上与插件实例解耦，停用插件后再热更新仍持续留守 fail-closed 拦截。
 */
(function () {
  'use strict';
  const EM = window.EM;
  if (!EM || !EM.register) return;
  const PLUGIN_ID = 'snapshot-vault';
  const VERSION = '1.8.2';
  function getBridgeBase() {
    if (window.EM && typeof window.EM.getBridgeBase === 'function') return window.EM.getBridgeBase();
    const p = Number(window.__EM_BRIDGE_PORT__) || 17820;
    return `http://127.0.0.1:${p}`;
  }
  const IDB_NAME = 'em_snapshot_vault_idb_v1';
  const IDB_STORE = 'kv';
  const SESSION_GUARD_KEY = 'em_sv_reused_guard_v1';
  const MAX_SLOTS = 3;
  const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
  const MODAL_HOST_ID = 'em-sv-modal-host';

  // P0-02: 持久化快照安全内核（与插件实例生命周期完全分离，停用插件再热更新绝不丢失护航！）
  const KERNEL = (window.__EM_SV_SAFETY_KERNEL__ && typeof window.__EM_SV_SAFETY_KERNEL__ === 'object')
    ? window.__EM_SV_SAFETY_KERNEL__
    : (window.__EM_SV_SAFETY_KERNEL__ = {
        reusedActive: null,
        reusedGen: 0,
        retakeGen: 0,
        retakeSeq: 0,
        pendingRetakes: 0,
        pendingOutboundAcks: 0,
        permitSeq: 0,
        activePrintPermit: null,
        explicitClearObserved: false,
        activeGuardFn: null,
        diagNonce: 'em_sv_diag_' + Math.random().toString(36).slice(2) + '_' + Date.now().toString(36),
      });
  if (typeof KERNEL.reusedGen !== 'number') KERNEL.reusedGen = 0;
  if (typeof KERNEL.retakeGen !== 'number') KERNEL.retakeGen = 0;
  if (typeof KERNEL.retakeSeq !== 'number') KERNEL.retakeSeq = 0;
  if (typeof KERNEL.pendingRetakes !== 'number') KERNEL.pendingRetakes = 0;
  if (typeof KERNEL.pendingOutboundAcks !== 'number') KERNEL.pendingOutboundAcks = 0;
  if (typeof KERNEL.permitSeq !== 'number') KERNEL.permitSeq = 0;
  if (!KERNEL.diagNonce) KERNEL.diagNonce = 'em_sv_diag_' + Math.random().toString(36).slice(2);

  if (window.__EM_SNAP_VAULT && typeof window.__EM_SNAP_VAULT.stop === 'function') {
    try { window.__EM_SNAP_VAULT.stop({ forceHotReload: true }); } catch (_) {}
  }

  const compat = () => window.EM505 || window.__EM505__;
  const toast = (m, ms) => EM && EM.toast && EM.toast(m, ms);
  const is2dPage = () => {
    const pg = compat()?.page?.() || EM?.page?.() || 'editor2d';
    return pg === 'editor2d' || pg === '2dStudio';
  };

  const S = {
    open: false,
    started: false,
    busy: false,
    storageMode: 'probing', // 'bridge' | 'idb'
    items: [],
    lastMeta: null,
    lastCanceledAt: 0,
    persistFailed: false,
    statusText: '',
    _seededLastAt: 0,
  };
  Object.defineProperty(S, 'reusedActive', {
    get: () => KERNEL.reusedActive,
    set: (v) => { KERNEL.reusedActive = v || null; },
    enumerable: true,
    configurable: true,
  });
  const H = { panel: null, shadow: null, modalHost: null };
  let offBridgeIn = null;
  let offBridgeOut = null;
  let reconcileTimer = 0;
  let bridgeGuardTimer = 0;
  let lastSyncedLiveFp = '';
  let printClickGuardBound = false;
  let bypassTarget = null;
  let bypassUntil = 0;
  let svBridgeGuardRef = null;
  let activeModalResolve = null;

  function extractPayloadDeviceSn(msg) {
    const d = msg && msg.data;
    if (!d || typeof d !== 'object') return '';
    return String(d.device_sn || d.sn || d.deviceSn || d.printer_sn || d.printerSn || '').trim();
  }

  function readCurrentProjectId() {
    try {
      const sp = new URLSearchParams(location.search || '');
      return String(sp.get('project_id') || sp.get('projectId') || '').trim();
    } catch (_) {
      return '';
    }
  }

  function issueSingleUsePermit(info, opts = {}) {
    if (!info || info.state === 'RETAKE_PENDING') return null;
    const liveSn = String((opts && opts.liveSn) || readLiveEditorSnapshotState().deviceSn || '').trim();
    const infoSn = String(info.deviceSn || '').trim();
    // F-P1-02: 严禁给与当前在线打印机 SN 不匹配的旧快照签发打印许可！
    if (infoSn && liveSn && infoSn !== liveSn) return null;
    const boundSn = String(liveSn || infoSn || '').trim();
    if (!boundSn) return null;
    const now = Date.now();
    KERNEL.activePrintPermit = {
      permitId: ++KERNEL.permitSeq,
      fp: info.fp || '',
      deviceSn: boundSn,
      reusedGen: KERNEL.reusedGen,
      retakeGen: KERNEL.retakeGen,
      projectId: String((opts && opts.projectId) || readCurrentProjectId() || '').trim(),
      createdAt: now,
      expiresAt: now + 30000, // 仅覆盖点击「开始打印」→ 紧随的 1 次 command_print，消耗即失效
      used: false,
    };
    return KERNEL.activePrintPermit;
  }
  function consumeSingleUsePermit(info, opts = {}) {
    const p = KERNEL.activePrintPermit;
    if (!p || p.used || !info) return false;
    // P0-03: 原子消费，校验失败亦立即吊销，禁止残留复用
    p.used = true;
    KERNEL.activePrintPermit = null;
    if (info.state === 'RETAKE_PENDING') return false;
    if (p.reusedGen !== KERNEL.reusedGen || p.retakeGen !== KERNEL.retakeGen) return false;
    if (Date.now() > p.expiresAt) return false;
    if (p.fp !== (info.fp || '')) return false;
    const liveSn = String((opts && opts.liveSn) !== undefined ? opts.liveSn : (readLiveEditorSnapshotState().deviceSn || '')).trim();
    const payloadSn = String((opts && opts.payloadSn) || '').trim();
    const infoSn = String(info.deviceSn || '').trim();
    // P0-03: 许可必须匹配当前实时设备 SN 及打印载荷设备 SN（设备从 A 切至 B 立即拒绝！）
    if (!p.deviceSn) return false;
    if (liveSn && p.deviceSn !== liveSn) return false;
    if (!liveSn && infoSn && p.deviceSn !== infoSn) return false;
    if (payloadSn && p.deviceSn !== payloadSn) return false;
    if (infoSn && p.deviceSn !== infoSn) return false;
    const pid = String((opts && opts.projectId) || '').trim();
    if (p.projectId && pid && p.projectId !== pid) return false;
    return true;
  }
  function revokePrintPermit() {
    KERNEL.activePrintPermit = null;
  }

  function releaseHardwareGuardsIfStopped() {
    if (S.started || KERNEL.reusedActive) return;
    if (KERNEL.activeGuardFn === interceptOutgoingPrint) {
      KERNEL.activeGuardFn = null;
    }
    if (window.__EM_SV_BRIDGE_GUARD_FN__ === interceptOutgoingPrint) {
      window.__EM_SV_BRIDGE_GUARD_FN__ = null;
    }
    clearInterval(bridgeGuardTimer);
    bridgeGuardTimer = 0;
    unbindPrintClickGuard();
    if (offBridgeIn) { try { offBridgeIn(); } catch (_) {} offBridgeIn = null; }
    if (offBridgeOut) { try { offBridgeOut(); } catch (_) {} offBridgeOut = null; }
  }

  function persistReusedActive() {
    try {
      if (KERNEL.reusedActive) sessionStorage.setItem(SESSION_GUARD_KEY, JSON.stringify(KERNEL.reusedActive));
      else sessionStorage.removeItem(SESSION_GUARD_KEY);
      S.persistFailed = false;
    } catch (_) {
      S.persistFailed = true;
      if (KERNEL.reusedActive) {
        toast('浏览器存储受限：刷新后复用防撞提醒可能无法持久化，请务必核对台面测高', 3200);
      }
    }
  }
  function loadPersistedReusedActive() {
    try {
      const raw = sessionStorage.getItem(SESSION_GUARD_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object' || !obj.fp) return null;
      if (!obj.state) obj.state = 'REUSED_UNVERIFIED';
      return obj;
    } catch (_) {
      return null;
    }
  }
  function setReusedActive(val) {
    KERNEL.reusedGen += 1;
    KERNEL.reusedActive = val || null;
    if (!val) {
      KERNEL.pendingRetakes = 0;
      KERNEL.pendingOutboundAcks = 0;
      KERNEL.explicitClearObserved = false;
    } else {
      KERNEL.explicitClearObserved = false;
    }
    revokePrintPermit();
    persistReusedActive();
    if (!val) releaseHardwareGuardsIfStopped();
  }

  /* ---------------- 浏览器 IndexedDB 离线兜底（Lite 零后端也能完整使用） ---------------- */
  let idbPromise = null;
  function openIdb() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('IndexedDB 不可用')); return; }
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
    });
    return idbPromise;
  }
  async function idbGet(key) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const r = tx.objectStore(IDB_STORE).get(key);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function idbPut(key, val) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  async function idbDel(key) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  function extractHeightMm(photoInfo) {
    // F02: 严格十进制数值解析，拒绝 " "、[]、[10]、"0x10"、布尔值等隐式强制转换
    if (!photoInfo || typeof photoInfo !== 'object') return null;
    const raw = photoInfo.height;
    let h;
    if (typeof raw === 'number') {
      h = raw;
    } else if (typeof raw === 'string') {
      const s = raw.trim();
      if (!s || !/^\d+(?:\.\d+)?$/.test(s)) return null;
      h = Number(s);
    } else {
      return null;
    }
    if (!Number.isFinite(h) || h < 0 || h > 250) return null;
    return Math.round(h * 100) / 100;
  }
  function sanitizeThumbUrl(url) {
    if (typeof url !== 'string' || url.length > 500000) return '';
    return /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(url) ? url : '';
  }
  async function fetchBridgeJson(path, opts = {}, timeoutMs = 1800) {
    const ac = new AbortController();
    const tm = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const hdrs = Object.assign({}, (opts && opts.headers) || {});
      const tk = (typeof window.__EM_BRIDGE_TOKEN__ === 'string' && window.__EM_BRIDGE_TOKEN__.trim()) || '';
      if (tk && !hdrs['X-CraftKit-Token']) hdrs['X-CraftKit-Token'] = tk;
      const resp = await fetch(`${getBridgeBase()}${path}`, Object.assign({ cache: 'no-store' }, opts, { headers: hdrs, signal: ac.signal }));
      const j = await resp.json().catch(() => null);
      if (!resp.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + resp.status));
      S.storageMode = 'bridge';
      return j;
    } finally {
      clearTimeout(tm);
    }
  }

  function toImageDataUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    if (raw.startsWith('data:image/') || raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('blob:')) return raw;
    const mime = raw.startsWith('/9j/') ? 'image/jpeg' : 'image/png';
    return `data:${mime};base64,${raw}`;
  }

  async function makeThumbDataUrl(plateImage, maxW = 144) {
    try {
      const src = toImageDataUrl(plateImage);
      if (!src) return '';
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        try { i.crossOrigin = 'anonymous'; } catch (_) {}
        i.src = src;
      });
      const w = img.naturalWidth || img.width || 1;
      const h = img.naturalHeight || img.height || 1;
      const k = Math.min(1, maxW / Math.max(w, h));
      const cv = document.createElement('canvas');
      cv.width = Math.max(16, Math.round(w * k));
      cv.height = Math.max(16, Math.round(h * k));
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      return cv.toDataURL('image/jpeg', 0.7);
    } catch (_) {
      return '';
    }
  }

  function readLiveEditorSnapshotState() {
    const res = { deviceSn: '', snapshotData: null, probeFound: false };
    try {
      const rootEl = document.getElementById('root') || document.body.firstElementChild;
      if (!rootEl) return res;
      const fk = Object.keys(rootEl).find(x => x.startsWith('__reactFiber$') || x.startsWith('__reactContainer$'));
      let rf = fk ? rootEl[fk] : null;
      if (rf && rf.current) rf = rf.current;
      const seen = new Set();
      let steps = 0;
      const walk = (node) => {
        if (!node || seen.has(node) || steps++ > 2500) return;
        seen.add(node);
        const p = node.memoizedProps;
        if (p && typeof p === 'object') {
          if (!res.deviceSn && p.deviceData && p.deviceData.sn) res.deviceSn = String(p.deviceData.sn);
          if (!res.deviceSn && p.selectedDevice && p.selectedDevice.sn) res.deviceSn = String(p.selectedDevice.sn);
          if ('snapshotData' in p) {
            res.probeFound = true;
            if (!res.snapshotData && p.snapshotData && p.snapshotData.photoInfo && p.snapshotData.photoInfo.plate_image) {
              res.snapshotData = p.snapshotData;
            }
          }
        }
        walk(node.child);
        walk(node.sibling);
      };
      walk(rf);
    } catch (_) {}
    return res;
  }

  function formatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function escHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* =====================================================================
   * 统一 Studio 浅色安全确认 / 重命名弹窗（Shadow DOM 隔离，取代丑陋 confirm/prompt）
   * ===================================================================== */
  function closeActiveModal() {
    if (activeModalResolve) {
      const r = activeModalResolve;
      activeModalResolve = null;
      try { r(false); } catch (_) {}
    }
    if (H.modalHost) {
      try { H.modalHost.remove(); } catch (_) {}
      H.modalHost = null;
    }
    const stale = document.getElementById(MODAL_HOST_ID);
    if (stale) stale.remove();
  }

  function showSafetyModal(opts = {}) {
    closeActiveModal();
    return new Promise((resolve) => {
      const stage = opts.stage || 'load'; // 'load' | 'prepare' | 'start'
      const isDanger = stage === 'start';
      const title = opts.title || '防撞喷头安全确认';
      const badge = opts.badge || (stage === 'start' ? '最终确认' : (stage === 'prepare' ? '打印准备拦截' : '快照载入确认'));
      const snapName = opts.name || '已存快照';
      const hVal = (typeof opts.heightMm === 'number' && Number.isFinite(opts.heightMm))
        ? `${opts.heightMm.toFixed(2)} mm`
        : '未知测高';
      const bullets = Array.isArray(opts.bullets) && opts.bullets.length ? opts.bullets : [
        '请确认打印台面上的<b>材料位置与实际厚度</b>与拍快照时完全一致。',
        '若已更换更厚底材或移动治具却复用旧测高，跳过测高直接打印<b>可能撞伤喷头</b>。',
      ];
      const cancelText = opts.cancelText || '取消';
      const confirmText = opts.confirmText || '确认台面一致，继续';

      const host = document.createElement('div');
      host.id = MODAL_HOST_ID;
      host.style.cssText = 'position:fixed;inset:0;z-index:2147483450';
      const sh = host.attachShadow({ mode: 'open' });
      sh.innerHTML = `<style>
        :host{all:initial;font-family:'Mont For Anker',-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;color:#1f2329}
        .svm-ov{position:fixed;inset:0;background:rgba(15,23,42,.44);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:16px;animation:emFade .14s ease}
        @keyframes emFade{from{opacity:0}to{opacity:1}}
        .svm-dlg{width:384px;max-width:calc(100vw - 32px);background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;box-shadow:0 20px 48px rgba(15,23,42,.20);overflow:hidden;animation:emPop .16s ease}
        @keyframes emPop{from{transform:translateY(6px) scale(.98);opacity:0}to{transform:none;opacity:1}}
        .svm-hd{display:flex;align-items:center;gap:10px;padding:14px 16px 12px;border-bottom:1px solid #f1f5f9;background:#fff}
        .svm-ico{width:36px;height:36px;border-radius:10px;flex:none;display:flex;align-items:center;justify-content:center;background:${isDanger ? '#fef2f2' : '#fffbeb'};color:${isDanger ? '#dc2626' : '#d97706'};border:1px solid ${isDanger ? '#fecaca' : '#fde68a'}}
        .svm-htxt{flex:1;min-width:0}
        .svm-title{font-size:14px;font-weight:700;color:#1f2329;line-height:1.35}
        .svm-badge{display:inline-flex;align-items:center;margin-top:4px;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:600;line-height:1.2;background:${isDanger ? '#fef2f2' : '#fffbeb'};color:${isDanger ? '#b91c1c' : '#b45309'};border:1px solid ${isDanger ? '#fecaca' : '#fde68a'}}
        .svm-x{width:26px!important;height:26px!important;min-height:0!important;padding:0!important;border:0!important;background:transparent!important;color:#94a3b8!important;font-size:18px!important;line-height:1!important;border-radius:7px!important;cursor:pointer;display:flex;align-items:center;justify-content:center;flex:none}
        .svm-x:hover{background:#f1f5f9!important;color:#1f2329!important}
        .svm-bd{padding:14px 16px 14px;background:#fff}
        .svm-meta{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 11px;border-radius:10px;background:#f8fafc;border:1px solid #e5e7eb;margin-bottom:12px}
        .svm-ml{min-width:0;flex:1}
        .svm-mlbl{font-size:10.5px;color:#64748b;margin-bottom:2px}
        .svm-mname{font-size:12.5px;font-weight:600;color:#1f2329;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .svm-mh{flex:none;text-align:right;padding:4px 10px;border-radius:8px;background:${isDanger ? '#fef2f2' : '#fffbeb'};border:1px solid ${isDanger ? '#fecaca' : '#fde68a'}}
        .svm-mhlbl{font-size:10px;color:${isDanger ? '#b91c1c' : '#92400e'}}
        .svm-mhval{font-size:13.5px;font-weight:700;color:${isDanger ? '#dc2626' : '#b45309'};font-variant-numeric:tabular-nums}
        .svm-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:7px}
        .svm-list li{position:relative;padding-left:14px;font-size:12px;line-height:1.55;color:#334155}
        .svm-list li::before{content:"";position:absolute;left:2px;top:7px;width:5px;height:5px;border-radius:50%;background:${isDanger ? '#ef4444' : '#f59e0b'}}
        .svm-list b{color:#111827;font-weight:600}
        .svm-ft{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:11px 16px 14px;background:#fafbfc;border-top:1px solid #f1f5f9}
        .svm-btn{height:32px!important;min-height:32px!important;padding:0 14px!important;border-radius:8px!important;font:600 12px/1 'Mont For Anker',-apple-system,"Microsoft YaHei",sans-serif!important;cursor:pointer;transition:all .12s;border:1px solid #d6d9de!important;background:#fff!important;color:#334155!important}
        .svm-btn:hover{background:#f8fafc!important;border-color:#94a3b8!important;color:#111827!important}
        .svm-btn-pri{background:${isDanger ? '#dc2626' : '#1f2329'}!important;border-color:${isDanger ? '#dc2626' : '#1f2329'}!important;color:#fff!important}
        .svm-btn-pri:hover{background:${isDanger ? '#b91c1c' : '#333842'}!important;border-color:${isDanger ? '#b91c1c' : '#333842'}!important;color:#fff!important}
      </style>
      <div class="svm-ov" id="sv-ov" role="dialog" aria-modal="true" aria-label="${escHtml(title)}">
        <div class="svm-dlg">
          <div class="svm-hd">
            <div class="svm-ico" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/>
                <path d="M12 9v4"/><path d="M12 17h.01"/>
              </svg>
            </div>
            <div class="svm-htxt">
              <div class="svm-title">${escHtml(title)}</div>
              <div class="svm-badge">${escHtml(badge)}</div>
            </div>
            <button type="button" class="svm-x" id="sv-x" aria-label="取消">×</button>
          </div>
          <div class="svm-bd">
            <div class="svm-meta">
              <div class="svm-ml">
                <div class="svm-mlbl">复用快照来源</div>
                <div class="svm-mname" title="${escHtml(snapName)}">${escHtml(snapName)}</div>
              </div>
              <div class="svm-mh">
                <div class="svm-mhlbl">记录激光测高</div>
                <div class="svm-mhval">${escHtml(hVal)}</div>
              </div>
            </div>
            <ul class="svm-list">${bullets.map(b => `<li>${b}</li>`).join('')}</ul>
          </div>
          <div class="svm-ft">
            <button type="button" class="svm-btn" id="sv-cancel">${escHtml(cancelText)}</button>
            <button type="button" class="svm-btn svm-btn-pri" id="sv-ok">${escHtml(confirmText)}</button>
          </div>
        </div>
      </div>`;

      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        if (activeModalResolve === abortModal) activeModalResolve = null;
        window.removeEventListener('keydown', onKey, true);
        closeActiveModal();
        resolve(!!val);
      };
      const abortModal = () => done(false);
      activeModalResolve = abortModal;
      const onKey = (ev) => {
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); done(false); }
      };
      window.addEventListener('keydown', onKey, true);
      sh.getElementById('sv-ov').onclick = (ev) => { if (ev.target.id === 'sv-ov') done(false); };
      sh.getElementById('sv-x').onclick = () => done(false);
      sh.getElementById('sv-cancel').onclick = () => done(false);
      sh.getElementById('sv-ok').onclick = () => done(true);

      document.body.appendChild(host);
      H.modalHost = host;
      setTimeout(() => { try { sh.getElementById('sv-cancel').focus(); } catch (_) {} }, 10);
    });
  }

  function showRenameModal(initialName) {
    closeActiveModal();
    return new Promise((resolve) => {
      const host = document.createElement('div');
      host.id = MODAL_HOST_ID;
      host.style.cssText = 'position:fixed;inset:0;z-index:2147483450';
      const sh = host.attachShadow({ mode: 'open' });
      sh.innerHTML = `<style>
        :host{all:initial;font-family:'Mont For Anker',-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;color:#1f2329}
        .svm-ov{position:fixed;inset:0;background:rgba(15,23,42,.38);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:16px}
        .svm-dlg{width:340px;max-width:calc(100vw - 32px);background:#fff;border:1px solid #e5e7eb;border-radius:14px;box-shadow:0 18px 44px rgba(15,23,42,.18);overflow:hidden}
        .svm-hd{display:flex;align-items:center;justify-content:space-between;padding:13px 15px;border-bottom:1px solid #f1f5f9;font-size:13.5px;font-weight:700;background:#fff}
        .svm-x{width:24px!important;height:24px!important;min-height:0!important;padding:0!important;border:0!important;background:transparent!important;color:#94a3b8!important;font-size:16px!important;border-radius:6px!important;cursor:pointer}
        .svm-x:hover{background:#f1f5f9!important;color:#1f2329!important}
        .svm-bd{padding:14px 15px;background:#fff}
        .svm-inp{box-sizing:border-box;width:100%;height:34px!important;padding:0 10px!important;border:1px solid #d6d9de!important;border-radius:8px!important;font:500 13px/1 'Microsoft YaHei',sans-serif!important;color:#1f2329!important;outline:none}
        .svm-inp:focus{border-color:#22c55e!important;box-shadow:0 0 0 3px rgba(34,197,94,.16)!important}
        .svm-ft{display:flex;justify-content:flex-end;gap:8px;padding:10px 15px 13px;background:#fafbfc;border-top:1px solid #f1f5f9}
        .svm-btn{height:30px!important;min-height:30px!important;padding:0 13px!important;border-radius:8px!important;font:600 12px/1 'Microsoft YaHei',sans-serif!important;cursor:pointer;border:1px solid #d6d9de!important;background:#fff!important;color:#334155!important}
        .svm-btn-pri{background:#1f2329!important;border-color:#1f2329!important;color:#fff!important}
      </style>
      <div class="svm-ov" id="sv-ov">
        <div class="svm-dlg">
          <div class="svm-hd"><span>重命名快照 / 治具</span><button type="button" class="svm-x" id="sv-x">×</button></div>
          <div class="svm-bd"><input class="svm-inp" id="sv-inp" maxlength="60" placeholder="例如：亚克力卡砖 3mm 治具"></div>
          <div class="svm-ft">
            <button type="button" class="svm-btn" id="sv-cancel">取消</button>
            <button type="button" class="svm-btn svm-btn-pri" id="sv-ok">保存</button>
          </div>
        </div>
      </div>`;
      const inp = sh.getElementById('sv-inp');
      inp.value = initialName || '';
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        window.removeEventListener('keydown', onKey, true);
        closeActiveModal();
        resolve(val);
      };
      const onKey = (ev) => {
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); done(null); }
        else if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); done(inp.value); }
      };
      window.addEventListener('keydown', onKey, true);
      sh.getElementById('sv-ov').onclick = (ev) => { if (ev.target.id === 'sv-ov') done(null); };
      sh.getElementById('sv-x').onclick = () => done(null);
      sh.getElementById('sv-cancel').onclick = () => done(null);
      sh.getElementById('sv-ok').onclick = () => done(inp.value);
      document.body.appendChild(host);
      H.modalHost = host;
      setTimeout(() => { try { inp.focus(); inp.select(); } catch (_) {} }, 10);
    });
  }

  /* =====================================================================
   * 打印准备开始前 & 正式开始打印前 双重防撞喷头拦截守卫
   * ===================================================================== */
  const PREPARE_BTN_TEXT = /^(打印|准备打印|去打印|打印准备|仅打印轮廓|Print)$/i;
  const START_BTN_TEXT = /^(开始打印|立即打印|发送打印|发送至打印机|发送到打印机|确认打印|继续打印|Start\s*Print|Print\s*Now|Send\s*to\s*Printer|Confirm\s*Print)$/i;

  function detectPrintTriggerButton(ev) {
    if ((!S.started && !S.reusedActive) || !is2dPage()) return null;
    reconcileReusedStateWithCanvas();
    if (!S.reusedActive) return null;
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
    // 忽略插件自己的弹窗/面板
    for (const node of path) {
      if (node && node.id && (/^em-/.test(node.id) || node.id === MODAL_HOST_ID)) return null;
    }
    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;
      if (node.disabled || node.getAttribute?.('aria-disabled') === 'true') continue;
      const cls = typeof node.className === 'string' ? node.className : '';
      const txt = (node.textContent || '').trim();
      if (!txt || txt.length > 24) continue;

      // 1) 2D 画布右下角「打印 / 仅打印轮廓」按钮（进入发送打印准备/切片前）
      if (/_printButtonMain_|_printContourMenuItem_/.test(cls) ||
          (node.tagName === 'BUTTON' && PREPARE_BTN_TEXT.test(txt) && node.closest?.('[class*="_printButtonGroup_"],[class*="_printMenuWrap_"],[class*="_submitBottomBox_"]'))) {
        return { btn: node, stage: 'prepare', text: txt };
      }

      // 2) 打印预览/任务确认弹窗里的「开始打印 / 立即打印 / 发送打印」（真正向打印机下发前）
      if ((node.tagName === 'BUTTON' || node.getAttribute?.('role') === 'button' || /button|btn/i.test(cls)) &&
          START_BTN_TEXT.test(txt)) {
        const r = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
        if (r && r.width >= 36 && r.height >= 20 && r.height <= 80) {
          return { btn: node, stage: 'start', text: txt };
        }
      }
    }
    return null;
  }

  function onDocumentPrintClickCapture(ev) {
    if (!S.started && !S.reusedActive) return;
    if (S.reusedActive) reconcileReusedStateWithCanvas();
    if (!S.reusedActive) return;
    const hit = detectPrintTriggerButton(ev);
    if (!hit) return;
    if (bypassTarget === hit.btn && Date.now() < bypassUntil) {
      bypassTarget = null;
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();

    const info = S.reusedActive;
    const isStart = hit.stage === 'start';
    const modalSnap = {
      reusedGen: KERNEL.reusedGen,
      retakeGen: KERNEL.retakeGen,
      fp: info.fp || '',
      deviceSn: String(readLiveEditorSnapshotState().deviceSn || info.deviceSn || '').trim(),
    };
    showSafetyModal({
      stage: hit.stage,
      title: isStart ? '即将开始打印 · 最终防撞喷头确认' : '发送打印准备 · 复用快照安全提醒',
      badge: isStart ? '正式开始打印前' : '发送打印准备前',
      name: info.name || '已复用快照',
      heightMm: info.heightMm,
      bullets: isStart
        ? [
          '当前画布使用<b>复用快照旧测高</b>，即将直接下发打印机执行打印。',
          '请最后核对台面上<b>材料厚度未增高、治具位置未偏移</b>，否则可能撞伤喷头！',
          '本次确认仅生成<b>单次打印许可</b>（发送 1 次即消耗失效）；如已更换材料请重新拍快照。',
        ]
        : [
          '当前画布正在使用<b>复用快照</b>（跳过重新拍照与激光测高）。',
          '进入打印准备前，请确认打印台面上的<b>材料位置与实际厚度</b>与原快照一致。',
          '正式下发打印前系统还会再做一次最终确认，全程守护喷头安全。',
        ],
      cancelText: isStart ? '取消打印' : '取消并检查台面',
      confirmText: isStart ? '确认安全，开始打印' : '确认无误，进入打印准备',
    }).then((ok) => {
      if (!ok) {
        toast('已取消打印操作，可先核对台面或重新拍快照', 2400);
        return;
      }
      // P0-03: 弹窗确认返回时重新校验重拍状态、代次与当前在线设备 SN，禁止重拍期间凭旧弹窗放行
      const cur = S.reusedActive;
      const curLiveSn = String(readLiveEditorSnapshotState().deviceSn || '').trim();
      if (cur && (cur.state === 'RETAKE_PENDING' || KERNEL.retakeGen !== modalSnap.retakeGen || KERNEL.reusedGen !== modalSnap.reusedGen || cur.fp !== modalSnap.fp || (modalSnap.deviceSn && curLiveSn && curLiveSn !== modalSnap.deviceSn))) {
        revokePrintPermit();
        toast('确认期间检测到重拍或设备/快照状态变化，已中止本次放行，请重新核对', 3000);
        return;
      }
      if (isStart && cur) {
        const permit = issueSingleUsePermit(cur, { liveSn: curLiveSn, projectId: readCurrentProjectId() });
        if (!permit) {
          toast('当前无法确认匹配在线设备序列号（或已切换设备），拒绝签发单次打印许可', 3200);
          return;
        }
      }
      bypassTarget = hit.btn;
      bypassUntil = Date.now() + 900;
      try { hit.btn.click(); } catch (_) {}
    });
  }

  function interceptOutgoingPrint(self, orig, payload) {
    if (!S.reusedActive) return false;
    // P0-06: 仅识别内部非用户可控诊断令牌，绝不按 projectId 前缀（如 "diagonal-1"）豁免！
    if (payload && typeof payload === 'object' && payload.__emInternalDiagNonce === KERNEL.diagNonce) {
      return false;
    }
    const isCmdPrint = typeof payload === 'string'
      ? payload.indexOf('"command_print"') >= 0
      : (payload && typeof payload === 'object' && payload.action === 'command_print');
    if (!isCmdPrint) return false;
    const msg = parseBridgeMsg(payload);
    if (!msg) {
      // F03: 复用态下遇到无法解析的 command_print 负载直接故障闭合拦截！
      toast('检测到异常打印指令负载（复用快照护航中），已安全拦截', 3000);
      return true;
    }
    if (msg.action !== 'command_print') return false;
    const pid = String((msg.data && (msg.data.project_id || msg.data.projectId)) || '').trim();
    const payloadSn = extractPayloadDeviceSn(msg);
    reconcileReusedStateWithCanvas({ silentRender: true, autoArchive: false });
    if (!S.reusedActive) return false;
    const liveSn = String(readLiveEditorSnapshotState().deviceSn || '').trim();
    // F03 / P0-03: 单次原子许可严格核对 liveSn + payloadSn + reusedGen + retakeGen，消耗即失效
    if (consumeSingleUsePermit(S.reusedActive, { liveSn, payloadSn, projectId: pid })) return false;
    const info = S.reusedActive;
    // F-P1-02: 跨设备硬拦截 —— 若复用快照绑定了 A 机而当前在线/出站目标为 B 机，严禁通过兜底弹窗放行！
    if (info.deviceSn && ((liveSn && liveSn !== info.deviceSn) || (payloadSn && payloadSn !== info.deviceSn))) {
      revokePrintPermit();
      toast(`检测到打印机已切换（快照来自 ${info.deviceSn}，当前目标 ${payloadSn || liveSn}），禁止跨设备复用旧测高，请重新拍快照`, 4200);
      return true;
    }
    const modalSnap = {
      reusedGen: KERNEL.reusedGen,
      retakeGen: KERNEL.retakeGen,
      fp: info.fp || '',
      deviceSn: String(info.deviceSn || liveSn || payloadSn || '').trim(),
    };
    const retakeNote = info.state === 'RETAKE_PENDING'
      ? '检测到刚发起重拍但<b>尚未收到成功测高回执</b>，仍按旧复用测高从严保护！'
      : '检测到画布正在使用<b>复用快照旧测高</b>，且本次下发尚未获得与当前设备匹配的单次打印许可。';
    showSafetyModal({
      stage: 'start',
      title: '拦截未确认打印 · 最终防撞喷头确认',
      badge: '底层下发拦截',
      name: info.name || '已复用快照',
      heightMm: info.heightMm,
      bullets: [
        retakeNote,
        '请确认台面<b>材料厚度未增高、治具位置未偏移</b>，确认无误后再下发打印。',
        '本次确认仅放行当前这一笔打印任务，不会开放连续免确认窗口。',
      ],
      cancelText: '取消下发（保护喷头）',
      confirmText: '确认安全，仅放行本次打印',
    }).then((ok) => {
      if (!ok) {
        toast('已拦截未确认的复用快照打印请求（保护喷头）', 2800);
        return;
      }
      // P0-03 / F-P1-02: 异步弹窗确认返回时二次核对重拍代次、复用代次、快照来源 SN 与实时/载荷 SN
      const cur = S.reusedActive;
      const nowLiveSn = String(readLiveEditorSnapshotState().deviceSn || '').trim();
      const crossDevice = !!(cur && cur.deviceSn && ((nowLiveSn && nowLiveSn !== cur.deviceSn) || (payloadSn && payloadSn !== cur.deviceSn)));
      if (cur && (crossDevice || cur.state === 'RETAKE_PENDING' || KERNEL.retakeGen !== modalSnap.retakeGen || KERNEL.reusedGen !== modalSnap.reusedGen || cur.fp !== modalSnap.fp || (modalSnap.deviceSn && nowLiveSn && nowLiveSn !== modalSnap.deviceSn) || (payloadSn && nowLiveSn && payloadSn !== nowLiveSn))) {
        toast('确认期间检测到重拍或切换设备，已中止转发本次打印（保护喷头）', 3200);
        return;
      }
      try { orig.call(self, payload); } catch (_) {}
    });
    return true;
  }

  function hasBridgeWrapper(fn, flag) {
    let cur = fn, guard = 0;
    while (typeof cur === 'function' && guard++ < 64) {
      if (cur[flag]) return true;
      cur = cur.__emPrevPost;
    }
    return false;
  }

  function installBridgePrintGuard() {
    KERNEL.activeGuardFn = interceptOutgoingPrint;
    window.__EM_SV_BRIDGE_GUARD_FN__ = interceptOutgoingPrint;
    const am = window.anker_msg;
    if (!am || typeof am.postMessage !== 'function') return false;
    if (!am.__emPostChainCleanedV2 && am.__emDispatchHook && typeof am.__emDispatchHook.post === 'function') {
      if (am.postMessage !== am.__emDispatchHook.post && !am.postMessage.__emPrevPost) {
        try { am.postMessage = am.__emDispatchHook.post; } catch (_) {}
      }
      try { am.__emPostChainCleanedV2 = true; } catch (_) {}
    }
    if (hasBridgeWrapper(am.postMessage, '__emSvGuardWrapped')) return true;
    const orig = am.postMessage;
    const wrapped = function (payload) {
      // P0-02: 始终从持久化内核读取最新状态与守卫函数，绝不捕获旧实例闭包变量！
      const k = window.__EM_SV_SAFETY_KERNEL__;
      const fn = (k && k.activeGuardFn) || window.__EM_SV_BRIDGE_GUARD_FN__;
      const looksLikePrint = (typeof payload === 'string' && payload.indexOf('"command_print"') >= 0) ||
        (payload && typeof payload === 'object' && payload.action === 'command_print');
      if (typeof fn === 'function') {
        try {
          if (fn(this, orig, payload) === true) return;
        } catch (err) {
          // F03 / P0-02: 守卫抛异常时按内核最新 reusedActive 故障闭合拦截，绝不静默放行原包！
          console.error('[SV] print guard exception:', err);
          if (looksLikePrint && k && k.reusedActive) {
            try { window.EM && window.EM.toast && window.EM.toast('快照防撞守卫异常，已安全拦截本次打印发送', 3000); } catch (_) {}
            return;
          }
        }
      } else if (looksLikePrint && k && k.reusedActive) {
        // P0-02: 插件已停用且热更新后未重新启用时，只要内核仍处于复用态，继续故障闭合拦截打印！
        try { window.EM && window.EM.toast && window.EM.toast('快照复用护航仍生效（插件已停用），已拦截打印，请先重拍或重新启用快照复用确认', 3600); } catch (_) {}
        return;
      }
      return orig.call(this, payload);
    };
    wrapped.__emSvGuardWrapped = true;
    wrapped.__emPrevPost = orig;
    try {
      am.postMessage = wrapped;
      if (am.postMessage === wrapped) {
        svBridgeGuardRef = wrapped;
        return true;
      }
    } catch (_) {}
    return false;
  }

  function bindPrintClickGuard() {
    if (printClickGuardBound) return;
    printClickGuardBound = true;
    document.addEventListener('click', onDocumentPrintClickCapture, true);
  }
  function unbindPrintClickGuard() {
    if (!printClickGuardBound) return;
    printClickGuardBound = false;
    document.removeEventListener('click', onDocumentPrintClickCapture, true);
  }

  /* =====================================================================
   * 存储读写（自动滚动保留最近 MAX_SLOTS = 3 张快照 + 1 份停印临时救回槽；支持📌固定保护）
   * ===================================================================== */
  function photoFingerprint(photoInfo) {
    if (!photoInfo || !photoInfo.plate_image) return '';
    // 去掉可能由 Studio 附加的 data:image/...;base64, 前缀，确保重放前后指纹 100% 稳定一致
    const img = String(photoInfo.plate_image).replace(/^data:image\/[^;]+;base64,/i, '');
    const h = extractHeightMm(photoInfo);
    const mid = img.length > 160 ? img.slice((img.length >> 1) - 16, (img.length >> 1) + 16) : '';
    return `${img.length}:${img.slice(0, 64)}:${mid}:${img.slice(-48)}:${h ?? ''}`;
  }

  function parseBridgeMsg(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') {
      try { return JSON.parse(raw); } catch (_) { return null; }
    }
    return typeof raw === 'object' ? raw : null;
  }

  function metaMatchesPhoto(meta, photoInfo, fp) {
    if (!meta || !photoInfo || !photoInfo.plate_image) return false;
    if (meta.fp && fp) return meta.fp === fp;
    const h = extractHeightMm(photoInfo);
    const rawLen = String(photoInfo.plate_image).length;
    if (meta.bytes && meta.bytes === rawLen && meta.heightMm === h) return true;
    return false;
  }

  /**
   * 故障闭合（Fail-Closed）画布对账：
   *   1. 仅当 React Fiber 探针明确找到 Studio snapshotData（probeFound === true）时才信任“空画布”；
   *      若探针未命中/组件重挂载（probeFound === false）或正处于重拍等待（RETAKE_PENDING），绝不解除护航！
   *   2. 若画布出现全新非回放真实快照（指纹与复用快照不同），解除旧护航并自动归档新快照；
   *   3. 离开 2D 页（如进入打印预览弹窗）不再静默清空护航，防止弹窗确认或重入时保护丢失。
   */
  function reconcileReusedStateWithCanvas(opts = {}) {
    if (!is2dPage()) return !!S.reusedActive;
    const live = readLiveEditorSnapshotState();
    const livePhoto = (live && live.snapshotData && live.snapshotData.photoInfo && live.snapshotData.photoInfo.plate_image)
      ? live.snapshotData.photoInfo
      : null;
    const liveFp = livePhoto ? photoFingerprint(livePhoto) : '';
    let changed = false;

    if (S.reusedActive) {
      const ageMs = Date.now() - (S.reusedActive.appliedAt || 0);
      const isRetakePending = S.reusedActive.state === 'RETAKE_PENDING';
      // F02 / P0-03: RETAKE_PENDING 期间绝不通过画布对账解除护航；
      // 仅当收到明确清空快照指令（KERNEL.explicitClearObserved）后画布确实为空才解除，绝不因 Fiber 瞬态 undefined 1.5s 后清空守卫！
      const liveH = livePhoto ? extractHeightMm(livePhoto) : null;
      const livePhotoSn = livePhoto ? String(livePhoto.device_sn || livePhoto.sn || '').trim() : '';
      const expectedSn = String(S.reusedActive.deviceSn || live.deviceSn || '').trim();
      const snVerified = !!(expectedSn && (livePhotoSn ? livePhotoSn === expectedSn : (live.deviceSn && live.deviceSn === expectedSn)));
      const verifiedEmpty = !!(KERNEL.explicitClearObserved && live.probeFound && !livePhoto && ageMs > 1500 && !isRetakePending);
      const verifiedFreshSnap = !!(!isRetakePending && livePhoto && !livePhoto.__emVaultReplay &&
        liveH !== null && snVerified && liveFp && S.reusedActive.fp && liveFp !== S.reusedActive.fp);
      if (verifiedEmpty || verifiedFreshSnap) {
        setReusedActive(null);
        changed = true;
      }
    }

    // 兜底捕获：若画布出现了真实新快照且尚未归档（例如跨热更新或局部快照），自动补存进最近槽与 3 槽历史
    if (livePhoto && !livePhoto.__emVaultReplay && liveFp && liveFp !== lastSyncedLiveFp) {
      const matchesReused = !!(S.reusedActive && S.reusedActive.fp === liveFp);
      lastSyncedLiveFp = liveFp;
      if (!matchesReused && opts.autoArchive !== false) {
        const alreadyInLast = metaMatchesPhoto(S.lastMeta, livePhoto, liveFp);
        const alreadyInItems = !!(S.items && S.items.some(x => metaMatchesPhoto(x, livePhoto, liveFp)));
        if (!alreadyInLast) saveLastTempSlot(livePhoto).catch(() => {});
        if (!alreadyInItems) saveSnapshotToVault(livePhoto, { auto: true, pinned: false }).catch(() => {});
      }
    }
    if (changed && !opts.silentRender) render();
    return !!S.reusedActive;
  }

  function sortVaultItems(list) {
    return (Array.isArray(list) ? list : []).slice().sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  }

  async function saveLastTempSlot(photoInfo) {
    if (!photoInfo || !photoInfo.plate_image) return;
    const cleanPhoto = { ...photoInfo };
    delete cleanPhoto.__emVaultReplay;
    const liveSn = String(readLiveEditorSnapshotState().deviceSn || '').trim();
    if (!cleanPhoto.device_sn && !cleanPhoto.sn && liveSn) cleanPhoto.device_sn = liveSn;
    const meta = { savedAt: Date.now(), heightMm: extractHeightMm(cleanPhoto), rectIndex: -1, fp: photoFingerprint(cleanPhoto) };
    try {
      const j = await fetchBridgeJson('/v1/snapshots/last', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photoInfo: cleanPhoto, rectIndex: -1 }),
      }, 4000);
      S.lastMeta = Object.assign({}, meta, j.meta || {});
      render();
      return;
    } catch (_) {}
    await idbPut('last', { photoInfo: cleanPhoto, rectIndex: -1, meta });
    S.storageMode = 'idb';
    S.lastMeta = meta;
    render();
  }

  async function saveSnapshotToVault(photoInfo, opts = {}) {
    if (!photoInfo || !photoInfo.plate_image) return null;
    const cleanPhoto = { ...photoInfo };
    delete cleanPhoto.__emVaultReplay;
    // F-P0-01: 默认绝不给无 SN 历史/导入快照自动盖上当前在线打印机 SN（防洗白跨机测高）！
    // 仅实时拍照回调与当前画布现拍捕获允许传 allowLiveSnFallback: true
    if (opts && opts.allowLiveSnFallback === true) {
      const liveSn = String(readLiveEditorSnapshotState().deviceSn || '').trim();
      if (!cleanPhoto.device_sn && !cleanPhoto.sn && liveSn) cleanPhoto.device_sn = liveSn;
    }
    const isAuto = !!opts.auto;
    const isPinned = opts.pinned !== undefined ? !!opts.pinned : !isAuto;
    const fp = photoFingerprint(cleanPhoto);

    // 自动归档去重：若最近已存过同一帧图像，避免重复占满 3 槽
    if (isAuto && fp && S.items && S.items.some(x => metaMatchesPhoto(x, cleanPhoto, fp))) {
      return { ok: true, deduped: true };
    }
    const thumbDataUrl = await makeThumbDataUrl(cleanPhoto.plate_image, 160);
    const nowTs = typeof opts.savedAt === 'number' && opts.savedAt > 0 ? opts.savedAt : Date.now();
    const defaultName = isAuto ? `拍照快照 ${formatTime(nowTs)}` : `手动快照 ${formatTime(nowTs)}`;

    try {
      // P1-08: Pro 模式下由服务端（local-bridge.mjs）作为唯一权威执行固定槽检查与原子淘汰，客户端绝不并行补发 DELETE！
      const j = await fetchBridgeJson('/v1/snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: (opts.name || '').trim() || defaultName,
          pinned: isPinned,
          auto: isAuto,
          fp,
          rectIndex: typeof opts.rectIndex === 'number' ? opts.rectIndex : -1,
          photoInfo: cleanPhoto,
          thumbDataUrl,
        }),
      }, 6000);
      await refreshList(true);
      return j;
    } catch (e) {
      if (e && /均已固定|409/.test(String(e.message || ''))) throw e;
    }

    const id = 'snap_' + nowTs + '_' + Math.random().toString(36).slice(2, 6);
    const meta = {
      id,
      name: (opts.name || '').trim() || defaultName,
      pinned: isPinned,
      auto: isAuto,
      fp,
      savedAt: nowTs,
      heightMm: extractHeightMm(cleanPhoto),
      rectIndex: typeof opts.rectIndex === 'number' ? opts.rectIndex : -1,
      thumbDataUrl,
    };
    const rawList = await idbGet('index');
    const list = Array.isArray(rawList) ? rawList.slice() : [];
    if (isAuto && fp && list.some(x => x && x.fp && x.fp === fp)) {
      return { ok: true, deduped: true };
    }
    let dropIds = new Set();
    if (list.length >= MAX_SLOTS) {
      const unpinned = list.filter(x => !x.pinned).sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
      if (unpinned.length === 0) {
        if (isAuto) return { ok: true, skippedAllPinned: true };
        throw new Error('3 个快照槽位均已固定，请先取消固定或删除 1 张后再保存');
      }
      dropIds = new Set(unpinned.slice(0, list.length - MAX_SLOTS + 1).map(x => x.id));
    }
    // F29: 先写入新 item 与新 index，再清理被淘汰的旧 item，写入异常时 0 数据丢失
    await idbPut('item:' + id, { ...meta, photoInfo: cleanPhoto });
    const nextList = list.filter(x => x && !dropIds.has(x.id));
    nextList.unshift(meta);
    await idbPut('index', sortVaultItems(nextList));
    for (const did of dropIds) await idbDel('item:' + did).catch(() => {});
    S.storageMode = 'idb';
    await refreshList(true);
    return { ok: true, id, meta };
  }

  async function savePhotoInfoManually(photoInfo, opts = {}) {
    return saveSnapshotToVault(photoInfo, Object.assign({ auto: false, pinned: true }, opts));
  }

  async function seedEmptyVaultFromLast() {
    if (S.items.length > 0 || !S.lastMeta || !S.lastMeta.savedAt) return;
    if (S._seededLastAt === S.lastMeta.savedAt) return;
    S._seededLastAt = S.lastMeta.savedAt;
    try {
      const j = await loadLastTempData();
      if (j && j.hasLast && j.photoInfo && j.photoInfo.plate_image) {
        await saveSnapshotToVault(j.photoInfo, {
          auto: true,
          pinned: false,
          rectIndex: j.rectIndex ?? -1,
          savedAt: S.lastMeta.savedAt,
        });
      }
    } catch (_) {}
  }

  async function refreshList(skipSeed) {
    try {
      const j = await fetchBridgeJson('/v1/snapshots', {}, 1500);
      if (Array.isArray(j.items)) S.items = sortVaultItems(j.items).slice(0, MAX_SLOTS);
      S.lastMeta = j.lastMeta || null;
      if (H.panel) H.panel.setBadge(`${S.items.length}/${MAX_SLOTS} 槽`, 'ok');
      S.statusText = '';
      render();
      if (!skipSeed && S.items.length === 0 && S.lastMeta) void seedEmptyVaultFromLast();
      return;
    } catch (_) {}
    try {
      const list = await idbGet('index');
      const last = await idbGet('last');
      S.storageMode = 'idb';
      S.items = sortVaultItems(list).slice(0, MAX_SLOTS);
      S.lastMeta = (last && last.meta) || null;
      if (H.panel) H.panel.setBadge(`${S.items.length}/${MAX_SLOTS} 槽`, 'ok');
      S.statusText = '';
      if (!skipSeed && S.items.length === 0 && S.lastMeta) void seedEmptyVaultFromLast();
    } catch (_) {
      S.statusText = '本地存储不可用';
    }
    render();
  }

  async function loadLastTempData() {
    if (S.storageMode !== 'idb') {
      try {
        const j = await fetchBridgeJson('/v1/snapshots/last', {}, 3000);
        if (j && j.hasLast && j.photoInfo) return j;
      } catch (_) {}
    }
    const last = await idbGet('last').catch(() => null);
    if (last && last.photoInfo) return { ok: true, hasLast: true, photoInfo: last.photoInfo, rectIndex: last.rectIndex ?? -1, meta: last.meta };
    return { ok: true, hasLast: false };
  }

  async function loadSnapshotById(id) {
    if (S.storageMode !== 'idb') {
      try {
        const j = await fetchBridgeJson(`/v1/snapshots/${encodeURIComponent(id)}`, {}, 3500);
        if (j && j.photoInfo) return j;
      } catch (_) {}
    }
    const rec = await idbGet('item:' + id).catch(() => null);
    if (rec && rec.photoInfo) return { ok: true, photoInfo: rec.photoInfo, rectIndex: rec.rectIndex ?? -1, meta: rec };
    throw new Error('读取快照失败');
  }

  async function replayPhotoInfoNative(photoInfo) {
    const recv = window.anker_msg && window.anker_msg.receiveMessageFromClient;
    if (typeof recv !== 'function') throw new Error('未找到 Studio 原生通信通道');
    const hVal = extractHeightMm(photoInfo);
    if (hVal === null) throw new Error('该快照缺少有效激光测高数值，为防撞伤喷头禁止直接回放测高');
    const live = readLiveEditorSnapshotState();
    const snapSn = String(photoInfo.device_sn || photoInfo.sn || '').trim();
    const liveSn = String(live.deviceSn || '').trim();
    // F02 / P0-03: 必须同时具备当前在线设备 SN 与快照自身来源 SN 且严格一致，历史无 SN 快照不得自动继承当前设备测高资格！
    if (!liveSn) throw new Error('当前未识别到在线打印机序列号，请先连接打印机后再载入快照');
    if (!snapSn) {
      throw new Error('该历史快照缺少来源设备序列号 (device_sn)，无法确认与当前打印机一致，禁止直接回放激光测高，请重新拍快照');
    }
    if (snapSn !== liveSn) {
      throw new Error(`该快照来自另一台设备（SN 尾号 ${snapSn.slice(-6)} ≠ 当前 ${liveSn.slice(-6)}），禁止跨设备复用激光测高`);
    }
    const payload = { ...photoInfo, value: 0, device_sn: snapSn, __emVaultReplay: true };
    recv.call(window.anker_msg, {
      action: 'command_take_photo',
      data: { ret: 0, action: 0, sn: snapSn, __emVaultReplay: true },
    });
    await new Promise(r => setTimeout(r, 35));
    recv.call(window.anker_msg, {
      action: 'command_take_photo_progress',
      data: payload,
    });
  }

  async function confirmHeightSafety(photoInfo, label) {
    const hVal = extractHeightMm(photoInfo);
    if (hVal === null) {
      throw new Error('该快照缺少有效激光测高数值，为防撞伤喷头禁止直接载入复用');
    }
    const live = readLiveEditorSnapshotState();
    const snapSn = String(photoInfo.device_sn || photoInfo.sn || '').trim();
    const liveSn = String(live.deviceSn || '').trim();
    if (!snapSn) {
      throw new Error('该历史快照缺少来源设备序列号 (device_sn)，为防跨机误用旧测高撞伤喷头，禁止直接复用');
    }
    if (liveSn && snapSn !== liveSn) {
      throw new Error(`该快照来自另一台设备（SN 尾号 ${snapSn.slice(-6)} ≠ 当前 ${liveSn.slice(-6)}），禁止跨设备复用测高`);
    }
    const bullets = [
      '请确认打印台面上的<b>材料位置与实际厚度</b>与拍摄该快照时完全一致。',
      '若已更换更厚底材却复用旧测高，跳过测高直接打印<b>可能撞伤喷头</b>。',
      '载入后在「发送打印准备前」「开始打印前」与底层下发通道均会持续把关，直至重拍成功。',
    ];
    return showSafetyModal({
      stage: 'load',
      title: '载入复用快照 · 防撞喷头确认',
      badge: '载入前安全核对',
      name: label || '已存快照',
      heightMm: hVal,
      bullets,
      cancelText: '取消载入',
      confirmText: '确认一致，载入快照',
    });
  }

  async function restoreLastTempSnapshot() {
    if (!is2dPage()) return toast('请先进入 2D 画布页面');
    if (S.busy) return;
    S.busy = true;
    S.statusText = '正在恢复上次快照…';
    render();
    try {
      const j = await loadLastTempData();
      if (!j || !j.hasLast || !j.photoInfo) throw new Error('暂无可恢复的最近快照');
      // S01: 始终强制二次确认，移除取消后 90s 免确认窗口
      const ok = await confirmHeightSafety(j.photoInfo, '上次临时快照');
      if (!ok) {
        S.statusText = '已取消载入（保护喷头）';
        return;
      }
      await replayPhotoInfoNative(j.photoInfo);
      S.lastCanceledAt = 0;
      const hMm = extractHeightMm(j.photoInfo);
      const fp = photoFingerprint(j.photoInfo);
      lastSyncedLiveFp = fp;
      setReusedActive({
        name: '上次临时快照',
        heightMm: hMm,
        deviceSn: String(j.photoInfo.device_sn || readLiveEditorSnapshotState().deviceSn || ''),
        appliedAt: Date.now(),
        source: 'temp',
        fp,
        canvasUrl: location.href,
        state: 'REUSED_UNVERIFIED',
        retakeStartedAt: 0,
      });
      const hTxt = hMm != null ? `（测高 ${hMm.toFixed(1)}mm）` : '';
      S.statusText = `已恢复上次快照${hTxt}，打印前将再次安全提醒`;
      EM.emit && EM.emit('snapshot:loaded', { heightMm: hMm, source: 'temp' });
      toast(`已恢复上次快照${hTxt} · 可直接点「去精准对齐」`, 2800);
    } catch (e) {
      S.statusText = '恢复失败：' + e.message;
      toast(S.statusText, 2800);
    } finally {
      S.busy = false;
      render();
    }
  }

  async function applySnapshotByIdCore(id) {
    const j = await loadSnapshotById(id);
    if (!j || !j.photoInfo) throw new Error('读取快照失败');
    const itemMeta = (S.items || []).find(x => x && x.id === id);
    const label = (itemMeta && itemMeta.name) || `快照 ${formatTime(itemMeta && itemMeta.savedAt)}`;
    const ok = await confirmHeightSafety(j.photoInfo, label);
    if (!ok) {
      S.statusText = '已取消载入（保护喷头）';
      return false;
    }
    await replayPhotoInfoNative(j.photoInfo);
    S.lastCanceledAt = 0;
    const hMm = extractHeightMm(j.photoInfo);
    const fp = photoFingerprint(j.photoInfo);
    lastSyncedLiveFp = fp;
    setReusedActive({
      name: label,
      heightMm: hMm,
      deviceSn: String(j.photoInfo.device_sn || readLiveEditorSnapshotState().deviceSn || ''),
      appliedAt: Date.now(),
      source: 'vault',
      fp,
      canvasUrl: location.href,
      state: 'REUSED_UNVERIFIED',
      retakeStartedAt: 0,
    });
    const hTxt = hMm != null ? `（测高 ${hMm.toFixed(1)}mm）` : '';
    S.statusText = `已载入快照${hTxt}，发送打印前将再次安全提醒`;
    EM.emit && EM.emit('snapshot:loaded', { heightMm: hMm, source: 'vault', name: label });
    toast(`快照已载入当前画布${hTxt} · 可直接点「去精准对齐」`, 2800);
    return true;
  }

  async function applySnapshotById(id) {
    if (!is2dPage()) return toast('请先进入 2D 画布页面再载入快照');
    if (S.busy) return;
    S.busy = true;
    S.statusText = '正在载入快照与激光测高…';
    render();
    try {
      await applySnapshotByIdCore(id);
    } catch (e) {
      S.statusText = '载入失败：' + e.message;
      toast('载入失败：' + e.message, 2800);
    } finally {
      S.busy = false;
      render();
    }
  }

  async function captureCurrentCanvasSnapshot() {
    const live = readLiveEditorSnapshotState();
    const photoInfo = live.snapshotData?.photoInfo;
    const rectIndex = live.snapshotData?.rectIndex ?? -1;
    // S13: 不再静默拿历史临时快照冒充当前画布，避免来源混淆
    if (!photoInfo || !photoInfo.plate_image) {
      toast('当前画布没有快照，请先拍一次快照（若要救回上次快照请点「一键恢复」）', 2800);
      return;
    }
    S.busy = true;
    S.statusText = '正在手动保存当前快照…';
    render();
    try {
      const replaced = S.items.length >= MAX_SLOTS;
      await savePhotoInfoManually(photoInfo, { rectIndex, allowLiveSnFallback: true });
      S.statusText = replaced ? `已保存（已自动替换最早 1 张，上限 ${MAX_SLOTS} 张）` : `已保存（最多存 ${MAX_SLOTS} 张）`;
      toast(replaced ? `已保存快照并替换最早一张（上限 ${MAX_SLOTS} 张）` : '快照已保存，可跨画布随时复用', 2200);
    } catch (e) {
      toast('保存失败：' + e.message, 2600);
    } finally {
      S.busy = false;
      render();
    }
  }

  async function exportSnapshotPackage(id, meta) {
    try {
      const j = await loadSnapshotById(id);
      if (!j || !j.photoInfo) throw new Error('读取失败');
      const pkg = {
        format: 'eufymake-snapshot-vault-v1',
        exportedAt: new Date().toISOString(),
        name: (meta && meta.name) || id,
        rectIndex: j.rectIndex ?? -1,
        photoInfo: j.photoInfo,
      };
      const blob = new Blob([JSON.stringify(pkg)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const stem = (meta && meta.name ? meta.name.replace(/[\\/:*?"<>|]+/g, '_') : id);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${stem}.emsnap.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast('已导出快照包（含测高与标定）', 1800);
    } catch (e) {
      toast('导出失败：' + e.message, 2400);
    }
  }

  async function importSnapshotPackageFile(file) {
    if (!file || S.busy) return;
    if (typeof file.size === 'number' && file.size > MAX_IMPORT_BYTES) {
      toast('快照包体积超过 25MB 上限，已拒绝导入', 2800);
      return;
    }
    S.busy = true;
    S.statusText = '正在导入快照包…';
    render();
    try {
      const pkg = JSON.parse(await file.text());
      const photoInfo = pkg && (pkg.photoInfo || (pkg.plate_image ? pkg : null));
      if (!photoInfo || typeof photoInfo.plate_image !== 'string' || photoInfo.plate_image.length < 32) {
        throw new Error('无效的 .emsnap.json 快照包');
      }
      if (extractHeightMm(photoInfo) === null) {
        throw new Error('快照包缺少有效激光测高字段，拒绝导入');
      }
      // F-P0-01: 严禁导入缺少来源设备序列号的历史快照包（防止洗白绑定至其他打印机导致撞头）
      if (!String(photoInfo.device_sn || photoInfo.sn || '').trim()) {
        throw new Error('快照包缺少来源设备序列号 (device_sn)，为防跨机撞头拒绝导入');
      }
      // F29: 在写入/淘汰槽位前先验图可正常解码，拒绝损坏图片包
      const thumbCheck = await makeThumbDataUrl(photoInfo.plate_image, 96);
      if (!thumbCheck) {
        throw new Error('快照包内台面图像无法解码，已拒绝导入');
      }
      const name = String(pkg.name || file.name.replace(/\.emsnap\.json$/i, '').replace(/\.json$/i, ''));
      const saved = await savePhotoInfoManually(photoInfo, { name, rectIndex: pkg.rectIndex ?? -1, pinned: true });
      // S14: 使用内部核心函数，不再被自身 S.busy 拦截
      if (saved && saved.id && is2dPage()) await applySnapshotByIdCore(saved.id);
    } catch (e) {
      S.statusText = '导入失败：' + e.message;
      toast('导入失败：' + e.message, 2800);
    } finally {
      S.busy = false;
      render();
    }
  }

  async function renameItem(item) {
    const next = await showRenameModal(item.name || '');
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed) return;
    if (S.storageMode === 'idb') {
      const list = Array.isArray(await idbGet('index')) ? (await idbGet('index')) : [];
      const found = list.find(x => x && x.id === item.id);
      if (found) { found.name = trimmed; found.pinned = true; await idbPut('index', list); }
      const rec = await idbGet('item:' + item.id).catch(() => null);
      if (rec) { rec.name = trimmed; rec.pinned = true; await idbPut('item:' + item.id, rec); }
    } else {
      await fetchBridgeJson(`/v1/snapshots/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed, pinned: true }),
      }, 2500).catch(() => {});
    }
    await refreshList();
  }

  async function togglePinItem(item) {
    const nextPinned = !item.pinned;
    if (S.storageMode === 'idb') {
      const list = Array.isArray(await idbGet('index')) ? (await idbGet('index')) : [];
      const found = list.find(x => x && x.id === item.id);
      if (found) { found.pinned = nextPinned; await idbPut('index', list); }
      const rec = await idbGet('item:' + item.id).catch(() => null);
      if (rec) { rec.pinned = nextPinned; await idbPut('item:' + item.id, rec); }
    } else {
      await fetchBridgeJson(`/v1/snapshots/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pinned: nextPinned }),
      }, 2500).catch(() => {});
    }
    toast(nextPinned ? '已固定该快照（新拍照不会自动覆盖）' : '已取消固定（将随新拍照滚动更新）', 2000);
    await refreshList(true);
  }

  async function deleteItem(item) {
    if (S.storageMode === 'idb') {
      const list = (Array.isArray(await idbGet('index')) ? (await idbGet('index')) : []).filter(x => x && x.id !== item.id);
      await idbPut('index', list);
      await idbDel('item:' + item.id).catch(() => {});
    } else {
      await fetchBridgeJson(`/v1/snapshots/${encodeURIComponent(item.id)}`, { method: 'DELETE' }, 2500).catch(() => {});
    }
    if (S.lastMeta && S.lastMeta.savedAt) S._seededLastAt = S.lastMeta.savedAt;
    await refreshList(true);
  }

  function handleBridgeIn(raw) {
    if (!S.started && !S.reusedActive) return;
    const msg = parseBridgeMsg(raw);
    if (!msg) return;
    const { action, data } = msg;
    // F02 / P0-03: 仅当真实非回放拍照进度明确成功完成，且匹配最新重拍代次 + 有效十进制测高 + 实名 SN 一致时才解除复用护航
    if (action === 'command_take_photo_progress' && data && data.plate_image && !data.__emVaultReplay &&
        (data.value === 0 || data.process === 100) && (data.ret === undefined || Number(data.ret) === 0)) {
      const newFp = photoFingerprint(data);
      const newH = extractHeightMm(data);
      const liveSn = String(readLiveEditorSnapshotState().deviceSn || '').trim();
      const dataSn = String(data.device_sn || data.sn || '').trim();
      const expectedSn = String((S.reusedActive && (S.reusedActive.retakeDeviceSn || S.reusedActive.deviceSn)) || liveSn || '').trim();
      const hasVerifiedSn = !!(dataSn && expectedSn && dataSn === expectedSn) || (!dataSn && !!liveSn && (!expectedSn || liveSn === expectedSn));
      const isFreshAfterApply = !S.reusedActive || (Date.now() - (S.reusedActive.appliedAt || 0) >= 250) || S.reusedActive.state === 'RETAKE_PENDING';
      S.lastCanceledAt = 0;

      let retakeEpochMatched = true;
      if (S.reusedActive && S.reusedActive.state === 'RETAKE_PENDING') {
        const incReqId = data.retakeReqId ?? data.reqId ?? data.requestId ?? data.taskId ?? null;
        const rawTs = Number(data.ts || data.timestamp || 0);
        // F-P2-03: 自动识别秒级 Unix 时间戳（< 1e12）并统一换算为毫秒再比对
        const incTs = rawTs > 0 ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : 0;
        if (incReqId != null && S.reusedActive.retakeReqId != null && String(incReqId) !== String(S.reusedActive.retakeReqId)) {
          // 显式 reqId 与最新重拍不一致 → 忽略旧回执
          retakeEpochMatched = false;
        } else if (incTs > 0 && S.reusedActive.retakeStartedAt && incTs < S.reusedActive.retakeStartedAt) {
          retakeEpochMatched = false;
        } else if (KERNEL.pendingRetakes > 1 && (incReqId == null || S.reusedActive.retakeReqId == null)) {
          // P0-03: 连续重拍多次且未匹配显式 reqId：先消耗 1 个旧在途重拍计数，保持 RETAKE_PENDING 直到最后一次重拍完成！
          KERNEL.pendingRetakes = Math.max(1, KERNEL.pendingRetakes - 1);
          retakeEpochMatched = false;
        }
      }

      if (retakeEpochMatched && newFp && newH !== null && hasVerifiedSn && isFreshAfterApply) {
        KERNEL.pendingRetakes = 0;
        KERNEL.pendingOutboundAcks = 0;
        setReusedActive(null);
        lastSyncedLiveFp = newFp;
        if (S.started) {
          saveLastTempSlot(data).catch(() => {});
          saveSnapshotToVault(data, { auto: true, pinned: false, allowLiveSnFallback: true }).catch(() => {});
        }
      }
      render();
    } else if (action === 'command_take_photo' && !(data && data.__emVaultReplay)) {
      // S02 / F02 / P0-03: 绝不在 command_take_photo 阶段提前清除护航！
      if (S.reusedActive) {
        revokePrintPermit();
        closeActiveModal();
        if (data && data.ret !== undefined && Number(data.ret) !== 0) {
          KERNEL.pendingOutboundAcks = Math.max(0, KERNEL.pendingOutboundAcks - 1);
          KERNEL.pendingRetakes = Math.max(0, KERNEL.pendingRetakes - 1);
          if (KERNEL.pendingRetakes === 0) {
            S.reusedActive.state = 'REUSED_UNVERIFIED';
            S.reusedActive.retakeStartedAt = 0;
            S.reusedActive.retakeReqId = null;
          }
          persistReusedActive();
          toast('重拍未成功，继续保留复用快照防撞护航', 2600);
        } else {
          const protoReqId = (data && (data.retakeReqId ?? data.reqId ?? data.requestId ?? data.taskId)) ?? null;
          if (KERNEL.pendingOutboundAcks > 0) {
            // 匹配刚刚发出的一次 outbound 重拍确认，不重复累加 pendingRetakes；若回执补充了协议 ID 则记录
            KERNEL.pendingOutboundAcks -= 1;
            if (protoReqId != null && S.reusedActive.retakeReqId == null) S.reusedActive.retakeReqId = protoReqId;
          } else {
            KERNEL.retakeGen += 1;
            KERNEL.pendingRetakes += 1;
            S.reusedActive.retakeReqId = protoReqId;
            S.reusedActive.retakeStartedAt = Date.now();
          }
          S.reusedActive.state = 'RETAKE_PENDING';
          S.reusedActive.retakeDeviceSn = String((data && (data.device_sn || data.sn)) || S.reusedActive.retakeDeviceSn || readLiveEditorSnapshotState().deviceSn || S.reusedActive.deviceSn || '').trim();
          persistReusedActive();
        }
        render();
      }
    } else if (/clear_?photo|delete_?photo|remove_?photo/i.test(String(action || ''))) {
      KERNEL.explicitClearObserved = true;
      setTimeout(() => { if (S.started || S.reusedActive) reconcileReusedStateWithCanvas(); }, 450);
    } else if (action === 'command_cancel_print_notify') {
      S.lastCanceledAt = Date.now();
      if (S.started && S.lastMeta) toast('打印已中止 · 打开「快照复用」点「一键恢复」即可免重拍', 3600);
      render();
    }
  }

  function handleBridgeOut(raw) {
    if (!S.started && !S.reusedActive) return;
    const msg = parseBridgeMsg(raw);
    if (!msg) return;
    const act = String(msg.action || '');
    // S02 / F02 / P0-03 / F-P2-03: 发起重拍时递增代次与在途重拍计数；仅在协议本身携带 reqId 时记录比对，否则走 pendingRetakes 计数
    if (act === 'command_take_photo') {
      if (S.reusedActive) {
        revokePrintPermit();
        closeActiveModal();
        KERNEL.retakeGen += 1;
        KERNEL.pendingRetakes += 1;
        KERNEL.pendingOutboundAcks += 1;
        S.reusedActive.state = 'RETAKE_PENDING';
        S.reusedActive.retakeStartedAt = Date.now();
        S.reusedActive.retakeReqId = (msg.data && (msg.data.retakeReqId ?? msg.data.reqId ?? msg.data.requestId ?? msg.data.taskId)) ?? null;
        S.reusedActive.retakeDeviceSn = String((msg.data && (msg.data.device_sn || msg.data.sn)) || readLiveEditorSnapshotState().deviceSn || S.reusedActive.deviceSn || '').trim();
        persistReusedActive();
        render();
      }
    } else if (/clear_?photo|delete_?photo|remove_?photo/i.test(act)) {
      if (S.reusedActive) {
        revokePrintPermit();
        KERNEL.explicitClearObserved = true;
        S.reusedActive.state = 'REUSED_UNVERIFIED';
        persistReusedActive();
        setTimeout(() => { if (S.started || S.reusedActive) reconcileReusedStateWithCanvas(); }, 450);
      }
    }
  }

  function buildPanel() {
    if (H.panel) return;
    const p = window.EMUI?.createPanel({
      id: PLUGIN_ID,
      title: '快照复用',
      badge: '最多 3 张',
      width: 312,
      pages: ['editor2d', '2dStudio'],
      onClose: () => { S.open = false; compat()?.actions?.render?.(); },
    });
    if (!p) return;
    H.panel = p;
    H.shadow = p.shadow;
    p.body.innerHTML = `<style>
      .sv-top{display:flex;gap:6px;margin-bottom:6px}
      .sv-top button{flex:1;height:28px;font-size:11.5px}
      .sv-guard{background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:8px;padding:6px 9px;margin-bottom:7px;font-size:11px;line-height:1.45;display:flex;align-items:center;justify-content:space-between;gap:8px}
      .sv-guard[hidden]{display:none!important}
      .sv-guard button{height:21px!important;min-height:21px!important;padding:0 7px!important;font-size:10.5px!important;border-radius:5px!important;flex:none;background:#fff;border:1px solid #fcd34d;color:#92400e}
      .sv-next{background:#f0fdf4;border:1px solid #86efac;color:#166534;border-radius:8px;padding:6px 9px;margin-bottom:7px;font-size:11px;display:flex;align-items:center;justify-content:space-between;gap:8px}
      .sv-next[hidden]{display:none!important}
      .sv-next button{height:23px!important;min-height:23px!important;padding:0 9px!important;font-size:11px!important;font-weight:600;border-radius:6px!important;flex:none;background:#16a34a;border:1px solid #16a34a;color:#fff;cursor:pointer}
      .sv-next button:hover{background:#15803d}
      .sv-last{background:var(--em-bg-subtle);border:1px solid var(--em-line);border-radius:8px;padding:7px 9px;margin-bottom:7px;font-size:11.5px;display:flex;align-items:center;justify-content:space-between;gap:8px}
      .sv-last.warn{background:#fff7ed;border-color:#fdba74;color:#9a3412}
      .sv-last[hidden]{display:none!important}
      .sv-stat{font-size:11px;color:var(--em-fg-3);margin:0 0 6px;line-height:1.4}
      .sv-list{display:flex;flex-direction:column;gap:6px;max-height:300px;overflow-y:auto}
      .sv-empty{text-align:center;color:var(--em-fg-3);font-size:11px;padding:16px 10px;border:1px dashed var(--em-line);border-radius:8px;line-height:1.55}
      .sv-card{border:1px solid var(--em-line);border-radius:8px;padding:7px;background:var(--em-bg-subtle);display:flex;flex-direction:column;gap:5px}
      .sv-card.pinned{border-color:#fcd34d;background:#fffdf5}
      .sv-head{display:flex;gap:8px;align-items:center}
      .sv-thumb{width:58px;height:42px;object-fit:cover;border-radius:5px;border:1px solid var(--em-line);background:#111;flex-shrink:0}
      .sv-meta{flex:1;min-width:0}
      .sv-tags{display:flex;align-items:center;gap:4px;margin-bottom:2px}
      .sv-slot{display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:4px;font-size:10px;font-weight:700;background:#e5e7eb;color:#374151}
      .sv-slot.latest{background:#dcfce7;color:#15803d}
      .sv-kind{display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:4px;font-size:10px;font-weight:600;background:#f1f5f9;color:#64748b}
      .sv-kind.pin{background:#fef3c7;color:#b45309}
      .sv-name{font-size:12px;font-weight:600;color:var(--em-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .sv-sub{font-size:10.5px;color:var(--em-fg-3);margin-top:1px}
      .sv-acts{display:flex;gap:4px}
      .sv-acts button{height:24px;min-height:24px;padding:0 7px;font-size:11px;border-radius:6px}
      .sv-acts .pin-on{border-color:#f59e0b;background:#fef3c7;color:#b45309}
      .sv-tip{font-size:10.5px;color:var(--em-fg-3);margin-top:7px;line-height:1.45}
    </style>
    <div id="sv-guard" class="sv-guard" hidden>
      <span id="sv-guard-txt"></span>
      <button type="button" id="sv-guard-clr" title="确认本次台面无需提醒，临时解除复用拦截">解除</button>
    </div>
    <div id="sv-next" class="sv-next" hidden>
      <span>✓ 第三步：快照就绪，去对齐图案</span>
      <button type="button" id="sv-go-align" title="关闭此窗并直接打开精准对齐">去精准对齐 →</button>
    </div>
    <div id="sv-last" class="sv-last" hidden>
      <span id="sv-last-txt">最近一次快照已缓存</span>
      <button class="em-btn em-btn-pri" id="sv-quick-restore" style="height:24px;min-height:24px;padding:0 8px;font-size:11px;flex-shrink:0">一键恢复</button>
    </div>
    <div class="em-step-hd" style="margin-top:0"><span class="em-step-n">1</span><span>第一步：保存或导入快照</span><span class="em-step-sub">拍照自动存</span></div>
    <div class="sv-top">
      <button class="em-btn em-btn-pri" id="sv-cap" title="手动保存当前画布快照并固定（不会被后续拍照覆盖）">存当前并固定</button>
      <button class="em-btn" id="sv-imp">导入快照包</button>
    </div>
    <input type="file" id="sv-file" accept=".json,.emsnap.json" hidden>
    <div class="em-step-hd"><span class="em-step-n">2</span><span>第二步：选快照载入当前画布</span></div>
    <div id="sv-stat" class="sv-stat">自动滚动保留最近 3 张快照（跨画布可选复用）</div>
    <div id="sv-list" class="sv-list"></div>
    <div class="sv-tip">第三步：载入后点上方「去精准对齐」；打印前均会二次核对测高。</div>`;

    const el = (id) => H.shadow.getElementById(id);
    el('sv-cap').onclick = () => captureCurrentCanvasSnapshot();
    el('sv-imp').onclick = () => el('sv-file').click();
    el('sv-file').onchange = (ev) => {
      const f = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (f) importSnapshotPackageFile(f);
    };
    el('sv-quick-restore').onclick = () => restoreLastTempSnapshot();
    el('sv-guard-clr').onclick = () => {
      if (!S.reusedActive) return;
      const info = S.reusedActive;
      // F03: 人工解除护航必须二次安全确认，防止误点直接放开防撞守卫
      showSafetyModal({
        stage: 'start',
        title: '确认人工解除复用快照护航？',
        badge: '高风险解除确认',
        name: info.name || '已复用快照',
        heightMm: info.heightMm,
        bullets: [
          '解除后，本次会话将<b>不再在发送打印前弹窗核对</b>该复用快照的旧测高。',
          '请确保打印台面上<b>材料厚度与治具位置完全未变动</b>，否则可能撞伤喷头！',
          '更安全的做法是直接在画布重新点击「拍快照」完成实测。',
        ],
        cancelText: '保持安全护航',
        confirmText: '我已核对台面，确认解除',
      }).then((ok) => {
        if (!ok) return;
        setReusedActive(null);
        render();
        toast('已人工解除本页复用快照打印提醒', 1800);
      });
    };
    el('sv-go-align').onclick = () => {
      close();
      const sp = window.__EM_SNAP || (window.EM && window.EM.snap);
      if (sp && typeof sp.open === 'function') sp.open();
      else toast('请先在插件总控台启用「精准对齐」', 2200);
    };
  }

  function render() {
    if (!H.panel || !H.shadow) return;
    if (S.reusedActive) reconcileReusedStateWithCanvas({ silentRender: true, autoArchive: false });
    const el = (id) => H.shadow.getElementById(id);
    const gBox = el('sv-guard');
    const gTxt = el('sv-guard-txt');
    if (gBox && gTxt) {
      gBox.hidden = !S.reusedActive;
      if (S.reusedActive) {
        const h = S.reusedActive.heightMm != null ? ` · 测高 ${S.reusedActive.heightMm}mm` : '';
        const pWarn = S.persistFailed ? ' · 存储受限(刷新不留)' : '';
        gTxt.textContent = S.reusedActive.state === 'RETAKE_PENDING'
          ? `重拍等待测高中${h}（测高成功前继续护航${pWarn}）`
          : `复用安全护航中${h}（每次发送打印单独确认${pWarn}）`;
      }
    }
    const nextBox = el('sv-next');
    if (nextBox) {
      const live = readLiveEditorSnapshotState();
      const hasLiveSnap = !!(S.reusedActive || (live && live.snapshotData && live.snapshotData.photoInfo && live.snapshotData.photoInfo.plate_image));
      nextBox.hidden = !(hasLiveSnap && (window.__EM_SNAP || (window.EM && window.EM.snap)));
    }
    const lastBox = el('sv-last');
    const lastTxt = el('sv-last-txt');
    if (lastBox) {
      const newestItemTs = S.items.length ? (S.items[0].savedAt || 0) : 0;
      const lastIsNewer = !!(S.lastMeta && (!S.items.length || ((S.lastMeta.savedAt || 0) - newestItemTs > 5000)));
      const showLastBar = !!(S.lastMeta && (S.lastCanceledAt || lastIsNewer));
      lastBox.hidden = !showLastBar;
      lastBox.classList.toggle('warn', !!S.lastCanceledAt);
      if (S.lastMeta && lastTxt) {
        const h = S.lastMeta.heightMm != null ? ` · ${S.lastMeta.heightMm}mm` : '';
        lastTxt.textContent = S.lastCanceledAt
          ? `打印已中止，恢复刚才快照${h}`
          : `最新临时快照（3槽均已固定，${formatTime(S.lastMeta.savedAt)}${h}）`;
      }
    }
    const statEl = el('sv-stat');
    if (statEl) statEl.textContent = S.statusText || `已保留 ${S.items.length}/${MAX_SLOTS} 张（拍照自动滚动留存，每张均可选载）`;
    const listEl = el('sv-list');
    if (!listEl) return;
    if (!S.items.length) {
      listEl.innerHTML = `<div class="sv-empty">暂无已存快照（自动保留最近 ${MAX_SLOTS} 张）。<br>拍快照后会自动归档在此，也可点「存当前并固定」或「导入快照包」。</div>`;
      return;
    }
    listEl.innerHTML = '';
    const ordered = sortVaultItems(S.items).slice(0, MAX_SLOTS);
    ordered.forEach((item, idx) => {
      const card = document.createElement('div');
      card.className = 'sv-card' + (item.pinned ? ' pinned' : '');
      const title = item.name || `快照 ${formatTime(item.savedAt)}`;
      const hStr = item.heightMm != null ? `测高 ${item.heightMm}mm · ` : '';
      const slotLabel = idx === 0 ? '#1 最新' : `#${idx + 1}`;
      const kindHtml = item.pinned
        ? '<span class="sv-kind pin">固定</span>'
        : '<span class="sv-kind">自动</span>';
      card.innerHTML = `<div class="sv-head">
        <div class="sv-thumb" data-slot="thumb"></div>
        <div class="sv-meta">
          <div class="sv-tags"><span class="sv-slot ${idx === 0 ? 'latest' : ''}">${slotLabel}</span>${kindHtml}</div>
          <div class="sv-name" title="${escHtml(title)}">${escHtml(title)}</div>
          <div class="sv-sub">${escHtml(hStr + formatTime(item.savedAt))}</div>
        </div>
      </div>
      <div class="sv-acts">
        <button class="em-btn em-btn-pri" data-act="apply" style="flex:1" ${S.busy ? 'disabled' : ''}>载入此画布</button>
        <button class="em-btn ${item.pinned ? 'pin-on' : ''}" data-act="pin" title="${item.pinned ? '已固定（点击取消固定，允许新拍照滚动替换）' : '固定此快照（防止被后续新拍照自动覆盖）'}">${item.pinned ? '已固' : '固定'}</button>
        <button class="em-btn" data-act="exp" title="导出完整快照包（含测高标定）">导出</button>
        <button class="em-btn" data-act="ren">改名</button>
        <button class="em-btn" data-act="del">删</button>
      </div>`;
      // B02: 缩略图走白名单校验 + DOM 属性赋值，杜绝 innerHTML 注入
      const safeThumb = sanitizeThumbUrl(item.thumbDataUrl);
      if (safeThumb) {
        const ph = card.querySelector('[data-slot="thumb"]');
        const imgEl = document.createElement('img');
        imgEl.className = 'sv-thumb';
        imgEl.alt = '';
        imgEl.src = safeThumb;
        if (ph && ph.parentNode) ph.parentNode.replaceChild(imgEl, ph);
      }
      card.querySelector('[data-act="apply"]').onclick = () => applySnapshotById(item.id);
      card.querySelector('[data-act="pin"]').onclick = () => togglePinItem(item);
      card.querySelector('[data-act="exp"]').onclick = () => exportSnapshotPackage(item.id, item);
      card.querySelector('[data-act="ren"]').onclick = () => renameItem(item);
      card.querySelector('[data-act="del"]').onclick = () => deleteItem(item);
      listEl.appendChild(card);
    });
  }

  function open() {
    if (!S.started || !is2dPage()) return;
    buildPanel();
    if (!H.panel) return;
    H.panel.open();
    S.open = H.panel.isOpen();
    reconcileReusedStateWithCanvas({ silentRender: true });
    compat()?.actions?.render?.();
    render();
    refreshList();
  }
  function close() { H.panel?.close(); S.open = false; compat()?.actions?.render?.(); }
  function toggle() { if (S.open) close(); else open(); }

  function start() {
    if (S.started) return;
    S.started = true;
    // S02: 从 sessionStorage 恢复热更新前仍激活的复用快照护航，防止热更静默丢失保护
    if (!S.reusedActive) {
      const savedGuard = loadPersistedReusedActive();
      if (savedGuard) S.reusedActive = savedGuard;
    }
    if (!offBridgeIn) offBridgeIn = EM.on('bridge:in', handleBridgeIn);
    if (!offBridgeOut) offBridgeOut = EM.on('bridge:out', handleBridgeOut);
    bindPrintClickGuard();
    installBridgePrintGuard();
    clearInterval(bridgeGuardTimer);
    bridgeGuardTimer = setInterval(() => { if (S.started || S.reusedActive) installBridgePrintGuard(); }, 2000);
    clearInterval(reconcileTimer);
    reconcileTimer = setInterval(() => {
      if (!S.started || !is2dPage()) return;
      if (S.reusedActive || S.open) reconcileReusedStateWithCanvas();
    }, 3000);
    compat()?.actions?.add({
      id: PLUGIN_ID,
      label: '快照复用',
      short: '快照',
      icon: 'camera',
      group: 'lite',
      page: ['editor2d', '2dStudio'],
      active: () => !!S.open,
      onClick: () => toggle(),
    });
    compat()?.actions?.render?.();
    refreshList().then(() => {
      // 启动完成拉完列表后再做一次画布真实快照核对，既防旧警告残留，也把漏收的新快照补归档
      if (S.started && is2dPage()) reconcileReusedStateWithCanvas();
    }).catch(() => {});
  }

  function stop(opts = {}) {
    const forceHotReload = !!(opts && opts.forceHotReload);
    S.started = false;
    clearInterval(reconcileTimer);
    reconcileTimer = 0;
    closeActiveModal();
    H.panel?.destroy();
    H.panel = H.shadow = null;
    S.open = false;
    compat()?.actions?.remove(PLUGIN_ID);
    compat()?.actions?.render?.();
    // F03 / P0-02: 若画布仍处于复用快照态，即使停用插件或热更新，内核仍保持复用状态与底层 fail-closed 拦截！
    if (forceHotReload || !KERNEL.reusedActive) {
      if (KERNEL.activeGuardFn === interceptOutgoingPrint) {
        KERNEL.activeGuardFn = null;
      }
      if (window.__EM_SV_BRIDGE_GUARD_FN__ === interceptOutgoingPrint) {
        window.__EM_SV_BRIDGE_GUARD_FN__ = null;
      }
      clearInterval(bridgeGuardTimer);
      bridgeGuardTimer = 0;
      unbindPrintClickGuard();
      if (offBridgeIn) { try { offBridgeIn(); } catch (_) {} offBridgeIn = null; }
      if (offBridgeOut) { try { offBridgeOut(); } catch (_) {} offBridgeOut = null; }
    }
  }

  // P0-02 / F-P1-01: 模块加载时立即恢复持久化护航态并挂载底层桥接守卫 + 轮询重试（覆盖停用态刷新/document_start 尚未创建 anker_msg 的场景）
  if (!KERNEL.reusedActive) {
    const savedOnLoad = loadPersistedReusedActive();
    if (savedOnLoad) KERNEL.reusedActive = savedOnLoad;
  }
  if (KERNEL.reusedActive) {
    bindPrintClickGuard();
    installBridgePrintGuard();
    clearInterval(bridgeGuardTimer);
    bridgeGuardTimer = setInterval(() => {
      if (S.started || KERNEL.reusedActive) installBridgePrintGuard();
    }, 1500);
    if (!offBridgeIn) offBridgeIn = EM.on('bridge:in', handleBridgeIn);
    if (!offBridgeOut) offBridgeOut = EM.on('bridge:out', handleBridgeOut);
  }

  window.__EM_SNAP_VAULT = {
    version: VERSION,
    maxSlots: MAX_SLOTS,
    state: S,
    open, close, toggle, refreshList,
    extractHeightMm, sanitizeThumbUrl,
    restoreLastTempSnapshot, captureCurrentCanvasSnapshot, applySnapshotById,
    reconcileReusedStateWithCanvas,
    issueSingleUsePermit, consumeSingleUsePermit, revokePrintPermit,
    interceptOutgoingPrint, handleBridgeIn, handleBridgeOut,
    showSafetyModal, closeActiveModal,
    start, stop,
  };

  EM.register({
    id: PLUGIN_ID,
    name: '快照复用',
    desc: '停印救回刚才快照，支持存 3 张跨画布/治具复用，打印准备与开打前双重安全提醒',
    defaultOn: true,
    actionLabel: '打开',
    open,
    start,
    stop,
  });
})();
