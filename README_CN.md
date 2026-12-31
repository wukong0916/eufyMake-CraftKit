<div align="center">
  <img src="./docs/icon.png" alt="eufyMake CraftKit Icon" width="108" />
  <h1>eufyMake CraftKit</h1>
  <p><strong>开源免费的 eufyMake / Anker Make Studio 桌面端插件套件 &amp; 跨平台离线印前伴侣</strong></p>
  <p>
    <a href="./README.md">English Docs</a> ·
    <a href="#download-quickstart">下载与上手</a> ·
    <a href="#workflow-demos">实机演示</a> ·
    <a href="#upcoming-preview">大版本预告</a> ·
    <a href="#hardware-risks">风险说明</a> ·
    <a href="#plugin-gallery">全插件图鉴</a> ·
    <a href="#community-credits">灵感致谢与同类项目</a> ·
    <a href="#licenses">开源协议</a> ·
    <a href="#disclaimer">免责声明</a> ·
    <a href="./CHANGELOG.md">更新日志</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/eufyMake%20Studio-5.0.5%20~%205.2.4-16a34a" alt="Studio 5.0.5-5.2.4" />
    <img src="https://img.shields.io/badge/Zero%20Binary%20Patch-CEF%20CDP%20热注入-6366f1" alt="Zero Patch" />
    <img src="https://img.shields.io/badge/License-MIT-10b981" alt="MIT License" />
    <img src="https://img.shields.io/badge/叠色立体-后续大版本预告-f59e0b" alt="Layered 3D Color Coming Soon Preview" />
    <img src="https://img.shields.io/badge/eufyMake%20用户交流群-739909067-12B7F5" alt="eufyMake 用户交流群 739909067（本人非群主）" />
  </p>
  <img src="./docs/images/banner-craftkit.png" alt="eufyMake CraftKit Hero Banner — Anko & E-Bo" width="100%" />
</div>

---

**eufyMake CraftKit** 是面向 **eufyMake Studio 5.0.5–5.2.4（Anker Make Studio）桌面端** 的社区开源增效套件，覆盖 UV 印前实物套准、实边吸附裁边、透明底/黑底查边、快照停印救回、免 PS 拆 PSD、魔术擦除、高清导出、桌面互动小助手以及按需确认风险后开启的本地 3D 浮雕与高度精修工作流。  
采用本机回环 CEF CDP (`127.0.0.1:9230`) 内存热注入，**不修改任何官方安装文件，退出即还原原生环境**；当未来官方更新导致前端签名变化时，注入器会自动安全回退原生路径。

---

<a id="download-quickstart"></a>
## 下载与快速上手（精简开箱版 vs 进阶独显版）

本仓库采用**「一仓两档 · 按需启用」**，无需在多个分支间来回折腾：下载同一份仓库即可开箱使用 **10 项零显卡日常主力插件**（另含默认关闭、需确认风险后手动开启的 **实验性 3D 浮雕** 与 **软白墨超高质量开关**），拥有 NVIDIA 独显或本机 Photoshop 的玩家可随时一键解锁 **Pro 进阶扩展**。

### 版本区别速览

| 版本档位 | 适合人群 | 环境要求 | 包含功能 | 获取与启动方式 |
| :--- | :--- | :--- | :--- | :--- |
| **精简开箱版（Core / Lite）**<br/>*默认推荐，覆盖 99% 用户* | 普通 Windows / macOS 用户 | **零 Python · 零独立显卡 · 零 `npm install`**<br/>（首次启动自动配好经数字签名与 SHA-256 校验的便携 Node 22） | **10 项开箱主力插件 + 按需开启的实验扩展**：安可 Live2D / E宝小助手、精准套准对齐 `测试版`、实边吸附与去杂裁边、快照复用与停印救回、多色背景替换、免装 PS 导入 PSD、魔术擦除、高清导出、极速与专注画布、全球社区与内置光栅工坊、统一总控台与自定义快捷键；另含**默认关闭**的 **浮雕高度精修 `实验性`**（须在 `总控台 → 维护 → 🧪 实验室` 确认风险后自行开启）与 **软白墨超高质量开关**。<br/>*未启 Pro 时自动隐藏独显按钮，零报错干扰。* | 下载仓库压缩包（或 `git clone`）解压：<br/>• **Win**：双击 [`desktop/Start-CraftKit.cmd`](./desktop/Start-CraftKit.cmd)<br/>• **Mac** *(实验性)*：双击 [`desktop/Start-CraftKit-Mac.command`](./desktop/Start-CraftKit-Mac.command) |
| **进阶独显扩展（Pro）**<br/>*按需一键扩展* | 拥有 NVIDIA 独显（8GB+ 显存）或本机 Photoshop 的进阶玩家 | 需 NVIDIA CUDA 显卡（用于本地 AI 浮雕/超清）或本机已装 Photoshop（用于 PSD 桥）；向导自动建独立 `.venv` 并校验下载模型 | 在精简版全部能力之上，**热解锁 4 项重算扩展**：**本地 RTX 3D 浮雕工坊 `实验性`**（纯人物特化 / 带背景突人，**默认关闭，须在 `总控台 → 维护 → 🧪 实验室` 确认风险后自行开启**）、本地 AI 无损超清、视觉一键自动套准 `测试版`、本机多版本 Photoshop 桥。启动即解锁，无需重启 Studio。 | 在同一解压目录双击 [`desktop/pro/Start-CraftKit-Pro.cmd`](./desktop/pro/Start-CraftKit-Pro.cmd) 按菜单向导配置并启动（详见 [`README_PRO.md`](./desktop/pro/README_PRO.md)） |
| **官方网页版扩展（MV3）**<br/>*依托官方网页版 · 零重造轮子* | Windows / macOS / Linux 浏览器用户 | **Chrome / Edge / Brave / Arc ≥ 111**（零 `permissions` · 零本机回环请求） | 直接附加到官方 MakeItReal 网页版 2D 编辑器（`/editor/2d`），内置 **9 项纯前端零硬件插件**（离线 PSD、实边吸附、魔术擦除、8 色查边、高清导出、套准对齐、极速专注、安可 Live2D，以及默认关闭需确认开启的浮雕高度精修），严禁打包底层打印机硬件插件。 | 运行 `node extension/build-extension.mjs` 生成 `extension/dist/`：<br/>• **Chrome**：`chrome://extensions` → 右上角开「开发者模式」→ 点「加载未打包的扩展程序」选 `extension/dist`<br/>• **Edge**：`edge://extensions` → 左侧栏开「开发人员模式」→ 点「加载解压缩的扩展」选 `extension/dist`<br/>（详见 [`extension/README_EXT.md`](./extension/README_EXT.md)） |
| **Web 离线印前伴侣**<br/>*跨平台零安装* | macOS / iPad / 没装 Studio 的修图电脑 | **零安装 · 纯浏览器本地计算**（图片绝不上传服务器） | 独立离线印前工具页：批量去杂裁边、魔术抠底、毫米级微出血与 DPI 写入、免 PS 拆 PSD 导出 `.zip`、高度图 3D 预览。 | 双击同仓库内 [`web/index.html`](./web/index.html) 即可直接使用 |

### 30 秒下载与启动步骤

1. **下载代码包**：点击本仓库页右上角 **`Code` → `Download ZIP`** 下载并解压到任意目录（或执行 `git clone`）。
2. **Windows 启动（精简开箱版）**：
   - 双击 [`desktop/Start-CraftKit.cmd`](./desktop/Start-CraftKit.cmd)。首次运行若本机未装 Node.js 22+，会自动下载经 **OpenJS 数字签名 + SHA-256** 双重校验的便携版 `node.exe`（不写注册表、无需管理员）。
   - 若 Studio 已在不带调试端口状态下运行，启动器默认**不自动强关**（防止打断进行中的打印），需你确认后再启动；注入完成后黑框自动关闭，后台静默守护并在关闭 Studio 后 15 秒自动退出。
   - *（推荐）* 双击 [`desktop/创建桌面快捷方式.cmd`](./desktop/创建桌面快捷方式.cmd) 生成带**安可 Q 版图标**的桌面快捷方式；如需手动停止守护进程，双击 [`desktop/Stop-CraftKit.cmd`](./desktop/Stop-CraftKit.cmd)。
3. **macOS 启动（精简开箱版 · 🧪 实验性 / 未真 Mac 实测）**：
   - 建议先完整退出 Studio（`Cmd+Q`），再双击 [`desktop/Start-CraftKit-Mac.command`](./desktop/Start-CraftKit-Mac.command)（或在终端运行 `./desktop/start-studio-mac.sh`）。
   - 自动识别 Homebrew / nvm / fnm / volta / mise / asdf 中的 Node 22+；若未安装，自动下载经 **SHA-256 + Apple Developer ID `codesign`** 校验的便携 Node 22（自动区分 Apple Silicon 与 Rosetta 2），默认后台静默守护，Studio 内按 `Cmd+Shift+P` 呼出总控台。
4. **进阶独显扩展（可选）**：
   - 在已解压的仓库中双击 [`desktop/pro/Start-CraftKit-Pro.cmd`](./desktop/pro/Start-CraftKit-Pro.cmd)，按引导一键完成环境检测、虚拟环境创建、模型下载与本地服务启动，详细说明见 [`desktop/pro/README_PRO.md`](./desktop/pro/README_PRO.md)。
5. **官方网页版扩展安装（Chrome / Edge · 跨系统通用）**：
   - 在仓库根目录运行 `node extension/build-extension.mjs` 生成 `extension/dist/` 文件夹（若未全局安装 Node，先跑过桌面启动器即可复用便携 Node，详细图文步骤见 [`extension/README_EXT.md`](./extension/README_EXT.md)）。
   - **Chrome**：地址栏打开 `chrome://extensions` → 开启**右上角「开发者模式」** → 点左上角 **「加载未打包的扩展程序」**（勿点「打包扩展程序」）→ 选中 `extension/dist` 文件夹。
   - **Edge**：地址栏打开 `edge://extensions` → 开启**左侧栏「开发人员模式」** → 点顶部 **「加载解压缩的扩展」** → 选中 `extension/dist` 文件夹。
   - 打开官方网页 2D 编辑器（国区 `https://makeitreal-beta.eufymake.com.cn/editor/2d` / 国际区 `https://makeitreal-beta.eufymake.com/editor/2d`；若从首页跳转进入请按一次 `F5` 刷新），看到左下角安可小助手即生效。

### 命令行安装脚本（先审后跑 · 支持固定版本与 SHA-256 校验）

仓库根目录提供了公开可审计的加固引导脚本 [`install.ps1`](./install.ps1)（Windows）与 [`install.sh`](./install.sh)（macOS）：拒绝未知/脏/不匹配/符号链接目标目录，对 ZIP 解压强制做防路径穿越、去重、条目与体积上限及单根目录校验（支持固定发布标签/提交与可选 ZIP SHA-256 核验）。出于安全实践，**不建议直接管道执行流动 `main` 分支脚本**，请先下载审阅并指定已发布版本（如 `v1.0.0`）后运行：

```powershell
# Windows PowerShell（推荐：先下载审阅脚本，再指定发布标签执行）
irm https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.0/install.ps1 -OutFile install.ps1
notepad .\install.ps1
.\install.ps1 -Repo "wukong0916/eufyMake-CraftKit" -Ref "v1.0.0"
# 如走 ZIP 校验模式可追加：-ExpectedZipSha256 "<64位SHA256>"
```

```bash
# macOS Terminal（实验性 · 未在真 Mac 实机测试；先下载审阅再运行）
curl -fsSL https://raw.githubusercontent.com/wukong0916/eufyMake-CraftKit/v1.0.0/install.sh -o install.sh
less install.sh
CRAFTKIT_REPO="wukong0916/eufyMake-CraftKit" CRAFTKIT_REF="v1.0.0" bash install.sh
```

### 🤖 看不懂或实在不知道怎么下载安装？直接交给你的 AI 来做

如果你不熟悉 GitHub、压缩包或命令行，直接把下面这段提示词复制给你的 AI 助手（如 Antigravity、Cursor、Claude Code、Codex、ChatGPT 等），让它一步步帮你下载、校验并启动即可：

```text
请帮我下载并启动开源插件项目 eufyMake-CraftKit（仓库地址：https://github.com/wukong0916/eufyMake-CraftKit ）。

请按以下要求操作，并在关键步骤向我确认：
1. 先检查我的电脑系统和已安装的 eufyMake / Anker Make Studio 路径，以及我是否只需要「精简开箱版（Lite，零显卡零 Python）」，还是同时需要「进阶独显扩展（Pro，需 NVIDIA 独显或本机 Photoshop）」。
2. 把仓库拉取或下载解压到一个干净的无特殊符号目录（例如用户目录下的 eufyMake-CraftKit），不要修改官方 Studio 的任何安装文件。
3. 先确认当前没有正在进行的打印任务，再帮我运行对应系统的启动器（Windows 运行 desktop/Start-CraftKit.cmd，macOS 运行 desktop/Start-CraftKit-Mac.command，如需桌面快捷方式可运行 desktop/创建桌面快捷方式.cmd）。
4. 启动后教我按 Ctrl+Shift+P（Mac 为 Cmd+Shift+P）或点击左下角安可小助手打开总控台，并特别提醒我阅读仓库里关于「快照复用 / 软白墨解锁 / 实验性 3D 浮雕（默认关闭，须在维护 → 实验室确认风险后开启）」的安全注意事项。
```

> **平台实测边界与后续机型适配展望**：
> - **Windows 10/11**：已完成多台实机测试（适配 Studio `5.0.5–5.2.4`）。
> - **macOS（实验性）**：启动脚本按官方 Universal 安装包结构与 Apple Developer ID 签名规范静态编写，**目前尚未在真实 Mac 电脑上运行官方 macOS 版 Studio 进行实机测试**；欢迎真 Mac 社区玩家实测反馈，也可零安装直接使用同仓内 [`web/index.html`](./web/index.html) 离线印前伴侣。
> - **手机端（iOS / Android）**：官方手机 App 受系统签名校验与沙盒隔离限制，无法也不建议通过重打包 APK 注入；跨设备需求可通过浏览器打开 `web/index.html` 做离线抠底/裁边/微出血，再通过官方云同步给桌面或手机发印。
> - **🥞 后续多品牌 UV 打印机适配展望（画饼中）**：除当前首发的 eufyMake / Anker Make Studio 外，后续计划将通用印前插件生态与桌面辅助能力逐步拓展适配 **xTool**、**长朗（Changlang）** 等主流桌面 UV 打印机及配套上位机（视实机入手与社区共建进度推进，欢迎拥有对应机型的玩家提交 Issue 或参与共建！）。
> - **💬 eufyMake 用户交流群（QQ 群）**：**`739909067`**（本人非群主，仅作玩家交流群推荐；欢迎晒图、交流 UV 浮雕/叠色实印经验与插件使用心得）。

---

<a id="workflow-demos"></a>
## 实机工作流动图演示

### 演示一 · 对着真实台面快照：UV 印前套准、吸附、查边与快照保护全流程
<div align="center">
  <img src="./docs/images/demo-prepress-workflow.gif" alt="Real Snapshot UV Pre-Press Workflow Live Demo" width="96%" />
  <br />
  <sub>实机直录：基于真实相机台面快照 → 粗拖图案到圆形底材 → 精准对齐与空心锚点 → 开启半透 / 荧光轮廓 / 四角光学镜像素级复核 → 无损微出血外扩盖边 → 实边吸附与去杂裁边 → 半透明棋盘格/纯黑查边 → 快照复用与 Alt+H 专注大画布</sub>
</div>

### 演示二 · 实验性 3D 浮雕生成与人物高度图魔棒精修（实机截图）
<div align="center">
  <img src="./docs/images/plugins/09-magic-height-portrait.jpg" alt="3D Relief Generation and Heightmap Sculptor Real Portrait Showcase" width="96%" />
  <br />
  <sub>实机实拍：本地 RTX 3D 浮雕工坊生成真实人像纯几何高度图 → <code>浮雕精修 v5.4</code> 按彩图魔棒精准选区（西装、领带与腰带金属扣一键分离调高）→ 独立彩图参考小窗 + 右侧实时平滑 3D 验收（<strong>默认关闭，须在「总控台 → 维护 → 🧪 实验室」确认风险后手动开启</strong>）</sub>
</div>

---

<a id="upcoming-preview"></a>
## 🔮 后续大版本重磅预告 · 叠色立体微切片（Coming Soon · 仅作研发预览）

> **说明**：**「叠色立体 · 纯 2D 锁 Z 防层纹与侧壁上色微切片」**属于涉及底层打印机排层改写的高风险实验项目，对基材起翘、白彩机械套位与墨水批次极度敏感。为保障首版开源用户的设备安全与开箱体验，**当前 v1.0 公开仓库暂不包含该功能源码与切片模块**，现仅放出实机研发测试画面作为**后续大版本重磅更新预告**，待物理实印稳定性与标定体系彻底打磨成熟后再择期发布。

| 实机打印床中段实拍：纯白立体内芯 + 贴合彩壳逐层叠加测试 | 实机切片剖视演示：纯 2D 锁 Z 分层与侧壁上色预览 |
| :---: | :---: |
| <img src="./docs/images/preview-layered-color-print.jpg" alt="Real eufyMake E1 Bed Mid-Print Layered 3D Color Test" width="100%" /> | <img src="./docs/images/demo-slicer-workflow.gif" alt="Layered 3D Color Slicer Preview Demo" width="100%" /> |

---

<a id="hardware-risks"></a>
## ⚠️ 涉及打印机硬件与实验性功能的风险说明

> **安全边界声明**：CraftKit 绝大多数插件仅作用于本地画布与界面交互，**不会触碰打印机运动与出墨控制**；以下插件会涉及历史测高复用、解锁官方限制参数或生成/精修高厚度 3D 浮雕高度图，使用不当可能带来**喷头撞击材料、厚浮雕起泡/层纹或耗材浪费**风险。软件内置的安全核验与弹窗仅作**纵深防护**，**不能替代发印前的人工目视检查**。

| 风险 / 实验功能 | 默认状态 | 潜在风险 | 内置防护与必做人工核查 |
| :--- | :---: | :--- | :--- |
| **快照复用与停印救回** (`snapshot-vault.js`) `⚠️ 硬件风险` | 开启（仅手动载入快照时触发复用） | 载入历史/上次快照会跳过重新拍照与激光测高；若台面材料厚度变厚、更换了治具或移动了工件，沿用旧测高会导致**喷头撞击材料**。 | 内置跨热重载持久化安全内核，强制校验当前在线设备 SN（无 SN 旧快照与跨机快照均拒绝复用/发印）、单次原子发印许可及三级弹窗确认。<br/>**必做**：复用快照发印前，务必肉眼确认打印台面材料位置与实际厚度和原快照完全一致。 |
| **软白墨超高质量解锁** (`soft-ultra-unlock.js`) `⚠️ 硬件风险` | **默认关闭**（需在总控台手动开启） | 官方限制软白墨（WF）开启超高质量，是因为厚软白浮雕（`>2.5mm`）在此模式下极易出现**表面起泡与针孔**。 | 插件默认关闭，保持官方限制生效；若需打印厚软白立体件，建议保持关闭或改用「高质量」模式。 |
| **3D 浮雕工坊 & 浮雕高度精修** (`craft-forge.js` / `magic-height.js`) `🧪 实验性` | **默认关闭**<br/>（须在 `总控台 → 维护 → 🧪 实验室` 勾选风险确认后自行开启） | 自动生成或手动调高的高厚度浮雕若未核对 3D 预览、激光测高或存在局部极端陡崖/基材起翘，可能导致**层纹明显、起泡、耗材浪费或喷头刮蹭**；未开启 Pro 桥时浮雕工坊仅显示引导。 | 两者均默认关闭并受实验室风险确认门控（撤销确认即立即停用），仅生成纯几何高度图、走官方原生切片发印；内置 53° 物理坡度软限与超大尺寸高宽比提醒。<br/>**必做**：开启后发印前务必在 Studio 3D 预览中逐角检查厚度与坡度，先用小尺寸试件验证。 |

完整安全架构、本地回环鉴权机制与硬件边界细则请参阅 [`SECURITY.md`](./SECURITY.md)。

---

<a id="plugin-gallery"></a>
## 全插件功能图鉴

### 核心开箱插件 · 精简版全量包含（零显卡 · 零 Python）

#### 1. 安可 Live2D & E宝桌面互动小助手 (`mascot-buddy.js`)
常驻 Studio 画布左下角的桌面伙伴，同时充当插件总控台的快捷入口与任务状态播报员。提供 **安可·Live2D（本地 WebGL2 矢量骨骼动效，支持视线追踪、眨眼、呼吸、点击呆毛/摸头/牵手交互与动作驱动）**、**安可 Q 版（透明动效）**、**安可·立绘（原画精抠）**、**紧凑比例 E宝** 与 **极简「插件」按钮** 五种外观及 **小 / 标准 / 大 / 特大** 四档尺寸；可随浮雕生成进度、打印状态与停印快照救场实时气泡互动，隐藏或进入专注画布时自动休眠省资源。
<img src="./docs/images/plugins/15-mascot-buddy.png" alt="Anko Live2D, Anko Chibi, Anko Portrait and Compact E-Bo" width="100%" />

#### 2. 精准套准对齐 (`snap-align.js`) `🧪 测试版 Beta`
针对有底材/治具的 UV 实物精准对位打印。面对相机拍下的台面快照，按「**粗拖定位 → 无损微出血 → 像素级验收**」三步操作：支持矩形、圆形、椭圆、多边形及**官方多图组合 (`Group`) 联合对齐**；拖拽空心锚环即可对准底材边缘并自动吸附；提供 `0.01–0.50mm` 无损微出血外扩盖边或内缩留白；配备**实时半透、荧光绿轮廓、红青闪烁与四角/圆环 16× 光学放大镜**，可对着实物边缘逐像素复核。（接入 Pro 桥后可进一步解锁视觉一键自动套准。）
<img src="./docs/images/plugins/02-snap-align.png" alt="Precision Registration Align on Real Bed Snapshot" width="100%" />

#### 3. 实边吸附与去杂裁边 (`tight-bounds.js`)
把「排图对齐」与「清理废像素」分为两个独立标签页：
- **实边吸附**：忽略透明留白框，直接按图像的真实可见像素边界进行磁吸对齐；与官方画布吸附互补不冲突，并支持**中空画框内实边吸附**、缩放贴边与 `0 / 2 / 3 / 5mm` 批量拼版间距。
- **去杂裁边**：自动扫描并裁除抠图边缘残留的透明/半透明白墨杂点，同时自动同步裁切对应高度图，避免打印时多出一圈莫名白点。
<img src="./docs/images/plugins/03-tight-bounds.png" alt="Real-Edge Snap and Dust Cleanup" width="100%" />

#### 4. 快照复用与停印救回 (`snapshot-vault.js`) `⚠️ 硬件风险`
解决「打印中途取消/报错后必须重新拍照」以及「固定治具反复批量生产」的痛点：支持停印后一键救回上一次台面快照，并提供 **3 槽本地治具快照库**（支持置顶防覆盖与 `.emsnap.json` 导出/备份）。复用快照期间全程由安全内核守护，强制绑定当前打印机 SN 并在载入、打印准备、正式发印前逐级确认台面材料与厚度。
<img src="./docs/images/plugins/04-snapshot-vault.png" alt="Snapshot Vault and Recovery" width="100%" />

#### 5. 背景替换 (`canvas-bg.js`)
解决白色画布上看不清透明抠图边缘、白墨内容与亮色毛刺的困扰。左键点击侧边栏「背景」或按 `Alt+B` 快速切换 **纯白 / 半透明棋盘格 / 深灰 / 纯黑** 等常用检查背景，右键弹出完整 **8 色快捷色板**（另含深棋盘格、中灰、绿幕绿、桃粉色供不同色系反显）。纯视口渲染，**打印、导出与快照始终自动保持原生纯白底**。
<img src="./docs/images/plugins/05-canvas-bg.png" alt="Canvas Background Replace — Transparent Checkerboard and Pure Black" width="100%" />

#### 6. PSD 分层导入 (`psd-layers.js`) · 7. 魔术擦除 (`magic-eraser.js`) · 8. 高清导出 (`hd-export.js`)
- **PSD 分层导入**：内置纯浏览器端离线 PSD 解析引擎，无需安装 Photoshop 即可将多图层 PSD（含蒙版与可见性）一键拆分导入画布；若本机连有 Photoshop Pro 桥，则自动升级支持 PSB、16-bit 色深与智能对象。
<img src="./docs/images/plugins/06-psd-layers.png" alt="PSD Layered Import" width="100%" />

| 7. 魔术擦除（画布内就地容差羽化抠透明，带独立撤销栈） | 8. 高清导出（按 300–1200 DPI 导出无损 PNG，可直连 PS） |
| :---: | :---: |
| <img src="./docs/images/plugins/07-magic-eraser.png" alt="Magic Eraser" width="100%" /> | <img src="./docs/images/plugins/08-hd-export.png" alt="HD Export" width="100%" /> |

#### 9. 极速与专注视图 (`perf-focus.js`)
画布闲置时自动暂停高耗电的 3D 渲染以降低风扇噪音和发热；按 `Alt+H` 一键收起官方左右双侧栏最大化作图区域，同时保留可随时展开收起的左侧插件工具条。
<img src="./docs/images/plugins/12-perf-focus.png" alt="Speed and Focus Canvas View" width="100%" />

#### 10. 全球社区与内置光栅工坊 (`global-hub.js`)
在 Studio 首页工具栏首位直达官方 MakeItReal 光栅卡工坊（免跳转浏览器，支持画布互通），并在探索页一键切换国内 / 美区 / 欧区公开作品画廊（仅读取公开免登录列表，不绕过任何账号权限）。
<img src="./docs/images/plugins/13-global-hub.png" alt="Global Community Hub and Lenticular Lab" width="100%" />

#### 11. 统一三页总控台 · 自定义快捷键 · 软白墨超高质量解锁 (`em-plugin-runtime.js` + `soft-ultra-unlock.js`)
按 `Ctrl+Shift+P`（macOS 为 `Cmd+Shift+P`）或单击安可小助手呼出总控台，分「常用 / 全部 / 维护」三页集中管理所有插件的启停状态、桌面小助手外观与尺寸、全插件快捷键录制、实验室实验功能风险解锁、一键解除画布卡死与纯净化对照；其中**软白墨超高质量解锁**（`⚠️ 硬件风险`）默认关闭，仅在需要时由用户在总控台主动开启。
<img src="./docs/images/plugins/14-console-hotkeys.png" alt="CraftKit 3-Tab Console and Custom Hotkeys" width="100%" />

---

### 实验性 3D 浮雕与可选 Pro 独显扩展（浮雕默认关闭，须在实验室确认风险后开启 · Pro 详见 [`README_PRO.md`](./desktop/pro/README_PRO.md)）

> **开启方式**：**本地 RTX 3D 浮雕工坊 (`craft-forge.js`)** 与 **浮雕高度精修 (`magic-height.js`)** 均**默认关闭**。请在总控台进入 **「维护 → 🧪 实验室 · 实验性 3D 浮雕」**，阅读风险说明并勾选确认后自行开启（其中 `浮雕高度精修` 无需显卡即可用，`3D 浮雕工坊` 需同时启动本地 NVIDIA RTX Pro 引擎）。

| 12. 浮雕高度精修 (`magic-height.js`) `🧪 实验性 · 默认关闭`<br/>按彩图/轮廓魔棒选区、独立彩图参考小窗、一键压平/柔滑与 3D 拖移 | 13. 本地 RTX 3D 浮雕工坊 (`craft-forge.js`) `🧪 实验性 · 默认关闭`<br/>「纯人物特化」与「带背景突人」纯几何 3D 高度图（需 Pro 独显桥） |
| :---: | :---: |
| <img src="./docs/images/plugins/09-magic-height-portrait.jpg" alt="Heightmap Sculptor Live Portrait Selection" width="100%" /> | <img src="./docs/images/plugins/10-craft-forge.png" alt="3D Relief Forge Pro" width="100%" /> |

| 14. 浮雕精修多视图面板 (`magic-height.js`)<br/>支持纯灰度 / 彩图叠底 / 热力图与 3D 实印平滑预览 | 15. 本地 AI 无损超清 (`img-enhance.js`)<br/>Real-ESRGAN / AnimeSharp 本地高清放大（最高 4096px / 4× 6144px） |
| :---: | :---: |
| <img src="./docs/images/plugins/09-magic-height.png" alt="Heightmap Sculptor Multi-View" width="100%" /> | <img src="./docs/images/plugins/11-img-enhance.png" alt="Local AI Upscaler Pro" width="100%" /> |

> 💡 **3D 浮雕尺寸说明**：UV 浮雕物理总厚上限为 `5mm`，Studio 导入高清图时常默认铺满整板（`335mm`），画面过大时绝对厚度不变但高宽比变小、坡度变缓，肉眼和 3D 预览都会显得偏平；日常徽章/立牌建议先将图片缩至 **`60~140mm`** 再生成浮雕（面板在尺寸过大时也会自动显示提醒）。

---

### 跨平台零安装 · Web 离线印前伴侣 (`web/index.html`)
双击本地 `web/index.html` 即可在浏览器离线完成批量去杂裁边、魔术抠底、毫米级微出血、PNG DPI 写入、离线拆 PSD 打包 `.zip` 与高度图 3D 预览，所有计算 100% 在本机浏览器执行，适合 macOS、iPad 或未安装 Studio 的独立修图电脑。
<img src="./docs/images/web-companion.png" alt="eufyMake CraftKit Web Offline Companion" width="100%" />

---

<a id="community-credits"></a>
## 社区同类项目对照、灵感致谢与控墨通道说明

eufyMake / Anker Make Studio 社区已有非常优秀的开发者在探索扩展生态。本项目的 **PSD 分层导入** 等原画布工作流思路深受社区开源项目 **[ZZXlab / AnkerMake-PhotoHub](https://github.com/ZZXYWQ/AnkerMake-PhotoHub)**（MIT）的启发与参考，在此诚挚致谢！为了方便用户按需选择并明确边界，特将两者重叠点、差异化定位及本项目早期控墨通道插件的取舍整理如下：

| 功能方向 | `ZZXlab / AnkerMake-PhotoHub` | `eufyMake-CraftKit`（本项目） | 重叠与灵感说明 |
| :--- | :--- | :--- | :--- |
| **PSD 分层导入** | 原画布导入 8-bit PSD 像素图层并支持复合工艺合成 | 离线 JS 解析 8-bit PSD + 可选本机 PS 桥（PSB/16-bit/智能对象） | **功能重叠 · 灵感致谢**：本项目 PSD 进画布拆层的工作流思路参考了 `AnkerMake-PhotoHub` 的社区灵感，独立实现并补充了离线/PS 双引擎与 Web 伴侣。 |
| **画布内像素编辑** | PS 级完整原画布像素编辑器（画笔、套索、曲线、色阶、蒙版、描边阴影等） | 轻量就地魔术擦除抠底（`magic-eraser.js`）+ 多色查边背景（`canvas-bg.js`） | **部分重叠**：重度原画布修图推荐 `PhotoHub`；轻量抠杂边/查边可用 `CraftKit`。 |
| **墨水通道控制（CMYK / 白 / 光油）** | **核心强项**：逐层 C/M/Y/K 单路与组合、白墨/光油渐变比例、五路灰度 TIFF 分版导出 | **已主动搁置归档**：早期曾实验 `ink-channels.js`（白/彩/光油出站开关），现已从正式发布包中移除 | **主动避让，不重复造轮子**：由于官方 Studio 后续版本已持续补齐部分墨路设置，且 `AnkerMake-PhotoHub` 已在逐层控墨方向做了更系统的探索，本项目将早期控墨通道插件搁置，避免重复投入。 |
| **本地 AI 浮雕与高度图** | 内置 CPU 模型提供 AI 深度图、AI 笔触纹路与 4 种传统高度映射 | 可选 NVIDIA RTX Pro 浮雕工坊 `测试版`（StableNormal + DepthPro）+ 原生编辑器精修 `测试版`（Float32 3D 平滑、双门控轮廓选区） | **方向重叠、路线不同**：`PhotoHub` 主打单 EXE 零配置 CPU 开箱；`CraftKit` 主打高显存本地精雕与原生高度编辑器深度增强。 |
| **底材拍照校准 / 套准对齐** | 点阵相机标定与照片透视校正 | 空心锚点手动套准 `测试版`、实边吸附、中空画框内边对齐、微出血与 16× 四角光学镜 | **互补**：`PhotoHub` 偏向点阵畸变校正，`CraftKit` 偏向台面快照直接套准、微出血与实边磁吸。 |
| **各自独有强项** | **超长卷材解限打印**、13 国语言、单 EXE 安装卸载 | **零二进制修改 CDP 热注入**、**快照复用与防撞安全内核**、**安可 Live2D 交互伙伴**、**官方网页版 MV3 扩展 & 零安装 Web 离线伴侣** *(以及后续大版本规划中的叠色立体)* | 两者定位互补，用户可结合自己的打印场景与 Studio 版本按需选用（不建议同时叠加注入同一套 Studio 实例）。 |

---

<a id="licenses"></a>
## 开源协议与第三方授权说明

本仓库全部原创源码遵循 **MIT License**，完整协议原文与第三方组件声明请参阅 [`LICENSE`](./LICENSE) 与 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)：

| 组件类别 | 涉及路径 / 依赖项 | 适用协议 / 授权条款 | 说明 |
| :--- | :--- | :--- | :--- |
| **CraftKit 全部原创源码** | `desktop/**`, `extension/**`, `web/**`, `install.ps1`, `install.sh` | **MIT License**（见 [`LICENSE`](./LICENSE)） | 自由使用、修改、学习与分发；保留版权声明即可。 |
| **内置 Live2D 引擎** | `desktop/runtime/assets/live2d/iki-runtime.bundle.js`（源自 `zeikar/iki` `@ikijs/engine` + `@ikijs/format`） | **MIT License** | 构建期静态打包进注入包，运行时零 HTTP `eval`。 |
| **内置离线 PSD 解析库** | 嵌入于 `psd-layers.js` 与 `web/psd-worker-data.js` 的 `ag-psd`、`base64-js`、`pako` | `ag-psd` (**MIT**)、`base64-js` (**MIT**)、`pako` (**MIT AND Zlib**) | 允许自由用于本地离线 PSD 解析与分发。 |
| **便携运行环境（运行时按需拉取）** | 便携版 Node.js 22 LTS（未打包入仓库） | **Node.js License (MIT + 附带依赖)** | 启动器按需从官方/镜像下载，Windows 校验 OpenJS Authenticode 签名 + SHA-256，macOS 校验 SHA-256 + `codesign`。 |
| **Pro 基础 Python 依赖（可选下载）** | [`desktop/pro/requirements.txt`](./desktop/pro/requirements.txt)（PyTorch、NumPy、OpenCV、Pillow、SciPy、ONNX Runtime、Transformers、Diffusers、Spandrel 等） | **BSD-3 / MIT / Apache-2.0 / HPND**（宽容协议） | 未打包入 Git，仅用户启用 Pro 扩展时在本地 `.venv` 安装。 |
| **Pro 可选人脸增强扩展（隔离）** | [`desktop/pro/requirements-face-optional.txt`](./desktop/pro/requirements-face-optional.txt)（`ultralytics`） | **AGPL-3.0**（或 Ultralytics 商业授权） | 已与基础依赖完全拆离；不安装不影响 Pro 核心功能，用户显式选择后才会安装。 |
| **Pro 本地 AI 模型权重（用户自行下载）** | Real-ESRGAN / AnimeSharp、StableNormal、Apple DepthPro、Depth Anything V2、BiRefNet 等 | **遵循各上游模型卡协议**（如 BSD-3 / Apple ML Research Model License 等） | 仓库**不含任何模型权重**，由用户按需自行拉取；商用前请自行核对各模型上游条款。 |
| **吉祥物美术、Live2D 模型与文档截图** | `desktop/runtime/assets/sprites/*`、`anko.iki`、`docs/icon.png`、`docs/images/*` | **不含于 MIT 代码协议**（社区非商业配套使用） | 允许随 CraftKit 社区版本非商业原样保留使用；如需商业二次分发请替换为自有素材。eufyMake / Anker Make Studio 商标与界面元素归安克创新（Anker Innovations）所有。 |

---

<a id="disclaimer"></a>
## ⚠️ 免责声明（使用前必读）

> 完整中英文法律声明请参阅 **[`DISCLAIMER.md`](./DISCLAIMER.md)**，下载、运行或使用本项目即视为您已阅读并自愿承担相应风险：
> 1. **非官方独立社区项目**：本项目与安克创新（Anker Innovations）/ eufyMake / Anker Make / Adobe / xTool / 长朗等厂商无任何隶属、授权、赞助或背书关系。
> 2. **「按现状」提供、硬件与损耗风险自负**：UV 打印机属精密机电设备，使用本项目（尤其是 **`snapshot-vault.js` 快照复用**、**`soft-ultra-unlock.js` 软白解锁** 以及 **实验性 3D 浮雕工坊 / 浮雕高度精修**）可能因基材起翘、测高误差、治具移动或误操作导致**喷头撞击、刮蹭、起泡、层纹、耗材浪费、硬件损伤或官方保修失效**。软件安全门控仅为纵深辅助，**不能替代打印前与打印中的人工巡检和现场盯守**；作者与贡献者在法律允许的最大范围内不对任何直接或间接的硬件损坏、保修失效、数据或财产损失承担赔偿责任。
> 3. **版权与非官方二次打包免责**：用户打印与分发图案须自行确保具备合法版权授权；作者不对非官方渠道获取的第三方修改版或二次打包版本承担安全性与法律责任。

> 安全边界与漏洞上报请参阅 [`SECURITY.md`](./SECURITY.md)，版本演进记录请参阅 [`CHANGELOG.md`](./CHANGELOG.md)。
