# 故障排除

霁桥（ChromaBridge）使用 **单文件转发器 + 配对码**，不再使用旧版的全局
`mcp-chrome-bridge` 安装、原生消息宿主、`doctor` 或 `report` 命令；这些旧命令与日志
目录均不存在。转发器将日志输出到 stderr（常驻模式下显示在终端，`--stdio` 模式下由
MCP 客户端捕获）。

## 快速检查

```bash
# 查看转发器参数与默认值
node chromabridge-bridge.mjs --help

# Node.js 版本（转发器运行时门槛为 Node.js 22+）
node -v
```

- 配对码至少 32 位十六进制字符（推荐用 `CHROME_MCP_BRIDGE_TOKEN`，也支持 `--token`）。
- 发布版扩展 ID 为 `cdkefhjjhbjddbbgginjcefgiamkkghp`。如果加载的是自定义 ID 的开发
  构建，请加 `--allow-origin <id>`（本地开发才可使用 `--any-origin`）。
- 转发器默认监听 `127.0.0.1:12307`；用 `--port <port>` 改端口时，popup 中填写的端口
  必须一致。
- 扩展清单要求 Chrome/Chromium 116+。

## 配对 / 连接失败

### `Missing pairing token` 或 `Invalid CHROME_MCP_BRIDGE_TOKEN`

转发器缺少配对码或长度不足（至少 32 位十六进制）时会拒绝启动。生成并推荐通过环境变量
传入（不出现在进程参数中）：

```bash
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
CHROME_MCP_BRIDGE_TOKEN=<配对码> node chromabridge-bridge.mjs --stdio
```

在 popup 的「配对码」中输入同一个值，点击「保存并连接」。

### `invalid_proof` / 配对码不匹配

扩展已连到转发器但配对码不一致。请确保两边使用同一个配对码（popup 会忽略空格/连字符并
转小写）。更换转发器配对码后，需要重启转发器并在 popup 中重新保存。

### `Chrome extension is not connected` / 工具超时

- 确认 popup 显示已连接，且转发器 stderr 出现 `Extension authenticated`。
- 核对 popup 端口与 `--port` 一致（默认 `12307`）。扩展主动连接
  `ws://127.0.0.1:<port>/bridge`。
- 确认扩展已启用且 service worker 正在运行。重新构建/重载解压扩展后，在
  `chrome://extensions` 点击刷新（Chrome 可能缓存旧的 service worker）。
- 转发器只接受允许的扩展 Origin，参见上面的扩展 ID 说明。

### 端口被占用 / hub 复用

- `--stdio` 模式下，如果端口由另一个证明了同一配对码的转发器占用，会复用该 hub。如果
  本次调用还带了策略、Origin 或后台浏览器参数，必须显式传 `--reuse-hub` 才会复用，
  此时以正在运行的 hub 策略为准。
- hub 模式（不带 `--stdio`）从不复用：停止另一个转发器或改用其他 `--port`。
- 如果端口被其他进程占用或无响应，转发器会提示用
  `ss -ltnp | grep ':12307 '` 查看并结束 PID，或改用其他 `--port`。

## 后台浏览器错误

托管后台浏览器默认启用（`--no-background` 或 `CHROME_MCP_BACKGROUND=0` 可关闭）。
省略 `instanceId` 时默认路由到它，并采用 **失败即报错** 语义：无法启动时直接返回可操作
错误，不会静默改用已配对的浏览器。要使用已配对的用户浏览器，请显式传
`instanceId: "user"`，或用 `--no-background` 启动转发器。

### `Unpacked extension directory not found`

设置 `CHROME_MCP_EXTENSION_PATH`（或 `--extension-path`）为包含 `manifest.json` 的目录
——发布包解压目录或构建输出 `app/chrome-extension/.output/chrome-mv3`。未显式设置时，
转发器会搜索当前/脚本目录及若干 `~/.config`、`~/apps` 位置；不在仓库目录运行时建议显式
设置。

### `No Chrome/Chromium executable found`

设置 `CHROME_MCP_BROWSER_PATH`（或 `--browser-path`）为 Chrome/Chromium 可执行文件。
优先使用 Chromium 或 Chrome for Testing。

### `The background browser did not load the ChromaBridge extension` / 品牌版 Chrome

品牌版 Chrome/Edge 通过 `--load-extension` 启动时可能忽略该参数，尽管手动在
`chrome://extensions` 中加载扩展是正常的。后台浏览器请使用 Chromium 或 Chrome for
Testing，或用 `--no-background` 并配合 `instanceId: "user"` 使用已配对的浏览器。

### Linux root 沙箱错误

在 Linux 上以 root 运行转发器时，需要显式确认关闭沙箱：

```bash
CHROME_MCP_BACKGROUND_NO_SANDBOX=1 CHROME_MCP_BRIDGE_TOKEN=<配对码> node chromabridge-bridge.mjs --stdio
```

优先使用非 root 用户运行转发器。

### `Regular (visible) mode requires a desktop session`

Linux 上没有 `DISPLAY`/`WAYLAND_DISPLAY` 时，请使用默认的 `private` 无头模式，或在图形
会话 / `xvfb-run` 下运行。private 模式不需要显示环境。

### 扩展已启动但在超时内未连接

确认扩展目录与转发器构建匹配、该浏览器确实加载了扩展、配对码一致。查看转发器 stderr 中
的 `[BackgroundBrowser]` 日志和末尾的浏览器 stderr 信息。

## WSL2 / Windows Chrome

转发器运行在 WSL2、Chrome 运行在 Windows 时，只有在启用 WSL2 镜像网络（`.wslconfig` 中
`networkingMode=mirrored`，Windows 11 22H2+）或手动端口转发后，Windows Chrome 才能通过
`localhost` 访问转发器；也可以把转发器放在 Windows 侧运行。

如果 WSL2 内没有安装 Linux Chromium，托管后台浏览器将无法启动（默认路由失败即报错）。
请在 WSL2 内安装 Chromium 并设置 `CHROME_MCP_BROWSER_PATH`/`CHROME_MCP_EXTENSION_PATH`，
或用 `--no-background` / `instanceId: "user"` 使用 Windows Chrome 中的扩展。详见 README
的 WSL2 章节。

## 策略 / 只读 / 工具缺失

- 工具缺失可能来自 `--tool-profile minimal|core|full`（`CHROME_MCP_TOOL_PROFILE`）、
  `disabledTools`（`--disable-tool`）或只读模式（`--read-only` /
  `CHROME_MCP_READ_ONLY=1`）。
- 只读模式下混合工具只暴露安全动作；例如 `chrome_page_audit` 隐藏/拒绝 `focus`，
  `chrome_network_capture` 的 `export_har` 需要 `allowedTools` 显式允许。用
  `--allow-tool <name>` 或修改配置文件放行。
- 策略配置文件默认位于 `~/.config/chrome-mcp-plus/config.json`；可用 `--config` 或
  `CHROME_MCP_CONFIG` 覆盖。CLI/环境变量的数组会替换文件中的数组。无效 JSON 会被忽略并
  在 stderr 记录；请查看日志。
- Origin 规则只覆盖工具 URL 参数；重定向、子资源与页面 JS 触发的导航不受过滤。

## 上传、下载与文件

- 上传/追踪分析使用的本地路径必须位于 `<tmp>/chrome-mcp-uploads` 或
  `CHROME_MCP_UPLOAD_DIRS`（路径分隔符分隔）列出的目录内。
- 下载仅允许 `https://`，并拒绝 `localhost`/私有/保留/元数据地址（含 DNS 解析结果）。
- 如需读取本地文件，请先放入允许目录，或在启动转发器时把目录加入
  `CHROME_MCP_UPLOAD_DIRS`。

## 版本不一致 / 开发构建

在仓库中运行 `pnpm check:version` 可校验根 package.json、扩展、原生桥、shared 包版本与
构建出的扩展清单是否一致。修改源码后运行 `pnpm build:standalone`，再在
`chrome://extensions` 中重新加载扩展。构建 `chromabridge-shared` 后可用
`node scripts/generate-tools-doc.mjs` 刷新工具文档。

## 提交 Issue

请附：操作系统、Chrome/Chromium 与 Node.js 版本、转发器启动命令行（禁止包含配对码）、
完整错误文本与转发器 stderr。切勿包含配对码、Cookie 或私人页面内容。
