# Changelog

## v1.0.2 — Magic Eraser Edge Decontamination (PS-Style)

### Enhancements
- **Magic Eraser (`magic-eraser.js` v2.1.0 & Web Offline Companion)**: Added Photoshop-style **边缘净化 (Decontaminate Colors)** working directly alongside **容差 (Tolerance)** and **羽化 (Feather)**:
  - **Auto-decontaminate on erase**: Enabled by default (`0–100%` strength slider, default `70%`); uses outward multi-ring foreground color diffusion (`decontaminateImageData`) + collinear foreground-to-background spill gating to eliminate white/chroma-key halos on both feathered semi-transparent fringes and 1px opaque anti-aliased rims — preserving alpha 100%, keeping solid interior pixels untouched, and protecting intentional contrasting outlines (e.g. black lineart on white backgrounds). Also runs at full resolution on 12MP–36MP reprojected images.
  - **1-click standalone `净化边缘` / `净化现有边缘` action**: Cleans residual edge halos on already-cutout transparent PNGs without re-erasing, integrated into the undo stack.
  - **Web Offline Companion (`web/`)**: Upgraded Magic Eraser feathering to full separable box-blur masking and synced identical edge decontamination controls & standalone button.
- **MV3 Extension (`extension/`)**: Rebuilt `extension/dist/` (`v1.0.2`) with `magic-eraser.js` v2.1.0 included.

## v1.0.1 — Bugfix Patch

### Fixes
- **Real-Edge Snap & Dust Trim (`tight-bounds.js`)**: Fixed manual trim buttons (`去杂并裁紧` / `仅裁空边`) staying greyed out on precision parts with narrow transparent borders (e.g. `8–20px` / `<2.5%` margins) by separating `canTrim` (`≥2px` real empty margin) from the `2.5%/3.5%` auto-popup threshold, removing `+extra` over-padding on full-res bounding boxes, lowering ghost-alpha detection to `>0` pixels, and displaying exact trimmable pixel + mm counts.
- **Toast Layering (`em-plugin-runtime.js`)**: Elevated global `EM.toast()` into a top-level `#em-global-toast-top` container (`z-index: 2147483640`, cleaned on dispose) so feedback and error hints are never hidden underneath open floating/docked plugin panels (`z-index: 2147483085–2147483118`).
- **Precision Registration Align (`snap-align.js`)**: Fixed `fetchVisionJson()` discarding structured JSON `{ ok: false, error }` responses on non-2xx bridge replies (which falsely showed "二次套印需本地视觉引擎" even when the local GPU vision engine was running and returning a blank-substrate rejection), separated `401/403` auth errors from offline bridge errors, and mirrored diagnostic errors into the panel's inline `diagNote` bar.
- **MV3 Extension (`extension/`)**: Rebuilt `extension/dist/` (`v1.0.1`) with all three fixes included.

## v1.0.0 — Initial Public Open-Source Release

### Core Desktop Plugin Suite (Lite — Zero GPU, Zero Python)
- **Anko Live2D & E-Bo Desktop Buddy (`mascot-buddy.js` v1.7.3)**: Interactive WebGL2 rigged Live2D companion (`@ikijs` MIT runtime statically bundled with zero runtime HTTP `eval`), Anko Chibi, Anko Full Portrait, Compact E-Bo, and Minimal Pill across 4 sizes with live status bubbles and Focus-mode auto-sleep.
- **Precision Registration Align (`snap-align.js`, Beta)**: Guided 3-step bed-snapshot alignment supporting rectangles, circles, ellipses, polygons, and Studio Groups, hollow magnetic anchor pins, `0.01–0.50mm` lossless micro-bleed, X-Ray/neon outline/red-cyan blink overlays, and 16× optical corner/ring loupes.
- **Real-Edge Snap & Dust Trim (`tight-bounds.js`)**: Separate real-pixel magnetic snapping (including hollow-frame inner snapping and `0/2/3/5mm` tiling) and atomic alpha-dust cleanup synced with paired heightmaps.
- **Snapshot Vault & Abort Recovery (`snapshot-vault.js` v1.8.2, Hardware Risk)**: 1-click aborted-print snapshot recovery and 3 local fixture slots (`.emsnap.json` export/import), guarded by a hot-reload-persistent fail-closed safety kernel enforcing live printer SN matching, strict decimal laser height parsing, single-use atomic print permits, and 3-stage confirmation modals.
- **Multi-Color Canvas Backdrop (`canvas-bg.js`)**: 8-color inspection backdrop switcher (`Alt+B` quick cycle + right-click swatch bar including transparent checkerboard, pure black, chroma green, and peach pink) with automatic pure-white restoration on print, export, and snapshot.
- **Offline PSD Layered Import (`psd-layers.js`), Magic Eraser (`magic-eraser.js`), HD Export (`hd-export.js`)**: Browser-local 8-bit PSD splitting (preserving masks & visibility; upgrades to PSB/16-bit/Smart Objects with optional Pro Photoshop bridge), feathered in-canvas knockout with undo stack, and 300–1200 DPI lossless PNG export.
- **Speed & Focus Canvas (`perf-focus.js`), Global Community Hub & Lenticular Lab (`global-hub.js`), 3-Tab Console & Custom Hotkeys (`em-plugin-runtime.js` v0.7.1, `soft-ultra-unlock.js` v1.2.2)**: Idle 3D render pause, `Alt+H` focus workspace, built-in Lenticular Lab shortcut & CN/US/EU public gallery switcher, unified 3-tab Console (`Ctrl+Shift+P` / `Cmd+Shift+P`), and opt-in Soft-White Ultra-Quality Unlock (OFF by default).

### Opt-In Experimental 3D Relief Tools (OFF by Default — Labs Risk Confirmation)
- **Experimental Labs Gate (`em_lab_relief_ack_v1`)**: Both **Heightmap Sculptor (`magic-height.js`)** and **Local RTX 3D Relief Forge (`craft-forge.js`)** ship **OFF by default** and live inside `Console → Tools → 🧪 Experimental Labs`; users must explicitly acknowledge the experimental 3D relief risk & disclaimer before enabling either tool (revoking immediately disables & closes both).
- **Heightmap Sculptor (`magic-height.js`, Zero GPU)**: Upgrades Studio's native heightmap editor with grayscale/color-overlay/heatmap views, color-keyed & dual-gated contour magic wand selection, tolerance brush, floating color reference window, smoothed 3D print preview, and free 3D viewport panning.
- **Local RTX 3D Relief Forge (`craft-forge.js` + `desktop/pro/relief_engine.py`, Optional NVIDIA Pro)**: Pure-geometry portrait & background-separated 3D heightmap generation (StableNormal + DepthPro, 53° slope cap, oversized-scale notice) plus optional Local AI Upscaler (`img-enhance.js`), 1-click Vision Auto-Align, and native Photoshop bridge via `desktop/pro/Start-CraftKit-Pro.cmd`.

### Official Web Editor MV3 Extension & Zero-Install Offline Web Companion
- **Chrome / Edge MV3 Extension (`extension/`, Chrome/Edge ≥ 111)**: Built from shared `desktop/host/plugin-catalog.mjs` with `permissions: []`, zero `host_permissions`, zero loopback requests, exact enumerated `web_accessible_resources`, and strictly the 9 pure-frontend zero-hardware plugins scoped to official MakeItReal `/editor/2d` routes.
- **Web Offline Pre-Press Companion (`web/index.html`)**: 100% browser-local batch trim, magic eraser, mm micro-bleed, PNG DPI tagging, offline PSD `.zip` splitter, and heightmap 3D preview.

### Security, Launchers & Release Scope
- **Zero Binary Patching & Hardened Launchers**: Loopback-only (`127.0.0.1`) CDP injection with mandatory Host/Origin validation, 256-bit per-session bridge auth tokens (`0600`), zero runtime HTTP `eval`, Authenticode + SHA-256 verified Windows portable Node bootstrap (`desktop/start-studio.ps1`), SHA-256 + `codesign` verified macOS experimental bootstrap (`desktop/start-studio-mac.sh`), pinned SHA-256 Pro model downloads (`desktop/pro/setup-pro.ps1`), and hardened `install.ps1` / `install.sh`.
- **License & Legal Clarity**: All original v1.0 source code licensed under **MIT License** (`LICENSE`), with complete third-party attributions (`THIRD_PARTY_NOTICES.md`) and bilingual disclaimer (`DISCLAIMER.md`).
- **Deferred to Future Major Release (Preview Only)**: High-risk experimental Layered 3D Color / Pure-2D Z-Locked Micro-Slicer is intentionally excluded from v1.0 source code and previewed only in the README roadmap pending further physical validation.
