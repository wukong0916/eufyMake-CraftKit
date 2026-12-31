# Third-Party Notices & Asset Provenance / 第三方组件与资产授权说明

All original source code in this repository (launchers, runtime, desktop plugins, web companion, MV3 web extension, and optional Pro bridge scripts) is licensed under the **MIT License** (see [`LICENSE`](./LICENSE)).

The MIT code license does not override or re-license the bundled third-party libraries, runtime bundles, artwork assets, or user-downloaded Pro dependencies listed below. See [`DISCLAIMER.md`](./DISCLAIMER.md) for the full liability disclaimer.

---

## 1. Bundled Third-Party JavaScript Libraries (Included in Repository & Web Artifact)

The offline PSD parser worker bundled in:
- `desktop/runtime/plugins/psd-layers.js` (`WORKER_SOURCE`)
- `web/psd-worker-data.js` (`window.__CRAFTKIT_PSD_WORKER__`)

incorporates the following permissive open-source packages (verified from upstream `node_modules` LICENSE files):

### 1.1 `ag-psd` (MIT License)
- **Upstream**: https://github.com/Agamnentzar/ag-psd
- **License**: MIT

```text
The MIT License (MIT)

Copyright (c) 2016 Agamnentzar

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Any image or brush files included in this repository are not covered by this
license and belong to their copyright holders.
```

### 1.2 `base64-js` v1.5.1 (MIT License)
- **Upstream**: https://github.com/beatgammit/base64-js
- **License**: MIT

```text
The MIT License (MIT)

Copyright (c) 2014 Jameson Little

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### 1.3 `pako` (`MIT AND Zlib` Dual Notice)
- **Upstream**: https://github.com/nodeca/pako
- **License**: `MIT AND Zlib` (JavaScript wrapper under MIT; zlib port under Zlib License)

```text
(The MIT License)

Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

```text
Zlib License (pako zlib port — inflate / deflate / adler32 / crc32)

(C) 1995-2013 Jean-loup Gailly and Mark Adler
(C) 2014-2017 Vitaly Puzrin and Andrey Tupitsin

This software is provided 'as-is', without any express or implied
warranty. In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.
```

---

## 2. Bundled Interactive Live2D Runtime & Model (`desktop/runtime/assets/live2d/`)

| File | Size | Provenance / Metadata | License & Downstream Terms |
| :--- | ---: | :--- | :--- |
| `desktop/runtime/assets/live2d/iki-runtime.bundle.js` | 75,061 bytes | Bundled WebGL2 runtime from [`zeikar/iki`](https://github.com/zeikar/iki) (`@ikijs/engine` + `@ikijs/format`, statically embedded into `em-bundle.gen.js` at build time with zero runtime HTTP code execution) | **MIT License** (Copyright (c) 2026 Zeikar; verbatim text below). Free to redistribute under MIT terms. |
| `desktop/runtime/assets/live2d/anko.iki` | 1,007,929 bytes | JSON rig authored for this project via `@ikijs/mcp@0.61.1` / `@ikijs/editor@0.56.1` (`1100×2264` canvas, 3 embedded PNG textures) | Project-original community mascot rig asset (excluded from the MIT code license; permitted for non-commercial community use with CraftKit, or replace with your own `.iki` rig). |

### `@ikijs/engine` & `@ikijs/format` (`zeikar/iki`, bundled in `iki-runtime.bundle.js`) — MIT License

- **Upstream**: https://github.com/zeikar/iki

```text
MIT License

Copyright (c) 2026 Zeikar

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

*Fallback behavior*: `mascot-buddy.js` uses the build-time statically bundled `window.IkiLive2D` runtime and fetches only pure JSON rig data (`anko.iki`) when the user selects the Live2D skin, falling back cleanly to static sprites if `anko.iki` is absent.

---

## 3. Mascot Sprites, Icons & Documentation Visuals

- **Files**:
  - `desktop/runtime/assets/sprites/anko/*`
  - `desktop/runtime/assets/sprites/anko-ssr/*`
  - `desktop/runtime/assets/sprites/ebo/*`
  - `docs/icon.png`, `desktop/craftkit.ico`, `web/favicon.png`, `docs/images/banner-craftkit.png`
  - `docs/images/plugins/*`, `docs/images/*.gif`, `docs/images/web-companion.png`
- **Provenance, Trademark & Downstream Redistribution Notice**:
  - All mascot artwork (`anko`, `anko-ssr`, `ebo`, `anko.iki`) and icons are project-authored / AI-assisted community companion illustrations created specifically for eufyMake CraftKit, retained in full in this distribution.
  - These artwork assets and Studio UI screenshots are **excluded from the MIT code license**; downstream forks may redistribute them unmodified for non-commercial community CraftKit builds with attribution, and commercial redistributors should replace them with their own assets.
  - eufyMake / Anker Make Studio UI elements, brand names, and any fan-styled likenesses remain the property of their respective trademark/copyright owners (Anker Innovations / eufyMake). This project is an independent community tool and is not affiliated with or endorsed by Anker Innovations / eufyMake.

---

## 4. Runtime-Downloaded & Optional Pro Dependencies (NOT Bundled in Repository)

CraftKit does **not** vendor the following components in Git; users or launchers fetch them separately at runtime under their respective upstream licenses:

1. **Portable Node.js 22 LTS** (fetched on demand by `desktop/start-studio.ps1` / `desktop/start-studio-mac.sh`):
   - Distributed by the **OpenJS Foundation** under the [Node.js License (MIT + bundled deps)](https://github.com/nodejs/node/blob/main/LICENSE).
   - Windows launcher verifies both the Windows Authenticode digital signature and mirror `SHASUMS256.txt` SHA-256 before executing `node.exe`. macOS launcher verifies tarball SHA-256 (fail-closed if no SHA-256 tool is present).
2. **Optional CraftKit Pro Base Python Packages (`desktop/pro/requirements.txt`)**:
   - `torch`, `torchvision` (BSD-3-Clause), `numpy` (BSD-3), `opencv-python` (Apache-2.0 / MIT), `Pillow` (HPND), `scipy` (BSD-3), `scikit-image` (BSD-3), `spandrel` (MIT), `onnxruntime-gpu` (MIT), `transformers` / `diffusers` / `accelerate` / `huggingface-hub` (Apache-2.0).
3. **Optional Facial Detection Add-on (`desktop/pro/requirements-face-optional.txt`)**:
   - **`ultralytics>=8.2.0`**: licensed under **AGPL-3.0** (or commercial Ultralytics license). Separated from base `requirements.txt` so users explicitly opt in before installing any AGPL-3.0 dependency; CraftKit Pro works without it by skipping YOLO face detection cleanly.
4. **Optional Local AI Model Weights (user-downloaded into `desktop/pro/models/` or `CRAFTKIT_MODELS_DIR`)**:
   - Real-ESRGAN / AnimeSharp weights (BSD-3-Clause / community weights)
   - StableNormal (`Stable-X/yoso-normal-v1-8-1`, check upstream repository license)
   - Apple DepthPro (`apple/DepthPro-hf`, governed by Apple Machine Learning Research Model License — review upstream terms before commercial use)
   - Depth Anything V2 / BiRefNet (check upstream model card licenses)
