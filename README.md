<div align="center">
  <img src="./docs/icon.png" alt="eufyMake CraftKit Icon" width="108" />
  <h1>eufyMake CraftKit</h1>
  <p><strong>Open-Source Plugin Suite for eufyMake / Anker Make Studio &amp; Cross-Platform Offline Pre-Press Companion</strong></p>
  <p>
    <a href="./README_CN.md">中文完整文档</a> ·
    <a href="#download-quickstart">Download &amp; Start</a> ·
    <a href="#workflow-demos">Live Demos</a> ·
    <a href="#upcoming-preview">Upcoming Preview</a> ·
    <a href="#hardware-risks">Hardware Risks</a> ·
    <a href="#plugin-gallery">All Plugins</a> ·
    <a href="#community-credits">Credits &amp; Ecosystem</a> ·
    <a href="#licenses">Licenses</a> ·
    <a href="#disclaimer">Disclaimer</a> ·
    <a href="./CHANGELOG.md">Changelog</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/eufyMake%20Studio-5.0.5%20~%205.2.4-16a34a" alt="Studio 5.0.5-5.2.4" />
    <img src="https://img.shields.io/badge/Zero%20Binary%20Patch-CEF%20CDP-6366f1" alt="Zero Patch" />
    <img src="https://img.shields.io/badge/License-MIT-10b981" alt="MIT License" />
    <img src="https://img.shields.io/badge/Layered%203D%20Color-Future%20Release%20Preview-f59e0b" alt="Layered 3D Color Future Preview" />
    <img src="https://img.shields.io/badge/eufyMake%20User%20QQ%20Group-739909067-12B7F5" alt="eufyMake User QQ Group 739909067 (Author is not the group owner)" />
  </p>
  <img src="./docs/images/banner-craftkit.png" alt="eufyMake CraftKit Hero Banner — Anko & E-Bo" width="100%" />
</div>

---

**eufyMake CraftKit** is an open-source productivity suite for **eufyMake Studio 5.0.5–5.2.4 (Anker Make Studio)** desktop — covering physical bed-snapshot alignment, real-edge magnetic snapping & dust trimming, transparent/black backdrop inspection, aborted-print snapshot recovery, offline PSD import, magic eraser, HD export, an interactive Live2D desktop buddy, plus opt-in experimental 3D relief generation & heightmap sculpting.  
It attaches purely in memory over loopback CEF CDP (`127.0.0.1:9230`) — **never modifying official Studio binaries** — and safely falls back to native paths if a future Studio update alters frontend signatures.

---

<a id="download-quickstart"></a>
## Download & Quick Start (Lite vs. Pro)

One repository covers every setup automatically: extract once to get **10 zero-GPU everyday plugins** immediately (plus opt-in **Experimental 3D Relief** & **Soft-White Ultra Unlock** OFF by default), and optionally run the one-click **Pro** wizard if you have an NVIDIA GPU or local Photoshop.

### Edition Comparison

| Tier | Best For | Requirements | Included Features | Download & Launch |
| :--- | :--- | :--- | :--- | :--- |
| **Lite / Core Desktop** *(Recommended for 99% of users)* | Standard Windows & macOS users | **Zero Python · Zero GPU · Zero `npm install`** (auto-fetches signature & SHA-256 verified portable Node 22 if missing) | **10 everyday out-of-the-box plugins + opt-in experimental modules**: Anko Live2D & E-Bo Buddy, Precision Registration Align *(Beta)*, Real-Edge Snap & Dust Trim, Snapshot Vault & Abort Recovery, Multi-Color Canvas Backdrop, Offline PSD Layer Import, Magic Eraser, HD Export, Speed & Focus Canvas, Global Hub & Lenticular Lab, 3-Tab Console & Custom Hotkeys — plus **Heightmap Sculptor *(Experimental · OFF by default, unlock in `Console → Tools → 🧪 Labs`)*** and Soft-White Ultra Unlock *(OFF by default)*. *GPU buttons stay cleanly hidden without Pro.* | Download repo ZIP (`Code → Download ZIP`) or `git clone`:<br/>• **Windows**: Double-click [`desktop/Start-CraftKit.cmd`](./desktop/Start-CraftKit.cmd)<br/>• **macOS** *(Experimental)*: Double-click [`desktop/Start-CraftKit-Mac.command`](./desktop/Start-CraftKit-Mac.command) |
| **Pro Extension** *(Optional local GPU / PS)* | Users with an NVIDIA CUDA GPU (8GB+) or local Photoshop | NVIDIA GPU (for local AI relief/upscale) or installed Photoshop (for PSD bridge); guided `.venv` setup & SHA-256 verified model downloads | Hot-unlocks **4 compute-heavy add-ons** on top of Lite (no Studio restart needed): **Local RTX 3D Relief Forge *(Experimental · OFF by default, unlock in `Console → Tools → 🧪 Labs` after risk confirmation)***, Local AI Upscaler, 1-Click Vision Auto-Align *(Beta)*, and Multi-Version Local Photoshop Bridge. | In the same extracted folder, double-click [`desktop/pro/Start-CraftKit-Pro.cmd`](./desktop/pro/Start-CraftKit-Pro.cmd) (see [`desktop/pro/README_PRO.md`](./desktop/pro/README_PRO.md)) |
| **Official Web Editor Extension (MV3)** *(Zero wheel-reinvention)* | Windows / macOS / Linux browser users | **Chrome / Edge / Brave / Arc ≥ 111** (`permissions: []` · zero loopback requests) | Attaches directly to the official MakeItReal Web 2D Editor (`/editor/2d`) with **9 pure-frontend, zero-hardware plugins** (Offline PSD, Real-Edge Snap, Magic Eraser, Canvas Backdrop, HD Export, Align, Speed/Focus, Anko Live2D, plus opt-in Heightmap Sculptor OFF by default). Hardware plugins are strictly excluded at build time. | Run `node extension/build-extension.mjs` to generate `extension/dist/`:<br/>• **Chrome**: `chrome://extensions` → top-right **Developer mode** → **Load unpacked** → pick `extension/dist`<br/>• **Edge**: `edge://extensions` → left-sidebar **Developer mode** → **Load unpacked** → pick `extension/dist`<br/>(see [`extension/README_EXT.md`](./extension/README_EXT.md)) |
| **Web Offline Companion** *(Zero install)* | macOS / iPad / prep machines without Studio | **Zero install · 100% browser-local** (images never leave your device) | Standalone offline pre-press page: Batch Trim & Dust Cleanup, Magic Eraser, mm Micro-Bleed & PNG DPI, Offline PSD Splitter (`.zip`), Heightmap 3D Preview. | Double-click [`web/index.html`](./web/index.html) directly |

### 30-Second Install & Launch

1. **Download**: Click **`Code` → `Download ZIP`** at the top of this repository and extract anywhere (or `git clone`).
2. **Windows (Lite)**:
   - Double-click [`desktop/Start-CraftKit.cmd`](./desktop/Start-CraftKit.cmd). If Node.js 22+ is absent, it auto-downloads portable `node.exe` verified by **OpenJS Authenticode signature + `SHASUMS256.txt` SHA-256** (no admin rights, no registry changes).
   - If Studio is already running without CDP, the launcher defaults to **not** closing it without explicit confirmation to protect active prints; once injected, the terminal closes cleanly and the background watcher auto-exits 15s after Studio closes.
   - *(Optional)* Double-click [`desktop/创建桌面快捷方式.cmd`](./desktop/创建桌面快捷方式.cmd) for an **Anko-badged desktop shortcut**; stop the background daemon manually anytime via [`desktop/Stop-CraftKit.cmd`](./desktop/Stop-CraftKit.cmd).
3. **macOS (Lite · 🧪 Experimental / Untested on Real Mac)**:
   - Quit Studio (`Cmd+Q`), then double-click [`desktop/Start-CraftKit-Mac.command`](./desktop/Start-CraftKit-Mac.command) (or run `./desktop/start-studio-mac.sh`).
   - Auto-detects Homebrew / nvm / fnm / volta / mise / asdf Node 22+, or downloads **SHA-256 + Apple Developer ID `codesign`** verified portable Node 22 (with Apple Silicon / Rosetta 2 detection), running silently in the background (`Cmd+Shift+P` opens the Console).
4. **Optional Pro Extension**:
   - Double-click [`desktop/pro/Start-CraftKit-Pro.cmd`](./desktop/pro/Start-CraftKit-Pro.cmd) for guided GPU / Photoshop / ComfyUI detection, `.venv` setup, and bridge launch (details in [`desktop/pro/README_PRO.md`](./desktop/pro/README_PRO.md)).
5. **Official Web Editor Extension (Chrome / Edge · Cross-Platform)**:
   - Run `node extension/build-extension.mjs` from the repo root to generate `extension/dist/` (full guide in [`extension/README_EXT.md`](./extension/README_EXT.md)).
   - **Chrome**: Open `chrome://extensions` → toggle **Developer mode** (top-right) → click **Load unpacked** (do NOT click Pack extension) → select the `extension/dist` folder.
   - **Edge**: Open `edge://extensions` → toggle **Developer mode** (left sidebar) → click **Load unpacked** → select the `extension/dist` folder.
   - Open the official Web 2D Editor (`https://makeitreal-beta.eufymake.com/editor/2d` or CN `https://makeitreal-beta.eufymake.com.cn/editor/2d`; press `F5` / `Cmd+R` once if navigated via homepage SPA routing). Anko Buddy & the 9 pure-frontend plugins appear immediately.

### Hardened CLI Bootstrap Scripts (Inspect Before Running · Pinned Ref & Optional SHA-256)

Auditable bootstrap scripts [`install.ps1`](./install.ps1) (Windows) and [`install.sh`](./install.sh) (macOS) refuse unknown, dirty, mismatched, or symlinked destinations, and validate ZIP archives defensively (anti-zip-slip, duplicate-entry rejection, entry/size caps, exact single root, optional SHA-256). For security, **do not pipe moving `main` directly into `iex` or `bash`** — download, inspect, and run against a pinned release tag (e.g. `v1.0.0`):

```powershell
# Windows PowerShell (Download, inspect, and run with a pinned release tag)
irm https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.0/install.ps1 -OutFile install.ps1
notepad .\install.ps1
.\install.ps1 -Repo "wukong0916/eufyMake-CraftKit" -Ref "v1.0.0"
# Optional ZIP digest verification: -ExpectedZipSha256 "<64-hex-SHA256>"
```

```bash
# macOS Terminal (Experimental — not yet physically tested on a real Mac; inspect before running)
curl -fsSL https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.0/install.sh -o install.sh
less install.sh
CRAFTKIT_REPO="wukong0916/eufyMake-CraftKit" CRAFTKIT_REF="v1.0.0" bash install.sh
```

### 🤖 Not Sure How to Download or Install? Hand It to Your AI Assistant

If you are unfamiliar with GitHub, ZIP files, or terminals, copy and paste the prompt below to your AI assistant (Antigravity, Cursor, Claude Code, Codex, ChatGPT, etc.) and let it handle the setup step by step:

```text
Please help me download and launch the open-source plugin suite eufyMake-CraftKit (https://github.com/wukong0916/eufyMake-CraftKit).

Please follow these steps and confirm with me before risky actions:
1. Check my OS, my installed eufyMake / Anker Make Studio path, and ask whether I only need Lite Mode (zero GPU, zero Python) or also want the optional Pro Extension (NVIDIA CUDA GPU or local Photoshop).
2. Clone or download/extract the repository to a clean folder (e.g. eufyMake-CraftKit in my home directory) without modifying any official Studio installation files.
3. Confirm no active print job is running, then launch the right startup script (desktop/Start-CraftKit.cmd on Windows, desktop/Start-CraftKit-Mac.command on macOS; optionally desktop/创建桌面快捷方式.cmd for a desktop shortcut).
4. Show me how to open the Console via Ctrl+Shift+P (Cmd+Shift+P on macOS) or the Anko buddy icon, and highlight the safety precautions for Snapshot Vault, Soft-White Ultra Unlock, and the opt-in Experimental 3D Relief plugins (OFF by default inside Console → Tools → Labs).
```

> **Honest Platform Verification & Future Printer Roadmap**:
> - **Windows 10/11**: Multi-PC tested on live Studio `5.0.5–5.2.4`.
> - **macOS (Experimental)**: Scripts follow official Universal bundle layouts and Apple Developer ID `codesign` checks, but **have NOT yet been physically tested on a real Mac running official macOS Studio**. Community Mac feedback is welcome; zero-install [`web/index.html`](./web/index.html) works immediately in any browser.
> - **Mobile (iOS / Android)**: Official mobile apps are protected by OS signing and sandboxing and cannot safely be injected via APK repackaging. For mobile prep, use `web/index.html` in a browser for offline trim/knockout/micro-bleed and sync through your official account.
> - **🥞 Future Multi-Brand UV Printer Support (Planned / Roadmap)**: Beyond eufyMake / Anker Make Studio, we plan to gradually expand CraftKit's pre-press and desktop workflow plugins to additional desktop UV printers and host suites such as **xTool** and **Changlang (长朗)** *(long-term roadmap depending on hardware access & community contributions — PRs and device owners welcome!)*.
> - **💬 eufyMake User Community QQ Group**: **`739909067`** *(Note: the author is not the group owner — shared as a general eufyMake user discussion group for print sharing and UV workflow chat)*.

---

<a id="workflow-demos"></a>
## Live Workflow Demos

### Demo 1 · Real Bed-Snapshot UV Pre-Press (Align → X-Ray & Quad Loupe → Micro-Bleed → Snap/Trim → Checkerboard/Black Check → Focus Canvas)
<div align="center">
  <img src="./docs/images/demo-prepress-workflow.gif" alt="Real Snapshot UV Pre-Press Workflow Live Demo" width="96%" />
  <br />
  <sub>Live capture on a real camera bed snapshot: rough placement over circular coin substrate → precision alignment with hollow anchor pins → X-Ray + neon outline + 4-corner 16× optical loupe → lossless micro-bleed expansion → real-edge snap &amp; dust trim → transparent checkerboard &amp; pure black edge check → snapshot vault &amp; Alt+H Focus Canvas</sub>
</div>

### Demo 2 · Experimental 3D Relief & Portrait Heightmap Sculptor (Live Capture)
<div align="center">
  <img src="./docs/images/plugins/09-magic-height-portrait.jpg" alt="3D Relief Generation and Heightmap Sculptor Real Portrait Showcase" width="96%" />
  <br />
  <sub>Live capture: Local RTX 3D Relief Forge generates pure geometry heightmap for a portrait → <code>Relief Sculptor v5.4</code> color-keyed magic wand isolates jacket, tie, and belt buckle for independent height tuning → floating color reference + real-time smoothed 3D preview (<strong>OFF by default; unlock in <code>Console → Tools → 🧪 Labs</code> after risk confirmation</strong>)</sub>
</div>

---

<a id="upcoming-preview"></a>
## 🔮 Upcoming Major Release Preview · Layered 3D Color Micro-Slicer (Preview Only — Not in v1.0)

> **Release Scope Note**: **Layered 3D Color / Pure-2D Z-Locked Micro-Slicing** (de-staircasing + conformal sidewall coloring) is a high-risk experimental feature that rewrites low-level slice queues and depends on sub-millimeter substrate flatness, ink-batch thickness, and W↔C alignment calibration. To protect first-release users' hardware, **v1.0 does NOT ship its source code or slicing hook**. Below is a live R&D preview from our physical eufyMake E1 testbed — slated as a headline feature for a future major update once full physical reliability is proven.

| Live eufyMake E1 Bed Mid-Print Photo: Pure-White Sculpted Core + Conformal Color Shell | Live Slice Cross-Section Inspection & Sidewall Coloring Preview |
| :---: | :---: |
| <img src="./docs/images/preview-layered-color-print.jpg" alt="Real eufyMake E1 Bed Mid-Print Layered 3D Color Test" width="100%" /> | <img src="./docs/images/demo-slicer-workflow.gif" alt="Layered 3D Color Slicer Preview Demo" width="100%" /> |

---

<a id="hardware-risks"></a>
## ⚠️ Hardware-Risk & Experimental Features (Read Before Use)

> **Safety Boundary**: Most CraftKit plugins operate strictly on canvas UI and local files without affecting print motion or jetting. The plugins below reuse historical height measurements, unlock restricted ink modes, or generate/sculpt thick 3D relief heightmaps — carrying physical risks of **head collision, thick-relief blistering/banding, or wasted consumables** if misused. Built-in software guards are **defense-in-depth only** and **never replace visual bed inspection**.

| Risk / Experimental Plugin | Default State | Potential Risk | Built-In Guards & Mandatory Human Checks |
| :--- | :---: | :--- | :--- |
| **Snapshot Vault & Abort Recovery** (`snapshot-vault.js`) `⚠️ Hardware Risk` | Active (reuse only when manually loaded) | Reusing a stored snapshot skips fresh camera capture and laser height measurement; thicker materials or moved fixtures will cause **printhead collisions**. | Persistent hot-reload-safe fail-closed safety kernel enforcing matching live printer `device_sn` (rejecting legacy SN-less & cross-device snapshots), single-use atomic print permit, and 3-stage confirmation modals.<br/>**Required**: Always visually confirm physical bed placement & thickness match the original snapshot before printing. |
| **Soft-White Ultra-Quality Unlock** (`soft-ultra-unlock.js`) `⚠️ Hardware Risk` | **OFF by default** (manual opt-in in Console) | Thick soft-white (`WF`, `>2.5mm`) reliefs printed at Ultra-High Quality are prone to **blistering and pinholes**. | Disabled by default so Studio's native protection remains active. For thick soft-white reliefs, keep OFF and prefer High Quality (`Q=2`). |
| **3D Relief Forge & Heightmap Sculptor** (`craft-forge.js` / `magic-height.js`) `🧪 Experimental` | **OFF by default**<br/>(unlock in `Console → Tools → 🧪 Labs` after ticking risk acknowledgment) | Auto-generated or manually raised thick reliefs printed without checking 3D preview, laser height, or substrate warp may cause **visible banding, blistering, wasted ink, or nozzle scraping**. | Both plugins are OFF by default behind an explicit risk-acknowledgment gate (revoking disables both immediately), generate geometry-only heightmaps using official native Studio slicing, include a 53° slope cap, and display an oversized-scale notice.<br/>**Required**: Always inspect the 3D preview carefully and validate with a small test print first. |

See [`SECURITY.md`](./SECURITY.md) for the complete loopback security model and hardware safety architecture.

---

<a id="plugin-gallery"></a>
## All Plugins Feature Gallery

### Core Out-of-the-Box Plugins (Included in Lite — Zero GPU, Zero Python)

#### 1. Anko Live2D & E-Bo Desktop Buddy (`mascot-buddy.js`)
An interactive desktop companion anchored at the bottom-left of Studio that doubles as your quick Console launcher and live status notifier. Choose among **Anko Live2D (local WebGL2 rigged animation with eye tracking, blinking, breathing, tap reactions & motion playback)**, **Anko Chibi**, **Anko Full Portrait**, **Compact E-Bo**, and a **Minimal Pill Button** across 4 size tiers; reacts to relief generation and aborted-print recovery, and sleeps automatically when hidden or in Focus Canvas mode.
<img src="./docs/images/plugins/15-mascot-buddy.png" alt="Anko Live2D, Anko Chibi, Anko Portrait and Compact E-Bo" width="100%" />

#### 2. Precision Registration Align (`snap-align.js`) `🧪 Beta`
Guided 3-step physical substrate registration on top of camera bed snapshots (**Rough Place → Lossless Micro-Bleed → Pixel Inspection**). Supports rectangles, circles, ellipses, polygons, and **Studio Multi-Object Groups (`Group`)**; provides hollow magnetic anchor pins, `0.01–0.50mm` lossless outward/inward micro-bleed, plus **X-Ray translucency, neon outline, red/cyan blink, and 4-corner / circular 16× optical loupes**. *(Connect the Pro bridge to unlock 1-click 4-DOF vision auto-align.)*
<img src="./docs/images/plugins/02-snap-align.png" alt="Precision Registration Align on Real Bed Snapshot" width="100%" />

#### 3. Real-Edge Snap & Dust Cleanup (`tight-bounds.js`)
Separates layout snapping from alpha-noise cleanup into two focused tools:
- **Real-Edge Snap**: Snaps objects by their visible non-transparent pixel boundaries rather than padded bounding boxes — complementing Studio's native snap without conflict — including **hollow frame inner-hole snapping**, edge-aligned scaling, and `0 / 2 / 3 / 5mm` batch tile spacing.
- **Dust Cleanup**: Strips stray semi-transparent corner dust specs that cause unwanted white-ink dots and crops paired heightmaps in lockstep.
<img src="./docs/images/plugins/03-tight-bounds.png" alt="Real-Edge Snap and Dust Cleanup" width="100%" />

#### 4. Snapshot Vault & Abort Recovery (`snapshot-vault.js`) `⚠️ Hardware Risk`
Recovers the previous bed snapshot in one click after a canceled or failed print, and stores up to **3 reusable fixture snapshots** locally (with pinning and `.emsnap.json` export/backup). Enforces device-SN matching, single-use atomic print permits, and multi-stage collision warnings whenever a reused snapshot is active.
<img src="./docs/images/plugins/04-snapshot-vault.png" alt="Snapshot Vault and Recovery" width="100%" />

#### 5. Canvas Background Switch (`canvas-bg.js`)
Makes transparent edges, white-ink artwork, and cutout fringes immediately visible without leaving Studio. Left-click the sidebar button or press `Alt+B` to cycle common backdrops (**White / Transparent Checkerboard / Dark / Pure Black**), or right-click for the full **8-color swatch bar** (including dark checkerboard, neutral gray, chroma green, and peach pink). Pure viewport overlay — **prints, exports, and snapshots always revert to pure white automatically**.
<img src="./docs/images/plugins/05-canvas-bg.png" alt="Canvas Background Switch — Transparent Checkerboard and Pure Black" width="100%" />

#### 6. PSD Layered Import (`psd-layers.js`) · 7. Magic Eraser (`magic-eraser.js`) · 8. HD Export (`hd-export.js`)
- **PSD Layered Import**: Built-in offline JS PSD parser imports multi-layer 8-bit PSDs (with masks and visibility) without installing Photoshop; connects seamlessly to the Pro Photoshop bridge for PSB, 16-bit, and Smart Objects.
<img src="./docs/images/plugins/06-psd-layers.png" alt="PSD Layered Import" width="100%" />

| 7. Magic Eraser (In-canvas feathered knockout with undo stack) | 8. HD Export (Lossless 300–1200 DPI PNG & PS handoff) |
| :---: | :---: |
| <img src="./docs/images/plugins/07-magic-eraser.png" alt="Magic Eraser" width="100%" /> | <img src="./docs/images/plugins/08-hd-export.png" alt="HD Export" width="100%" /> |

#### 9. Speed & Focus Canvas (`perf-focus.js`)
Auto-pauses idle 3D rendering to save GPU heat and fan noise; press `Alt+H` to collapse Studio's native sidebars for a maximized workspace while keeping the collapsible CraftKit plugin rail handy.
<img src="./docs/images/plugins/12-perf-focus.png" alt="Speed and Focus Canvas" width="100%" />

#### 10. Global Community Hub & Lenticular Lab (`global-hub.js`)
Adds direct access to the official MakeItReal Lenticular Lab on the Studio home toolbar (with canvas interoperability) and lets you switch between CN / US / EU public community discovery galleries (public unauthenticated endpoints only).
<img src="./docs/images/plugins/13-global-hub.png" alt="Global Hub and Lenticular Lab" width="100%" />

#### 11. 3-Tab Console · Custom Hotkeys · Opt-In Soft-White Unlock (`em-plugin-runtime.js` + `soft-ultra-unlock.js`)
Press `Ctrl+Shift+P` (`Cmd+Shift+P` on macOS) or click Anko to open the 3-tab Console (**Core / All / Tools**) for toggling plugins, switching buddy skins/sizes, recording custom keyboard shortcuts, unlocking experimental 3D relief tools, unstuck-canvas recovery, and clean native comparison — including the opt-in **Soft-White Ultra-Quality Unlock** (`⚠️ Hardware Risk`, OFF by default).
<img src="./docs/images/plugins/14-console-hotkeys.png" alt="CraftKit 3-Tab Console and Custom Hotkeys" width="100%" />

---

### Experimental 3D Relief & Optional Pro Local GPU Extensions (Relief OFF by Default — Opt In via Labs · Pro Guide: [`desktop/pro/README_PRO.md`](./desktop/pro/README_PRO.md))

> **How to Enable**: Both **Local RTX 3D Relief Forge (`craft-forge.js`)** and **Heightmap Sculptor (`magic-height.js`)** are **OFF by default**. Open **`Console → Tools → 🧪 Experimental Labs · 3D Relief`**, read and tick the risk acknowledgment, then enable the module(s) you need (`magic-height` requires zero GPU; `craft-forge` also requires the optional local NVIDIA RTX Pro bridge).

| 12. Heightmap Sculptor (`magic-height.js`) `🧪 Experimental · OFF by Default`<br/>Color-keyed & contour magic wand, floating color reference, flatten/smooth & 3D pan | 13. Local RTX 3D Relief Forge (`craft-forge.js`) `🧪 Experimental · OFF by Default`<br/>Portrait-specialized & background-separated 3D heightmaps (requires Pro GPU bridge) |
| :---: | :---: |
| <img src="./docs/images/plugins/09-magic-height-portrait.jpg" alt="Heightmap Sculptor Live Portrait Selection" width="100%" /> | <img src="./docs/images/plugins/10-craft-forge.png" alt="3D Relief Forge" width="100%" /> |

| 14. Multi-View Sculptor Inspector (`magic-height.js`)<br/>Grayscale / color overlay / heatmap views & smoothed 3D print preview | 15. Local AI Upscaler (`img-enhance.js`)<br/>Real-ESRGAN / AnimeSharp lossless upscaling (up to 4096px / 4× 6144px) |
| :---: | :---: |
| <img src="./docs/images/plugins/09-magic-height.png" alt="Heightmap Sculptor Multi-View" width="100%" /> | <img src="./docs/images/plugins/11-img-enhance.png" alt="Local AI Upscaler" width="100%" /> |

> 💡 **3D Relief Scale Note**: Because UV relief thickness is physically capped at `5 mm` and Studio often imports high-resolution images at full bed width (`335 mm`), very large prints keep the same absolute Z height but have a much flatter height-to-width slope and appear shallow in both 3D preview and print. For crisp sculptural depth, scale badges/standees to **`60–140 mm`** (the 3D Relief panel also shows an automatic note when a selected image is oversized).

---

### Zero-Install Cross-Platform Web Offline Companion (`web/index.html`)
Open `web/index.html` in any browser for 100% local, zero-upload batch dust trimming, magic eraser knockout, mm micro-bleed, PNG DPI tagging, offline PSD splitting (`.zip`), and heightmap 3D preview — ideal for macOS, iPad, or standalone prep workstations.
<img src="./docs/images/web-companion.png" alt="eufyMake CraftKit Web Offline Companion" width="100%" />

---

<a id="community-credits"></a>
## Community Ecosystem, Inspiration Credits & Retired Ink-Channel Note

CraftKit sits alongside other great open-source efforts in the eufyMake / Anker Make Studio community. In particular, our in-canvas **PSD Layered Import** workflow was directly inspired by **[ZZXlab / AnkerMake-PhotoHub](https://github.com/ZZXYWQ/AnkerMake-PhotoHub)** (MIT) — huge credit and thanks to its author! Below is a transparent comparison of overlap, complementary strengths, and why our early ink-channel toggle was intentionally retired:

| Area | `ZZXlab / AnkerMake-PhotoHub` | `eufyMake-CraftKit` (This Repo) | Overlap & Credit Notes |
| :--- | :--- | :--- | :--- |
| **PSD Layered Import** | In-canvas 8-bit PSD layer import + composite craft merging | Built-in offline JS 8-bit PSD parser + optional native PS bridge (PSB/16-bit/Smart Objects) | **Overlap · Inspiration Credit**: Inspired by `AnkerMake-PhotoHub`'s layered PSD workflow; implemented independently with dual offline/PS engines and a Web companion. |
| **In-Canvas Pixel Editing** | Full Photoshop-style in-canvas editor (brush, lasso, curves, levels, masks, stroke/shadow) | Lightweight feathered Magic Eraser (`magic-eraser.js`) + 8-color Canvas Backdrop (`canvas-bg.js`) | **Partial Overlap**: Pick `PhotoHub` for full in-canvas painting/retouching; pick `CraftKit` for quick background knockout & edge checks. |
| **Ink-Channel Control (CMYK / W / G)** | **Core strength**: Per-layer C/M/Y/K channel selection, white/gloss gradients, 5-channel grayscale TIFF export | **Intentionally shelved**: Early internal `ink-channels.js` (W/C/G outbound toggle) was archived and excluded from release | **Avoids Duplication**: Because newer official Studio updates added partial controls and `AnkerMake-PhotoHub` already provides far deeper per-layer ink-channel tooling, we shelved our early ink-channel plugin to focus on complementary features. |
| **Local AI Relief & Heightmaps** | Bundled CPU AI depth map, AI brush texture & 4 classic relief generators | Optional NVIDIA RTX Pro Relief Forge *(Beta)* + native heightmap sculptor enhancement *(Beta)* | **Different Trade-offs**: `PhotoHub` optimizes for single-EXE CPU ease; `CraftKit` focuses on high-VRAM sculpting + Float32 3D preview & contour editing. |
| **Camera Calibration / Bed Alignment** | Dot-grid camera distortion calibration & photo rectification | Hollow-pin registration align *(Beta)*, real-edge & hollow-frame snap, micro-bleed & 16× corner loupes | **Complementary**: Distortion calibration vs. live snapshot registration & magnetic snapping. |
| **Unique Strengths** | **Extra-long roll-print limit unlock**, 13 UI languages, single Windows EXE installer | **Zero-binary-patch CDP hot-injection**, **fail-closed Snapshot Vault**, **Anko Live2D Buddy**, **Official Web Editor MV3 Extension & zero-install Web Companion** *(plus Layered 3D Color previewed for a future major release)* | Complementary focus — choose whichever fits your workflow and Studio version (avoid running both injectors on the same Studio instance simultaneously). |

---

<a id="licenses"></a>
## Open-Source Licenses & Third-Party Notices

All original CraftKit v1.0 source code is released under the **MIT License** — full verbatim texts and third-party provenance details are in [`LICENSE`](./LICENSE) and [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md):

| Component | Path / Dependency | License / Terms | Notes |
| :--- | :--- | :--- | :--- |
| **All Original CraftKit Source** | `desktop/**`, `extension/**`, `web/**`, `install.ps1`, `install.sh` | **MIT License** ([`LICENSE`](./LICENSE)) | Free to use, modify, and redistribute with copyright notice intact. |
| **Bundled Live2D Runtime** | `desktop/runtime/assets/live2d/iki-runtime.bundle.js` (`zeikar/iki`: `@ikijs/engine` + `@ikijs/format`) | **MIT License** | Statically bundled at build time; zero runtime HTTP `eval`. |
| **Bundled Offline PSD Parser** | Embedded in `psd-layers.js` & `web/psd-worker-data.js`: `ag-psd`, `base64-js`, `pako` | `ag-psd` (**MIT**), `base64-js` (**MIT**), `pako` (**MIT AND Zlib**) | Permissive browser-local PSD parsing. |
| **Portable Runtime (Fetched on Demand)** | Portable Node.js 22 LTS *(not committed to Git)* | **Node.js License (MIT + bundled deps)** | Auto-fetched only if Node 22+ is missing; Windows verifies OpenJS Authenticode + SHA-256, macOS verifies SHA-256 + `codesign`. |
| **Optional Pro Base Python Packages** | [`desktop/pro/requirements.txt`](./desktop/pro/requirements.txt) (PyTorch, NumPy, OpenCV, Pillow, SciPy, ONNX Runtime, Transformers, Diffusers, Spandrel) | **BSD-3 / MIT / Apache-2.0 / HPND** (permissive) | Installed into local `.venv` only when the user opts into Pro. |
| **Optional Pro Face Add-on (Isolated)** | [`desktop/pro/requirements-face-optional.txt`](./desktop/pro/requirements-face-optional.txt) (`ultralytics`) | **AGPL-3.0** (or commercial Ultralytics license) | Isolated from base Pro requirements; completely optional and never installed unless explicitly chosen. |
| **Optional Local AI Model Weights** | Real-ESRGAN / AnimeSharp, StableNormal, Apple DepthPro, Depth Anything V2, BiRefNet | **Upstream model card licenses** (e.g., BSD-3, Apple ML Research Model License) | **No model weights are bundled in this repository**; downloaded on demand by users — review upstream terms before commercial use. |
| **Mascot Art, Live2D Rig & Docs Media** | `desktop/runtime/assets/sprites/*`, `anko.iki`, `docs/icon.png`, `docs/images/*` | **Excluded from MIT code license** (non-commercial community use) | Permitted unmodified for non-commercial community CraftKit builds with attribution; replace with your own assets for commercial redistribution. eufyMake / Anker Make Studio trademarks and UI elements belong to Anker Innovations. |

---

<a id="disclaimer"></a>
## ⚠️ Disclaimer (Read Before Use)

> Full bilingual legal terms are provided in **[`DISCLAIMER.md`](./DISCLAIMER.md)**. Downloading, building, or running this project constitutes voluntary acceptance of all risks below:
> 1. **Independent Community Project**: Not affiliated with, endorsed by, or sponsored by Anker Innovations, eufyMake, Anker Make, Adobe, xTool, Changlang, or any other vendor.
> 2. **Provided "AS IS" — Hardware & Loss Liability**: UV printers are precision machines. Using this suite — especially **`snapshot-vault.js` (Hardware Risk)**, **`soft-ultra-unlock.js` (Hardware Risk)**, and the opt-in **Experimental 3D Relief plugins (`craft-forge.js` / `magic-height.js`)** — carries physical risks of **head collision, nozzle scraping, blistering, banding, wasted consumables, hardware damage, or warranty impact** if substrates warp, fixtures shift, or measurements drift. Built-in software guards are defense-in-depth only and **never replace visual inspection and active supervision**. To the fullest extent permitted by law, authors and contributors bear no liability for any direct or indirect damages.
> 3. **Content IP & Unofficial Repackaging**: Users are solely responsible for legal rights to any artwork they print. The authors take no responsibility for any third-party modified or repackaged builds obtained outside this official repository.

> See [`SECURITY.md`](./SECURITY.md) for security boundaries and [`CHANGELOG.md`](./CHANGELOG.md) for release history.
