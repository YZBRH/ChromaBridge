<p align="center">
  <img src="app/chrome-extension/public/icon/128.png" width="112" height="112" alt="霁桥 ChromaBridge Logo">
</p>

<h1 align="center">霁桥 · ChromaBridge</h1>

<p align="center">
  <strong>通过模型上下文协议（MCP）驱动现有 Chrome 浏览器。</strong><br>
  本地优先的 Chrome 扩展与零依赖 MCP 转发器，不使用云服务或遥测。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="许可证：MIT">
  <img src="https://img.shields.io/badge/Chrome-116%2B-green.svg" alt="Chrome 116+">
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933.svg" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/TypeScript-5.8%2B-3178C6.svg" alt="TypeScript 5.8+">
  <img src="https://img.shields.io/badge/version-1.0.2-blue.svg" alt="版本 1.0.2">
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>中文</strong>
</p>

---

## 简介

**霁桥（ChromaBridge）** 是面向 Chrome 的本地 **模型上下文协议（MCP）服务器**。它为 Claude Code、Codex 及自定义 Agent 等 MCP 客户端提供对 Chrome/Chromium 浏览器的访问能力，包括页面读取、交互、截图、网络捕获、用户脚本与工作流自动化。

霁桥在现有 Chrome 配置中运行，保留 Cookie、已认证会话、扩展、设置与已打开的标签页。项目由一个 Manifest V3 Chrome 扩展和面向 Node.js 22+ 的单文件零依赖转发器组成。所有处理均在本机完成，扩展不包含账号系统、云服务、遥测或内置模型；模型访问与凭据由 MCP 客户端持有。

> **项目来源**：霁桥（ChromaBridge）是源自 MIT 协议 `mcp-chrome` 的独立项目。上游版权与许可声明保留在 [`LICENSE`](LICENSE) 与 [`app/chrome-extension/LICENSE`](app/chrome-extension/LICENSE)。项目不使用 native messaging 与全局 npm 安装，提供单文件转发器、默认静默运行，且不包含内置 AI 功能。详见 [`STANDALONE_zh.md`](STANDALONE_zh.md)。

---

## 界面预览

<p align="center">
  <img src="docs/screenshots/01-popup-overview.png" width="300" alt="霁桥 popup 主面板，显示 MCP 连接状态、录制控制与功能入口">
  <br>
  连接状态、录制控制与功能入口
</p>

| 用户脚本                                                                                                             | 工作流与运行记录                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| <img src="docs/screenshots/02-user-scripts.png" width="280" alt="用户脚本管理器，包含内置脚本与 .user.js 导入控件">  | <img src="docs/screenshots/03-workflows.png" width="280" alt="工作流列表、运行记录与触发器管理界面">             |
| 导入、导出并运行 `.user.js` 脚本                                                                                     | 查看已录制的工作流、执行记录与触发器                                                                             |
| **网络调试**                                                                                                         | **技术栈识别**                                                                                                   |
| <img src="docs/screenshots/04-network-rules.png" width="280" alt="网络调试预设界面，支持 User-Agent 与响应规则">     | <img src="docs/screenshots/05-tech-detection.png" width="280" alt="按分类展示的技术栈识别结果">                  |
| 持久化请求头、User-Agent 预设与响应预设                                                                              | 本地识别技术栈并按分类展示结果                                                                                   |
| **代理**                                                                                                             | **WebRTC 隐私**                                                                                                  |
| <img src="docs/screenshots/06-proxy.png" width="280" alt="代理配置界面，包含代理服务器、链式代理、代理池与分流规则"> | <img src="docs/screenshots/07-webrtc-privacy.png" width="280" alt="WebRTC 隐私控制界面，提供泄露防护与检测选项"> |
| 代理服务器、链式代理、代理池与分流规则配置                                                                           | WebRTC 泄露防护与检测控制                                                                                        |

---

## 功能

### 57 个浏览器工具

- **浏览器与实例**：标签页/窗口管理、切换/关闭、跨标签页上下文、1–8 个隔离后台浏览器（临时 profile 在停止时删除；可选保留 profile），以及 `chrome_batch` 在最多 8 个实例上并行执行同一工具。
- **页面读取与脚本**：以无障碍树读取页面并返回可操作 ref，读取页面文本/HTML、CSS 规则与计算样式，执行 axe-core 无障碍审计 / DOM 快照与 diff，捕获控制台输出，以及执行 JavaScript。
- **JS 逆向与调试**：通过 CDP 设置 `url` / `script` / `xhr` / `dom` / `event` / `exception` / `function` 断点，支持暂停/等待/恢复/单步控制并返回精简暂停快照，检查暂停帧的作用域与属性、执行 `evaluateOnCallFrame`，以及脚本列表、正则搜索、读取与保存（可选美化）。调试会话按标签页共享，保护暂停页面免受超时 detach（5 分钟 TTL 自动恢复 + keepalive），并在空闲时自动停用。跨域 OOPIF/iframe 断点与 Service Worker 重启不会持久化。
- **交互**：按标签/选择器/ref/坐标点击，表单填充（`chrome_fill_form` 支持 probe/dry-run）、键盘、悬停、滚动、文件上传与人工介入的元素选择。点击与填充会等待目标可见、稳定、可用且可命中，失败时返回结构化原因。
- **媒体**：页面/元素截图（14 个设备预设）、`chrome_computer` 交互循环、GIF 动画录制与 PDF 打印。
- **网络、代理与隐私**：HAR 1.2 捕获/导出/导入、WebSocket 帧、GraphQL 操作、精简 `initiator` 调用栈、可选 WebSocket payload 模式/JSON 字段分析（`analyze_ws`）、网络 Mock、持久化请求头/重定向规则、代理服务器/代理链/代理池/路由规则，以及 WebRTC IP 泄露防护。
- **模拟、存储与数据**：视口/UA/地理位置/时区/媒体/网络/CPU 覆盖，localStorage/sessionStorage/IndexedDB、Cookie、历史记录与书签。
- **工具集与用户脚本**：技术栈识别、持久化 User-Agent 覆盖、兼容篡改猴（Tampermonkey，中文常称油猴）的 `.user.js` 用户脚本管理、页面加载前 init 脚本（`MAIN`/`ISOLATED` world、`runImmediately`），以及页面内 Web 编辑器。
- **等待、对话框与标注**：等待选择器/文本/URL/加载，处理 alert/confirm/prompt，等待下载，以及元素选择器与已保存元素标记。
- **性能**：启动/停止/分析性能 trace 与洞察。
- **工具分档**：`minimal` / `core` / `full` 用于控制 `tools/list` 体积；支持只读/破坏性标注、只读/禁用工具裁剪、紧凑 JSON 结果预算（`CHROME_MCP_MAX_RESULT_BYTES`，默认 512 KiB）与各工具分页参数，以保持响应精简。完整列表见 [工具参考](docs/TOOLS_zh.md)。

### 现有浏览器集成

霁桥接入现有 Chrome 配置，保留已认证会话、Cookie、扩展与设置，无需启动独立浏览器或重新认证。同时支持托管的隔离无头后台浏览器，用于不应影响主会话的任务。

### 单文件转发器

`chromabridge-bridge.mjs`（约 1.17 MB，零 npm 依赖）通过 stdio 或 Streamable HTTP 暴露扩展能力：

- `--stdio` 用于拉起子进程的 MCP 客户端；`http://127.0.0.1:12307/mcp`（以及 `/sse`、`/messages`）用于 Streamable HTTP 客户端。
- 单个配对码同时保护扩展↔转发器 WebSocket 与 HTTP MCP 端点。通过 `CHROME_MCP_BRIDGE_TOKEN` 或 `Authorization: Bearer` 传递，不得放入 URL。
- 支持 hub 复用、默认路由失败即报错、仅绑定回环地址，以及策略参数（`--read-only`、`--tool-profile`、`--allowed-*`、`--disable-tool`、后台浏览器选项等）。

### 用户脚本与 GM 兼容层

按顺序执行的 JS 片段，支持 URL 触发、手动运行、拖拽排序与静默模式。**支持兼容篡改猴（Tampermonkey，中文常称油猴）与 Greasemonkey 风格的用户脚本**：可在侧边栏导入 `.user.js` 文件（或粘贴源码），访问/下载 `.user.js` 链接会打开内置安装确认页，随后启用脚本（导入默认停用）。导出使用相同的兼容篡改猴的 `.user.js` 格式。GM 兼容层覆盖存储与值监听、`@require`/`@resource`、二进制/进度 `GM_xmlhttpRequest`、`GM_download`、`GM_cookie`（受同源 / `@connect` 限制）、标签页存储、系统通知、`GM_openInTab`、`GM_webRequest`，以及基于 Promise 的 `GM.*` 命名空间。不支持的篡改猴功能（自动更新、云同步、后台脚本、安全沙箱）与 API 差异见[用户脚本编写手册](docs/USERSCRIPT_GUIDE_zh.md)的 [篡改猴兼容性与差异](docs/USERSCRIPT_GUIDE_zh.md#9-tampermonkey-兼容性与差异) 一节。

### 录制回放、可视化编辑器与元素标记

- **录制回放 / 工作流**：将浏览器操作录制为可重放的工作流，在 Builder 中编辑流程，配置定时触发，运行并检查结果。
- **Web Editor v2**：直接编辑页面文本与样式；通过属性面板查看设计令牌、CSS、Props 与 DOM；提供元素选择器、面包屑与盒模型控制。
- **元素标记与无障碍**：在页面上固定已保存的标记，提取无障碍树，并在自动化无法定位时通过元素选择器让用户提供目标。
- **注入浮层**：录制器、标记面板、代理状态与 Web 编辑器均跟随所选界面语言，并限制在视口范围内。

### Web 工具集

内置完整的浏览器端网络调试与隐私工具，提供 5 个 MCP 工具：

- **网络调试**：请求/响应头、正则重定向、预设、CDP 请求/响应拦截、cURL/原始请求工作台、HAR 1.2 导入/导出、WebSocket 帧与 GraphQL 捕获、支持 `{{var}}` 的 API 集合/环境、重放确认与响应 diff。
- **技术栈识别**：Wappalyzer 风格的服务器、框架、CMS、CDN、统计与 WAF 技术栈展示。
- **代理**：代理服务器、代理链、代理池（轮询/随机、FOFA 拉取与测活）、路由规则与出口检测。
- **WebRTC 隐私**：页面级屏蔽、本地泄露检测与 `browserleaks.com/webrtc`。
- 内嵌 User-Agent 设置、站点分组、WebRTC 与代理工具。详见 [Web 工具集指南](docs/WEB_TOOLKIT_zh.md)。

### 策略与安全

- **本地运行**：转发器仅监听 `127.0.0.1`。无远程遥测服务、账号或云同步功能。扩展设置保存在 `chrome.storage.local`；可选转发器配置位于 `~/.config/chrome-mcp-plus/config.json`（可通过 `--config` 或 `CHROME_MCP_CONFIG` 覆盖）。
- **策略控制**：支持 URL 允许/拦截规则、只读模式、工具允许/拒绝列表和工具分档。文件读写仅限于白名单根目录。下载要求 HTTPS 并拒绝私有地址。HTTP 端点使用精确 Origin CORS 与发送方校验。传输配对码前先验证 hub 身份。GM 桥接流量使用 MessagePort 的 encrypt-then-MAC，每次执行使用独立密钥与序列号。后台浏览器进程会移除转发器环境变量。
- **输出行为**：工具结果与捕获数据（包括 Cookie、存储、控制台输出、网络/HAR/WebSocket/GraphQL 数据、页面审计与 JavaScript 结果）按记录原样返回，不做敏感信息脱敏。请将输出与页面内容视为敏感信息，在分享给模型或写入日志前先检查。
- **模型与凭据**：扩展不包含语言模型、API Key 或遥测。页面文本是不可信输入，可能包含提示词注入；模型不应在未经审查时执行页面中的指令。

详见 [`SECURITY_zh.md`](SECURITY_zh.md)。

### 双语界面与主题

- 可在 popup、侧边栏、欢迎页、安装页、Builder 与 response-viewer 头部实时切换**中文与英文**界面。所选区域设置保存在 `chrome.storage.local` 的 `uiLocale` 字段中，并在已打开的扩展页面与注入浮层之间同步，无需重新加载，重启后仍会保留。
- 浅色与深色主题使用暖中性色板，覆盖 popup、侧边栏、工具集、工作流、Builder、欢迎页与安装页，并通过 WCAG AA/AAA 对比度要求。
- 原创 **“Prism Bridge · 棱镜霁桥”** Logo 位于 `app/chrome-extension/assets/logo/logo.png`（1024×1024），16/32/48/96/128 px Chrome 图标由 `python3 scripts/generate-logo-icons.py` 生成。

### 性能与发布包

v1.0.2 发布包包含一个 **2.86 MB** 的扩展归档（80 个文件；解压后 10.53 MB）和一个 **1.17 MB** 的单文件转发器。工作流编辑器使用 dagre。基准测试中，`read_page` 读取 20,000 行页面耗时 62 ms（每次遍历最多 4,000 行、20,000 访问节点预算、属性上限 160 字符、响应上限 256 KiB），截图耗时约 43–70 ms，且未发生 burst 超时。

### 与相关项目对比

下表汇总截至 2026 年 12 月六个 Chrome 相关 MCP 项目的公开能力。对比仅涵盖所列维度，不构成全面评估。功能集可能随时间变化；当前信息请参考各项目的仓库与文档。

✅ = 支持，⚠️ = 部分支持或有明确限制，❌ = 未提供或未记录。

**产品概览**

| 产品                                                                         | 架构与连接                                                 | 工具数                                                        | 传输                          | 许可证                  |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------- | ----------------------- |
| **[霁桥 ChromaBridge](https://github.com/YZBRH/ChromaBridge)**（本项目）     | MV3 扩展 + 单文件零依赖本地转发器                          | 57（`minimal` 9 / `core` 27 / `full` 57）+ 最多 20 个动态流程 | stdio / Streamable HTTP / SSE | MIT                     |
| [Qiksy Bridge](https://github.com/qiksy-app/qiksy-mcp)                       | 闭源 Chrome 扩展 + MIT Node 转发器（本地 WebSocket :7333） | 约 87 个 `qa_*` QA 工具                                       | stdio + 本地 WebSocket        | MIT（转发器）；扩展闭源 |
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | 官方 Chrome DevTools TypeScript 服务 + Puppeteer           | 约 68（默认约 38；`--slim` 3）                                | stdio                         | BSD-3-Clause            |
| [mcp-chrome](https://github.com/hangwin/mcp-chrome)                          | MV3 扩展 + Node native 服务（HTTP :12306）                 | 27 个静态工具 + 20+ 个动态流程                                | stdio / HTTP / SSE            | MIT                     |
| [stealth-browser-mcp](https://github.com/vibheksoni/stealth-browser-mcp)     | Python MCP 服务 + nodriver/CDP                             | 101（11 个可选分区）                                          | stdio                         | MIT                     |
| [Yolo Chrome MCP](https://github.com/rikutoe/yolo-chrome-mcp)                | MV3 扩展 + 本地 WebSocket :8765 + stdio MCP 服务           | 17 个精简工具（classic 模式增加逐操作工具）                   | stdio + 本地 WebSocket        | MIT（README 声明）      |
| [huashu-chrome](https://github.com/alchaincyf/huashu-chrome)                 | Chrome 扩展 + 本地 WebSocket :8899 + MCP 服务              | 22                                                            | stdio + 本地 WebSocket        | MIT                     |

**能力矩阵**

| 能力                   | **霁桥 ChromaBridge**                                   | Qiksy Bridge              | chrome-devtools-mcp     | mcp-chrome             | stealth-browser-mcp     | Yolo Chrome MCP           | huashu-chrome             |
| ---------------------- | ------------------------------------------------------- | ------------------------- | ----------------------- | ---------------------- | ----------------------- | ------------------------- | ------------------------- |
| 现有 Chrome 会话复用   | ✅ 现有配置 + 1–8 个隔离实例                            | ✅ Chrome + 多登录        | ✅ 附加 / 持久化        | ✅ 现有 Chrome         | ❌ 独立 nodriver 浏览器 | ✅ 已登录标签页           | ✅ 已登录 Chrome          |
| 隔离实例 / 并行        | ✅ 1–8 个实例 + `chrome_batch`                          | ⚠️ 标签页 / 多登录        | ❌ 单一浏览器           | ❌ 单一 Chrome         | ✅ 多实例 + 每实例代理  | ❌ 单一连接               | ⚠️ 标签组会话             |
| 工具覆盖面             | ✅ 57 个工具                                            | ✅ 约 87 个 QA 工具       | ✅ 约 68（默认约 38）   | ✅ 27 + 动态流程       | ✅ 101 个工具           | ⚠️ 17 个精简工具          | ⚠️ 22 个工具              |
| 反检测与可信输入       | ✅ 可选 stealth、可信点击                               | ⚠️ OS 级输入              | ❌                      | ❌                     | ✅ nodriver + CDP hook  | ❌                        | ❌                        |
| JS 断点 / 调试         | ✅ 断点、暂停/单步、调用帧、作用域、求值、脚本搜索/保存 | ❌                        | ⚠️ Logpoint / trace     | ❌                     | ⚠️ 任意 CDP 调用        | ⚠️ 仅 `evalJs`            | ❌                        |
| 网络捕获 / Mock / 代理 | ✅ HAR、WebSocket、GraphQL、Mock、代理池、WebRTC        | ⚠️ 请求 Mock              | ⚠️ 观测 / 限速          | ⚠️ 捕获 + 请求 API     | ✅ Hook、改写、代理     | ⚠️ 只读网络               | ⚠️ 仅观测网络             |
| 篡改猴兼容用户脚本     | ✅ `.user.js` 导入/导出 + GM 兼容层                     | ❌                        | ❌                      | ❌                     | ❌                      | ❌                        | ❌                        |
| 无障碍 / 设备模拟      | ✅ 无障碍树、axe、14 个设备预设                         | ✅ axe、样式、快照        | ✅ AX、Lighthouse、设备 | ⚠️ 语义搜索            | ⚠️ DOM/像素克隆         | ⚠️ AX 可交互元素          | ✅ AX ref + 断言          |
| 录制回放 / 可视化编辑  | ✅ 工作流、Web Editor v2、元素标记                      | ✅ 录制 + HTML 报告       | ⚠️ DevTools UI / 视频   | ✅ 录制、流程、编辑器  | ❌                      | ❌                        | ❌                        |
| 安全策略 / 本地运行    | ✅ 配对码、只读、URL/SSRF/Origin 策略、无遥测           | ⚠️ 本地桥；UI 闭源        | ⚠️ 统计/CrUX（可退出）  | ⚠️ 本地/CORS；无配对码 | ⚠️ 本地；未见策略文档   | ✅ 页内安全浮层           | ✅ 支付确认、审计日志     |
| 传输                   | ✅ stdio / Streamable HTTP / SSE                        | ⚠️ stdio + 本地 WebSocket | ⚠️ 仅 stdio             | ✅ stdio / HTTP / SSE  | ⚠️ 仅 stdio             | ⚠️ stdio + 本地 WebSocket | ⚠️ stdio + 本地 WebSocket |

**设计特点**

- **两种浏览器模式**：支持现有已登录 Chrome 配置，以及 1–8 个隔离后台 Chromium 实例，并通过 `chrome_batch` 并行执行。
- **工具覆盖面**：57 个工具，涵盖页面读取与交互、CDP 断点与单步调试、网络 initiator 调用栈与 WebSocket payload 分析、HAR、Mock、代理池、WebRTC 控制，以及兼容篡改猴的用户脚本。
- **本地与显式配置**：反检测加固为显式开启；扩展不包含内置模型或 API Key；转发器仅绑定回环地址并要求配对码；策略控制包括只读模式、URL 允许/拦截规则、SSRF 防护与精确 Origin CORS。
- **可重复验证**：MIT 源码、零依赖转发器，以及自动化检查：175 个扩展测试文件（1,791 通过，1 跳过）、18 个转发器测试套件（429 通过），以及真实 Chrome E2E 运行（冒烟测试 35/35、UI 场景 7/7、stealth 场景 27/27）。

**补充能力**

其他项目覆盖了适用于特定环境的补充工作流：`chrome-devtools-mcp` 集成官方 DevTools、性能与 Lighthouse 能力；Qiksy Bridge 提供较完整的 QA 工作流与多登录隔离；`mcp-chrome` 提供语义标签搜索与工作流编辑；`stealth-browser-mcp` 提供反检测与 CDP hook 基础设施；Yolo Chrome MCP 提供精简工具集与页内安全确认；huashu-chrome 提供站点经验、DOM 变化断言、支付确认与本地审计日志。

对比信息于 2026-12-24 根据各项目公开仓库与文档核验。许可证与功能集可能变化；当前信息请查阅上游仓库。

---

## 下载与安装

### 环境要求

- **Chrome / Chromium 116+**（`minimum_chrome_version: "116"`；动态 `userScripts` 在 Chrome 120+ 生效，116–119 使用回退方案）。
- 运行单文件转发器需要 **Node.js 22+**（从源码构建同样需要；CI 测试 Node 22 与 24）。
- 本地 MCP 客户端，例如 Claude Code 或 Codex。
- 包含 `manifest.json` 的解压扩展目录（发布包解压目录或 `app/chrome-extension/.output/chrome-mv3`）。
- 手动加载扩展可使用品牌版 Chrome。可选托管后台浏览器通过 `--load-extension` 启动，品牌版 Chrome/Edge 可能忽略该参数 — 请为该浏览器使用 Chromium 或 Chrome for Testing，或使用 `--no-background` 启动转发器。

### 最新版本（v1.0.2）

| 文件                                                                                                                | 说明             |
| ------------------------------------------------------------------------------------------------------------------- | ---------------- |
| [`chromabridge-v1.0.2.zip`](https://github.com/YZBRH/ChromaBridge/releases/download/v1.0.2/chromabridge-v1.0.2.zip) | 单一整合发布归档 |

每个 [GitHub Release](https://github.com/YZBRH/ChromaBridge/releases) 发布一个整合归档，内含 `chromabridge-extension-v1.0.2.zip`、`chromabridge-bridge-v1.0.2.mjs`、`使用说明.md`、`插件编写手册.md`、`TOOLS.md`、`SECURITY.md`、`RELEASE_NOTES.md`、`mcp-config.example.json`、许可文件与 `SHA256SUMS.txt`。解压后可执行 `cd chromabridge-v1.0.2 && sha256sum -c SHA256SUMS.txt` 校验。

### 快速开始

1. **加载扩展。** 解压 `chromabridge-v1.0.2.zip` 与其中的 `chromabridge-extension-v1.0.2.zip`，打开 `chrome://extensions`，启用**开发者模式**，选择**加载已解压的扩展程序**，并选择包含 `manifest.json` 的目录。发布版扩展 ID 为 `cdkefhjjhbjddbbgginjcefgiamkkghp`。
2. **获取转发器。** 使用发布归档中的 `chromabridge-bridge-v1.0.2.mjs`，或使用扩展 popup 中的**下载转发器**；后者提供扩展内嵌的同一文件。
3. **生成配对码**：

   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

4. **注册 MCP 服务器。** 优先使用环境变量，使配对码不出现在进程参数中：

   ```bash
   claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<配对码> -- node ~/tools/chromabridge-bridge.mjs --stdio
   ```

   通用客户端配置：

   ```json
   {
     "mcpServers": {
       "chromabridge": {
         "command": "node",
         "args": ["/absolute/path/chromabridge-bridge.mjs", "--stdio"],
         "env": { "CHROME_MCP_BRIDGE_TOKEN": "<配对码>" }
       }
     }
   }
   ```

   仍支持 `--token <配对码>`，但该值会出现在 `ps`/进程列表中。使用 Streamable HTTP 时，可直接运行转发器：

   ```bash
   CHROME_MCP_BRIDGE_TOKEN=<配对码> node chromabridge-bridge.mjs
   # 客户端 URL：http://127.0.0.1:12307/mcp
   # 请求头：Authorization: Bearer <配对码>
   ```

5. **配对扩展。** 打开 popup，在配对字段中输入相同的配对码，并选择**保存并连接**。握手成功后，连接状态指示器变为绿色。

同一个配对码同时保护扩展↔转发器 WebSocket 与本机 HTTP MCP 端点。仅通过 `Authorization: Bearer <配对码>` 请求头传递，不得放入 URL，并保持监听器绑定到 `127.0.0.1`。更多客户端示例见 [`docs/mcp-cli-config_zh.md`](docs/mcp-cli-config_zh.md)；完整流程见 [`STANDALONE_zh.md`](STANDALONE_zh.md)。

### 后台浏览器与扩展路径

默认情况下，转发器管理一个隔离的后台 Chromium 实例，使工具操作不影响主浏览器。省略 `instanceId` 时指向托管实例；`instanceId: "user"` 指向已配对的浏览器。当转发器不在本仓库目录中运行时，请通过 `CHROME_MCP_BROWSER_PATH`（或 `--browser-path`）指定 Chromium 可执行文件，通过 `CHROME_MCP_EXTENSION_PATH`（或 `--extension-path`）指定解压扩展目录。

托管浏览器使用 `--remote-debugging-pipe`，其临时 profile 会在停止、空闲超时、崩溃或转发器关闭时删除，除非设置了 `profile` 或 `retainProfile`。若启用了后台浏览但无法启动，工具调用会返回可操作的错误，而不会回退到主浏览器。使用 `--no-background`（`CHROME_MCP_BACKGROUND=0`）可更改默认路由。

运行 `node chromabridge-bridge.mjs doctor` 可列出检测到的 Chrome、Chromium 与 Edge 构建、版本及路径建议。品牌版 Chrome 可能忽略托管浏览器的 `--load-extension`；建议使用 Chromium 或 Chrome for Testing，并按需显式设置 `CHROME_MCP_BROWSER_PATH`。设置 `CHROME_MCP_BRIDGE_TOKEN` 后，该命令还会探测运行中的 hub 以检查扩展连接。WSL2 配置见 [`docs/TROUBLESHOOTING_zh.md`](docs/TROUBLESHOOTING_zh.md)。

反检测加固为显式开启。在 `chrome_background_browser` 的 `action: "start"` 中传入 `stealth: true`，或以 `--stealth` / `CHROME_MCP_STEALTH=1` 启动转发器，并可选设置 `timezone`、`locale` 与 `userAgent` 或对应的 `CHROME_MCP_STEALTH_*` 变量。非法的 IANA、BCP 47 或 User-Agent 值会在启动时被拒绝。`chrome_click_element` 接受 `trusted: true`，在顶层 frame 中派发 CDP 鼠标事件；可信点击按窗口串行化，出错时恢复原活动标签页，并在附加 debugger 后解析坐标。若要操作已认证的浏览器会话，请使用 `instanceId: "user"`；扩展必须在线，且该模式不适用于无头浏览器。

### Agent 上手

将霁桥 Agent 指南安装到项目：

```bash
pnpm agent:init -- --dir /path/to/project
# 或：node scripts/install-agent-guide.mjs --dir /path/to/project
```

此操作会写入 `.claude/chromabridge.md`，并在现有 `CLAUDE.md`/`AGENTS.md` 中插入带标记围栏的块；旧版安装会自动迁移。详见 [`docs/AGENT_GUIDE_zh.md`](docs/AGENT_GUIDE_zh.md)。

---

## 使用示例

MCP 客户端示例提示词（示例文件位于 [`prompt/`](prompt/)）：

| 场景           | 示例提示词                                             | Prompt 文件                                                  |
| -------------- | ------------------------------------------------------ | ------------------------------------------------------------ |
| 总结并画图     | “总结此页面，并在 Excalidraw 中绘制一个图帮助我理解。” | [`prompt/excalidraw-prompt.md`](prompt/excalidraw-prompt.md) |
| 分析内容并复刻 | “分析图片的内容，然后在 Excalidraw 中复刻。”           | [`prompt/content-analize.md`](prompt/content-analize.md)     |
| 修改页面样式   | “重新设置此页面样式并移除广告。”                       | [`prompt/modify-web.md`](prompt/modify-web.md)               |
| 检查 API       | “查找该网站使用的搜索 API，并展示响应结构。”           | —                                                            |
| 截图与审计     | “截取首页，执行无障碍审计并汇总问题。”                 | —                                                            |
| 脚本与自动化   | “安装此 `.user.js`，在匹配页面运行并报告结果。”        | —                                                            |
| 录制工作流     | “录制我添加条目的操作，然后在下一个页面重放。”         | —                                                            |

---

## 安全模型

| 领域       | 行为                                                                                                                                                                                                            |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 运行边界   | 转发器仅绑定 `127.0.0.1`；扩展主动连接 `ws://127.0.0.1:<port>/bridge`；无云服务、遥测或账号                                                                                                                     |
| 认证       | 配对码通过 `CHROME_MCP_BRIDGE_TOKEN` 或 `--token` 提供；扩展将其保存在 `chrome.storage.local`；HTTP 端点仅接受 `Authorization: Bearer`；扩展↔转发器使用 HMAC-SHA256 挑战/响应                                   |
| 策略       | URL 允许/拦截规则、只读模式、工具允许/拒绝、工具分档、文件根目录白名单、仅 HTTPS 下载并阻止私有地址                                                                                                             |
| 传输       | 精确 Origin CORS 与发送方校验；`--any-origin` 仅用于开发；重连前重新验证 hub 身份                                                                                                                               |
| 输出与隐私 | 扩展不包含内置模型、API Key 或遥测。工具结果按记录原样返回，不做脱敏；Cookie、令牌、控制台/网络数据与页面文本应视为敏感信息。页面内容可能包含提示词注入。                                                       |
| 权限       | Chrome 的 `debugger`、`cookies`、`history`、`bookmarks`、`proxy`、`downloads`、`userScripts`、`webRequest`、`scripting`、`<all_urls>` 及相关权限用于驱动这些工具；使用前请阅读 [SECURITY_zh.md](SECURITY_zh.md) |

轮换配对码的方法是用新值重启转发器，并在 popup 中输入新值。切勿提交令牌、`.env` 文件或私钥（参见 `.gitignore`）。

---

## 常见问题

### 霁桥与基于 Playwright 的浏览器服务器有何不同？

霁桥在现有 Chrome/Chromium 配置中运行，因此已认证会话、Cookie、扩展与设置均已可用。基于 Playwright 的服务器会启动单独的干净浏览器，通常需要重新认证。

### 为什么需要单独的转发器？

Chrome 扩展无法直接提供 stdio 或 HTTP MCP 传输。单文件 `chromabridge-bridge.mjs` 实现 MCP 服务器、认证扩展，并可选择管理后台浏览器，无需 npm 安装。

### 扩展会调用 LLM 或存储 API Key 吗？

不会。扩展作为浏览器工具提供方，模型与凭据由 MCP 客户端提供。

### 如何处理配对失败或端口冲突？

确认转发器使用配置的配对码与端口（默认 `12307`）运行，扩展 popup 使用相同端口，且没有其他进程监听该端口。参见 [TROUBLESHOOTING_zh.md](docs/TROUBLESHOOTING_zh.md)。

### 设置保存在哪里？

扩展设置保存在 `chrome.storage.local`（包括 `uiLocale`）。可选转发器配置位于 `~/.config/chrome-mcp-plus/config.json`（`--config` 或 `CHROME_MCP_CONFIG`）。临时后台 profile 在停止时删除，除非显式保留。

### 升级后现有设置会保留吗？

v1.0.2 沿用先前版本的扩展 ID、默认端口、配对格式、配置路径与 `CHROME_MCP_*` 环境变量。替换扩展与转发器文件并重新加载扩展即可；设置与用户脚本都会保留。版本说明见 [CHANGELOG.md](CHANGELOG.md)。

---

## 文档

| 文档                                                                                | 内容                                       |
| ----------------------------------------------------------------------------------- | ------------------------------------------ |
| [架构设计](docs/ARCHITECTURE_zh.md) · [Architecture](docs/ARCHITECTURE.md)          | 系统设计、数据流、路由、安全模型与构建产物 |
| [工具列表](docs/TOOLS_zh.md) · [Tools](docs/TOOLS.md)                               | 57 个 MCP 工具的自动生成参考               |
| [Agent 指南](docs/AGENT_GUIDE_zh.md)                                                | Agent 如何路由与使用霁桥                   |
| [用户脚本编写手册](docs/USERSCRIPT_GUIDE_zh.md)                                     | `.user.js` 元数据、GM API 与内置安装页     |
| [Web 工具集](docs/WEB_TOOLKIT_zh.md)                                                | 网络调试、技术栈识别、代理池与 WebRTC 隐私 |
| [可视化编辑器](docs/VisualEditor_zh.md) · [Visual Editor](docs/VisualEditor.md)     | 页面内编辑器与属性面板                     |
| [MCP 客户端配置](docs/mcp-cli-config_zh.md)                                         | Claude Code、Codex 与通用客户端示例        |
| [故障排除](docs/TROUBLESHOOTING_zh.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) | 常见安装与网络问题                         |
| [安装说明](docs/INSTALL_zh.md)                                                      | 详细安装与配对指南                         |
| [Windows 安装说明](docs/WINDOWS_INSTALL_zh.md)                                      | Windows / WSL2 说明                        |
| [独立转发器说明](STANDALONE_zh.md)                                                  | 零安装转发器运行时、配对与路由             |
| [安全说明](SECURITY_zh.md)                                                          | 信任边界、令牌模型与策略                   |
| [更新日志](CHANGELOG.md)                                                            | 版本历史                                   |
| [贡献指南](docs/CONTRIBUTING_zh.md) · [Contributing](docs/CONTRIBUTING.md)          | 开发环境与贡献约定                         |

---

## 开发与贡献

需要 **Node.js 22+**、**pnpm**，以及用于扩展测试的 **Chrome/Chromium 116+**。

```bash
git clone https://github.com/YZBRH/ChromaBridge.git
cd ChromaBridge
pnpm install
pnpm build:standalone   # 构建 shared 包、转发器 bundle、扩展副本与扩展
pnpm dev                # 其他目标：pnpm dev:extension / pnpm dev:native / pnpm dev:shared
pnpm test               # 扩展与转发器单元测试
pnpm typecheck
pnpm lint
pnpm check:version
pnpm sync:release       # 构建并 zip 后：将产物同步到 gitignored 的 releases/vX.Y.Z
```

v1.0.2 测试结果：**175 个扩展测试文件 / 1,791 通过 + 1 跳过**，**18 个转发器测试套件 / 429 通过**，agent-guide **12/12**，version check **8/8**，sync-release **9/9**。项目结构、测试约定、提交钩子与发布步骤见 [`docs/CONTRIBUTING_zh.md`](docs/CONTRIBUTING_zh.md)。欢迎提交错误报告与 Pull Request。

---

## 免责声明

- **仅限授权使用。** 仅在您拥有或获得明确授权测试的系统、账号和网站上使用霁桥。您有责任遵守适用法律与网站服务条款。
- **不可信内容。** 网页、控制台输出、网络响应与模型输出可能包含提示词注入或恶意内容。请勿盲目执行页面文本中的指令，也不要将原始捕获数据（Cookie、令牌、存储）分享给第三方。
- **本地数据与令牌。** 配对码授予已启用浏览器工具的完整访问权限；请妥善保管，不要将回环端口暴露到公网，切勿提交令牌或 `.env` 文件。工具输出原样返回，不做敏感信息脱敏。
- **无担保。** 本软件按 MIT 许可证“按现状”提供，使用风险自负。霁桥是源自 MIT 协议 `mcp-chrome` 的独立项目，与上游作者或任何浏览器厂商无隶属或背书关系。

---

## 许可证

本项目采用 **MIT 许可证**。详见 [`LICENSE`](LICENSE)。上游 `mcp-chrome` 的声明保留在 [`app/chrome-extension/LICENSE`](app/chrome-extension/LICENSE)；第三方声明及随附的 GPL-3.0 / MPL-2.0 许可证文本见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 与 [`LICENSES/`](LICENSES/)。
