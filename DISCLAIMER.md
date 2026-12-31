# 免责声明 / Disclaimer

> **请在使用、下载、编译或二次分发 eufyMake CraftKit（以下简称「本项目」）前仔细阅读本声明。一旦您开始使用本项目，即视为您已充分理解并自愿接受以下全部条款。**  
> **Please read this Disclaimer carefully before downloading, running, building, or redistributing eufyMake CraftKit ("this Project"). By using this Project, you acknowledge and voluntarily accept all terms below.**

---

## 一、中文声明

### 1. 独立社区项目与非官方声明
本项目为个人及社区爱好者发起的独立开源/源码可见工具套件，**与安克创新（Anker Innovations）、eufyMake、Anker Make、MakeItReal、Adobe（Photoshop）、xTool、长朗（Changlang）或任何其他软硬件厂商均无隶属、合作、授权、赞助或背书关系**。上述品牌名称、商标、软件界面及固件协议均归各自权利人所有。

### 2. 「按现状」提供与零担保
本项目的所有代码、脚本、浏览器扩展、离线网页工具、文档教程、物理标定模型与默认参数均按 **「现状（AS IS）」** 提供，不附带任何明示或默示的保证（包括但不限于适销性、特定用途适用性、准确性、持续可用性、无缺陷或不侵权担保）。

### 3. 打印机硬件安全与实验性功能免责（重点必读）
UV 打印机属于精密机电与紫外固化设备。本项目中涉及历史测高复用、解锁官方限制或生成/精修高厚度 3D 浮雕高度图的功能——尤其是：
- **快照复用与停印救回 (`snapshot-vault.js`)**（`⚠️ 硬件风险`）
- **软白墨超高质量解锁 (`soft-ultra-unlock.js`)**（`⚠️ 硬件风险`，默认关闭）
- **3D 浮雕工坊 & 浮雕高度精修 (`craft-forge.js` / `magic-height.js`)**（`🧪 实验性`，默认关闭，须在总控台实验室确认风险后自行开启）

在实际打印中，可能因**底材起翘、治具移动、激光测高偏差、墨水批次或官方固件/算法差异、操作失误或未核对 3D 预览**等原因，引发以下物理与财产风险：
- **喷头刮蹭、碰撞工件或治具导致喷头及机械结构损伤**；
- **浮雕起泡/针孔、层纹明显、色偏或高度异常**；
- **墨水、底材耗材浪费、打印异常中断**；
- **设备官方保修条款受影响或失效**。

**软件内置的所有安全门控、坡度软限与弹窗提示仅作为纵深防护，绝不能替代发印前与打印过程中的人工目视巡检及现场盯守。** 使用者须自行评估风险并承担使用本项目所产生的一切设备损坏、维修费用、耗材损耗、保修损失及其他任何直接或间接损失；在适用法律允许的最大范围内，项目作者与贡献者不承担任何赔偿责任。

### 4. 官方版本变动与跨平台实验边界
本项目基于特定桌面版客户端（`5.0.5–5.2.4`）与官方网页版当前结构开发。官方后续更新随时可能导致接口签名变动、插件失效或自动回退。标注为「实验性」（如 macOS 启动脚本、实验性 3D 浮雕插件与测试版对齐插件）的功能尚未覆盖全部机型、系统或固件组合，请务必先以小尺寸低耗墨试件充分验证。

### 5. 第三方组件、AI 模型与素材版权责任
- 本项目依赖或引用的第三方开源库及可选 Pro 本地 AI 模型权重均受各自上游协议约束（详见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)）。
- 使用者利用本项目处理、导入或打印任何设计图、素材与衍生实物时，须自行确保拥有合法版权授权并遵守所在地法律法规；由此引发的一切知识产权或合规纠纷由使用者自行承担。

### 6. 开源边界与非官方二次打包声明
- 本仓库全部原创源码遵循 [`LICENSE`](./LICENSE)（**MIT License**），吉祥物美术资产、Live2D 模型与文档截图不含于 MIT 代码协议（详见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)）。
- 任何第三方未经授权对本项目进行的二次修改、加壳、倒卖或捆绑分发行为与作者无关，作者不对非官方渠道获取的任何修改版本承担安全性、完整性或法律责任。

---

## II. English Disclaimer

### 1. Independent Project & Non-Affiliation
eufyMake CraftKit is an independent community project and is **not affiliated with, endorsed by, sponsored by, or officially connected to Anker Innovations, eufyMake, Anker Make, MakeItReal, Adobe, xTool, Changlang, or any other hardware/software vendor**. All trademarks, product names, UI elements, and proprietary protocols belong to their respective owners.

### 2. Provided "AS IS" — No Warranty
All source code, scripts, browser extensions, offline tools, documentation, calibration constants, and presets in this repository are provided **"AS IS"**, without warranty of any kind, express or implied, including but not limited to warranties of merchantability, fitness for a particular purpose, accuracy, ongoing compatibility, or non-infringement.

### 3. Hardware Safety & Experimental Features
UV printers are precision electromechanical devices. Features that interact with height measurement, restricted ink modes, or 3D relief heightmaps — specifically **`snapshot-vault.js` (Hardware Risk)**, **`soft-ultra-unlock.js` (Hardware Risk, OFF by default)**, and **`craft-forge.js` / `magic-height.js` (Experimental 3D Relief, OFF by default via Labs risk confirmation)** — carry real physical risks if substrates warp, fixtures shift, laser measurements drift, or 3D previews are not inspected, including:
- **Printhead collisions, nozzle scraping, or mechanical damage**;
- **Blistering/pinholes, visible banding, or unexpected relief thickness**;
- **Wasted ink/substrates, failed jobs, or potential impact on manufacturer warranty**.

**Built-in software guards, slope caps, and confirmation modals are defense-in-depth measures only and NEVER replace physical bed inspection and active operator supervision.** You assume full responsibility and all risk for any hardware damage, repair costs, consumable loss, warranty impact, or direct/indirect damages arising from using this Project. To the maximum extent permitted by applicable law, the authors and contributors shall not be liable for any claim, damages, or other liability.

### 4. Upstream Changes & Experimental Platforms
Compatibility is observed against specific Studio releases (`5.0.5–5.2.4`) and current web editor paths; future vendor updates may break or disable hooks at any time. Items marked **Experimental** (including macOS launchers and 3D relief tools) have not been validated across every hardware/OS/firmware combination — always test with small, low-ink samples first.

### 5. Third-Party Licenses & User Content Compliance
Third-party libraries and optional Pro AI models remain governed by their respective upstream licenses (see [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)). Users are solely responsible for ensuring they hold lawful rights to any artwork or textures they import or print.

### 6. License Scope & Unofficial Repackaging
All original CraftKit v1.0 source code is licensed under the **MIT License** ([`LICENSE`](./LICENSE)); mascot artwork, the Live2D rig, and documentation media remain excluded from the MIT code license (see [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)). The authors take no responsibility for any third-party modified, repackaged, or resold builds.
