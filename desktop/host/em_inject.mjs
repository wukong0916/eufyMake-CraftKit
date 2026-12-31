#!/usr/bin/env node
/**
 * em_inject.mjs — Zero-dependency CDP Plugin Injector for eufyMake Studio (Node.js 22+)
 *
 * Features:
 *   1. Automatically attaches to eufyMake Studio on --port (default 9230) via CDP WebSocket.
 *   2. Builds and injects runtime + plugins from ./build-bundle.mjs (zero binary modification).
 *   3. Intercepts *useDeviceCapabilities*.js* via CDP Fetch.enable to unlock Soft-White-Ink
 *      Ultra-High-Quality relief option (controlled by soft-ultra-unlock.js; 2.5s timeout fallback
 *      so VPN/network changes never stall Studio).
 *   4. Runs a tiny loopback-only static sprite server (127.0.0.1:17821) so Mascot Buddy works
 *      out-of-the-box in Lite Mode with zero Python or Pro bridge required.
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from './build-bundle.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(HERE, '..');
const SPRITES_DIR = path.resolve(DESKTOP_DIR, 'runtime', 'assets', 'sprites');
const LIVE2D_DIR = path.resolve(DESKTOP_DIR, 'runtime', 'assets', 'live2d');
const PID_FILE = path.join(DESKTOP_DIR, '.craftkit.pid');
const LOG_FILE = path.join(DESKTOP_DIR, 'craftkit.log');
const BRIDGE_TOKEN_FILE = path.join(DESKTOP_DIR, '.bridge-token');
const PORT = Number(process.argv.find((_, i, a) => a[i - 1] === '--port') || process.env.CRAFTKIT_CDP_PORT || 9230);
const SPRITE_PORT = Number(process.env.CRAFTKIT_ASSET_PORT || 17821);
const BRIDGE_PORT = Number(process.env.CRAFTKIT_BRIDGE_PORT || process.env.EM_BRIDGE_PORT || 17820);
const ENV_BRIDGE_TOKEN = (process.env.CRAFTKIT_BRIDGE_TOKEN || process.env.EM_BRIDGE_TOKEN || '').trim();
const ALLOWED_REMOTE_HOSTS = ['eufymake.com', 'eufymake.com.cn', 'mkitreal.com', 'ankermake.com'];
const MAX_PATCH_CACHE = 32;
const WATCH = process.argv.includes('--watch');
const AUTO_EXIT = process.argv.includes('--auto-exit');
const LOG_TO_FILE = process.argv.includes('--log-file');

function readBridgeToken() {
  if (ENV_BRIDGE_TOKEN) return ENV_BRIDGE_TOKEN;
  try {
    if (fs.existsSync(BRIDGE_TOKEN_FILE)) {
      const t = fs.readFileSync(BRIDGE_TOKEN_FILE, 'utf8').trim();
      if (/^[a-f0-9]{16,128}$/i.test(t)) return t;
    }
  } catch {}
  return '';
}

function isAllowedLoopbackHost(hostHdr) {
  // P1-06: 缺失 Host 一律拒绝，并正确解析标准 IPv6 loopback [::1]:port
  if (!hostHdr) return false;
  const h = String(hostHdr).trim().toLowerCase();
  if (/^\[::1\](?::\d{1,5})?$/.test(h)) return true;
  if (/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(h)) return true;
  return false;
}

function isLoopbackHostname(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function isAllowedAssetOrigin(origin) {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (isLoopbackHostname(host)) return true;
    return u.protocol === 'https:' && ALLOWED_REMOTE_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  } catch { return false; }
}

function isTrustedScriptUrl(urlStr) {
  // P2-1: Fetch.enable 仅拦截受信官方 https 域名或本机 loopback 脚本，严禁代抓并放开第三方/内网 CORS
  if (!urlStr || typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (isLoopbackHostname(host)) return true;
    return u.protocol === 'https:' && ALLOWED_REMOTE_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  } catch { return false; }
}

function isTrustedStudioUrl(urlStr) {
  // F07 / F08 / P1-06: 仅校验 URL.pathname（绝不匹配 query/hash），禁止 *.localhost 与任意 file: 查询串绕过
  if (!urlStr || typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr);
    const pathname = u.pathname || '';
    if (u.protocol === 'file:') {
      return /\/(web_res|localIndex)(?:\/|$)/i.test(pathname);
    }
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      if (!/\/(editor\/2d|localIndex|web_res)(?:\/|$)/i.test(pathname)) return false;
      const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
      if (isLoopbackHostname(host)) return true;
      return u.protocol === 'https:' && ALLOWED_REMOTE_HOSTS.some((h) => host === h || host.endsWith('.' + h));
    }
    return false;
  } catch {
    return false;
  }
}

function setBoundedCache(map, key, val) {
  if (map.size >= MAX_PATCH_CACHE && !map.has(key)) {
    const first = map.keys().next().value;
    if (first !== undefined) map.delete(first);
  }
  map.set(key, val);
}

function logLine(msg) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
  if (!LOG_TO_FILE) { console.log(msg); return; }
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 262144) {
      fs.writeFileSync(LOG_FILE, '');
    }
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch {}
}

let spriteServer = null;
function cleanExit(code = 0) {
  for (const sess of sessions.values()) {
    try { sess.ws.close(); } catch {}
  }
  sessions.clear();
  try { browserWs && browserWs.close(); } catch {}
  browserWs = null;
  browserFetchEnabled = false;
  try { spriteServer && spriteServer.close(); } catch {}
  try {
    if (fs.existsSync(PID_FILE) && fs.readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) {
      fs.unlinkSync(PID_FILE);
    }
  } catch {}
  process.exit(code);
}
process.on('SIGINT', () => cleanExit(0));
process.on('SIGTERM', () => cleanExit(0));
if (WATCH) {
  try { fs.writeFileSync(PID_FILE, String(process.pid), 'utf8'); } catch {}
}

const SOFT_ULTRA_RE = /(\|\|\s*)([A-Za-z_$][\w$]*\.whiteBoxType\s*===\s*[A-Za-z_$][\w$]*\.SOFT)\b/g;
const capPatchCache = new Map();
const printTarPatchCache = new Map();
const handledFetchIds = new Set();
const sessions = new Map(); // targetId -> { ws, send, version, closed }
let browserWs = null;
let browserFetchEnabled = false;
let assetBaseUrl = '';

const REGEX_ALLOWED_AFTER = new Set([
  '(', ',', '=', '[', '!', '&', '|', '?', ':', ';', '{', '}', '\n', '~', '+', '-', '*', '%', '^', '<', '>', '=>', 'ctrl)',
]);
const REGEX_ALLOWED_WORDS = /^(?:return|throw|case|in|of|typeof|void|delete|new|else|do|yield|await)$/;
const CTRL_PAREN_WORDS = new Set(['if', 'for', 'while', 'with']);
const BLOCK_PAREN_WORDS = new Set(['if', 'for', 'while', 'switch', 'with', 'catch']);

function skipWsAndComments(src, idx) {
  let i = idx;
  const n = src.length;
  while (i < n) {
    if (/\s/.test(src[i])) { i++; continue; }
    if (src[i] === '/' && src[i + 1] === '/') { i += 2; while (i < n && src[i] !== '\n') i++; continue; }
    if (src[i] === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    break;
  }
  return i;
}

function findMatchingFunctionEnd(src, openBraceIdx) {
  if (openBraceIdx < 0 || src[openBraceIdx] !== '{') return -1;
  let depth = 1;
  let i = openBraceIdx + 1;
  const n = src.length;
  const tplBraceStack = [];
  const parenStack = [];
  let prevSig = '{';
  while (i < n && depth > 0) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      prevSig = 'str';
      continue;
    }
    if (ch === '`') {
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '`') { i++; prevSig = 'str'; break; }
        if (src[i] === '$' && src[i + 1] === '{') {
          tplBraceStack.push(depth);
          depth++;
          i += 2;
          prevSig = '{';
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && (REGEX_ALLOWED_AFTER.has(prevSig) || REGEX_ALLOWED_WORDS.test(prevSig))) {
      i++;
      let inClass = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) { i++; break; }
        else if (src[i] === '\n') break;
        i++;
      }
      while (i < n && /[a-z]/i.test(src[i])) i++;
      prevSig = 're';
      continue;
    }
    if (ch === '=' && src[i + 1] === '>') { prevSig = '=>'; i += 2; continue; }
    if ((ch === '+' && src[i + 1] === '+') || (ch === '-' && src[i + 1] === '-')) {
      prevSig = ch + ch; i += 2; continue;
    }
    if (ch === '(') { parenStack.push(prevSig); prevSig = '('; i++; continue; }
    if (ch === ')') {
      const opener = parenStack.length ? parenStack.pop() : '';
      prevSig = CTRL_PAREN_WORDS.has(opener) ? 'ctrl)' : ')';
      i++;
      continue;
    }
    if (ch === '{') {
      depth++;
      prevSig = '{';
      i++;
      continue;
    }
    if (ch === '}') {
      depth--;
      if (depth === 0) return i;
      if (tplBraceStack.length && tplBraceStack[tplBraceStack.length - 1] === depth) {
        tplBraceStack.pop();
        i++;
        while (i < n) {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === '`') { i++; prevSig = 'str'; break; }
          if (src[i] === '$' && src[i + 1] === '{') {
            tplBraceStack.push(depth);
            depth++;
            i += 2;
            prevSig = '{';
            break;
          }
          i++;
        }
        continue;
      }
      prevSig = '}';
      i++;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      prevSig = src.slice(i, j);
      i = j;
      continue;
    }
    if (!/\s/.test(ch)) prevSig = ch;
    else if (ch === '\n' && prevSig === 'return') prevSig = '\n';
    i++;
  }
  return -1;
}

function findFunctionBodyOpenBrace(src, fnStartIdx) {
  const n = src.length;
  let i = fnStartIdx;
  while (i < n && src[i] !== '(') {
    if (src[i] === '/' && src[i + 1] === '/') { i += 2; while (i < n && src[i] !== '\n') i++; continue; }
    if (src[i] === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (src[i] === '{' || src[i] === ';') return -1;
    i++;
  }
  if (i >= n || src[i] !== '(') return -1;
  let pDepth = 1;
  i++;
  while (i < n && pDepth > 0) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { i += 2; while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < n && src[i] !== q) { if (src[i] === '\\') i++; i++; }
    } else if (c === '(') pDepth++;
    else if (c === ')') pDepth--;
    i++;
  }
  if (pDepth !== 0) return -1;
  i = skipWsAndComments(src, i);
  return src[i] === '{' ? i : -1;
}

// P1-01 (F04): 完整词法非代码区间（注释/字符串/正则）识别 + 直接所属函数作用域校验 + 全文件 V8 编译校验
function buildNonCodeSpans(src) {
  const spans = [];
  let i = 0;
  const n = src.length;
  const tplBraceStack = [];
  const parenStack = [];
  let braceDepth = 0;
  let prevSig = '{';
  while (i < n) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      const st = i; i += 2;
      while (i < n && src[i] !== '\n') i++;
      spans.push([st, i]);
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const st = i; i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      spans.push([st, i]);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const st = i, q = ch; i++;
      while (i < n && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      i = Math.min(n, i + 1);
      spans.push([st, i]);
      prevSig = 'str';
      continue;
    }
    if (ch === '`') {
      const st = i; i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '`') { i++; spans.push([st, i]); prevSig = 'str'; break; }
        if (src[i] === '$' && src[i + 1] === '{') {
          spans.push([st, i + 2]);
          tplBraceStack.push(braceDepth);
          braceDepth++;
          i += 2;
          prevSig = '{';
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && (REGEX_ALLOWED_AFTER.has(prevSig) || REGEX_ALLOWED_WORDS.test(prevSig))) {
      const st = i; i++;
      let inClass = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) { i++; break; }
        else if (src[i] === '\n') break;
        i++;
      }
      while (i < n && /[a-z]/i.test(src[i])) i++;
      spans.push([st, i]);
      prevSig = 're';
      continue;
    }
    if (ch === '=' && src[i + 1] === '>') { prevSig = '=>'; i += 2; continue; }
    if ((ch === '+' && src[i + 1] === '+') || (ch === '-' && src[i + 1] === '-')) {
      prevSig = ch + ch; i += 2; continue;
    }
    if (ch === '(') { parenStack.push(prevSig); prevSig = '('; i++; continue; }
    if (ch === ')') {
      const opener = parenStack.length ? parenStack.pop() : '';
      prevSig = CTRL_PAREN_WORDS.has(opener) ? 'ctrl)' : ')';
      i++;
      continue;
    }
    if (ch === '{') { braceDepth++; prevSig = '{'; i++; continue; }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      if (tplBraceStack.length && tplBraceStack[tplBraceStack.length - 1] === braceDepth) {
        tplBraceStack.pop();
        const st = i; i++;
        while (i < n) {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === '`') { i++; spans.push([st, i]); prevSig = 'str'; break; }
          if (src[i] === '$' && src[i + 1] === '{') {
            spans.push([st, i + 2]);
            tplBraceStack.push(braceDepth);
            braceDepth++;
            i += 2;
            prevSig = '{';
            break;
          }
          i++;
        }
        continue;
      }
      prevSig = '}'; i++; continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      prevSig = src.slice(i, j);
      i = j;
      continue;
    }
    if (!/\s/.test(ch)) prevSig = ch;
    else if (ch === '\n' && prevSig === 'return') prevSig = '\n';
    i++;
  }
  return spans;
}

function isInsideSpans(spans, idx) {
  let lo = 0, hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sp = spans[mid];
    if (idx < sp[0]) hi = mid - 1;
    else if (idx >= sp[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

function isDirectlyInFunctionBody(src, openBraceIdx, targetIdx) {
  // P1-01: 精准跳过所有嵌套 function(...) / 解构形参 / 块体箭头 => {...} / 对象与类简写方法 m(...) {...}，
  // 且不误伤控制流 if (arr.some(x => x.ok)) {...}、s => /}/g、a++ / b、if (pm) /"/.test(...)！
  if (openBraceIdx < 0 || src[openBraceIdx] !== '{' || targetIdx <= openBraceIdx) return false;
  let depth = 1;
  let i = openBraceIdx + 1;
  const n = src.length;
  const tplBraceStack = [];
  const parenStack = [];
  let lastClosedParenOpener = '';
  let prevSig = '{';
  while (i < n && depth > 0) {
    if (i >= targetIdx) return true;
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') { i += 2; while (i < n && src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (ch === '"' || ch === "'") {
      const q = ch; i++;
      while (i < n && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      i++; prevSig = 'str'; continue;
    }
    if (ch === '`') {
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '`') { i++; prevSig = 'str'; break; }
        if (src[i] === '$' && src[i + 1] === '{') { tplBraceStack.push(depth); depth++; i += 2; prevSig = '{'; break; }
        i++;
      }
      continue;
    }
    if (ch === '/' && (REGEX_ALLOWED_AFTER.has(prevSig) || REGEX_ALLOWED_WORDS.test(prevSig))) {
      i++; let inClass = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) { i++; break; }
        else if (src[i] === '\n') break;
        i++;
      }
      while (i < n && /[a-z]/i.test(src[i])) i++;
      prevSig = 're'; continue;
    }
    if (ch === '=' && src[i + 1] === '>') {
      const nextCode = skipWsAndComments(src, i + 2);
      if (src[nextCode] === '{') {
        const fnEnd = findMatchingFunctionEnd(src, nextCode);
        if (fnEnd < 0) return false;
        if (targetIdx <= fnEnd) return false;
        i = fnEnd + 1;
        prevSig = '}';
        continue;
      }
      prevSig = '=>';
      i += 2;
      continue;
    }
    if ((ch === '+' && src[i + 1] === '+') || (ch === '-' && src[i + 1] === '-')) {
      prevSig = ch + ch; i += 2; continue;
    }
    if (ch === '(') {
      parenStack.push(prevSig);
      prevSig = '(';
      i++;
      continue;
    }
    if (ch === ')') {
      lastClosedParenOpener = parenStack.length ? parenStack.pop() : '';
      prevSig = CTRL_PAREN_WORDS.has(lastClosedParenOpener) ? 'ctrl)' : ')';
      i++;
      continue;
    }
    if (ch === '{') {
      // 对象/类简写方法：{ helper(a,b) { ... } } / class C { async m() { ... } }；排除 if/for/while/switch/with/catch(...) {
      if ((prevSig === ')' || prevSig === 'ctrl)') && !BLOCK_PAREN_WORDS.has(lastClosedParenOpener) && lastClosedParenOpener !== '') {
        const fnEnd = findMatchingFunctionEnd(src, i);
        if (fnEnd < 0) return false;
        if (targetIdx <= fnEnd) return false;
        i = fnEnd + 1;
        prevSig = '}';
        continue;
      }
      depth++;
      prevSig = '{';
      i++;
      continue;
    }
    if (ch === '}') {
      depth--;
      if (depth === 0) return false;
      if (tplBraceStack.length && tplBraceStack[tplBraceStack.length - 1] === depth) {
        tplBraceStack.pop(); i++;
        while (i < n) {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === '`') { i++; prevSig = 'str'; break; }
          if (src[i] === '$' && src[i + 1] === '{') { tplBraceStack.push(depth); depth++; i += 2; prevSig = '{'; break; }
          i++;
        }
        continue;
      }
      prevSig = '}'; i++; continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      if (word === 'function' && prevSig !== '.') {
        const bodyOpen = findFunctionBodyOpenBrace(src, i);
        if (bodyOpen > 0) {
          const fnEnd = findMatchingFunctionEnd(src, bodyOpen);
          if (fnEnd < 0) return false;
          if (targetIdx <= fnEnd) return false;
          i = fnEnd + 1;
          prevSig = '}';
          continue;
        }
      }
      prevSig = word;
      i = j;
      continue;
    }
    if (!/\s/.test(ch)) prevSig = ch;
    else if (ch === '\n' && prevSig === 'return') prevSig = '\n';
    i++;
  }
  return false;
}

function verifyFullJsSyntax(code) {
  try {
    new vm.Script(code);
    return true;
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    if (/Cannot use import statement outside a module|Unexpected token 'export'|import\.meta|top level bodies of modules|Unexpected reserved word/i.test(msg)) {
      const res = spawnSync(process.execPath, ['--input-type=module', '--check'], {
        input: code,
        encoding: 'utf8',
        timeout: 4500,
        windowsHide: true,
      });
      return res.status === 0;
    }
    return false;
  }
}

function patchPrintTarBundle(orig) {
  if (!orig.includes('createThumbTar: start') || !orig.includes('createAndDownloadTar =printLayerData') || !orig.includes('queuePrintMode:')) {
    return { body: orig, count: 0 };
  }
  // P1-01: 先过滤全部注释/字符串/正则区间，严禁任何位于注释或字符串字面量内的伪特征命中补丁！
  const nonCodeSpans = buildNonCodeSpans(orig);
  const replaceCodeOnly = (str, re, replacer) => {
    let cnt = 0;
    const out = str.replace(re, (...args) => {
      const offset = args[args.length - 2];
      if (isInsideSpans(nonCodeSpans, offset)) return args[0];
      cnt++;
      return replacer(...args);
    });
    return { out, cnt };
  };

  const reEst = /async function ([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{(?=[^{}]*createThumbTar: start)/g;
  const reQueue = /async function ([A-Za-z_$][\w$]*)\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{(?=[^{}]*for\(let\{layerIndex:)/g;
  const rePrintEntry = /(async function [A-Za-z_$][\w$]*\(([A-Za-z_$][\w$]*)\)\{let\{projectModel:([A-Za-z_$][\w$]*),printLayerDatas:([A-Za-z_$][\w$]*),printLayerData:([A-Za-z_$][\w$]*),[^}]*?editor:([A-Za-z_$][\w$]*),[^}]*?contourPrint:([A-Za-z_$][\w$]*)[^}]*\}=\2[^;]*;)/g;
  const rePrintAssign = /([A-Za-z_$][\w$]*)=new File\(\[([A-Za-z_$][\w$]*)\],`printLayers\.tar`,\{type:`application\/x-tar`\}\)(?=;return [A-Za-z_$][\w$]*&&[A-Za-z_$][\w$]*\.signal\.aborted)/g;

  // 在原始索引空间上先定位所有真实代码匹配点，再统一一次性按索引替换，保证偏移与 nonCodeSpans 完全对齐
  const collectMatches = (re, buildRep) => {
    const hits = [];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(orig)) !== null) {
      if (!isInsideSpans(nonCodeSpans, m.index)) {
        hits.push({ start: m.index, end: m.index + m[0].length, rep: buildRep(...m) });
      }
    }
    return hits;
  };

  const hEst = collectMatches(reEst, (m, fn, a1, a2, a3) =>
    `async function ${fn}(${a1},${a2},${a3}){if(typeof window.__EM_SLICE_PRINT_TAR__==="function"){try{const _emT=await window.__EM_SLICE_PRINT_TAR__({mode:"estimate",printLayerDatas:${a1},printLayerModel:${a2},projectModel:${a3},editor:null});if(_emT)return _emT;}catch(_emE){console.error("[EWC] estimate slicer err:",_emE);if(_emE&&_emE.__emAbortPrint)throw _emE;}}`
  );
  const hQueue = collectMatches(reQueue, (m, fn, a1, a2, a3, a4) =>
    `async function ${fn}(${a1},${a2},${a3},${a4}){if(typeof window.__EM_SLICE_PRINT_TAR__==="function"){try{const _emT=await window.__EM_SLICE_PRINT_TAR__({mode:"queue",queueLayers:${a1},printLayerModel:${a2},projectModel:${a3},editor:${a4}});if(_emT)return _emT;}catch(_emE){console.error("[EWC] queue slicer err:",_emE);if(_emE&&_emE.__emAbortPrint)throw _emE;}}`
  );
  const hEntry = collectMatches(rePrintEntry, (m, head, arg, pm, plds, pld, ed, cp) =>
    `${head}let _emSlicedPrintTar=null;if(typeof window.__EM_SLICE_PRINT_TAR__==="function"&&!${cp}){try{_emSlicedPrintTar=await window.__EM_SLICE_PRINT_TAR__({mode:"print",printLayerDatas:${plds},printLayerModel:${pld},projectModel:${pm},editor:${ed}});}catch(_emE){console.error("[EWC] print slicer err:",_emE);if(_emE&&_emE.__emAbortPrint)throw _emE;}}`
  );
  const hAssign = collectMatches(rePrintAssign, (m, fileVar, bufVar) =>
    `${fileVar}=_emSlicedPrintTar||new File([${bufVar}],\`printLayers.tar\`,{type:\`application/x-tar\`})`
  );

  const cEst = hEst.length, cQueue = hQueue.length, cPrintEntry = hEntry.length, cPrintAssign = hAssign.length;
  let sameScope = false;
  let syntaxOk = false;
  let patched = orig;

  if (cEst === 1 && cQueue === 1 && cPrintEntry === 1 && cPrintAssign === 1 && hAssign[0].start > hEntry[0].start) {
    const allOps = [hEst[0], hQueue[0], hEntry[0], hAssign[0]].sort((a, b) => a.start - b.start);
    let overlap = false;
    for (let i = 1; i < allOps.length; i++) {
      if (allOps[i].start < allOps[i - 1].end) { overlap = true; break; }
    }
    if (!overlap) {
      let out = '';
      let pos = 0;
      for (const op of allOps) {
        out += orig.slice(pos, op.start) + op.rep;
        pos = op.end;
      }
      out += orig.slice(pos);
      patched = out;

      const idxEntry = patched.indexOf('let _emSlicedPrintTar=null;');
      const idxAssign = patched.indexOf('=_emSlicedPrintTar||new File(');
      if (idxEntry >= 0 && idxAssign > idxEntry) {
        const fnStart = patched.lastIndexOf('async function ', idxEntry);
        const openBrace = fnStart >= 0 ? findFunctionBodyOpenBrace(patched, fnStart) : -1;
        const fnEnd = openBrace >= 0 && openBrace < idxEntry ? findMatchingFunctionEnd(patched, openBrace) : -1;
        // P1-01: 不仅要求在函数结束花括号前，更要求直接所属函数就是 createAndDownloadTar（非嵌套子函数/箭头函数内部！）
        sameScope = fnEnd > idxAssign && isDirectlyInFunctionBody(patched, openBrace, idxAssign);
        if (sameScope) {
          const checkFnSyntax = (marker) => {
            const mIdx = patched.indexOf(marker);
            if (mIdx < 0) return false;
            const sIdx = patched.lastIndexOf('async function ', mIdx);
            const ob = sIdx >= 0 ? findFunctionBodyOpenBrace(patched, sIdx) : -1;
            const eIdx = ob >= 0 && ob < mIdx ? findMatchingFunctionEnd(patched, ob) : -1;
            if (eIdx < 0) return false;
            new vm.Script(`(${patched.slice(sIdx, eIdx + 1)})`);
            return true;
          };
          try {
            const fnPartsOk =
              checkFnSyntax('mode:"estimate"') &&
              checkFnSyntax('mode:"queue"') &&
              checkFnSyntax('let _emSlicedPrintTar=null;');
            // P1-01: 完整校验整个修改后文件（支持经典脚本与 ESM），杜绝函数外语法破坏漏检
            syntaxOk = fnPartsOk && verifyFullJsSyntax(patched);
          } catch (e) {
            logLine(`[CraftKit] Print hook syntax verification failed: ${e.message}`);
            syntaxOk = false;
          }
        }
      }
    }
  }
  const exactAll = cEst === 1 && cQueue === 1 && cPrintEntry === 1 && cPrintAssign === 1 && sameScope && syntaxOk;
  if (!exactAll) {
    logLine(`[CraftKit] Print hook skipped (strict 4/4+scope+full-syntax verification failed: est=${cEst}, queue=${cQueue}, entry=${cPrintEntry}, assign=${cPrintAssign}, scope=${sameScope}, syntax=${syntaxOk})`);
    return { body: orig, count: 0 };
  }
  patched = `try{window.__EM_PRINT_HOOK_PATCHED__=!0;window.__EM_PRINT_HOOK_V__=2}catch(_){}\n${patched}`;
  return { body: patched, count: 4 };
}

/* ---- Lightweight loopback-only read-only static sprite server (Lite Mode mascot support, F07 hardened) ---- */
function startSpriteServer() {
  if (!fs.existsSync(SPRITES_DIR)) return Promise.resolve('');
  const handler = async (req, res) => {
    // F07: 防 DNS 重绑定 + 严格 Origin 白名单，移除未鉴权关机端点与内部进程信息暴露
    if (!isAllowedLoopbackHost(req.headers.host)) {
      res.writeHead(403); res.end('Forbidden host'); return;
    }
    const origin = req.headers.origin || '';
    if (!isAllowedAssetOrigin(origin)) {
      res.writeHead(403); res.end('Forbidden origin'); return;
    }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    const rawPath = (req.url || '/').split('?')[0];
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '600' });
      res.end();
      return;
    }
    if (rawPath === '/__craftkit/health' && req.method === 'GET') {
      const body = Buffer.from(JSON.stringify({ ok: true }));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      res.end(body);
      return;
    }
    if (rawPath === '/v1/assets/sprites/manifest' && req.method === 'GET') {
      try {
        const packs = {};
        for (const d of await fsp.readdir(SPRITES_DIR, { withFileTypes: true })) {
          if (!d.isDirectory() || !/^[a-z0-9_-]{1,24}$/i.test(d.name)) continue;
          const list = (await fsp.readdir(path.join(SPRITES_DIR, d.name)))
            .filter((f) => /^[a-z0-9._-]{1,48}\.(webp|png|jpg)$/i.test(f));
          if (list.length) packs[d.name] = list;
        }
        const live2d = fs.existsSync(LIVE2D_DIR)
          ? (await fsp.readdir(LIVE2D_DIR)).filter((f) => /^[a-z0-9._-]{1,64}\.(iki|json)$/i.test(f))
          : [];
        const body = Buffer.from(JSON.stringify({ ok: true, packs, live2d }));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
        res.end(body);
      } catch (e) {
        res.writeHead(500); res.end(JSON.stringify({ ok: false, error: e.message }));
      }
      return;
    }
    if (rawPath.startsWith('/v1/assets/live2d/') && req.method === 'GET') {
      const fname = rawPath.slice('/v1/assets/live2d/'.length);
      // A9: Live2D runtime is statically bundled at build time (F08); asset server serves pure JSON/IKI data only (zero .js).
      if (!/^[a-z0-9._-]{1,64}\.(iki|json)$/i.test(fname)) {
        res.writeHead(400); res.end('Bad live2d path'); return;
      }
      const fp = path.join(LIVE2D_DIR, fname);
      try {
        const data = await fsp.readFile(fp);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length, 'Cache-Control': 'public, max-age=60' });
        res.end(data);
      } catch {
        res.writeHead(404); res.end('Not found');
      }
      return;
    }
    if (rawPath.startsWith('/v1/assets/sprites/') && req.method === 'GET') {
      const parts = rawPath.slice('/v1/assets/sprites/'.length).split('/');
      if (parts.length !== 2 || !/^[a-z0-9_-]{1,24}$/i.test(parts[0]) || !/^[a-z0-9._-]{1,48}\.(webp|png|jpg)$/i.test(parts[1])) {
        res.writeHead(400); res.end('Invalid sprite path'); return;
      }
      const fp = path.join(SPRITES_DIR, parts[0], parts[1]);
      try {
        const data = await fsp.readFile(fp);
        const ext = path.extname(parts[1]).toLowerCase();
        const mime = ext === '.webp' ? 'image/webp' : ext === '.png' ? 'image/png' : 'image/jpeg';
        res.writeHead(200, { 'Content-Type': mime, 'Content-Length': data.length, 'Cache-Control': 'public, max-age=60' });
        res.end(data);
      } catch {
        res.writeHead(404); res.end('Not found');
      }
      return;
    }
    res.writeHead(404); res.end('Not found');
  };

  return new Promise((resolve) => {
    const server = http.createServer(handler);
    const onListen = () => {
      spriteServer = server;
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : SPRITE_PORT;
      if (!WATCH) server.unref();
      logLine(`[CraftKit] Mascot sprite server ready on http://127.0.0.1:${port}`);
      resolve(`http://127.0.0.1:${port}`);
    };
    server.once('error', () => {
      // Port busy -> fall back to an ephemeral loopback port
      const fallback = http.createServer(handler);
      fallback.once('error', () => resolve(''));
      fallback.listen(0, '127.0.0.1', () => {
        spriteServer = fallback;
        const addr = fallback.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;
        if (!WATCH) fallback.unref();
        if (port) logLine(`[CraftKit] Mascot sprite server ready on http://127.0.0.1:${port}`);
        resolve(port ? `http://127.0.0.1:${port}` : '');
      });
    });
    server.listen(SPRITE_PORT, '127.0.0.1', onListen);
  });
}

function getJson(endpoint) {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${PORT}${endpoint}`, { timeout: 2000 }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}
function getTargets() { return getJson('/json'); }

async function ensureBrowserFetch() {
  if (!WATCH || (browserWs && browserWs.readyState === WebSocket.OPEN && browserFetchEnabled)) return;
  try {
    const ver = await getJson('/json/version');
    if (!ver || !ver.webSocketDebuggerUrl) return;
    if (browserWs) { try { browserWs.close(); } catch {} browserWs = null; }
    const ws = new WebSocket(ver.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      const timer = setTimeout(() => { try { ws.close(); } catch {} rej(new Error('Browser WS open timeout')); }, 8000);
      ws.addEventListener('open', () => { clearTimeout(timer); res(); }, { once: true });
      ws.addEventListener('error', (e) => { clearTimeout(timer); rej(e); }, { once: true });
    });
    let seq = 1;
    const pending = new Map();
    const send = (method, params = {}, timeoutMs = 8000) => new Promise((res, rej) => {
      if (ws.readyState !== WebSocket.OPEN) { rej(new Error('Browser WS closed')); return; }
      const id = seq++;
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
      pending.set(id, { res, rej, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.res(msg.result);
        return;
      }
      if (msg.method === 'Fetch.requestPaused') {
        void handleFetchPaused(send, msg.params);
      }
    });
    ws.addEventListener('close', () => {
      if (browserWs === ws) { browserWs = null; browserFetchEnabled = false; }
      for (const p of pending.values()) { clearTimeout(p.timer); p.rej(new Error('Browser WS closed')); }
      pending.clear();
    });
    await send('Fetch.enable', {
      patterns: [
        { urlPattern: '*useDeviceCapabilities*.js*', requestStage: 'Request' },
        { urlPattern: '*/editor/assets/src-*.js*', requestStage: 'Request' },
      ],
    });
    browserWs = ws;
    browserFetchEnabled = true;
    logLine('[CraftKit] Browser-level Fetch hooks active (soft-white ultra + anti-terrace slicer on first load)');
  } catch {
    browserFetchEnabled = false;
  }
}

async function handleFetchPaused(send, params) {
  const { requestId, request } = params || {};
  if (!requestId) return;
  if (handledFetchIds.has(requestId)) return;
  handledFetchIds.add(requestId);
  if (handledFetchIds.size > 256) {
    const first = handledFetchIds.values().next().value;
    if (first) handledFetchIds.delete(first);
  }
  try {
    const url = (request && request.url) || '';
    const isCap = request && request.method === 'GET' && /useDeviceCapabilities[^/]*\.js/i.test(url);
    const isPrintSrc = request && request.method === 'GET' && /\/editor\/assets\/src-[^/]*\.js/i.test(url);
    if ((!isCap && !isPrintSrc) || !isTrustedScriptUrl(url)) {
      await send('Fetch.continueRequest', { requestId });
      return;
    }
    const reqOrigin = (request.headers && (request.headers.Origin || request.headers.origin)) || '';
    const buildRespHeaders = () => {
      const rh = [
        { name: 'Content-Type', value: 'application/javascript; charset=utf-8' },
        { name: 'Cache-Control', value: 'no-store' },
      ];
      if (reqOrigin && isAllowedAssetOrigin(reqOrigin)) {
        rh.push({ name: 'Access-Control-Allow-Origin', value: reqOrigin });
        rh.push({ name: 'Vary', value: 'Origin' });
      }
      return rh;
    };
    if (isPrintSrc) {
      let entry = printTarPatchCache.get(url);
      if (!entry) {
        const headers = {};
        if (request.headers && request.headers['User-Agent']) headers['User-Agent'] = request.headers['User-Agent'];
        const resp = await fetch(url, { headers, signal: AbortSignal.timeout(3500) });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        entry = patchPrintTarBundle(await resp.text());
        setBoundedCache(printTarPatchCache, url, entry);
      }
      if (entry.count > 0) {
        await send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: buildRespHeaders(),
          body: Buffer.from(entry.body, 'utf8').toString('base64'),
        });
        logLine(`[CraftKit] Anti-terrace print pipeline hook ready (${entry.count}) <- ${url.split('/').pop()}`);
      } else {
        await send('Fetch.continueRequest', { requestId });
      }
      return;
    }
    let entry = capPatchCache.get(url);
    if (!entry) {
      const headers = {};
      if (request.headers && request.headers['User-Agent']) headers['User-Agent'] = request.headers['User-Agent'];
      const resp = await fetch(url, { headers, signal: AbortSignal.timeout(2500) });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const orig = await resp.text();
      let count = 0;
      const patched = orig.replace(SOFT_ULTRA_RE, (_, sep, expr) => {
        count++;
        // F17 / P1-07: 默认严格保持官方软白墨保护（opt-in），仅采信版本化键 em_allow_soft_ultra_v2 且显式关闭优先级最高
        return `${sep}(!(window.__EM_ALLOW_SOFT_ULTRA__===!0||(window.__EM_ALLOW_SOFT_ULTRA__!==!1&&localStorage.getItem("em_allow_soft_ultra_v2")==="1"))&&(${expr}))`;
      });
      const tagged = count > 0 ? `try{window.__EM_CAP_PATCHED__=!0}catch(_){}\n${patched}` : orig;
      entry = { body: tagged, count };
      if (count > 0) setBoundedCache(capPatchCache, url, entry);
    }
    if (entry.count > 0) {
      await send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: buildRespHeaders(),
        body: Buffer.from(entry.body, 'utf8').toString('base64'),
      });
      logLine(`[CraftKit] Soft-white ultra-quality relief unlocked (${entry.count}) <- ${url.split('/').pop()}`);
    } else {
      await send('Fetch.continueRequest', { requestId });
    }
  } catch {
    try { await send('Fetch.continueRequest', { requestId }); } catch {}
  }
}

function buildPayload(bundleSrc, version, overrideToken = null) {
  const pre = [];
  if (assetBaseUrl) pre.push(`window.__EM_ASSET_BASE__=${JSON.stringify(assetBaseUrl)};`);
  pre.push(`window.__EM_BRIDGE_PORT__=${JSON.stringify(BRIDGE_PORT)};`);
  const tk = overrideToken !== null ? overrideToken : readBridgeToken();
  pre.push(`window.__EM_BRIDGE_TOKEN__=${JSON.stringify(tk || '')};`);
  // P1-06 / P1-1: 首行运行期顶层框架 + 可信来源/路径强守卫，严防 addScriptToEvaluateOnNewDocument 向跨源 iframe 或外部跳转页泄露令牌！
  const originGuard = `try{if(window!==window.top)return 'subframe';var __u=new URL(location.href),__p=__u.pathname||'',__h=__u.hostname.toLowerCase().replace(/^\\[|\\]$/g,'');var __ok=(__u.protocol==='file:'&&/\\/(web_res|localIndex)(?:\\/|$)/i.test(__p))||((__u.protocol==='http:'||__u.protocol==='https:')&&/\\/(editor\\/2d|localIndex|web_res)(?:\\/|$)/i.test(__p)&&(__h==='127.0.0.1'||__h==='localhost'||__h==='::1'||(__u.protocol==='https:'&&${JSON.stringify(ALLOWED_REMOTE_HOSTS)}.some(function(d){return __h===d||__h.endsWith('.'+d);}))));if(!__ok)return 'untrusted';}catch(_){return 'untrusted';}`;
  // H03 / P1-02: 仅当整个 bundle 执行完成且关键硬件安全插件自检通过后才提交 __EM_BUNDLE_V
  return `(function(){${originGuard}\n${pre.join('')}\ntry{\n${bundleSrc}\nif(!window.__emCriticalReady||!window.__emCriticalReady.ok){throw new Error('Critical safety plugins not ready');}\nwindow.__EM_BUNDLE_V=${JSON.stringify(version)};window.__emBundleFatal='';return 'ok';\n}catch(e){window.__emBundleFatal=String(e&&e.stack||e);throw e;}\n})()`;
}

async function openTargetSession(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    const timer = setTimeout(() => { try { ws.close(); } catch {} rej(new Error('CDP WebSocket open timeout')); }, 8000);
    ws.addEventListener('open', () => { clearTimeout(timer); res(); }, { once: true });
    ws.addEventListener('error', (e) => { clearTimeout(timer); rej(e); }, { once: true });
  });
  let seq = 1;
  const pending = new Map();
  const send = (method, params = {}, timeoutMs = 8000) => new Promise((res, rej) => {
    if (ws.readyState !== WebSocket.OPEN) { rej(new Error('WebSocket closed')); return; }
    const id = seq++;
    const timer = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout: ${method}`)); }, timeoutMs);
    pending.set(id, { res, rej, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const sess = { id: target.id, url: target.url, ws, send, version: '', docScriptId: '', closed: false };
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.rej(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.res(msg.result);
      return;
    }
    if (msg.method === 'Fetch.requestPaused') {
      void handleFetchPaused(send, msg.params);
    } else if (msg.method === 'Page.frameNavigated' && !(msg.params && msg.params.frame && msg.params.frame.parentId)) {
      sess.version = '';
    }
  });
  ws.addEventListener('close', () => {
    sess.closed = true;
    for (const p of pending.values()) { clearTimeout(p.timer); p.rej(new Error('WebSocket closed')); }
    pending.clear();
    if (sessions.get(target.id) === sess) sessions.delete(target.id);
  });
  await send('Page.enable');
  if (WATCH && !browserFetchEnabled) {
    try {
      await send('Fetch.enable', {
        patterns: [
          { urlPattern: '*useDeviceCapabilities*.js*', requestStage: 'Request' },
          { urlPattern: '*/editor/assets/src-*.js*', requestStage: 'Request' },
        ],
      });
    } catch {}
  }
  sessions.set(target.id, sess);
  return sess;
}

async function injectTarget(target, bundleSrc, version) {
  let sess = sessions.get(target.id);
  if (!sess || sess.closed) sess = await openTargetSession(target);
  const tk = readBridgeToken();
  const payload = buildPayload(bundleSrc, version, tk);
  try {
    const evalRes = await sess.send('Runtime.evaluate', { expression: payload, awaitPromise: false, returnByValue: true }, 20000);
    if (evalRes && evalRes.exceptionDetails) {
      const exMsg = evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || 'bundle evaluation exception';
      sess.version = '';
      throw new Error(exMsg);
    }
    if (sess.docScriptId) {
      try { await sess.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: sess.docScriptId }, 5000); } catch {}
      sess.docScriptId = '';
    }
    const added = await sess.send('Page.addScriptToEvaluateOnNewDocument', { source: payload }, 8000);
    sess.docScriptId = (added && added.identifier) || '';
    sess.version = version;
    sess.token = tk;
    logLine(`[CraftKit] Injected v${version} -> ${target.url}`);
  } finally {
    if (!WATCH) {
      try { sess.ws.close(); } catch {}
      sessions.delete(target.id);
    }
  }
}

let sawStudio = false;
let missCount = 0;

async function syncAll(force = false) {
  const res = build({ force });
  const src = fs.readFileSync(res.out, 'utf8');
  let targets = [];
  try {
    targets = await getTargets();
    sawStudio = true;
    missCount = 0;
    await ensureBrowserFetch();
  } catch {
    if (AUTO_EXIT) {
      missCount++;
      // Studio closed -> exit cleanly after ~15s (6 polls); or if never opened after 90s (36 polls)
      if ((sawStudio && missCount >= 6) || (!sawStudio && missCount >= 36)) {
        logLine('[CraftKit] Studio exited, stopping silent background daemon cleanly.');
        cleanExit(0);
      }
    }
    return;
  }
  const pages = targets.filter((t) =>
    t.type === 'page' && t.webSocketDebuggerUrl && isTrustedStudioUrl(t.url || '')
  );
  const liveIds = new Set(pages.map((p) => p.id));
  for (const [id, sess] of [...sessions.entries()]) {
    if (!liveIds.has(id)) {
      try { sess.ws.close(); } catch {}
      sessions.delete(id);
    }
  }

  const curBridgeToken = readBridgeToken();
  for (const p of pages) {
    const prev = sessions.get(p.id);
    if (!force && prev && !prev.closed && prev.version === res.version) {
      // Verify live window.__EM_BUNDLE_V and keep dynamic .bridge-token synced + revocable + new-doc synchronized (F07 / P1-06)
      let liveVer = '';
      let liveTk = '';
      try {
        const chk = await prev.send('Runtime.evaluate', { expression: 'JSON.stringify({v:window.__EM_BUNDLE_V||"",tk:window.__EM_BRIDGE_TOKEN__||""})', returnByValue: true }, 2000);
        const st = JSON.parse(String(chk?.result?.value || '{}'));
        liveVer = String(st.v || '');
        liveTk = String(st.tk || '');
      } catch {
        prev.version = '';
      }
      if (liveVer === res.version) {
        if (liveTk !== curBridgeToken || prev.token !== curBridgeToken) {
          try {
            await prev.send('Runtime.evaluate', {
              expression: `window.__EM_BRIDGE_PORT__=${JSON.stringify(BRIDGE_PORT)};window.__EM_BRIDGE_TOKEN__=${JSON.stringify(curBridgeToken)};try{window.EM&&window.EM.probeBridge&&window.EM.probeBridge();}catch(_){}`,
              returnByValue: true,
            }, 2000);
            // P1-06: 同步刷新新文档注册脚本，确保后续刷新或切页拿到最新令牌而非旧快照
            const refreshedPayload = buildPayload(src, res.version, curBridgeToken);
            if (prev.docScriptId) {
              try { await prev.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: prev.docScriptId }, 5000); } catch {}
              prev.docScriptId = '';
            }
            const added = await prev.send('Page.addScriptToEvaluateOnNewDocument', { source: refreshedPayload }, 8000);
            prev.docScriptId = (added && added.identifier) || '';
            prev.token = curBridgeToken;
          } catch {}
        }
        continue;
      }
    }
    try { await injectTarget(p, src, res.version); }
    catch (e) { logLine(`[CraftKit] Inject warning (${p.url}): ${e.message}`); }
  }
}

assetBaseUrl = await startSpriteServer();
logLine(`[CraftKit] Watching eufyMake Studio CDP on 127.0.0.1:${PORT} (watch=${WATCH}, autoExit=${AUTO_EXIT})`);
await syncAll(true);
if (WATCH) {
  setInterval(() => { syncAll(false).catch(() => {}); }, 2500);
}
