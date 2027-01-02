#!/usr/bin/env node
/**
 * build-extension.mjs — Builds the Official Web Editor Companion Chrome/Edge MV3 Extension
 * into `extension/dist/` using the single-source `desktop/host/plugin-catalog.mjs`.
 *
 * Security & Compliance invariants (GPT B1–B8):
 *   - permissions: [] (zero privileged Chrome APIs), no host_permissions
 *   - minimum_chrome_version: "111" (static MV3 world: "MAIN" content script support)
 *   - all_frames: false, strictly matched to official MakeItReal /editor/2d paths
 *   - web_accessible_resources enumerates exact static sprite/anko.iki filenames (zero wildcards, zero JS)
 *   - bundles LICENSE and THIRD_PARTY_NOTICES.md inside dist/
 *   - never reads desktop/runtime/em-bundle.gen.js; always composes fresh from source catalog
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { composeBundle, scanStaticAssetsManifest, WEB_EXT_ORDER, WEB_EXT_EXCLUDED } from '../desktop/host/plugin-catalog.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DESKTOP_DIR = path.join(REPO_ROOT, 'desktop');
const RT_DIR = path.join(DESKTOP_DIR, 'runtime');
const DIST_DIR = path.join(HERE, 'dist');

const APPROVED_ORIGINS = [
  'https://makeitreal-beta.eufymake.com',
  'https://makeitreal-beta.eufymake.com.cn',
  'https://makeitreal.eufymake.com',
  'https://makeitreal.eufymake.com.cn',
];

const EDITOR_MATCHES = APPROVED_ORIGINS.flatMap((o) => [`${o}/editor/2d`, `${o}/editor/2d/*`]);
const WAR_MATCHES = APPROVED_ORIGINS.map((o) => `${o}/*`);

function copyFileEnsured(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

export function buildExtension() {
  const manifestData = scanStaticAssetsManifest(RT_DIR);
  const composed = composeBundle({
    target: 'web-ext',
    desktopDir: DESKTOP_DIR,
    staticManifest: manifestData,
  });

  // Full-file V8 syntax verification before emitting dist/
  new vm.Script(composed.src, { filename: 'craftkit-web-bundle.gen.js' });

  // Clean and recreate dist/
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  // 1. Content scripts
  copyFileEnsured(path.join(HERE, 'boot-isolated.js'), path.join(DIST_DIR, 'boot-isolated.js'));
  fs.writeFileSync(path.join(DIST_DIR, 'craftkit-web-bundle.gen.js'), composed.src, 'utf8');

  // 2. Icons (reuse official Anko icon)
  const srcIcon = path.join(REPO_ROOT, 'docs', 'icon.png');
  if (!fs.existsSync(srcIcon)) throw new Error('Missing docs/icon.png');
  copyFileEnsured(srcIcon, path.join(DIST_DIR, 'icons', 'icon128.png'));

  // 3. Static assets (strictly enumerated image sprites + anko.iki, ZERO .js files!)
  let totalAssetBytes = 0;
  for (const rel of manifestData.assetRelPaths) {
    if (/\.js$/i.test(rel)) throw new Error(`Refusing to expose JS asset in WAR: ${rel}`);
    const src = path.join(RT_DIR, rel);
    const dst = path.join(DIST_DIR, rel);
    if (!fs.existsSync(src)) throw new Error(`Missing static asset: ${src}`);
    copyFileEnsured(src, dst);
    totalAssetBytes += fs.statSync(src).size;
  }

  // 4. Licensing & third-party notices (GPT B8)
  copyFileEnsured(path.join(REPO_ROOT, 'LICENSE'), path.join(DIST_DIR, 'LICENSE'));
  copyFileEnsured(path.join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), path.join(DIST_DIR, 'THIRD_PARTY_NOTICES.md'));

  // 5. MV3 manifest.json (strictly least-privilege, exact WAR filenames)
  const manifestJson = {
    manifest_version: 3,
    name: 'eufyMake CraftKit - Official Web Editor Companion',
    short_name: 'CraftKit Web',
    version: '1.0.2',
    description: 'Zero-hardware pre-press & canvas productivity suite for the official MakeItReal / eufyMake Web 2D Editor (9 pure-frontend plugins + Anko Live2D).',
    minimum_chrome_version: '111',
    icons: {
      '128': 'icons/icon128.png',
    },
    permissions: [],
    content_scripts: [
      {
        matches: EDITOR_MATCHES,
        js: ['boot-isolated.js'],
        run_at: 'document_start',
        world: 'ISOLATED',
        all_frames: false,
      },
      {
        matches: EDITOR_MATCHES,
        js: ['craftkit-web-bundle.gen.js'],
        run_at: 'document_idle',
        world: 'MAIN',
        all_frames: false,
      },
    ],
    web_accessible_resources: [
      {
        resources: manifestData.assetRelPaths,
        matches: WAR_MATCHES,
      },
    ],
  };

  fs.writeFileSync(path.join(DIST_DIR, 'manifest.json'), JSON.stringify(manifestJson, null, 2) + '\n', 'utf8');

  return {
    distDir: DIST_DIR,
    version: composed.version,
    bundleBytes: Buffer.byteLength(composed.src),
    assetCount: manifestData.assetRelPaths.length,
    assetBytes: totalAssetBytes,
    plugins: WEB_EXT_ORDER,
    excluded: WEB_EXT_EXCLUDED,
  };
}

const isMain = (() => {
  try { return process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  try {
    const r = buildExtension();
    console.log(
      `[extension] built -> ${r.distDir}\n` +
      `  bundle: ${(r.bundleBytes / 1024).toFixed(1)} KB (version=${r.version}, ${r.plugins.length} plugins)\n` +
      `  assets: ${r.assetCount} files (${(r.assetBytes / (1024 * 1024)).toFixed(2)} MiB, exact WAR allowlist)`
    );
  } catch (e) {
    console.error('[build-extension] FAILED:', e && e.message ? e.message : e);
    process.exit(1);
  }
}
