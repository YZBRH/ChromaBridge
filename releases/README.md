# 霁桥 ChromaBridge — Releases

> **发布要求**：每个 `releases/vX.Y.Z/` 目录必须附带 `插件编写手册.md`（内容与 [`docs/USERSCRIPT_GUIDE.md`](../docs/USERSCRIPT_GUIDE.md) 一致，发布时复制），并在下方文件表中列出。GM 能力若有增删，先更新手册再打包。

## v1.0.1（最新；界面本地化与布局修复）

> **v1.0.1 发布说明（2026-12-21）**：在 v1.0.0 基础上的维护版本，集中修复中文 / English 实时切换（`uiLocale`）时的布局、混合语言文案与实时更新问题，覆盖 popup、builder、welcome、安装页、侧边栏、工具集、用户脚本、工作流、response viewer 与注入浮层（元素标注、录制器、代理提示、元素选择器、无障碍助手）。功能集合与 v1.0.0 保持一致：52 个 MCP 工具与 `minimal` / `core` / `full` 分档、零安装单文件转发器、用户脚本与完整 GM 兼容层、录放 / 工作流、Web 工具集 / WebRTC / 代理池，以及最多 8 个隔离后台浏览器实例；工具结果与捕获数据原样返回（不做防御性脱敏 / 遮蔽），策略、`confirm` 门禁、SSRF / 路径白名单、配对码 / HMAC 与只读规则继续生效；`chrome_screenshot` 的 `savePng` 默认 `false` 并附 Agent 截图指引。manifest、转发器 `PRODUCT_VERSION` 与所有包版本统一为 `1.0.1`。

| 文件                                                                                   | 说明                                                                                |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [`v1.0.1/chromabridge-extension-v1.0.1.zip`](v1.0.1/chromabridge-extension-v1.0.1.zip) | 扩展安装包（2,818,879 B，约 2.82 MB；解压后 10,376,910 B，约 10.38 MB / 79 个文件） |
| [`v1.0.1/chromabridge-bridge-v1.0.1.mjs`](v1.0.1/chromabridge-bridge-v1.0.1.mjs)       | 单文件转发器（1,138,747 B，约 1.14 MB；Node 22+）                                   |
| [`v1.0.1/插件编写手册.md`](v1.0.1/插件编写手册.md)                                     | 用户脚本（插件）编写手册（与 `docs/USERSCRIPT_GUIDE.md` 一致）                      |
| [`v1.0.1/使用说明.md`](v1.0.1/使用说明.md)                                             | 完整安装与配置说明                                                                  |
| [`v1.0.1/TOOLS.md`](v1.0.1/TOOLS.md)                                                   | 完整工具参考（52 个工具；与 `docs/TOOLS.md` 一致）                                  |
| [`v1.0.1/SECURITY.md`](v1.0.1/SECURITY.md)                                             | 安全模型与权限说明                                                                  |
| [`v1.0.1/THIRD_PARTY_NOTICES.md`](v1.0.1/THIRD_PARTY_NOTICES.md)                       | 第三方许可与 GPL-3.0 源码提供                                                       |
| [`v1.0.1/LICENSE`](v1.0.1/LICENSE)                                                     | 项目 MIT 许可证                                                                     |
| [`v1.0.1/LICENSES/GPL-3.0.txt`](v1.0.1/LICENSES/GPL-3.0.txt)                           | GPL-3.0 完整许可文本（Wappalyzer 技术指纹数据集）                                   |
| [`v1.0.1/LICENSES/MPL-2.0.txt`](v1.0.1/LICENSES/MPL-2.0.txt)                           | MPL-2.0 完整许可文本（axe-core）                                                    |
| [`v1.0.1/RELEASE_NOTES.md`](v1.0.1/RELEASE_NOTES.md)                                   | 本版变更（v1.0.1 界面本地化与布局修复）                                             |
| [`v1.0.1/mcp-config.example.json`](v1.0.1/mcp-config.example.json)                     | 客户端配置示例（1.0.1 转发器路径与 `chromabridge` 键）                              |
| [`v1.0.1/SHA256SUMS.txt`](v1.0.1/SHA256SUMS.txt)                                       | 校验和（覆盖其余 12 个发布文件，含 `LICENSES/`、使用说明与变更记录）                |

> 合规说明：扩展包内含以 GPL-3.0 分发的 Wappalyzer 技术指纹数据集和以 MPL-2.0 分发的 axe-core。发布目录同时携带 `THIRD_PARTY_NOTICES.md`、项目 `LICENSE`（MIT）以及 `LICENSES/GPL-3.0.txt`、`LICENSES/MPL-2.0.txt` 完整许可文本，全部纳入 `SHA256SUMS.txt` 校验。
>
> `releases/` 同时保留最新 `v1.0.1` 与历史 `v1.0.0` 发布目录；历史目录保持原样，不随 1.0.1 更新。

### 关键信息

- 扩展 ID：`cdkefhjjhbjddbbgginjcefgiamkkghp`
- 默认端口：`12307`
- MCP server 名称建议：`chromabridge`
- 配对码必填；HTTP 端点只接受 `Authorization: Bearer <token>` 请求头。
- 运行要求：**Node.js 22+**（统一最低版本），Chrome / Chromium **116+**。
- 更名兼容：保留 `chrome-mcp-plus-bridge` / `chrome-mcp-bridge` / `mcp-chrome-bridge` CLI 别名，`CHROME_MCP_*` 环境变量与 `~/.config/chrome-mcp-plus/` 配置 / profile 路径不变；旧 `.claude/chrome-mcp-plus.md` 可由 `agent:init` 迁移至 `.claude/chromabridge.md`。
- 体积：扩展 zip 2,818,879 B（96 个 zip 条目；解包 10,376,910 B / 79 文件），转发器 1,138,747 B；52 个工具（`minimal` / `core` / `full` 分档），`background.js` 1,439,789 B，`inject-scripts` 276,213 B（16 文件，269.7 KiB）。
- 测试：扩展 152 files / 1,646 passed + 1 skipped，转发器 15 suites / 362 passed，agent-guide 12/12，`check-manifest-version` 5/5，typecheck / ESLint / Prettier 通过。

### 快速安装

1. 生成配对码：

   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

2. 解压 `chromabridge-extension-v1.0.1.zip` 到固定目录 → `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序。
3. 配置 MCP 客户端：

   ```bash
   claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<配对码> -- node /absolute/path/chromabridge-bridge-v1.0.1.mjs --stdio
   ```

4. 打开 popup，填入同一个配对码并点击「保存并连接」。

详细步骤见 [`v1.0.1/使用说明.md`](v1.0.1/使用说明.md)。

## 历史版本

### v1.0.0（正式更名、中英界面与 Prism Span Logo）

> **v1.0.0 发布说明（2026-12-21）**：霁桥（ChromaBridge）正式更名后的首个版本，汇总当前全部能力。仓库 / 包 / 发布产物统一为 `chromabridge-*`（保留旧 CLI 别名、`CHROME_MCP_*` 环境变量与 `~/.config/chrome-mcp-plus/` 配置路径兼容）；界面支持中文 / English 运行时切换（`uiLocale`，默认 `zh-CN`）；采用原创「Prism Span · 棱镜虹桥」Logo（v3）与 16/32/48/96/128 图标；提供 52 个 MCP 工具与 `minimal` / `core` / `full` 分档、零安装单文件转发器、用户脚本与完整 GM 兼容层、录放 / 工作流、Web 工具集 / WebRTC / 代理池，以及最多 8 个隔离后台浏览器实例。工具结果与捕获数据原样返回（不做防御性脱敏 / 遮蔽），策略、`confirm` 门禁、SSRF / 路径白名单、配对码 / HMAC 与只读规则继续生效；`chrome_screenshot` 的 `savePng` 默认 `false` 并附 Agent 截图指引。manifest、转发器 `PRODUCT_VERSION` 与所有包版本统一为 `1.0.0`。

| 文件                                                                                   | 说明                                                                                |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [`v1.0.0/chromabridge-extension-v1.0.0.zip`](v1.0.0/chromabridge-extension-v1.0.0.zip) | 扩展安装包（2,773,424 B，约 2.77 MB；解压后 10,216,630 B，约 10.22 MB / 77 个文件） |
| [`v1.0.0/chromabridge-bridge-v1.0.0.mjs`](v1.0.0/chromabridge-bridge-v1.0.0.mjs)       | 单文件转发器（1,138,747 B，约 1.14 MB；Node 22+）                                   |
| [`v1.0.0/插件编写手册.md`](v1.0.0/插件编写手册.md)                                     | 用户脚本（插件）编写手册（与 `docs/USERSCRIPT_GUIDE.md` 一致）                      |
| [`v1.0.0/使用说明.md`](v1.0.0/使用说明.md)                                             | 完整安装与配置说明                                                                  |
| [`v1.0.0/TOOLS.md`](v1.0.0/TOOLS.md)                                                   | 完整工具参考（52 个工具；与 `docs/TOOLS.md` 一致）                                  |
| [`v1.0.0/SECURITY.md`](v1.0.0/SECURITY.md)                                             | 安全模型与权限说明                                                                  |
| [`v1.0.0/THIRD_PARTY_NOTICES.md`](v1.0.0/THIRD_PARTY_NOTICES.md)                       | 第三方许可与 GPL-3.0 源码提供                                                       |
| [`v1.0.0/LICENSE`](v1.0.0/LICENSE)                                                     | 项目 MIT 许可证                                                                     |
| [`v1.0.0/LICENSES/GPL-3.0.txt`](v1.0.0/LICENSES/GPL-3.0.txt)                           | GPL-3.0 完整许可文本（Wappalyzer 技术指纹数据集）                                   |
| [`v1.0.0/LICENSES/MPL-2.0.txt`](v1.0.0/LICENSES/MPL-2.0.txt)                           | MPL-2.0 完整许可文本（axe-core）                                                    |
| [`v1.0.0/RELEASE_NOTES.md`](v1.0.0/RELEASE_NOTES.md)                                   | 本版变更（v1.0.0 正式更名、中英界面与 Prism Span Logo）                             |
| [`v1.0.0/mcp-config.example.json`](v1.0.0/mcp-config.example.json)                     | 客户端配置示例（1.0.0 转发器路径与 `chromabridge` 键）                              |
| [`v1.0.0/SHA256SUMS.txt`](v1.0.0/SHA256SUMS.txt)                                       | 校验和（覆盖其余 12 个发布文件，含 `LICENSES/`、使用说明与变更记录）                |
