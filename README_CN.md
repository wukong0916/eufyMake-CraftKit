<div align="center">
  <img src="./docs/icon.png" alt="eufyMake CraftKit Icon" width="84" />
  <h1>eufyMake CraftKit</h1>
  <p><strong>不改官方安装包、热注入即用的 eufyMake Studio 插件套件 &amp; 网页离线伴侣</strong></p>
  <p>
    <a href="./README.md">English</a> ·
    <a href="#download-quickstart">快速下载</a> ·
    <a href="#workflow-demos">实机演示</a> ·
    <a href="#plugin-gallery">插件总览</a> ·
    <a href="#hardware-risks">风险与协议</a> ·
    <a href="https://wukong0916.github.io/eufyMake-CraftKit/">在线伴侣</a> ·
    <a href="./CHANGELOG.md">更新日志</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/eufyMake%20Studio-5.0.5%20~%205.2.4-16a34a" alt="Studio 5.0.5-5.2.4" />
    <img src="https://img.shields.io/badge/Zero%20Binary%20Patch-CEF%20CDP-6366f1" alt="Zero Patch" />
    <img src="https://img.shields.io/badge/License-MIT-10b981" alt="MIT License" />
    <img src="https://img.shields.io/badge/eufyMake%20用户交流群-739909067-12B7F5" alt="eufyMake 用户交流群 739909067（本人非群主）" />
  </p>
  <img src="./docs/images/banner-craftkit.png" alt="eufyMake CraftKit Hero Banner — Anko & E-Bo" width="100%" />
</div>

> **一句话简介**：基于本机回环 CEF CDP（`127.0.0.1:9230`）内存热注入，**不修改任何官方安装文件、退出即还原**；覆盖实物套准、实边吸附裁边、透明/黑底查边、停印快照救回、免 PS 拆 PSD、安可 Live2D 桌宠与按需开启的实验性 3D 浮雕。未来官方更新若改变前端签名，自动安全回退原生路径。

---

<a id="download-quickstart"></a>
## ⚡ 下载与上手（一仓多端，按需选一个即可）

| 使用形态 | 适合人群 | 一键入口 |
| :--- | :--- | :--- |
| **桌面精简版（Lite · 推荐）** | 99% Win / Mac 用户（零显卡 · 零 Python） | 右上角 **`Code → Download ZIP`** 解压，Win 双击 [`Start-CraftKit.cmd`](./desktop/Start-CraftKit.cmd) · Mac 双击 [`Start-CraftKit-Mac.command`](./desktop/Start-CraftKit-Mac.command) |
| **桌面进阶版（Pro · 可选）** | 有 NVIDIA 独显（8GB+）或本机 Photoshop | 在同一解压目录双击 [`Start-CraftKit-Pro.cmd`](./desktop/pro/Start-CraftKit-Pro.cmd)（[配置指南](./desktop/pro/README_PRO.md)） |
| **Chrome / Edge 网页扩展** | 官方网页版 2D 编辑器（内置 9 款纯前端） | 从 [Releases](https://github.com/wukong0916/eufyMake-CraftKit/releases/latest) 下 `WebExt` 压缩包解压加载（[扩展教程](./extension/README_EXT.md)） |
| **Web 离线印前伴侣** | macOS / iPad / 没装 Studio 的修图机 | [直接在线打开](https://wukong0916.github.io/eufyMake-CraftKit/) 或双击本地 [`web/index.html`](./web/index.html)（100% 本地不上传） |

> 启动后按 **`Ctrl+Shift+P`**（Mac 为 `Cmd+Shift+P`）或点左下角**安可小助手**打开总控台；未启 Pro 时自动隐藏独显按钮，零报错干扰。

<details>
<summary><strong>🤖 看不懂 GitHub 或不会装？点此展开，把提示词复制给你的 AI 帮你一键装好</strong></summary>

直接把下面这段话发给 Antigravity、Cursor、Claude Code、Codex、ChatGPT 等任意 AI 助手即可：

```text
请帮我下载并启动开源插件项目 eufyMake-CraftKit：
https://github.com/wukong0916/eufyMake-CraftKit

请按以下要求操作，并在关键步骤向我确认：
1. 检查我的电脑系统和已安装的 eufyMake / Anker Make Studio 路径，
   确认我需要「精简开箱版（Lite，零显卡零 Python）」还是同时启用
   「进阶独显扩展（Pro，需 NVIDIA 独显或本机 Photoshop）」。
2. 把仓库拉取或下载解压到干净的无特殊符号目录（如用户目录下的
   eufyMake-CraftKit），不要修改官方 Studio 的任何安装文件。
3. 确认当前没有正在进行的打印任务，再运行对应启动器：
   Windows 运行 desktop/Start-CraftKit.cmd（可选桌面快捷方式
   desktop/创建桌面快捷方式.cmd），macOS 运行
   desktop/Start-CraftKit-Mac.command。
4. 启动后教我按 Ctrl+Shift+P（Mac 为 Cmd+Shift+P）或点左下角
   安可小助手打开总控台，并提醒我阅读「快照复用 / 软白墨解锁 /
   实验性 3D 浮雕（默认关闭，须在维护 → 实验室确认风险后开启）」
   的安全注意事项。
```

</details>

<details>
<summary><strong>📦 展开查看：完整安装步骤（Win / Mac / 网页扩展 / 命令行校验脚本）</strong></summary>

1. **Windows 桌面精简版（Lite）**：
   - 下载 ZIP 解压后双击 [`desktop/Start-CraftKit.cmd`](./desktop/Start-CraftKit.cmd)。未装 Node.js 22+ 时自动拉取经 **OpenJS 数字签名 + SHA-256** 校验的便携 `node.exe`（无需管理员、不写注册表）。
   - 若 Studio 已在无调试口状态下运行，默认**不强关**（防止打断打印），确认后再重启注入；注入后黑框自动关闭，退出 Studio 后 15 秒自动清理后台进程。
   - 双击 [`desktop/创建桌面快捷方式.cmd`](./desktop/创建桌面快捷方式.cmd) 可建安可图标快捷方式；手动停止后台双击 [`desktop/Stop-CraftKit.cmd`](./desktop/Stop-CraftKit.cmd)。
2. **macOS 桌面精简版（🧪 实验性 · 未真 Mac 实测）**：
   - 先完整退出 Studio（`Cmd+Q`），双击 [`desktop/Start-CraftKit-Mac.command`](./desktop/Start-CraftKit-Mac.command)（或终端运行 `./desktop/start-studio-mac.sh`）。自动识别 Homebrew/nvm/fnm/volta/mise/asdf 的 Node 22+，缺失时拉取经 **SHA-256 + Apple Developer ID `codesign`** 校验的便携 Node 22（自动区分 Apple Silicon / Rosetta 2）。
3. **进阶独显扩展（Pro · 可选）**：
   - 双击 [`desktop/pro/Start-CraftKit-Pro.cmd`](./desktop/pro/Start-CraftKit-Pro.cmd) 按向导自动建独立 `.venv`、校验下载模型并热解锁 4 项扩展（本地 RTX 3D 浮雕工坊、本地 AI 超清、视觉一键自动套准、本机 Photoshop 桥），无需重启 Studio（详见 [`desktop/pro/README_PRO.md`](./desktop/pro/README_PRO.md)）。
4. **官方网页版扩展（Chrome / Edge ≥ 111）**：
   - 推荐直接从 [Releases](https://github.com/wukong0916/eufyMake-CraftKit/releases/latest) 下载编译好的 `WebExt` ZIP 解压（或自行运行 `node extension/build-extension.mjs` 生成 `extension/dist/`）。
   - **Chrome**：`chrome://extensions` → 右上角开「开发者模式」→ 点「加载未打包的扩展程序」（勿点打包）→ 选解压后的目录。
   - **Edge**：`edge://extensions` → 左侧栏开「开发人员模式」→ 点「加载解压缩的扩展」→ 选解压后的目录。
   - 打开官方网页 2D 编辑器（国区 `makeitreal-beta.eufymake.com.cn/editor/2d` / 国际区 `makeitreal-beta.eufymake.com/editor/2d`；从首页跳转进来请按一次 `F5`），详见 [`extension/README_EXT.md`](./extension/README_EXT.md)。
5. **命令行校验脚本（先审后跑 · 支持固定版本与 SHA-256 校验）**：
   根目录提供 [`install.ps1`](./install.ps1)（Win）与 [`install.sh`](./install.sh)（Mac），防脏目录/符号链接/路径穿越并支持 `-ExpectedZipSha256`；不建议直接管道执行流动 `main`，请下载审阅后按固定标签运行：
   ```powershell
   # Windows PowerShell
   irm https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.2/install.ps1 -OutFile install.ps1
   notepad .\install.ps1
   .\install.ps1 -Repo "wukong0916/eufyMake-CraftKit" -Ref "v1.0.2"
   ```
   ```bash
   # macOS Terminal（实验性）
   curl -fsSL https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.2/install.sh -o install.sh
   less install.sh
   CRAFTKIT_REPO="wukong0916/eufyMake-CraftKit" CRAFTKIT_REF="v1.0.2" bash install.sh
   ```

</details>

<details>
<summary><strong>🧭 展开查看：平台实测边界、手机端说明与多品牌 UV 机型规划（xTool / 长朗）</strong></summary>

- **Windows 10/11**：多台实机实测通过（适配 Studio `5.0.5–5.2.4`）。
- **macOS（实验性）**：按官方 Universal 包与 Apple 签名规范编写，**尚未在真 Mac 上跑过官方 macOS Studio**，欢迎社区实测反馈；也可零安装直接用 [`web/index.html`](./web/index.html)。
- **手机端（iOS / Android）**：官方 App 受签名与沙盒保护，不支持也不建议重打包 APK 注入；可用手机/iPad 浏览器直接打开 [Web 离线伴侣](https://wukong0916.github.io/eufyMake-CraftKit/) 做印前处理后再经官方云同步发印。
- **🥞 后续多品牌适配展望（画饼中）**：后续计划逐步探索适配 **xTool**、**长朗（Changlang）** 等主流桌面 UV 打印机及上位机工作流，欢迎对应机型玩家提交 Issue 共建。

</details>

---

<a id="workflow-demos"></a>
## 🎬 实机效果演示

<div align="center">
  <img src="./docs/images/demo-prepress-workflow.gif" alt="Real Snapshot UV Pre-Press Workflow Live Demo" width="96%" />
  <br />
  <sub><b>印前全流程直录</b>：真实台面快照 → 锚点套准 → 半透 / 轮廓 / 四角 16× 放大镜复核 → 无损微出血 → 实边吸附去杂 → 半透/纯黑查边 → 快照保护与 Alt+H 专注画布</sub>
</div>

<br />

<div align="center">
  <img src="./docs/images/plugins/09-magic-height-portrait.jpg" alt="3D Relief Generation and Heightmap Sculptor Real Portrait Showcase" width="96%" />
  <br />
  <sub><b>实验性 3D 浮雕与高度图魔棒精修</b>：本地 RTX 生成人像纯几何高度图 → <code>浮雕精修 v5.4</code> 彩图魔棒分离西装/领带/腰带扣调高 → 独立彩图参考窗 + 实时 3D 平滑预览（<b>默认关闭，须在「总控台 → 维护 → 🧪 实验室」确认风险开启</b>）</sub>
</div>

> 💡 **3D 浮雕尺寸提示**：UV 浮雕物理总厚上限为 `5mm`，高清图导入铺满整板（`335mm`）时高宽比变小会显得偏平；日常徽章/立牌建议先缩至 **`60~140mm`** 再生成（面板过大时也会自动提醒）。

<a id="upcoming-preview"></a>
### 🔮 后续大版本预告 · 叠色立体微切片（Coming Soon · v1.x 不含代码）

> 高风险底层排层实验项目（纯 2D 锁 Z 防层纹与侧壁叠色），对基材起翘、白彩机械套位与墨水批次高度敏感。为保障首版用户设备安全，**当前 v1.x 公开仓库暂不包含该功能源码**，仅放实机测试画面预告，待稳定性与标定闭环彻底成熟后再发布。

| 实机 E1 打印床中段实拍：纯白立体内芯 + 贴合彩壳测试 | 实机切片剖视演示：纯 2D 锁 Z 分层与侧壁上色预览 |
| :---: | :---: |
| <img src="./docs/images/preview-layered-color-print.jpg" alt="Real eufyMake E1 Bed Mid-Print Layered 3D Color Test" width="100%" /> | <img src="./docs/images/demo-slicer-workflow.gif" alt="Layered 3D Color Slicer Preview Demo" width="100%" /> |

---

<a id="plugin-gallery"></a>
## 🧩 全部插件一览（默认零显卡可用，图文详解按需展开）

| 插件模块 | 核心用途 | 档位 / 默认状态 |
| :--- | :--- | :--- |
| **安可 Live2D & E宝小助手** (`mascot-buddy.js`) | 左下角 WebGL2 互动桌宠（5 种外观 · 4 档尺寸）、总控台入口与打印状态播报 | Lite & Web 扩展 · 默认开 |
| **精准套准对齐** (`snap-align.js`) | 面向台面快照的空心锚点对齐、多图 Group 联合对齐、`0.01–0.50mm` 微出血与 16× 放大镜 | Lite & Web 扩展 · `Beta` |
| **实边吸附与去杂裁边** (`tight-bounds.js`) | 按真实可见像素磁吸（含中空画框内孔、`0/2/3/5mm` 间距）与透明空边/白墨杂点精裁 | Lite & Web 扩展 · 默认开 |
| **快照复用与停印救回** (`snapshot-vault.js`) | 停印后一键救回台面快照 + 3 槽本地治具库（`.emsnap.json`），带 SN 强校验安全内核 | Lite · `⚠️ 硬件风险` |
| **多色背景替换** (`canvas-bg.js`) | `Alt+B` / 右键 8 色检查背景（含半透棋盘格、纯黑底查白边），发印导出自动还原纯白 | Lite & Web 扩展 · 默认开 |
| **免装 PS 分层拆 PSD** (`psd-layers.js`) | 浏览器纯本地解析 8-bit PSD 保留蒙版/坐标；连 Pro PS 桥升级支持 PSB/16-bit/智能对象 | Lite & Web 扩展 · 默认开 |
| **魔术擦除 / 高清导出** (`magic-eraser` / `hd-export`) | 画布内容差羽化抠透明 + PS 同款边缘净化（支持撤销）+ 300–1200 DPI 无损导出 | Lite & Web 扩展 · 默认开 |
| **极速专注 / 全球社区 / 总控台** | 闲置省电、`Alt+H` 专注大画布、首页直达光栅工坊与三区画廊、`Ctrl+Shift+P` 快捷键总控 | Lite · 默认开 |
| **软白墨超高质量解锁** (`soft-ultra-unlock.js`) | 解除官方软白墨超高质量限制（厚软白易起泡，仅按需开启） | Lite · `⚠️ 默认关闭` |
| **浮雕高度精修** (`magic-height.js`) | 彩图/轮廓魔棒选区、独立彩图参考窗、纯灰度/叠底/热力图与 3D 实印平滑预览 | Lite & Web · `🧪 默认关闭` |
| **本地 RTX 3D 浮雕工坊** (`craft-forge.js`) | 「纯人物特化 / 带背景突人」纯几何 3D 高度图生成（53° 坡度软限） | Pro 独显 · `🧪 默认关闭` |
| **本地 AI 无损超清 & 视觉套准** (`img-enhance.js`) | Real-ESRGAN / AnimeSharp 本地放大（最高 6144px）与一键视觉套准 | Pro 独显 · 按需启用 |

<details>
<summary><strong>🖼️ 展开图鉴 1/3：日常主力插件（安可小助手 · 精准套准 · 实边裁边 · 快照复用 · 8色背景）</strong></summary>

#### 1. 安可 Live2D & E宝桌面互动小助手 (`mascot-buddy.js`)
提供 **安可·Live2D（WebGL2 骨骼追踪、眨眼呼吸与点击互动）**、**安可 Q 版**、**安可·立绘**、**紧凑 E宝** 与 **极简按钮** 五种外观及四档尺寸，专注模式自动休眠省资源。
<img src="./docs/images/plugins/15-mascot-buddy.png" alt="Anko Live2D, Anko Chibi, Anko Portrait and Compact E-Bo" width="100%" />

#### 2. 精准套准对齐 (`snap-align.js`) `🧪 Beta`
按「粗拖定位 → 无损微出血 → 像素级验收」三步对位：支持矩形/圆/椭圆/多边形与官方 Group 联合对齐、空心锚环吸附、`0.01–0.50mm` 微出血、半透/荧光轮廓/红青闪视与 16× 四角光学镜（接 Pro 桥解锁视觉一键自动套准）。
<img src="./docs/images/plugins/02-snap-align.png" alt="Precision Registration Align on Real Bed Snapshot" width="100%" />

| 3. 实边吸附与去杂裁边（内孔吸附 + 同步裁高度图） | 4. 快照复用与停印救回（3 槽治具库 + SN 强校验） |
| :---: | :---: |
| <img src="./docs/images/plugins/03-tight-bounds.png" alt="Real-Edge Snap and Dust Cleanup" width="100%" /> | <img src="./docs/images/plugins/04-snapshot-vault.png" alt="Snapshot Vault and Recovery" width="100%" /> |

#### 5. 背景替换 (`canvas-bg.js`)
左键或 `Alt+B` 速切纯白 / 半透棋盘格 / 深灰 / 纯黑，右键弹出完整 8 色反显色板；纯视口渲染，**打印、导出与快照始终自动恢复纯白底**。
<img src="./docs/images/plugins/05-canvas-bg.png" alt="Canvas Background Replace — Transparent Checkerboard and Pure Black" width="100%" />

</details>

<details>
<summary><strong>🖼️ 展开图鉴 2/3：效率与画布工具（免 PS 拆 PSD · 魔术擦除 · 高清导出 · 专注视图 · 全球社区 · 总控台）</strong></summary>

#### 6. PSD 分层导入 (`psd-layers.js`)
内置离线 JS 解析引擎，免装 PS 拆分导入 8-bit PSD（含蒙版与可见性）；连本机 PS Pro 桥升级支持 PSB、16-bit 与智能对象。
<img src="./docs/images/plugins/06-psd-layers.png" alt="PSD Layered Import" width="100%" />

| 7. 魔术擦除（画布内羽化抠透明 · 带撤销栈） | 8. 高清导出（300–1200 DPI 无损 PNG / 直连 PS） |
| :---: | :---: |
| <img src="./docs/images/plugins/07-magic-eraser.png" alt="Magic Eraser" width="100%" /> | <img src="./docs/images/plugins/08-hd-export.png" alt="HD Export" width="100%" /> |

| 9. 极速与专注视图（闲置停 3D · Alt+H 收边栏） | 10. 全球社区与内置光栅工坊（CN/US/EU 公开画廊） |
| :---: | :---: |
| <img src="./docs/images/plugins/12-perf-focus.png" alt="Speed and Focus Canvas View" width="100%" /> | <img src="./docs/images/plugins/13-global-hub.png" alt="Global Community Hub and Lenticular Lab" width="100%" /> |

#### 11. 统一三页总控台 & 快捷键 & 软白墨解锁 (`em-plugin-runtime.js` + `soft-ultra-unlock.js`)
`Ctrl+Shift+P` / `Cmd+Shift+P` 集中管理插件开关、桌宠皮肤、快捷键录制、实验室风险解锁、一键解卡与软白墨超高质量开关（默认关闭）。
<img src="./docs/images/plugins/14-console-hotkeys.png" alt="CraftKit 3-Tab Console and Custom Hotkeys" width="100%" />

</details>

<details>
<summary><strong>🖼️ 展开图鉴 3/3：实验性 3D 浮雕、Pro 超清与 Web 离线伴侣</strong></summary>

> **开启方式**：`craft-forge.js` 与 `magic-height.js` 均**默认关闭**，请在「总控台 → 维护 → 🧪 实验室 · 实验性 3D 浮雕」勾选风险确认后自行开启（Pro 配置见 [`desktop/pro/README_PRO.md`](./desktop/pro/README_PRO.md)）。

| 12. 浮雕高度精修 (`magic-height.js`) `🧪 默认关闭` | 13. 本地 RTX 3D 浮雕工坊 (`craft-forge.js`) `🧪 默认关闭` |
| :---: | :---: |
| <img src="./docs/images/plugins/09-magic-height-portrait.jpg" alt="Heightmap Sculptor Live Portrait Selection" width="100%" /> | <img src="./docs/images/plugins/10-craft-forge.png" alt="3D Relief Forge Pro" width="100%" /> |

| 14. 浮雕精修多视图（纯灰度/叠底/热力/3D 预览） | 15. 本地 AI 无损超清 (`img-enhance.js` · Pro) |
| :---: | :---: |
| <img src="./docs/images/plugins/09-magic-height.png" alt="Heightmap Sculptor Multi-View" width="100%" /> | <img src="./docs/images/plugins/11-img-enhance.png" alt="Local AI Upscaler Pro" width="100%" /> |

#### 跨平台零安装 · Web 离线印前伴侣 (`web/index.html`)
100% 浏览器本地离线计算（绝不上传图片）：批量去杂裁边、魔术抠底、毫米级微出血、PNG DPI 写入、离线拆 PSD 导出 `.zip` 与高度图 3D 预览。
<img src="./docs/images/web-companion.png" alt="eufyMake CraftKit Web Offline Companion" width="100%" />

</details>

---

<a id="hardware-risks"></a>
## ⚠️ 硬件风险、开源协议与社区

绝大多数插件仅作用于本地画布与界面，不触碰打印机运动与出墨；以下 3 类功能涉及测高复用、解锁限制或高厚浮雕，**内置软件防护不能替代发印前的人工目视检查**（安全架构详见 [`SECURITY.md`](./SECURITY.md)）：

| 风险 / 实验功能 | 默认状态 | 核心风险与必做人工核查 |
| :--- | :---: | :--- |
| **快照复用** (`snapshot-vault.js`) `⚠️` | 手动载入触发 | 跳过重新拍照测高，若更换厚材/移位会**撞头**；强制校验设备 SN + 三级确认，**发印前务必目视确认台面一致**。 |
| **软白墨超高质量解锁** (`soft-ultra-unlock.js`) `⚠️` | **默认关闭** | 厚软白（`>2.5mm`）超高质量易**起泡/针孔**；厚件建议保持关闭，改用高质量。 |
| **3D 浮雕工坊 & 高度精修** (`craft-forge` / `magic-height`) `🧪` | **默认关闭** | 须在 `维护 → 🧪 实验室` 确认风险开启；高厚/陡崖易**层纹、起泡或刮头**，走原生切片，**发印前务必核对 3D 预览并小样试印**。 |

<a id="community-credits"></a>
<details>
<summary><strong>🤝 展开查看：社区同类项目对照、灵感致谢（AnkerMake-PhotoHub）与控墨通道说明</strong></summary>

本项目的 **PSD 分层导入** 等原画布工作流思路深受社区开源项目 **[ZZXlab / AnkerMake-PhotoHub](https://github.com/ZZXYWQ/AnkerMake-PhotoHub)**（MIT）启发，特此诚挚致谢！两者定位互补（不建议同时叠加注入同一 Studio 实例）：

| 功能方向 | `AnkerMake-PhotoHub` | `eufyMake-CraftKit`（本项目） | 重叠与取舍说明 |
| :--- | :--- | :--- | :--- |
| **PSD 分层导入** | 原画布导入 8-bit PSD + 复合工艺合成 | 离线 JS 8-bit PSD + 可选 PS 桥（PSB/16-bit） | **灵感致谢**：参考社区思路独立实现双引擎与 Web 伴侣。 |
| **画布内像素编辑** | PS 级完整原画布像素编辑器 | 轻量魔术擦除 + 8 色查边背景 | **部分重叠**：重度修图用 PhotoHub，轻量抠查用 CraftKit。 |
| **墨水通道控制** | **强项**：逐层 CMYK/W/G 精控与五路 TIFF | **已主动搁置归档**（移除早期 `ink-channels.js`） | **不重复造轮子**：官方已补齐部分设置且 PhotoHub 更系统。 |
| **本地 AI 浮雕** | 单 EXE 零配置 CPU 深度/笔触模型 | 可选 RTX Pro 精雕 + 原生编辑器 Float32 精修 | **路线互补**：CPU 开箱 vs 高显存精雕与轮廓魔棒。 |
| **拍照校准 / 套准** | 点阵相机标定与透视校正 | 空心锚点套准、实边/内孔吸附、微出血与 16× 镜 | **互补**：畸变标定 vs 台面快照直接套准。 |
| **各自独有强项** | **超长卷材解限**、13 国语言、单 EXE | **零改包 CDP 热注入**、**快照防撞内核**、**安可 Live2D**、**网页 MV3 扩展 & 离线伴侣** *(及 v2 叠色预告)* | 按各自场景自由选配。 |

</details>

<a id="licenses"></a>
<a id="disclaimer"></a>
<details>
<summary><strong>📄 展开查看：MIT 开源协议明细、第三方授权与完整免责声明</strong></summary>

全部原创源码采用 **[MIT License](./LICENSE)**，完整第三方清单见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)，完整中英文法律声明见 **[`DISCLAIMER.md`](./DISCLAIMER.md)**：

| 组件类别 | 路径 / 依赖 | 适用协议 | 说明 |
| :--- | :--- | :--- | :--- |
| **CraftKit 原创源码** | `desktop/**`, `extension/**`, `web/**`, `install.ps1`, `install.sh` | **MIT** | 自由使用、修改与分发，保留版权声明即可。 |
| **内置 Live2D 引擎** | `desktop/runtime/assets/live2d/iki-runtime.bundle.js` (`zeikar/iki`) | **MIT** | 构建期静态打包，运行时零 HTTP `eval`。 |
| **内置离线 PSD 库** | `ag-psd` / `base64-js` / `pako` | **MIT / Zlib** | 本地离线解析 PSD。 |
| **便携运行环境** | 便携 Node.js 22 LTS（未入库，按需校验拉取） | **Node.js (MIT)** | Win 验 Authenticode + SHA-256，Mac 验 SHA-256 + `codesign`。 |
| **Pro Python 依赖** | [`desktop/pro/requirements.txt`](./desktop/pro/requirements.txt) | **BSD-3 / MIT / Apache-2.0** | 仅启用 Pro 时装入本地 `.venv`。 |
| **Pro 可选人脸扩展** | [`desktop/pro/requirements-face-optional.txt`](./desktop/pro/requirements-face-optional.txt) (`ultralytics`) | **AGPL-3.0** | 与基础依赖完全隔离，仅用户显式选择后安装。 |
| **Pro 本地 AI 权重** | Real-ESRGAN / StableNormal / DepthPro / BiRefNet 等 | **遵循各上游模型卡协议** | 仓库不含权重，由用户按需自行下载核对商用条款。 |
| **吉祥物美术与截图** | `desktop/runtime/assets/sprites/*`, `anko.iki`, `docs/icon.png`, `docs/images/*` | **非 MIT（社区非商配套）** | 社区版可原样非商保留；商业二次分发请换自有素材。Anker / eufyMake 商标归安克创新所有。 |

**免责声明摘要**：
1. **非官方独立社区项目**：与安克创新（Anker Innovations）/ eufyMake / Anker Make / Adobe / xTool / 长朗等厂商无任何隶属、授权或背书关系。
2. **「按现状」提供、风险自负**：UV 打印机属精密设备，使用本套件（尤其 `snapshot-vault.js`、`soft-ultra-unlock.js`、实验性 3D 浮雕）可能因基材起翘、测高误差或误操作导致喷头撞击、刮蹭、起泡、耗材浪费或保修失效；软件门控仅作辅助，作者与贡献者在法律允许最大范围内不承担直接或间接损失责任。
3. **版权与第三方改包免责**：用户须自行确保打印图案具备合法版权；作者不对非官方渠道获取的第三方修改/二次打包版本承担责任。

</details>

---

<p align="center">
  💬 <b>eufyMake 用户交流群（QQ 群，本人非群主）</b>：<code>739909067</code> ·
  <a href="./LICENSE">MIT License</a> ·
  <a href="./SECURITY.md">安全架构</a> ·
  <a href="./DISCLAIMER.md">免责声明</a> ·
  <a href="./CHANGELOG.md">更新日志</a>
</p>
