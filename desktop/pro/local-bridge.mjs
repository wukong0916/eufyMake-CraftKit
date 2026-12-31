#!/usr/bin/env node
/**
 * local-bridge.mjs — Standalone loopback HTTP bridge (127.0.0.1:17820) for CraftKit Pro Mode.
 * Connects Studio plugins (craft-forge, img-enhance, snap-align, magic-height, snapshot-vault,
 * global-hub) to your local NVIDIA GPU running vision-worker.py, and provides snapshot disk
 * persistence + live bundle hot-reload (/v1/plugins/reload).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callVision, getVisionProgress, stopWorker, visionQuickStatus } from './vision-bridge.mjs';
import { detectPhotoshop, handlePsdExport, handlePsdLayer, handlePhotoshopOpen, resetPsdJob } from './ps-bridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(HERE, '..');
const SPRITES_DIR = path.resolve(DESKTOP_DIR, 'runtime', 'assets', 'sprites');
const LIVE2D_DIR = path.resolve(DESKTOP_DIR, 'runtime', 'assets', 'live2d');
const TOKEN_FILE = path.join(DESKTOP_DIR, '.bridge-token');
const PORT = Number(process.env.CRAFTKIT_BRIDGE_PORT || process.env.EM_BRIDGE_PORT || 17820);
// F07 / P1-06: 256-bit 每会话随机令牌仅在 server.listen() 成功后原子落盘，避免重复启动覆盖运行中实例令牌
const ENV_TOKEN = (process.env.CRAFTKIT_BRIDGE_TOKEN || process.env.EM_BRIDGE_TOKEN || '').trim();
const BRIDGE_TOKEN = ENV_TOKEN || crypto.randomBytes(32).toString('hex');
let tokenPublished = false;
function publishTokenAtomic() {
  if (ENV_TOKEN) return;
  const tmpFile = `${TOKEN_FILE}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, BRIDGE_TOKEN + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, TOKEN_FILE);
  try { fs.chmodSync(TOKEN_FILE, 0o600); } catch {}
  tokenPublished = true;
}
function cleanupToken() {
  if (!tokenPublished || ENV_TOKEN) return;
  try {
    if (fs.existsSync(TOKEN_FILE) && fs.readFileSync(TOKEN_FILE, 'utf8').trim() === BRIDGE_TOKEN) {
      fs.unlinkSync(TOKEN_FILE);
    }
  } catch {}
  tokenPublished = false;
}
process.on('exit', cleanupToken);
process.on('SIGINT', () => { cleanupToken(); process.exit(0); });
process.on('SIGTERM', () => { cleanupToken(); process.exit(0); });
const ALLOWED_REMOTE_HOSTS = ['eufymake.com', 'eufymake.com.cn', 'mkitreal.com', 'ankermake.com'];
const MAX_BODY = 180 * 1024 * 1024;
const SNAP_DIR = path.join(HERE, 'snapshots');
const SNAP_INDEX = path.join(SNAP_DIR, '_index.json');
const SNAP_LAST = path.join(SNAP_DIR, '_last.json');
const MAX_SNAPS = 3;

function isAllowedLoopbackHost(hostHdr) {
  // P1-06: 缺失 Host 一律拒绝，并严格解析 IPv4 / localhost / IPv6 [::1]:port
  if (!hostHdr) return false;
  const h = String(hostHdr).trim().toLowerCase();
  if (/^\[::1\](?::\d{1,5})?$/.test(h)) return true;
  if (/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(h)) return true;
  return false;
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return true;
    // 远端官方域名仅放行 https:，且禁止 *.localhost 绕过
    return u.protocol === 'https:' && ALLOWED_REMOTE_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  } catch { return false; }
}

function hasValidToken(req) {
  const got = String(req.headers['x-em-token'] || req.headers['x-craftkit-token'] || '').trim();
  if (!got || got.length !== BRIDGE_TOKEN.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(got, 'utf8'), Buffer.from(BRIDGE_TOKEN, 'utf8'));
  } catch { return false; }
}

function isAuthorized(req, pathname) {
  if (hasValidToken(req)) return true;
  // 仅放行只读静态素材（供 <img>/<script> 无需自定义头加载）与极简 /health 探活
  if (req.method === 'GET' && (pathname === '/health' || pathname.startsWith('/v1/assets/sprites/') || pathname.startsWith('/v1/assets/live2d/'))) {
    return true;
  }
  return false;
}

function sendJson(res, status, obj, origin) {
  const hdrs = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origin && isAllowedOrigin(origin)) {
    hdrs['Access-Control-Allow-Origin'] = origin;
    hdrs['Vary'] = 'Origin';
  }
  res.writeHead(status, hdrs);
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    req.on('data', (c) => {
      len += c.length;
      if (len > MAX_BODY) { req.destroy(); reject(new Error('Payload too large')); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

/* ---- Snapshot Vault disk storage (mirrors IndexedDB schema; P1-08 atomic index writes) ---- */
function ensureSnapDir() { fs.mkdirSync(SNAP_DIR, { recursive: true }); }
function writeJsonAtomic(filePath, obj) {
  ensureSnapDir();
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}
function readSnapIndex() {
  try {
    const arr = JSON.parse(fs.readFileSync(SNAP_INDEX, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function writeSnapIndex(list) {
  writeJsonAtomic(SNAP_INDEX, list);
}
function readSnapLastMeta() {
  try {
    const rec = JSON.parse(fs.readFileSync(SNAP_LAST, 'utf8'));
    return rec && rec.meta ? rec.meta : null;
  } catch { return null; }
}
function safeSnapId(id) {
  const clean = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  // F29: 隔离内部保留索引文件名，仅允许合法快照 ID
  if (!clean || clean.length > 64 || clean.startsWith('_')) return '';
  return clean;
}
function extractHeightMm(photoInfo) {
  if (!photoInfo || typeof photoInfo !== 'object') return null;
  const raw = photoInfo.height;
  let h;
  if (typeof raw === 'number') h = raw;
  else if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s || !/^\d+(?:\.\d+)?$/.test(s)) return null;
    h = Number(s);
  } else return null;
  if (!Number.isFinite(h) || h < 0 || h > 250) return null;
  return Math.round(h * 100) / 100;
}

/* ---- Latest Downloads helper for Lenticular Lab 1-click import ---- */
function findLatestDownloadImage(sinceMs) {
  const dlDir = path.join(os.homedir(), 'Downloads');
  if (!fs.existsSync(dlDir)) return null;
  const exts = new Set(['.png', '.jpg', '.jpeg', '.webp']);
  let best = null;
  for (const name of fs.readdirSync(dlDir)) {
    const ext = path.extname(name).toLowerCase();
    if (!exts.has(ext)) continue;
    const full = path.join(dlDir, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile() || st.size <= 0 || st.size > 40 * 1024 * 1024) continue;
    if (sinceMs > 0 && st.mtimeMs < sinceMs - 2000) continue;
    if (!best || st.mtimeMs > best.mtimeMs) best = { full, name, ext, mtimeMs: st.mtimeMs, size: st.size };
  }
  if (!best) return null;
  const mime = best.ext === '.png' ? 'image/png' : (best.ext === '.webp' ? 'image/webp' : 'image/jpeg');
  const b64 = fs.readFileSync(best.full).toString('base64');
  return { name: best.name, size: best.size, mtimeMs: best.mtimeMs, dataUrl: `data:${mime};base64,${b64}` };
}

const VISION_MAP = {
  '/v1/vision/upscale': 'upscale',
  '/v1/vision/relief-gen': 'relief_gen',
  '/v1/vision/relief-solve': 'relief_solve',
  '/v1/vision/relief-sam-pick': 'relief_sam_pick',
  '/v1/vision/relief-varnish': 'relief_varnish',
  '/v1/vision/auto-align': 'auto_align',
  '/v1/vision/center-align': 'center_align',
  '/v1/vision/smart-edge': 'smart_edge',
  '/v1/vision/corner-snap': 'corner_snap',
  '/v1/vision/sam-segment': 'sam_segment',
  '/v1/vision/extract-lines': 'extract_lines',
  '/v1/vision/comfy-status': 'comfy_status',
};

const BASE_CAPABILITIES = [
  'plugins-reload', 'snapshots', 'downloads-latest', 'sprites', 'live2d',
  'vision-upscale', 'vision-relief-gen', 'vision-relief-solve', 'vision-relief-sam-pick',
  'vision-relief-varnish', 'vision-auto-align', 'vision-center-align', 'vision-smart-edge',
  'vision-corner-snap', 'vision-sam', 'vision-lines',
];

const server = http.createServer(async (req, res) => {
  // F07: 校验 Host 头防 DNS 重绑定 + 严格 Origin 白名单
  if (!isAllowedLoopbackHost(req.headers.host)) { res.writeHead(403); res.end('Forbidden host'); return; }
  const origin = req.headers.origin || '';
  if (!isAllowedOrigin(origin)) { res.writeHead(403); res.end('Forbidden origin'); return; }
  if (req.method === 'OPTIONS') {
    const optHdrs = {
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-EM-Token, X-CraftKit-Token, X-Psd-Name, X-Psd-Options',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '600',
    };
    if (origin) {
      optHdrs['Access-Control-Allow-Origin'] = origin;
      optHdrs['Vary'] = 'Origin';
    }
    res.writeHead(204, optHdrs);
    res.end();
    return;
  }

  const u = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const p = u.pathname;
  if (!isAuthorized(req, p)) return sendJson(res, 401, { ok: false, error: 'Unauthorized bridge token' }, origin);

  try {
    if (req.method === 'GET' && p === '/health') {
      if (!hasValidToken(req)) {
        return sendJson(res, 200, { ok: true, mode: 'pro-bridge', authRequired: true }, origin);
      }
      const vision = visionQuickStatus();
      const ps = detectPhotoshop();
      const capabilities = ps.available
        ? [...BASE_CAPABILITIES, 'psd-export', 'photoshop-open']
        : BASE_CAPABILITIES;
      return sendJson(res, 200, {
        ok: true,
        mode: 'pro-bridge',
        photoshop2026: ps.available,
        photoshop: { available: ps.available, version: ps.version, busy: ps.busy },
        busy: ps.busy,
        port: PORT,
        capabilities,
        vision,
      }, origin);
    }
    if (req.method === 'GET' && p === '/v1/vision/health') {
      const vision = visionQuickStatus();
      return sendJson(res, 200, { ...vision, ok: !!vision.ok, mode: 'pro-bridge' }, origin);
    }
    if (req.method === 'GET' && p === '/v1/vision/progress') {
      return sendJson(res, 200, { ok: true, progress: getVisionProgress(u.searchParams.get('jobId')) }, origin);
    }
    if (req.method === 'POST' && (p === '/v1/vision/abort' || p === '/v1/vision/release-vram')) {
      const body = await readJson(req).catch(() => ({}));
      const jobId = p === '/v1/vision/abort' && body && body.jobId ? String(body.jobId) : '';
      const info = stopWorker({ jobId, reason: p === '/v1/vision/release-vram' ? '主动释放显存' : '任务已取消' });
      return sendJson(res, 200, { ok: true, aborted: true, vramReleased: !jobId, ...info }, origin);
    }
    if (req.method === 'POST' && p === '/v1/plugins/reload') {
      // F08: 仅触发本地磁盘 bundle 重新构建并返回元信息，不再经由 HTTP 返回可执行源码供 eval 执行
      const buildFile = path.resolve(HERE, '../host/build-bundle.mjs');
      const mod = await import(pathToFileURL(buildFile).href + '?t=' + Date.now());
      const built = mod.build({ force: true });
      return sendJson(res, 200, { ok: true, version: built.version, bytes: built.bytes, delivery: 'cdp' }, origin);
    }
    if (req.method === 'GET' && p === '/v1/downloads/latest') {
      const since = Number(u.searchParams.get('since') || 0);
      const item = findLatestDownloadImage(since);
      if (!item) return sendJson(res, 200, { ok: true, found: false }, origin);
      return sendJson(res, 200, { ok: true, found: true, ...item }, origin);
    }

    /* ---- Snapshots API ---- */
    if (p === '/v1/snapshots/last') {
      if (req.method === 'GET') {
        try {
          const rec = JSON.parse(fs.readFileSync(SNAP_LAST, 'utf8'));
          if (rec && rec.photoInfo) {
            return sendJson(res, 200, { ok: true, hasLast: true, photoInfo: rec.photoInfo, rectIndex: rec.rectIndex ?? -1, meta: rec.meta }, origin);
          }
        } catch {}
        return sendJson(res, 200, { ok: true, hasLast: false }, origin);
      }
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !body.photoInfo || !body.photoInfo.plate_image) return sendJson(res, 400, { ok: false, error: 'Missing photoInfo' }, origin);
        ensureSnapDir();
        const meta = { savedAt: Date.now(), heightMm: extractHeightMm(body.photoInfo), rectIndex: typeof body.rectIndex === 'number' ? body.rectIndex : -1 };
        writeJsonAtomic(SNAP_LAST, { photoInfo: body.photoInfo, rectIndex: meta.rectIndex, meta });
        return sendJson(res, 200, { ok: true, meta }, origin);
      }
    }
    if (p === '/v1/snapshots') {
      if (req.method === 'GET') {
        return sendJson(res, 200, { ok: true, items: readSnapIndex(), lastMeta: readSnapLastMeta() }, origin);
      }
      if (req.method === 'POST') {
        const body = await readJson(req);
        if (!body || !body.photoInfo || !body.photoInfo.plate_image) return sendJson(res, 400, { ok: false, error: 'Missing photoInfo' }, origin);
        ensureSnapDir();
        const now = Date.now();
        const id = 'snap_' + now + '_' + Math.random().toString(36).slice(2, 6);
        const meta = {
          id,
          name: String(body.name || '').trim() || `快照 ${new Date(now).toLocaleTimeString('zh-CN', { hour12: false })}`,
          pinned: !!body.pinned,
          auto: !!body.auto,
          fp: typeof body.fp === 'string' ? body.fp.slice(0, 220) : '',
          savedAt: now,
          heightMm: extractHeightMm(body.photoInfo),
          rectIndex: typeof body.rectIndex === 'number' ? body.rectIndex : -1,
          thumbDataUrl: String(body.thumbDataUrl || ''),
        };
        const list = readSnapIndex();
        const toDropIds = [];
        if (list.length >= MAX_SNAPS) {
          const unpinned = list.filter((x) => x && !x.pinned).sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
          if (unpinned.length === 0) {
            if (body.auto) return sendJson(res, 200, { ok: true, skippedAllPinned: true }, origin);
            return sendJson(res, 409, { ok: false, error: '3 个快照槽位均已固定，请先取消固定或删除 1 张后再保存' }, origin);
          }
          const dropCnt = list.length - MAX_SNAPS + 1;
          for (const d of unpinned.slice(0, dropCnt)) {
            if (d && d.id) toDropIds.push(d.id);
          }
        }
        // F29 / P1-08: 服务端作为唯一淘汰权威；先原子写新快照与索引，再清理旧文件
        writeJsonAtomic(path.join(SNAP_DIR, `${id}.json`), { ...meta, photoInfo: body.photoInfo });
        const dropSet = new Set(toDropIds);
        const nextList = [meta, ...list.filter((x) => x && !dropSet.has(x.id))];
        writeSnapIndex(nextList);
        for (const rawId of toDropIds) {
          const dropId = safeSnapId(rawId);
          if (dropId) try { fs.unlinkSync(path.join(SNAP_DIR, `${dropId}.json`)); } catch {}
        }
        return sendJson(res, 200, { ok: true, id, meta }, origin);
      }
    }
    if (p.startsWith('/v1/snapshots/')) {
      const id = safeSnapId(decodeURIComponent(p.slice('/v1/snapshots/'.length)));
      if (!id) return sendJson(res, 400, { ok: false, error: 'Invalid snapshot id' }, origin);
      const listNow = readSnapIndex();
      const registered = listNow.some((x) => x && x.id === id);
      const file = path.join(SNAP_DIR, `${id}.json`);
      if (req.method === 'GET') {
        if (!registered || !fs.existsSync(file)) return sendJson(res, 404, { ok: false, error: 'Snapshot not found' }, origin);
        const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
        return sendJson(res, 200, { ok: true, photoInfo: rec.photoInfo, rectIndex: rec.rectIndex ?? -1, meta: rec }, origin);
      }
      if (req.method === 'PATCH') {
        const body = await readJson(req);
        const item = listNow.find((x) => x && x.id === id);
        if (!item) return sendJson(res, 404, { ok: false, error: 'Snapshot not found' }, origin);
        if (typeof body.name === 'string' && body.name.trim()) item.name = body.name.trim();
        if (typeof body.pinned === 'boolean') item.pinned = body.pinned;
        writeSnapIndex(listNow);
        if (fs.existsSync(file)) {
          try {
            const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
            rec.name = item.name; rec.pinned = item.pinned;
            writeJsonAtomic(file, rec);
          } catch {}
        }
        return sendJson(res, 200, { ok: true, meta: item }, origin);
      }
      if (req.method === 'DELETE') {
        if (!registered) return sendJson(res, 404, { ok: false, error: 'Snapshot not found' }, origin);
        const list = listNow.filter((x) => x && x.id !== id);
        writeSnapIndex(list);
        try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch {}
        return sendJson(res, 200, { ok: true, deleted: id }, origin);
      }
    }

    /* ---- Mascot Sprites static routes ---- */
    if (req.method === 'GET' && p === '/v1/assets/sprites/manifest') {
      const packs = {};
      if (fs.existsSync(SPRITES_DIR)) {
        for (const d of fs.readdirSync(SPRITES_DIR, { withFileTypes: true })) {
          if (!d.isDirectory() || !/^[a-z0-9_-]{1,24}$/i.test(d.name)) continue;
          const list = fs.readdirSync(path.join(SPRITES_DIR, d.name))
            .filter((f) => /^[a-z0-9._-]{1,48}\.(webp|png|jpg)$/i.test(f));
          if (list.length) packs[d.name] = list;
        }
      }
      const live2d = fs.existsSync(LIVE2D_DIR)
        ? fs.readdirSync(LIVE2D_DIR).filter((f) => /^[a-z0-9._-]{1,64}\.(js|iki|json)$/i.test(f))
        : [];
      return sendJson(res, 200, { ok: true, packs, live2d }, origin);
    }
    if (req.method === 'GET' && p.startsWith('/v1/assets/live2d/')) {
      const fname = p.slice('/v1/assets/live2d/'.length);
      if (!/^[a-z0-9._-]{1,64}\.(js|iki|json)$/i.test(fname)) {
        return sendJson(res, 400, { ok: false, error: 'Invalid live2d path' }, origin);
      }
      const fp = path.join(LIVE2D_DIR, fname);
      if (!fs.existsSync(fp)) return sendJson(res, 404, { ok: false, error: 'Live2D asset not found' }, origin);
      const data = fs.readFileSync(fp);
      const ext = path.extname(fname).toLowerCase();
      const mime = ext === '.js' ? 'application/javascript; charset=utf-8' : 'application/json; charset=utf-8';
      const hdrs = {
        'Content-Type': mime,
        'Content-Length': data.length,
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'public, max-age=60',
      };
      if (origin && isAllowedOrigin(origin)) { hdrs['Access-Control-Allow-Origin'] = origin; hdrs['Vary'] = 'Origin'; }
      res.writeHead(200, hdrs);
      res.end(data);
      return;
    }
    if (req.method === 'GET' && p.startsWith('/v1/assets/sprites/')) {
      const parts = p.slice('/v1/assets/sprites/'.length).split('/');
      if (parts.length !== 2 || !/^[a-z0-9_-]{1,24}$/i.test(parts[0]) || !/^[a-z0-9._-]{1,48}\.(webp|png|jpg)$/i.test(parts[1])) {
        return sendJson(res, 400, { ok: false, error: 'Invalid sprite path' }, origin);
      }
      const fp = path.join(SPRITES_DIR, parts[0], parts[1]);
      if (!fs.existsSync(fp)) return sendJson(res, 404, { ok: false, error: 'Sprite not found' }, origin);
      const data = fs.readFileSync(fp);
      const ext = path.extname(parts[1]).toLowerCase();
      const mime = ext === '.webp' ? 'image/webp' : ext === '.png' ? 'image/png' : 'image/jpeg';
      const hdrs = {
        'Content-Type': mime,
        'Content-Length': data.length,
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'public, max-age=60',
      };
      if (origin && isAllowedOrigin(origin)) { hdrs['Access-Control-Allow-Origin'] = origin; hdrs['Vary'] = 'Origin'; }
      res.writeHead(200, hdrs);
      res.end(data);
      return;
    }

    /* ---- Optional Multi-Version Photoshop Bridge routes ---- */
    if (req.method === 'POST' && p === '/v1/psd/export') {
      return await handlePsdExport(req, res, u, sendJson, origin);
    }
    if (req.method === 'GET' && p.startsWith('/v1/psd/jobs/')) {
      return await handlePsdLayer(res, p, sendJson, origin);
    }
    if (req.method === 'POST' && p === '/v1/psd/reset') {
      const r = resetPsdJob();
      if (r && r.activeRunning) {
        return sendJson(res, 409, { ok: false, error: 'Photoshop 正在执行未超时的导出任务，禁止强制重置锁', busy: true }, origin);
      }
      return sendJson(res, 200, { ok: true, reset: !!(r && r.reset) }, origin);
    }
    if (req.method === 'POST' && p === '/v1/open') {
      const body = await readJson(req);
      return await handlePhotoshopOpen(body, res, sendJson, origin);
    }

    /* ---- Vision GPU Worker routes ---- */
    if (req.method === 'POST' && VISION_MAP[p]) {
      const body = await readJson(req);
      const out = await callVision(VISION_MAP[p], body, { logger: console.log });
      return sendJson(res, 200, out, origin);
    }
    sendJson(res, 404, { ok: false, error: 'Not found: ' + p }, origin);
  } catch (e) {
    // B06: 透传结构化 cacheMiss 标记，让前端自动重提取重试逻辑可靠生效
    if (e && (e.cacheMiss || (e.payload && e.payload.cacheMiss))) {
      return sendJson(res, 200, { ok: false, cacheMiss: true, error: e.message || String(e) }, origin);
    }
    // F25: Python 引擎正常运行但算法明确拒识（ok:false），返回 HTTP 200 + rejected:true，防止前端误判引擎离线而降级 JS 覆盖拒识
    if (e && e.payload && typeof e.payload === 'object' && e.payload.ok === false) {
      return sendJson(res, 200, Object.assign({ ok: false, rejected: true }, e.payload), origin);
    }
    sendJson(res, 500, { ok: false, error: e.message || String(e) }, origin);
  }
});

server.on('error', (err) => {
  console.error(`[CraftKit Pro] Failed to bind http://127.0.0.1:${PORT}:`, err && err.message ? err.message : err);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  try {
    publishTokenAtomic();
  } catch (err) {
    console.error('[CraftKit Pro] Failed to write .bridge-token atomically:', err && err.message ? err.message : err);
    try { server.close(); } catch {}
    process.exit(1);
  }
  console.log(`[CraftKit Pro] Local Vision Bridge listening on http://127.0.0.1:${PORT}`);
  console.log('[CraftKit Pro] Token auth: enabled (atomic post-bind sync with CraftKit injector)');
  console.log('[CraftKit Pro] Status:', JSON.stringify(visionQuickStatus()));
});
