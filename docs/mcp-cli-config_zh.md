# CLI MCP 配置指南

本指南说明如何将 Claude Code、Codex CLI 及其他 MCP 客户端连接到霁桥（ChromaBridge）。

## 概述

转发器有两种运行模式：

- **stdio**（`--stdio`）：由 MCP 客户端启动单文件转发器，并通过 stdio 通信
  JSON-RPC。若端口空闲，该进程同时拥有本地 hub；若已有其他转发器持有该端口且能
  证明使用同一配对码，stdio 进程会代理到该 hub。
- **HTTP hub**（不带 `--stdio`）：自行运行转发器，它在
  `http://127.0.0.1:12307/mcp`（默认）提供 Streamable HTTP，并在 `/sse` 与
  `/messages` 提供 SSE。

扩展始终主动连接 `ws://127.0.0.1:<port>/bridge`。使用 `--port <port>` 设置端口，popup
中的端口输入框必须保持一致。转发器 CLI 不读取端口环境变量——`CHROME_MCP_PORT` /
`MCP_HTTP_PORT` 仅在启动后由内部 URL 辅助函数读取。

## 配对码（必需）

转发器没有配对码将拒绝启动，扩展在接受任何浏览器命令前也必须证明持有相同的配对码。
生成一次配对码：

```bash
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
```

将其设置到 `CHROME_MCP_BRIDGE_TOKEN`（推荐；不会出现在进程参数中）。也可使用
`--token <token>` 作为替代。在扩展 popup 的「配对码」输入框填写相同值，然后点击「保存并连接」。
转发器仅在内存中保存配对码。同一个配对码同时授权本机 HTTP MCP 端点；请仅在 `/mcp`、`/sse`
与 `/messages` 的 `Authorization: Bearer <token>` 请求头中传递（不要放进 URL）。保持监听地址
绑定为 `127.0.0.1`。

## Claude Code 配置

### 方式 1：stdio（推荐）

```bash
claude mcp add chromabridge \
  -e CHROME_MCP_BRIDGE_TOKEN=<token> \
  -- node /absolute/path/to/chromabridge-bridge.mjs --stdio
```

或者使用 JSON 配置：

```json
{
  "mcpServers": {
    "chromabridge": {
      "command": "node",
      "args": ["/absolute/path/to/chromabridge-bridge.mjs", "--stdio"],
      "env": { "CHROME_MCP_BRIDGE_TOKEN": "<token>" }
    }
  }
}
```

### 方式 2：Streamable HTTP hub

先启动转发器（保持运行），然后携带配对码请求头注册 URL：

```bash
CHROME_MCP_BRIDGE_TOKEN=<token> node /absolute/path/to/chromabridge-bridge.mjs
```

```json
{
  "mcpServers": {
    "chromabridge": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:12307/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

## Codex CLI 配置

对于使用 `mcpServers` JSON 格式的客户端：

```json
{
  "mcpServers": {
    "chromabridge": {
      "command": "node",
      "args": ["/absolute/path/to/chromabridge-bridge.mjs", "--stdio"],
      "env": { "CHROME_MCP_BRIDGE_TOKEN": "<token>" }
    }
  }
}
```

较新的 Codex CLI 版本读取 `~/.codex/config.toml`；等价的 stdio 条目为：

```toml
[mcp_servers.chromabridge]
command = "node"
args = ["/absolute/path/to/chromabridge-bridge.mjs", "--stdio"]
env = { CHROME_MCP_BRIDGE_TOKEN = "<token>" }
```

对于 HTTP hub，请配置 URL `http://127.0.0.1:12307/mcp` 并添加
`Authorization: Bearer <token>` 请求头（或者使用 stdio 条目，由转发器管理 hub）。

## 验证连接

配置完成后，客户端的 `tools/list` 应包含如下工具：

- `chrome_list_instances` - 列出已连接的浏览器实例并通过 `instanceId` 选择目标
- `chrome_background_browser` - 启动/停止隔离的托管后台浏览器
- `chrome_navigate` - 导航、后退/前进或刷新标签页
- `chrome_read_page` - 读取带 ref 的无障碍树
- `chrome_get_web_content` - 获取页面文本或 HTML
- `chrome_page_audit` - 无障碍审计、QA 报告、frame、焦点、快照与采集
- `chrome_screenshot` - 视口/元素/设备截图，包括带标注的截图

工具分档（`--tool-profile minimal|core|full`）控制工具暴露范围；`full`
（默认）暴露全部工具，包括动态 `flow.*` 工具。

## 后台浏览器前置条件

在默认启用后台浏览器的情况下，转发器必须同时找到 Chrome/Chromium 可执行文件和解压的扩展目录：

```bash
CHROME_MCP_BRIDGE_TOKEN=<token> \
CHROME_MCP_BROWSER_PATH=/usr/bin/chromium \
CHROME_MCP_EXTENSION_PATH=/path/to/unpacked-extension \
node /absolute/path/to/chromabridge-bridge.mjs --stdio
```

- `CHROME_MCP_BROWSER_PATH` / `--browser-path`：Chrome/Chromium 可执行文件。
  优先使用 Chromium 或 Chrome for Testing；品牌版 Chrome/Edge 可能忽略
  `--load-extension`。
- `CHROME_MCP_EXTENSION_PATH` / `--extension-path`：包含 `manifest.json` 的目录
  （源码构建为 `app/chrome-extension/.output/chrome-mv3`，或解压后的发布目录）。
- `CHROME_MCP_BACKGROUND=0` / `--no-background`：禁用后台浏览器。此时省略
  `instanceId` 会指向已连接的用户/活动浏览器，而不是失败即报错。显式
  `instanceId: "user"` 始终指向已配对的用户浏览器。

## 故障排除

### 连接被拒绝 / 无工具

1. 确认扩展已加载，并且与转发器的配对码和端口一致。
2. 启动转发器并检查 stderr 中是否出现 `Extension authenticated` 以及
   `MCP stdio proxy ready` / `Running`。
3. 如果转发器立即退出，检查配对码（缺失/无效）和 manifest 错误信息。
4. 如果端口已被另一个转发器占用，`--stdio` 仅在该 hub 能证明同一配对码且未传入冲突的
   策略参数时复用它（`--reuse-hub` 显式接受运行中 hub 的策略）。hub 模式从不复用；
   请选择其他端口或停止另一个转发器。
5. 如果默认路由的调用报告后台浏览器无法启动，请设置
   `CHROME_MCP_BROWSER_PATH` 和 `CHROME_MCP_EXTENSION_PATH`，改用 Chromium 或
   Chrome for Testing，或者使用 `--no-background` / `instanceId: "user"`。

### 端口冲突

1. 选择一个空闲端口，例如 `--port 12308`，并同步修改 popup 端口。
2. 将 CLI 配置中的 URL/参数更新为同一端口。
3. 端口占用诊断见 `docs/TROUBLESHOOTING.md`。

## 环境变量

| 变量                                    | 说明                                                               |
| --------------------------------------- | ------------------------------------------------------------------ |
| `CHROME_MCP_BRIDGE_TOKEN`               | 配对码，≥32 个十六进制字符（必填；优先于 `--token`）               |
| `CHROME_MCP_CONFIG`                     | 安全策略 JSON 路径（默认 `~/.config/chrome-mcp-plus/config.json`） |
| `CHROME_MCP_ALLOWED_ORIGINS`            | 逗号分隔的 URL 允许规则                                            |
| `CHROME_MCP_BLOCKED_ORIGINS`            | 逗号分隔的 URL 拦截规则                                            |
| `CHROME_MCP_READ_ONLY`                  | 设为 `1` 启用只读模式                                              |
| `CHROME_MCP_ALLOWED_TOOLS`              | 只读模式下额外允许的工具（逗号分隔）                               |
| `CHROME_MCP_DISABLED_TOOLS`             | 隐藏/拒绝的工具，逗号分隔（允许末尾 `*` 通配符）                   |
| `CHROME_MCP_TOOL_PROFILE`               | `minimal` \| `core` \| `full`                                      |
| `CHROME_MCP_BACKGROUND`                 | 设为 `0` 禁用托管后台浏览器                                        |
| `CHROME_MCP_BROWSER_PATH`               | 后台浏览器使用的 Chrome/Chromium 可执行文件                        |
| `CHROME_MCP_EXTENSION_PATH`             | 后台浏览器使用的解压扩展目录                                       |
| `CHROME_MCP_BACKGROUND_MODE`            | `private`（默认）或 `regular`                                      |
| `CHROME_MCP_BACKGROUND_PROFILE`         | 旧版保留 profile 目录（单实例）                                    |
| `CHROME_MCP_BACKGROUND_REGULAR_PROFILE` | 旧版保留 regular profile 目录（单实例）                            |
| `CHROME_MCP_BACKGROUND_IDLE_MS`         | 后台实例空闲超时（省略：private 10 分钟，regular 永不超时）        |
| `CHROME_MCP_BACKGROUND_NO_SANDBOX`      | 设为 `1` 显式允许无沙箱运行 Chromium（Linux 下 root 必需）         |
| `CHROME_MCP_START_CONCURRENCY`          | 同时启动多个后台实例的并发数（1–4）                                |
| `CHROME_MCP_UPLOAD_DIRS`                | 允许本地文件读取的额外目录（按路径分隔符分隔）                     |
| `CHROME_MCP_MAX_RESULT_BYTES`           | 单次调用文本结果预算（默认 524288；`0` 禁用）                      |
| `CHROME_MCP_MAX_IMAGE_TOTAL_BYTES`      | 单个结果中内联图片 base64 总预算（默认 4 MiB；`0` 禁用）           |
| `CHROME_MCP_MAX_IMAGE_BYTES`            | 可选的单张图片 base64 上限（`0`/未设置则禁用）                     |
| `CHROME_MCP_CAP_IMAGE_BLOCKS`           | `0`/`false` 同时禁用两项图片上限（旧版开关）                       |
| `CHROME_MCP_PRETTY_RESULTS`             | `1`/`true` 美化输出 JSON 结果                                      |
| `CHROME_MCP_TOOLS_CACHE_MS`             | stdio 代理中的 `tools/list` 缓存 TTL（`0` 禁用）                   |
| `CHROME_MCP_DEBUG`                      | `1`/`true` 启用 stdio 代理调试日志                                 |
| `CHROME_MCP_PORT` / `MCP_HTTP_PORT`     | 由内部 URL 辅助函数读取；转发器监听端口来自 `--port`               |
