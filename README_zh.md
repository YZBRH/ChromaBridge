> **独立项目**：霁桥（ChromaBridge）作为独立项目维护（源自 MIT 协议的 mcp-chrome，版权与许可声明保留在 [LICENSE](LICENSE)）。已移除 native messaging 宿主与 `npm i -g mcp-chrome-bridge`，改为零安装单文件转发器 + 默认静默执行；插件本身不含 AI/LLM 功能，模型由 MCP 客户端提供。安装方式见 [STANDALONE.md](STANDALONE.md)。

# 霁桥 ChromaBridge 🚀

[![许可证: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8+-blue.svg)](https://www.typescriptlang.org/)
[![Chrome 扩展](https://img.shields.io/badge/Chrome-Extension-green.svg)](https://developer.chrome.com/docs/extensions/)

> 🌟 **让chrome浏览器变成你的智能助手** - 让AI接管你的浏览器，将您的浏览器转变为强大的 AI 控制自动化工具。

**📖 文档**: [English](README.md) | [中文](README_zh.md)

> 项目仍处于早期阶段，正在紧锣密鼓开发中，后续将有更多新功能，以及稳定性等的提升，如遇bug，请轻喷

---

## 🎯 什么是霁桥？

霁桥（ChromaBridge）是一个基于chrome插件的 **模型上下文协议 (MCP) 服务器**，它将您的 Chrome 浏览器功能暴露给 Claude 等 AI 助手，实现复杂的浏览器自动化与内容分析。与传统的浏览器自动化工具（如playwright）不同，**霁桥**直接使用您日常使用的chrome浏览器，基于现有的用户习惯和配置、登录态，让各种大模型或者各种chatbot都可以接管你的浏览器，真正成为你的日常助手

## ✨ 船新的功能(2025/12/30)

- **让Claude Code/Codex也能使用的可视化编辑器**, 更多详情请看: [VisualEditor](docs/VisualEditor_zh.md)

## ✨ 核心特性

- 😁 **chatbot/模型无关**：让任意你喜欢的llm或chatbot客户端或agent来自动化操作你的浏览器
- ⭐️ **使用你原本的浏览器**：无缝集成用户本身的浏览器环境（你的配置、登录态等）
- 💻 **完全本地运行**：纯本地运行的mcp server，保证用户隐私
- 🚄 **Streamable http**：Streamable http的连接方式
- 🏎 **跨标签页** 跨标签页的上下文
- 🧩 **用户脚本**：按顺序执行的 JS 片段，支持 URL 触发、手动运行、拖拽排序、静默开关，内置 CSDN 去广告/免登录与复制限制解除脚本；支持导入/导出 Tampermonkey 兼容的 `.user.js` 文件，并提供完整的 GM 兼容层（存储与值监听、`@require`/`@resource`、`GM_xmlhttpRequest` 二进制/上传进度、`GM_download`、`GM_cookie`、标签页存储、系统通知、`GM_openInTab`、`GM_webRequest`、`GM.*` Promise 命名空间等）。访问 `.user.js` 链接会打开内置安装页。编写方法见 [用户脚本编写手册](docs/USERSCRIPT_GUIDE.md)
- 🌐 **52 种工具**：支持截图、网络监控（HAR/WebSocket/GraphQL）与 Mock、交互操作、无障碍/DOM 审计（快照与 diff）、14 个设备预设、存储查看、书签管理、浏览历史、多实例路由与批量编排、最多 8 个独立隔离后台浏览器（默认临时 profile，停止即删除；可显式保留）等
- 🛠 **Web 工具集**：网络调试（请求头/响应头与正则重定向、常用预设、CDP 请求/响应拦截、cURL/原始报文发包工作台、HAR 1.2 导出/导入、WebSocket 帧/GraphQL 捕获、API 集合/环境与 `{{var}}`、重放确认与响应 diff，以及内嵌 UA 设置与共享站点分组）、Wappalyzer 风格技术栈展示、Proxifier 风格代理服务器/分流规则/代理池（轮询、随机、FOFA 拉取与测活）、WebRTC 隐私（页面级屏蔽、本地泄露检测、browserleaks.com/webrtc）；对应 5 个 MCP 工具。详见 [Web 工具集文档](docs/WEB_TOOLKIT.md)
- 🔒 **策略与原样输出**：URL 允许/拦截规则、只读模式、工具白/黑名单；工具结果与捕获数据（Cookie、存储、控制台、网络/HAR/WebSocket/GraphQL、页面审计、JavaScript 输出）原样返回，不做脱敏。桥接文件读写限制在白名单根目录内，下载仅允许 https 并拒绝私有地址（路径穿越/SSRF 加固），CORS 精确匹配 Origin、校验发送方、交出 token 前先证明 hub 身份，GM 桥接使用 MessagePort encrypt-then-MAC（每执行独立密钥 + 序列号），并从后台浏览器剥离桥接环境变量
- 🎯 **可操作性等待**：点击/填充会等待元素可见、稳定、可用且可命中，失败返回结构化原因
- 🧭 **工具分档**：`minimal` / `core` / `full` 控制 `tools/list` 体积；注解标明只读/破坏性工具。只读/禁用工具与非 `full` 的动态流程工具会从 `tools/list` 裁剪，结果受紧凑 JSON 预算（`CHROME_MCP_MAX_RESULT_BYTES`，默认 512 KiB）与各工具分页参数约束
- 🎨 **主题与 Logo**：深色主题重设计，采用暖中性语义色板并校验 WCAG AA/AAA 对比度，覆盖 popup、侧边栏、工具集、工作流、builder、welcome 与安装页；边角修复（popup 原生全幅画框，移除内圆角轮廓与 inset 描边环；统一圆角令牌，修复双重边框、teleported 深色对话框、焦点环裁剪与滚动条角落，覆盖 popup/sidepanel/toolkit/builder/welcome/install）；全新原创「Prism Span · 棱镜虹桥」Logo 替换上游猫头鹰——白色单跨拱桥被两道径向切口分为三段棱镜，上方升起太阳，配青绿→紫罗兰渐变圆角方块（`#0D9C90` 锚点）、日出辉光与玻璃高光/内描边；提供渐变 `logo-mark.svg` 与 `currentColor` 单色加粗 `logo-mono.svg`，Chrome 直接渲染 16/32/48/96/128 px PNG（整数像素透明内边距、透明圆角、alpha=0 处 RGB 清零、无光晕/杂边），重新生成预览与边缘检查图（`scripts/generate-logo-icons.py`），并在 popup/安装页头部加入小号品牌图标
- ⚡ **精简与提速**：当前发布 zip 2.77 MB（2,773,424 B；解包 77 个文件 / 10.22 MB），零依赖单文件转发器 1.14 MB；ELK 改为 dagre；`read_page` 读取 2 万行页面 25.3s → 62ms（单次遍历最多返回 4,000 行，访问节点工作预算 20,000，属性截断 160 字符，响应上限 256 KiB），截图约 43–70ms、burst 超时 0。当前版本：[v1.0.0](releases/v1.0.0/RELEASE_NOTES.md)（正式更名为霁桥 / ChromaBridge，包与产物统一为 `chromabridge-*` 并保留 CLI 兼容别名；界面支持 `uiLocale` 中文 / English 运行时切换；全新 Prism Span v3 Logo 与图标；52 个工具与 minimal / core / full 分档、零安装单文件转发器、用户脚本与 GM 兼容层、录放、Web 工具集 / WebRTC / 代理池；工具结果原样返回不做脱敏；扩展 152 文件 / 1,646 通过 + 1 跳过，转发器 15 suites / 362 通过，agent-guide 12/12）
- 🧪 **文档与安全模型**：[工具参考](docs/TOOLS.md)、[SECURITY.md](SECURITY.md)、[CHANGELOG.md](CHANGELOG.md)

## 🆚 与同类项目对比

| 对比维度           | 基于Playwright的MCP Server                                          | 基于Chrome插件的MCP Server                                    |
| ------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| **资源占用**       | ❌ 需启动独立浏览器进程，需要安装Playwright依赖，下载浏览器二进制等 | ✅ 无需启动独立的浏览器进程，直接利用用户已打开的Chrome浏览器 |
| **用户会话复用**   | ❌ 需重新登录                                                       | ✅ 自动使用已登录状态                                         |
| **浏览器环境保持** | ❌ 干净环境缺少用户设置                                             | ✅ 完整保留用户环境                                           |
| **API访问权限**    | ⚠️ 受限于Playwright API                                             | ✅ Chrome原生API全访问                                        |
| **启动速度**       | ❌ 需启动浏览器进程                                                 | ✅ 只需激活插件                                               |
| **响应速度**       | 50-200ms进程间通信                                                  | ✅ 更快                                                       |

## 🚀 快速开始

本项目已移除全局安装的 `mcp-chrome-bridge` 与原生消息宿主。只需安装 Chrome 扩展和单文件转发器，并用配对码把两者配对。

### 环境要求

- **Chrome/Chromium 116+**（清单声明 `minimum_chrome_version: "116"`；动态 `userScripts` API 在 Chrome 120+ 生效，116–119 使用回退注入）。
- **运行单文件转发器需要 Node.js 22+**（转发器启动时强制检查）。从源码构建或开发同样需要 **Node.js 22+**（根 `engines`；CI 测试 Node.js 22 与 24）。
- **包含 `manifest.json` 的解压扩展目录** — `releases/` 压缩包解压后的目录，或源码构建产物 `app/chrome-extension/.output/chrome-mv3`。
- 本地 MCP 客户端，如 Claude Code、Codex。
- 品牌版 Chrome 可以手动加载扩展；但可选的托管后台浏览器通过 `--load-extension` 启动，品牌版 Chrome/Edge 可能忽略该参数。后台浏览器请使用 Chromium 或 Chrome for Testing，或者用 `--no-background` 启动转发器。

1. **加载扩展**

   解压 [`releases/`](releases/) 中的安装包，在 `chrome://extensions` 开启开发者模式，点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的目录。扩展 ID 为 `cdkefhjjhbjddbbgginjcefgiamkkghp`（源码构建输出在 `app/chrome-extension/.output/chrome-mv3`；若使用自定义 `CHROME_EXTENSION_KEY`，请用 `--allow-origin <扩展ID>` 启动转发器，本地开发也可临时使用 `--any-origin`）。

2. **获取转发器**

   使用 [`releases/`](releases/) 中的 `chromabridge-bridge-v1.0.0.mjs`（见 [`releases/v1.0.0/`](releases/v1.0.0/)）；也可以点击 popup 里的「下载转发器」（扩展内置了同一文件）。

3. **生成配对码**

   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

4. **注册 MCP 服务**

   推荐用环境变量传 token（不会出现在进程参数里）：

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

   仍支持 `--token <配对码>` 作为备选，但它会出现在 `ps`/进程列表里，优先使用环境变量。

   也可以手动常驻转发器并使用 Streamable HTTP：

   ```bash
   CHROME_MCP_BRIDGE_TOKEN=<配对码> node chromabridge-bridge.mjs
   # 客户端 URL：http://127.0.0.1:12307/mcp
   # 请求头：Authorization: Bearer <配对码>
   ```

5. **在扩展中配对**

   打开 popup，在「配对码」中输入同一个值，点击「保存并连接」。状态变为「已连接」即成功。

同一个配对码同时保护扩展与转发器之间的 WebSocket，以及本机 HTTP MCP 端点（`/mcp`、`/sse`、`/messages`）：只通过 `Authorization: Bearer <配对码>` 请求头传递，不要放进 URL。转发器只监听 `127.0.0.1`，不要暴露到局域网。

完整说明见 [STANDALONE.md](STANDALONE.md) 和 [`releases/v1.0.0/使用说明.md`](releases/v1.0.0/使用说明.md)。

### 后台浏览器、扩展路径与默认路由失败即报错

默认情况下转发器还会启动一个静默的托管后台 Chromium 实例，使工具调用不打扰日常浏览器；省略 `instanceId` 时即路由到该实例。启动它需要找到：

- **Chrome/Chromium 可执行文件**：设置 `CHROME_MCP_BROWSER_PATH`（或传 `--browser-path`），否则会探测 Linux、macOS、Windows 常见安装路径。优先使用 Chromium 或 Chrome for Testing。
- **包含 `manifest.json` 的解压扩展目录**：设置 `CHROME_MCP_EXTENSION_PATH`（或传 `--extension-path`）。未显式设置时，转发器依次查找当前工作目录与脚本目录下的 `app/chrome-extension/.output/chrome-mv3`、`extension`，再查找 `~/.config/chrome-mcp-plus/extension`、`~/apps/chrome-mcp-plus`、`~/chrome-mcp-plus`。不在仓库目录运行转发器时，建议显式设置 `CHROME_MCP_EXTENSION_PATH`。

托管后台浏览器通过 `--remote-debugging-pipe` 通信（不开放 TCP DevTools 端口），使用临时 profile，停止、空闲超时、崩溃或转发器退出时会删除，除非设置了 `profile` 或 `retainProfile`。品牌版 Chrome/Edge 可能静默忽略 `--load-extension`，后台浏览器请使用 Chromium 或 Chrome for Testing（手动在品牌版 Chrome 中加载扩展不受影响）。

**默认路由失败即报错：** 后台浏览已启用（默认）时，如果省略 `instanceId` 的调用无法启动或连接后台浏览器——例如扩展路径缺失、品牌版 Chrome 忽略 `--load-extension`、Linux 以 root 运行且未设置 `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`——调用会返回可操作的错误，而不是静默改用已配对的用户浏览器。请显式传 `instanceId: "user"` 指定用户浏览器，或用 `--no-background`（`CHROME_MCP_BACKGROUND=0`）启动转发器；显式禁用后台后，省略路由才会使用已连接的用户/活动浏览器。显式调用 `chrome_background_browser {action: "start"}` 在扩展目录缺失时也会快速失败。

### WSL2：Linux 转发器 + Windows Chrome

当转发器运行在 WSL2、扩展加载在 Windows Chrome 中时：

1. 按上文在 WSL2 中以配对码运行转发器。
2. 在 Windows 11 22H2+ 上启用 WSL2 镜像网络（`%UserProfile%\.wslconfig`）：

   ```ini
   [wsl2]
   networkingMode=mirrored
   ```

   镜像网络让 Windows 与 WSL2 共享 `localhost`，Windows Chrome 可直接连接 WSL2 内的 `ws://127.0.0.1:12307/bridge`（或你的 `--port`）。旧版 Windows 请手动端口转发，或改在 Windows 侧运行转发器。

3. 在 Windows Chrome 中加载解压扩展，并在 popup 中填写相同的配对码与端口。
4. 选择后台浏览器的运行位置：
   - **直接使用 Windows Chrome（无需 Linux 浏览器）：** 工具调用传 `instanceId: "user"`，或用 `--no-background` 启动转发器，让默认路由使用已配对的 Windows 浏览器。
   - **在 WSL2 内使用托管后台浏览器：** 在 Linux 侧安装 Chromium（`sudo apt-get update && sudo apt-get install -y chromium`，或使用发行版对应的 Chromium 包），在 Linux 侧解压扩展，并设置 `CHROME_MCP_BROWSER_PATH=/usr/bin/chromium` 与 `CHROME_MCP_EXTENSION_PATH=/path/to/unpacked-extension`。private 模式为无头模式，不依赖显示环境；regular/有界面模式需要 WSLg 或 X server。

### Agent 上手

用 `pnpm agent:init -- --dir /path/to/project`（或
`node scripts/install-agent-guide.mjs --dir /path/to/project`）把霁桥（ChromaBridge）
的 Agent 指南安装到项目：写入 `.claude/chromabridge.md`，并在已有的
`CLAUDE.md`/`AGENTS.md` 中插入带标记的块（`<!-- chromabridge:begin -->` /
`<!-- chromabridge:end -->`）；`--init` 在缺失时创建 `CLAUDE.md`，
`--no-claude` 只打印块，`--print` 预览指南。更名前的项目会从旧版
`.claude/chrome-mcp-plus.md` 文件与 `<!-- chrome-mcp-plus:begin/end -->` 标记迁移。详见
[docs/AGENT_GUIDE.md](docs/AGENT_GUIDE.md)。

## 🛠️ 可用工具

完整工具列表：[完整工具列表](docs/TOOLS_zh.md)

<details>
<summary><strong>🗂️ 浏览器与实例管理 (8个工具)</strong></summary>

- `get_windows_and_tabs` - 列出所有浏览器窗口和标签页
- `chrome_list_instances` - 列出已连接的 Chrome 实例，并可用 `instanceId` 指定目标
- `chrome_background_browser` - 启动 1-8 个独立隔离后台浏览器，按 id/全部停止，可显式保留 profile
- `chrome_batch` - 在最多 8 个实例上并行执行同一个浏览器工具
- `chrome_navigate` - 导航到 URL、前进/后退或刷新标签页
- `chrome_switch_tab` - 切换当前活动标签页
- `chrome_close_tabs` - 按 id 或 URL 关闭标签页
- `chrome_window` - 创建、调整、移动、聚焦或关闭浏览器窗口

</details>

<details>
<summary><strong>📖 页面读取与脚本 (6个工具)</strong></summary>

- `chrome_read_page` - 以无障碍树读取可见元素并返回可操作 ref
- `chrome_get_web_content` - 获取页面文本或 HTML
- `chrome_get_css_styles` - 查看命中的 CSS 规则与计算样式
- `chrome_page_audit` - axe-core/axe-lite 无障碍审计、iframe 清单、节点字段抽取、DOM 快照与 diff
- `chrome_console` - 以快照或缓冲区模式捕获控制台输出
- `chrome_javascript` - 在标签页执行 JavaScript 并返回结果（超长时截断）

</details>

<details>
<summary><strong>🎯 交互与输入 (8个工具)</strong></summary>

- `chrome_click_element` - 按标签、选择器、ref 或坐标点击；events/native 策略
- `chrome_fill_or_select` - 填充或选择表单元素
- `chrome_fill_form` - 按 ref/标签/fillJson 批量填表，支持 probe、dryRun 与 advance
- `chrome_keyboard` - 发送按键、组合键或文本
- `chrome_hover` - 悬停元素以触发菜单、提示或悬停样式
- `chrome_scroll` - 滚动到指定位置、按增量滚动或将元素滚入视野
- `chrome_upload_file` - 向文件输入框上传本地或已下载文件
- `chrome_request_element_selection` - 自动化无法定位时让用户手动选择元素

</details>

<details>
<summary><strong>📸 截图与媒体 (4个工具)</strong></summary>

- `chrome_screenshot` - 捕获页面或元素，支持设备预设
- `chrome_computer` - 用鼠标/键盘驱动页面并截图
- `chrome_gif_recorder` - 将标签页活动录制为动态 GIF
- `chrome_print_pdf` - 将标签页渲染为 PDF

</details>

<details>
<summary><strong>🌐 网络、代理与隐私 (6个工具)</strong></summary>

- `chrome_network_capture` - 捕获流量，导出/导入 HAR 1.2、WebSocket 帧与 GraphQL
- `chrome_network_request` - 携带浏览器 Cookie 与上下文发送 HTTP 请求
- `chrome_network_mock` - 按标签页 Mock 响应（状态/响应头/正文/中止/延迟）
- `chrome_http_rules` - 管理持久化的请求头与重定向规则
- `chrome_proxy` - 配置代理服务器、链式代理、代理池与分流规则
- `chrome_webrtc` - 配置 WebRTC IP 泄露防护与设备枚举屏蔽

</details>

<details>
<summary><strong>💾 模拟、存储与数据 (7个工具)</strong></summary>

- `chrome_emulate` - 覆盖视口、UA、地理位置、时区、媒体、网络与 CPU
- `chrome_storage` - 查看/编辑 localStorage、sessionStorage 或 IndexedDB
- `chrome_cookies` - 读取、设置、删除或清空 Cookie
- `chrome_history` - 按文本与时间范围搜索浏览历史
- `chrome_bookmark_search` - 按标题与 URL 搜索书签
- `chrome_bookmark_add` - 添加书签
- `chrome_bookmark_delete` - 按 id 或 URL 删除书签

</details>

<details>
<summary><strong>🧰 Web 工具集与用户脚本 (5个工具)</strong></summary>

- `chrome_detect_tech` - 识别页面的服务器、框架、CMS、CDN、统计与 WAF
- `chrome_user_agent` - 全局或按站点管理持久化 UA 覆盖
- `chrome_user_scripts` - 管理用户脚本（列表、保存、运行、导入、导出）
- `chrome_init_script` - 注册页面加载前执行的脚本
- `chrome_web_editor` - 切换页面内文本/样式编辑与元素查看

</details>

<details>
<summary><strong>⏳ 等待、对话框与标注 (5个工具)</strong></summary>

- `chrome_wait_for` - 等待选择器、文本、URL 变化或标签页加载
- `chrome_handle_dialog` - 接受或关闭 alert/confirm/prompt 对话框
- `chrome_handle_download` - 等待浏览器下载并返回详情
- `chrome_element_marker` - 启动、停止或切换元素选择浮层
- `chrome_element_markers` - 列出、获取、保存、更新或删除元素标注

</details>

<details>
<summary><strong>⚡ 性能 (3个工具)</strong></summary>

- `performance_start_trace` - 启动性能 trace，可选择重新加载页面
- `performance_stop_trace` - 停止 trace，可选择保存到下载目录
- `performance_analyze_insight` - 汇总最近一次性能 trace

</details>

## 🧪 使用示例

### ai帮你总结网页内容然后自动控制excalidraw画图

prompt: [excalidraw-prompt](prompt/excalidraw-prompt.md)
指令：帮我总结当前页面内容，然后画个图帮我理解
https://www.youtube.com/watch?v=3fBPdUBWVz0

https://github.com/user-attachments/assets/f14f79a6-9390-4821-8296-06d020bcfc07

### ai先分析图片的内容元素，然后再自动控制excalidraw把图片模仿出来

prompt: [excalidraw-prompt](prompt/excalidraw-prompt.md)|[content-analize](prompt/content-analize.md)
指令：先看下图片是否能用excalidraw画出来，如果则列出所需的步骤和元素，然后画出来
https://www.youtube.com/watch?v=tEPdHZBzbZk

https://github.com/user-attachments/assets/4f0600c1-bb1e-4b57-85ab-36c8bdf71c68

### ai自动帮你注入脚本并修改网页的样式

prompt: [modify-web-prompt](prompt/modify-web.md)
指令：帮我修改当前页面的样式，去掉广告
https://youtu.be/twI6apRKHsk

https://github.com/user-attachments/assets/aedbe98d-e90c-4a58-a4a5-d888f7293d8e

### ai自动帮你捕获网络请求

指令：我想知道小红书的搜索接口是哪个，响应体结构是什么样的
https://youtu.be/1hHKr7XKqnQ

https://github.com/user-attachments/assets/dc7e5cab-b9af-4b9a-97ce-18e4837318d9

### ai帮你分析你的浏览记录

指令：分析一下我近一个月的浏览记录
https://youtu.be/jf2UZfrR2Vk

https://github.com/user-attachments/assets/31b2e064-88c6-4adb-96d7-50748b826eae

### 网页对话

指令：翻译并总结当前网页
https://youtu.be/FlJKS9UQyC8

https://github.com/user-attachments/assets/aa8ef2a1-2310-47e6-897a-769d85489396

### ai帮你自动截图（网页截图）

指令：把huggingface的首页截个图
https://youtu.be/7ycK6iksWi4

https://github.com/user-attachments/assets/65c6eee2-6366-493d-a3bd-2b27529ff5b3

### ai帮你自动截图（元素截图）

指令：把huggingface首页的图标截取下来
https://youtu.be/ev8VivANIrk

https://github.com/user-attachments/assets/d0cf9785-c2fe-4729-a3c5-7f2b8b96fe0c

### ai帮你管理书签

指令：将当前页面添加到书签中，放到合适的文件夹
https://youtu.be/R_83arKmFTo

https://github.com/user-attachments/assets/15a7d04c-0196-4b40-84c2-bafb5c26dfe0

### 自动关闭网页

指令：关闭所有shadcn相关的网页
https://youtu.be/2wzUT6eNVg4

https://github.com/user-attachments/assets/83de4008-bb7e-494d-9b0f-98325cfea592

## 🤝 贡献指南

我们欢迎贡献！请查看 [CONTRIBUTING_zh.md](docs/CONTRIBUTING_zh.md) 了解详细指南。

## 🚧 未来发展路线图

我们对霁桥（ChromaBridge）的未来发展有着激动人心的计划：

- [ ] 身份认证

- [ ] 录制与回放

- [ ] 工作流自动化

- [ ] 增强浏览器支持（Firefox 扩展）

---

**想要为这些功能中的任何一个做贡献？** 查看我们的[贡献指南](docs/CONTRIBUTING_zh.md)并加入我们的开发社区！

## 📄 许可证

本项目采用 MIT 许可证 - 详见 [LICENSE](LICENSE) 文件。第三方声明与 GPL-3.0 / MPL-2.0
许可证全文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [`LICENSES/`](LICENSES/)。

## 📚 更多文档

- [架构设计](docs/ARCHITECTURE_zh.md) - 详细的技术架构说明
- [工具列表](docs/TOOLS_zh.md) - 完整的工具 API 文档
- [故障排除](docs/TROUBLESHOOTING_zh.md) - 常见问题解决方案

## 微信交流群

拉群的目的是让踩过坑的大佬们互相帮忙解答问题，因本人平时要忙着搬砖，不一定能及时解答

![IMG_6296](https://github.com/user-attachments/assets/ecd2e084-24d2-4038-b75f-3ab020b55594)
