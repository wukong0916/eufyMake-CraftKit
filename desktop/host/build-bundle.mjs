#!/usr/bin/env node
/**
 * build-bundle.mjs — Desktop CDP bundle builder (delegates to shared plugin-catalog.mjs).
 * Preserves all 14 desktop plugins and strict CRITICAL_PLUGINS (__emCriticalReady) safety gates.
 * Exports compose() & build() for em_inject.mjs hot-reload.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeBundle } from './plugin-catalog.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'runtime', 'em-bundle.gen.js');

/* Retired / deferred plugins (excluded from v1.0 public open-source release):
 *   - edge-wall-color.js: high-risk experimental layered 3D color micro-slicer — previewed only for a future major release.
 *   - ink-channels.js: shelved after official Studio updates & ZZXlab/AnkerMake-PhotoHub ink-channel tooling
 *   - lineart-forge.js, img-doctor.js, img-upscale.js, ps2026-bridge.js, ui-kit.js, fps-hud.js, bridge-stats.js:
 *     merged into active plugins or retired prior to open-source release.
 */

export function compose() {
  return composeBundle({ target: 'desktop', desktopDir: ROOT });
}

export function build({ force = false } = {}) {
  const { src, missing, version } = compose();
  let changed = true;
  if (!force && fs.existsSync(OUT) && fs.readFileSync(OUT, 'utf8') === src) changed = false;
  if (changed) fs.writeFileSync(OUT, src);
  return { out: OUT, bytes: Buffer.byteLength(src), version, changed, missing };
}

const isMain = (() => {
  try { return process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  try {
    const r = build();
    console.log(
      'bundle ->', r.out, (r.bytes / 1024).toFixed(1) + 'KB',
      'version=' + r.version,
      r.changed ? '(written)' : '(unchanged)'
    );
  } catch (e) {
    console.error('[build-bundle] FAILED:', e && e.message ? e.message : e);
    process.exit(1);
  }
}
