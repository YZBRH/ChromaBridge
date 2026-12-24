# 独立构建（无需 native-messaging 宿主）

霁桥（ChromaBridge）不要求执行 `npm install -g mcp-chrome-bridge` 或注册
native-messaging 宿主。

## 工作原理

Chrome 扩展无法监听 TCP 端口，因此连接方向相反：

```
MCP client ──stdio──> chromabridge-bridge.mjs ──HTTP/WS──> Chrome extension
                          (127.0.0.1:12307)
```

- 转发器是一个**约 1.1 MB 的单个 `.mjs` 文件**，所有依赖均已内联（无需
  `node_modules`、无需全局安装、无需操作系统注册）。
- 扩展**主动连接**到 `ws://127.0.0.1:12307/bridge`。
- MCP 客户端可以按会话启动转发器（`--stdio`），也可以通过 Streamable HTTP 连接到
  `http://127.0.0.1:12307/mcp`。
- 扩展和转发器**不包含任何 LLM/Agent 功能**：模型由 MCP 客户端负责。扩展只执行浏览器
  工具。

## 安装

1. 加载扩展（`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序）。
2. 打开扩展 popup → **单文件转发器（零安装）** → **下载**。
3. 生成一次配对码（缺少配对码时转发器拒绝启动）：

   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

   将相同值设置到环境变量 `CHROME_MCP_BRIDGE_TOKEN`
   （推荐，避免出现在进程参数中；仍支持 `--token <token>` 作为替代），并在扩展 popup
   中填写一次。在转发器接受扩展的任何命令之前，双方都会证明持有该配对码；转发器从不
   将其写入磁盘。同一个配对码还授权本机 MCP 端点：请仅在 `/mcp`、`/sse` 与 `/messages`
   的 `Authorization: Bearer <token>` 请求头中传递（不要放进 URL）。保持监听地址绑定为
   `127.0.0.1`。

4. 向 Claude Code 注册 MCP 服务：

   ```bash
   claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<token> -- node ~/Downloads/chromabridge-bridge.mjs --stdio
   ```

   或者使用通用客户端配置：

   ```json
   {
     "mcpServers": {
       "chromabridge": {
         "command": "node",
         "args": ["/absolute/path/chromabridge-bridge.mjs", "--stdio"],
         "env": { "CHROME_MCP_BRIDGE_TOKEN": "<token>" }
       }
     }
   }
   ```

   也可以自行运行转发器，并让客户端指向
   `http://127.0.0.1:12307/mcp`，携带请求头 `Authorization: Bearer <token>`：

   ```bash
   CHROME_MCP_BRIDGE_TOKEN=<token> node chromabridge-bridge.mjs
   CHROME_MCP_BRIDGE_TOKEN=<token> node chromabridge-bridge.mjs --port 12307
   ```

需要 Node.js **22+**。`--help` 参数会列出所有选项。

### 诊断环境（`doctor`）

```bash
node chromabridge-bridge.mjs doctor
```

`doctor` 命令（也支持 `--doctor`）不需要配对码。它扫描当前机器上的 Chrome、Chromium、
Chrome for Testing 和 Edge 可执行文件，打印其路径、版本和来源（环境变量、常见位置或
PATH），并显示托管后台浏览器会选择哪一个。设置 `CHROME_MCP_BRIDGE_TOKEN`（或 `--token`）
后，它还会通过 `/ask-extension` 探测已在本地运行的 hub，并报告已配对扩展是否在线（探测
超时有上限，且 doctor 从不启动浏览器或 hub）。品牌版 Chrome/Edge 可能忽略
`--load-extension`，因此报告会给出警告和指引：

```bash
npx -y @puppeteer/browsers install chrome@stable --path ./chrome-for-testing
CHROME_MCP_BROWSER_PATH=/path/to/chrome node chromabridge-bridge.mjs --stdio
```

如果只需要驱动已配对的日常浏览器，它还会建议使用 `--no-background`
（`CHROME_MCP_BACKGROUND=0`）配合 `instanceId: "user"`。
当需要避免自动化痕迹时，`instanceId: "user"` 会指向真实已登录浏览器而不启动托管实例；
此方式要求扩展在线，且浏览器不能为无头模式。

托管实例的可选反检测：`--stealth` / `CHROME_MCP_STEALTH=1`，或在单次启动时传入
`chrome_background_browser {"action":"start","stealth":true,"timezone":"America/New_York","locale":"en-US","userAgent":"..."}`。
反检测会移除无头 UA 标识、随机化窗口尺寸并使无头 `screen` 几何与之一致、去掉
`--disable-gpu`、添加 `--disable-blink-features=AutomationControlled`，并应用
locale/timezone，同时不改变默认行为。非法时区（IANA）、locale（BCP 47）或 User-Agent
（可打印 ASCII，最长 512）值会被拒绝，而不是静默降级。`chrome_click_element` 支持
`trusted: true` 以通过 CDP 派发点击（`isTrusted=true`，仅顶层 frame，按 window 串行化，
并在出错时恢复之前的活动标签页）。

### 复用运行中的 hub

当端口已被另一个能证明相同配对码的转发器占用时，`--stdio` 会复用它。如果本次调用还传入
了策略、来源或后台参数（`--read-only`、`--disable-tool`、`--tool-profile`、
`--allow-origin`、`--any-origin`、`--background-*` 等），则会拒绝复用，因为运行中的 hub
无法采纳这些配置。传入 `--reuse-hub` 可显式接受运行中 hub 的策略：

```bash
node chromabridge-bridge.mjs --stdio --reuse-hub
```

hub 模式（不带 `--stdio`）从不复用：会以非零状态退出并提示端口已被占用。stdio 代理在
每次连接/重连前都会重新验证 hub 的配对证明；如果端口被其他进程占用，会以非零状态退出，
以便 MCP 客户端重新启动并绑定。

## 焦点策略（默认静默）

Agent 操作默认不会接管活动标签页或焦点：新标签页在后台创建，且 `switch_tab` 拒绝执行。

- 没有全局焦点设置：扩展始终静默。
- 单次调用：当调用方 Agent 判断该操作需要接管用户焦点时，可向 `chrome_navigate`、
  `chrome_switch_tab`、`chrome_console`、`chrome_get_web_content` 等工具传入
  `takeover: true`。
- 非活动标签页的截图使用 CDP `Page.captureScreenshot`。

## 从源码构建

```bash
pnpm install
pnpm run build:standalone   # shared → bundle → copy into extension → extension
```

输出：

- `app/native-server/dist-standalone/chromabridge-bridge.mjs`
- `app/chrome-extension/.output/chrome-mv3/`（加载已解压的扩展程序）
- 该 bundle 也会内嵌到 `chrome-extension://…/bridge/chromabridge-bridge.mjs`，
  以便 popup 下载。

干净构建必须使用 `build:standalone`（而不是仅运行 `pnpm build`）：转发器由 esbuild
生成，并在 WXT 打包扩展前复制到 `public/bridge/`。`dist-standalone/` 在本地生成
（已被 git 忽略），由该命令重新生成。构建后运行
`pnpm --filter chromabridge-extension zip` 生成发布 zip。构建并打包后，
`pnpm sync:release` 会将发布产物复制到被 git 忽略的 `releases/vX.Y.Z/` 目录，并刷新
`releases/README.md` 以便本地测试（`--check` 用于验证是否同步）。

### 技术指纹扫描数据库

内容脚本扫描器加载 `toolkit/tech/db.scan.json`，它是 `toolkit/tech/db.json` 的生成副本，
移除了仅用于展示的字段（`description`、`website`、`icon`、`cpe`、`saas`、`pricing`、
`oss`、`dns`、`certIssuer`）。后台仍加载完整的 `db.json` 用于面板信息补充。扫描副本约小
65%，可减少每次页面扫描的 fetch 与 `JSON.parse` 时间。

`pnpm build` / `pnpm dev` 会自动重新生成它。手动重新生成或校验：

```bash
pnpm run build:tech-scan-db           # from the repo root
pnpm --filter chromabridge-extension check:tech-scan-db
```

修改 `db.json` 时，请将重新生成的 `db.scan.json` 一并提交；测试套件也会比较两个文件中
的每个证据字段。

## 与上游的差异

| 方面             | 上游                     | 霁桥 ChromaBridge           |
| ---------------- | ------------------------ | --------------------------- |
| 与扩展的传输方式 | native messaging 宿主    | WebSocket（扩展 → 转发器）  |
| 安装             | 全局 npm + 宿主注册      | 单个 `.mjs` 文件 / 编译产物 |
| 内置 AI 对话     | Agent Chat / 会话 / 项目 | 已移除；MCP 客户端负责 LLM  |
| Trace 分析       | DevTools 前端 trace 引擎 | 轻量 trace 分析器           |
| 焦点             | 默认抢占焦点             | 默认静默，按需选择接管      |

已知限制：

- 没有内置对话功能；请使用任意 MCP 客户端（Claude Code、Cursor 等）。
- 深度 DevTools trace 洞察精简为核心指标。
- 更新已解压扩展时，Chrome 可能缓存旧的 service-worker 脚本；重新构建后请在
  `chrome://extensions` 上点击「重新加载」。
