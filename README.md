<div align="center">
  <img src="./docs/icon.png" alt="eufyMake CraftKit Icon" width="84" />
  <h1>eufyMake CraftKit</h1>
  <p><strong>Zero-Binary-Patch Plugin Suite for eufyMake / Anker Make Studio &amp; Cross-Platform Offline Companion</strong></p>
  <p>
    <a href="./README_CN.md">中文文档</a> ·
    <a href="#download-quickstart">Quick Start</a> ·
    <a href="#workflow-demos">Live Demos</a> ·
    <a href="#plugin-gallery">All Plugins</a> ·
    <a href="#hardware-risks">Risks &amp; License</a> ·
    <a href="https://wukong0916.github.io/eufyMake-CraftKit/">Web Companion</a> ·
    <a href="./CHANGELOG.md">Changelog</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/eufyMake%20Studio-5.0.5%20~%205.2.4-16a34a" alt="Studio 5.0.5-5.2.4" />
    <img src="https://img.shields.io/badge/Zero%20Binary%20Patch-CEF%20CDP-6366f1" alt="Zero Patch" />
    <img src="https://img.shields.io/badge/License-MIT-10b981" alt="MIT License" />
    <img src="https://img.shields.io/badge/eufyMake%20QQ%20Group-739909067-12B7F5" alt="eufyMake User QQ Group 739909067 (Not group owner)" />
  </p>
  <img src="./docs/images/banner-craftkit.png" alt="eufyMake CraftKit Hero Banner — Anko & E-Bo" width="100%" />
</div>

> **TL;DR**: Attaches purely in memory over loopback CEF CDP (`127.0.0.1:9230`) — **never modifies official Studio binaries and reverts cleanly on exit** — adding bed-snapshot registration, real-edge snap & dust trim, transparent/black edge check, snapshot abort recovery, offline PSD import, Anko Live2D buddy, and opt-in experimental 3D relief tools. Safely falls back to native paths if future Studio updates alter frontend signatures.

---

<a id="download-quickstart"></a>
## ⚡ Download & Quick Start (Pick One Setup)

| Edition | Best For | Instant Launch |
| :--- | :--- | :--- |
| **Desktop Lite *(Recommended)*** | 99% of Win / Mac users *(zero GPU, zero Python)* | **`Code → Download ZIP`**, extract, then double-click [`Start-CraftKit.cmd`](./desktop/Start-CraftKit.cmd) (Win) or [`Start-CraftKit-Mac.command`](./desktop/Start-CraftKit-Mac.command) (Mac) |
| **Desktop Pro *(Optional)*** | NVIDIA CUDA GPU (8GB+) or local Photoshop | In the same folder, double-click [`Start-CraftKit-Pro.cmd`](./desktop/pro/Start-CraftKit-Pro.cmd) ([Pro Guide](./desktop/pro/README_PRO.md)) |
| **Chrome / Edge Web Extension** | Official Web 2D Editor *(9 pure-frontend plugins)* | Download the `WebExt` ZIP from [Releases](https://github.com/wukong0916/eufyMake-CraftKit/releases/latest) and load unpacked ([Extension Guide](./extension/README_EXT.md)) |
| **Web Offline Companion** | macOS / iPad / standalone prep machines | [Launch Online](https://wukong0916.github.io/eufyMake-CraftKit/) or double-click [`web/index.html`](./web/index.html) *(100% browser-local)* |

> Once launched, press **`Ctrl+Shift+P`** (`Cmd+Shift+P` on macOS) or click the bottom-left **Anko buddy** to open the Console. GPU-only buttons stay cleanly hidden without Pro.

<details>
<summary><strong>🤖 Unfamiliar with GitHub or Terminals? Expand &amp; Copy This Prompt to Your AI Assistant</strong></summary>

Paste this prompt into Antigravity, Cursor, Claude Code, Codex, ChatGPT, or any coding assistant:

```text
Please help me download and launch eufyMake-CraftKit:
https://github.com/wukong0916/eufyMake-CraftKit

Follow these steps and confirm with me before risky actions:
1. Check my OS and installed eufyMake / Anker Make Studio path,
   and confirm whether I only need Lite Mode (zero GPU, zero Python)
   or also the optional Pro Extension (NVIDIA GPU / local Photoshop).
2. Clone or extract the repo into a clean folder (e.g.
   eufyMake-CraftKit in my home directory) without modifying any
   official Studio installation files.
3. Confirm no active print job is running, then launch the right
   script: desktop/Start-CraftKit.cmd on Windows (optional shortcut:
   desktop/创建桌面快捷方式.cmd) or desktop/Start-CraftKit-Mac.command
   on macOS.
4. Show me how to open the Console via Ctrl+Shift+P (Cmd+Shift+P on
   Mac) or the Anko icon, and highlight the safety notes for Snapshot
   Vault, Soft-White Unlock, and Experimental 3D Relief (OFF by
   default inside Console → Tools → Labs).
```

</details>

<details>
<summary><strong>📦 Expand: Full Install Guide (Windows / macOS / Chrome &amp; Edge / CLI Scripts)</strong></summary>

1. **Windows Lite**:
   - Extract ZIP and double-click [`desktop/Start-CraftKit.cmd`](./desktop/Start-CraftKit.cmd). If Node.js 22+ is missing, it auto-fetches portable `node.exe` verified by **OpenJS Authenticode + `SHASUMS256.txt` SHA-256** (no admin rights, no registry edits).
   - Never force-closes a running Studio without confirmation (protecting active prints); watcher exits automatically 15s after Studio closes.
   - Optional desktop shortcut with Anko icon: [`desktop/创建桌面快捷方式.cmd`](./desktop/创建桌面快捷方式.cmd); manual daemon stop: [`desktop/Stop-CraftKit.cmd`](./desktop/Stop-CraftKit.cmd).
2. **macOS Lite (🧪 Experimental · Untested on Real Mac)**:
   - Quit Studio (`Cmd+Q`) and double-click [`desktop/Start-CraftKit-Mac.command`](./desktop/Start-CraftKit-Mac.command) (or `./desktop/start-studio-mac.sh`). Auto-detects Homebrew/nvm/fnm/volta/mise/asdf Node 22+ or downloads **SHA-256 + Apple Developer ID `codesign`** verified portable Node 22 (Apple Silicon / Rosetta 2 aware).
3. **Optional Pro Extension**:
   - Double-click [`desktop/pro/Start-CraftKit-Pro.cmd`](./desktop/pro/Start-CraftKit-Pro.cmd) for guided `.venv` creation, SHA-256 verified model setup, and live hot-unlock of Local RTX 3D Relief Forge, AI Upscaler, Vision Auto-Align, and local Photoshop bridge ([`desktop/pro/README_PRO.md`](./desktop/pro/README_PRO.md)).
4. **Official Web Editor MV3 Extension (Chrome / Edge ≥ 111)**:
   - Download the prebuilt `WebExt` ZIP from [Releases](https://github.com/wukong0916/eufyMake-CraftKit/releases/latest) (or run `node extension/build-extension.mjs` to build `extension/dist/`).
   - **Chrome**: `chrome://extensions` → top-right **Developer mode** → **Load unpacked** (not Pack) → select folder.
   - **Edge**: `edge://extensions` → left-sidebar **Developer mode** → **Load unpacked** → select folder.
   - Open the official Web 2D Editor (`makeitreal-beta.eufymake.com/editor/2d` or `.cn`; press `F5` once if navigated from homepage). Full details in [`extension/README_EXT.md`](./extension/README_EXT.md).
5. **Hardened CLI Bootstrap Scripts (Inspect Before Running · Pinned Ref)**:
   Auditable [`install.ps1`](./install.ps1) and [`install.sh`](./install.sh) refuse dirty/symlinked targets and enforce anti-zip-slip & optional SHA-256 verification. Do not pipe moving `main` directly — download, inspect, and run against a pinned tag:
   ```powershell
   # Windows PowerShell
   irm https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.2/install.ps1 -OutFile install.ps1
   notepad .\install.ps1
   .\install.ps1 -Repo "wukong0916/eufyMake-CraftKit" -Ref "v1.0.2"
   ```
   ```bash
   # macOS Terminal (Experimental)
   curl -fsSL https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.2/install.sh -o install.sh
   less install.sh
   CRAFTKIT_REPO="wukong0916/eufyMake-CraftKit" CRAFTKIT_REF="v1.0.2" bash install.sh
   ```

</details>

<details>
<summary><strong>🧭 Expand: Platform Status, Mobile Notes &amp; Multi-Brand UV Roadmap (xTool / Changlang)</strong></summary>

- **Windows 10/11**: Multi-PC verified on live Studio `5.0.5–5.2.4`.
- **macOS (Experimental)**: Follows official Universal bundle & Apple Developer ID signing rules, **not yet physically tested on a real Mac**; zero-install [`web/index.html`](./web/index.html) works immediately.
- **Mobile (iOS / Android)**: Official mobile apps are OS-signed/sandboxed and should not be injected via APK repackaging; use [Web Offline Companion](https://wukong0916.github.io/eufyMake-CraftKit/) in any mobile browser and sync via your official account.
- **🥞 Multi-Brand UV Printer Roadmap (Planned)**: Future roadmap aims to extend generic pre-press plugins to additional desktop UV printers such as **xTool** and **Changlang (长朗)** as hardware & community contributions allow.

</details>

---

<a id="workflow-demos"></a>
## 🎬 Live Workflow Demos

<div align="center">
  <img src="./docs/images/demo-prepress-workflow.gif" alt="Real Snapshot UV Pre-Press Workflow Live Demo" width="96%" />
  <br />
  <sub><b>Live Pre-Press Capture</b>: Real camera bed snapshot → hollow-pin registration → X-Ray / neon outline / 4-corner 16× optical loupe → lossless micro-bleed → real-edge snap &amp; trim → checkerboard/black edge check → snapshot vault &amp; Alt+H Focus Canvas</sub>
</div>

<br />

<div align="center">
  <img src="./docs/images/plugins/09-magic-height-portrait.jpg" alt="3D Relief Generation and Heightmap Sculptor Real Portrait Showcase" width="96%" />
  <br />
  <sub><b>Experimental 3D Relief &amp; Portrait Heightmap Sculptor</b>: Local RTX geometry heightmap → <code>Relief Sculptor v5.4</code> color-keyed magic wand isolating jacket, tie &amp; belt buckle → floating color reference + real-time smoothed 3D preview (<b>OFF by default; unlock in <code>Console → Tools → 🧪 Labs</code></b>)</sub>
</div>

> 💡 **3D Relief Scale Note**: UV relief thickness is physically capped at `5 mm`. High-res images imported at full bed width (`335 mm`) have a shallow height-to-width ratio and appear flat; for crisp depth on badges/standees, scale artwork to **`60–140 mm`** (the panel also displays an automatic oversized notice).

<a id="upcoming-preview"></a>
### 🔮 Upcoming Major Release Preview · Layered 3D Color Micro-Slicer *(Preview Only — Not in v1.x)*

> High-risk low-level slice rewriting (pure-2D Z-locked anti-banding + conformal sidewall coloring) is sensitive to substrate warp, ink-batch thickness, and W↔C registration. To protect first-release users' hardware, **v1.x does NOT include its source code or slicing hook** — shown below as an R&D preview from our physical eufyMake E1 testbed for a future major update.

| Live eufyMake E1 Bed Mid-Print: Pure-White Core + Conformal Color Shell | Live Slice Cross-Section & Sidewall Coloring Preview |
| :---: | :---: |
| <img src="./docs/images/preview-layered-color-print.jpg" alt="Real eufyMake E1 Bed Mid-Print Layered 3D Color Test" width="100%" /> | <img src="./docs/images/demo-slicer-workflow.gif" alt="Layered 3D Color Slicer Preview Demo" width="100%" /> |

---

<a id="plugin-gallery"></a>
## 🧩 All Plugins at a Glance *(Expand Galleries Below for Full Screenshots)*

| Plugin | What It Does | Tier / Default |
| :--- | :--- | :--- |
| **Anko Live2D & E-Bo Buddy** (`mascot-buddy.js`) | Interactive WebGL2 buddy (5 skins · 4 sizes), quick Console launcher & print status bubbles | Lite & Web Ext · ON |
| **Precision Registration Align** (`snap-align.js`) | Bed-snapshot alignment for shapes & Groups, hollow magnetic pins, `0.01–0.50mm` micro-bleed & 16× loupes | Lite & Web Ext · `Beta` |
| **Real-Edge Snap & Dust Trim** (`tight-bounds.js`) | Visible-pixel snapping (incl. hollow frames & `0/2/3/5mm` tiles) + alpha margin/dust trim synced with heightmap | Lite & Web Ext · ON |
| **Snapshot Vault & Recovery** (`snapshot-vault.js`) | 1-click aborted-print snapshot rescue + 3 local fixture slots (`.emsnap.json`) with SN-locked safety kernel | Lite · `⚠️ Hardware Risk` |
| **Canvas Background Switch** (`canvas-bg.js`) | `Alt+B` / right-click 8-color edge check (checkerboard & pure black); auto-restores pure white on print/export | Lite & Web Ext · ON |
| **Offline PSD Layer Import** (`psd-layers.js`) | Browser-local 8-bit PSD splitter (masks & layout); upgrades to PSB/16-bit/Smart Objects with Pro PS bridge | Lite & Web Ext · ON |
| **Magic Eraser & HD Export** (`magic-eraser` / `hd-export`) | In-canvas feathered knockout with PS-style edge decontamination & undo + 300–1200 DPI lossless PNG export | Lite & Web Ext · ON |
| **Focus View / Global Hub / Console** | Idle 3D pause, `Alt+H` focus mode, Lenticular Lab & CN/US/EU galleries, `Ctrl+Shift+P` hotkey Console | Lite · ON |
| **Soft-White Ultra Unlock** (`soft-ultra-unlock.js`) | Removes Studio's Ultra-Quality cap on soft white (`WF`); thick reliefs risk blistering | Lite · `⚠️ OFF by default` |
| **Heightmap Sculptor** (`magic-height.js`) | Color/contour magic wand, floating color reference, grayscale/heatmap overlays & smoothed 3D preview | Lite & Web · `🧪 OFF by default` |
| **Local RTX 3D Relief Forge** (`craft-forge.js`) | Portrait-specialized & background-separated pure-geometry 3D heightmaps (53° slope cap) | Pro GPU · `🧪 OFF by default` |
| **Local AI Upscaler & Vision Align** (`img-enhance.js`) | Real-ESRGAN / AnimeSharp upscaling (up to 6144px) + 1-click vision auto-align | Pro GPU · Optional |

<details>
<summary><strong>🖼️ Gallery 1/3: Everyday Core Plugins (Anko Buddy · Registration Align · Real-Edge Trim · Snapshot Vault · Canvas Backdrop)</strong></summary>

#### 1. Anko Live2D & E-Bo Desktop Buddy (`mascot-buddy.js`)
5 skins (**Anko Live2D WebGL2**, **Anko Chibi**, **Anko Portrait**, **Compact E-Bo**, **Minimal Pill**) × 4 sizes; live status notifications and automatic Focus-mode sleep.
<img src="./docs/images/plugins/15-mascot-buddy.png" alt="Anko Live2D, Anko Chibi, Anko Portrait and Compact E-Bo" width="100%" />

#### 2. Precision Registration Align (`snap-align.js`) `🧪 Beta`
Guided 3-step registration (**Rough Place → Micro-Bleed → Pixel Check**) with Groups support, hollow magnetic pins, X-Ray/neon outline/red-cyan blink & 16× optical loupes *(Pro bridge adds vision auto-align)*.
<img src="./docs/images/plugins/02-snap-align.png" alt="Precision Registration Align on Real Bed Snapshot" width="100%" />

| 3. Real-Edge Snap & Dust Trim (Inner-Hole Snap + Heightmap Sync) | 4. Snapshot Vault & Abort Recovery (3 Fixture Slots + SN Guard) |
| :---: | :---: |
| <img src="./docs/images/plugins/03-tight-bounds.png" alt="Real-Edge Snap and Dust Cleanup" width="100%" /> | <img src="./docs/images/plugins/04-snapshot-vault.png" alt="Snapshot Vault and Recovery" width="100%" /> |

#### 5. Canvas Background Switch (`canvas-bg.js`)
Left-click or `Alt+B` cycles white / transparent checkerboard / dark / pure black; right-click opens the full 8-color swatch bar. Viewport-only — **prints, exports, and snapshots always revert to pure white**.
<img src="./docs/images/plugins/05-canvas-bg.png" alt="Canvas Background Switch — Transparent Checkerboard and Pure Black" width="100%" />

</details>

<details>
<summary><strong>🖼️ Gallery 2/3: Productivity &amp; Workspace Tools (Offline PSD · Magic Eraser · HD Export · Focus View · Global Hub · Console)</strong></summary>

#### 6. PSD Layered Import (`psd-layers.js`)
Built-in offline JS 8-bit PSD parser preserving masks & positions; connects to optional Pro Photoshop bridge for PSB, 16-bit, and Smart Objects.
<img src="./docs/images/plugins/06-psd-layers.png" alt="PSD Layered Import" width="100%" />

| 7. Magic Eraser (In-Canvas Feathered Knockout + Undo) | 8. HD Export (300–1200 DPI Lossless PNG & PS Handoff) |
| :---: | :---: |
| <img src="./docs/images/plugins/07-magic-eraser.png" alt="Magic Eraser" width="100%" /> | <img src="./docs/images/plugins/08-hd-export.png" alt="HD Export" width="100%" /> |

| 9. Speed & Focus View (Idle 3D Pause · Alt+H Focus) | 10. Global Hub & Lenticular Lab (CN/US/EU Public Galleries) |
| :---: | :---: |
| <img src="./docs/images/plugins/12-perf-focus.png" alt="Speed and Focus Canvas" width="100%" /> | <img src="./docs/images/plugins/13-global-hub.png" alt="Global Hub and Lenticular Lab" width="100%" /> |

#### 11. 3-Tab Console, Custom Hotkeys & Soft-White Unlock (`em-plugin-runtime.js` + `soft-ultra-unlock.js`)
`Ctrl+Shift+P` / `Cmd+Shift+P` manages plugin toggles, buddy skins, custom shortcuts, Labs risk gating, unstuck-canvas recovery, and opt-in Soft-White Ultra Unlock (OFF by default).
<img src="./docs/images/plugins/14-console-hotkeys.png" alt="CraftKit 3-Tab Console and Custom Hotkeys" width="100%" />

</details>

<details>
<summary><strong>🖼️ Gallery 3/3: Experimental 3D Relief, Pro AI Upscaler &amp; Web Offline Companion</strong></summary>

> **How to Enable**: Both `craft-forge.js` and `magic-height.js` are **OFF by default** inside `Console → Tools → 🧪 Experimental Labs` after explicit risk confirmation (Pro setup in [`desktop/pro/README_PRO.md`](./desktop/pro/README_PRO.md)).

| 12. Heightmap Sculptor (`magic-height.js`) `🧪 OFF by Default` | 13. Local RTX 3D Relief Forge (`craft-forge.js`) `🧪 OFF by Default` |
| :---: | :---: |
| <img src="./docs/images/plugins/09-magic-height-portrait.jpg" alt="Heightmap Sculptor Live Portrait Selection" width="100%" /> | <img src="./docs/images/plugins/10-craft-forge.png" alt="3D Relief Forge" width="100%" /> |

| 14. Multi-View Sculptor Inspector (Grayscale / Overlay / Heatmap) | 15. Local AI Upscaler (`img-enhance.js` · Pro) |
| :---: | :---: |
| <img src="./docs/images/plugins/09-magic-height.png" alt="Heightmap Sculptor Multi-View" width="100%" /> | <img src="./docs/images/plugins/11-img-enhance.png" alt="Local AI Upscaler" width="100%" /> |

#### Cross-Platform Zero-Install Web Offline Companion (`web/index.html`)
100% browser-local (zero uploads): batch dust trim, magic eraser, mm micro-bleed, PNG DPI tagging, offline PSD `.zip` splitting, and heightmap 3D preview.
<img src="./docs/images/web-companion.png" alt="eufyMake CraftKit Web Offline Companion" width="100%" />

</details>

---

<a id="hardware-risks"></a>
## ⚠️ Hardware Risks, Licenses &amp; Community

Most plugins affect only local canvas UI without touching print motion or jetting. The 3 features below carry physical hardware/consumable risks — **software guards are defense-in-depth only and never replace visual bed inspection** (full security model in [`SECURITY.md`](./SECURITY.md)):

| Risk / Experimental Feature | Default | Key Risk & Mandatory Human Check |
| :--- | :---: | :--- |
| **Snapshot Vault** (`snapshot-vault.js`) `⚠️` | Manual load only | Skips fresh camera/laser height check — moved fixtures or thicker substrates will cause **head collisions**. Enforces live device SN match + 3-stage confirmation; **always visually verify bed & thickness first**. |
| **Soft-White Ultra Unlock** (`soft-ultra-unlock.js`) `⚠️` | **OFF by default** | Thick soft-white (`>2.5mm`) reliefs at Ultra Quality are prone to **blistering & pinholes**; keep OFF and prefer High Quality (`Q=2`) for thick parts. |
| **3D Relief Forge & Sculptor** (`craft-forge` / `magic-height`) `🧪` | **OFF by default** | Opt-in via `Tools → 🧪 Labs` after risk acknowledgment; steep/thick reliefs risk **banding, blistering, or nozzle scraping**. Uses native slicing; **inspect 3D preview & run a small test print first**. |

<a id="community-credits"></a>
<details>
<summary><strong>🤝 Expand: Ecosystem Comparison, Credits (AnkerMake-PhotoHub) &amp; Retired Ink-Channel Note</strong></summary>

Our in-canvas **PSD Layered Import** workflow was directly inspired by **[ZZXlab / AnkerMake-PhotoHub](https://github.com/ZZXYWQ/AnkerMake-PhotoHub)** (MIT) — huge thanks to its author! The two projects complement each other *(avoid running both injectors on the same Studio instance)*:

| Area | `AnkerMake-PhotoHub` | `eufyMake-CraftKit` (This Repo) | Overlap & Credit Notes |
| :--- | :--- | :--- | :--- |
| **PSD Layered Import** | In-canvas 8-bit PSD + composite craft merging | Offline JS 8-bit PSD + optional native PS bridge (PSB/16-bit) | **Credit**: Inspired by PhotoHub; independently built dual offline/PS engines + Web companion. |
| **In-Canvas Editing** | Full Photoshop-style pixel editor | Lightweight Magic Eraser + 8-color Canvas Backdrop | **Partial Overlap**: Heavy retouching → PhotoHub; quick edge checks → CraftKit. |
| **Ink-Channel Control** | **Core strength**: Per-layer CMYK/W/G + 5-ch TIFF | **Intentionally shelved** (early `ink-channels.js` archived) | **Avoids Duplication**: Official updates + PhotoHub already cover deep per-layer ink control. |
| **Local AI Relief** | Bundled single-EXE CPU depth/brush models | Optional RTX Pro Forge + native Float32 sculptor upgrade | **Complementary**: Zero-config CPU vs. high-VRAM sculpting & contour magic wand. |
| **Bed Alignment** | Dot-grid distortion calibration | Hollow-pin registration, real-edge/hollow snap & 16× loupes | **Complementary**: Calibration vs. live snapshot registration. |
| **Unique Strengths** | **Extra-long roll-print unlock**, 13 languages, single EXE | **Zero-binary-patch CDP**, **fail-closed Snapshot Vault**, **Anko Live2D**, **MV3 Web Ext & Web Companion** *(+ v2 Layered Color preview)* | Pick whichever fits your workflow. |

</details>

<a id="licenses"></a>
<a id="disclaimer"></a>
<details>
<summary><strong>📄 Expand: MIT License Breakdown, Third-Party Notices &amp; Full Disclaimer</strong></summary>

All original source code is licensed under **[MIT License](./LICENSE)**; full third-party provenance in [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) and full bilingual legal terms in **[`DISCLAIMER.md`](./DISCLAIMER.md)**:

| Component | Path / Dependency | License | Notes |
| :--- | :--- | :--- | :--- |
| **Original CraftKit Source** | `desktop/**`, `extension/**`, `web/**`, `install.ps1`, `install.sh` | **MIT** | Free to use, modify, and distribute with copyright notice. |
| **Bundled Live2D Runtime** | `desktop/runtime/assets/live2d/iki-runtime.bundle.js` (`zeikar/iki`) | **MIT** | Statically bundled; zero runtime HTTP `eval`. |
| **Bundled Offline PSD Libs** | `ag-psd` / `base64-js` / `pako` | **MIT / Zlib** | Permissive browser-local PSD parsing. |
| **Portable Runtime** | Portable Node.js 22 LTS *(fetched on demand)* | **Node.js (MIT)** | Win verifies Authenticode + SHA-256; Mac verifies SHA-256 + `codesign`. |
| **Pro Python Dependencies** | [`desktop/pro/requirements.txt`](./desktop/pro/requirements.txt) | **BSD-3 / MIT / Apache-2.0** | Installed into local `.venv` only if Pro is enabled. |
| **Pro Optional Face Add-on** | [`desktop/pro/requirements-face-optional.txt`](./desktop/pro/requirements-face-optional.txt) (`ultralytics`) | **AGPL-3.0** | Isolated from base Pro dependencies; opt-in only. |
| **Pro Local AI Weights** | Real-ESRGAN / StableNormal / DepthPro / BiRefNet | **Upstream model card terms** | Not bundled in Git; users download & review commercial terms themselves. |
| **Mascot Art & Docs Media** | `desktop/runtime/assets/sprites/*`, `anko.iki`, `docs/icon.png`, `docs/images/*` | **Excluded from MIT (non-commercial)** | Permitted unmodified in community CraftKit builds; replace for commercial redistribution. Anker / eufyMake marks belong to Anker Innovations. |

**Disclaimer Summary**:
1. **Independent Community Project**: Not affiliated with, endorsed by, or sponsored by Anker Innovations, eufyMake, Anker Make, Adobe, xTool, Changlang, or any vendor.
2. **Provided "AS IS" — Hardware Liability**: Using this suite (especially `snapshot-vault.js`, `soft-ultra-unlock.js`, and Experimental 3D Relief) carries physical risks of head collision, nozzle scraping, blistering, wasted ink, or warranty impact if substrates warp or fixtures shift. Built-in guards never replace visual inspection; authors bear no liability to the fullest extent permitted by law.
3. **Content IP & Unofficial Repackaging**: Users are solely responsible for print artwork rights; authors take no responsibility for third-party modified builds outside this repository.

</details>

---

<p align="center">
  💬 <b>eufyMake User QQ Group (Author is not group owner)</b>: <code>739909067</code> ·
  <a href="./LICENSE">MIT License</a> ·
  <a href="./SECURITY.md">Security</a> ·
  <a href="./DISCLAIMER.md">Disclaimer</a> ·
  <a href="./CHANGELOG.md">Changelog</a>
</p>
