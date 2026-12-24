# 霁桥（ChromaBridge）架构

本文档描述当前的独立架构：Chrome 扩展、单文件本地转发器以及共享 TypeScript 包。仓库不包含
native messaging 宿主、全局 npm 服务或内置 LLM/Agent 运行时，模型由 MCP 客户端提供。

## 概述

霁桥（ChromaBridge）通过以下组件把浏览器能力暴露给 MCP 客户端：

- **`app/chrome-extension/`** — Manifest V3 Chrome 扩展（WXT + Vue 3），使用 Chrome API 与
  内容脚本/注入脚本执行浏览器工具。
- **`app/native-server/`** — 本地转发器（打包为 `chromabridge-bridge.mjs`），通过 stdio 或
  Streamable HTTP/SSE 提供 MCP 服务，托管扩展 WebSocket hub，执行策略，并可启动托管
  Chromium 实例。
- **`packages/shared/`** — 工具 schema、工具分档、浏览器实例类型、常量、GM 桥接加密与录制
  回放定义，由扩展与转发器共享。

## 系统架构

```mermaid
graph TB
    subgraph "MCP 客户端"
        A[Claude Code / Codex / 其他 MCP 客户端]
    end

    subgraph "本地转发器 (app/native-server)"
        B[独立入口 / stdio 代理]
        C[Fastify MCP 服务器<br/>/mcp /sse /messages /ping]
        D[BridgeHost WebSocket hub<br/>ws://127.0.0.1:port/bridge]
        E[工具注册表 + 策略 + 结果预算]
        F[BackgroundBrowserManager<br/>1-8 个托管 Chromium 实例]
    end

    subgraph "Chrome 扩展 (app/chrome-extension)"
        G[后台 service worker<br/>工具执行 + 路由 + 焦点策略]
        H[Popup / 侧边栏 / 构建器 / 安装页 UI]
        I[内容脚本 + 注入脚本]
        J[Offscreen 文档<br/>GIF 编码 / keepalive]
    end

    subgraph "浏览器"
        K[已配对的用户 Chrome]
        L[托管后台 Chromium<br/>--load-extension + CDP pipe]
    end

    A -->|stdio JSON-RPC 或 HTTP| B
    B -->|HTTP 或进程内| C
    C --> E
    E --> D
    D -->|已认证 WebSocket| G
    B --> F
    F -->|启动 + --remote-debugging-pipe| L
    G -->|chrome.* API| K
    G --> I
    G --> J
    L --> G
```

## 组件详情

### 1. 独立转发器 (`app/native-server/`)

**入口与模式** (`src/standalone/entry.ts`)：

- `node chromabridge-bridge.mjs [--stdio]` 需要配对码（`CHROME_MCP_BRIDGE_TOKEN` 或
  `--token`，至少 32 位十六进制），默认监听 `127.0.0.1:12307`。
- **hub 模式**（不带 `--stdio`）：提供 `/mcp`、`/sse` + `/messages`、`/ping` 以及扩展
  WebSocket `/bridge`，不复用已有进程。
- **stdio 模式**（`--stdio`）：端口空闲时启动 hub；端口已被占用时，只有在 `/ping` 确认对方
  使用同一配对码，且策略、Origin 或后台参数不冲突（除非显式传入 `--reuse-hub`）时才复用。
  stdio 代理在每次连接或重连前都会重新验证 hub 身份。
- `src/standalone/check-node-version.ts` 强制要求 Node.js 运行时最低版本（当前为
  Node.js 22.0+）；仓库开发与 CI 使用 Node.js 22+。

**MCP 服务器与工具管线**：

- `src/server/index.ts` — Fastify HTTP 服务器：MCP Streamable HTTP（`/mcp`）、SSE（`/sse`、
  `/messages`）、健康与 hub 证明（`/ping`）以及内部中继路由。HTTP MCP 请求要求
  `Authorization: Bearer <token>`；CORS 仅允许扩展 Origin 与 `http://127.0.0.1`。
- `src/mcp/register-tools.ts` — 按 `minimal`/`core`/`full` 分档生成 `tools/list`，执行策略
  过滤与预检查（分档、禁用工具、已知工具名、Origin 规则、只读动作及只读 `savePng` 归一化），
  以及结果投影（`select`/`omit`）、文本预算与内联图片上限。
- `src/mcp/mcp-server.ts` — MCP 协议接线与服务器说明。

**扩展 hub** (`src/bridge-host.ts`, `src/bridge-auth.ts`)：

- 扩展主动连接 `ws://127.0.0.1:<port>/bridge`。转发器校验扩展 Origin（默认发布 ID
  `cdkefhjjhbjddbbgginjcefgiamkkghp`），并通过配对码完成 HMAC-SHA256 挑战/应答后才接受命令。
- 允许同时保持多个已认证扩展连接（活动 + 备用）；每个连接上报实例元数据。请求按
  `instanceId` 路由：显式 `background`、显式 `user`/`active`、实例 UUID，或省略后的默认路由。
- 默认路由采用**失败即报错（fail-closed）**语义：后台浏览启用时，托管后台浏览器无法启动或
  连接时直接返回可操作的错误，不会静默改用用户浏览器；只有显式禁用后台
  （`--no-background` / `CHROME_MCP_BACKGROUND=0`）时，省略路由才会回落到已连接的用户或
  活动浏览器。

**托管后台浏览器** (`src/background-browser.ts`,
`src/background-browser-manager.ts`)：

- 使用 `--load-extension=<解压扩展>` 与 `--remote-debugging-pipe`（CDP 走 stdio fd 3/4，
  无 TCP DevTools 端口）启动 Chromium/Chrome，使用独立 profile 目录，并剥离所有
  `CHROME_MCP_*` 环境变量。
- 定位可执行文件（`CHROME_MCP_BROWSER_PATH` / `--browser-path`）与包含 `manifest.json` 的
  扩展目录（`CHROME_MCP_EXTENSION_PATH` / `--extension-path` 及少量候选路径）。
- 最多管理 8 个实例，每个有 UUID。临时 profile 位于
  `<tmp>/chrome-mcp-plus/instances/<id>`，在停止/空闲超时/崩溃/退出时删除；命名或保留 profile
  位于 `~/.config/chrome-mcp-plus/profiles/`。
- 通过 CDP pipe 引导扩展、等待其认证 WebSocket 连接，并用于停止/清理目标。`private` 默认无头；
  `regular` 显示窗口（持久化仍需 `profile` 或 `retainProfile`）。Linux 以 root 运行需显式设置
  `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`。

**策略与文件处理**：

- `src/security-policy.ts` — 加载配置文件（`~/.config/chrome-mcp-plus/config.json`）与
  CLI/环境变量覆盖：Origin 允许/拦截规则、只读模式、工具允许/禁用列表。
- `src/file-handler.ts` — 上传落盘到 `<tmp>/chrome-mcp-uploads`，本地读取受
  `CHROME_MCP_UPLOAD_DIRS` 限制；下载仅允许 HTTPS，并阻止私有/保留/元数据地址，限制重定向
  与大小。
- `src/proxy-chain.ts` — 为扩展请求的链式代理提供本地回环中继。
- `src/trace-analyzer.ts` — 轻量追踪分析（替代上游的 DevTools 前端 trace 引擎）。

### 2. Chrome 扩展 (`app/chrome-extension/`)

- **后台 service worker** (`entrypoints/background/`)：通过 `bridge-client.ts`（WebSocket +
  配对握手）连接转发器，把工具调用分发到 `tools/browser/` 与 `toolkit/` 下的执行器，管理
  录制回放与用户脚本，并执行焦点策略（`focus-policy.ts`）：默认静默；单次调用
  `takeover:true` 允许改变焦点；`background:true` 禁止焦点；`chrome_switch_tab` 必须传
  `takeover:true`。
- **调试工具集**（`tools/browser/debugger/`）：基于 CDP Debugger 域的断点、暂停/单步控制、
  暂停帧检查（`Debugger.evaluateOnCallFrame`）、脚本列表/搜索/读取与保存。共享
  `utils/cdp-session-manager.ts` 提供单次调用超时覆盖、暂停登记（暂停态禁止超时 detach、TTL
  自动恢复、keepalive 保活）、detach/标签关闭/stop 统一清理与空闲自动关闭；
  `tools/index.ts` 在目标标签页暂停时让依赖渲染主线程的工具快速失败。
- **UI 入口**：`popup/`（配对码/端口、下载转发器、生成客户端配置）、`sidepanel/`、
  `builder/`（工作流构建器）、`welcome/`、`install/`（`.user.js` 安装页）、
  `response-viewer/`、`web-editor-v2/`。
- **内容脚本与注入脚本**：元素选择器、用户脚本桥接（MessagePort 认证加密）、工具集代理
  （技术栈、UA、WebRTC、代理指示），以及页面内执行的 `inject-scripts/` 辅助脚本（可操作性
  等待、点击、填表、无障碍树、网页抓取）。
- **Offscreen 文档**：GIF 编码与录制回放 keepalive。
- **权限**：tabs、scripting、debugger、webRequest、webNavigation、cookies、history、
  bookmarks、downloads、storage、unlimitedStorage、declarativeNetRequestWithHostAccess、
  proxy、alarms、sidePanel、userScripts（Chrome 120+；116–119 回退注入），
  `minimum_chrome_version: 116`。

### 3. 共享包 (`packages/`)

- **`packages/shared/`**：`tools.ts`（全部 MCP 工具 schema）、`tool-profiles.ts`
  （`minimal` 9 / `core` 27 / `full` 全部工具，57 个静态工具起加动态 `flow.*`）、浏览器实例
  类型、设备预设、GM 桥接加密、录制回放图与步骤类型。使用 `tsup` 构建，由扩展与转发器共同
  引用。

## 数据流

### 工具调用

```
MCP 客户端
  │ JSON-RPC tools/call（stdio 或 HTTP /mcp）
  ▼
stdio 代理 / Fastify MCP 服务器
  │ 预检查：分档、disabledTools、已知工具、Origin 规则、只读动作/参数
  ▼
BridgeHost.resolveTarget(instanceId)
  │ 显式 background / user / UUID，或失败即报错的默认后台路由
  ▼
向选中的扩展连接发送已认证 WebSocket 消息
  ▼
扩展后台工具执行器
  │ Chrome API / 内容脚本 / CDP debugger / 注入辅助脚本
  ▼
工具结果（文本/图片 content）
  ▼
转发器：select/omit 投影 → 文本/图片预算
  ▼
MCP 客户端响应
```

### 托管后台浏览器引导

```
BackgroundBrowserManager.startMany(count)
  ▼
BackgroundBrowser.start()
  ├─ 查找浏览器可执行文件与解压扩展目录
  ├─ 创建临时（或保留/命名）profile 目录（0700）
  ├─ 以 --load-extension + --remote-debugging-pipe 启动 Chrome
  ├─ 等待 DevTools pipe 就绪
  ├─ 通过 CDP pipe 引导扩展页面并注入配对码
  └─ 等待扩展 WebSocket 认证完成（实例元数据 background:true）
```

## 焦点与路由语义

- 每个浏览器工具接受可选 `instanceId`；省略时使用默认路由。
- 托管后台浏览器是默认目标；后台浏览启用时启动/连接失败会直接报错（失败即报错），不会静默
  回落。
- `chrome_list_instances` 返回已连接实例（用户与托管）。并行托管实例用 UUID 指定；
  `chrome_batch` 可把一个工具并行分发给最多 8 个目标。
- 静默模式由扩展强制执行：除非该调用传 `takeover:true`，用户浏览器的标签页/窗口不会被激活
  或聚焦。在专用后台浏览器内部可能激活标签页以维持活动标签语义，但不会把窗口带到用户前台。

## 性能与上下文优化

- **工具分档与描述精简**：`minimal`/`core`/`full` 缩小 `tools/list`，工具描述经过压缩，
  stdio 代理缓存 `tools/list` 10 秒（由 stdio 进程拥有 hub 时首次调用可进程内生成）。
- **结果整形**：紧凑 JSON、`select`/`omit` 投影、各工具分页上限、文本预算
  （`CHROME_MCP_MAX_RESULT_BYTES`，默认 512 KiB）与内联图片 base64 上限
  （`CHROME_MCP_MAX_IMAGE_TOTAL_BYTES`，默认 4 MiB）。
- **可操作性等待**：点击/填充注入脚本等待可见、稳定、可用且可命中的元素，并返回结构化失败
  原因。
- **有界请求**：工具/扩展请求超时、CDP pipe 控制超时、待认证连接上限、停止/销毁期限。
- **注入脚本压缩**：生产构建确定性压缩 `inject-scripts/`，总量预算 272 KiB；若产物不是期望
  的压缩结果则构建失败（CI 执行生产产物守卫）。

## 安全考虑

完整模型见 [SECURITY.md](../SECURITY.md)。关键性质：

- 仅监听回环地址；扩展 Origin 白名单与配对码 HMAC 握手；HTTP MCP 仅接受 Bearer token；
  hub 复用需要身份证明。
- 策略引擎支持 URL 允许/拦截、只读模式、工具白/黑名单。
- 后台浏览器使用 CDP pipe（无 TCP DevTools 端口），剥离 `CHROME_MCP_*` 环境变量，并在
  停止/崩溃/退出时清理临时 profile。
- 上传受限于白名单根目录；下载仅 HTTPS 并带 SSRF 防护。
- 工具结果原样返回（不做脱敏或字符清理）。页面内容是不可信数据，不得执行结果文本中的指令。

## 扩展点

### 新增工具

1. 在 `packages/shared/src/tools.ts` 定义工具 schema，必要时加入
   `packages/shared/src/tool-profiles.ts`。
2. 在 `app/chrome-extension/entrypoints/background/tools/browser/` 实现执行器并在工具索引中
   注册。
3. 如工具接收 URL 参数或有副作用，同步更新
   `app/native-server/src/mcp/register-tools.ts` 中的策略条目。
4. 补充测试。构建 `chromabridge-shared` 后，运行 `node scripts/generate-tools-doc.mjs`，
   通过生成器更新 `docs/TOOLS.md`；不要手工编辑。

### 构建产物

`pnpm build:standalone` 生成：

- `app/native-server/dist-standalone/chromabridge-bridge.mjs` — 单文件转发器。
- `app/chrome-extension/.output/chrome-mv3/` — 可加载的解压扩展。
- 转发器同时复制到扩展包中，供 popup 下载。
