/**
 * ps-bridge.mjs — Optional multi-version Adobe Photoshop handoff & PSD layer exporter for CraftKit Pro.
 *
 * Cross-platform auto-detection:
 *   - Env override: CRAFTKIT_PHOTOSHOP_EXE / EM_EXTERNAL_EDITOR / EM_PS2026_EXE
 *   - Windows: scans C:/D:/E:\Program Files\Adobe\Adobe Photoshop *\Photoshop.exe (newest first)
 *   - macOS:   scans /Applications/Adobe Photoshop * / Adobe Photoshop *.app (newest first)
 *
 * Note: Because Adobe Photoshop versions (CC 2019–2026, portable/repack builds, macOS Automation
 * permissions) differ across machines, COM / AppleScript automation may not work on every installation.
 * When native PS export fails, psd-layers.js in "auto" mode automatically falls back to the built-in
 * offline JS engine (zero PS dependency).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JSX_FILE = path.join(HERE, 'psd-export.jsx');
const PSD_JOBS_DIR = path.join(HERE, 'psd-jobs');
const HANDOFF_DIR = path.join(HERE, 'ps-handoff');
const MAX_PSD_BODY = 512 * 1024 * 1024;
const PSD_TIMEOUT_MS = 240_000;
const MAX_KEPT_JOBS = 8;
const MAX_PIXELS = 120_000_000;
const JOB_ID = /^[a-zA-Z0-9_-]{4,64}$/;
const OWN_JOB_ID = /^job-\d{8}-\d{6}-[a-f0-9]{6}$/;
const PNG_FILE = /^[a-zA-Z0-9_.-]{1,128}\.png$/;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

let activePsdJob = null;
let cachedWinRegPaths = null;

function queryWinRegistryPhotoshop() {
  if (cachedWinRegPaths !== null) return cachedWinRegPaths;
  const out = [];
  if (process.platform !== 'win32') { cachedWinRegPaths = out; return out; }
  try {
    const raw = execFileSync('reg.exe', [
      'query', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Photoshop.exe', '/ve',
    ], { encoding: 'utf8', timeout: 2000, windowsHide: true });
    const m = /REG_(?:EXPAND_)?SZ\s+(.+)$/im.exec(raw);
    if (m && m[1]) out.push(m[1].trim());
  } catch {}
  try {
    const raw = execFileSync('reg.exe', [
      'query', 'HKLM\\SOFTWARE\\Adobe\\Photoshop', '/s', '/v', 'ApplicationPath',
    ], { encoding: 'utf8', timeout: 2000, windowsHide: true });
    for (const line of raw.split(/\r?\n/)) {
      const m = /ApplicationPath\s+REG_(?:EXPAND_)?SZ\s+(.+)$/i.exec(line);
      if (m && m[1]) out.push(path.win32.join(m[1].trim(), 'Photoshop.exe'));
    }
  } catch {}
  cachedWinRegPaths = out;
  return out;
}

export function detectPhotoshop() {
  const envPath = (
    process.env.CRAFTKIT_PHOTOSHOP_EXE ||
    process.env.EM_EXTERNAL_EDITOR ||
    process.env.EM_PS2026_EXE ||
    ''
  ).trim();
  const cands = [];
  if (envPath) cands.push(envPath);

  if (process.platform === 'win32') {
    cands.push(...queryWinRegistryPhotoshop());
    for (const drive of ['C:', 'D:', 'E:', 'F:']) {
      const adobeDir = path.win32.join(drive, 'Program Files', 'Adobe');
      try {
        if (fs.existsSync(adobeDir)) {
          const dirs = fs.readdirSync(adobeDir)
            .filter((n) => /^Adobe Photoshop/i.test(n))
            .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
          for (const d of dirs) cands.push(path.win32.join(adobeDir, d, 'Photoshop.exe'));
        }
      } catch {}
    }
  } else if (process.platform === 'darwin') {
    const appsDir = '/Applications';
    try {
      if (fs.existsSync(appsDir)) {
        const dirs = fs.readdirSync(appsDir)
          .filter((n) => /^Adobe Photoshop/i.test(n))
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        for (const d of dirs) {
          const full = path.join(appsDir, d);
          if (d.endsWith('.app')) {
            cands.push(full);
          } else {
            try {
              const inner = fs.readdirSync(full).find((x) => /^Adobe Photoshop.*\.app$/i.test(x));
              if (inner) cands.push(path.join(full, inner));
            } catch {}
          }
        }
      }
    } catch {}
  }

  const found = cands.find((p) => p && fs.existsSync(p)) || '';
  const verMatch = /Photoshop\s+((?:CC\s*)?\d{4}|CS\d+(?:\.\d+)?)/i.exec(found);
  return {
    available: Boolean(found && fs.existsSync(JSX_FILE)),
    exe: found,
    version: verMatch ? verMatch[1] : (found ? 'detected' : ''),
    busy: Boolean(currentPsdJob()),
    platform: process.platform,
  };
}

function psdError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function uriDecoded(v) {
  try { return decodeURIComponent(v); } catch { return v; }
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
}

function safeStem(name) {
  const clean = String(name || 'selection').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return clean || 'selection';
}

const PSD_TIMEOUT_COOLDOWN_MS = 90_000;
function currentPsdJob() {
  if (activePsdJob?.timedOut) {
    // B05: 超时任务在 manifest 出现或冷却 90s 后自动解除占用，避免永久锁死后续导入
    if (fs.existsSync(activePsdJob.manifestFile) || (Date.now() - (activePsdJob.timedOutAt || 0) > PSD_TIMEOUT_COOLDOWN_MS)) {
      activePsdJob = null;
    }
  }
  return activePsdJob;
}

export function resetPsdJob() {
  const cur = currentPsdJob();
  if (!cur) return { reset: false, activeRunning: false };
  // F20: 正在正常运行的 Photoshop 导出任务禁止直接 reset，避免破坏互斥锁导致任务重叠！
  if (!cur.timedOut) return { reset: false, activeRunning: true };
  activePsdJob = null;
  return { reset: true, activeRunning: false };
}

function parsePsdOptions(req, url) {
  let opts = {};
  if (req.headers['x-psd-options'] !== undefined) {
    const raw = req.headers['x-psd-options'];
    try { opts = JSON.parse(raw); } catch {
      try { opts = JSON.parse(uriDecoded(raw)); }
      catch { throw psdError(400, 'x-psd-options must be a JSON object'); }
    }
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw psdError(400, 'x-psd-options must be a JSON object');
  }
  const opt = (k, fb) => url.searchParams.get(k) ?? opts[k] ?? fb;
  const asBool = (x) => !['false', '0'].includes(String(x).toLowerCase());
  const groupMode = opt('groupMode', 'smart');
  if (groupMode !== 'smart' && groupMode !== 'split') throw psdError(400, 'groupMode must be smart or split');
  const rawName = String(opt('filename', uriDecoded(req.headers['x-psd-name'] || '')));
  return {
    originalFilename: path.basename(rawName.replace(/\\/g, '/')).slice(0, 255),
    includeHidden: asBool(opt('includeHidden', true)),
    groupMode,
    clipToCanvas: asBool(opt('clipToCanvas', true)),
  };
}

async function uploadPsd(req, inputFile) {
  const hash = createHash('sha256');
  const sig = Buffer.from('8BPS');
  const handle = await fsp.open(inputFile, 'wx');
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      for (let i = 0; size + i < sig.length && i < chunk.length; i++) {
        if (chunk[i] !== sig[size + i]) throw psdError(400, 'Invalid PSD/PSB header (expected 8BPS)');
      }
      size += chunk.length;
      if (size > MAX_PSD_BODY) throw psdError(413, 'PSD/PSB exceeds 512 MB limit');
      hash.update(chunk);
      await handle.writeFile(chunk);
    }
    if (size < sig.length) throw psdError(400, 'Empty or truncated PSD/PSB payload');
    return { size, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}

async function readManifest(file) {
  return JSON.parse((await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
}

async function findCachedPsd(cacheKey, currentId) {
  const jobs = await fsp.readdir(PSD_JOBS_DIR, { withFileTypes: true }).catch(() => []);
  for (const job of jobs.reverse()) {
    if (!job.isDirectory() || !JOB_ID.test(job.name) || job.name === currentId) continue;
    const dir = path.join(PSD_JOBS_DIR, job.name);
    const file = path.join(dir, 'manifest.json');
    const layers = path.join(dir, 'layers');
    try {
      if (!(await fsp.lstat(file)).isFile()) continue;
      const m = await readManifest(file);
      if (m?.ok !== true || m.cacheKey !== cacheKey || !Array.isArray(m.layers)) continue;
      if (!(await fsp.lstat(layers)).isDirectory()) continue;
      const valid = await Promise.all(m.layers.map(async (row) => {
        const name = row?.file;
        if (typeof name !== 'string' || !PNG_FILE.test(name) || name.includes('..')) return false;
        const stat = await fsp.lstat(path.join(layers, name));
        return stat.isFile() && stat.size > 0;
      }));
      if (valid.every(Boolean)) {
        const now = new Date();
        await fsp.utimes(file, now, now).catch(() => {});
        return { ...m, engine: m.engine || 'photoshop', jobId: job.name, cached: true };
      }
    } catch {}
  }
  return null;
}

function runPsdJsx(jobFile, psInfo) {
  if (!psInfo.available || !psInfo.exe) {
    throw psdError(503, '未检测到本机 Adobe Photoshop，请使用内置「离线 JS 引擎」导入 PSD，或设置 CRAFTKIT_PHOTOSHOP_EXE 环境变量');
  }
  const literal = (file) =>
    JSON.stringify(file.replace(/\\/g, '/')).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const boot = `var __EM_PSD_JOB_FILE__ = ${literal(jobFile)}; $.evalFile(new File(${literal(JSX_FILE)}));`;

  if (process.platform === 'win32') {
    const command =
      "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; " +
      "$app = New-Object -ComObject Photoshop.Application; $null = $app.DoJavaScript('" +
      boot.replace(/'/g, "''") + "', $null, 1)";
    const encoded = Buffer.from(command, 'utf16le').toString('base64');
    return new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (c) => { stderr = (stderr + c).slice(-4096); });
      const timer = setTimeout(() => {
        child.kill();
        reject(psdError(504, 'Photoshop 脚本导出超时（240 秒），请检查 Photoshop 是否有未关闭的弹窗'));
      }, PSD_TIMEOUT_MS);
      child.once('error', (err) => { clearTimeout(timer); reject(err); });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else {
          reject(psdError(502, `本机 Photoshop COM 自动化不可用（部分精简版/绿色版未注册 COM）：${stderr.trim().slice(0, 260)}`));
        }
      });
    });
  }

  if (process.platform === 'darwin') {
    const appName = psInfo.exe.endsWith('.app') ? psInfo.exe : 'Adobe Photoshop';
    const appleScript = `tell application ${JSON.stringify(appName)} to do javascript ${JSON.stringify(boot)}`;
    return new Promise((resolve, reject) => {
      const child = spawn('osascript', ['-e', appleScript], { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (c) => { stderr = (stderr + c).slice(-4096); });
      const timer = setTimeout(() => {
        child.kill();
        reject(psdError(504, 'Photoshop AppleScript 导出超时（240 秒）'));
      }, PSD_TIMEOUT_MS);
      child.once('error', (err) => { clearTimeout(timer); reject(err); });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else {
          reject(psdError(502, `macOS Photoshop 自动化调用失败（请在「隐私与安全性 -> 自动化」允许终端控制 Photoshop，或改用离线 JS 模式）：${stderr.trim().slice(0, 260)}`));
        }
      });
    });
  }

  throw psdError(501, '当前操作系统不支持原生 Photoshop 自动化桥接，请使用离线 JS 引擎');
}

async function prunePsdJobs() {
  const names = await fsp.readdir(PSD_JOBS_DIR, { withFileTypes: true }).catch(() => []);
  const completed = [];
  for (const row of names) {
    if (!row.isDirectory() || !OWN_JOB_ID.test(row.name) || row.name === activePsdJob?.id) continue;
    const dir = path.resolve(PSD_JOBS_DIR, row.name);
    const stat = await fsp.stat(path.join(dir, 'manifest.json')).catch(() => null);
    if (stat?.isFile()) completed.push({ dir, time: stat.mtimeMs });
  }
  completed.sort((a, b) => b.time - a.time);
  for (const row of completed.slice(MAX_KEPT_JOBS)) {
    await fsp.rm(row.dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function handlePsdExport(req, res, url, sendJson, origin) {
  const psInfo = detectPhotoshop();
  if (!psInfo.available) {
    return sendJson(res, 503, {
      ok: false,
      error: '本机未检测到兼容的 Adobe Photoshop，请直接使用内置「离线 JS 引擎」导入 PSD',
    }, origin);
  }
  if (currentPsdJob()) {
    res.setHeader('Connection', 'close');
    return sendJson(res, 409, { ok: false, error: 'Photoshop 正在处理另一个导出任务，请稍候重试', busy: true }, origin);
  }
  const id = 'job-' + timestamp() + '-' + randomBytes(3).toString('hex');
  const dir = path.resolve(PSD_JOBS_DIR, id);
  const manifestFile = path.join(dir, 'manifest.json');
  const state = activePsdJob = { id, manifestFile, timedOut: false, timedOutAt: 0 };
  let created = false;
  try {
    if (Number(req.headers['content-length']) > MAX_PSD_BODY) throw psdError(413, 'PSD/PSB 超过 512 MB 上限');
    if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/octet-stream') {
      throw psdError(415, 'Content-Type 必须是 application/octet-stream');
    }
    const opts = parsePsdOptions(req, url);
    const inputFile = path.join(dir, /\.psb$/i.test(opts.originalFilename) ? 'input.psb' : 'input.psd');
    const outputDir = path.join(dir, 'layers');
    await fsp.mkdir(PSD_JOBS_DIR, { recursive: true });
    await fsp.mkdir(dir);
    created = true;
    const { sha256 } = await uploadPsd(req, inputFile);
    const cacheKey = `${sha256}:h=${opts.includeHidden ? 1 : 0}:g=${opts.groupMode}:c=${opts.clipToCanvas ? 1 : 0}:v=2.2`;
    const cached = await findCachedPsd(cacheKey, id);
    if (cached) {
      await fsp.rm(dir, { recursive: true, force: true });
      created = false;
      return sendJson(res, 200, cached, origin);
    }
    await fsp.mkdir(outputDir);
    const jobFile = path.join(dir, 'job.json');
    const job = { jobId: id, inputFile, outputDir, manifestFile, ...opts, cacheKey };
    await fsp.writeFile(jobFile, JSON.stringify(job), { flag: 'wx' });
    await runPsdJsx(jobFile, psInfo);
    const manifest = await readManifest(manifestFile);
    if (manifest.ok !== true) throw new Error(manifest.error || 'Photoshop 导出失败');
    return sendJson(res, 200, { ...manifest, engine: 'photoshop', psVersion: psInfo.version, jobId: id }, origin);
  } catch (error) {
    state.timedOut = error.statusCode === 504;
    if (state.timedOut) state.timedOutAt = Date.now();
    if (!req.complete) res.setHeader('Connection', 'close');
    if (!res.destroyed) sendJson(res, error.statusCode || 500, { ok: false, error: error.message || String(error) }, origin);
  } finally {
    if (created && !state.timedOut && !fs.existsSync(manifestFile)) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    // F20: 仅当全局锁仍指向本任务实例时才释放，绝不误清后续任务的锁！
    if (!state.timedOut && activePsdJob === state) activePsdJob = null;
    if (created) void prunePsdJobs().catch(() => {});
  }
}

export async function handlePsdLayer(res, rawPath, sendJson, origin) {
  let parts;
  try { parts = rawPath.split('/').slice(4).map(decodeURIComponent); } catch { parts = []; }
  const [id, name] = parts;
  if (parts.length !== 2 || !JOB_ID.test(id) || !PNG_FILE.test(name) || name.includes('..')) {
    return sendJson(res, 400, { ok: false, error: '无效的图层路径' }, origin);
  }
  const root = path.resolve(PSD_JOBS_DIR);
  const file = path.resolve(root, id, 'layers', name);
  if (!file.startsWith(root + path.sep)) return sendJson(res, 403, { ok: false, error: '图层路径越界' }, origin);
  let handle;
  try {
    if (!samePath(await fsp.realpath(file), file)) throw new Error('redirected path');
    handle = await fsp.open(file, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('not a regular file');
    const hdrs = {
      'Content-Type': 'image/png',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (origin) { hdrs['Access-Control-Allow-Origin'] = origin; hdrs['Vary'] = 'Origin'; }
    res.writeHead(200, hdrs);
    const stream = handle.createReadStream();
    stream.once('error', () => res.destroy());
    res.once('close', () => stream.destroy());
    stream.pipe(res);
  } catch {
    await handle?.close().catch(() => {});
    if (!res.headersSent) return sendJson(res, 404, { ok: false, error: '未找到图层文件' }, origin);
    res.destroy();
  }
}

/* ---- Optional: open high-res PNG in local Photoshop (/v1/open) ---- */
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf);
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}
function preparePngWithDpi(dataUrl, dpi) {
  const prefix = 'data:image/png;base64,';
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) throw new Error('图像格式需要是 PNG base64');
  const buf = Buffer.from(dataUrl.slice(prefix.length), 'base64');
  if (buf.length < 45 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('PNG 签名无效');
  const targetDpi = Number(dpi) || 300;
  if (!Number.isFinite(targetDpi) || targetDpi < 72 || targetDpi > 1200) throw new Error('DPI 必须在 72–1200 之间');
  let offset = 8, width = 0, height = 0, sawHeader = false, sawEnd = false;
  const chunks = [];
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > buf.length) throw new Error('PNG 数据块越界');
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const chunk = buf.subarray(offset, end);
    if (!sawHeader) {
      if (type !== 'IHDR' || length !== 13) throw new Error('PNG 首块必须是 IHDR');
      width = buf.readUInt32BE(offset + 8);
      height = buf.readUInt32BE(offset + 12);
      if (!width || !height || width * height > MAX_PIXELS) throw new Error('PNG 尺寸异常');
      sawHeader = true;
      chunks.push(chunk);
      const ppm = Math.round(targetDpi / 0.0254);
      const phys = Buffer.alloc(9);
      phys.writeUInt32BE(ppm, 0); phys.writeUInt32BE(ppm, 4); phys[8] = 1;
      chunks.push(pngChunk('pHYs', phys));
    } else if (type !== 'pHYs') {
      chunks.push(chunk);
      if (type === 'IEND') { sawEnd = true; break; }
    }
    offset = end;
  }
  if (!sawHeader || !sawEnd) throw new Error('PNG 结构不完整');
  return { buffer: Buffer.concat([PNG_SIGNATURE, ...chunks]), width, height, dpi: targetDpi };
}

export async function handlePhotoshopOpen(body, res, sendJson, origin) {
  const psInfo = detectPhotoshop();
  if (!psInfo.available) {
    return sendJson(res, 503, { ok: false, error: '未检测到本机 Adobe Photoshop，请直接导出 PNG 或设置 CRAFTKIT_PHOTOSHOP_EXE' }, origin);
  }
  const prepared = preparePngWithDpi(body.dataUrl, body.dpi);
  await fsp.mkdir(HANDOFF_DIR, { recursive: true });
  const filename = `em-ps-${timestamp()}-${safeStem(body.name)}-${randomBytes(3).toString('hex')}.png`;
  const file = path.join(HANDOFF_DIR, filename);
  await fsp.writeFile(file, prepared.buffer, { flag: 'wx' });

  await new Promise((resolve, reject) => {
    const child = process.platform === 'darwin'
      ? spawn('open', ['-a', psInfo.exe, file], { detached: true, stdio: 'ignore' })
      : spawn(psInfo.exe, [file], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });

  // F20: 仅清理 CraftKit 自己生成的交接文件（em-ps-YYYYMMDD-HHMMSS-*.png），绝不误删用户目录内的其他 PNG！
  const OWN_HANDOFF_RE = /^em-ps-\d{8}-\d{6}-[a-zA-Z0-9_-]{1,48}-[a-f0-9]{6}\.png$/;
  const names = await fsp.readdir(HANDOFF_DIR).catch(() => []);
  const rows = [];
  for (const n of names) {
    if (!OWN_HANDOFF_RE.test(n)) continue;
    const fp = path.join(HANDOFF_DIR, n);
    const st = await fsp.lstat(fp).catch(() => null);
    if (st?.isFile()) rows.push({ fp, mtime: st.mtimeMs });
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  await Promise.all(rows.slice(20).map((r) => fsp.unlink(r.fp).catch(() => {})));

  return sendJson(res, 200, {
    ok: true,
    file,
    width: prepared.width,
    height: prepared.height,
    dpi: prepared.dpi,
    bytes: prepared.buffer.length,
    psVersion: psInfo.version,
  }, origin);
}
