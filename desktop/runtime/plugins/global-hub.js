/*!
 * eufyMake Studio - 跨区全球社区 (global-hub v2.0.0)
 * -------------------------------------------------------------------------
 * 1. 首页原生无缝融合：直接嵌入 Studio 首页「探索为你推荐的项目」区域标题旁，
 *    提供 [ 国内推荐 | 全球 · 美区 | 欧区 ] 原生胶囊切换；切到美区/欧区时原地展开
 *    与官方风格一致的 5 列瀑布卡片流 + 关键词搜索 + 详情灯箱，无任何违和小窗；
 * 2. 画布端零打扰：不在 2D 设计页强行塞小窗，仅保留插件总控台/快捷键 (Alt+Shift+G)
 *    按需调用以一键导入公开原图到画布。
 */
(function () {
  'use strict';
  const EM = window.EM;
  if (!EM || !EM.register) return;
  const PLUGIN_ID = 'global-hub';
  const VERSION = '2.3.0';
  function getBridgeBase() {
    if (window.EM && typeof window.EM.getBridgeBase === 'function') return window.EM.getBridgeBase();
    return 'http://127.0.0.1:' + (Number(window.__EM_BRIDGE_PORT__) || 17820);
  }
  const LENTICULAR_URL = 'https://makeitreal-lab.eufymake.com/lenticular-card/editor?mode=naked-eye';
  // 严格遵循 Studio 原生 .menu-item 32×32 图标规范（主体 15×13 居中留白 8px，1.5px 细线 #666666），与「图层/文字/设计」视觉等大
  const LENTICULAR_SIDE_ICON = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" fill="none">' +
    '<rect x="8.5" y="9.5" width="15" height="13" rx="2.2" stroke="#666666" stroke-width="1.5"/>' +
    '<path d="M12.5 10V22M16 10V22M19.5 10V22" stroke="#666666" stroke-width="1.35" stroke-linecap="round"/>' +
    '</svg>'
  );
  const LENTICULAR_COVER = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="150" viewBox="0 0 200 150">' +
    '<defs>' +
    '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#eceae6"/><stop offset="100%" stop-color="#dcd9d2"/></linearGradient>' +
    '<linearGradient id="prism" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38bdf8"/><stop offset="50%" stop-color="#34d399"/><stop offset="100%" stop-color="#a78bfa"/></linearGradient>' +
    '<linearGradient id="card" x1="0" y1="0" x2="0.2" y2="1"><stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#eef2f6"/></linearGradient>' +
    '</defs>' +
    '<rect width="200" height="150" fill="url(#bg)"/>' +
    '<ellipse cx="100" cy="134" rx="54" ry="7" fill="#9ca3af" opacity="0.38"/>' +
    '<rect x="54" y="22" width="66" height="94" rx="9" transform="rotate(-9 87 69)" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.3"/>' +
    '<rect x="78" y="22" width="66" height="94" rx="9" transform="rotate(9 111 69)" fill="#f1f5f9" stroke="#cbd5e1" stroke-width="1.3"/>' +
    '<rect x="65" y="16" width="70" height="104" rx="10" fill="url(#card)" stroke="url(#prism)" stroke-width="2"/>' +
    '<g stroke="#94a3b8" stroke-width="1.15" opacity="0.42">' +
    '<line x1="78" y1="27" x2="78" y2="109"/><line x1="89" y1="25" x2="89" y2="111"/><line x1="100" y1="24" x2="100" y2="112"/>' +
    '<line x1="111" y1="25" x2="111" y2="111"/><line x1="122" y1="27" x2="122" y2="109"/></g>' +
    '<circle cx="100" cy="68" r="19" fill="url(#prism)" opacity="0.18"/>' +
    '<text x="100" y="74" text-anchor="middle" fill="#1f2329" font-family="sans-serif" font-weight="700" font-size="16" letter-spacing="1">3D</text>' +
    '</svg>'
  );

  const QUICK_TAGS = [
    { zh: '3D浮雕', en: 'relief' },
    { zh: '冰箱贴', en: 'magnet' },
    { zh: '杯垫', en: 'coaster' },
    { zh: '手机壳', en: 'phone' },
    { zh: '动漫', en: 'anime' },
    { zh: '猫咪', en: 'cat' },
    { zh: '钥匙扣', en: 'keychain' },
    { zh: '圣诞', en: 'christmas' },
  ];
  const CN_TO_EN = {
    '冰箱贴': 'magnet', '磁贴': 'magnet', '杯垫': 'coaster', '手机壳': 'phone case',
    '浮雕': 'relief', '3D浮雕': 'relief', '纹理': 'texture', '动漫': 'anime', '二次元': 'anime',
    '猫': 'cat', '猫咪': 'cat', '狗': 'dog', '柴犬': 'dog', '钥匙扣': 'keychain',
    '挂件': 'keychain', '圣诞': 'christmas', '圣诞节': 'christmas', '万圣节': 'halloween',
    '贴纸': 'sticker', '立牌': 'standee', '摆件': 'stand', '徽章': 'badge',
    '花': 'flower', '花卉': 'flower', '龙': 'dragon', '蝴蝶': 'butterfly',
    '标志': 'logo', '牌子': 'sign', '木牌': 'sign', '油画': 'painting',
    '可爱': 'cute', '卡通': 'cartoon', '游戏': 'game', '星空': 'star',
  };

  if (window.__EM_GHUB && typeof window.__EM_GHUB.stop === 'function') {
    try { window.__EM_GHUB.stop(); } catch (_) {}
  }

  const REGIONS = {
    us: { id: 'us', zh: '全球 · 美区', en: 'Global (US)', api: 'https://aiot-api-us.ankermake.com', web: 'https://makeitreal-beta.eufymake.com' },
    eu: { id: 'eu', zh: '欧区', en: 'Europe (EU)', api: 'https://aiot-api-eu.ankermake.com', web: 'https://makeitreal-beta.eufymake.com' },
    cn: { id: 'cn', zh: '国区', en: 'China (CN)', api: 'https://aiot-api.eufymake.com.cn', web: 'https://makeitreal-beta.eufymake.com.cn' },
  };

  const S = {
    open: false,
    homeMode: 'native', // 'native' | 'us' | 'eu'
    lang: (EM.getLang && EM.getLang()) || ((navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en'),
    region: 'us',
    worksType: 2,
    sort: 'hot',
    keyword: '',
    mappedKw: '',
    page: 1,
    pageSize: 20,
    total: 0,
    items: [],
    loading: false,
    detail: null,
    selectedImgIdx: 0,
    error: '',
  };

  const H = {
    panel: null, shadow: null, started: false, reqSeq: 0,
    homeBar: null, homeWrap: null, homeModal: null, homeSection: null, homeObs: null, homeTimer: 0,
    lentCard: null, lentSideBtn: null, lentOverlay: null, lentOpenedAt: 0, sideTimer: 0,
  };

  const compat = () => window.EM505 || window.__EM505__;
  const getCanvas = () => compat()?.find?.fabric?.() || window.__emFabric || null;
  const isHomePage = () => {
    const u = location.href || '';
    if (/localIndex\/\?[^#]*page=home/i.test(u)) return true;
    const pg = compat()?.page?.() || EM?.page?.();
    return pg === 'home';
  };
  const toast = (m) => { try { EM?.toast?.(m); } catch (_) {} };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const stripHtml = (html) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

  async function apiPost(regionId, path, body) {
    const reg = REGIONS[regionId] || REGIONS.us;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 9000);
    try {
      const r = await fetch(reg.api + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'App-Name': 'anker_make', 'Model-Type': 'PC' },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (j.code !== 0) throw new Error(j.msg || ('code ' + j.code));
      return j.data || {};
    } catch (e) {
      if (e && e.name === 'AbortError') {
        throw new Error('海外社区连接超时（关闭代理/VPN 时部分网络无法直连美欧节点）');
      }
      if (e && /Failed to fetch|NetworkError|Load failed/i.test(String(e.message || e))) {
        throw new Error('无法连接海外社区节点（关闭代理/VPN 时可能无法直连，不影响国内推荐）');
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchWorks(resetPage) {
    if (resetPage) S.page = 1;
    const seq = ++H.reqSeq;
    S.loading = true;
    S.error = '';
    S.detail = null;
    renderActiveViews();
    try {
      const filters = { works_type: { $eq: S.worksType } };
      let kw = (S.keyword || '').trim();
      S.mappedKw = '';
      if (kw && S.region !== 'cn' && /[\u4e00-\u9fa5]/.test(kw)) {
        const direct = CN_TO_EN[kw];
        if (direct) { S.mappedKw = direct; kw = direct; }
        else {
          for (const [k, v] of Object.entries(CN_TO_EN)) {
            if (kw.includes(k)) { S.mappedKw = v; kw = v; break; }
          }
        }
      }
      if (kw) filters.name = { $contains: kw };
      const sort = S.sort === 'latest'
        ? ['publish_time:desc', 'update_time:desc']
        : ['hot_value:desc', 'update_time:desc'];
      const data = await apiPost(S.region, '/web/editor/works/get_works_list', {
        sort, scene: 101,
        pagination: { page: S.page, page_size: isHomePage() ? 20 : 12 },
        filters,
      });
      if (seq !== H.reqSeq) return;
      S.items = Array.isArray(data.works_list) ? data.works_list : [];
      S.total = Number(data.total || data.pagination?.total || S.items.length || 0);
      S.loading = false;
      renderActiveViews();
    } catch (e) {
      if (seq !== H.reqSeq) return;
      S.loading = false;
      S.error = '加载失败：' + (e.message || String(e));
      renderActiveViews();
    }
  }

  async function openDetail(worksId) {
    const seq = ++H.reqSeq;
    S.loading = true;
    S.error = '';
    S.selectedImgIdx = 0;
    renderActiveViews();
    try {
      const data = await apiPost(S.region, '/web/editor/works/get_works_detail', { works_id: worksId });
      if (seq !== H.reqSeq) return;
      const wi = data.works_info || data;
      const imgs = [];
      const seen = new Set();
      const pushImg = (url, label) => {
        if (!url || typeof url !== 'string' || !/^https?:\/\//.test(url) || seen.has(url)) return;
        seen.add(url);
        imgs.push({ url, label });
      };
      if (Array.isArray(wi.works_canvas_infos)) {
        wi.works_canvas_infos.forEach((c, idx) => {
          if (c && c.thumb_image) pushImg(c.thumb_image, '透明画布预览' + (idx ? ' #' + (idx + 1) : ''));
          if (c && c.hd_image) pushImg(c.hd_image, 'HD #' + (idx + 1));
        });
      }
      if (wi.cover_images && wi.cover_images.original) pushImg(wi.cover_images.original, '高清展示原图');
      if (Array.isArray(wi.pictures)) wi.pictures.forEach((u, idx) => pushImg(u, '展示图 #' + (idx + 1)));
      if (!imgs.length && wi.cover_tiny_link) pushImg(wi.cover_tiny_link, '展示原图');
      S.detail = { wi, imgs };
      S.loading = false;
      renderActiveViews();
    } catch (e) {
      if (seq !== H.reqSeq) return;
      S.loading = false;
      S.error = '详情加载失败：' + (e.message || String(e));
      renderActiveViews();
    }
  }

  async function urlToPngDataUrl(url) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15000);
    let r;
    try {
      r = await fetch(url, { mode: 'cors', signal: ac.signal });
    } catch (e) {
      throw new Error(e && e.name === 'AbortError' ? '图片下载超时（海外图床可能需代理）' : (e.message || '图片网络请求失败'));
    } finally {
      clearTimeout(timer);
    }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const blob = await r.blob();
    const objUrl = URL.createObjectURL(blob);
    try {
      const im = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = objUrl;
      });
      const cv = document.createElement('canvas');
      cv.width = im.naturalWidth || im.width;
      cv.height = im.naturalHeight || im.height;
      cv.getContext('2d').drawImage(im, 0, 0);
      return { dataUrl: cv.toDataURL('image/png'), w: cv.width, h: cv.height };
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  async function importImageToCanvas(url, title) {
    const mc = getCanvas();
    if (!mc) { toast('请在 2D 画布页面导入，或先点「无损另存 PNG」'); return; }
    toast('正在导入高清公开原图…');
    try {
      const { dataUrl, w, h } = await urlToPngDataUrl(url);
      const sampleImg = (mc.getObjects() || []).find(o => o && o.type === 'image' && o.constructor && typeof o.constructor.fromURL === 'function');
      const Ctor = (sampleImg && sampleImg.constructor) || (window.fabric && window.fabric.Image);
      if (!Ctor || typeof Ctor.fromURL !== 'function') throw new Error('Fabric Image unavailable');
      const ws = (mc.getObjects() || []).find(o => o && o.id === 'workspace');
      const wsW = ws ? (ws.width * (ws.scaleX || 1)) : (mc.width || 600);
      const wsH = ws ? (ws.height * (ws.scaleY || 1)) : (mc.height || 400);
      const cx = ws ? ws.getCenterPoint().x : wsW / 2;
      const cy = ws ? ws.getCenterPoint().y : wsH / 2;
      const sc = Math.min(1, (Math.min(wsW, wsH) * 0.45) / Math.max(w, h, 1));
      await new Promise((resolve, reject) => {
        const place = (im) => {
          if (!im) return reject(new Error('empty image'));
          im._skipDownsample = true;
          im.set({ id: 'ghub_' + Date.now(), name: (title || 'Global Work').slice(0, 48), scaleX: sc, scaleY: sc, pixelWidth: w, pixelHeight: h, imageOriginSize: { width: w, height: h } });
          im.setPositionByOrigin({ x: cx, y: cy }, 'center', 'center');
          im.setCoords();
          mc.add(im);
          mc.setActiveObject && mc.setActiveObject(im);
          mc.requestRenderAll();
          resolve();
        };
        const ret = Ctor.fromURL(dataUrl, place, { crossOrigin: 'anonymous' });
        if (ret && typeof ret.then === 'function') ret.then(place, reject);
      });
      toast(`已导入原图到画布 (${w}×${h})`);
    } catch (e) {
      toast('导入失败：' + (e.message || String(e)));
    }
  }

  async function saveImagePng(url, title) {
    try {
      const { dataUrl } = await urlToPngDataUrl(url);
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = (title || 'makeitreal_work').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 48) + '.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast('已无损另存 PNG');
    } catch (e) {
      toast('保存失败：' + (e.message || String(e)));
    }
  }

  /* =====================================================================
   * 1) 首页原生无缝融合（直接嵌入「探索为你推荐的项目」，无违和小窗！）
   * ===================================================================== */
  const HOME_STYLE_ID = 'em-ghub-home-style';
  function ensureHomeStyle() {
    if (document.getElementById(HOME_STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = HOME_STYLE_ID;
    st.textContent = `
      [data-em-ghub-cn-hidden="1"]{display:none!important}
      .em-lent-overlay{position:fixed;inset:0;z-index:2147483220;background:#ffffff;display:none;flex-direction:column;font-family:'Mont For Anker',-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif}
      .em-lent-bar{height:44px;flex:none;background:#ffffff;border-bottom:1px solid #e5e7eb;display:flex;align-items:center;gap:8px;padding:0 14px;color:#1f2329}
      .em-lent-title{font-size:13px;font-weight:600;display:flex;align-items:center;gap:7px;margin-right:auto;color:#1f2329}
      .em-lent-badge{font-size:10.5px;font-weight:600;padding:2px 8px;border-radius:999px;background:#eaf8ee;color:#15803d;border:1px solid #bbf7d0}
      .em-lent-btn{height:28px;padding:0 11px;border-radius:8px;border:1px solid #d6d9de;background:#ffffff;color:#1f2329;font-size:12px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:5px;transition:all .14s;white-space:nowrap}
      .em-lent-btn:hover{background:#f6f7f9;border-color:rgba(0,0,0,.24)}
      .em-lent-btn.pri{background:#16a34a;border-color:#16a34a;color:#fff;font-weight:600}
      .em-lent-btn.pri:hover{background:#15803d}
      .em-lent-btn.back{background:#1f2329;border-color:#1f2329;color:#fff;font-weight:600}
      .em-lent-btn.back:hover{background:#333842}
      .em-lent-frame{flex:1;width:100%;height:100%;border:none;background:#fff}
      .em-gh-headbar{display:inline-flex;align-items:center;gap:6px;margin-left:14px;vertical-align:middle}
      .em-gh-tab{height:28px;padding:0 13px;border-radius:999px;border:1px solid #e5e7eb;background:#fff;color:#4b5563;font:500 12.5px/1 "Microsoft YaHei",sans-serif;cursor:pointer;transition:all .14s}
      .em-gh-tab:hover{background:#f3f4f6;color:#111827}
      .em-gh-tab.on{background:#111827;border-color:#111827;color:#fff;font-weight:600}
      .em-gh-wrap{margin:12px 24px 36px;font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif}
      .em-gh-controls{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px}
      .em-gh-pills{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .em-gh-pill{height:30px;padding:0 14px;border-radius:999px;border:none;background:#f3f4f6;color:#374151;font-size:12.5px;cursor:pointer;transition:all .12s}
      .em-gh-pill:hover{background:#e5e7eb}
      .em-gh-pill.on{background:#111827;color:#fff;font-weight:600}
      .em-gh-search{display:flex;align-items:center;gap:6px}
      .em-gh-search input{width:230px;height:32px;padding:0 12px;border-radius:999px;border:1px solid #d1d5db;background:#fff;font-size:12.5px;outline:none}
      .em-gh-search input:focus{border-color:#111827}
      .em-gh-search button{height:32px;padding:0 14px;border-radius:999px;border:none;background:#111827;color:#fff;font-size:12.5px;font-weight:600;cursor:pointer}
      .em-gh-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(232px,1fr));gap:18px}
      .em-gh-card{cursor:pointer;display:flex;flex-direction:column;transition:transform .16s ease}
      .em-gh-card:hover{transform:translateY(-2px)}
      .em-gh-thumb{position:relative;aspect-ratio:1/1;border-radius:12px;overflow:hidden;background:#f3f4f6;border:1px solid rgba(0,0,0,.05)}
      .em-gh-thumb img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .24s ease}
      .em-gh-card:hover .em-gh-thumb img{transform:scale(1.03)}
      .em-gh-rtag{position:absolute;left:8px;top:8px;padding:2px 8px;border-radius:999px;background:rgba(17,24,39,.72);color:#fff;font-size:10.5px;font-weight:600;backdrop-filter:blur(4px)}
      .em-gh-title{margin:8px 2px 3px;font-size:13.5px;font-weight:600;color:#111827;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .em-gh-meta{margin:0 2px;font-size:12px;color:#6b7280;display:flex;align-items:center;justify-content:space-between}
      .em-gh-pager{display:flex;align-items:center;justify-content:center;gap:14px;margin-top:24px;font-size:13px;color:#4b5563}
      .em-gh-pager button{height:32px;padding:0 16px;border-radius:999px;border:1px solid #d1d5db;background:#fff;color:#111827;font-size:12.5px;cursor:pointer}
      .em-gh-pager button:disabled{opacity:.4;cursor:default}
      .em-gh-msg{padding:52px 16px;text-align:center;font-size:13.5px;color:#6b7280}
      .em-gh-modal-bg{position:fixed;inset:0;z-index:2147483200;background:rgba(15,23,42,.52);display:flex;align-items:center;justify-content:center;padding:24px}
      .em-gh-modal{width:min(760px,92vw);max-height:88vh;background:#fff;border-radius:16px;overflow:hidden;display:flex;flex-direction:column;box-shadow:0 24px 60px rgba(0,0,0,.25);font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif}
      .em-gh-mhd{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid #e5e7eb}
      .em-gh-mhd h3{margin:0;font-size:15px;font-weight:700;color:#111827;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-right:12px}
      .em-gh-mhd button{width:30px;height:30px;border-radius:999px;border:none;background:#f3f4f6;color:#374151;font-size:18px;cursor:pointer}
      .em-gh-mbd{padding:16px 18px;overflow:auto}
      .em-gh-hero{position:relative;height:340px;border-radius:12px;overflow:hidden;background:repeating-conic-gradient(#e5e7eb 0% 25%,#fff 0% 50%) 0 0/14px 14px;display:flex;align-items:center;justify-content:center;border:1px solid #e5e7eb}
      .em-gh-hero img{max-width:100%;max-height:100%;object-fit:contain;display:block}
      .em-gh-thumbs{display:flex;gap:8px;margin-top:10px;overflow-x:auto;padding-bottom:2px}
      .em-gh-th{width:56px;height:56px;padding:0;border-radius:8px;border:2px solid transparent;overflow:hidden;cursor:pointer;flex:none;background:#f3f4f6}
      .em-gh-th.on{border-color:#16a34a}
      .em-gh-th img{width:100%;height:100%;object-fit:cover;display:block}
      .em-gh-macts{display:flex;gap:10px;margin-top:14px;flex-wrap:wrap}
      .em-gh-macts button{height:36px;padding:0 18px;border-radius:999px;border:1px solid #d1d5db;background:#fff;color:#111827;font-size:13px;font-weight:600;cursor:pointer}
      .em-gh-macts button.pri{background:#111827;border-color:#111827;color:#fff}
    `;
    document.head.appendChild(st);
  }

  function findHomeExploreSection() {
    const sec = document.querySelector('section[class*="_exploreProjectsSection_"]');
    if (sec) return sec;
    const h2s = document.querySelectorAll('h2,h3');
    for (const h of h2s) {
      if (/探索为你推荐|Explore|推荐项目/i.test(h.textContent || '')) {
        return h.closest('section') || h.parentElement;
      }
    }
    return null;
  }

  function setNativeHomeChildrenHidden(sec, hidden) {
    if (!sec) return;
    const titleH2 = sec.querySelector('h2[class*="_sectionTitle_"]') || sec.firstElementChild;
    for (const ch of Array.from(sec.children)) {
      if (ch === titleH2 || ch === H.homeWrap) continue;
      if (hidden) ch.setAttribute('data-em-ghub-cn-hidden', '1');
      else ch.removeAttribute('data-em-ghub-cn-hidden');
    }
  }

  function switchHomeMode(mode) {
    S.homeMode = mode;
    if (mode === 'native') {
      S.detail = null;
      if (H.homeWrap) H.homeWrap.style.display = 'none';
      if (H.homeModal) { H.homeModal.remove(); H.homeModal = null; }
      setNativeHomeChildrenHidden(H.homeSection, false);
      renderHomeHeaderTabs();
      return;
    }
    S.region = mode;
    setNativeHomeChildrenHidden(H.homeSection, true);
    if (H.homeWrap) H.homeWrap.style.display = 'block';
    renderHomeHeaderTabs();
    fetchWorks(true);
  }

  function renderHomeHeaderTabs() {
    if (!H.homeBar) return;
    H.homeBar.querySelectorAll('[data-hmode]').forEach((b) => {
      b.classList.toggle('on', b.dataset.hmode === S.homeMode);
    });
  }

  /* =====================================================================
   * 1.5) 官方光栅卡工坊（原生融入首页「工具」栏 & 2D 画布侧栏 + 内嵌工作区连通）
   * ===================================================================== */
  async function placeDataUrlOnCanvas(dataUrl, title) {
    const mc = getCanvas();
    const Ctor = (window.fabric && window.fabric.Image) || (mc && mc.getObjects && (mc.getObjects().find(o => o && o.type === 'image') || {}).constructor);
    if (!mc || !Ctor || typeof Ctor.fromURL !== 'function') {
      return toast('请先打开一个 2D 画布标签页，再点导入');
    }
    const img = await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('图片解码失败'));
      im.src = dataUrl;
    });
    const w = img.naturalWidth || img.width || 1000;
    const h = img.naturalHeight || img.height || 1000;
    const ws = mc.getObjects().find(o => o && o.id === 'workspace');
    const targetW = ws ? (ws.width * (ws.scaleX || 1) * 0.42) : 280;
    const targetH = ws ? (ws.height * (ws.scaleY || 1) * 0.42) : 280;
    const sc = Math.min(targetW / w, targetH / h, 1);
    const cx = ws ? ws.left + (ws.width * (ws.scaleX || 1)) * 0.5 : (mc.width || 800) * 0.5;
    const cy = ws ? ws.top + (ws.height * (ws.scaleY || 1)) * 0.5 : (mc.height || 600) * 0.5;
    await new Promise((resolve, reject) => {
      const place = (im) => {
        if (!im) return reject(new Error('画布对象创建失败'));
        im._skipDownsample = true;
        im.set({
          id: 'lent_' + Date.now(),
          name: (title || '光栅卡成品').slice(0, 48),
          scaleX: sc, scaleY: sc,
          pixelWidth: w, pixelHeight: h,
          imageOriginSize: { width: w, height: h },
        });
        im.setPositionByOrigin({ x: cx, y: cy }, 'center', 'center');
        im.setCoords();
        mc.add(im);
        mc.setActiveObject && mc.setActiveObject(im);
        mc.requestRenderAll();
        resolve();
      };
      const ret = Ctor.fromURL(dataUrl, place, { crossOrigin: 'anonymous' });
      if (ret && typeof ret.then === 'function') ret.then(place, reject);
    });
    toast(`已将光栅成品无缝导入画布 (${w}×${h})`);
  }

  function exportSelectedCanvasPng() {
    const mc = getCanvas();
    const act = mc && mc.getActiveObject && mc.getActiveObject();
    if (!act || act.type !== 'image') return toast('当前 2D 画布未选中图片（请先选中画布上的原图）');
    const el = act._dsBaseElement || act._element || act._originalElement;
    if (!el) return toast('无法读取选中图片像素');
    const w = el.naturalWidth || el.width || act.width || 0;
    const h = el.naturalHeight || el.height || act.height || 0;
    if (!w || !h) return toast('图片尺寸无效');
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(el, 0, 0, w, h);
    const a = document.createElement('a');
    a.href = cv.toDataURL('image/png');
    a.download = ((act.name || 'studio_canvas').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 36)) + '.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('已无损导出当前画布图到「下载」目录，可直接拖入光栅工坊');
  }

  async function importLatestLenticularToCanvas() {
    if (!getCanvas()) return toast('请切换到 2D 设计画布标签页后再导入');
    try {
      const r = await fetch(`${getBridgeBase()}/v1/downloads/latest?since=${encodeURIComponent(String(H.lentOpenedAt || 0))}`);
      const j = await r.json();
      if (j && j.ok && j.found && j.dataUrl) {
        await placeDataUrlOnCanvas(j.dataUrl, j.name);
        closeLenticularLab();
        return;
      }
      // 没有刚下载的新文件，平滑弹出文件选择器
      pickLocalImageForCanvas();
    } catch (_) {
      pickLocalImageForCanvas();
    }
  }

  function pickLocalImageForCanvas() {
    if (!getCanvas()) return toast('请先打开 2D 设计画布标签页');
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/png,image/jpeg,image/webp';
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = async () => {
        try {
          await placeDataUrlOnCanvas(fr.result, f.name.replace(/\.[^.]+$/, ''));
          closeLenticularLab();
        } catch (e) {
          toast('导入失败：' + (e.message || String(e)));
        }
      };
      fr.readAsDataURL(f);
    };
    inp.click();
  }

  function openLenticularLab() {
    ensureHomeStyle();
    H.lentOpenedAt = Date.now() - 5000;
    const onCanvas = !!getCanvas();
    if (!H.lentOverlay || !H.lentOverlay.isConnected) {
      const ov = document.createElement('div');
      ov.id = 'em-lenticular-overlay';
      ov.className = 'em-lent-overlay';
      ov.setAttribute('data-em-pages', 'home,localIndex,editor2d,2dStudio');
      ov.innerHTML =
        '<div class="em-lent-bar">' +
          '<button type="button" class="em-lent-btn back" id="em-lent-back">← 返回 Studio</button>' +
          '<div class="em-lent-title"><span>光栅卡工坊</span><span class="em-lent-badge">MakeItReal Lab · 内嵌工作区</span></div>' +
          '<button type="button" class="em-lent-btn" id="em-lent-exp" style="display:none" title="把当前 2D 画布选中的图片导出为 PNG，方便拖进光栅工坊">导出画布选中图</button>' +
          '<button type="button" class="em-lent-btn pri" id="em-lent-imp" style="display:none" title="自动抓取刚从光栅工坊下载的最新成品图，一键落入当前 2D 画布">导入最新成品到画布</button>' +
          '<button type="button" class="em-lent-btn" id="em-lent-pick" style="display:none" title="手动选择本地光栅成品 PNG 直接导入画布">选图导入</button>' +
          '<button type="button" class="em-lent-btn" id="em-lent-reload" title="重新加载光栅页面">重载</button>' +
          '<button type="button" class="em-lent-btn" id="em-lent-ext" title="在系统默认浏览器中打开">外部打开 ↗</button>' +
        '</div>' +
        `<iframe class="em-lent-frame" id="em-lent-frame" src="${LENTICULAR_URL}" allow="clipboard-read; clipboard-write"></iframe>`;
      document.body.appendChild(ov);
      ov.querySelector('#em-lent-back').onclick = closeLenticularLab;
      ov.querySelector('#em-lent-exp').onclick = exportSelectedCanvasPng;
      ov.querySelector('#em-lent-imp').onclick = importLatestLenticularToCanvas;
      ov.querySelector('#em-lent-pick').onclick = pickLocalImageForCanvas;
      ov.querySelector('#em-lent-reload').onclick = () => {
        const fr = ov.querySelector('#em-lent-frame');
        if (fr) fr.src = LENTICULAR_URL + (LENTICULAR_URL.includes('?') ? '&t=' : '?t=') + Date.now();
      };
      ov.querySelector('#em-lent-ext').onclick = () => window.open(LENTICULAR_URL, '_blank', 'noopener');
      H.lentOverlay = ov;
    }
    const expBtn = H.lentOverlay.querySelector('#em-lent-exp');
    const impBtn = H.lentOverlay.querySelector('#em-lent-imp');
    const pickBtn = H.lentOverlay.querySelector('#em-lent-pick');
    if (expBtn) expBtn.style.display = onCanvas ? 'inline-flex' : 'none';
    if (impBtn) impBtn.style.display = onCanvas ? 'inline-flex' : 'none';
    if (pickBtn) pickBtn.style.display = onCanvas ? 'inline-flex' : 'none';
    H.lentOverlay.style.display = 'flex';
  }

  function closeLenticularLab() {
    if (H.lentOverlay) H.lentOverlay.style.display = 'none';
  }

  function mountHomeLenticularCard() {
    if (!H.started || !isHomePage()) return;
    if (H.lentCard && H.lentCard.isConnected) return;
    const list = document.querySelector('[class*="_ACGNCraftList_"]');
    const sample = list && list.querySelector('[class*="_ACGNCraftItem_"]');
    if (!list || !sample) return;
    ensureHomeStyle();
    const card = sample.cloneNode(true);
    card.id = 'em-home-lenticular-card';
    card.setAttribute('data-em-lenticular', '1');
    card.setAttribute('data-em-pages', 'home,localIndex');
    card.removeAttribute('data-em-gated');
    const img = card.querySelector('img');
    if (img) {
      img.src = LENTICULAR_COVER;
      img.alt = '光栅卡工坊';
      img.style.objectFit = 'cover';
    }
    const txt = card.querySelector('[class*="_ACGNCraftText_"]');
    if (txt) txt.textContent = '光栅卡工坊';
    const subSpan = card.querySelector('[class*="_ACGNCraftStar_"] span');
    if (subSpan) subSpan.textContent = '试试看';
    card.title = '在 Studio 内直接打开官方 MakeItReal Lab 光栅卡工坊';
    card.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); openLenticularLab(); };
    list.insertBefore(card, list.firstChild);
    H.lentCard = card;
  }

  function mountEditorLenticularBtn() {
    if (!H.started || isHomePage()) return;
    if (H.lentSideBtn && H.lentSideBtn.isConnected) return;
    const menu = document.querySelector('.menu-list');
    if (!menu) return;
    ensureHomeStyle();
    // 克隆原生 32×32 .menu-item.normal 节点，100% 复用官方 32×32 图标盒（内绘 15×13 细线）、9px #666 字体与悬浮态
    const nativeSample = menu.querySelector('.menu-item.normal') || menu.querySelector('.menu-item');
    let btn;
    if (nativeSample) {
      btn = nativeSample.cloneNode(true);
      btn.className = 'menu-item normal';
      const im = btn.querySelector('img');
      if (im) {
        im.src = LENTICULAR_SIDE_ICON;
        im.alt = '光栅卡';
        im.width = 32;
        im.height = 32;
        im.style.cssText = 'width:32px;height:32px;display:block;flex:none';
      }
      const tx = btn.querySelector('.menu-item-text');
      if (tx) tx.textContent = '光栅卡';
    } else {
      btn = document.createElement('div');
      btn.className = 'menu-item normal';
      btn.innerHTML = `<img src="${LENTICULAR_SIDE_ICON}" width="32" height="32" style="width:32px;height:32px;display:block" alt="光栅卡"><div class="menu-item-text" style="font-size:9px;color:#666666">光栅卡</div>`;
    }
    btn.id = 'em-editor-lenticular-btn';
    btn.setAttribute('data-em-lenticular-side', '1');
    btn.setAttribute('data-em-pages', 'editor2d,2dStudio');
    btn.removeAttribute('data-em-gated');
    btn.title = '在 Studio 内打开官方光栅卡工坊（支持导出画布图 & 一键导入成品回画布）';
    btn.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); openLenticularLab(); };
    menu.appendChild(btn);
    H.lentSideBtn = btn;
  }

  function mountHomeInline() {
    if (!H.started || !isHomePage()) return;
    mountHomeLenticularCard();
    const sec = findHomeExploreSection();
    if (!sec) return;
    ensureHomeStyle();
    H.homeSection = sec;
    const h2 = sec.querySelector('h2[class*="_sectionTitle_"]') || sec.firstElementChild;
    if (!h2) return;

    if (!H.homeBar || !H.homeBar.isConnected) {
      h2.style.display = 'flex';
      h2.style.alignItems = 'center';
      h2.style.flexWrap = 'wrap';
      h2.style.gap = '6px';
      const bar = document.createElement('span');
      bar.id = 'em-ghub-home-tabs';
      bar.className = 'em-gh-headbar';
      bar.setAttribute('data-em-pages', 'home,localIndex');
      bar.innerHTML =
        '<button type="button" class="em-gh-tab" data-hmode="native">国内推荐</button>' +
        '<button type="button" class="em-gh-tab" data-hmode="us">全球 · 美区</button>' +
        '<button type="button" class="em-gh-tab" data-hmode="eu">欧区</button>';
      bar.querySelectorAll('[data-hmode]').forEach((b) => {
        b.onclick = (ev) => { ev.stopPropagation(); switchHomeMode(b.dataset.hmode); };
      });
      h2.appendChild(bar);
      H.homeBar = bar;
      renderHomeHeaderTabs();
    }

    if (!H.homeWrap || !H.homeWrap.isConnected) {
      const wrap = document.createElement('div');
      wrap.id = 'em-ghub-home-wrap';
      wrap.className = 'em-gh-wrap';
      wrap.setAttribute('data-em-pages', 'home,localIndex');
      wrap.style.display = S.homeMode === 'native' ? 'none' : 'block';
      h2.insertAdjacentElement('afterend', wrap);
      H.homeWrap = wrap;
    } else if (!H.homeWrap.getAttribute('data-em-pages')) {
      H.homeWrap.setAttribute('data-em-pages', 'home,localIndex');
      H.homeWrap.removeAttribute('data-em-gated');
    }

    if (S.homeMode !== 'native') {
      setNativeHomeChildrenHidden(sec, true);
      // 仅在容器首次挂载为空时渲染，绝不在 1.4s 定时轮询里重写 innerHTML（否则会打断打字、重置滚动并重复拉图）
      if (H.homeWrap && !H.homeWrap.hasChildNodes()) renderHomeGrid();
    }
  }

  function renderHomeModal() {
    if (H.homeModal) { H.homeModal.remove(); H.homeModal = null; }
    if (!S.detail || !isHomePage() || S.homeMode === 'native') return;
    const { wi, imgs } = S.detail;
    const cur = imgs[S.selectedImgIdx] || imgs[0] || null;
    const reg = REGIONS[S.region] || REGIONS.us;
    const postUrl = `${reg.web}/projectDetail?works_id=${encodeURIComponent(wi.works_id)}`;
    const desc = stripHtml(wi.description || '').slice(0, 360);

    const bg = document.createElement('div');
    bg.className = 'em-gh-modal-bg';
    bg.setAttribute('data-em-pages', 'home,localIndex');
    bg.innerHTML = `<div class="em-gh-modal">
      <div class="em-gh-mhd">
        <h3>${esc(wi.name || 'Untitled')}</h3>
        <button type="button" id="em-gh-mclose">×</button>
      </div>
      <div class="em-gh-mbd">
        <div style="font-size:12px;color:#6b7280;margin-bottom:10px">
          作者：<b>${esc(wi.user_info?.nick_name || 'Creator')}</b> · ❤ ${Number(wi.like_count || 0)} · 🖨 ${Number(wi.print_count || 0)} · ${esc(reg.zh)}
        </div>
        ${cur ? `<div class="em-gh-hero"><img src="${esc(cur.url)}" alt=""></div>` : ''}
        ${imgs.length > 1 ? `<div class="em-gh-thumbs">${imgs.map((im, i) => `<button type="button" class="em-gh-th${i === S.selectedImgIdx ? ' on' : ''}" data-ti="${i}"><img src="${esc(im.url)}" alt=""></button>`).join('')}</div>` : ''}
        ${desc ? `<div style="margin-top:12px;font-size:12.5px;color:#4b5563;line-height:1.55">${esc(desc)}</div>` : ''}
        <div class="em-gh-macts">
          ${cur ? '<button type="button" class="pri" id="em-gh-msave">无损另存高清 PNG</button>' : ''}
          <button type="button" id="em-gh-mweb">打开海外官方原帖</button>
          <button type="button" id="em-gh-mcopy">复制链接</button>
        </div>
      </div>
    </div>`;
    bg.onclick = (ev) => { if (ev.target === bg) { S.detail = null; renderHomeModal(); } };
    bg.querySelector('#em-gh-mclose').onclick = () => { S.detail = null; renderHomeModal(); };
    bg.querySelectorAll('[data-ti]').forEach(b => b.onclick = () => { S.selectedImgIdx = Number(b.dataset.ti); renderHomeModal(); });
    const sb = bg.querySelector('#em-gh-msave');
    if (sb && cur) sb.onclick = () => saveImagePng(cur.url, wi.name);
    bg.querySelector('#em-gh-mweb').onclick = () => window.open(postUrl, '_blank', 'noopener');
    bg.querySelector('#em-gh-mcopy').onclick = () => {
      try { navigator.clipboard.writeText(postUrl); toast('已复制原帖链接'); } catch (_) {}
    };
    document.body.appendChild(bg);
    H.homeModal = bg;
  }

  function renderHomeGrid() {
    if (!H.homeWrap || S.homeMode === 'native') return;
    const reg = REGIONS[S.region] || REGIONS.us;
    const qTags = QUICK_TAGS.map(q =>
      `<button type="button" class="em-gh-pill${S.keyword === q.zh || S.keyword === q.en ? ' on' : ''}" data-q="${esc(q.zh)}">${esc(q.zh)}</button>`
    ).join('');

    let body = '';
    if (S.loading && !S.items.length) {
      body = '<div class="em-gh-msg">正在加载海外公开社区作品…</div>';
    } else if (S.error) {
      body = `<div class="em-gh-msg" style="color:#dc2626">
        <div style="margin-bottom:12px">${esc(S.error)}</div>
        <div style="display:flex;gap:10px;justify-content:center">
          <button type="button" class="em-gh-tab on" id="em-gh-retry">重新加载</button>
          <button type="button" class="em-gh-tab" id="em-gh-back-cn">切回国内推荐</button>
        </div>
      </div>`;
    } else if (!S.items.length) {
      body = '<div class="em-gh-msg">未找到匹配作品，换个关键词试试</div>';
    } else {
      const cards = S.items.map(it => {
        const img = it.cover_images?.mid || it.cover_images?.small || it.cover_tiny_link || it.cover_images?.original || '';
        const author = it.user_info?.nick_name || 'Creator';
        return `<div class="em-gh-card" data-wid="${esc(it.works_id)}">
          <div class="em-gh-thumb"><img src="${esc(img)}" loading="lazy" alt=""><span class="em-gh-rtag">${esc(S.region.toUpperCase())}</span></div>
          <div class="em-gh-title" title="${esc(it.name)}">${esc(it.name || 'Untitled')}</div>
          <div class="em-gh-meta"><span>${esc(author)}</span><span>❤ ${Number(it.like_count || 0)}</span></div>
        </div>`;
      }).join('');
      const hasPrev = S.page > 1;
      const hasNext = S.items.length >= 20 && (S.total === 0 || S.page * 20 < S.total);
      body = `<div class="em-gh-grid">${cards}</div>
        <div class="em-gh-pager">
          <button type="button" id="em-gh-prev" ${hasPrev ? '' : 'disabled'}>上一页</button>
          <span>第 ${S.page} 页 · ${esc(reg.zh)} 共 ${S.total} 件公开作品</span>
          <button type="button" id="em-gh-next" ${hasNext ? '' : 'disabled'}>下一页</button>
        </div>`;
    }

    H.homeWrap.innerHTML = `<div class="em-gh-controls">
      <div class="em-gh-pills">
        <button type="button" class="em-gh-pill${S.worksType === 2 ? ' on' : ''}" data-wt="2">完整项目</button>
        <button type="button" class="em-gh-pill${S.worksType === 1 ? ' on' : ''}" data-wt="1">2D 设计</button>
        <button type="button" class="em-gh-pill${S.sort === 'hot' ? ' on' : ''}" data-sort="hot">最热</button>
        <button type="button" class="em-gh-pill${S.sort === 'latest' ? ' on' : ''}" data-sort="latest">最新</button>
        ${qTags}
      </div>
      <form class="em-gh-search" id="em-gh-sform">
        <input id="em-gh-kw" value="${esc(S.keyword)}" placeholder="搜中文或英文 (如 浮雕 / anime)…">
        <button type="submit">搜索</button>
      </form>
    </div>${body}`;

    H.homeWrap.querySelectorAll('[data-wt]').forEach(b => b.onclick = () => { S.worksType = Number(b.dataset.wt); fetchWorks(true); });
    H.homeWrap.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => { S.sort = b.dataset.sort; fetchWorks(true); });
    H.homeWrap.querySelectorAll('[data-q]').forEach(b => b.onclick = () => {
      const v = b.dataset.q;
      S.keyword = (S.keyword === v) ? '' : v;
      fetchWorks(true);
    });
    H.homeWrap.querySelector('#em-gh-sform').onsubmit = (ev) => {
      ev.preventDefault();
      S.keyword = (H.homeWrap.querySelector('#em-gh-kw').value || '').trim();
      fetchWorks(true);
    };
    H.homeWrap.querySelectorAll('[data-wid]').forEach(c => c.onclick = () => openDetail(c.dataset.wid));
    const prev = H.homeWrap.querySelector('#em-gh-prev');
    const next = H.homeWrap.querySelector('#em-gh-next');
    if (prev) prev.onclick = () => { if (S.page > 1) { S.page--; fetchWorks(false); } };
    if (next) next.onclick = () => { S.page++; fetchWorks(false); };
    const retryBtn = H.homeWrap.querySelector('#em-gh-retry');
    const backCnBtn = H.homeWrap.querySelector('#em-gh-back-cn');
    if (retryBtn) retryBtn.onclick = () => fetchWorks(false);
    if (backCnBtn) backCnBtn.onclick = () => switchHomeMode('native');
    renderHomeModal();
  }

  /* =====================================================================
   * 2) 按需悬浮抽屉（仅在用户从总控台点击「浏览」或 Alt+Shift+G 时打开）
   * ===================================================================== */
  function renderDrawer() {
    if (!H.shadow || !S.open) return;
    const root = H.shadow.getElementById('gh-root');
    if (!root) return;
    const regBtns = Object.values(REGIONS).map(r =>
      `<button type="button" class="pill${S.region === r.id ? ' on' : ''}" data-reg="${r.id}">${esc(r.zh)}</button>`
    ).join('');
    let main = '';
    if (S.loading) main = '<div class="msg">加载中…</div>';
    else if (S.error) main = `<div class="msg err">${esc(S.error)}</div>`;
    else if (S.detail) {
      const { wi, imgs } = S.detail;
      const cur = imgs[S.selectedImgIdx] || imgs[0] || null;
      const postUrl = `${(REGIONS[S.region] || REGIONS.us).web}/projectDetail?works_id=${encodeURIComponent(wi.works_id)}`;
      main = `<div style="margin-bottom:6px"><button type="button" class="em-btn" id="gh-back">← 返回</button></div>
        <div style="font-weight:700;margin-bottom:6px">${esc(wi.name || 'Untitled')}</div>
        ${cur ? `<div class="hero"><img src="${esc(cur.url)}" alt=""></div>` : ''}
        <div class="em-btn-row" style="margin-top:8px">
          ${cur && getCanvas() ? '<button type="button" class="em-btn em-btn-pri" id="gh-imp">导入到画布</button>' : ''}
          ${cur ? '<button type="button" class="em-btn" id="gh-save">另存 PNG</button>' : ''}
          <button type="button" class="em-btn" id="gh-web">打开原帖</button>
        </div>`;
    } else {
      const cards = S.items.map(it => {
        const img = it.cover_images?.small || it.cover_images?.mid || it.cover_tiny_link || '';
        return `<div class="card" data-wid="${esc(it.works_id)}"><div class="c-img"><img src="${esc(img)}" loading="lazy" alt=""></div><div class="c-name">${esc(it.name || '')}</div></div>`;
      }).join('');
      main = `<div class="grid">${cards}</div>`;
    }
    root.innerHTML = `<div class="bar"><div class="pills">${regBtns}</div></div>
      <form id="gh-form" class="srow"><input id="gh-kw" value="${esc(S.keyword)}" placeholder="搜索作品…"><button type="submit" class="em-btn em-btn-pri">搜</button></form>${main}`;
    root.querySelectorAll('[data-reg]').forEach(b => b.onclick = () => { S.region = b.dataset.reg; fetchWorks(true); });
    root.querySelector('#gh-form').onsubmit = (ev) => { ev.preventDefault(); S.keyword = (root.querySelector('#gh-kw').value || '').trim(); fetchWorks(true); };
    root.querySelectorAll('[data-wid]').forEach(c => c.onclick = () => openDetail(c.dataset.wid));
    const bk = root.querySelector('#gh-back'); if (bk) bk.onclick = () => { S.detail = null; renderDrawer(); };
    if (S.detail) {
      const cur = S.detail.imgs[S.selectedImgIdx] || S.detail.imgs[0];
      const imp = root.querySelector('#gh-imp'); if (imp && cur) imp.onclick = () => importImageToCanvas(cur.url, S.detail.wi.name);
      const sv = root.querySelector('#gh-save'); if (sv && cur) sv.onclick = () => saveImagePng(cur.url, S.detail.wi.name);
      const wb = root.querySelector('#gh-web'); if (wb) wb.onclick = () => window.open(`${(REGIONS[S.region] || REGIONS.us).web}/projectDetail?works_id=${encodeURIComponent(S.detail.wi.works_id)}`, '_blank', 'noopener');
    }
  }

  function renderActiveViews() {
    if (isHomePage() && S.homeMode !== 'native') renderHomeGrid();
    if (S.open) renderDrawer();
  }

  function buildPanel() {
    if (H.panel) return;
    const p = window.EMUI && EMUI.createPanel({
      id: PLUGIN_ID, title: '跨区全球社区', badge: 'US·EU', width: 400,
      onClose: () => { S.open = false; },
    });
    if (!p) return;
    H.panel = p; H.shadow = p.shadow;
    p.body.innerHTML = `<style>
      .bar{display:flex;justify-content:space-between;margin-bottom:6px}
      .pills{display:flex;gap:4px}
      .pill{height:24px;padding:0 9px;border-radius:999px;border:1px solid #d0d5dd;background:#fff;font-size:11px;cursor:pointer}
      .pill.on{background:#111827;border-color:#111827;color:#fff;font-weight:600}
      .srow{display:flex;gap:5px;margin-bottom:7px}
      .srow input{flex:1;height:26px;padding:0 8px;border-radius:7px;border:1px solid #d0d5dd;font-size:11.5px}
      .grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;max-height:360px;overflow:auto}
      .card{border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;cursor:pointer;background:#fff}
      .c-img{aspect-ratio:1/1;background:#f3f4f6;overflow:hidden}
      .c-img img{width:100%;height:100%;object-fit:cover;display:block}
      .c-name{font-size:11px;font-weight:600;padding:4px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .hero{border-radius:8px;overflow:hidden;background:#f3f4f6;max-height:220px;display:flex;align-items:center;justify-content:center}
      .hero img{max-width:100%;max-height:220px;object-fit:contain}
      .msg{padding:26px 10px;text-align:center;color:#6b7280}.msg.err{color:#dc2626}
    </style><div id="gh-root"></div>`;
  }

  function open() {
    if (!H.started) return;
    if (isHomePage()) {
      mountHomeInline();
      switchHomeMode(S.homeMode === 'native' ? 'us' : S.homeMode);
      toast('已在首页「探索为你推荐的项目」切换至全球社区');
      return;
    }
    buildPanel();
    if (!H.panel) return;
    H.panel.open();
    S.open = H.panel.isOpen();
    if (!S.items.length && !S.loading) fetchWorks(true);
    else renderDrawer();
  }
  function close() { H.panel?.close(); S.open = false; }
  function toggle() { if (S.open) close(); else open(); }

  function onKey(ev) {
    if (EM.hotkeys && typeof EM.hotkeys.register === 'function') return;
    if (ev.altKey && ev.shiftKey && (ev.code === 'KeyG' || ev.key === 'G' || ev.key === 'g')) {
      ev.preventDefault();
      toggle();
    }
  }

  function start() {
    if (H.started) return;
    H.started = true;
    if (EM.hotkeys && typeof EM.hotkeys.register === 'function') {
      EM.hotkeys.register({
        id: 'global-hub-toggle',
        label: '跨区全球社区面板',
        labelEn: 'Global Hub Drawer',
        pluginId: PLUGIN_ID,
        defaultCombo: 'Alt+Shift+G',
        run: () => { if (H.started) toggle(); },
      });
    } else {
      window.addEventListener('keydown', onKey, true);
    }
    if (isHomePage()) {
      mountHomeInline();
      H.homeTimer = setInterval(mountHomeInline, 1400);
    } else {
      mountEditorLenticularBtn();
      H.sideTimer = setInterval(mountEditorLenticularBtn, 1600);
    }
  }

  function stop() {
    H.started = false;
    window.removeEventListener('keydown', onKey, true);
    if (H.homeTimer) { clearInterval(H.homeTimer); H.homeTimer = 0; }
    if (H.sideTimer) { clearInterval(H.sideTimer); H.sideTimer = 0; }
    if (H.homeSection) setNativeHomeChildrenHidden(H.homeSection, false);
    if (H.homeBar) { H.homeBar.remove(); H.homeBar = null; }
    if (H.homeWrap) { H.homeWrap.remove(); H.homeWrap = null; }
    if (H.homeModal) { H.homeModal.remove(); H.homeModal = null; }
    if (H.lentCard) { H.lentCard.remove(); H.lentCard = null; }
    if (H.lentSideBtn) { H.lentSideBtn.remove(); H.lentSideBtn = null; }
    if (H.lentOverlay) { H.lentOverlay.remove(); H.lentOverlay = null; }
    const st = document.getElementById(HOME_STYLE_ID);
    if (st) st.remove();
    H.panel?.destroy();
    H.panel = H.shadow = null;
    S.open = false;
    S.homeMode = 'native';
  }

  window.__EM_GHUB = { version: VERSION, state: S, regions: REGIONS, open, close, toggle, openLenticularLab, closeLenticularLab, switchHomeMode, fetchWorks, openDetail, importImageToCanvas, saveImagePng, start, stop };

  EM.register({
    id: PLUGIN_ID,
    name: '全球社区与光栅',
    desc: '首页切换美/欧区公开作品，并内嵌官方光栅卡工坊一键导入画布',
    defaultOn: true,
    actionLabel: '浏览',
    open,
    start,
    stop,
  });
})();
