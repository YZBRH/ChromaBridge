# 故障排除

霁桥（ChromaBridge）使用单文件转发器与配对码，不使用旧版的全局 `mcp-chrome-bridge`
安装、原生消息宿主或 `report` 命令；这些旧命令与日志目录均已不存在。唯一的诊断命令是
`doctor`，用于检测本机浏览器并输出配置建议。转发器将日志写入 stderr（常驻模式下显示在
终端，`--stdio` 模式下由 MCP 客户端捕获）。

## 快速检查

```bash
# 查看转发器参数与默认值
node chromabridge-bridge.mjs --help

# Node.js 版本（转发器运行时门槛为 Node.js 22+）
node -v

# 检测本机 Chrome/Chromium/Edge、版本与配置建议
# （设置 CHROME_MCP_BRIDGE_TOKEN 后，doctor 还会探测运行中的 hub 的扩展连接状态）
node chromabridge-bridge.mjs doctor
```

- 配对码至少 32 位十六进制字符（推荐用 `CHROME_MCP_BRIDGE_TOKEN`；`--token` 会出现在
  `ps`/进程列表中）。
- `/ping` 对运行中的 hub 始终返回 `pong`，即使扩展未连接；它不能用于判断扩展是否在线。
  应查看 popup 状态、带配对码运行 `doctor`，或调用 `/ask-extension`。
- 发布版扩展 ID 为 `cdkefhjjhbjddbbgginjcefgiamkkghp`。加载其他 ID 的开发构建时，应添加
  `--allow-origin <id>`（`--any-origin` 仅适用于本地开发）。
- 转发器默认监听 `127.0.0.1:12307`；使用 `--port <port>` 修改端口时，popup 中填写的端口
  必须一致。
- 扩展清单要求 Chrome/Chromium 116+。

## 常见启动失败原因

以下是较早的 `mcp-chrome` 版本与当前独立转发器常见的启动问题：

1. **扩展目录过期或不完整，或 ID 不匹配** —— 默认只接受 `cdkefhjjhbjddbbgginjcefgiamkkghp`。
   重新构建或解压后，应在 `chrome://extensions` 重新加载扩展（Chrome 可能缓存旧 service
   worker）；自定义开发 ID 需添加 `--allow-origin <id>`。
2. **旧版安装/原生消息宿主残留或端口被占用** —— 当前版本为独立转发器，不使用旧版
   native-messaging host 或 `report` 命令。确认没有其他进程占用 `12307`
   （`ss -ltnp | grep ':12307 '`），必要时修改 `--port`。
3. **托管浏览器无法启动** —— 品牌版 Chrome/Edge 可能忽略 `--load-extension`，浏览器或
   扩展路径可能缺失，Linux root 需要 `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`，无头模式不需要
   显示环境。先运行 `doctor`，再将 `CHROME_MCP_BROWSER_PATH`/`CHROME_MCP_EXTENSION_PATH`
   指向正确文件，或使用 `--no-background` 配合 `instanceId: "user"`。

## 配对 / 连接失败

### `Missing pairing token` 或 `Invalid CHROME_MCP_BRIDGE_TOKEN`

转发器缺少配对码或配对码不足 32 位十六进制字符时会拒绝启动。应生成配对码并通过环境变量
传入，以避免其出现在进程参数中：

```bash
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
CHROME_MCP_BRIDGE_TOKEN=<配对码> node chromabridge-bridge.mjs --stdio
```

在 popup 的「配对码」中输入同一个值，点击「保存并连接」。

### `invalid_proof` / 配对码不匹配

扩展已连接转发器，但配对码不一致。两边必须使用同一配对码（popup 会忽略空格/连字符并将
输入转为小写）。更换转发器配对码后，需要重启转发器并在 popup 中重新保存。

### `Chrome extension is not connected` / 工具超时

- 确认 popup 显示已连接，且转发器 stderr 出现 `Extension authenticated`。
- 核对 popup 端口与 `--port` 一致（默认 `12307`）。扩展主动连接
  `ws://127.0.0.1:<port>/bridge`。
- 确认扩展已启用且 service worker 正在运行。重新构建或重载解压扩展后，应在
  `chrome://extensions` 刷新（Chrome 可能缓存旧的 service worker）。
- 转发器只接受允许的扩展 Origin，参见上文的扩展 ID 说明。HTTP CORS 使用同一白名单
  （默认仅允许发布版 ID；开发构建可使用 `--allow-origin <id>` 或 `--any-origin`）。

### 端口被占用 / hub 复用

- `--stdio` 模式下，如果端口由另一个使用同一配对码的转发器占用，则复用该 hub。如果本次
  调用还传入策略、Origin 或后台浏览器参数，必须显式传入 `--reuse-hub` 才会复用，此时以
  运行中的 hub 策略为准。
- hub 模式（不带 `--stdio`）从不复用：停止另一个转发器或修改 `--port`。
- 如果端口被其他进程占用或无响应，转发器会提示使用 `ss -ltnp | grep ':12307 '` 查看并
  结束相应 PID，或改用其他 `--port`。

## 后台浏览器错误

托管后台浏览器默认启用（`--no-background` 或 `CHROME_MCP_BACKGROUND=0` 可关闭）。
省略 `instanceId` 时默认路由到它，并采用**失败即报错（fail-closed）**语义：无法启动时
直接返回可操作的错误，不会静默回落到已配对的用户浏览器。要使用已配对的用户浏览器，应显式
传入 `instanceId: "user"`，或使用 `--no-background` 启动转发器。

### `Unpacked extension directory not found`

设置 `CHROME_MCP_EXTENSION_PATH`（或 `--extension-path`）为包含 `manifest.json` 的目录
（发布包解压目录或构建输出 `app/chrome-extension/.output/chrome-mv3`）。未显式设置时，
转发器会搜索当前/脚本目录及若干 `~/.config`、`~/apps` 位置；不在仓库目录运行时建议显式
设置。

### `No Chrome/Chromium executable found`

设置 `CHROME_MCP_BROWSER_PATH`（或 `--browser-path`）为 Chrome/Chromium 可执行文件。
优先使用 Chromium 或 Chrome for Testing。运行 `node chromabridge-bridge.mjs doctor`
可列出检测到的浏览器与版本；如果只找到品牌版 Chrome/Edge，可安装 Chrome for Testing
（`npx -y @puppeteer/browsers install chrome@stable --path ./chrome-for-testing`）并将
`CHROME_MCP_BROWSER_PATH` 指向下载的可执行文件。

### `The background browser did not load the ChromaBridge extension` / 品牌版 Chrome

品牌版 Chrome/Edge 通过 `--load-extension` 启动时可能忽略该参数，尽管手动在
`chrome://extensions` 中加载扩展正常。后台浏览器应使用 Chromium 或 Chrome for Testing，
或使用 `--no-background` 并配合 `instanceId: "user"` 使用已配对的浏览器。

### Linux root 沙箱错误

在 Linux 上以 root 运行转发器时，需要显式启用无沙箱选项：

```bash
CHROME_MCP_BACKGROUND_NO_SANDBOX=1 CHROME_MCP_BRIDGE_TOKEN=<配对码> node chromabridge-bridge.mjs --stdio
```

优先使用非 root 用户运行转发器。

### `Regular (visible) mode requires a desktop session`

Linux 上没有 `DISPLAY`/`WAYLAND_DISPLAY` 时，应使用默认的 `private` 无头模式，或在图形
会话 / `xvfb-run` 下运行。`private` 模式不需要显示环境。

### 扩展已启动但在超时内未连接

确认扩展目录与转发器构建匹配、浏览器已加载扩展、配对码一致。查看转发器 stderr 中的
`[BackgroundBrowser]` 日志和末尾的浏览器 stderr 信息。

## 反检测 / stealth 模式

反检测是**显式开启**的选项，默认关闭。可在单次启动时传入
`chrome_background_browser {"action":"start","stealth":true}`，或使用
`--stealth` / `CHROME_MCP_STEALTH=1` 设为转发器默认值；可选配置
`timezone` / `locale` / `userAgent`（或 `CHROME_MCP_STEALTH_TIMEZONE` /
`CHROME_MCP_STEALTH_LOCALE` / `CHROME_MCP_STEALTH_USER_AGENT`、CLI
`--stealth-timezone` / `--stealth-locale` / `--stealth-user-agent`）。
`--no-stealth` 或 `stealth:false` 可显式关闭。

时区、locale 与 User-Agent 会做校验，避免被 Chrome 静默降级：`timezone` 必须是
合法 IANA 名称（如 `America/New_York`），`locale` 必须是 BCP 47 标签（如 `en-US`），
`userAgent` 必须是可打印 ASCII 且不超过 512 字符；以 `-` 开头的值会被拒绝，
避免 `--stealth-locale --no-stealth` 吞掉后续参数。CLI/环境变量非法时启动即报明确错误；
MCP `start` 参数非法时返回错误。

开启后的变化：

- 去掉 `--disable-gpu`，加入 `--disable-blink-features=AutomationControlled`；
- 将无头 `HeadlessChrome` User-Agent 替换为与平台一致的 Chrome UA（主版本从相邻的
  版本化安装目录或浏览器 `--version` 探测；Windows 上尝试安装目录版本子目录或
  PowerShell 读取文件版本；结果按路径缓存，无法获取版本信息时回退 `131`；可用
  `userAgent` / `CHROME_MCP_STEALTH_USER_AGENT` / `--stealth-user-agent` 覆盖）；
- 在常见桌面尺寸中随机化默认窗口大小，并在无头模式传入对应的 `--screen-info`，
  使 `screen.width/height`（含 `avail*`）与所选预设一致，不再停留在 `800x600`；
- 通过 `--lang` / `--accept-lang` 应用 locale，通过子进程 env `TZ` 应用时区
  （POSIX 有效；Windows Chrome 忽略 `TZ`）。

限制：托管实例仍使用独立临时 profile，不包含用户日常浏览器的登录态与 Cookie；无头
WebGL/GPU、TLS 与行为特征不会被伪装；无头模式下未激活（隐藏）标签页的
`outerWidth/outerHeight` 可能为 0，激活后才会稳定。品牌版 Chrome 的 `--load-extension`
限制仍然存在。`chrome_click_element` 的 `trusted:true` 通过 CDP
`Input.dispatchMouseEvent` 产生 `isTrusted=true` 点击（仅顶层 frame；若标签页被
DevTools/其他调试器占用会返回明确错误）；该路径不注入 `click-helper.js`，`coordinates`
不执行页面脚本而直接派发；selector/ref 坐标在 debugger 会话附加后才解析（有头模式下调试
infobar 会压缩视口）。无头 Chrome 只对活动标签页响应 CDP 鼠标输入，因此工具会临时激活
目标标签页、按 window 串行化可信点击、在 `finally` 中恢复原活动标签页（派发失败也会
恢复），激活失败会明确报错。若有头模式下 infobar 引起布局变化，待布局稳定后重试。高风控
站点优先使用 `instanceId: "user"` 驱动已登录的用户浏览器：不含托管自动化痕迹，但需要
扩展在线且不能无头运行。

## WSL2 / Windows Chrome

转发器运行在 WSL2、Chrome 运行在 Windows 时，只有在启用 WSL2 镜像网络（`.wslconfig` 中
`networkingMode=mirrored`，Windows 11 22H2+）或转发端口后，Windows Chrome 才能通过
`localhost` 访问转发器；也可以将转发器运行在 Windows 侧。

如果 WSL2 内没有安装 Linux Chromium，托管后台浏览器将无法启动（默认路由采用失败即报错
语义）。应在 WSL2 内安装 Chromium 并设置
`CHROME_MCP_BROWSER_PATH`/`CHROME_MCP_EXTENSION_PATH`，或使用 `--no-background` /
`instanceId: "user"` 使用 Windows Chrome 中的扩展。详见 README 的 WSL2 章节。

## 策略 / 只读 / 工具缺失

- 工具缺失可能来自 `--tool-profile minimal|core|full`（`CHROME_MCP_TOOL_PROFILE`）、
  `disabledTools`（`--disable-tool`）或只读模式（`--read-only` /
  `CHROME_MCP_READ_ONLY=1`）。
- 只读模式下，混合工具只暴露安全动作；例如 `chrome_page_audit` 隐藏或拒绝 `focus`，
  `chrome_network_capture` 的 `export_har` 需要由 `allowedTools` 显式允许。可使用
  `--allow-tool <name>` 或修改配置文件放行工具。
- 策略配置文件默认位于 `~/.config/chrome-mcp-plus/config.json`；可使用 `--config` 或
  `CHROME_MCP_CONFIG` 覆盖。CLI/环境变量的数组会替换文件中的数组。无效 JSON 会被忽略并在
  stderr 记录；应查看日志。
- Origin 规则只覆盖工具 URL 参数；重定向、子资源与页面 JS 触发的导航不受过滤。

## 上传、下载与文件

- 上传/追踪分析使用的本地路径必须位于 `<tmp>/chrome-mcp-uploads` 或
  `CHROME_MCP_UPLOAD_DIRS`（路径分隔符分隔）列出的目录内。
- 下载仅允许 `https://`，并拒绝 `localhost`/私有/保留/元数据地址（含 DNS 解析结果）。
- 工具需要本地文件时，应先将文件放入允许目录，或在启动转发器时将目录加入
  `CHROME_MCP_UPLOAD_DIRS`。

## 版本不一致 / 开发构建

在仓库中运行 `pnpm check:version` 可校验根 package.json、扩展、原生桥、shared 包版本与
构建出的扩展清单是否一致。修改源码后运行 `pnpm build:standalone`，再在
`chrome://extensions` 中重新加载扩展。构建 `chromabridge-shared` 后可用
`node scripts/generate-tools-doc.mjs` 刷新工具文档。

## 提交 Issue

报告时应提供：操作系统、Chrome/Chromium 与 Node.js 版本、转发器启动命令行（不得包含配对
码）、完整错误文本与转发器 stderr。不得包含配对码、Cookie 或私人页面内容。
