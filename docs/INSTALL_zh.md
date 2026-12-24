# 霁桥 ChromaBridge v1.0.2 安装与使用说明

霁桥（ChromaBridge）由 Chrome 扩展和单文件转发器组成：扩展负责执行浏览器操作，转发器以 MCP 协议向 AI 客户端提供浏览器能力。扩展本身不包含 LLM/AI 功能，模型由 Claude Code、Cursor 等 MCP 客户端提供。

扩展与转发器之间使用配对码（token）进行双向鉴权：转发器必须显式配置 token，扩展在 popup 中输入相同值后才能连接。

---

## 0. 包内容

| 文件                                | 说明                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| `chromabridge-extension-v1.0.2.zip` | 扩展安装包（2,862,419 B，约 2.86 MB；解压后 10,528,816 B，约 10.53 MB / 80 个文件） |
| `chromabridge-bridge-v1.0.2.mjs`    | 单文件转发器（1,168,867 B，约 1.17 MB，含全部依赖）                                 |
| `插件编写手册.md`                   | 用户脚本（插件）元数据、GM API 与示例手册                                           |
| `使用说明.md`                       | 本文件：安装、配置与使用说明                                                        |
| `mcp-config.example.json`           | 通用 MCP 客户端配置示例（含 `CHROME_MCP_BRIDGE_TOKEN`）                             |
| `TOOLS.md`                          | 完整工具参考（57 个工具）                                                           |
| `SECURITY.md`                       | 安全模型与权限说明                                                                  |
| `LICENSE`                           | 项目 MIT 许可证                                                                     |
| `LICENSES/GPL-3.0.txt`              | GPL-3.0 完整许可文本（Wappalyzer 技术指纹数据集）                                   |
| `LICENSES/MPL-2.0.txt`              | MPL-2.0 完整许可文本（axe-core）                                                    |
| `THIRD_PARTY_NOTICES.md`            | 第三方组件、数据集许可与 GPL-3.0 源码提供                                           |
| `SHA256SUMS.txt`                    | 文件校验和（覆盖除自身外的 12 个发布文件，含 `LICENSES/` 与说明文档）               |
| `RELEASE_NOTES.md`                  | 本版变更                                                                            |

> **v1.0.2 发布说明**：本版本为安全与稳定性增强版本。新增 CDP 调试器工具集（断点、暂停/单步控制、暂停帧作用域求值与脚本读取/保存）、可选反检测 stealth 与可信点击，以及网络 `initiator` 调用栈与 WebSocket 载荷分析；修复来源策略与通配匹配、桥接并发释放与待处理请求路由、录制回放 cron/监听器/检查点、i18n 与输出序列化、图片与悬浮拖拽资源释放等多处问题，并清理重复实现和不可达代码。当前提供 **57 个 MCP 工具**与 `minimal` / `core` / `full` 分档、零安装单文件转发器、用户脚本与完整 GM 兼容层、录放/工作流、Web 工具集、WebRTC 隐私与代理池。工具结果与捕获数据原样返回，不做防御性脱敏或遮蔽；策略、`confirm` 门禁、SSRF/路径白名单、配对码/HMAC 与只读规则继续生效。`chrome_screenshot` 的 `savePng` 默认为 `false`，并附 Agent 截图指引。manifest、转发器 `PRODUCT_VERSION` 与所有包版本统一为 `1.0.2`。随包 13 个文件中有 12 个由 `SHA256SUMS.txt` 校验（含 `LICENSES/` 与本文档）。

---

## 1. 系统要求

- Chrome / Chromium **116+**（推荐使用最新稳定版）
- **Node.js 22+**（仅运行 `.mjs` 时需要）
- Windows / macOS / Linux 均可

---

## 2. 生成配对码

配对码为至少 32 位十六进制字符串。生成一次并妥善保存：

```bash
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
```

转发器仅在内存中保存该值，不写入磁盘；扩展将其保存在 `chrome.storage.local`。手动启动转发器时会回显按组分隔的配对码，以便核对；由 MCP 客户端以 `--stdio` 拉起时仅提示“已配置”，避免 token 进入客户端日志。

---

## 3. 安装扩展

1. 将 zip 解压到一个固定目录（例如 `~/apps/chromabridge`）。
2. 打开 `chrome://extensions` → 开启「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择解压目录。
3. 确认扩展 ID 为 `cdkefhjjhbjddbbgginjcefgiamkkghp`。安装包已内置固定 key，在所有机器上一致；转发器默认仅接受该 ID。
4. 点击扩展图标打开 popup（使用原创「Prism Bridge · 棱镜霁桥」Logo：透明背景上的霓虹彩虹拱桥、暖色太阳与两端带白色内窗的青/紫色浏览器窗口节点）。popup、侧边栏等界面右上角提供 中/EN 切换（`uiLocale`，默认 `zh-CN`，保存于 `chrome.storage.local` 并实时生效）。此时连接卡片显示「未配对」属于正常状态。

---

## 4. 启动转发器并配对

### 方式 A：由 MCP 客户端自动拉起（推荐）

将 `chromabridge-bridge-v1.0.2.mjs` 放到固定路径，例如 `~/tools/chromabridge-bridge.mjs`。

Claude Code：

```bash
claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<你的配对码> -- node ~/tools/chromabridge-bridge.mjs --stdio
```

通用客户端：

```json
{
  "mcpServers": {
    "chromabridge": {
      "command": "node",
      "args": ["/absolute/path/to/chromabridge-bridge-v1.0.2.mjs", "--stdio"],
      "env": {
        "CHROME_MCP_BRIDGE_TOKEN": "<你的配对码>"
      }
    }
  }
}
```

### 方式 B：手动常驻（HTTP 模式）

```bash
CHROME_MCP_BRIDGE_TOKEN=<你的配对码> node ~/tools/chromabridge-bridge.mjs
# 或指定端口
CHROME_MCP_BRIDGE_TOKEN=<你的配对码> node ~/tools/chromabridge-bridge.mjs --port 12308
```

客户端连接 `http://127.0.0.1:12307/mcp`（端口与转发器一致），并设置请求头 `Authorization: Bearer <你的配对码>`。token 仅接受放在请求头中，URL 中不接受 token 参数。

推荐使用环境变量（不会出现在进程参数中）；也支持 `--token <你的配对码>`。转发器主命令为 `chromabridge-bridge`，并保留 `chrome-mcp-plus-bridge` / `chrome-mcp-bridge` / `mcp-chrome-bridge` 兼容别名。

### 在 popup 中完成配对

1. 确认 popup 中的端口与转发器一致。
2. 在「配对码」输入框粘贴同一个 token，点击「保存并连接」。
3. 状态变为「已连接」即表示成功；失败会显示具体原因。

配对码、监听端口和 MCP 配置类型（单文件 / HTTP）会保存在 `chrome.storage.local`：

- 再次打开 popup 时会自动回填，无需重新输入。
- service worker 重启后会使用已保存的值自动重连。
- 更新扩展（在原目录覆盖并「重新加载」，而非删除后重装）不会丢失这些设置。
- 配对码输入后失焦即保存；若连接失败，会回滚到上一个可用 token。

---

## 5. 验证连接

1. popup 显示「已连接」。
2. MCP 客户端工具列表应显示 **57 个工具**（另有已发布工作流的动态工具）。
3. 发起一次只读调用：`get_windows_and_tabs`。

---

## 5.1 多浏览器实例

- 每个 Chrome / Edge 配置文件首次加载扩展时会生成一个随机 UUID 实例 ID（存储在该配置的 `chrome.storage.local` 中），可在 popup 中查看、复制并设置别名（如「工作」「个人」）。
- 所有已配对实例可同时保持连接，不会相互断开。
- `chrome_list_instances` 列出当前已连接实例，包括：
  - `instanceId`、别名、是否为当前默认目标，以及连接时间与最近活跃时间；
  - 浏览器名称与版本、User-Agent、平台、系统架构、语言及是否为无痕模式；
  - 扩展版本、窗口数、聚焦窗口、标签页数，以及当前活动标签页的标题与 URL。
- 所有浏览器工具均支持可选参数 `instanceId`。传入时仅在该实例执行；不传时默认使用静默后台浏览器（见 5.2）；后台浏览器启用但无法启动或连接时**直接报错（fail-closed）**，不会静默回落到用户浏览器。
- 也可传入特殊值：`instanceId: "user"` 或 `"active"` 使用最新的用户浏览器；`instanceId: "background"` 显式使用后台浏览器。仅在启动时通过 `--no-background` / `CHROME_MCP_BACKGROUND=0` 显式禁用后台浏览器后，省略 `instanceId` 才会使用已连接的用户浏览器或活动浏览器。
- 路由结果与错误会附带 `effectiveInstanceId` 与 `fellBack` 元数据，便于确认实际命中的实例。
- 调用示例：

  ```json
  {
    "name": "chrome_navigate",
    "arguments": { "instanceId": "user", "url": "https://example.com" }
  }
  ```

- 别名仅影响展示；路由始终依据 `instanceId`。

---

## 5.2 托管浏览器实例（默认静默 / 可多开隔离）

默认情况下，未传入 `instanceId` 的工具调用会由转发器**自动启动一个无窗口（headless）Chromium 实例**执行，不打开可见窗口，不抢占用户浏览器的焦点或标签页，也不会读取或修改用户浏览器的登录态。

- 首次使用某个工具时按需启动；启动后保持常驻，默认空闲 10 分钟后自动关闭（`--background-idle-minutes` 可调，0 表示不自动关闭）。
- 后台实例加载同一套扩展，并通过同一个配对码连接转发器；在 `chrome_list_instances` 中显示 `background: true`，别名为「后台浏览器」（常规模式为「常规浏览器」）。
- 需要操作用户已经打开的浏览器时，显式传入 `instanceId: "user"`（或 `chrome_list_instances` 中的具体实例 ID）。
- 管理工具为 `chrome_background_browser`，`action` 可为 `status` / `start` / `stop`。
- **两种启动模式**（`start` 时传入 `mode`）：
  - `private`（默认）：无头模式配合系统临时目录中的临时 profile，不保留登录态，适用于一次性任务。
  - `regular`：**仅表示显示可见窗口**，可手动登录；是否保留 profile 由 `retainProfile` / `profile` 决定，不再隐式持久化。
  - 不传入 `mode` 时沿用当前运行实例的模式；切换模式会重启实例（使用不同的 profile 与窗口模式）。
  - 两种模式均使用独立 profile，与用户当前浏览器的配置无关；如需复用用户浏览器的登录态，请使用 `instanceId: "user"`。
  - `regular` 默认不因空闲自动关闭（可见窗口可能正在被人工使用）；临时实例会在 stop、崩溃或转发器关闭时删除 profile。
- **多开隔离实例**：`start` 时传入 `count: 1-8` 可一次启动多个实例，每个实例拥有独立进程、profile 与 `instanceId`；使用返回的 id 进行路由，停止时使用 `id` 或 `all: true`。默认全部为临时实例，销毁时删除 profile。
- **保留 profile**：`retainProfile: true` 会保留至 `~/.config/chrome-mcp-plus/profiles/instance-<id8>`；或传入 `profile: "<名称>"`（1-32 位字母、数字、点、下划线或短横线）使用命名持久 profile（`count>1` 时自动生成 `<名称>-1..<名称>-N`）。命名或保留的 profile 不会自动删除。
- **安全策略**（见 5.3）与**工具分档**（见 5.4）同样作用于托管实例的调用链。
- 依赖：
  - 需要本机可执行的 Chrome / Chromium（优先使用 Chromium 或 Chrome for Testing；品牌版 Chrome / Edge 可能忽略 `--load-extension`）。
  - 需要解压后的扩展目录（`manifest.json` 所在目录）。转发器会尝试在常见位置自动查找；找不到时可通过 `CHROME_MCP_EXTENSION_PATH` 指定。
  - 常规模式需要图形会话（Linux 下需要 `DISPLAY` 或 `WAYLAND_DISPLAY`）；无图形环境请传入 `headless: true`。
- 配置方式（转发器启动参数或环境变量）：
  - `--no-background` / `CHROME_MCP_BACKGROUND=0`：关闭后台浏览器；
  - `--browser-path <path>` / `CHROME_MCP_BROWSER_PATH`：指定 Chromium / Chrome；不确定本机有哪些浏览器时，可运行 `node chromabridge-bridge.mjs doctor` 查看检测结果、版本与 Chrome for Testing 配置建议；
  - `--extension-path <dir>` / `CHROME_MCP_EXTENSION_PATH`：指定解压后的扩展目录；
  - `--background-mode <private|regular>` / `CHROME_MCP_BACKGROUND_MODE`：默认启动模式；
  - `--background-profile <dir>` / `CHROME_MCP_BACKGROUND_PROFILE`：单实例启动时使用该显式 profile 目录并保留（legacy）；`count>1` 时忽略并各自分配临时 profile；
  - `--background-regular-profile <dir>` / `CHROME_MCP_BACKGROUND_REGULAR_PROFILE`：单实例 regular 启动时使用该显式目录并保留（legacy）；`count>1` 时忽略；
  - `--background-headed`：让 private 模式也显示窗口（调试）；
  - `--background-idle-minutes <n>` / `CHROME_MCP_BACKGROUND_IDLE_MS`：空闲关闭时间（0 = 不自动关闭；缺省：private 为 10 分钟，regular 不自动关闭）；
  - `--stealth` / `CHROME_MCP_STEALTH=1`（或单次 `start` 传入 `stealth:true`）：显式开启反检测加固（去除 HeadlessChrome UA、随机窗口尺寸并让无头 screen 与之一致、移除 `--disable-gpu`、加入 `--disable-blink-features=AutomationControlled`）；可配合 `--stealth-timezone` / `CHROME_MCP_STEALTH_TIMEZONE`、`--stealth-locale` / `CHROME_MCP_STEALTH_LOCALE` 与 `--stealth-user-agent` / `CHROME_MCP_STEALTH_USER_AGENT`（或 `start` 的 `timezone` / `locale` / `userAgent`；时区按 IANA、locale 按 BCP 47、UA 限可打印 ASCII 且不超过 512 字符进行校验，非法值直接报错）；`--no-stealth` / `stealth:false` 可显式关闭；默认行为不变。
- 两种模式均使用独立 profile，与用户浏览器完全隔离；配对码会保存在该 profile 的扩展存储中。
- **高风控站点**：优先使用 `instanceId: "user"` 驱动真实浏览器（真实登录态、零托管自动化痕迹），但要求扩展在线且不能为 headless；托管实例即使开启 stealth，仍为独立临时 profile，且不伪装 WebGL、TLS 或行为特征。
- 启动后台浏览器时会剥离所有 `CHROME_MCP_*` 环境变量（含配对码），避免 token 泄露到浏览器进程树；Linux 下以 root 运行且未显式设置 `CHROME_MCP_BACKGROUND_NO_SANDBOX=1` 时，转发器会拒绝启动，不再静默关闭 Chrome 沙箱。
- **默认路由失败即报错（fail-closed）**：后台浏览器启用（默认）时，如果省略 `instanceId` 的调用无法启动或连接后台浏览器（扩展路径缺失、品牌版 Chrome 忽略 `--load-extension`、Linux root 未设置 `CHROME_MCP_BACKGROUND_NO_SANDBOX=1` 等），会返回可操作的错误，**不会静默改用用户浏览器**。需要操作用户浏览器时，请显式传入 `instanceId:"user"`，或使用 `--no-background` / `CHROME_MCP_BACKGROUND=0` 启动转发器。显式调用 `chrome_background_browser {action:"start"}` 时，扩展目录缺失同样会快速失败。

---

## 5.3 安全策略与原样输出

策略文件：`~/.config/chrome-mcp-plus/config.json`（也可通过 `--config` / `CHROME_MCP_CONFIG` 指定）：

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

- `allowedOrigins` / `blockedOrigins`：限制 `chrome_navigate`、`chrome_get_web_content`、`chrome_network_request`、`chrome_window` 的 URL 参数；拦截规则优先。规则支持完整 origin、`*.example.com`、`https://example.com/docs/*`、`*://example.com/*`。配置任意规则后，非 http/https URL 一律拒绝；规则生效期间，`chrome_http_rules` 与 `chrome_proxy` 的变更 action 也会被拒绝。
- `readOnly`：默认仅允许纯读取工具（`get_windows_and_tabs`、`chrome_list_instances`、`chrome_read_page`、`chrome_screenshot`（强制 `savePng:false`，显式 `savePng:true` 会被拒绝）、`chrome_get_web_content`、`chrome_console`、`chrome_get_css_styles`、`chrome_wait_for`、`chrome_history`、`chrome_bookmark_search`）以及混合工具的枚举安全 action（`chrome_page_audit` 的 `a11y` / `report` / `snapshot` / `diff` / `frames` / `collect`，**不含 `focus`**；`chrome_storage` 仅 `list` / `get` / `export`；`chrome_cookies` 仅 `get`；`chrome_http_rules` 仅 `list`；`chrome_user_agent` 的 `get` / `list_presets`；`chrome_detect_tech` 的 `get` / `detect` / `settings_get`；`chrome_proxy` / `chrome_webrtc` / `chrome_web_editor` / `chrome_element_marker` 的 `status`；`chrome_element_markers` 的 `list` / `get`；`chrome_user_scripts` 的 `status` / `list` / `get` / `export`；`chrome_background_browser` 仅 `status`；`chrome_debugger_*` 默认拒绝，显式放行后仅 `breakpoint list`、`control status`、`inspect frames/scopes/scope_props`、`script list/search/get` 可用）。**`chrome_print_pdf`、`chrome_javascript`、`chrome_network_capture`（含 `export_har`）、`performance_*`、页面重载与写操作默认拒绝**，需要时通过 `allowedTools` 显式放行。
- **只读强制参数**：只读模式下在分发前强制 `chrome_screenshot` 的 `savePng:false`（显式 `savePng:true` 在预检阶段拒绝）；只读模式仍限制工具与 action，并保留 `confirm` 门禁，但不对结果做脱敏或遮蔽。
- `disabledTools`：支持精确名称或尾部 `*` 通配（如 `chrome_network_*`），命中工具会从列表隐藏并在调用时拒绝；同样作用于 `chrome_background_browser` 与 `chrome_batch` 的子调用预检。未在注册表中的遗留工具名会在分发前直接拒绝。
- 命令行 / 环境变量优先于文件：`--allow-url`、`--block-url`、`--read-only`、`--allow-tool`、`--disable-tool`、`--config`，以及 `CHROME_MCP_ALLOWED_ORIGINS` / `CHROME_MCP_BLOCKED_ORIGINS` / `CHROME_MCP_READ_ONLY=1` / `CHROME_MCP_ALLOWED_TOOLS` / `CHROME_MCP_DISABLED_TOOLS` / `CHROME_MCP_CONFIG`。
- **工具结果原样返回**：桥接不隐藏凭据、令牌或 Cookie，也不剥离结果文本中的控制字符或不可见字符；`chrome_network_capture`、`chrome_network_request`、`chrome_console`、`chrome_cookies`、`chrome_http_rules`、`chrome_proxy`、`chrome_storage`、`chrome_page_audit`、`chrome_javascript` 与暂存 HAR / trace 均保持原值。`chrome_cookies` 的值仅在 `includeValues:true` 或 `details:true` 时包含（同样原样返回）；`chrome_storage` 的值原样返回（仍受大小上限约束）。不存在 `--redact` / `--no-redact`、`CHROME_MCP_REDACT` 或 `redact` / `allowRaw` / `raw` 参数；结果仍受字节预算与 `select` / `omit` 字段投影约束。请将结果视为敏感数据。
- **hub 复用与策略**：`--stdio` 仅在运行中的 hub 通过 `/ping` 证明持有同一 token 后才复用；如果命令行或环境带有策略、来源或后台参数（`--read-only`、`--tool-profile`、`--disable-tool`、`--background-*` 等）且未显式传入 `--reuse-hub`，会拒绝启动；显式复用会接受运行中 hub 的策略。hub 模式（无 `--stdio`）不复用其他进程；stdio 代理每次连接或重连都会重新校验 hub 身份。
- **链式代理中继鉴权**：转发器为每条代理链的本机中继生成随机、每中继独立的 `Proxy-Authorization` 凭据（常量时间校验），扩展通过 `chrome.webRequest.onAuthRequired` 自动提供。**旧扩展 + 新转发器**组合需同时升级扩展，或在转发器环境设置 `CHROME_MCP_PROXY_RELAY_AUTH=0`（也接受 `false` / `off`）临时关闭该要求。
- **桥接文件读写**：上传与读取限制在固定根目录及 `CHROME_MCP_UPLOAD_DIRS` 白名单内（经 `realpath` 规范化后校验，拒绝 NUL、绝对路径与 `..`）；下载仅允许 https，解析与连接时均拒绝私有或保留地址，并限制重定向次数与总字节数。写入暂存目录的 HAR / trace 文件按原始内容写入（不再脱敏，不返回 `redacted` 字段）；清理接口仅允许临时目录内的文件。
- **来源与发送方校验**：CORS 按精确 Origin 比较并拒绝 `Origin: null`；扩展消息要求 `sender.id` 与精确的 `chrome-extension://` 来源；hub 在交出 bearer token 前先验证 HMAC 身份证明。标注、用户脚本、导入 URL 等 URL 形状参数同样受来源策略约束。
- 页面派生文本可能包含提示注入内容或控制字符；结果原样返回，不能替代人工审查。
- 注意：URL 策略仅覆盖工具 URL 参数，不覆盖重定向、子资源、页面脚本触发的导航或录放流程。完整说明见 [SECURITY.md](https://github.com/YZBRH/ChromaBridge/blob/main/SECURITY.md)。

---

## 5.4 工具分档

- `--tool-profile minimal|core|full`（或 `CHROME_MCP_TOOL_PROFILE`）：
  - `minimal`：9 个核心工具；
  - `core`：27 个常用工具；
  - `full`（默认）：全部 57 个工具，另加最多 20 个已发布流程动态工具。
- 分档同时影响 `tools/list` 与调用：超出分档的工具会被拒绝，并提示如何放宽。
- 只读模式下默认不可调用的工具、未在注册表中的遗留工具名，以及 `disabledTools` 命中的工具（含 `chrome_batch` / `chrome_background_browser` 子调用）会从 `tools/list` 中裁剪，并在分发前拒绝；混合工具仅展示其安全 action，调用时仍会再次校验。动态流程工具仅在 `full` 下请求，且最多暴露 20 个。
- `tools/list` 按名称排序，使客户端缓存更稳定；所有工具均带 MCP 注解（只读 / 破坏性 / 幂等 / 开放世界），便于客户端选择。
- 完整工具参数说明见 [TOOLS.md](TOOLS.md)（由 `node scripts/generate-tools-doc.mjs` 生成）。

## 5.5 MCP 上下文优化与结果预算

当前版本对 MCP 会话的上下文占用进行了系统优化，工具总数为 57 个（包括 `chrome_storage`、`chrome_batch`、`chrome_page_audit` 等）：

- **`tools/list` 精简**：静态列表实测为 minimal 9 工具、core 27 工具、full 57 工具（预算上限分别为 14,336 / 38,912 / 79,872 B）；初始化 instructions 保持精简。工具描述经过压缩，但工具名、参数名、类型、枚举、默认值与必填项保持不变。
- **进程内快路径与缓存**：`--stdio` 转发器自己持有 hub 时，`tools/list` 在进程内生成，首次约 **2–5 ms**、重复约 1–2 ms；复用外部 hub 时仍走 HTTP（约 51 ms）。已发布流程的动态工具探测上限为 1.2 s，失败或超时后进入 10 s 冷却，期间直接返回旧缓存。
- **结果预算**：单个文本结果默认上限为 `CHROME_MCP_MAX_RESULT_BYTES=524288` 字节（设为 `0` 关闭）；超限时返回合法的紧凑 JSON `{"truncated":true,"totalBytes":N,"preview":"..."}`，预览长度根据预算自适应。需要完整内容时，使用各工具提供的 `full` / `limit` / `max*` 参数。
- **图片预算**：默认图片总预算为 4 MiB（`CHROME_MCP_MAX_IMAGE_TOTAL_BYTES` / `CHROME_MCP_MAX_IMAGE_BYTES`）；超出预算的图片会替换为元数据占位块（不切片 base64）；`chrome_batch` 的结果将各目标图片作为 `content` image block 聚合返回。
- **结果输出**：结果 JSON 默认紧凑序列化；`CHROME_MCP_PRETTY_RESULTS=1` 改为两空格缩进（便于人工排查）；结果内容不做脱敏或遮蔽。
- **截图**：`chrome_screenshot` 默认返回压缩 JPEG image block 与元数据（MIME、尺寸、tab、URL、字节数），**`savePng` 默认为 `false`，不写磁盘**；仅在显式设置 `savePng:true` 时保存原图（PNG 或 JPEG 与响应一致），`storeBase64:false` 需配合 `savePng:true` 才输出文件。`format:"png"` + `storeBase64:true` 返回无损 PNG；需要文本 base64 时传入 `includeTextBase64:true`。`chrome_computer` 截图、批量 `devices` 与录放/工作流内部截图永不保存文件。`annotate:true` 会在视口截图上为最多 40 个可见交互元素绘制编号框，并返回有界的 `annotations` 图例（主 frame，不改动页面 DOM；`fullPage` 会被忽略并给出提示，`selector` / `devices` 与标注互斥），输出固定为 PNG，`savePng:true` 时保存为 `<名称>_annotated_<时间戳>.png`。Agent 应使用 `chrome_screenshot`，而非通过页面 JS canvas / blob / data-URL 下载绕过。

新增分页与上限参数（未传时使用默认值）：

| 工具                     | 新参数                                                            |
| ------------------------ | ----------------------------------------------------------------- |
| `chrome_read_page`       | `maxLines`（300，0=全部）、`offset`、`full`                       |
| `chrome_get_web_content` | `maxChars`（20,000）、`maxHtmlChars`（200,000）、`offset`、`full` |
| `chrome_console`         | `includeRawArgs`、`includeStack`、`maxTextChars`（16,000）        |
| `chrome_network_capture` | `maxBodyBytes`（8,192）、`maxTotalBytes`（262,144）、`fullBodies` |
| `chrome_network_request` | `maxResponseBytes`（65,536）、`fullResponse`                      |
| `chrome_cookies`         | `details`、`includeValues`、`limit`（100）、`offset`              |
| `chrome_detect_tech`     | `detail`（`summary` / `full`）                                    |
| `chrome_proxy`           | `includeSettings`                                                 |
| `get_windows_and_tabs`   | `limit`（100）、`includeTitles`（默认 true）、`full`              |
| `chrome_get_css_styles`  | `includeRuleProperties`、`maxRules`（20）                         |
| 录放 flow 工具           | `includeFailureScreenshot`                                        |

## 6. 焦点策略（默认不抢占焦点）

- 始终静默执行：新标签页在后台打开，不切换活动标签页，也不聚焦窗口。
- 没有全局焦点设置；是否接管由调用方决定：需要时在工具参数中传入 `takeover: true`（单次生效）。
- 静默模式下 `chrome_switch_tab` 会提示需要 takeover。
- 后台标签页截图通过 CDP 完成，不会将标签页切到前台。
- `chrome_emulate` 生效期间会保持调试器连接到该标签页，直至 `reset:true`。

---

## 7. 工具清单（57 个）

**实例 / 标签页 / 窗口**
`chrome_list_instances`、`chrome_background_browser`、`get_windows_and_tabs`、`chrome_navigate`、`chrome_switch_tab`、`chrome_close_tabs`、`chrome_window`

**批量**
`chrome_batch`（最多 8 个实例并行，逐目标隔离）

**读取 / 截图**
`chrome_read_page`、`chrome_get_web_content`、`chrome_page_audit`（a11y / report / DOM 快照与 diff / frames / collect / focus）、`chrome_screenshot`、`chrome_print_pdf`

**交互**
`chrome_computer`、`chrome_click_element`、`chrome_fill_or_select`、`chrome_fill_form`、`chrome_keyboard`、`chrome_hover`、`chrome_scroll`、`chrome_upload_file`、`chrome_handle_dialog`、`chrome_request_element_selection`

**等待 / 状态**
`chrome_wait_for`

**JS / 网络 / 调试**
`chrome_javascript`、`chrome_console`、`chrome_network_request`、`chrome_network_capture`、`chrome_network_mock`、`chrome_init_script`、`chrome_get_css_styles`、`chrome_handle_download`

**Cookie / 数据**
`chrome_cookies`、`chrome_history`、`chrome_bookmark_search`、`chrome_bookmark_add`、`chrome_bookmark_delete`、`chrome_storage`（local/session/IndexedDB）

**模拟 / 性能 / 录制**
`chrome_emulate`、`performance_start_trace`、`performance_stop_trace`、`performance_analyze_insight`、`chrome_gif_recorder`

**Web 工具集**
`chrome_http_rules`、`chrome_user_agent`、`chrome_detect_tech`、`chrome_proxy`、`chrome_webrtc`

**更多功能**
`chrome_web_editor`（网页编辑状态 / 切换）、`chrome_element_marker`（元素标注覆盖层）、`chrome_element_markers`（标注数据 CRUD）、`chrome_user_scripts`（用户脚本管理 / 运行 / 导入导出）

工具行为说明：显式传入不存在的 `tabId` 会返回错误，不再静默回退到活动标签页；`chrome_read_page`、`chrome_javascript`、`chrome_computer`、`chrome_hover`、`chrome_upload_file` 支持数值 `frameId` 以精确操作 iframe（可通过 `chrome_page_audit action:"frames"` 获取数值 frameId）；截图 `selector` 与全文互斥且优先；截图默认返回 image block 与约 140 B 元数据文本（不重复 base64，`includeTextBase64` 可选）；`chrome_read_page` 单次遍历最多返回 4,000 行，访问节点预算为 20,000，属性值截断至 160 字符，单次响应上限为 256 KiB，并在截断时返回停止元数据；大结果受 `CHROME_MCP_MAX_RESULT_BYTES` 预算约束，可用 `full` / `limit` / `max*` 放宽（详见 5.5）；`chrome_cookies` 的 `clear` 在没有 url / domain 过滤时必须显式传入 `all:true`；`chrome_bookmark_delete` 按 URL 删除需传入 `all:true`。

## 7.1 HAR、Storage、设备与网络/CPU 预设

- **HAR 1.2 导出 / 导入**：`chrome_network_capture` 的 `action` 新增 `export_har` / `import_har`，侧边栏「网络调试」的捕获 / 拦截工作台提供对应入口。
  - 导出与导入保持 Cookie、Authorization、token 等值以及查询参数、包体原样，无 `redact` / `allowRaw` 参数；只读模式下默认隐藏并拒绝 `chrome_network_capture`（含 `export_har`）。
  - 导入支持内联 HAR 对象（`har`，最大 5 MB）、桥接白名单路径（`filePath`）或 HTTPS URL（`fileUrl`，先下载到桥接上传目录）；写入暂存目录的 HAR / trace 文件按原始内容保存（不返回 `redacted` 字段），暂存文件可清理，旧文件会自动清理。
  - 只读模式下需要使用 `chrome_network_capture`（含 `export_har`）时，通过 `allowedTools` 显式放行。`import_har` 属于写操作，只读模式始终拒绝。
- **自动停止持久化**：捕获因 `maxCaptureTime` / `inactivityTimeout` 自动停止时，结果写入持久化存储（按 tab 保存），后续 `stop` 可读取并返回 `autoStopped:true`。
- **WebSocket / GraphQL 捕获**：`chrome_network_capture` 在 Debugger 后端默认捕获 WebSocket 会话与帧（`includeWebSockets` 默认 true；`maxFrameBytes` 默认 2,048，`maxTotalFrameBytes` 默认 262,144；`fullFrames` 可保留完整帧，但仍受总量限制），并从请求中识别 GraphQL 操作；webRequest 后端无法观察帧。帧与请求体原样保留，仅受总字节预算约束。
- **设备预设**：`chrome_emulate` 的 `device` 与 `chrome_screenshot` 的 `device` / `devices` 支持 14 个预设（iPhone SE、iPhone 14、iPhone 15 Pro Max、Pixel 7、Pixel 8、Galaxy S23、iPad mini、iPad Air、iPad Pro 12.9、Surface Pro 7、Desktop 1280 / 1440 / 1920、MacBook Air 13）；预设打包 viewport / DPR / mobile / touch / UA，批量截图最多对 6 个设备串行执行，逐设备返回 image block 与元数据，完成后恢复之前的模拟状态。
- **页面存储查看 / 编辑**：`chrome_storage` 支持 `local` / `session` / `indexeddb`，动作为 `list` / `get` / `set` / `remove` / `clear` / `export` / `import`；值原样返回（无 `raw` 参数，仍受大小上限约束）。只读模式仅允许 `list` / `get` / `export`；`clear`（以及 IndexedDB `remove`）需显式传入 `confirm:true`。
- **模拟预设**：`chrome_emulate` 新增 `networkProfile`（`slow3g` / `fast3g` / `4g` / `offline` / `cable`）与 `cpuProfile`（`none` / `4x` / `6x` / `10x`）；显式 `network` 字段优先于预设，`cpuThrottlingRate` 优先于 `cpuProfile`。

## 7.2 批量调用与请求工作台

- **批量调用**：`chrome_batch` 在最多 8 个实例上并行执行同一个浏览器工具；`concurrency` 为 1–4（默认 2），`timeoutMs` 默认 30,000，`continueOnError` 默认 true。结果为逐目标的有序数组，单个目标失败不会导致整批失败；`args` 不接受嵌套 `chrome_batch`；子工具同样受工具分档与 `disabledTools` 约束；图片结果作为 `content` image blocks 聚合返回，超出 4 MiB 图片预算的图片替换为元数据占位块。
- **API 集合与环境**：发包工作台可保存请求集合（最多 50 个集合、每个 200 条）与环境（最多 30 个环境、每个 100 个变量）；`{{var}}` 会替换 URL、请求头与文本包体，未解析变量在发送时按原样保留并给出提示。集合导出保持 Authorization / Cookie / token 等原值，无 `allowRaw` 参数；导入上限 5 MB。
- **重放确认与响应 diff**：POST / PUT / PATCH / DELETE 重放前会弹出确认；可选择最多两条历史响应进行对比，或将一条历史响应与当前响应对比，展示状态码、响应头与正文差异。

## 7.3 页面审计（chrome_page_audit）

除 `focus` 外均为只读，属于 core 档，无外部依赖；所有注入函数固定，不接受自由代码。`a11y` / `snapshot` / `diff` 不读取表单值；`collect` 仅在 `fields` 显式要求 `value` / `attr:value` 时读取并原样返回（含密码字段，不做脱敏）。`engine` 默认为 `axe`（axe-core 4.14.1，WCAG 2.1 A/AA），失败时自动回退到内置 lite。

- `action: "a11y"`：axe（或 lite）可访问性审计，支持 `scope` 限定子树、`maxIssues` 默认 200（最大 500）、`includeContrast:true` 采样 WCAG AA 文本对比度，以及 `frameId`。
- `action: "snapshot"`：确定性 DOM 快照，`maxNodes` 默认 2,000（最大 20,000），`name` 可命名；按 tab 保留最多 3 个快照、1 MB 会话预算；tab 关闭时清理，并按过期与 LRU 裁剪存储。
- `action: "diff"`：对比两个快照，或对比快照与当前 DOM；`snapshotId` 默认最新，`targetSnapshotId` 指定第二个；返回新增、删除、变更及截断标记。
- `action: "frames"`：返回同源 / 跨域 iframe 的可达性，合并 `chrome.webNavigation.getAllFrames` 的数值 `frameId` / `parentFrameId`（仅当前审计 frame 的后代），并补充 webNavigation 未列出的 OOPIF / 跨域子树合成条目；按 DOM 树序与父链匹配，重复 URL 按遍历顺序认领，可直接将数值 `frameId` 传给支持该参数的工具。
- `action: "focus"`：按 composed DOM 顺序输出可聚焦元素（正 tabindex 优先，其后为自然顺序；排除 disabled / inert / hidden / aria-hidden / tabindex<0），`maxNodes` 默认 200（上限 1000），返回名称、选择器、tabIndex、焦点指示与 summary；焦点指示采用两遍采样的样式差量（覆盖 outline offset、四边 border、color、textDecoration、filter、transform，并强制 `:focus-visible` 真实样式），无差量且非 focus-visible 记为 `unknown`；后台标签页返回 `documentHasFocus:false`、`indicator:"unknown"` 与 `document_not_focused` 警告，不误报缺失焦点环；支持 `frameId`。该动作会聚焦元素并触发页面 focus / blur，因此**不属于只读动作**，只读策略下会被裁剪或拒绝（除非 `allowedTools` 显式允许），审计后焦点会恢复至原元素或清回 body。
- `action: "report"`：复用同一可访问性审计（默认 axe，失败回退 lite；支持 `includeContrast` / `scope` / `maxIssues` / `frameId`），`format:"markdown"`（默认）输出以 `# Accessibility QA report` 开头的可读报告，`format:"json"` 返回 `summary.byImpact/total/rules` 与紧凑 violations；最多 50 条规则、每条 3 个节点、单字段 200 字符；属于只读 action。报告中的 URL 与回退标题原样返回（不脱敏），Markdown 仅对标题、URL、规则与节点文本做内联转义。

## 7.4 性能、体积与稳定性

- **体积**：v1.0.2 发布 zip 为 **2,862,419 B**（约 2.86 MB；97 个 zip 条目），解包为 **10,528,816 B**（约 10.53 MB，**80** 个文件）；`background.js` 为 **1,518,643 B**，桥接为 **1,168,867 B**（约 1.17 MB）；`inject-scripts` 为 **278,487 B**（16 个文件，271.96 KiB，低于 272 KiB 预算）；内容脚本技术指纹库为 881,041 B，完整库保留在后台。
- **性能**：`chrome_read_page` 1k 行为 43 ms、20k 行为 62 ms（单次最多返回 4,000 行、访问节点预算 20,000）；截图 burst 超时为 0/25，viewport 约 43–70 ms、fullPage 约 80–186 ms、savePng 约 100 ms；技术栈扫描为 109 ms（普通页面）/ 133 ms（复杂页面）；`tools/list` 进程内首次约 2–5 ms、重复约 1–2 ms（复用外部 hub 时约 51 ms）；桥接启动约 247–283 ms。
- **安全**：GM 桥接采用基于每次执行独立 `MessagePort` 的 encrypt-then-MAC（独立密钥与严格双向序列号，页面只能看到密文，无法伪造或解密；`GM_*` 不再挂载到 `window`）；`window.postMessage` 不承载 token 或 payload；页面请求缓存为显式 opt-in、按标签页隔离，请求头与包体原样保存（受大小上限约束）；WebSocket URL、帧 URL 与帧正文原样保留，cap 0 钳制，嵌套 HAR、集合与页面缓存正文原样保存，HAR 文件读取前限制 maxBytes，集合加载错误不覆盖现有数据，CDP 命令 5 s 超时与重试，GIF 自动捕获 2 s 停止上限，调试器 stop 先快照再 detach，录放检查点本地回退；上传根目录拒绝符号链接；后台浏览器使用 `--remote-debugging-pipe`（不暴露 TCP CDP）；IPv6 过渡地址 SSRF 拦截；移除失效的 Google content script；工具结果与捕获数据不做脱敏或遮蔽。
- **正确性**：截图省略 `fullPage` 时默认为 viewport（显式 `true` 才整页，`selector` 优先）；技术栈 normalized-JS 缓存由 11.5 s 降至 28 ms（5,642 个全局变量）；`chrome_storage` IndexedDB 精确 `get` 与版本化 export / import；HAR timing 求和与 base64 保真；稳定快照 TTL 边界测试在高负载下的时序抖动。
- **可靠性**：录放检查点 / keepalive 与重启恢复、冷启动触发器缓冲、网络捕获 keepalive / 启动串行化、CDP 会话按标签页互斥、聚合结果预算；工具集 session-storage 采用 8 MiB 全局 / 3 MiB 单条目 LRU 预算，并在超限时上抛错误；代理池轮换 alarm 仅在存在可轮换且被使用的池时创建；GIF 录制在标签页关闭时停止并释放资源。
- **界面与主题**：深色主题重设计采用暖中性（warm-neutral）语义色板，覆盖 popup、侧边栏、工具集、工作流、builder、welcome 与安装页，并逐项校验 WCAG AA/AAA 对比度；popup 为原生全幅画框（无内圆角轮廓与 inset 描边环），统一圆角令牌，修复 popup / sidepanel / toolkit / builder / welcome / install 的双重边框、teleported 深色对话框、焦点环裁剪、粘性表头与滚动条角落问题，保留主题化根背景与 `color-scheme`、透明滚动条角落与菜单 / 对话框抬升表面。界面支持中文 / English 运行时切换（`uiLocale`，默认 `zh-CN`；popup、侧边栏及注入脚本提示文案统一本地化）。包含发包工作台「原始报文」实时同步（基础模式字段与环境变量编辑即时刷新预览，原始模式仍以原始报文为准），以及 `chrome_screenshot` 默认不落盘（`savePng` 默认 `false`）、只读模式允许截图（强制 `savePng:false`，显式 `true` 拒绝）与 Agent 截图指引。
- **Logo 与图标**：原创「Prism Bridge · 棱镜霁桥」Logo（v4）——透明背景上的霓虹彩虹拱桥连接两端带白色内窗的浏览器窗口节点（左青、右紫），暖色太阳带金色轮廓与光晕，点状桥面配端锚光球；无深色方块底板或不透明矩形，在浅色、深色与棋盘格背景上均清晰可辨；提供 1024×1024 主文件 `app/chrome-extension/assets/logo/logo.png` 与 16 / 32 / 48 / 96 / 128 px PNG 图标，可用 `python3 scripts/generate-logo-icons.py` 重建；运行脚本会在本地生成预览与边缘检查图（`delivery/ui-redesign/logo/`，不纳入 Git）；popup 与安装页头部使用小号品牌 Logo。
- **UX**：主文字对比度由 3.12:1 提升至 5.5:1；工具集吸底保存栏；主题切换支持 auto / light / dark；builder 工具栏响应式；搜索补充 aria-label；清理英文残留。

---

## 7.5 基线能力补充（表单 / 投影 / 审计 / 点击 / 截图）

当前版本对照 qiksy-mcp 与 yolo-chrome-mcp 的实测基线，在不增加工具数量的前提下补充以下能力：

- **`chrome_fill_form`**：`fields:[{label|name|selector|ref,value,action}]`、`fillJson:{"标签":"值"}`（`"Label#2"` 选择重复标签，`"click"` 点击）、`probe:true`、`dryRun:true`、`advance:{label|selector|ref}`。支持原生控件、contenteditable、ARIA combobox / listbox、Radix / MUI / Ant / react-select、滑块与日期类输入；标签解析覆盖 label[for]、包裹 label、aria-label / labelledby、placeholder 与 name，存在歧义时返回候选。
- **字段投影**：`chrome_read_page`、`chrome_get_web_content`、`chrome_console`、`chrome_network_capture`、`chrome_network_request`、`chrome_page_audit`、`chrome_detect_tech`、`chrome_storage` 支持 `select:["items[].name"]` / `omit`；未命中的选择路径会在 `[projection]` 文本块中回报可用字段名。
- **`chrome_page_audit`**：新增 `action:"frames"`（iframe 同源 / 跨域可达性）与 `action:"collect"`（按 selector / role / nameContains 提取 text / value / name / role / tag / selector / href / state / geometry / attr / style，字段值含密码在内均原样返回，不做脱敏）；`engine:"axe"`（默认）使用 axe-core 4.14.1 的 WCAG 2.1 A/AA 规则，失败时回退到内置 lite。
- **`chrome_click_element`**：新增 `label` / `role` / `nth` / `caseInsensitive`，按可访问名称一次查找并点击；`strategy:"events"|"native"|"events+native"` 可处理 Polymer / lit 等“事件点击只选中、不使表单变脏”的页面；`trusted:true` 走 CDP `Input.dispatchMouseEvent` 产生 `isTrusted=true` 点击（仅顶层 frame，DevTools / 调试器占用时返回明确错误；需要时会临时激活目标标签页，并在点击后恢复）。
- **`chrome_read_page`**：交互节点行尾仅在为真值时输出 checked / selected / expanded / pressed / required / readonly / focused。
- **`chrome_screenshot`**：新增 `format:"png"|"jpeg"` 与 `quality:1-100`。
- **Agent 上手**：`pnpm agent:init -- --dir <项目>` 写入 `.claude/chromabridge.md`，并可向 `CLAUDE.md` / `AGENTS.md` 追加标记块（`<!-- chromabridge:begin -->` / `<!-- chromabridge:end -->`）；旧版 `.claude/chrome-mcp-plus.md` 与旧标记会自动迁移；不修改全局 Claude 配置。

## 7.6 多开隔离浏览器实例（最多 8 个）

`chrome_background_browser` 支持一次启动多个互不共享 Cookie / 登录态的实例：

```json
{ "action": "start", "count": 2 }
```

- 每个实例拥有独立进程、独立 profile 与唯一 `instanceId`；使用该 id 作为 `instanceId` 进行路由（多个实例同时运行时不要依赖 `"background"` 默认路由）。
- 默认均为临时实例：停止、空闲超时、崩溃或转发器关闭时会删除临时 profile；目录仅位于系统临时目录下的 `chrome-mcp-plus/instances/<id>`。
- 需要保留时：`{ "retainProfile": true }` 会保留至 `~/.config/chrome-mcp-plus/profiles/instance-<id8>`；`{ "profile": "qa" }` 使用命名持久 profile（count>1 时生成 `qa-1..qa-N`）。
- `mode` 仅影响可见性：`private` 默认无头，`regular` 可见；持久化必须显式传入 `profile` 或 `retainProfile`。
- 停止：`{ "action": "stop", "id": "<uuid>" }` 或 `{ "action": "stop", "all": true }`；`status` 与 `chrome_list_instances` 会返回 `backgrounds[]`。后台浏览器启用但无法启动时，省略 `instanceId` 的调用会直接报错（fail-closed），返回结果或错误附带 `effectiveInstanceId` 与 `fellBack`；显式传入 `instanceId:"user"` 才会操作用户浏览器。

## 7.7 多实例加固与 tools/list 缓存

- `start count:N` 默认以并发 2 启动实例（`CHROME_MCP_START_CONCURRENCY=1-4` 可调）；失败批次会回滚；关闭时 `disposeAll` 先并行 SIGKILL，再以共享 1 s 截止时间清理，多实例停止不再串行阻塞。
- 重复的命名 profile 会直接返回 in-use 错误；停止未知 id 会返回 not-found，不再静默成功。
- `CHROME_MCP_TOOLS_CACHE_MS` 控制 stdio 代理的 `tools/list` 缓存（默认 10000，0 关闭）；转发器自己持有 hub 时，`tools/list` 走进程内快路径（首次约 2–5 ms，重复约 1–2 ms），复用外部 hub 时走 HTTP 并缓存。
- 已发布流程生成的动态工具探测上限为 1.2 s，失败或超时后在 10 s 冷却内返回旧缓存；动态流程仍受 12 KiB 总预算、每流程 8 变量 / 10 枚举值限制，避免撑大 `tools/list`。

## 8. 用户脚本

入口：popup → 更多功能 → 用户脚本，在浏览器右侧边栏中打开（不再单独打开标签页）；也可通过侧边栏导航菜单切换到「用户脚本」。若点击后未打开，请确认扩展已正确加载，并在 `chrome://extensions` 重新加载后重试。

页面右上角提供「静默执行」开关，**默认关闭**：脚本匹配并执行完成后，会在页面右上角显示提示。开启后不再弹出该提示；设置保存在 `chrome.storage.local`，对所有用户脚本（含内置脚本）生效。

每个脚本包含：

- **名称 / 启用**：停用后不再自动触发，也不能从列表中运行。
- **顺序**：按住整行（或左侧 `⠿` 手柄）拖动，整项会浮起并跟随指针，其他脚本实时让位；松手后自动保存。数值越小越先执行。多个脚本触发条件相同时，按顺序依次执行。
- **触发方式**：
  - `URL 匹配模式`：Chrome 匹配模式，例如 `*://*.example.com/*`，多个用逗号或换行分隔。
  - `URL 包含`：URL 中出现指定文本时触发。
  - `URL 正则`：URL 匹配正则表达式时触发。
  - `仅手动`：仅在管理页点击「运行」时执行。
- **执行时机**：文档开始 / 文档结束 / 空闲时。
- **代码**：在页面 MAIN world 执行，支持 `await`；`location`、`document` 与页面全局变量均可直接使用。

手动运行会作用于「最近一次实际浏览的页面」，而非管理页本身；也可在其他脚本或工具中通过消息传入 `tabId`。

内置脚本 **CSDN 去广告与免登录**（`*://*.csdn.net/*`，默认停用，需要时在「用户脚本」中开启）：

- 隐藏（`display:none!important`，保留节点）Kunpeng 广告体系（`[id^="kp_box"]`、`kp_bos_swiper`）、首页 / 博客顶部横幅、文章页左右侧边广告、固定背景广告、刮刮乐 / 1024 活动、VIP 动效、代码块「领2年VIP」按钮、相关推荐，以及历史版本的百度 / Google 联盟广告位；
- 隐藏 `kunpeng-sc.csdnimg.cn`、`pos.baidu.com`、`cpro.baidu.com`、`googlesyndication` 等广告 iframe；
- 隐藏正文中「本文还有配套的精品资源，点击获取」下载推广；
- 隐藏登录弹窗与遮罩，解除未登录时的全文隐藏 / 展开限制；广告节点仅隐藏不删除，避免 CSDN 自身脚本向已删除节点 append 导致首页部分内容丢失；
- 在 `.csdn.net` 下写入一个 24 小时 cookie（`__cmp_us_last`）记录最近的**博客页**；被跳到 `passport.csdn.net` 时自动返回该页（30 秒内只回跳一次，避免循环）。仅 `blog.csdn.net` 写入该 cookie，避免首页 / 搜索页在后台覆盖导致回跳失效。
- 内置脚本标记为「内置」：保留用户的启用状态与顺序，但代码会随扩展版本自动更新至最新。

内置脚本 **网页复制限制解除**（`*://*/*`，默认停用，需要时在「用户脚本」中开启）：

集合了四款常见“复制解锁”扩展的做法：

- 全局强制 `user-select:text !important`，并将页面中 `user-select:none`（含内联 `!important`）的文本节点改回可选；
- 清空 `html/body/document` 与各元素上的 `oncopy/oncut/onpaste/oncontextmenu/onselectstart/ondragstart/onmousedown/onmouseup` 等内联钩子，并持续监听新增节点；
- 在 window 捕获阶段拦截 `copy/cut/paste/contextmenu/selectstart/dragstart/beforecopy/beforecut/beforepaste`，以及 Ctrl/Cmd+C/A/X 的 `keydown`，**仅阻止页面脚本，不影响浏览器原生复制、选择与右键菜单**；
- 选中文字后右上角出现「复制选中内容」浮动按钮（Shadow DOM，4 秒自动消失），点击后通过 Clipboard API 复制，失败时回退到 `execCommand('copy')`；
- 隐藏常见的 `#_copy`、`#select-tooltip`、`#sfModal`、`.modal-backdrop`、`reader-helper` 等第三方复制工具 / 遮罩。

开启后对所有网站生效，建议仅在需要复制受限内容的站点临时开启。

每次脚本匹配并执行完成后，页面右上角会出现一个不拦截操作的迷你提示（约 2.6 秒后自动消失）：成功显示「已匹配并完成执行」，出错显示「执行失败」。

**与元素标注联动**：在「元素标注管理」中编辑或新增标注时，可选择「标记处理」：

- 隐藏元素 / 移除元素 / 点击元素 / 修改文本；
- 保存后自动生成用户脚本「标注: <标注名>」，触发条件取自标注的 URL 匹配方式；
- 可在「用户脚本」中继续调整顺序、停用或编辑；删除标注会同时删除对应脚本。

执行后端：优先使用 Chrome 原生 `chrome.userScripts`（Chrome 120+；部分版本需要在扩展详情页开启「允许用户脚本」）。如果当前浏览器不提供该 API，会自动回退到调试器注入，页面顶部可能出现调试提示；此时若 DevTools 已占用调试器，自动触发可能失败，手动运行会返回明确错误。

---

## 8.1 用户脚本文件格式（.user.js）与篡改猴（Tampermonkey / 油猴）脚本导入

内置脚本（CSDN 去广告与免登录、网页复制限制解除）同样以 `.user.js` 格式维护，导出后可直接在油猴 / 暴力猴中使用，也可作为编写示例。

除在管理器中手写脚本外，霁桥（ChromaBridge）还支持**导入并运行篡改猴（Tampermonkey，中文常称油猴）/ Greasemonkey / Violentmonkey 格式的 `.user.js` 脚本**：一个 `// ==UserScript==` 元数据块加上普通 JavaScript。导入与导出均不会执行代码；解析出的元数据与请求的权限会先展示供确认。完整兼容范围与差异见 [`插件编写手册.md`](https://github.com/YZBRH/ChromaBridge/blob/main/docs/USERSCRIPT_GUIDE_zh.md) 第 9 节。

### 导入

- 入口：侧边栏「用户脚本」→「导入」。可一次选择多个 `.user.js` 文件（单文件 2 MB、一次最多 20 个），也可将文件内容直接粘贴到文本框。
- **从链接安装**：访问以 `.user.js` 结尾的 http(s) 链接或下载此类文件时，会打开扩展内置的安装确认页，展示名称、版本、匹配规则、依赖、权限、警告与源码预览，并可选择安装后立即启用。安装页抓取脚本 URL 时不携带 Cookie；需要登录才能下载的脚本，请先在普通标签页下载到本地再导入。
- **导入的脚本默认停用**：需在列表中手动开启后才会自动匹配执行；导入时按文件顺序追加到列表末尾。
- 导入前会展示解析结果：`@name`、`@namespace`、`@version`、`@description`、`@author`、`@homepageURL`、`@icon`、`@match` / `@include` / `@exclude` / `@exclude-match`、`@run-at`、`@grant`、`@connect`、`@require` / `@resource`、`@noframes`。无法识别或不支持的条目会作为警告列出。
- 没有 `// ==UserScript==` 元数据块时，整段文本会作为代码导入，并默认标记为「仅手动」。
- 既没有 `@match` 也没有 `@include` 的脚本，同样按「仅手动」处理。

### 导出

- 支持按单个脚本导出，也支持一次导出全部脚本。
- 导出文件为自包含的 `.user.js`（文件名取自脚本名），可直接拖入 Tampermonkey / Violentmonkey 使用。
- 仅手动的脚本会带上私有标记 `@chrome-mcp-plus-manual`，Tampermonkey 等管理器读取后不会自动运行；重新导入霁桥时也保持仅手动。
- 导出会写入 `@chrome-mcp-plus-order` 保存排序；没有 grant 时写入 `@grant none`，`allFrames` 为 false 时写入 `@noframes`。

### 支持的元数据

`@name`（含 `@name:xx` 本地化）、`@namespace`、`@version`、`@description`、`@author`、`@homepageURL`、`@icon` / `@iconURL` / `@defaulticon`、`@match`、`@include`（glob 或 `/regex/`）、`@exclude`、`@exclude-match`、`@run-at`、`@grant`（旧式 `GM_xxx` 与新式 `GM.xxx`）、`@connect`、`@require`、`@resource`、`@noframes`，以及本扩展私有元数据：

- `@chrome-mcp-plus-order`：初始排序值（数值越小越先执行）；
- `@chrome-mcp-plus-manual`：标记为仅手动运行。

### 支持的 GM API

完整清单、参数说明与示例见 [`插件编写手册.md`](https://github.com/YZBRH/ChromaBridge/blob/main/docs/USERSCRIPT_GUIDE_zh.md)（本仓库 `docs/USERSCRIPT_GUIDE_zh.md`；发布整合包内文件名为 `插件编写手册.md`）。概览如下：

- 存储与监听：`GM_getValue` / `GM_setValue` / `GM_deleteValue` / `GM_listValues`、批量 `GM_getValues` / `GM_setValues` / `GM_deleteValues`、`GM_addValueChangeListener` / `GM_removeValueChangeListener`（区分本页与其他页 / 帧）；
- 依赖与资源：`@require` 按顺序先执行，`GM_getResourceText` / `GM_getResourceURL`（依赖缓存 7 天、单个上限 10 MB）；
- 网络：`GM_xmlhttpRequest`（文本 / JSON / ArrayBuffer / Blob / Document、上传与下载进度、超时与中止、`@connect` 白名单）、`GM_download`（系统下载、路径清理、进度与中止）、`GM_webRequest`（cancel / skip / redirect / modify）；
- 浏览器集成：`GM_cookie`（仅限同源主机、其父域或 `@connect` 允许的主机，必须带 `url` 或 `domain`，不支持无范围读取全部 Cookie）、`GM_getTab` / `GM_saveTab` / `GM_getTabs`、系统 `GM_notification`（标题 / 正文 / 图标 / 超时 / 进度；`buttons` 当前未透传）、`GM_openInTab`（含关闭回调）、`GM_addStyle` / `GM_addElement`、`GM_setClipboard`（文本 / HTML）、`GM_registerMenuCommand` / `GM_unregisterMenuCommand`；
- 其他：`GM_info`（含 `scriptMetaStr` 等）、`GM_log`、`unsafeWindow`、`window.onurlchange`，以及 Promise 化的 `GM.*` 命名空间。

### 不支持的元数据与 API

- 自动更新：`@updateURL` / `@downloadURL` 会被忽略，本扩展不自动更新第三方脚本；同名同 namespace 重新导入会原地更新。
- 脚本与 GM 存储的云同步。
- Tampermonkey 的后台脚本语义（如 `@background`）。
- 无隔离沙箱：脚本以页面 MAIN world 权限运行，`@connect` 仅约束扩展代发的请求。

遇到不支持的 `@grant` 时，导入会给出警告，调用对应 API 会报错。

### 执行模型

- 脚本在页面 **MAIN world** 执行，可直接访问 `document`、`location` 和页面全局变量。
- 使用 GM_* API 的脚本需要 GM 转发器 content script：仅在存在已启用且带 `@grant` 的自动脚本时注册；手动运行 GM 脚本前会临时注入。没有 GM 脚本的页面不承担这部分开销。
- 导入脚本默认在所有 frame 运行（与 Tampermonkey 一致），除非元数据包含 `@noframes`；手动运行同样遵循 `@noframes` / allFrames 设置。原生 `chrome.userScripts` 与调试器兼容模式均支持多 frame；但调试器回退后端的自动运行仅由顶层 frame 导航触发，后续子 frame 单独导航不会重新触发。
- 手动运行会跳过 URL 匹配（`@match` / `@include` / `@exclude` 不生效），并按当前列表排序执行；手动运行同样保留脚本声明的 `@grant` 与 allFrames 设置。
- GM 桥接仅接受来自本扩展内容脚本的消息，并校验脚本鉴权、来源与 `@grant`；未声明对应 grant 的 GM 调用会被拒绝。通过 `chrome_user_scripts` 保存的匹配规则、`@connect`、`@require` / `@resource` URL 会经过来源策略校验。

### 安全提示

- GM 桥接是**兼容层，而非页面无法绕过的沙箱**：脚本本身在页面 MAIN world 运行，拥有与页面同等的权限；页面脚本也能观察到桥接消息。
- 导入第三方脚本前，请先阅读代码与请求的权限，确认无误后再启用。
- `@connect` 仅限制 `GM_xmlhttpRequest` 的跨域目标与 `GM_cookie` 的访问范围，不限制脚本直接使用页面的 `fetch` / `XMLHttpRequest`，也不限制 `GM_download`。
- `@grant none` 时不注入 GM 兼容层，`GM_*` / `GM_info` / `unsafeWindow` 均不可用。

---

## 8.2 Web 工具集

入口：侧边栏右下角「切换页面」菜单 →「更多功能」→ 网络调试 / 技术栈识别 / 代理 / WebRTC 隐私，或 popup「更多功能」中的对应模块按钮；也可直接打开 `sidepanel.html?tab=toolkit`（可追加 `&toolkit=network|tech|proxy|privacy` 直达模块）。「更多功能」中的八个入口（网页编辑 / 元素标注 / 标注管理 / 用户脚本 + 四个工具模块）均可拖拽，或聚焦后按 Alt+上下方向键调整顺序，模块相对顺序会同步到「切换页面」菜单。已启用的入口仅在右上角显示小圆点，标题栏汇总启用数量。完整说明见仓库 `docs/WEB_TOOLKIT.md`。

| 模块        | 能力                                                                                                                                                              | 默认 |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 技术栈识别  | Wappalyzer 社区指纹库（7,699 项 + 自有指纹；HTML / meta / 脚本 / DOM / Cookie / 响应头 / JS 全局变量 / XHR），显示版本与分类                                      | 开启 |
| 网络调试    | 多 profile：请求头（含 User-Agent 预设）、响应头 / 重定向、常用预设、CDP 拦截、发包工作台（参数 / 请求头 / 包体、cURL、原始报文、响应、历史）；站点分组与匹配范围 | 关闭 |
| 代理        | Proxifier 风格：代理服务器 + 分流规则；代理池支持轮询 / 随机轮换、FOFA 拉取与测活；HTTP / SOCKS4 / 5 + 认证，出口 IP 测试                                         | 关闭 |
| WebRTC 隐私 | `webRTCIPHandlingPolicy` + 页面级屏蔽（支持探测 / 设备枚举 / 附加对象）+ 本地 ICE 泄露检测；外链 browserleaks.com/webrtc                                          | 关闭 |

- 顶部「全部暂停」会临时清空规则、恢复系统代理与默认 WebRTC 策略并注销注入脚本，配置保留。
- **回环保护**：网络规则默认排除 `localhost` / `127.0.0.1`，代理生成的 PAC 始终让回环地址直连，避免切断 MCP 桥接。
- **站点分组**：仅维护名称 / 启停 / 顺序与域名 / IP 清单，供「匹配范围」与 User-Agent 的站点定向复用。
- **User-Agent 即请求头**：在「规则 → 请求头」表格中直接编辑 `User-Agent` 行，或在「预设」页的 User-Agent 区域选择 374 条预设，自动写入当前配置的 `User-Agent` 请求头（`set`）并启用网络规则；命中站点会同步页面 `navigator`（可在「规则 → 请求头」关闭）。`append`、`remove` 语义与普通请求头一致。
- **匹配范围**：未选择任何站点分组时全局生效；选择分组后，请求头 / 响应头 / 重定向仅作用于这些分组；选择清单为 `*` 的分组同样等同于全局。URL 过滤使用与 DNR 相同的 `*` / `^` / `||` / `|` 语义。
- **旧版设置**：检测到旧版全局 / 分组 UA 仍启用时，「请求头」区会显示清理入口；请求头与旧设置并存时以请求头优先。
- **未保存提示**：UA / 规则改动后，标题旁显示「未保存」，切换模块或关闭侧栏前请先保存；「全部暂停」与预设应用也会先校验空全局 UA。
- **代理分流**：规则按顺序匹配域名 / IP；动作选择「代理」后，可统一选择默认代理、任一代理服务器、链式代理或代理池。新建配置自带普通规则「默认」（动作直连、清单 `*`），可编辑 / 排序 / 删除。支持 `*` 通配与 IPv4 CIDR。
- **链式代理**：按顺序配置 2–10 跳（HTTP / HTTPS / SOCKS4 / SOCKS5，支持逐跳认证）。浏览器单次连接仅支持一个代理，链由转发器建立本地中继完成，需要转发器运行并完成配对；不可用或未配对时按规则熔断阻断，并在代理状态中明确提示。中继默认要求每中继随机 `Proxy-Authorization` 凭据（扩展通过 `chrome.webRequest.onAuthRequired` 自动提供）；旧扩展 + 新转发器请同时升级，或设置 `CHROME_MCP_PROXY_RELAY_AUTH=0`（`false` / `off`）临时关闭。
- **代理池**：可建立多个池，成员支持 `http/https/socks4/socks5://[user:pass@]host:port`；支持手动 / 轮询 / 随机策略，自动轮换间隔为 30 秒–15 分钟。可作为规则出口或默认出口；「用此池代理全部流量」会修改默认 `*` 规则。支持「删除失效（N）」批量清理。FOFA 页可填写 API Key、国家 / 地区（50+）与语法，按分页游标从新页拉取并跳过已有成员，测活前 20 条。
- **测试配置**：可自定义出口测试地址与测活超时（500–60000 ms）。代理启用时网页顶部显示代理提示（可单页关闭），扩展自身请求也走代理，WebRTC 防护继续生效。
- **发包工作台**：网络调试「发包」页支持参数 / 请求头 / 包体、读取当前页、拆分参数、cURL 导入导出、原始 HTTP 报文、响应查看 / 复制 / 另存为与会话历史；URL 旁可切换 HTTP / HTTPS，原始报文未写协议时按该选择发送。基础模式下编辑 URL、方法、参数、请求头、包体或环境变量时，**「原始报文」预览立即同步更新**；原始模式下可直接编辑报文并以报文为准，切回基础模式后按字段重新生成。cURL 导入与 curl 语义对齐（`-G/-I/-X`、`--json`、`--url-query`、`--data-urlencode`、`-r`→Range、认证优先级等），重复查询参数按行保留，无法复现的选项会明确提示。
- **WebRTC 增强**：可屏蔽 WebRTC 支持探测、设备枚举与附加对象；「检测泄露」在本地收集 ICE 候选并标注内网 / 公网，外链使用 `https://browserleaks.com/webrtc`。
- **技术栈展示**：按分类分组，优先显示 Wappalyzer 官方技术 Logo（按需加载，失败回退首字母）、版本与置信度圆点；点击可查看详情与官网。识别证据新增 CSSOM（含开放 Shadow DOM）、同源探测、`robots.txt` 与资源 / 影子 DOM，可识别仅靠 CSS 暴露的框架（如 Tailwind / NextUI / HeroUI / MUI）以及 Magento、Shoporama 等；响应头按 Chrome `documentId` 变体合并，结果按文档快照隔离，扫描分批并受时间预算限制。已知限制：DNS 与证书颁发者证据尚未接入。
- 权限：`proxy` 与 `webRequestAuthProvider` 随扩展固定授予；`privacy` 仅在启用 WebRTC 模块时由侧边栏按需申请。
- 修改 UA / 请求头 / WebRTC 后，需刷新目标页面，才能使页面内脚本与后续请求保持一致。
- 请求头「预设」提供移除安全限制、CORS 全放开、禁止缓存、伪造来源与 IP、安全头加固、强制 HTTPS 等一键规则；「拦截」基于 CDP Fetch，支持手动劫持 / 自动放行、按 URL 的劫持规则、排除域名与方法 / 资源类型过滤，左侧编辑请求，右侧查看 / 改写响应，可转发、丢弃或伪造响应。
- 发包工作台可勾选「在网页中打开响应」，发送后直接把响应渲染到网页；报文字段带 Yakit 风格语法高亮。支持批量转发 / 丢弃、未应用配置重启提示与草稿恢复；原样放行会保留重复响应头，非 http(s) 请求不入队。
- WebRTC 模块的「一键测试 WebRTC」会新开标签页打开 `https://browserleaks.com/webrtc`，用于快速确认 IP 策略是否生效。
- 代理密码以明文保存在扩展本地存储中；拦截会在目标标签页附加调试器（页面顶部出现调试提示），用完请停止。
- 本版扩展包包含约 2.5 MB 的本地指纹资源（技术栈指纹库与 UA 预设），扩展解压后约 8.61 MB；来源与许可见 `THIRD_PARTY_NOTICES.md` 与 `LICENSES/`。

---

## 9. 常见问题

**Q1：转发器启动即退出，提示 Missing pairing token**
当前版本中 token 为必填项。按第 2 节生成，推荐通过 `CHROME_MCP_BRIDGE_TOKEN` 传入；也支持 `--token`。

**Q2：popup 显示「配对码不匹配」**
扩展中保存的 token 与转发器当前 token 不一致。使用同一个值重新填写并连接；若转发器更换了 token，需要重启转发器后在 popup 中输入新值。

**Q3：popup 显示「转发器身份验证失败」**
连接到的服务无法证明其知晓 token，通常是有其他进程占用了端口。确认转发器正在运行且端口一致；必要时结束占用进程后重启。

**Q4：popup 一直显示未连接**

1. 确认扩展 ID 为 `cdkefhjjhbjddbbgginjcefgiamkkghp`。
2. 确认转发器进程正在运行，且端口一致（默认 12307）。
3. 自行构建的扩展若更换了 ID，需要为转发器添加 `--allow-origin chrome-extension://<新ID>`。

**Q5：更新扩展后行为没有变化**
Chrome 会缓存未打包扩展的 service worker。请到 `chrome://extensions` 点击「重新加载」，或使用全新 profile。

**Q6：能否与上游 mcp-chrome 同时安装？**
可以。扩展 ID 与 MCP 端口均不同，但两者都使用 `chrome.debugger`，同时操作同一标签页会发生冲突；建议同一时间仅启用一个工具链。

**Q7：省略 `instanceId` 的调用报「Background browser could not start」**
当前版本默认路由采用 fail-closed 策略：后台浏览器启用但无法启动（扩展路径缺失、品牌版 Chrome 忽略 `--load-extension`、Linux root 未设置 `CHROME_MCP_BACKGROUND_NO_SANDBOX=1` 等）时，不再静默改用用户浏览器。请按提示设置 `CHROME_MCP_EXTENSION_PATH` / `CHROME_MCP_BROWSER_PATH`（优先使用 Chromium 或 Chrome for Testing），或显式传入 `instanceId:"user"`，或使用 `--no-background` / `CHROME_MCP_BACKGROUND=0` 启动转发器。错误或结果中的 `effectiveInstanceId` 与 `fellBack` 可帮助确认实际路由。

**Q8：升级后链式代理连接被拒（407 / Proxy Authentication Required）**
当前版本转发器本机中继默认要求每中继随机 `Proxy-Authorization` 凭据，由新版扩展通过 `chrome.webRequest.onAuthRequired` 自动提供。若仍在使用旧扩展，请同时升级扩展；临时兼容可设置 `CHROME_MCP_PROXY_RELAY_AUTH=0`（也接受 `false` / `off`）后重启转发器。

**Q9：只读模式下 `chrome_screenshot` / `chrome_network_capture export_har` 的行为**
当前版本只读模式的默认范围如下：`chrome_screenshot` 在只读模式下可用，但 `savePng` 被强制为 `false`（默认本就不落盘），显式 `savePng:true` 会被拒绝；PDF、脚本执行、网络捕获（含 HAR 导出）、性能追踪与写操作默认拒绝，需要时在策略中通过 `allowedTools` 显式放行对应工具；`chrome_page_audit action:"focus"` 也会被拒绝，需通过 `allowedTools` 放行。只读模式不强制 `raw` / `redact` 参数，也不对结果做脱敏或遮蔽（`chrome_storage`、网络捕获等按原值返回）。

**Q10：安全边界**

- 转发器仅监听 `127.0.0.1`，校验扩展 Origin，并要求 token 双向证明；hub 复用前校验策略参数，`--reuse-hub` 才会接受运行中 hub 的策略；遗留未注册工具名与 `disabledTools` 在分发前强制执行（含批量 / 后台子调用）。
- 桥接文件读写限制在固定根目录 / 白名单，并以 `realpath` 校验；下载仅允许 https 且拒绝私有或保留地址（防路径穿越与 SSRF）；CORS 精确匹配 Origin 并拒绝 `null`，扩展消息校验发送方 id 与来源；hub 先验证身份再交出 token；暂存 HAR / trace 按原始内容保存。
- 后台浏览器不继承任何 `CHROME_MCP_*` 环境变量；Linux root 下需显式设置 `CHROME_MCP_BACKGROUND_NO_SANDBOX=1` 才会关闭 Chrome 沙箱。
- 链式代理本机中继默认要求每中继随机凭据（`CHROME_MCP_PROXY_RELAY_AUTH=0` 可临时关闭）；旧扩展与新转发器需同步升级。
- token 不落盘（转发器侧），也不在 WebSocket 上明文传输，仅传输绑定 nonce 的 HMAC 证明。
- 端口被占用时，冒充者只能看到一次客户端证明，收不到任何排队消息或工具调用。
- MCP HTTP 端点（`/mcp`、`/sse`、`/messages`）同样要求配对码，仅接受 `Authorization: Bearer <配对码>`（URL 中的 `?token=` 不再生效）；仍建议仅监听本机，不要暴露到局域网。
- `--any-origin` 仅用于开发调试。

---

## 10. 升级 / 卸载

- **升级扩展**：解压新包覆盖原目录 → 在 `chrome://extensions` 点击「重新加载」。
- **升级转发器**：替换 `.mjs` 文件；MCP 客户端中的 `CHROME_MCP_BRIDGE_TOKEN`（或 `--token`）保持不变。
- **v1.0.2 版本说明**：v1.0.2 是 v1.0.1 之后的安全与稳定性增强版本；manifest、转发器 `PRODUCT_VERSION` 与所有包版本统一为 `1.0.2`。扩展 ID `cdkefhjjhbjddbbgginjcefgiamkkghp`、默认端口 `12307`、`CHROME_MCP_*` 环境变量、`~/.config/chrome-mcp-plus/` 配置与 profile 路径，以及旧 CLI 兼容别名均保持不变。配对码、策略设置、后台 profile 与用户脚本数据自动沿用；由于工具 schema、instructions 与只读策略位于转发器侧，请成对替换扩展与转发器。工具结果与捕获数据原样返回，请按敏感数据处理。更名前的 Agent 指南文件（`.claude/chrome-mcp-plus.md`）与标记块会在运行 `agent:init` 时迁移到 `.claude/chromabridge.md`。
- **卸载**：移除扩展 → 删除 `.mjs` 文件。不会注册 native messaging host，系统无残留注册项。
