# CraftKit Official Web Editor Companion (Chrome / Edge MV3 Extension) · 官方网页版扩展

> **定位 / Scope**：把 CraftKit 的 **9 项纯前端零硬件插件**（含安可 Live2D 小助手）直接附加运行在官方 **MakeItReal 网页版 2D 编辑器**（`makeitreal-beta.eufymake.com(.cn)/editor/2d`）上，无需重复造画布轮子，一次打通 **Windows / macOS / Linux** 浏览器。  
> **安全边界**：本扩展仅声明 `permissions: []`（零特权 API、无 `host_permissions`、无后台 `127.0.0.1` 回环探测、无 `eval`），**严禁打包任何打印机底层切片/测高硬件插件**。

---

## 1. 构建与安装 / Build & Install (Chrome / Edge / Brave / Arc ≥ 111)

### 第一步：生成 `extension/dist/` 文件夹（只需做一次）
Git 源码仓库默认不提交构建产物（如你下载的是已打包的 Release 扩展压缩包，解压即可跳过此步）。在仓库根目录打开终端执行（只需 Node.js 22+，零 `npm install`）：
```bash
node extension/build-extension.mjs
```
成功后会在仓库里生成 `extension/dist/`（内含 `manifest.json`、静态打包脚本、精灵/Live2D 资产、`LICENSE` 与 `THIRD_PARTY_NOTICES.md`）。

---

### 第二步：安装到 Chrome 浏览器
1. 在地址栏输入 **`chrome://extensions`** 并回车。
2. 打开页面**右上角**的 **`开发者模式`（Developer mode）** 开关。
3. 点击左上角第一个按钮 **`加载未打包的扩展程序`**（旧版 Chrome 叫「加载已解压的扩展程序」 / Load unpacked）。  
   *（注意：不要点旁边的「打包扩展程序」。）*
4. 在弹出的文件夹选择框里，**选中并进入 `extension/dist` 文件夹**（确保该文件夹正下方直接能看到 `manifest.json`），点「选择文件夹」完成加载。

### 第二步（备选）：安装到 Microsoft Edge 浏览器
1. 在地址栏输入 **`edge://extensions`** 并回车。
2. 打开页面**左侧栏下方**的 **`开发人员模式`（Developer mode）** 开关（注意：Edge 的开关在左边，不在右上角）。
3. 点击页面顶部工具栏的 **`加载解压缩的扩展`**（Load unpacked）。
4. 同样**选中 `extension/dist` 文件夹**并确认加载。

---

### 第三步：打开官方网页版 2D 编辑器验证生效
扩展仅会在官方 2D 编辑器页面自动注入（在空白页或扩展页点击图标不会弹出面板）。请新开标签页访问：
- **国区**：`https://makeitreal-beta.eufymake.com.cn/editor/2d`（或 `https://makeitreal.eufymake.com.cn/editor/2d`）
- **国际区**：`https://makeitreal-beta.eufymake.com/editor/2d`（或 `https://makeitreal.eufymake.com/editor/2d`）

**看到效果即成功**：页面加载完成后，左下角会出现**安可小助手**，左侧工具栏会挂载 9 项 CraftKit 插件；也可按 **`Ctrl+Shift+P`**（macOS 为 **`Cmd+Shift+P`**）直接唤出总控台。
- **提示 1（刷新激活）**：如果你是从官网首页点击按钮跳转进入 `/editor/2d`（单页路由），首次进入请按一次 **`F5`**（Mac 为 **`Cmd+R`**）刷新页面即可激活。
- **提示 2（后续更新）**：以后拉取新代码并重新运行 `node extension/build-extension.mjs` 后，不需要删扩展，回到扩展页点 CraftKit 卡片上的 **刷新（↻）** 按钮，再刷新编辑器页面即可。
- **提示 3（勿移动文件夹）**：以开发者模式加载的扩展会持续读取 `extension/dist` 目录，加载后请勿删除或移动该文件夹。

---

## 2. 功能对照 / Included vs. Desktop-Only

| 类别 | 包含插件 / 能力 | 说明 |
| :--- | :--- | :--- |
| **✅ 网页扩展已包含（精确 9 项）** | `psd-layers`（离线 8-bit PSD 分层导入）、`tight-bounds`（实边吸附与去杂裁边）、`magic-eraser`（魔术擦除）、`canvas-bg`（8 色查边背景）、`hd-export`（300–1200 DPI 浏览器无损下载）、`snap-align`（精准套准对齐 `Beta`，纯前端锚点/微出血/放大镜）、`perf-focus`（3D 空闲停帧 & `Alt+H` 专注画布）、`mascot-buddy`（安可 Live2D / Q版 / 立绘 / E宝 / 极简按钮，扩展本地资产零服务器），以及默认关闭需确认风险开启的 `magic-height`（浮雕高度精修 `实验性`） | 100% 浏览器本地运行，零 `127.0.0.1` 回环请求；编辑完成后可通过官方账号云同步回桌面/手机 App 打印。 |
| **❌ 仅限桌面版（严格不打包）** | `snapshot-vault`（真机相机快照防撞内核）、`soft-ultra-unlock`（CDP 拦截解锁）、`craft-forge` / `img-enhance`（本机 RTX 独显 Pro 桥）、本机 Photoshop 桥与 `.psb` 导入 | 需要本机 `window.anker_msg` / 本地 GPU 桥接，桌面端请通过 `desktop/Start-CraftKit.cmd` 启动。 |
