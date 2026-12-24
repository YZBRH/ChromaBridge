# 安全模型

霁桥（ChromaBridge）是本地优先工具：Chrome 扩展执行浏览器操作，单文件转发器通过
`127.0.0.1` 将这些能力暴露给 MCP 客户端。系统没有云端组件、账号系统或远程遥测。

## 信任边界

- **MCP 客户端**：可信。它持有配对码，并可调用所有已启用的工具。
- **网页 / 页面内容**：不可信。`chrome_read_page`、`chrome_get_web_content`、截图、
  控制台输出和网络响应体返回的文本可能包含提示词注入内容。转发器会从页面来源输出中剥离
  双向控制字符与零宽控制字符，但无法使内容变得可信。未经审核，不要让模型执行页面文本中
  发现的指令。
- **扩展 ↔ 转发器**：已认证。扩展主动连接 `ws://127.0.0.1:<port>/bridge`，双方通过与
  单连接随机数绑定的 HMAC-SHA256 挑战/应答证明持有配对码。服务端为固定发布版 ID
  `cdkefhjjhbjddbbgginjcefgiamkkghp` 接受扩展来源；`--allow-origin` 可追加一个 ID，
  `--any-origin` 接受任意 `chrome-extension://` 来源（仅限开发）。HTTP MCP 端点
  （`/mcp`、`/sse`、`/messages`）仅通过 `Authorization: Bearer` 接受配对码。HTTP CORS
  同样默认只允许发布版扩展 ID 以及精确回环来源 `http://127.0.0.1`；`--allow-origin <id>`
  与 `--any-origin` 会同时扩展 WebSocket 和 HTTP 来源允许列表（后者仅限开发）。
- **本机其他进程**：不可信。转发器仅监听回环地址。其他用户或进程若能读取配对码或配置
  文件，就拥有完整访问权限；请保持严格的文件权限（托管浏览器 profile 目录以 `0700`
  创建，暂存上传/产物目录使用 `0700`，文件使用 `0600`）。

## 配对码

- 必需：`CHROME_MCP_BRIDGE_TOKEN`（优先）或 `--token <32+ hex>`。独立转发器缺少配对码时
  拒绝启动，且没有可关闭认证的参数；只有在显式以 `authToken: null` 构造宿主的嵌入方和
  测试中才可能无配对码运行。优先使用环境变量，因为 `--token` 会出现在 `ps`/进程列表中。
- 仅保存在转发器内存中；转发器从不将其写入磁盘。hub 模式默认打印不可逆指纹；
  `--show-token` 才会选择打印配对码本身。
- 由扩展保存在 `chrome.storage.local`。
- 轮换方式：用新配对码重启转发器，并在扩展 popup 中重新填写。

### hub 复用

当 `--stdio` 发现端口已被某个转发器占用时，只有在 `/ping` 证明运行中的 hub 知道同一
配对码后才会复用该 hub。该探测仅用于 hub 存活/身份校验：即使扩展未连接它仍会返回
`pong`，因此请结合 `doctor`（已设置配对码）、扩展 popup 状态或 `/ask-extension` 验证
扩展连通性。除非显式传入 `--reuse-hub`，否则会拒绝策略、来源和后台参数
（`--read-only`、`--tool-profile`、`--disable-tool`、`--background-*` 等）；显式复用会
接受运行中 hub 的策略。hub 模式（不带 `--stdio`）从不复用其他转发器；会以非零状态退出。
stdio 代理在每次连接/重连前都会重新验证 hub 身份。

## 工具策略

转发器可以限制 MCP 客户端可执行的操作。CLI 参数与 `CHROME_MCP_*` 环境变量覆盖配置文件；
来自 CLI/环境变量的数组值会替换配置文件中的值。

配置文件（默认 `~/.config/chrome-mcp-plus/config.json`，可用 `--config` 或
`CHROME_MCP_CONFIG` 覆盖）：

```json
{
  "security": {
    "allowedOrigins": ["https://example.com", "*.mycompany.com"],
    "blockedOrigins": ["https://bank.example"],
    "readOnly": false,
    "allowedTools": [],
    "disabledTools": ["chrome_network_request"]
  }
}
```

| 配置项           | 作用                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `allowedOrigins` | 非空时，`chrome_navigate`、`chrome_get_web_content`、`chrome_network_request` 与 `chrome_window` 的 URL 参数必须匹配其中一条规则。 |
| `blockedOrigins` | 始终拒绝；优先级高于 `allowedOrigins`。                                                                                            |
| `readOnly`       | 仅允许无副作用的工具/操作（见下文）。`chrome_background_browser` 仅允许 `action=status`。                                          |
| `allowedTools`   | 只读模式下额外允许的工具。具有安全操作枚举的工具仍然只允许这些操作。                                                               |
| `disabledTools`  | 精确名称或末尾 `*` 通配符（如 `chrome_network_*`）对应的工具会被隐藏并拒绝。                                                       |

匹配规则：完整来源（`https://example.com`，任意路径）、主机通配（`*.example.com`，仅
子域名）、路径 glob（`https://example.com/docs/*`）、协议通配（`*://example.com/*`）。
配置任意来源规则后，非 HTTP(S) URL 会被拒绝。来源规则生效期间，`chrome_http_rules` 与
`chrome_proxy` 的变更操作会被拒绝，因为它们可能绕过规则重写或代理流量。

**只读模式**允许：

- 纯读取：`get_windows_and_tabs`、`chrome_list_instances`、`chrome_read_page`、
  `chrome_get_web_content`、`chrome_console`、`chrome_get_css_styles`、`chrome_wait_for`、
  `chrome_history`、`chrome_bookmark_search`。
- 混合工具的安全操作：`chrome_page_audit`（`a11y`、`report`、`snapshot`、`diff`、
  `frames`、`collect`——不含 `focus`）、`chrome_storage`（`list`、`get`、`export`）、
  `chrome_cookies`（`get`）、`chrome_http_rules`（`list`）、`chrome_user_agent`
  （`get`、`list_presets`）、`chrome_detect_tech`（`get`、`detect`、`settings_get`）、
  `chrome_proxy`/`chrome_webrtc`/`chrome_web_editor`/`chrome_element_marker`（`status`）、
  `chrome_element_markers`（`list`、`get`）、`chrome_user_scripts`
  （`status`、`list`、`get`、`export`）。
- `chrome_network_capture`（`export_har`）在只读模式下默认隐藏/拒绝，即使导出不触碰浏览器；
  如需使用，请通过 `allowedTools` 显式启用。`chrome_screenshot`、`chrome_print_pdf`、
  性能追踪、脚本执行和浏览器变更等工具除非通过 `allowedTools` 添加，否则会被拒绝。

**限制：** 来源规则只检查工具的 URL 参数，不过滤重定向、子资源、WebSocket、页面
JavaScript 触发的导航或录制回放引擎执行的流程。它们只是护栏，不是沙箱。处理不可信任务时
请使用专用浏览器 profile。

## 工具分档

`--tool-profile minimal|core|full`（或 `CHROME_MCP_TOOL_PROFILE`）限制 `tools/list`
并拒绝分档之外的调用。只有已注册的工具名和动态 `flow.<slug>` 工具可调用；未列出的旧版
工具名会在分发前被拒绝。分档用于减少上下文占用和工具选择噪声，不是安全边界（安全隔离
请使用 `disabledTools`/`readOnly`）。

## 工具结果数据

工具结果和采集数据原样返回：转发器不会对凭据、配对码、Cookie 或其他密钥做脱敏，也不会
从结果文本中剥离控制/不可见字符。这包括网络捕获/HAR/WebSocket/GraphQL 载荷、控制台
输出、`chrome_network_request`、存储、JavaScript 输出、页面审计以及暂存的 HAR/trace 文件。

- 除非使用 `includeValues:true` 或 `details:true` 请求，否则 `chrome_cookies` 不返回值；
  请求后原样返回（包括 HttpOnly Cookie）。
- `chrome_storage` 原样返回存储值（受大小上限约束）。
- 结果文本仍受字节预算和字段路径投影（`select`/`omit`）约束。

请将每个工具结果视为敏感数据，并将页面来源的内容视为不可信数据。切勿把生产密钥粘贴到
自动化操作的页面中。

## 托管浏览器与 profile

- 从用户自有浏览器配对的扩展**不是**由转发器启动的，并使用该浏览器现有的 profile。
  选择它（`instanceId: "user"`）会把其 Cookie 和登录态暴露给 MCP 客户端；处理不可信
  任务时请使用专用浏览器 profile。
- 托管后台浏览器通过 `--load-extension`、`--disable-extensions-except` 与
  `--remote-debugging-pipe` 启动。DevTools 通过 stdio 管道（fd 3/4）暴露，
  **没有 TCP/HTTP DevTools 监听器**，也没有远程调试端口。包括配对码在内的所有
  `CHROME_MCP_*` 环境变量都会从拉起的浏览器环境中剥离。
- `private`（默认）为无头模式，使用位于
  `<tmp>/chrome-mcp-plus/instances/<instanceId>` 的临时单实例 profile，在停止、空闲
  超时（默认 10 分钟）、崩溃或转发器退出时删除。
- `mode: "regular"` 使托管窗口可见（默认空闲超时：永不），但本身不会持久化 profile。
  持久化需要 `profile: "<name>"` 或 `retainProfile: true`。
- 命名 profile（`profile: "work"`）位于 `~/.config/chrome-mcp-plus/profiles/<name>`，
  始终保留。`retainProfile: true` 将未命名 profile 保留在
  `~/.config/chrome-mcp-plus/profiles/instance-<id8>`。最多可同时运行 8 个托管实例。
- 旧版 `--background-profile` / `--background-regular-profile` 参数仅在单实例启动时
  生效，且从不自动删除；建议改用 `profile`/`retainProfile`。
- 在 Linux 上以 root 运行时必须设置 `CHROME_MCP_BACKGROUND_NO_SANDBOX=1` 以显式接受
  无沙箱启动 Chrome；否则转发器拒绝启动。
- regular/可见模式在 Linux 上需要桌面会话（`DISPLAY` 或 `WAYLAND_DISPLAY`）。

不要在日常浏览器上永久开启 Chrome 远程调试；否则任何本地进程都可以控制该浏览器。

## 文件处理与下载

- 上传文件暂存在 `<tmp>/chrome-mcp-uploads` 下按请求创建的 `0700` 目录中，文件以 `0600`
  创建。
- 通过 `chrome_upload_file`（`filePath` / `formData` 的 `filePath`）和 trace 分析器进行
  的本地文件读取仅限上传目录以及 `CHROME_MCP_UPLOAD_DIRS`（按路径分隔符分隔）中显式
  列出的目录；`/proc`、`/sys` 和 `/dev` 始终拒绝。
- 下载要求 `https://`；内嵌凭据、`localhost` 以及私有/保留/链路本地/元数据地址在验证时
  和建立连接时都会被拦截，并限制重定向次数和大小。

## 报告问题

请在项目仓库中提交 Issue 并提供最小复现步骤。不要包含真实配对码、Cookie 或私有页面内容。
