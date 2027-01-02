/*!
 * eufyMake CraftKit Web Companion (Zero-Install · 100% Client-Side)
 * Works offline on macOS / Windows / Linux / iPad via file:// or GitHub Pages.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const toastEl = $('ck-toast');
  let toastTimer = 0;
  function toast(msg, ms = 2200) {
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('on'), ms);
  }

  /* ---- Minimal Zero-Dependency PNG pHYs DPI Injector + Store ZIP Writer ---- */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function injectPngDpi(pngBytes, dpi) {
    if (!pngBytes || pngBytes.length < 33 || !dpi) return pngBytes;
    const ppm = Math.round((dpi / 25.4) * 1000);
    const chunk = new Uint8Array(21);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, 9);
    chunk.set([0x70, 0x48, 0x59, 0x73], 4); // 'pHYs'
    dv.setUint32(8, ppm);
    dv.setUint32(12, ppm);
    chunk[16] = 1; // meters
    dv.setUint32(17, crc32(chunk.subarray(4, 17)));

    // R05: 扫描已有 PNG chunk，剔除旧 pHYs 块后紧跟 IHDR 插入新 pHYs（符合 W3C PNG-3 规范，不产生重复块）
    const srcDv = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
    const parts = [pngBytes.subarray(0, 8)];
    let pos = 8;
    let inserted = false;
    while (pos + 12 <= pngBytes.length) {
      const len = srcDv.getUint32(pos);
      const end = pos + 12 + len;
      if (end > pngBytes.length) break;
      const type = String.fromCharCode(pngBytes[pos + 4], pngBytes[pos + 5], pngBytes[pos + 6], pngBytes[pos + 7]);
      if (type !== 'pHYs') {
        parts.push(pngBytes.subarray(pos, end));
        if (type === 'IHDR' && !inserted) {
          parts.push(chunk);
          inserted = true;
        }
      }
      pos = end;
      if (type === 'IEND') break;
    }
    if (!inserted) return pngBytes;
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }
  async function canvasToPngBlob(cv, dpi = 0) {
    const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
    if (!dpi || !blob) return blob;
    const raw = new Uint8Array(await blob.arrayBuffer());
    return new Blob([injectPngDpi(raw, dpi)], { type: 'image/png' });
  }
  function buildZipBlob(entries) {
    // entries: [{ name: string, data: Uint8Array }]
    const enc = new TextEncoder();
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const e of entries) {
      const nameB = enc.encode(e.name);
      const data = e.data;
      const crc = crc32(data);
      const lh = new Uint8Array(30 + nameB.length);
      const ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);
      ldv.setUint16(6, 0x0800, true); // UTF-8
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, data.length, true);
      ldv.setUint32(22, data.length, true);
      ldv.setUint16(26, nameB.length, true);
      lh.set(nameB, 30);
      locals.push(lh, data);

      const ch = new Uint8Array(46 + nameB.length);
      const cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, 0x0800, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, data.length, true);
      cdv.setUint32(24, data.length, true);
      cdv.setUint16(28, nameB.length, true);
      cdv.setUint32(42, offset, true);
      ch.set(nameB, 46);
      centrals.push(ch);
      offset += lh.length + data.length;
    }
    const cdSize = centrals.reduce((s, a) => s + a.length, 0);
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(8, entries.length, true);
    edv.setUint16(10, entries.length, true);
    edv.setUint32(12, cdSize, true);
    edv.setUint32(16, offset, true);
    return new Blob([...locals, ...centrals, eocd], { type: 'application/zip' });
  }
  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  function loadImageFile(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('图片解码失败')); };
      img.src = url;
    });
  }
  function wireDrop(el, onFiles) {
    ['dragenter', 'dragover'].forEach((t) => el.addEventListener(t, (e) => { e.preventDefault(); el.classList.add('hot'); }));
    ['dragleave', 'drop'].forEach((t) => el.addEventListener(t, (e) => { e.preventDefault(); el.classList.remove('hot'); }));
    el.addEventListener('drop', (e) => { if (e.dataTransfer?.files?.length) onFiles(e.dataTransfer.files); });
  }

  /* ---- Top Navigation, Backdrop & Language ---- */
  document.querySelectorAll('.ck-tab').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.ck-tab').forEach((b) => b.classList.toggle('on', b === btn));
      document.querySelectorAll('.ck-pane').forEach((p) => p.classList.toggle('on', p.id === 'pane-' + btn.dataset.tab));
    };
  });
  let curBg = 'checker';
  function applyBackdrop(bg) {
    curBg = bg;
    document.querySelectorAll('.ck-bg-swatches .sw').forEach((b) => b.classList.toggle('on', b.dataset.bg === bg));
    ['trim-wrap', 'er-wrap', 'bl-wrap', 'psd-grid'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.classList.remove('bg-checker', 'bg-white', 'bg-dark', 'bg-black', 'bg-green', 'bg-peach');
      el.classList.add('bg-' + bg);
    });
  }
  document.querySelectorAll('.ck-bg-swatches .sw').forEach((b) => { b.onclick = () => applyBackdrop(b.dataset.bg); });

  let lang = 'zh';
  const I18N = {
    en: {
      sub: 'Zero-install · 100% browser-local (no upload) · macOS / Windows / iPad',
      t_trim: 'Trim & Dust', t_eraser: 'Magic Eraser', t_bleed: 'Bleed & DPI',
      t_psd: 'PSD Layers', t_relief: 'Relief 3D'
    },
    zh: {
      sub: '零安装 · 100% 浏览器本地计算不上传图片 · 支持 macOS / Windows / iPad',
      t_trim: '去杂裁边', t_eraser: '魔术抠底', t_bleed: '微出血 & DPI',
      t_psd: 'PSD 分层拆图', t_relief: '高度图精修'
    }
  };
  $('btn-lang').onclick = () => {
    lang = lang === 'zh' ? 'en' : 'zh';
    $('btn-lang').textContent = lang === 'zh' ? 'EN' : '中文';
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.dataset.i18n;
      if (I18N[lang][k]) el.textContent = I18N[lang][k];
    });
  };

  /* =====================================================================
   * 1. TRIM & DUST CLEANER
   * ===================================================================== */
  const trimState = { items: [], idx: -1, thr: 14, pad: 0 };

  function analyzeTrim(imgData, thr) {
    const { width: w, height: h, data: d } = imgData;
    const total = w * h;
    const mask = new Uint8Array(total);
    let ghostAlpha = false;
    for (let i = 0; i < total; i++) {
      const a = d[i * 4 + 3];
      if (a >= thr) mask[i] = 1;
      else if (a > 0) ghostAlpha = true;
    }
    // Connected components to separate tiny dust islands (< 0.02% of area and < 28px)
    const visited = new Uint8Array(total);
    const dustMask = new Uint8Array(total);
    const maxDust = Math.max(8, Math.min(28, Math.round(total * 0.00018)));
    const q = new Int32Array(total);
    let dustCount = 0;
    const comps = [];
    for (let i = 0; i < total; i++) {
      if (!mask[i] || visited[i]) continue;
      let head = 0, tail = 0;
      q[tail++] = i; visited[i] = 1;
      let minX = w, minY = h, maxX = -1, maxY = -1;
      while (head < tail) {
        const p = q[head++];
        const x = p % w, y = (p / w) | 0;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (x > 0 && mask[p - 1] && !visited[p - 1]) { visited[p - 1] = 1; q[tail++] = p - 1; }
        if (x + 1 < w && mask[p + 1] && !visited[p + 1]) { visited[p + 1] = 1; q[tail++] = p + 1; }
        if (y > 0 && mask[p - w] && !visited[p - w]) { visited[p - w] = 1; q[tail++] = p - w; }
        if (y + 1 < h && mask[p + w] && !visited[p + w]) { visited[p + w] = 1; q[tail++] = p + w; }
      }
      comps.push({ size: tail, minX, minY, maxX, maxY, pixels: q.slice(0, tail) });
    }
    let maxComp = 0;
    for (const c of comps) if (c.size > maxComp) maxComp = c.size;
    let bx0 = w, by0 = h, bx1 = -1, by1 = -1;
    let rx0 = w, ry0 = h, rx1 = -1, ry1 = -1;
    for (const c of comps) {
      if (c.minX < rx0) rx0 = c.minX; if (c.minY < ry0) ry0 = c.minY;
      if (c.maxX > rx1) rx1 = c.maxX; if (c.maxY > ry1) ry1 = c.maxY;
      const isDust = comps.length > 1 && c.size <= maxDust && c.size < maxComp * 0.05;
      if (isDust) {
        dustCount++;
        for (let k = 0; k < c.pixels.length; k++) dustMask[c.pixels[k]] = 1;
      } else {
        if (c.minX < bx0) bx0 = c.minX; if (c.minY < by0) by0 = c.minY;
        if (c.maxX > bx1) bx1 = c.maxX; if (c.maxY > by1) by1 = c.maxY;
      }
    }
    if (bx1 < bx0) { bx0 = 0; by0 = 0; bx1 = w - 1; by1 = h - 1; }
    if (rx1 < rx0) { rx0 = 0; ry0 = 0; rx1 = w - 1; ry1 = h - 1; }
    return {
      w, h, dustCount, ghostAlpha, dustMask,
      cleanBox: { x: bx0, y: by0, w: bx1 - bx0 + 1, h: by1 - by0 + 1 },
      rawBox: { x: rx0, y: ry0, w: rx1 - rx0 + 1, h: ry1 - ry0 + 1 }
    };
  }

  function renderTrimCanvas(item, action = null) {
    const cv = $('trim-cv');
    const ctx = cv.getContext('2d');
    const srcCv = document.createElement('canvas');
    srcCv.width = item.img.naturalWidth; srcCv.height = item.img.naturalHeight;
    const sctx = srcCv.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(item.img, 0, 0);
    const idata = sctx.getImageData(0, 0, srcCv.width, srcCv.height);
    const info = analyzeTrim(idata, trimState.thr);
    item.info = info;

    if (action) {
      if (action === 'both' || action === 'dust') {
        const d = idata.data;
        for (let i = 0; i < info.dustMask.length; i++) {
          if (info.dustMask[i] || d[i * 4 + 3] < trimState.thr) d[i * 4 + 3] = 0;
        }
        sctx.putImageData(idata, 0, 0);
      }
      const box = (action === 'both') ? info.cleanBox : (action === 'crop' ? info.rawBox : { x: 0, y: 0, w: info.w, h: info.h });
      const pad = (action === 'dust') ? 0 : trimState.pad;
      const outCv = document.createElement('canvas');
      outCv.width = box.w + pad * 2;
      outCv.height = box.h + pad * 2;
      outCv.getContext('2d').drawImage(srcCv, box.x, box.y, box.w, box.h, pad, pad, box.w, box.h);
      item.resultCv = outCv;
    }

    const showCv = item.resultCv || srcCv;
    cv.width = showCv.width; cv.height = showCv.height;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(showCv, 0, 0);
    if (!item.resultCv) {
      const b = info.cleanBox;
      ctx.save();
      ctx.strokeStyle = '#ef4444'; ctx.lineWidth = Math.max(2, Math.round(cv.width / 320));
      ctx.setLineDash([8, 6]); ctx.strokeRect(1, 1, cv.width - 2, cv.height - 2);
      ctx.strokeStyle = '#16a34a'; ctx.setLineDash([]);
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.restore();
    }
    $('trim-empty').hidden = true;
    const savedPct = Math.max(0, Math.round((1 - (info.cleanBox.w * info.cleanBox.h) / (info.w * info.h)) * 100));
    $('trim-stat').textContent = item.resultCv
      ? `✓ 处理完成：${item.resultCv.width}×${item.resultCv.height} px（原 ${info.w}×${info.h}）`
      : `原图 ${info.w}×${info.h} → 实边 ${info.cleanBox.w}×${info.cleanBox.h}（省空边 ${savedPct}% · 杂点 ${info.dustCount} 处）`;
  }

  function renderTrimList() {
    const box = $('trim-list');
    box.innerHTML = '';
    trimState.items.forEach((it, i) => {
      const row = document.createElement('div');
      row.className = 'ck-list-item' + (i === trimState.idx ? ' on' : '');
      // R06: 文件名使用 textContent 安全渲染，杜绝 HTML 模板插值
      const nameSpan = document.createElement('span');
      nameSpan.textContent = String(it.name || '');
      const okSpan = document.createElement('span');
      okSpan.textContent = it.resultCv ? '✓' : '';
      row.appendChild(nameSpan);
      row.appendChild(okSpan);
      row.onclick = () => { trimState.idx = i; renderTrimList(); renderTrimCanvas(it); };
      box.appendChild(row);
    });
    const has = trimState.items.length > 0;
    $('trim-go-both').disabled = $('trim-go-crop').disabled = $('trim-go-dust').disabled = $('trim-dl-one').disabled = !has;
    $('trim-dl-zip').hidden = trimState.items.length < 2;
  }

  async function addTrimFiles(fileList) {
    for (const f of fileList) {
      if (!f.type.startsWith('image/')) continue;
      try {
        const img = await loadImageFile(f);
        trimState.items.push({ name: f.name, img, resultCv: null, info: null });
      } catch {}
    }
    if (trimState.items.length) {
      trimState.idx = trimState.items.length - 1;
      renderTrimList();
      renderTrimCanvas(trimState.items[trimState.idx]);
    }
  }
  wireDrop($('trim-drop'), addTrimFiles);
  wireDrop($('trim-wrap'), addTrimFiles);
  $('trim-file').onchange = (e) => { addTrimFiles(e.target.files); e.target.value = ''; };
  $('trim-thr').oninput = (e) => {
    trimState.thr = +e.target.value; $('trim-thr-v').textContent = e.target.value;
    if (trimState.idx >= 0) { trimState.items[trimState.idx].resultCv = null; renderTrimCanvas(trimState.items[trimState.idx]); }
  };
  document.querySelectorAll('[data-tpad]').forEach((b) => {
    b.onclick = () => {
      trimState.pad = +b.dataset.tpad;
      document.querySelectorAll('[data-tpad]').forEach((x) => x.classList.toggle('on', x === b));
    };
  });
  function applyTrimAction(act) {
    if (!trimState.items.length) return;
    for (const it of trimState.items) renderTrimCanvas(it, act);
    renderTrimCanvas(trimState.items[trimState.idx]);
    renderTrimList();
    toast(trimState.items.length > 1 ? `已批量处理 ${trimState.items.length} 张图片` : '处理完成，可点击下载 PNG');
  }
  $('trim-go-both').onclick = () => applyTrimAction('both');
  $('trim-go-crop').onclick = () => applyTrimAction('crop');
  $('trim-go-dust').onclick = () => applyTrimAction('dust');
  $('trim-dl-one').onclick = async () => {
    const it = trimState.items[trimState.idx];
    if (!it) return;
    if (!it.resultCv) renderTrimCanvas(it, 'both');
    const dpi = +$('trim-dpi').value || 300;
    const blob = await canvasToPngBlob(it.resultCv, dpi);
    triggerDownload(blob, it.name.replace(/\.[^.]+$/, '') + '_clean.png');
  };
  $('trim-dl-zip').onclick = async () => {
    const dpi = +$('trim-dpi').value || 300;
    const entries = [];
    for (const it of trimState.items) {
      if (!it.resultCv) renderTrimCanvas(it, 'both');
      const blob = await canvasToPngBlob(it.resultCv, dpi);
      entries.push({ name: it.name.replace(/\.[^.]+$/, '') + '_clean.png', data: new Uint8Array(await blob.arrayBuffer()) });
    }
    triggerDownload(buildZipBlob(entries), 'craftkit_clean_images.zip');
    toast(`已打包导出 ${entries.length} 张 PNG`);
  };

  /* =====================================================================
   * 2. MAGIC ERASER (with PS-style Edge Decontamination)
   * ===================================================================== */
  const erState = { name: '', orig: null, undo: [], zoom: 1 };
  const erCv = $('er-cv');
  const erCtx = erCv.getContext('2d', { willReadFrequently: true });

  function boxBlurMask(src, w, h, radius) {
    const r = radius | 0;
    if (r <= 0) return src;
    const tmp = new Float32Array(w * h);
    const out = new Uint8ClampedArray(w * h);
    const win = r * 2 + 1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / win;
        sum -= src[row + Math.min(w - 1, Math.max(0, x - r))];
        sum += src[row + Math.min(w - 1, Math.max(0, x + r + 1))];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = sum / win;
        sum -= tmp[Math.min(h - 1, Math.max(0, y - r)) * w + x];
        sum += tmp[Math.min(h - 1, Math.max(0, y + r + 1)) * w + x];
      }
    }
    return out;
  }

  function decontaminateImageData(data, w, h, opts = {}) {
    const strength = Math.max(0, Math.min(1, opts.strength == null ? 0.7 : +opts.strength));
    if (strength <= 0.001 || w < 2 || h < 2) return { fixed: 0 };
    const N = w * h;
    const bg = opts.bgSeed || null;
    const erasedMask = opts.erasedMask || null;
    const maxDist = Math.max(4, Math.min(16, (opts.radius | 0) || 6));
    const hasBg = !!(bg && bg.length >= 3);
    const br = hasBg ? bg[0] : 0, bgc = hasBg ? bg[1] : 0, bb = hasBg ? bg[2] : 0;

    const status = new Uint8Array(N);
    let hasTarget = false;
    for (let i = 0; i < N; i++) {
      const a = data[(i << 2) + 3];
      if (a === 0) status[i] = 0;
      else if (a < 250 || (erasedMask && erasedMask[i])) { status[i] = 1; hasTarget = true; }
      else status[i] = 3;
    }

    if (hasBg) {
      const rimList = [];
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const i = row + x;
          if (status[i] !== 3) continue;
          if ((x > 0 && status[i - 1] <= 1) || (x + 1 < w && status[i + 1] <= 1) ||
              (y > 0 && status[i - w] <= 1) || (y + 1 < h && status[i + w] <= 1)) {
            status[i] = 2;
            rimList.push(i);
          }
        }
      }
      for (const i of rimList) {
        const x = i % w, y = (i / w) | 0;
        let sr = 0, sg = 0, sb = 0, sc = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= h) continue;
          const rb = yy * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx; if (xx < 0 || xx >= w) continue;
            const ni = rb + xx;
            if (status[ni] === 3) {
              const np = ni << 2;
              sr += data[np]; sg += data[np + 1]; sb += data[np + 2]; sc++;
            }
          }
        }
        if (!sc) { status[i] = 3; continue; }
        const fr = sr / sc, fg = sg / sc, fb = sb / sc;
        const dr = br - fr, dg = bgc - fg, db = bb - fb;
        const d2 = dr * dr + dg * dg + db * db;
        if (d2 < 400) { status[i] = 3; continue; }
        const p = i << 2;
        const cr = data[p] - fr, cg = data[p + 1] - fg, cb = data[p + 2] - fb;
        const t = (cr * dr + cg * dg + cb * db) / d2;
        if (t > 0.14 && t < 0.99) {
          const er = cr - t * dr, eg = cg - t * dg, eb = cb - t * db;
          if (er * er + eg * eg + eb * eb <= Math.max(784, 0.09 * d2)) {
            status[i] = 5; hasTarget = true; continue;
          }
        }
        status[i] = 3;
      }
    }

    if (!hasTarget) return { fixed: 0 };

    const fgR = new Uint8Array(N), fgG = new Uint8Array(N), fgB = new Uint8Array(N);
    let frontier = [];
    let seedCount = 0;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        if (status[i] !== 3) continue;
        const p = i << 2;
        fgR[i] = data[p]; fgG[i] = data[p + 1]; fgB[i] = data[p + 2];
        seedCount++;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= h) continue;
          const rb = yy * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx; if (xx < 0 || xx >= w) continue;
            const ni = rb + xx;
            if (status[ni] === 1) { status[ni] = 6; frontier.push(ni); }
            else if (status[ni] === 5) { status[ni] = 7; frontier.push(ni); }
          }
        }
      }
    }

    if (!seedCount) {
      const weak = [];
      for (let i = 0; i < N; i++) {
        if (status[i] === 1 && data[(i << 2) + 3] >= 180 && !(erasedMask && erasedMask[i])) {
          const p = i << 2;
          fgR[i] = data[p]; fgG[i] = data[p + 1]; fgB[i] = data[p + 2];
          status[i] = 3; weak.push(i);
        }
      }
      for (const i of weak) {
        const x = i % w, y = (i / w) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= h) continue;
          const rb = yy * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx; if (xx < 0 || xx >= w) continue;
            const ni = rb + xx;
            if (status[ni] === 1) { status[ni] = 6; frontier.push(ni); }
          }
        }
      }
    }

    const targets = [];
    for (let step = 1; step <= maxDist && frontier.length; step++) {
      const flen = frontier.length;
      const batchR = new Uint8Array(flen), batchG = new Uint8Array(flen), batchB = new Uint8Array(flen);
      const nextFrontier = [];
      for (let fi = 0; fi < flen; fi++) {
        const i = frontier[fi];
        const x = i % w, y = (i / w) | 0;
        let wr = 0, wg = 0, wb = 0, wsum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= h) continue;
          const rb = yy * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx; if (xx < 0 || xx >= w) continue;
            const ni = rb + xx;
            const st = status[ni];
            if (st === 3 || st === 4 || st === 8) {
              const wt = (dx === 0 || dy === 0) ? 2 : 1;
              wr += fgR[ni] * wt; wg += fgG[ni] * wt; wb += fgB[ni] * wt; wsum += wt;
            }
          }
        }
        if (wsum > 0) {
          batchR[fi] = Math.round(wr / wsum);
          batchG[fi] = Math.round(wg / wsum);
          batchB[fi] = Math.round(wb / wsum);
        } else {
          const p = i << 2;
          batchR[fi] = data[p]; batchG[fi] = data[p + 1]; batchB[fi] = data[p + 2];
        }
      }
      for (let fi = 0; fi < flen; fi++) {
        const i = frontier[fi];
        fgR[i] = batchR[fi]; fgG[i] = batchG[fi]; fgB[i] = batchB[fi];
        status[i] = status[i] === 7 ? 8 : 4;
        targets.push(i);
        if (step < maxDist) {
          const x = i % w, y = (i / w) | 0;
          for (let dy = -1; dy <= 1; dy++) {
            const yy = y + dy; if (yy < 0 || yy >= h) continue;
            const rb = yy * w;
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const xx = x + dx; if (xx < 0 || xx >= w) continue;
              const ni = rb + xx;
              if (status[ni] === 1) { status[ni] = 6; nextFrontier.push(ni); }
              else if (status[ni] === 5) { status[ni] = 7; nextFrontier.push(ni); }
            }
          }
        }
      }
      frontier = nextFrontier;
    }

    let fixed = 0;
    for (const i of targets) {
      const p = i << 2;
      const a = data[p + 3];
      if (a === 0) continue;
      const r0 = data[p], g0 = data[p + 1], b0 = data[p + 2];
      const tr = fgR[i], tg = fgG[i], tb = fgB[i];
      let wMix = 0;
      if (erasedMask && erasedMask[i]) {
        wMix = Math.min(1, strength * 1.35);
      } else if (status[i] === 8 && hasBg) {
        const ddr = br - tr, ddg = bgc - tg, ddb = bb - tb;
        const dd2 = ddr * ddr + ddg * ddg + ddb * ddb;
        if (dd2 > 400) {
          const ccr = r0 - tr, ccg = g0 - tg, ccb = b0 - tb;
          const tt = (ccr * ddr + ccg * ddg + ccb * ddb) / dd2;
          const eer = ccr - tt * ddr, eeg = ccg - tt * ddg, eeb = ccb - tt * ddb;
          const rPerp = Math.sqrt((eer * eer + eeg * eeg + eeb * eeb) / dd2);
          const gate = Math.max(0, Math.min(1, (tt - 0.10) / 0.16)) *
            Math.max(0, Math.min(1, 1 - (rPerp - 0.16) / 0.30));
          wMix = strength * gate * 0.92;
        }
      } else if (hasBg) {
        const sdr = br - tr, sdg = bgc - tg, sdb = bb - tb;
        const sd2 = sdr * sdr + sdg * sdg + sdb * sdb;
        const wAlpha = Math.pow(1 - a / 255, 0.55);
        let gateSemi = 0, ttSemi = 0;
        if (sd2 > 256) {
          const scr = r0 - tr, scg = g0 - tg, scb = b0 - tb;
          ttSemi = (scr * sdr + scg * sdg + scb * sdb) / sd2;
          const ser = scr - ttSemi * sdr, seg = scg - ttSemi * sdg, seb = scb - ttSemi * sdb;
          const rPerpSemi = Math.sqrt((ser * ser + seg * seg + seb * seb) / sd2);
          gateSemi = Math.max(0, Math.min(1, (ttSemi - 0.04) / 0.14)) *
            Math.max(0, Math.min(1, 1 - (rPerpSemi - 0.18) / 0.38));
        }
        wMix = strength * Math.min(1, Math.max(gateSemi, wAlpha * (ttSemi > 0.02 ? 0.95 : 0.45)));
      } else {
        wMix = strength * Math.min(1, Math.pow(1 - a / 255, 0.45) * 1.15);
      }
      if (wMix > 0.005) {
        const nr = Math.round(r0 + (tr - r0) * wMix);
        const ng = Math.round(g0 + (tg - g0) * wMix);
        const nb = Math.round(b0 + (tb - b0) * wMix);
        if (nr !== r0 || ng !== g0 || nb !== b0) {
          data[p] = nr; data[p + 1] = ng; data[p + 2] = nb;
          fixed++;
        }
      }
    }
    return { fixed };
  }

  async function loadEraserFile(files) {
    const f = files && files[0];
    if (!f) return;
    const img = await loadImageFile(f);
    erState.name = f.name;
    erState.undo = [];
    erState.zoom = 1;
    erCv.width = img.naturalWidth; erCv.height = img.naturalHeight;
    erCv.style.transform = '';
    erCtx.clearRect(0, 0, erCv.width, erCv.height);
    erCtx.drawImage(img, 0, 0);
    erState.orig = erCtx.getImageData(0, 0, erCv.width, erCv.height);
    $('er-empty').hidden = true;
    $('er-dl').disabled = $('er-reset').disabled = $('er-decontam-now').disabled = false;
    updateErUndo();
  }
  function updateErUndo() {
    $('er-undo').disabled = erState.undo.length === 0;
    $('er-undo').textContent = `撤销 (${erState.undo.length})`;
  }
  function syncErDecontamUi() {
    const on = $('er-decontam').checked;
    $('er-decontam-amt').disabled = !on;
    $('er-decontam-row').style.opacity = on ? '' : '0.5';
  }
  wireDrop($('er-drop'), loadEraserFile);
  wireDrop($('er-wrap'), loadEraserFile);
  $('er-file').onchange = (e) => { loadEraserFile(e.target.files); e.target.value = ''; };
  $('er-tol').oninput = (e) => { $('er-tol-v').textContent = e.target.value; };
  $('er-feather').oninput = (e) => { $('er-feather-v').textContent = e.target.value + 'px'; };
  $('er-decontam').onchange = syncErDecontamUi;
  $('er-decontam-amt').oninput = (e) => { $('er-decontam-v').textContent = e.target.value + '%'; };
  $('er-fit').onclick = () => { erState.zoom = 1; erCv.style.transform = ''; };
  $('er-wrap').addEventListener('wheel', (e) => {
    if (!erState.orig) return;
    e.preventDefault();
    erState.zoom = Math.max(0.3, Math.min(8, erState.zoom * (e.deltaY < 0 ? 1.15 : 0.87)));
    erCv.style.transform = `scale(${erState.zoom.toFixed(2)})`;
  }, { passive: false });

  erCv.addEventListener('click', (ev) => {
    if (!erState.orig) return;
    const r = erCv.getBoundingClientRect();
    const sx = Math.floor((ev.clientX - r.left) * (erCv.width / r.width));
    const sy = Math.floor((ev.clientY - r.top) * (erCv.height / r.height));
    if (sx < 0 || sy < 0 || sx >= erCv.width || sy >= erCv.height) return;
    const imgData = erCtx.getImageData(0, 0, erCv.width, erCv.height);
    const { width: w, height: h, data: d } = imgData;
    const idx0 = (sy * w + sx) * 4;
    if (d[idx0 + 3] < 8) return;
    erState.undo.push(new ImageData(new Uint8ClampedArray(d), w, h));
    if (erState.undo.length > 20) erState.undo.shift();

    const tr = d[idx0], tg = d[idx0 + 1], tb = d[idx0 + 2];
    const tol = +$('er-tol').value;
    const tol2 = tol * tol * 3;
    const contig = $('er-contig').checked;
    const feather = +$('er-feather').value;
    const wantDecontam = $('er-decontam').checked;
    const decontamAmt = +$('er-decontam-amt').value;
    const hit = new Uint8Array(w * h);

    if (contig) {
      const q = new Int32Array(w * h);
      let head = 0, tail = 0;
      const p0 = sy * w + sx;
      hit[p0] = 1; q[tail++] = p0;
      while (head < tail) {
        const p = q[head++];
        const x = p % w, y = (p / w) | 0;
        const nb = [x > 0 ? p - 1 : -1, x + 1 < w ? p + 1 : -1, y > 0 ? p - w : -1, y + 1 < h ? p + w : -1];
        for (const np of nb) {
          if (np < 0 || hit[np]) continue;
          const k = np * 4;
          if (d[k + 3] < 8) continue;
          const dr = d[k] - tr, dg = d[k + 1] - tg, db = d[k + 2] - tb;
          if (dr * dr + dg * dg + db * db <= tol2) { hit[np] = 1; q[tail++] = np; }
        }
      }
    } else {
      for (let p = 0; p < w * h; p++) {
        const k = p * 4;
        if (d[k + 3] < 8) continue;
        const dr = d[k] - tr, dg = d[k + 1] - tg, db = d[k + 2] - tb;
        if (dr * dr + dg * dg + db * db <= tol2) hit[p] = 1;
      }
    }
    let erased = 0;
    const alphaMask = new Uint8ClampedArray(w * h);
    for (let p = 0; p < w * h; p++) {
      if (hit[p]) { alphaMask[p] = 255; erased++; }
    }
    const softMask = feather > 0 ? boxBlurMask(alphaMask, w, h, feather) : alphaMask;
    for (let p = 0; p < w * h; p++) {
      const m = softMask[p];
      if (m > 0) d[p * 4 + 3] = Math.round(d[p * 4 + 3] * (1 - m / 255));
    }
    let fixed = 0;
    if (wantDecontam && decontamAmt > 0 && erased > 0) {
      fixed = decontaminateImageData(d, w, h, {
        strength: decontamAmt / 100,
        bgSeed: [tr, tg, tb],
        erasedMask: hit,
        radius: Math.max(4, feather * 2 + 4),
      }).fixed;
    }
    erCtx.putImageData(imgData, 0, 0);
    updateErUndo();
    toast(fixed > 0
      ? `已抠除 ${erased.toLocaleString()} 像素 · 已净化 ${fixed.toLocaleString()} 边缘像素`
      : `已抠除 ${erased.toLocaleString()} 像素`);
  });
  $('er-decontam-now').onclick = () => {
    if (!erState.orig) return;
    const amt = +$('er-decontam-amt').value;
    if (amt <= 0) { toast('请先将净化强度调至大于 0%'); return; }
    const imgData = erCtx.getImageData(0, 0, erCv.width, erCv.height);
    const snap = new ImageData(new Uint8ClampedArray(imgData.data), imgData.width, imgData.height);
    const feather = +$('er-feather').value;
    const res = decontaminateImageData(imgData.data, imgData.width, imgData.height, {
      strength: amt / 100,
      radius: Math.max(5, feather * 2 + 4),
    });
    if (!res.fixed) {
      toast('未检测到可净化的半透明边缘（请先抠除背景或载入透明 PNG）');
      return;
    }
    erState.undo.push(snap);
    if (erState.undo.length > 20) erState.undo.shift();
    erCtx.putImageData(imgData, 0, 0);
    updateErUndo();
    toast(`已净化边缘溢色（优化 ${res.fixed.toLocaleString()} 像素）`);
  };
  $('er-undo').onclick = () => {
    const prev = erState.undo.pop();
    if (prev) { erCtx.putImageData(prev, 0, 0); updateErUndo(); }
  };
  $('er-reset').onclick = () => {
    if (!erState.orig) return;
    erCtx.putImageData(erState.orig, 0, 0);
    erState.undo = []; updateErUndo();
  };
  $('er-dl').onclick = async () => {
    const blob = await canvasToPngBlob(erCv, 300);
    triggerDownload(blob, (erState.name || 'image').replace(/\.[^.]+$/, '') + '_cutout.png');
  };

  /* =====================================================================
   * 3. MICRO-BLEED & EXACT DPI PREP
   * ===================================================================== */
  const blState = { img: null, name: '', bleedMm: 0.2, ratio: 1 };
  const MAX_WEB_EXPORT_SIDE = 8192;
  function computeBleedExportSpec(wMm, hMm, bMm, reqDpi) {
    // F36: 保持真实物理尺寸（不再把 1mm+0.2mm 强行夹成 2mm），并确保任意极端长宽比均严守 8192px 上限
    const safeW = Math.max(0.5, Number(wMm) || 1);
    const safeH = Math.max(0.5, Number(hMm) || 1);
    const outW = Math.max(0.5, safeW + 2 * bMm);
    const outH = Math.max(0.5, safeH + 2 * bMm);
    const rawPxW = (outW / 25.4) * reqDpi;
    const rawPxH = (outH / 25.4) * reqDpi;
    const maxRaw = Math.max(rawPxW, rawPxH);
    let effDpi = reqDpi;
    let clamped = false;
    if (maxRaw > MAX_WEB_EXPORT_SIDE) {
      effDpi = Math.floor(reqDpi * (MAX_WEB_EXPORT_SIDE / maxRaw));
      clamped = true;
    }
    const unfeasible = effDpi < 10;
    const useDpi = Math.max(10, effDpi);
    const pxW = Math.min(MAX_WEB_EXPORT_SIDE, Math.max(4, Math.round((outW / 25.4) * useDpi)));
    const pxH = Math.min(MAX_WEB_EXPORT_SIDE, Math.max(4, Math.round((outH / 25.4) * useDpi)));
    return { outW, outH, effDpi: useDpi, reqDpi, pxW, pxH, clamped, unfeasible };
  }
  function renderBleedPreview() {
    if (!blState.img) return;
    const wMm = Math.max(1, parseFloat($('bl-w').value) || 60);
    const hMm = Math.max(1, parseFloat($('bl-h').value) || 60);
    const bMm = blState.bleedMm;
    const dpi = +$('bl-dpi').value || 600;
    const spec = computeBleedExportSpec(wMm, hMm, bMm, dpi);
    const { outW, outH, effDpi, pxW, pxH, clamped, unfeasible } = spec;

    // Draw clean preview at max 900px
    const sc = Math.min(1, 860 / Math.max(pxW, pxH));
    const pw = Math.max(40, Math.round(pxW * sc));
    const ph = Math.max(40, Math.round(pxH * sc));
    const cv = $('bl-cv');
    cv.width = pw; cv.height = ph;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, pw, ph);
    drawBleedImage(ctx, blState.img, pw, ph, bMm / outW, bMm / outH, $('bl-mode').value);

    // Draw physical cut/trim guide line
    const gx = Math.round((bMm / outW) * pw);
    const gy = Math.round((bMm / outH) * ph);
    ctx.save();
    ctx.strokeStyle = '#16a34a';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    if (bMm >= 0) ctx.strokeRect(gx, gy, pw - gx * 2, ph - gy * 2);
    else ctx.strokeRect(1, 1, pw - 2, ph - 2);
    ctx.restore();

    if (unfeasible) {
      $('bl-stat').textContent = `⚠ 尺寸过大（含出血 ${outW.toFixed(1)}×${outH.toFixed(1)}mm）：在 8192px 上限内无法维持 ≥10 DPI 精确物理尺寸，请缩小尺寸后导出`;
      $('bl-empty').hidden = true;
      $('bl-dl').disabled = true;
      return;
    }
    const clampNote = clamped ? `（超 8192px 上限，等比降至 ${effDpi} DPI 以保持精确毫米尺寸）` : '';
    $('bl-stat').textContent = `成品 ${wMm.toFixed(1)}×${hMm.toFixed(1)}mm · 含微出血 ${outW.toFixed(2)}×${outH.toFixed(2)}mm · 输出 ${pxW}×${pxH}px (${effDpi} DPI)${clampNote}`;
    $('bl-empty').hidden = true;
    $('bl-dl').disabled = false;
  }
  function drawBleedImage(ctx, img, W, H, fx, fy, mode) {
    if (mode === 'extend' && fx > 0 && fy > 0) {
      const ix = Math.round(W * fx), iy = Math.round(H * fy);
      const iw = Math.max(1, W - ix * 2), ih = Math.max(1, H - iy * 2);
      // Draw edge-clamped strips then crisp artwork in center
      ctx.drawImage(img, 0, 0, img.naturalWidth, 1, ix, 0, iw, iy);
      ctx.drawImage(img, 0, img.naturalHeight - 1, img.naturalWidth, 1, ix, iy + ih, iw, H - iy - ih);
      ctx.drawImage(img, 0, 0, 1, img.naturalHeight, 0, iy, ix, ih);
      ctx.drawImage(img, img.naturalWidth - 1, 0, 1, img.naturalHeight, ix + iw, iy, W - ix - iw, ih);
      ctx.drawImage(img, 0, 0, 1, 1, 0, 0, ix, iy);
      ctx.drawImage(img, img.naturalWidth - 1, 0, 1, 1, ix + iw, 0, W - ix - iw, iy);
      ctx.drawImage(img, 0, img.naturalHeight - 1, 1, 1, 0, iy + ih, ix, H - iy - ih);
      ctx.drawImage(img, img.naturalWidth - 1, img.naturalHeight - 1, 1, 1, ix + iw, iy + ih, W - ix - iw, H - iy - ih);
      ctx.drawImage(img, ix, iy, iw, ih);
    } else {
      ctx.drawImage(img, 0, 0, W, H);
    }
  }
  async function loadBleedFile(files) {
    const f = files && files[0];
    if (!f) return;
    blState.img = await loadImageFile(f);
    blState.name = f.name;
    blState.ratio = blState.img.naturalWidth / Math.max(1, blState.img.naturalHeight);
    const w = parseFloat($('bl-w').value) || 60;
    $('bl-h').value = (w / blState.ratio).toFixed(1);
    renderBleedPreview();
  }
  wireDrop($('bl-drop'), loadBleedFile);
  wireDrop($('bl-wrap'), loadBleedFile);
  $('bl-file').onchange = (e) => { loadBleedFile(e.target.files); e.target.value = ''; };
  $('bl-w').oninput = () => {
    if ($('bl-lock').checked && blState.img) $('bl-h').value = ((parseFloat($('bl-w').value) || 1) / blState.ratio).toFixed(1);
    renderBleedPreview();
  };
  $('bl-h').oninput = () => {
    if ($('bl-lock').checked && blState.img) $('bl-w').value = ((parseFloat($('bl-h').value) || 1) * blState.ratio).toFixed(1);
    renderBleedPreview();
  };
  $('bl-dpi').onchange = renderBleedPreview;
  $('bl-mode').onchange = renderBleedPreview;
  document.querySelectorAll('[data-bmm]').forEach((b) => {
    b.onclick = () => {
      blState.bleedMm = parseFloat(b.dataset.bmm);
      document.querySelectorAll('[data-bmm]').forEach((x) => x.classList.toggle('on', x === b));
      renderBleedPreview();
    };
  });
  $('bl-dl').onclick = async () => {
    if (!blState.img) return;
    const wMm = Math.max(1, parseFloat($('bl-w').value) || 60);
    const hMm = Math.max(1, parseFloat($('bl-h').value) || 60);
    const bMm = blState.bleedMm;
    const reqDpi = +$('bl-dpi').value || 600;
    const spec = computeBleedExportSpec(wMm, hMm, bMm, reqDpi);
    if (spec.unfeasible) {
      return toast('当前物理尺寸过大（超出浏览器 8192px 导出极限），请缩小尺寸后再导出');
    }
    const { outW, outH, effDpi, pxW, pxH, clamped } = spec;
    const outCv = document.createElement('canvas');
    outCv.width = pxW; outCv.height = pxH;
    const ctx = outCv.getContext('2d');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    drawBleedImage(ctx, blState.img, pxW, pxH, bMm / outW, bMm / outH, $('bl-mode').value);
    const blob = await canvasToPngBlob(outCv, effDpi);
    triggerDownload(blob, blState.name.replace(/\.[^.]+$/, '') + `_${outW.toFixed(1)}x${outH.toFixed(1)}mm_${effDpi}dpi.png`);
    toast(clamped ? `已按 ${effDpi} DPI 等比导出，精确保持 ${outW.toFixed(1)}×${outH.toFixed(1)}mm 物理尺寸` : '已导出带物理 DPI 信息的微出血 PNG');
  };

  /* =====================================================================
   * 4. OFFLINE PSD LAYER EXTRACTOR (Reuses CraftKit ag-psd + FX Worker!)
   * ===================================================================== */
  const psdState = { doc: null, layers: [] };
  async function parsePsdFile(files) {
    const f = files && files[0];
    if (!f) return;
    if (!window.__CRAFTKIT_PSD_WORKER__) return toast('离线 PSD 引擎未加载');
    $('psd-stat').textContent = `正在解析 ${f.name}…`;
    $('psd-grid').innerHTML = '';
    psdState.layers = [];
    $('psd-dl-zip').disabled = true;

    const buf = await f.arrayBuffer();
    const wUrl = URL.createObjectURL(new Blob([window.__CRAFTKIT_PSD_WORKER__], { type: 'application/javascript' }));
    const wk = new Worker(wUrl);
    let pending = null;
    wk.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.type === 'ready' && pending?.onReady) pending.onReady(m);
      else if (m.type === 'layer' && pending?.onLayer) pending.onLayer(m);
      else if (m.type === 'done' && pending?.onDone) pending.onDone(m);
      else if (m.type === 'error' && pending?.onErr) pending.onErr(m);
    };
    try {
      const ready = await new Promise((res, rej) => {
        pending = { onReady: res, onErr: (m) => rej(new Error(m.message || 'PSD 解析失败')) };
        wk.postMessage({
          type: 'parse', buffer: buf,
          options: { includeHidden: $('psd-hidden').checked, renderEffects: $('psd-fx').checked, maxLayers: 160 }
        }, [buf]);
      });
      psdState.doc = { name: f.name.replace(/\.[^.]+$/, ''), width: ready.width, height: ready.height, dpi: ready.dpi || 300 };
      $('psd-stat').textContent = `${ready.width}×${ready.height}px (${ready.dpi || 300} DPI) · 提取中 (${ready.importable} 层)…`;

      for (;;) {
        const msg = await new Promise((res, rej) => {
          pending = { onLayer: res, onDone: (m) => res({ __done: m }), onErr: (m) => rej(new Error(m.message || '图层提取失败')) };
          wk.postMessage({ type: 'pull' });
        });
        if (msg.__done) break;
        const blob = new Blob([msg.png], { type: 'image/png' });
        const url = URL.createObjectURL(blob);
        const rec = { ...msg, blob, url, checked: true };
        psdState.layers.push(rec);
        appendPsdCard(rec, psdState.layers.length);
      }
      $('psd-stat').textContent = `✓ 完成：${psdState.doc.width}×${psdState.doc.height}px · 共 ${psdState.layers.length} 个独立图层`;
      $('psd-dl-zip').disabled = psdState.layers.length === 0;
    } catch (err) {
      $('psd-stat').textContent = '解析失败：' + err.message;
      toast('PSD 解析失败：' + err.message, 3200);
    } finally {
      wk.terminate();
      URL.revokeObjectURL(wUrl);
    }
  }
  async function exportOnePsdLayer(rec) {
    const dpi = psdState.doc?.dpi || 300;
    if ($('psd-align').value === 'tight') {
      const raw = new Uint8Array(await rec.blob.arrayBuffer());
      return new Blob([injectPngDpi(raw, dpi)], { type: 'image/png' });
    }
    const img = await new Promise((res, rej) => {
      const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = rec.url;
    });
    const cv = document.createElement('canvas');
    cv.width = psdState.doc.width; cv.height = psdState.doc.height;
    const ctx = cv.getContext('2d');
    ctx.globalAlpha = typeof rec.opacity === 'number' ? rec.opacity : 1;
    ctx.drawImage(img, rec.left || 0, rec.top || 0, rec.width || img.naturalWidth, rec.height || img.naturalHeight);
    return canvasToPngBlob(cv, dpi);
  }
  function appendPsdCard(rec, num) {
    const card = document.createElement('div');
    card.className = 'psd-card';
    const safeNm = (rec.name || ('layer_' + num)).replace(/[\\/:*?"<>|]+/g, '_');
    card.innerHTML = `<div class="psd-thumb bg-checker"><img src="${rec.url}" alt="" /></div>
      <label class="psd-meta"><input type="checkbox" checked /><span>${String(num).padStart(2, '0')} · ${safeNm}</span></label>
      <div class="psd-sub">${rec.width}×${rec.height}px · (${Math.round(rec.left || 0)}, ${Math.round(rec.top || 0)})</div>
      <button type="button" class="ck-btn" style="height:26px;font-size:11px">下载 PNG</button>`;
    card.querySelector('input').onchange = (e) => { rec.checked = e.target.checked; };
    card.querySelector('button').onclick = async () => {
      const blob = await exportOnePsdLayer(rec);
      triggerDownload(blob, `${String(num).padStart(2, '0')}_${safeNm}.png`);
    };
    $('psd-grid').appendChild(card);
  }
  wireDrop($('psd-drop'), parsePsdFile);
  wireDrop($('psd-grid'), parsePsdFile);
  $('psd-file').onchange = (e) => { parsePsdFile(e.target.files); e.target.value = ''; };
  $('psd-dl-zip').onclick = async () => {
    const chosen = psdState.layers.filter((l) => l.checked);
    if (!chosen.length) return toast('请至少勾选一个图层');
    toast('正在打包图层 PNG…');
    const entries = [];
    for (let i = 0; i < chosen.length; i++) {
      const rec = chosen[i];
      const safeNm = (rec.name || ('layer_' + (i + 1))).replace(/[\\/:*?"<>|]+/g, '_');
      const blob = await exportOnePsdLayer(rec);
      entries.push({ name: `${String(i + 1).padStart(2, '0')}_${safeNm}.png`, data: new Uint8Array(await blob.arrayBuffer()) });
    }
    triggerDownload(buildZipBlob(entries), `${psdState.doc?.name || 'psd'}_layers.zip`);
    toast(`已打包导出 ${entries.length} 个图层 (.zip)`);
  };

  /* =====================================================================
   * 5. RELIEF HEIGHTMAP STUDIO & REAL-TIME 3D SHADED PREVIEW
   * ===================================================================== */
  const rfState = { hImg: null, cImg: null, name: '', view: 'shaded', grayFloat: null, w: 0, h: 0 };

  function buildProcessedHeight() {
    if (!rfState.hImg) return null;
    const maxS = 900;
    const sc = Math.min(1, maxS / Math.max(rfState.hImg.naturalWidth, rfState.hImg.naturalHeight));
    const w = Math.max(16, Math.round(rfState.hImg.naturalWidth * sc));
    const h = Math.max(16, Math.round(rfState.hImg.naturalHeight * sc));
    const tmp = document.createElement('canvas');
    tmp.width = w; tmp.height = h;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(rfState.hImg, 0, 0, w, h);
    const d = tctx.getImageData(0, 0, w, h).data;
    const gamma = parseFloat($('rf-gamma').value) || 1.0;
    const inv = $('rf-inv').checked;
    let buf = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const lum = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
      const v = inv ? (1 - lum) : lum;
      buf[i] = Math.pow(Math.max(0, Math.min(1, v)), gamma);
    }
    // Separable smooth passes to eliminate 8-bit stair-stepping
    const passes = +$('rf-smooth').value || 0;
    let tmpBuf = new Float32Array(w * h);
    for (let p = 0; p < passes; p++) {
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const l = x > 0 ? buf[row + x - 1] : buf[row + x];
          const r = x + 1 < w ? buf[row + x + 1] : buf[row + x];
          tmpBuf[row + x] = 0.25 * l + 0.5 * buf[row + x] + 0.25 * r;
        }
      }
      for (let y = 0; y < h; y++) {
        const ym = Math.max(0, y - 1) * w, y0 = y * w, yp = Math.min(h - 1, y + 1) * w;
        for (let x = 0; x < w; x++) {
          buf[y0 + x] = 0.25 * tmpBuf[ym + x] + 0.5 * tmpBuf[y0 + x] + 0.25 * tmpBuf[yp + x];
        }
      }
    }
    rfState.w = w; rfState.h = h; rfState.grayFloat = buf;
    return buf;
  }

  function renderReliefPreview() {
    const buf = buildProcessedHeight();
    if (!buf) return;
    const { w, h } = rfState;
    const cv = $('rf-cv');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    const out = ctx.createImageData(w, h);
    const od = out.data;

    let cData = null;
    if (rfState.cImg && rfState.view === 'shaded') {
      const cCv = document.createElement('canvas');
      cCv.width = w; cCv.height = h;
      const cCtx = cCv.getContext('2d', { willReadFrequently: true });
      cCtx.drawImage(rfState.cImg, 0, 0, w, h);
      cData = cCtx.getImageData(0, 0, w, h).data;
    }

    const mm = parseFloat($('rf-mm').value) || 2.5;
    const zScale = mm * 10.5;
    const ang = ((parseFloat($('rf-light').value) || 135) * Math.PI) / 180;
    const lx = Math.cos(ang) * 0.72, ly = Math.sin(ang) * 0.72, lz = 0.69;

    for (let y = 0; y < h; y++) {
      const ym = Math.max(0, y - 1) * w, y0 = y * w, yp = Math.min(h - 1, y + 1) * w;
      for (let x = 0; x < w; x++) {
        const i = y0 + x, k = i * 4;
        const v = buf[i];
        if (rfState.view === 'gray') {
          const g = Math.round(v * 255);
          od[k] = od[k + 1] = od[k + 2] = g; od[k + 3] = 255;
        } else if (rfState.view === 'heat') {
          const r = Math.min(255, Math.round(Math.max(0, v * 2 - 0.5) * 255));
          const g = Math.min(255, Math.round((1 - Math.abs(v - 0.5) * 2) * 255));
          const b = Math.min(255, Math.round(Math.max(0, 1 - v * 2) * 255));
          od[k] = r; od[k + 1] = g; od[k + 2] = b; od[k + 3] = 255;
        } else {
          const xl = x > 0 ? x - 1 : x, xr = x + 1 < w ? x + 1 : x;
          const dx = (buf[y0 + xr] - buf[y0 + xl]) * zScale;
          const dy = (buf[yp + x] - buf[ym + x]) * zScale;
          const nx = -dx, ny = -dy, nz = 1;
          const invL = 1 / Math.hypot(nx, ny, nz);
          const diff = Math.max(0, (nx * lx + ny * ly + nz * lz) * invL);
          const shade = 0.34 + 0.66 * diff + 0.14 * Math.pow(diff, 14);
          if (cData) {
            od[k] = Math.min(255, Math.round(cData[k] * shade));
            od[k + 1] = Math.min(255, Math.round(cData[k + 1] * shade));
            od[k + 2] = Math.min(255, Math.round(cData[k + 2] * shade));
            od[k + 3] = cData[k + 3];
          } else {
            const g = Math.min(255, Math.round((175 + v * 65) * shade));
            od[k] = od[k + 1] = od[k + 2] = g; od[k + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(out, 0, 0);
    $('rf-empty').hidden = true;
    $('rf-dl').disabled = false;
  }

  async function loadReliefFile(files) {
    const f = files && files[0];
    if (!f) return;
    rfState.hImg = await loadImageFile(f);
    rfState.name = f.name;
    renderReliefPreview();
  }
  wireDrop($('rf-drop'), loadReliefFile);
  wireDrop($('rf-wrap'), loadReliefFile);
  $('rf-file').onchange = (e) => { loadReliefFile(e.target.files); e.target.value = ''; };
  $('rf-color').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    rfState.cImg = await loadImageFile(f);
    $('rf-clr-color').disabled = false;
    renderReliefPreview();
    e.target.value = '';
  };
  $('rf-clr-color').onclick = () => { rfState.cImg = null; $('rf-clr-color').disabled = true; renderReliefPreview(); };
  $('rf-mm').oninput = (e) => { $('rf-mm-v').textContent = (+e.target.value).toFixed(1) + 'mm'; renderReliefPreview(); };
  $('rf-smooth').oninput = (e) => { $('rf-smooth-v').textContent = e.target.value; renderReliefPreview(); };
  $('rf-gamma').oninput = (e) => { $('rf-gamma-v').textContent = (+e.target.value).toFixed(2); renderReliefPreview(); };
  $('rf-light').oninput = (e) => { $('rf-light-v').textContent = e.target.value + '°'; renderReliefPreview(); };
  $('rf-inv').onchange = renderReliefPreview;
  document.querySelectorAll('[data-rview]').forEach((b) => {
    b.onclick = () => {
      rfState.view = b.dataset.rview;
      document.querySelectorAll('[data-rview]').forEach((x) => x.classList.toggle('on', x === b));
      renderReliefPreview();
    };
  });
  $('rf-dl').onclick = async () => {
    if (!rfState.hImg) return;
    // Export at full original heightmap resolution with smooth & gamma applied
    const w = rfState.hImg.naturalWidth, h = rfState.hImg.naturalHeight;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(rfState.hImg, 0, 0);
    const idata = ctx.getImageData(0, 0, w, h);
    const d = idata.data;
    const gamma = parseFloat($('rf-gamma').value) || 1.0;
    const inv = $('rf-inv').checked;
    // R09: 保留原图 Alpha 透明通道并做蒙版归一化平滑，不把透明底板染成实心灰底
    const origA = new Uint8Array(w * h);
    let buf = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      origA[i] = d[i * 4 + 3];
      if (origA[i] === 0) { buf[i] = 0; continue; }
      const lum = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
      buf[i] = Math.pow(Math.max(0, Math.min(1, inv ? 1 - lum : lum)), gamma);
    }
    const passes = +$('rf-smooth').value || 0;
    const tmp = new Float32Array(w * h);
    for (let p = 0; p < passes; p++) {
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const i = row + x;
          if (origA[i] === 0) { tmp[i] = 0; continue; }
          const xl = x > 0 ? x - 1 : x, xr = x + 1 < w ? x + 1 : x;
          const wl = origA[row + xl] > 0 ? 0.25 : 0;
          const wr = origA[row + xr] > 0 ? 0.25 : 0;
          const wsum = 0.5 + wl + wr;
          tmp[i] = (wl * buf[row + xl] + 0.5 * buf[i] + wr * buf[row + xr]) / wsum;
        }
      }
      for (let y = 0; y < h; y++) {
        const ym = Math.max(0, y - 1) * w, y0 = y * w, yp = Math.min(h - 1, y + 1) * w;
        for (let x = 0; x < w; x++) {
          const i = y0 + x;
          if (origA[i] === 0) { buf[i] = 0; continue; }
          const wu = origA[ym + x] > 0 ? 0.25 : 0;
          const wd = origA[yp + x] > 0 ? 0.25 : 0;
          const wsum = 0.5 + wu + wd;
          buf[i] = (wu * tmp[ym + x] + 0.5 * tmp[i] + wd * tmp[yp + x]) / wsum;
        }
      }
    }
    for (let i = 0; i < w * h; i++) {
      if (origA[i] === 0) {
        d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = d[i * 4 + 3] = 0;
      } else {
        const g = Math.round(Math.max(0, Math.min(255, buf[i] * 255)));
        d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = g;
        d[i * 4 + 3] = origA[i];
      }
    }
    ctx.putImageData(idata, 0, 0);
    const blob = await canvasToPngBlob(cv, 300);
    triggerDownload(blob, (rfState.name || 'heightmap').replace(/\.[^.]+$/, '') + '_smooth.png');
    toast('已导出原分辨率平滑高度图 PNG');
  };
})();
