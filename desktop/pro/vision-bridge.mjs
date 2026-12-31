/**
 * Node manager for the persistent RTX GPU Python vision worker (`vision-worker.py`).
 * Lazy-spawns on first request and auto-releases idle GPU VRAM after IDLE_UNLOAD_MS.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.join(HERE, 'vision-worker.py');
const DEFAULT_PYTHON = process.env.CRAFTKIT_PYTHON || process.env.EM_VISION_PYTHON || (() => {
  const cands = [
    path.join(HERE, '.venv', 'Scripts', 'python.exe'),
    path.join(HERE, '.venv', 'bin', 'python3'),
    path.join(HERE, '.venv', 'bin', 'python'),
    path.join(HERE, 'python_embeded', 'python.exe'),
  ];
  if (process.platform === 'win32') {
    cands.push(
      path.win32.join('D:', 'ComfyUI', 'ComfyUI_windows_portable', 'python_embeded', 'python.exe'),
      path.win32.join('C:', 'ComfyUI', 'ComfyUI_windows_portable', 'python_embeded', 'python.exe'),
    );
  }
  return cands.find((p) => fs.existsSync(p)) || '';
})();
const IDLE_UNLOAD_MS = 600_000;
const MAX_QUEUE_LEN = 12;
const MAX_QUEUE_BYTES = 260 * 1024 * 1024;

let proc = null;
let rl = null;
let workerGen = 0;
let reqSeq = 1;
let idleTimer = null;
let queuedCount = 0;
let queuedBytes = 0;
let currentRunningJobId = '';
const cancelledJobs = new Set();
const pending = new Map();
let queue = Promise.resolve();
const jobProgress = new Map();

export function getVisionProgress(jobId) {
  if (!jobId) {
    const all = Array.from(jobProgress.values());
    return all.length ? all[all.length - 1] : null;
  }
  return jobProgress.get(String(jobId)) || null;
}

function recordProgress(msg) {
  const key = String(msg.jobId || msg.id || '');
  if (!key) return;
  jobProgress.set(key, {
    jobId: key,
    pct: Math.max(0, Math.min(100, Number(msg.pct) || 0)),
    stage: String(msg.stage || ''),
    ts: Date.now(),
  });
  if (jobProgress.size > 24) {
    const first = jobProgress.keys().next().value;
    jobProgress.delete(first);
  }
}

export function visionPythonPath() {
  if (DEFAULT_PYTHON && fs.existsSync(DEFAULT_PYTHON)) return DEFAULT_PYTHON;
  return null;
}

function resetIdleTimer(logger) {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (proc && pending.size === 0) {
      logger?.('本地视觉 GPU 引擎闲置，自动释放显存并休眠');
      stopWorker();
    }
  }, IDLE_UNLOAD_MS);
  if (typeof idleTimer.unref === 'function') idleTimer.unref();
}

export function stopWorker(opts = {}) {
  const targetJobId = opts && opts.jobId ? String(opts.jobId) : '';
  const reason = (opts && opts.reason) || '本地视觉引擎已重启';
  // F19: 若指定了 jobId 且非当前正在运行的任务，仅标记该排队任务取消，绝不误杀其他用户的共享 GPU Worker！
  if (targetJobId && targetJobId !== currentRunningJobId) {
    cancelledJobs.add(targetJobId);
    if (cancelledJobs.size > 64) {
      const first = cancelledJobs.values().next().value;
      if (first) cancelledJobs.delete(first);
    }
    return { scope: 'queued-job', jobId: targetJobId, workerRestarted: false };
  }
  workerGen += 1;
  currentRunningJobId = '';
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  if (rl) { try { rl.close(); } catch {} rl = null; }
  if (proc) {
    const oldProc = proc;
    proc = null;
    try { oldProc.kill(); } catch {}
  }
  // F19: 释放每个挂起任务的定时器再 reject，杜绝僵尸超时回调
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
  }
  pending.clear();
  jobProgress.clear();
  return { scope: targetJobId ? 'active-job' : 'global', jobId: targetJobId, workerRestarted: true };
}

export function resolveModelsRoot() {
  if (process.env.CRAFTKIT_MODELS_DIR) return process.env.CRAFTKIT_MODELS_DIR;
  if (process.env.EM_COMFY_MODELS) return process.env.EM_COMFY_MODELS;
  const cands = [path.join(HERE, 'models')];
  if (process.platform === 'win32') {
    cands.push(
      path.win32.join('D:', 'ComfyUI', 'ComfyUI_windows_portable', 'ComfyUI', 'models'),
      path.win32.join('C:', 'ComfyUI', 'ComfyUI_windows_portable', 'ComfyUI', 'models'),
    );
  }
  return cands.find((p) => fs.existsSync(p)) || cands[0];
}

function ensureWorker(logger) {
  if (proc && !proc.killed && proc.exitCode === null) return { child: proc, gen: workerGen };
  const py = visionPythonPath();
  if (!py) throw new Error('未找到本地 GPU Python 环境：' + DEFAULT_PYTHON);
  if (!fs.existsSync(WORKER_SCRIPT)) throw new Error('缺少 vision-worker.py');

  // B07: 统一将 CRAFTKIT_MODELS_DIR 映射到 EM_COMFY_MODELS，确保干净机按文档配置后 Python 侧能找到模型目录
  const modelsRoot = resolveModelsRoot();
  workerGen += 1;
  const myGen = workerGen;
  const child = spawn(py, ['-u', WORKER_SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      CRAFTKIT_MODELS_DIR: modelsRoot,
      EM_COMFY_MODELS: modelsRoot,
    },
  });
  proc = child;
  const childRl = readline.createInterface({ input: child.stdout });
  rl = childRl;
  if (child.stdin) child.stdin.on('error', () => {});
  // B03 / F19: 按 workerGen 严格隔离旧子进程的 error/exit 事件，防止旧进程退场误清新一代 Worker 的 pending
  const rejectMyPending = (errMsg) => {
    for (const [k, p] of [...pending.entries()]) {
      if (p.gen !== myGen) continue;
      pending.delete(k);
      clearTimeout(p.timer);
      p.reject(new Error(errMsg));
    }
  };
  child.on('error', (err) => {
    if (proc === child) proc = null;
    if (rl === childRl) { try { rl.close(); } catch {} rl = null; }
    rejectMyPending('本地视觉引擎启动失败：' + (err && err.message ? err.message : err));
    logger?.('本地视觉引擎启动异常:', err && err.message ? err.message : err);
  });
  logger?.('已按需启动本地 RTX GPU 视觉引擎 pid=' + child.pid);

  childRl.on('line', (line) => {
    if (proc !== child || myGen !== workerGen) return;
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }
    if (msg && msg.progress) {
      recordProgress(msg);
      return;
    }
    const waiter = pending.get(msg.id);
    if (!waiter || waiter.gen !== myGen) return;
    pending.delete(msg.id);
    clearTimeout(waiter.timer);
    if (waiter.jobId && currentRunningJobId === waiter.jobId) currentRunningJobId = '';
    if (waiter.jobId) {
      jobProgress.set(waiter.jobId, { jobId: waiter.jobId, pct: 100, stage: msg.ok ? '已完成' : '执行失败', done: true, ts: Date.now() });
    }
    if (msg.ok) waiter.resolve(msg);
    else {
      // B06 / F25: 保留结构化错误字段（cacheMiss / rejected / canApply），区分「算法主动拒绝」与「引擎崩溃不可用」
      const err = new Error(msg.error || '视觉引擎执行失败');
      if (msg.cacheMiss) err.cacheMiss = true;
      err.rejected = true;
      err.payload = msg;
      waiter.reject(err);
    }
  });

  child.stderr.on('data', (chunk) => {
    const text = String(chunk || '').trim();
    if (text && !/FutureWarning|UserWarning|DeprecationWarning/.test(text)) {
      logger?.('[vision-py]', text.slice(0, 260));
    }
  });

  child.on('exit', (code) => {
    if (proc === child) proc = null;
    if (rl === childRl) { try { rl.close(); } catch {} rl = null; }
    rejectMyPending('本地视觉引擎异常退出 (code=' + code + ')');
    logger?.('本地视觉引擎已休眠/退出 code=' + code);
  });

  return { child, gen: myGen };
}

export function callVision(cmd, payload = {}, { timeoutMs = 180_000, logger } = {}) {
  const body = (payload && typeof payload === 'object') ? payload : {};
  const jobId = body.jobId ? String(body.jobId) : '';
  const serializedBase = JSON.stringify(body);
  const estBytes = Buffer.byteLength(serializedBase, 'utf8');
  // F19: 有界队列容量与总字节预算，防止大任务积压导致 OOM
  if (queuedCount >= MAX_QUEUE_LEN || (queuedBytes + estBytes) > MAX_QUEUE_BYTES) {
    return Promise.reject(new Error('本地视觉任务队列已满，请等待当前任务完成后再试'));
  }
  const deadlineAt = Date.now() + Math.max(5000, Number(timeoutMs) || 180_000);
  queuedCount += 1;
  queuedBytes += estBytes;

  const task = () => {
    queuedCount = Math.max(0, queuedCount - 1);
    queuedBytes = Math.max(0, queuedBytes - estBytes);
    if (jobId && cancelledJobs.has(jobId)) {
      cancelledJobs.delete(jobId);
      return Promise.reject(new Error('视觉任务在排队期间已取消'));
    }
    const remainMs = deadlineAt - Date.now();
    if (remainMs <= 500) {
      return Promise.reject(new Error('本地视觉任务排队超时，已取消执行'));
    }
    return new Promise((resolve, reject) => {
      let worker;
      try { worker = ensureWorker(logger); }
      catch (e) { return reject(e); }

      const { child, gen } = worker;
      const id = reqSeq++;
      currentRunningJobId = jobId || String(id);
      if (jobId) jobProgress.set(jobId, { jobId, pct: 4, stage: '正在启动本地 GPU 引擎…', ts: Date.now() });
      const timer = setTimeout(() => {
        pending.delete(id);
        if (currentRunningJobId === (jobId || String(id))) currentRunningJobId = '';
        reject(new Error('本地视觉处理超时 (' + Math.round(timeoutMs / 1000) + 's)'));
        // B03 / F19: 仅当超时任务仍属于当前这一代 Worker 时才回收重置
        if (proc === child && gen === workerGen) {
          logger?.('本地视觉任务超时，回收并重置 Worker 进程');
          stopWorker({ reason: '本地视觉任务超时，已重置 Worker' });
        }
      }, remainMs);
      pending.set(id, { resolve, reject, timer, jobId, gen });

      try {
        // B06: 保留字段 id / cmd 放在展开之后，禁止业务 payload 覆盖协议控制字段
        child.stdin.write(JSON.stringify({ ...body, id, cmd }) + '\n');
        resetIdleTimer(logger);
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        if (currentRunningJobId === (jobId || String(id))) currentRunningJobId = '';
        reject(e);
      }
    });
  };

  const next = queue.then(task, task);
  queue = next.catch(() => {});
  return next;
}

export function visionQuickStatus() {
  const py = visionPythonPath();
  const modelsRoot = resolveModelsRoot();
  const srDir = path.join(modelsRoot, 'upscale_models');
  const samFile = path.join(modelsRoot, 'sams', 'sam_vit_b_01ec64.pth');
  const rembgFile = path.join(modelsRoot, 'rembg', 'birefnet_lite.onnx');
  const depthFile = path.join(modelsRoot, 'depthanything', 'depth_anything_v2_vitl.pth');
  const comfyRoot = process.env.EM_COMFY_ROOT || path.dirname(modelsRoot);
  const auxDirCandidates = [
    path.join(comfyRoot, 'custom_nodes', 'comfyui_controlnet_aux', 'src', 'custom_controlnet_aux'),
    path.join(HERE, 'custom_controlnet_aux'),
  ];
  const hasControlnetAux = auxDirCandidates.some((d) => fs.existsSync(d));
  const models = [
    ['anime6b', 'RealESRGAN_x4plus_anime_6B.pth', '插画去锯齿 (Anime 6B)'],
    ['animesharp', '4x-AnimeSharp.pth', '插画锐线 (4x-AnimeSharp)'],
    ['realesrgan', 'RealESRGAN_x4plus.pth', '写实平滑 (RealESRGAN)'],
    ['ultrasharp', '4x-UltraSharp.pth', '通用超清 (4x-UltraSharp)'],
    ['remacri', '4x_foolhardy_Remacri.pth', '纹理细节 (Remacri)'],
  ].filter(([, f]) => fs.existsSync(path.join(srDir, f)))
    .map(([id, file, label]) => ({ id, file, label }));
  // F22: 按超清、浮雕、抠图、SAM 分别报告真实能力，不再凭单一超清权重笼统报全就绪
  const capUpscale = !!py && models.length > 0;
  const capRembg = !!py && fs.existsSync(rembgFile);
  const capDepth = !!py && fs.existsSync(depthFile) && hasControlnetAux;
  const capRelief = capRembg && capDepth;
  const capSam = !!py && fs.existsSync(samFile);
  return {
    ok: !!py && (capUpscale || capRelief || capRembg || capSam),
    python: !!py,
    running: !!(proc && !proc.killed && proc.exitCode === null),
    reliefEngineVersion: '8.2',
    upscaleModels: models,
    sam: capSam,
    opencv: !!py,
    capabilities: {
      upscale: capUpscale,
      relief: capRelief,
      depthModel: fs.existsSync(depthFile),
      depthCodeAux: hasControlnetAux,
      rembg: capRembg,
      sam: capSam,
      opencv: !!py,
    },
    queue: { queuedCount, queuedBytes },
  };
}
