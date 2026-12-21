# 霁桥 ChromaBridge v1.0.0 — 正式更名、中英界面与 Prism Span Logo

v1.0.0 是 **霁桥（ChromaBridge）** 正式更名后的首个正式发布，汇总当前全部能力与修复：52 个 MCP 工具与工具分档、零安装单文件转发器、用户脚本 / GM 兼容层、录放与工作流、Web 工具集 / WebRTC / 代理池、中文 / English 运行时界面切换，以及全新的「Prism Span · 棱镜虹桥」Logo。扩展 ID、默认端口、配对方式、`CHROME_MCP_*` 环境变量与配置路径保持不变；manifest、转发器 `PRODUCT_VERSION` 与所有包版本统一为 **1.0.0**。

- 版本：**1.0.0**；Chrome / Chromium **116+**；**Node.js 22+**。
- 扩展包：`chromabridge-extension-v1.0.0.zip`（2,773,424 B，约 2.77 MB；解压 10,216,630 B / 77 个文件）。
- 转发器：`chromabridge-bridge-v1.0.0.mjs`（1,138,747 B，约 1.14 MB，零依赖单文件）。
- 随包 13 个文件，其中 12 个由 `SHA256SUMS.txt` 校验（`SHA256SUMS.txt` 自身除外）。

## 主要变更

### 正式更名：霁桥 / ChromaBridge

- 英文文档与界面使用 `ChromaBridge`，中文文档使用 `霁桥`；仓库 `chromabridge-monorepo`，包 `chromabridge-extension` / `chromabridge-bridge` / `chromabridge-shared` / `@chromabridge/wasm-simd`。
- 发布产物统一为 `chromabridge-extension-v<ver>.zip` 与 `chromabridge-bridge-v<ver>.mjs`；MCP 配置键与 CLI 示例使用 `chromabridge`（`claude mcp add chromabridge ...`）。
- 转发器主命令 `chromabridge-bridge`，保留 `chrome-mcp-plus-bridge` / `chrome-mcp-bridge` / `mcp-chrome-bridge` 兼容别名。
- Agent 指南写入 `.claude/chromabridge.md` 与 `<!-- chromabridge:begin -->` / `<!-- chromabridge:end -->` 标记块；`agent:init` 自动迁移旧版 `.claude/chrome-mcp-plus.md` 与旧标记。
- 扩展 ID `cdkefhjjhbjddbbgginjcefgiamkkghp`、默认端口 `12307`、`CHROME_MCP_*` 环境变量、`~/.config/chrome-mcp-plus/` 配置与 profile 路径及上游 `mcp-chrome` 归属声明保持不变。

### 中文 / English 运行时界面本地化

- 新增 `uiLocale`（`chrome.storage.local`，默认 `zh-CN`，可选 `en`）与 `LanguageToggle` 语言切换，覆盖 popup、侧边栏、工具集、工作流、builder、welcome、安装页与响应查看器。
- `common/i18n` 消息目录统一管理扩展页面、共享组件、工具集文案与注入脚本提示（元素标注、录制器、元素选择器、代理提示等），切换实时生效并持久化。
- 原有中文界面文案保留为默认值；切换后无需重载扩展。

### 全新原创 Logo「Prism Span · 棱镜虹桥」（v3）

- 白色单跨拱桥被两道径向切口分为三段棱镜，上方升起太阳，配青绿→紫罗兰渐变圆角方块（`#0D9C90` 锚点）、日出辉光与玻璃高光 / 内描边。
- 提供渐变 `logo.svg`、`logo-mark.svg`（无底板标记）与 `currentColor` 加粗单色 `logo-mono.svg`；popup / 安装页头部使用小号品牌 Logo。
- Chrome 直接渲染 16 / 32 / 48 / 96 / 128 px PNG（680 / 1,831 / 3,402 / 9,574 / 14,866 B；整数像素透明内边距、透明圆角、alpha=0 处 RGB 清零、无光晕 / 杂边）；预览与边缘检查图见 `delivery/ui-redesign/logo/`，可用 `scripts/generate-logo-icons.py` 重建。

### 核心能力

- **52 个 MCP 工具与工具分档**：`minimal`（9）/ `core`（24）/ `full`（52，另最多 20 个已发布流程动态工具）；`tools/list` 精简（静态 minimal 11,422 B / core 33,686 B / full 67,836 B），MCP instructions 2,449 字符；结果预算 `CHROME_MCP_MAX_RESULT_BYTES`（默认 512 KiB）、`select` / `omit` 字段投影与分页参数。
- **浏览器自动化与多实例**：页面读取 / 交互 / 截图（14 个设备预设、按元素标注）、`chrome_page_audit`（`a11y` / `report` / `snapshot` / `diff` / `frames` / `collect` / `focus`，axe-core 4.14.1 + lite 回退）、`chrome_batch`（最多 8 实例并行）、`chrome_fill_form`、最长 8 个隔离后台浏览器实例（默认临时 profile，可 `retainProfile` / 命名保留）、默认路由 fail-closed。
- **独立单文件转发器**：`chromabridge-bridge.mjs`（Node.js 22+，零依赖），`--stdio` 自动拉起本机 hub 或复用已认证 hub；HTTP 端点 `/mcp`、`/sse`、`/messages` 只接受 `Authorization: Bearer <token>`。
- **用户脚本与 GM 兼容层**：有序脚本、URL 匹配 / 包含 / 正则触发、手动运行、`.user.js` 导入导出与链接安装页；完整 GM API（存储与值监听、`@require` / `@resource`、`GM_xmlhttpRequest` 二进制与进度、`GM_download`、`GM_cookie`、标签页存储、`GM_notification`、`GM_openInTab`、`GM_webRequest`、Promise 化 `GM.*`）；MessagePort encrypt-then-MAC 通道。
- **录放与工作流**：录制 / 回放、检查点与恢复、参数化流程、已发布流程动态工具（12 KiB 总预算）。
- **Web 工具集 / 网络 / 代理 / 隐私**：网络调试（请求头 / 响应头与重定向规则、预设、CDP 请求 / 响应拦截、cURL / 原始报文发包工作台与基础模式实时预览、HAR 1.2 导出 / 导入、WebSocket 帧与 GraphQL 捕获、API 集合与环境变量）、Wappalyzer 风格技术栈识别（7,707 项指纹）、Proxifier 风格代理服务器 / 分流规则 / 代理池（轮询、随机、FOFA 拉取与测活、链式代理本机中继每中继随机凭据）、WebRTC 隐私（页面级屏蔽、本地 ICE 泄露检测）。

### 安全模型与原样输出

- 工具结果与捕获数据（Cookie、存储、控制台、网络 / HAR / WebSocket / GraphQL、页面审计、JavaScript 输出与暂存 HAR / trace）原样返回，不做防御性脱敏 / 遮蔽；请将结果按敏感数据处理。`chrome_cookies` 仅在 `includeValues:true` 或 `details:true` 时返回 Cookie 值。
- 保留截断 / 体积预算 / 分页 / `select` / `omit` 字段投影、输出格式转义、策略白 / 黑名单、只读动作限制、`confirm` 门禁、SSRF / 路径白名单、下载仅 https 且拒绝私有地址、精确 Origin CORS、发送方校验、配对码 / HMAC 与 hub 身份验证。
- 默认托管后台浏览器使用 `--remote-debugging-pipe`（不暴露 TCP CDP），后台进程剥离 `CHROME_MCP_*` 环境变量；Linux root 需显式 `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`。
- `chrome_screenshot` 的 `savePng` 默认 `false`（仅显式 `true` 写盘），只读模式允许截图并强制 `false`；Agent 截图指引引导使用 `chrome_screenshot` 而非页面 JS 下载绕过。

## 体积、上下文与测试

- **体积**：扩展 zip **2,773,424 B**（94 个 zip 条目）；解包 **10,216,630 B**（**77** 个文件）；`background.js` **1,414,175 B**；转发器 **1,138,747 B**；`inject-scripts` 278,436 B（16 文件）；图标 16=680 / 32=1,831 / 48=3,402 / 96=9,574 / 128=14,866 B。
- **测试**：扩展 **152 files / 1,646 passed / 1 skipped**；转发器 **15 suites / 362 passed**（+1 snapshot）；agent-guide **12/12**；`packages/shared` `tools.test.mjs` 3/3；`check-manifest-version` 5/5；`pnpm typecheck`、ESLint、Prettier 与 `pnpm check:version` 全部通过。
- **运行要求**：**Node.js 22+**；Chrome / Chromium **116+**。

## 兼容性与升级

- 扩展 ID `cdkefhjjhbjddbbgginjcefgiamkkghp`、默认端口 `12307`、配对码方式与设置保存位置不变；旧策略设置、站点分组、UA、代理规则、后台 profile 与用户脚本数据自动沿用。
- 升级：解压 `chromabridge-extension-v1.0.0.zip` 覆盖扩展目录并在 `chrome://extensions` 点击「重新加载」；替换为 `chromabridge-bridge-v1.0.0.mjs`，配对码保持不变。因工具 schema、instructions 与只读策略在转发器侧，请成对替换扩展与转发器，并在 MCP 客户端刷新 / 重连。
- 项目级 Agent 指南：重新运行 `pnpm agent:init -- --dir <项目>` 可将旧 `.claude/chrome-mcp-plus.md` 与标记块迁移到 `.claude/chromabridge.md`。

## 文件（13）

- `chromabridge-extension-v1.0.0.zip`
- `chromabridge-bridge-v1.0.0.mjs`
- `插件编写手册.md`
- `使用说明.md`
- `TOOLS.md`
- `SECURITY.md`
- `THIRD_PARTY_NOTICES.md`
- `LICENSE`
- `LICENSES/GPL-3.0.txt`
- `LICENSES/MPL-2.0.txt`
- `mcp-config.example.json`
- `RELEASE_NOTES.md`
- `SHA256SUMS.txt`

校验和（12 项，含 `LICENSES/`、使用说明与本文件）：

```bash
cd releases/v1.0.0 && sha256sum -c SHA256SUMS.txt
```
