<p align="center">
  <img src="app/chrome-extension/public/icon/128.png" width="112" height="112" alt="霁桥 ChromaBridge Logo">
</p>

<h1 align="center">霁桥 · ChromaBridge</h1>

<p align="center">
  <strong>让 AI Agent 直接驱动你日常使用的真实 Chrome 浏览器。</strong><br>
  本地优先的 Chrome 扩展 + 零依赖单文件 MCP 转发器 —— 无需 Playwright，无云端、无遥测。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="许可证：MIT">
  <img src="https://img.shields.io/badge/Chrome-116%2B-green.svg" alt="Chrome 116+">
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933.svg" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/TypeScript-5.8%2B-3178C6.svg" alt="TypeScript 5.8+">
  <img src="https://img.shields.io/badge/version-1.0.1-blue.svg" alt="版本 1.0.1">
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>中文</strong>
</p>

---

## 简介

**霁桥（ChromaBridge）** 是一个完全本地运行的 **模型上下文协议 (MCP) 服务器**，通过 Chrome 扩展把真实 Chrome/Chromium 浏览器暴露给任意 MCP 客户端 —— Claude Code、Codex 或你自己的 Agent。模型可以读取页面、点击、输入、截图、捕获网络流量、运行用户脚本并自动化工作流。

与基于 Playwright 的浏览器 MCP 不同，霁桥直接使用你日常的 Chrome 浏览器：浏览器配置、Cookie、登录态、扩展与设置全部保留。项目由一个 Manifest V3 Chrome 扩展与一个运行在 Node.js 22+ 上的零依赖单文件转发器组成。所有数据留在本机，没有账号系统、云服务或遥测。扩展本身不包含任何 LLM 或 API Key，模型由 MCP 客户端提供。

> **独立项目**：霁桥（ChromaBridge）源自 MIT 协议的 `mcp-chrome`，并在 [`LICENSE`](LICENSE) 与 [`app/chrome-extension/LICENSE`](app/chrome-extension/LICENSE) 中保留上游版权与许可声明。项目已移除 native messaging 宿主与全局 npm 安装，改为零安装单文件转发器与默认静默执行；插件本身不含内置 AI/LLM 功能。详见 [`STANDALONE.md`](STANDALONE.md)。

---

## 功能

### 57 个浏览器工具

- **浏览器与实例管理**：标签页/窗口管理、切换与关闭、跨标签页上下文、最多 8 个独立隔离后台浏览器（默认临时 profile，停止即删除，可显式保留 profile），以及 `chrome_batch` 在最多 8 个实例上并行执行同一工具。
- **页面读取与脚本**：以无障碍树读取页面并返回可操作 ref、读取页面文本/HTML、CSS 命中的规则与计算样式、axe-core 无障碍审计 / DOM 快照与 diff、控制台捕获、JavaScript 执行。
- **JS 逆向与断点调试**：通过 CDP 设置 `url` / `script` / `xhr` / `dom` / `event` / `exception` / `function` 断点，暂停后 `wait` / `resume` / 单步控制并返回精简暂停快照，检查调用帧作用域/属性并在指定帧上 `evaluateOnCallFrame`；支持脚本列表、源码正则搜索、读取与保存（可选美化）。调试会话按标签页复用，暂停态免于通用超时 detach（5 分钟 TTL 自动恢复 + keepalive），空闲自动关闭；跨域 OOPIF/iframe 断点与 Service Worker 重启后的断点状态不保留。
- **交互与输入**：按标签/选择器/ref/坐标点击，表单填充（`chrome_fill_form` 支持 probe 与 dryRun）、键盘、悬停、滚动、文件上传与人工接管元素选择。点击与填充会等待元素可见、稳定、可用且可命中，失败返回结构化原因。
- **截图与媒体**：页面/元素截图（14 个设备预设）、`chrome_computer` 交互循环、GIF 录制与 PDF 打印。
- **网络、代理与隐私**：HAR 1.2 捕获/导出/导入、WebSocket 帧、GraphQL 操作、精简 `initiator` 请求发起调用栈、可选 WebSocket payload 模式/JSON 字段分析（`analyze_ws`）、网络 Mock、持久化请求头/重定向规则、代理服务器/代理链/代理池/分流规则、WebRTC IP 泄露防护。
- **模拟、存储与数据**：视口/UA/地理位置/时区/媒体/网络/CPU 覆盖，localStorage/sessionStorage/IndexedDB、Cookie、历史记录与书签管理。
- **工具集与用户脚本**：技术栈识别、持久化 User-Agent 覆盖、兼容篡改猴（Tampermonkey / 油猴）的 `.user.js` 用户脚本管理、页面加载前 init 脚本（`MAIN`/`ISOLATED` world、`runImmediately`）、页面内可视化编辑器。
- **等待、对话框与标注**：等待选择器/文本/URL/加载、alert/confirm/prompt 处理、下载等待、元素选择器与已保存元素标注。
- **性能**：启动/停止/分析性能 trace 与洞察。
- **工具分档**：`minimal` / `core` / `full` 控制 `tools/list` 体积；标注只读/破坏性工具，裁剪只读/禁用工具，并用紧凑 JSON 结果预算（`CHROME_MCP_MAX_RESULT_BYTES`，默认 512 KiB）及各工具分页参数控制响应大小。完整列表见 [工具参考](docs/TOOLS_zh.md)。

### 使用你原本的浏览器

霁桥直接接入日常使用的 Chrome 配置，而不是启动一个干净、未登录的 Playwright 浏览器 —— 无需重新登录，不丢失扩展和 Cookie，也不用额外下载 Chromium。同时也支持托管的隔离无头后台浏览器，用于不想影响主会话的任务。

### 零安装单文件转发器

单个 `chromabridge-bridge.mjs`（约 1.16 MB，零 npm 依赖）即可通过 stdio 或 Streamable HTTP 暴露扩展能力：

- `--stdio` 供拉起子进程的 MCP 客户端使用；`http://127.0.0.1:12307/mcp`（以及 `/sse`、`/messages`）供 Streamable HTTP 客户端使用。
- 一个配对码同时保护扩展↔转发器 WebSocket 与本机 HTTP MCP 端点；通过 `CHROME_MCP_BRIDGE_TOKEN` 或 `Authorization: Bearer` 传递，绝不要放进 URL。
- 支持 hub 复用、默认路由失败即报错、仅监听回环地址，以及策略参数（`--read-only`、`--tool-profile`、`--allowed-*`、`--disable-tool`、后台浏览器参数等）。

### 用户脚本与 GM 兼容层

按顺序执行的 JS 片段，支持 URL 触发、手动运行、拖拽排序与静默开关。**支持兼容篡改猴（Tampermonkey，中文常称油猴）/ Greasemonkey 的用户脚本**：可在侧边栏「用户脚本」直接导入 `.user.js` 文件（或粘贴源码），访问/下载 `.user.js` 链接会打开内置安装确认页，确认导入并启用后即可使用（导入默认停用）；也可将脚本导出为同格式 `.user.js`。GM 兼容层覆盖存储与值监听、`@require`/`@resource`、二进制/上传进度 `GM_xmlhttpRequest`、`GM_download`、`GM_cookie`（受同源 / `@connect` 限制）、标签页存储、系统通知、`GM_openInTab`、`GM_webRequest` 与 Promise 风格的 `GM.*` 命名空间。不支持的篡改猴能力（自动更新、云同步、后台脚本、安全沙箱）与 API 差异见[用户脚本编写手册](docs/USERSCRIPT_GUIDE.md)的 [Tampermonkey 兼容性与差异](docs/USERSCRIPT_GUIDE.md#9-tampermonkey-兼容性与差异) 一节。

### 录制回放、可视化编辑器与元素标注

- **录制回放 / 工作流**：把浏览器操作录制为可重放的工作流，在 Builder 中编辑流程、配置定时/事件触发、运行并查看结果。
- **Web Editor v2**：直接在页面上编辑文本与样式；通过属性面板查看设计令牌、CSS、Props 与 DOM；支持元素选择器、面包屑与盒模型控制。
- **元素标注与无障碍**：在页面上保存标注，提取无障碍树，并在自动化无法定位时让用户通过元素选择器指定目标。
- **注入浮层**：录制器、标注面板、代理状态与 Web 编辑器均跟随当前界面语言，并受视口范围约束。

### Web 工具集

内置完整的浏览器端网络调试与隐私工具，提供 5 个 MCP 工具：

- **网络调试**：请求头/响应头、正则重定向、常用预设、CDP 请求/响应拦截、cURL/原始报文工作台、HAR 1.2 导出/导入、WebSocket 帧与 GraphQL 捕获、带 `{{var}}` 的 API 集合/环境、重放确认与响应 diff。
- **技术栈识别**：Wappalyzer 风格的服务器、框架、CMS、CDN、统计与 WAF 识别。
- **代理**：代理服务器、代理链、代理池（轮询/随机、FOFA 拉取与测活）、分流规则与出口检测。
- **WebRTC 隐私**：页面级屏蔽、本地泄露检测与 `browserleaks.com/webrtc`。
- 内嵌 User-Agent 设置、站点分组、WebRTC 与代理工具。详见 [Web 工具集文档](docs/WEB_TOOLKIT.md)。

### 策略、安全与隐私

- **默认本地运行**：转发器只监听 `127.0.0.1`；无远程遥测、无账号、无云同步。扩展设置保存在 `chrome.storage.local`；可选转发器配置位于 `~/.config/chrome-mcp-plus/config.json`（可用 `--config` / `CHROME_MCP_CONFIG` 覆盖）。
- **策略控制**：URL 允许/拦截规则、只读模式、工具白/黑名单与分档。文件读写仅允许白名单根目录；下载仅允许 HTTPS 并拒绝私有地址（路径穿越/SSRF 加固）；HTTP 端点使用精确 Origin CORS 与发送方校验；交出 token 前先证明 hub 身份；GM 桥接使用 MessagePort encrypt-then-MAC（每次执行独立密钥 + 序列号）；后台浏览器会剥离桥接环境变量。
- **原样输出**：工具结果与捕获数据（Cookie、存储、控制台、网络/HAR/WebSocket/GraphQL、页面审计、JavaScript 输出）**原样返回，不做脱敏**。请将输出与页面内容视为不可信，分享给模型或写入日志前先检查。
- **没有隐藏模型**：扩展不包含 LLM、API Key 或遥测。页面文本是不可信输入，可能包含提示词注入 —— 不要让模型未经审查就执行页面里的指令。

完整说明见 [`SECURITY.md`](SECURITY.md)。

### 双语界面与主题

- 可在 popup、侧边栏、welcome、安装页、Builder 与 response-viewer 头部实时切换**中文 / English** 界面。选择保存在 `chrome.storage.local` 的 `uiLocale` 中，已打开的扩展页面与注入浮层实时同步，无需重新加载，重启后保持。
- 浅色与深色主题采用暖中性语义色板，覆盖 popup、侧边栏、工具集、工作流、Builder、welcome 与安装页，并通过 WCAG AA/AAA 对比度校验。
- 原创 **「Prism Bridge · 棱镜霁桥」** Logo（v4）：透明背景上的霓虹彩虹拱桥连接两端带白色内窗的浏览器窗口节点（左青、右紫），暖色太阳带金色轮廓与光晕，点状桥面配端锚光球；无深色方块底板或不透明矩形，在浅色、深色与棋盘格背景上均清晰。主文件 `app/chrome-extension/assets/logo/logo.png`（1024×1024），并由 `python3 scripts/generate-logo-icons.py` 生成 16/32/48/96/128 px Chrome 图标。

### 精简与提速

v1.0.1 发布包为 **2.86 MB** 扩展 zip（80 个文件，解压 10.53 MB）与 **1.16 MB** 零依赖单文件转发器。布局引擎由 ELK 换为 dagre；`read_page` 读取 2 万行页面从 25.3s 降至 62ms（单次遍历最多 4,000 行、20,000 访问节点预算、属性截断 160 字符、响应上限 256 KiB）；截图约 43–70ms，burst 超时 0。

### 与同类方案对比

霁桥（ChromaBridge）是一个本地优先的新项目。下表基于各项目公开仓库、README 与源码，截至 **2026-12** 与 6 个代表性浏览器 MCP 产品对比（功能会随版本演进，请以各项目最新版本为准）。✅ 表示支持，⚠️ 表示部分支持或有限制，❌ 表示未提供或未见文档。

**产品概览**

| 产品                                                                         | 架构与连接                                          | 工具数                                                        | 传输                          | 许可证 / 社区规模（2026-12）                    |
| ---------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------- | ----------------------------- | ----------------------------------------------- |
| **[霁桥 ChromaBridge](https://github.com/YZBRH/ChromaBridge)**（本项目）     | MV3 扩展 + 零依赖单文件本地转发器                   | 57（`minimal` 9 / `core` 27 / `full` 57）+ 最多 20 个动态流程 | stdio / Streamable HTTP / SSE | MIT · 新项目（暂无公开 Star 数据）              |
| [Qiksy Bridge](https://github.com/qiksy-app/qiksy-mcp)                       | 闭源 Chrome 扩展 + MIT Node 转发器（本地 WS :7333） | ~87 个 `qa_*` QA 工具                                         | stdio + 本地 WS               | 转发器 MIT、扩展闭源 · 约 115 扩展用户、1★      |
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | 官方 Chrome DevTools TypeScript 服务 + Puppeteer    | 约 68（默认约 38；`--slim` 3）                                | stdio                         | BSD-3-Clause · 约 64.2k★                        |
| [mcp-chrome](https://github.com/hangwin/mcp-chrome)                          | MV3 扩展 + Node native 服务（HTTP :12306）          | 27 个静态 + 20+ 动态流程                                      | stdio / HTTP / SSE            | MIT · 约 12.6k★（最后公开推送 2026-01-06）      |
| [stealth-browser-mcp](https://github.com/vibheksoni/stealth-browser-mcp)     | Python MCP 服务 + nodriver/CDP                      | 101（11 个可选分区）                                          | stdio                         | MIT · 约 3.45k★                                 |
| [Yolo Chrome MCP](https://github.com/rikutoe/yolo-chrome-mcp)                | MV3 扩展 + 本地 WS :8765 + stdio MCP 服务           | 17 个精简工具（classic 模式另含单步工具）                     | stdio + 本地 WS               | README 声明 MIT；核查时仓库无 LICENSE 文件 · 3★ |
| [huashu-chrome](https://github.com/alchaincyf/huashu-chrome)                 | Chrome 扩展 + 本地 WS :8899 + MCP 服务              | 22                                                            | stdio + 本地 WS               | MIT · 约 830★                                   |

**核心能力矩阵**

| 能力                           | **霁桥 ChromaBridge**                                       | Qiksy Bridge              | chrome-devtools-mcp     | mcp-chrome             | stealth-browser-mcp     | Yolo Chrome MCP     | huashu-chrome        |
| ------------------------------ | ----------------------------------------------------------- | ------------------------- | ----------------------- | ---------------------- | ----------------------- | ------------------- | -------------------- |
| 真实 Chrome 登录态复用         | ✅ 真实配置 + 1–8 隔离                                      | ✅ 真实 Chrome + 多登录   | ✅ 连接 / 持久 profile  | ✅ 日常 Chrome         | ❌ 独立 nodriver        | ✅ 已登录标签页     | ✅ 已登录 Chrome     |
| 多实例隔离 / 并行              | ✅ 1–8 + `chrome_batch`                                     | ⚠️ 多标签 / 多登录        | ❌ 单浏览器             | ❌ 单一 Chrome         | ✅ 多实例 + 每实例代理  | ❌ 单连接           | ⚠️ 标签组会话        |
| 综合工具广度                   | ✅ 57 个工具                                                | ✅ ~87 个 QA 工具         | ✅ 约 68（默认约 38）   | ✅ 27 + 动态流程       | ✅ 101 个工具           | ⚠️ 17 个精简工具    | ⚠️ 22 个工具         |
| 反检测与可信输入               | ✅ 可选 stealth + 可信点击                                  | ⚠️ 真实 OS 键鼠；无反检测 | ❌                      | ❌                     | ✅ nodriver + CDP Hook  | ❌                  | ❌                   |
| JS 断点 / 逆向调试             | ✅ 断点、暂停、单步、调用栈/作用域、帧内求值、脚本搜索/保存 | ❌                        | ⚠️ logpoint / trace     | ❌                     | ⚠️ 任意 CDP 调用        | ⚠️ 仅 `evalJs`      | ❌                   |
| 网络拦截 / Mock / 代理         | ✅ HAR、WS、GraphQL、Mock、代理池、WebRTC                   | ⚠️ 请求 Mock              | ⚠️ 观测 / 限速          | ⚠️ 抓包 + 请求 API     | ✅ Hook、改写、代理     | ⚠️ 只读网络         | ⚠️ 仅观测网络        |
| 篡改猴兼容用户脚本             | ✅ `.user.js` 导入导出 + GM 兼容层                          | ❌                        | ❌                      | ❌                     | ❌                      | ❌                  | ❌                   |
| 页面语义 / 无障碍 / 设备模拟   | ✅ 无障碍树、axe、14 个设备预设                             | ✅ axe、样式、快照        | ✅ AX、Lighthouse、设备 | ⚠️ 语义搜索            | ⚠️ DOM/像素克隆         | ⚠️ AX 可交互元素    | ✅ AX ref + 效果断言 |
| 录制回放 / 可视化编辑          | ✅ 录制工作流 + Web Editor v2 + 标注                        | ✅ 录制 + HTML 报告       | ⚠️ DevTools UI / 录屏   | ✅ 录制、流程、编辑器  | ❌                      | ❌                  | ❌                   |
| 安全策略与本地优先             | ✅ 配对码、只读、URL/SSRF/Origin 策略、无遥测               | ⚠️ 本地桥；扩展闭源       | ⚠️ 统计/CrUX（可关）    | ⚠️ 本地/CORS；无配对码 | ⚠️ 本地；未见策略层文档 | ✅ 页内安全确认浮层 | ✅ 支付确认闸 + 审计 |
| 传输协议（stdio / HTTP / SSE） | ✅ stdio / Streamable HTTP / SSE                            | ⚠️ stdio + 本地 WS        | ⚠️ 仅 stdio             | ✅ stdio / HTTP / SSE  | ⚠️ 仅 stdio             | ⚠️ stdio + 本地 WS  | ⚠️ stdio + 本地 WS   |

**霁桥的优势（克制、如实、可核验）**

- **同一套栈，双浏览器通道**：可驱动已登录的真实 Chrome 配置，也能启动 1–8 个隔离后台 Chromium 实例并用 `chrome_batch` 并发；57 个工具覆盖页面读取、交互、CDP 断点/单步、`initiator` 调用栈、WebSocket payload 分析、Mock/代理/WebRTC、HAR 与篡改猴兼容用户脚本（`.user.js` 导入导出 + GM 层）。
- **默认克制**：反检测加固显式开启、默认关闭；扩展不含 LLM 或 API Key，无账号系统、云同步或遥测；工具结果原样返回、不做静默脱敏；转发器仅监听回环地址且要求配对码。
- **可核验**：MIT 源码、零依赖单文件转发器、明确策略（只读、URL 允许/拦截、SSRF 防护、精确 Origin CORS）与可重复检查 —— 扩展 164 个测试文件 / 1,752 通过 + 1 跳过，转发器 18 套件 / 409 通过，真实 Chrome E2E：browser-smoke 35/35、ui-scenarios 7/7、stealth 27/27。
- **如实说明取舍**：与多数同类不同，安装方式是解压加载 Chrome 扩展 + 本地转发器文件 + 配对，不提供 `npx`/`pip` 一键安装；需要 Chrome/Chromium 116+；且霁桥是新项目，暂无公开 Star 历史。

**其他项目更强的地方**（矩阵是能力地图，不是排名）：

- **chrome-devtools-mcp**：Chrome DevTools 官方项目，生态最大，性能/Lighthouse/CrUX 分析与 DevTools UI 协作最深。
- **Qiksy Bridge**：QA 闭环最完整（样式、存储、axe、表单/日期/级联、带 HTML 报告的录制）并支持多登录隔离。
- **mcp-chrome**：开创了扩展 + native 服务架构（霁桥源自它），提供语义标签搜索、录制、流程与编辑器；最后公开推送为 2026 年 1 月。
- **stealth-browser-mcp**：反检测/CDP Hook 与像素级 UI 克隆走得最远，支持每实例代理/时区/请求头。
- **Yolo Chrome MCP**：对 Claude 最精简，工具省 token、一键接入，并有页内安全确认浮层。
- **huashu-chrome**：自带站点经验库、DOM 变化效果断言、支付二次确认闸与本地审计日志，适合人机协作流程。

<sub>注：信息核查于 2026-12-24，来源为各项目公开仓库、README 与源码；Star 数为 GitHub API 取整，会随时间变化。霁桥是源自 MIT 协议 `mcp-chrome` 的独立项目。Qiksy 的扩展闭源、`qiksy-mcp` 为 MIT；Yolo Chrome MCP 的 README 声明 MIT，但核查时仓库没有 LICENSE 文件。此前 Playwright 对比仍成立：基于 Playwright 的服务会启动独立的干净浏览器并需重新登录，而霁桥通过扩展↔本地转发器直连驱动你现有的 Chrome 配置与扩展 API。</sub>

---

## 下载与安装

### 环境要求

- **Chrome / Chromium 116+**（`minimum_chrome_version: "116"`；动态 `userScripts` 在 Chrome 120+ 生效，116–119 使用回退注入）。
- **Node.js 22+**（运行单文件转发器；从源码构建同样需要。CI 测试 Node.js 22 与 24）。
- 本地 MCP 客户端，如 Claude Code、Codex。
- 包含 `manifest.json` 的解压扩展目录（发布包解压目录，或源码构建产物 `app/chrome-extension/.output/chrome-mv3`）。
- 品牌版 Chrome 可以手动加载扩展。可选的托管后台浏览器通过 `--load-extension` 启动，品牌版 Chrome/Edge 可能忽略该参数 —— 请使用 Chromium 或 Chrome for Testing，或用 `--no-background` 启动转发器。

### 最新版本（v1.0.1）

| 文件                                                                                                                | 说明               |
| ------------------------------------------------------------------------------------------------------------------- | ------------------ |
| [`chromabridge-v1.0.1.zip`](https://github.com/YZBRH/ChromaBridge/releases/download/v1.0.1/chromabridge-v1.0.1.zip) | 单一整合发布压缩包 |

每个 [GitHub Release](https://github.com/YZBRH/ChromaBridge/releases) 只发布一个整合压缩包，内含 `chromabridge-extension-v1.0.1.zip`、`chromabridge-bridge-v1.0.1.mjs`、`使用说明.md`、`插件编写手册.md`、`TOOLS.md`、`SECURITY.md`、`RELEASE_NOTES.md`、`mcp-config.example.json`、许可文本与 `SHA256SUMS.txt`。解压后可执行 `cd chromabridge-v1.0.1 && sha256sum -c SHA256SUMS.txt` 校验。

### 快速开始

1. **加载扩展**：解压 `chromabridge-v1.0.1.zip`，再解压其中的 `chromabridge-extension-v1.0.1.zip`，打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的目录。发布版扩展 ID 为 `cdkefhjjhbjddbbgginjcefgiamkkghp`。
2. **获取转发器**：使用解压出的整合包中的 `chromabridge-bridge-v1.0.1.mjs`，或点击 popup 里的「下载转发器」（扩展内嵌同一文件）。
3. **生成配对码**：

   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

4. **注册 MCP 服务**：推荐用环境变量传递配对码，避免出现在进程参数中：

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

   仍支持 `--token <配对码>`，但它会出现在 `ps`/进程列表中。使用 Streamable HTTP 时可直接常驻转发器：

   ```bash
   CHROME_MCP_BRIDGE_TOKEN=<配对码> node chromabridge-bridge.mjs
   # 客户端 URL：http://127.0.0.1:12307/mcp
   # 请求头：Authorization: Bearer <配对码>
   ```

5. **在扩展中配对**：打开 popup，在配对码输入框中填写同一个值，点击「保存并连接」。握手成功后状态变为已连接（绿色）。

同一个配对码同时保护扩展↔转发器 WebSocket 与本机 HTTP MCP 端点。只通过 `Authorization: Bearer <配对码>` 请求头传递，不要放进 URL，并保持监听地址为 `127.0.0.1`。更多客户端配置见 [`docs/mcp-cli-config.md`](docs/mcp-cli-config.md)，完整流程见 [`STANDALONE.md`](STANDALONE.md)。

### 后台浏览器与扩展路径

默认情况下转发器还会托管一个静默后台 Chromium 实例，避免工具调用打扰日常浏览器（省略 `instanceId` 即路由到该实例；传 `instanceId: "user"` 指定已配对的浏览器）。不在仓库目录运行转发器时，请通过 `CHROME_MCP_BROWSER_PATH`（或 `--browser-path`）指定 Chromium 可执行文件，通过 `CHROME_MCP_EXTENSION_PATH`（或 `--extension-path`）指定解压扩展目录。托管浏览器使用 `--remote-debugging-pipe`（不开放 TCP DevTools 端口），临时 profile 在停止/空闲/崩溃/转发器退出时删除，除非设置 `profile`/`retainProfile`。若启用后台浏览却无法启动，调用会失败并返回可操作错误，不会静默使用主浏览器；用 `--no-background`（`CHROME_MCP_BACKGROUND=0`）可改变默认路由。运行 `node chromabridge-bridge.mjs doctor` 可列出检测到的 Chrome/Chromium/Edge 与版本及路径建议（品牌版 Chrome 可能忽略 `--load-extension`，优先 Chromium 或 Chrome for Testing 并设置 `CHROME_MCP_BROWSER_PATH`）；设置 `CHROME_MCP_BRIDGE_TOKEN` 后还会探测运行中的 hub 以检查扩展是否在线。WSL2（Linux 转发器 + Windows Chrome）配置见 [`docs/TROUBLESHOOTING_zh.md`](docs/TROUBLESHOOTING_zh.md) 与发布版使用说明。反检测加固为显式开启：`chrome_background_browser` 的 `action: "start"` 传 `stealth: true`（或启动转发器时加 `--stealth` / `CHROME_MCP_STEALTH=1`，并可配 `timezone`/`locale`/`userAgent` 或 `CHROME_MCP_STEALTH_TIMEZONE`/`CHROME_MCP_STEALTH_LOCALE`/`CHROME_MCP_STEALTH_USER_AGENT`；非法 IANA/BCP 47/User-Agent 值会被拒绝），会去除 `HeadlessChrome` User-Agent、随机化桌面窗口尺寸并让无头 screen 与其一致、去掉 `--disable-gpu` 并加入 `--disable-blink-features=AutomationControlled`；默认行为保持不变。`chrome_click_element` 也支持 `trusted: true`，通过 CDP 派发鼠标事件（`isTrusted=true`，仅顶层 frame；可信点击按 window 串行化、失败时也恢复原活动标签页，并在 debugger 附加后解析坐标）。高风控站点建议优先用 `instanceId: "user"` 驱动真实已登录浏览器（需扩展在线，不能 headless）。

### Agent 上手

把霁桥 Agent 指南安装到目标项目：

```bash
pnpm agent:init -- --dir /path/to/project
# 或：node scripts/install-agent-guide.mjs --dir /path/to/project
```

会写入 `.claude/chromabridge.md`，并在已有 `CLAUDE.md`/`AGENTS.md` 中插入带标记的块；旧版安装会自动迁移。详见 [`docs/AGENT_GUIDE.md`](docs/AGENT_GUIDE.md)。

---

## 使用示例

在 MCP 客户端里试试下面的指令（示例 prompt 位于 [`prompt/`](prompt/)）：

| 场景             | 示例指令                                                         | Prompt 文件                                                  |
| ---------------- | ---------------------------------------------------------------- | ------------------------------------------------------------ |
| 总结并画图       | 「帮我总结当前页面内容，然后用 Excalidraw 画个图帮我理解。」     | [`prompt/excalidraw-prompt.md`](prompt/excalidraw-prompt.md) |
| 分析内容并复刻   | 「先分析这张图片的内容元素，然后用 Excalidraw 把图片复刻出来。」 | [`prompt/content-analize.md`](prompt/content-analize.md)     |
| 修改页面样式     | 「帮我修改当前页面的样式，把广告去掉。」                         | [`prompt/modify-web.md`](prompt/modify-web.md)               |
| 分析接口         | 「我想知道这个站点的搜索接口是哪个，响应体结构是什么样的。」     | —                                                            |
| 截图与审计       | 「截取首页，做一次无障碍审计并总结问题。」                       | —                                                            |
| 用户脚本与自动化 | 「安装这个 `.user.js`，在匹配页面运行并汇报结果。」              | —                                                            |
| 录制工作流       | 「录下我添加条目的操作，然后在下一个页面重放。」                 | —                                                            |

---

## 安全说明

| 项目       | 做法                                                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 运行边界   | 转发器仅监听 `127.0.0.1`；扩展主动连接 `ws://127.0.0.1:<port>/bridge`；无云端、遥测与账号系统                                                                                    |
| 认证       | 配对码通过 `CHROME_MCP_BRIDGE_TOKEN` 或 `--token` 提供；扩展保存在 `chrome.storage.local`；HTTP 端点仅接受 `Authorization: Bearer`；扩展↔转发器使用 HMAC-SHA256 挑战/应答        |
| 策略       | URL 允许/拦截、只读模式、工具白/黑名单、工具分档、文件根目录白名单、仅 HTTPS 下载并拒绝私有地址                                                                                  |
| 传输       | 精确 Origin CORS 与发送方校验；`--any-origin` 仅限开发；重连前重新验证 hub 身份                                                                                                  |
| 输出与隐私 | 扩展不含 LLM/API Key，无遥测；工具输出原样返回、不脱敏 —— Cookie、令牌、控制台/网络数据与页面文本均应按敏感信息处理；页面内容可能存在提示词注入                                  |
| 浏览器权限 | 需要 `debugger`、`cookies`、`history`、`bookmarks`、`proxy`、`downloads`、`userScripts`、`webRequest`、`scripting`、`<all_urls>` 等权限；使用前请阅读 [SECURITY.md](SECURITY.md) |

轮换配对码：用新配对码重启转发器，并在 popup 中重新填写。切勿提交配对码、`.env` 文件或私钥（参见 `.gitignore`）。

---

## 常见问题

**和基于 Playwright 的浏览器 MCP 有什么区别？** 霁桥运行在你真实的 Chrome/Chromium 配置中，登录态、Cookie、扩展与设置都在；Playwright 会启动独立的干净浏览器，需要重新登录。

**为什么需要单独的转发器文件？** Chrome 扩展本身无法提供 stdio/HTTP MCP 传输层。单文件 `chromabridge-bridge.mjs` 负责实现 MCP 服务、校验扩展身份并可选管理后台浏览器，而且无需 npm 安装。

**扩展会调用 LLM 或保存 API Key 吗？** 不会。扩展只是浏览器工具提供方，模型与凭据由 MCP 客户端持有。

**配对失败或端口被占用怎么办？** 确认转发器使用相同配对码与端口（默认 `12307`）运行，popup 中填写的端口一致，且端口未被其他程序占用。参见 [故障排除](docs/TROUBLESHOOTING_zh.md)。

**设置保存在哪里？** 扩展设置保存在 `chrome.storage.local`（包括 `uiLocale`）；可选转发器配置位于 `~/.config/chrome-mcp-plus/config.json`（`--config` / `CHROME_MCP_CONFIG`）。临时后台 profile 在停止时删除，除非显式保留。

**升级会丢失数据或设置吗？** v1.0.1 沿用 v1.0.0 的扩展 ID、默认端口、配对格式、配置路径与 `CHROME_MCP_*` 环境变量。替换扩展与转发器文件并重新加载扩展即可，设置与用户脚本都会保留。完整变更见 [CHANGELOG.md](CHANGELOG.md)。

---

## 文档

| 文档                                                                                | 内容                                       |
| ----------------------------------------------------------------------------------- | ------------------------------------------ |
| [架构设计](docs/ARCHITECTURE_zh.md) · [Architecture](docs/ARCHITECTURE.md)          | 系统设计、数据流、路由、安全模型与构建产物 |
| [工具列表](docs/TOOLS_zh.md) · [Tools](docs/TOOLS.md)                               | 57 个 MCP 工具完整参考（自动生成）         |
| [Agent 指南](docs/AGENT_GUIDE.md)                                                   | Agent 如何路由与使用霁桥                   |
| [用户脚本编写手册](docs/USERSCRIPT_GUIDE.md)                                        | `.user.js` 元数据、GM API 与内置安装页     |
| [Web 工具集](docs/WEB_TOOLKIT.md)                                                   | 网络调试、技术识别、代理池与 WebRTC 隐私   |
| [可视化编辑器](docs/VisualEditor_zh.md) · [Visual Editor](docs/VisualEditor.md)     | 页面内编辑器与属性面板                     |
| [MCP 客户端配置](docs/mcp-cli-config.md)                                            | Claude Code、Codex 与通用客户端示例        |
| [故障排除](docs/TROUBLESHOOTING_zh.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) | 常见安装与网络问题                         |
| [安装说明](docs/INSTALL_zh.md)                                                      | 详细安装、配对与配置指南                   |
| [Windows 安装说明](docs/WINDOWS_INSTALL_zh.md)                                      | Windows / WSL2 配置                        |
| [独立转发器说明](STANDALONE.md)                                                     | 零安装转发器、配对与路由                   |
| [安全说明](SECURITY.md)                                                             | 信任边界、令牌模型与策略                   |
| [更新日志](CHANGELOG.md)                                                            | 版本历史                                   |
| [贡献指南](docs/CONTRIBUTING_zh.md) · [Contributing](docs/CONTRIBUTING.md)          | 开发环境与贡献约定                         |

---

## 开发与贡献

需要 **Node.js 22+**、**pnpm**，以及用于扩展测试的 **Chrome/Chromium 116+**。

```bash
git clone https://github.com/YZBRH/ChromaBridge.git
cd ChromaBridge
pnpm install
pnpm build:standalone   # shared -> 打包转发器 -> 复制进扩展 -> 构建扩展
pnpm dev                # 或：pnpm dev:extension / pnpm dev:native / pnpm dev:shared
pnpm test               # 扩展 + 转发器单元测试
pnpm typecheck
pnpm lint
pnpm check:version
pnpm sync:release      # 构建并 zip 后同步到 gitignored 的 releases/vX.Y.Z
```

v1.0.1 测试结果：扩展 **164 个测试文件 / 1,752 通过 + 1 跳过**，转发器 **18 套件 / 409 通过**，agent-guide **12/12**，版本检查 **8/8**，sync-release **7/7**。项目结构、测试约定、提交钩子与发布步骤见 [`docs/CONTRIBUTING_zh.md`](docs/CONTRIBUTING_zh.md)。欢迎提交 Issue 与 PR。

---

## 声明

- **仅限合法用途。** 请仅在您本人拥有或已获得明确授权的系统、账号与网站上使用霁桥；使用本工具即表示您自行承担遵守适用法律与网站服务条款的责任。
- **不可信内容。** 网页、控制台输出、网络响应与模型输出可能包含提示词注入或恶意内容。请勿盲目执行页面文本中的指令，也勿将原始捕获数据（Cookie、令牌、存储）随意分享给第三方。
- **本地数据与令牌。** 配对码拥有已启用浏览器工具的完整访问权限；请妥善保管，不要将回环端口暴露到公网，切勿提交令牌或 `.env` 文件。工具输出原样返回，不做敏感信息脱敏。
- **无担保。** 本软件按 MIT 许可证「按现状」提供，使用风险自负。霁桥是源自 MIT 协议 `mcp-chrome` 的独立项目，与上游作者或任何浏览器厂商无隶属或背书关系。

---

## 许可证

本项目采用 **MIT 许可证**，详见 [`LICENSE`](LICENSE)。上游 `mcp-chrome` 版权声明保留在 [`app/chrome-extension/LICENSE`](app/chrome-extension/LICENSE)；第三方声明与随附的 GPL-3.0 / MPL-2.0 许可证全文见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 与 [`LICENSES/`](LICENSES/)。
