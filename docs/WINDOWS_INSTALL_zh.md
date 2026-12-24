# Windows 安装指南

> 本文适用于当前的「单文件转发器 + 配对码」模式，不涉及已移除的 `mcp-chrome-bridge` 全局安装与 native messaging 宿主。

## 环境要求

- **Chrome / Chromium 116+**。
- **Node.js 22+**，用于运行单文件转发器或从源码构建 / 开发。
- 解压后的扩展目录（包含 `manifest.json`）。

## 安装步骤

1. **下载并解压扩展**

   从 [GitHub Releases](https://github.com/YZBRH/ChromaBridge/releases) 下载 `chromabridge-v1.0.2.zip`（单一整合包），解压后取出其中的 `chromabridge-extension-v1.0.2.zip`，并解压到固定目录。

2. **在 Chrome 中加载扩展**

   - 打开 `chrome://extensions/`。
   - 开启右上角「开发者模式」。
   - 点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的目录。
   - 扩展 ID 应为 `cdkefhjjhbjddbbgginjcefgiamkkghp`。

3. **准备转发器**

   从同一整合包中取出 `chromabridge-bridge-v1.0.2.mjs`，放到固定路径（例如 `C:\Tools\chromabridge-bridge.mjs`）；也可点击扩展 popup 中的「下载转发器」。无需执行 `npm install -g`。

4. **生成配对码**

   ```powershell
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

5. **在扩展中配对**

   打开扩展 popup，填写端口（默认 `12307`），在「配对码」中输入同一个值，点击「保存并连接」。状态显示「已连接」即表示成功。

6. **注册 MCP 客户端**

   stdio 方式（推荐，转发器自动管理本地 hub）：

   ```powershell
   claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<配对码> -- node C:\Tools\chromabridge-bridge.mjs --stdio
   ```

   通用 JSON 配置：

   ```json
   {
     "mcpServers": {
       "chromabridge": {
         "command": "node",
         "args": ["C:\\Tools\\chromabridge-bridge.mjs", "--stdio"],
         "env": { "CHROME_MCP_BRIDGE_TOKEN": "<配对码>" }
       }
     }
   }
   ```

   或手动常驻转发器并使用 Streamable HTTP：

   ```powershell
   $env:CHROME_MCP_BRIDGE_TOKEN = "<配对码>"
   node C:\Tools\chromabridge-bridge.mjs
   # URL: http://127.0.0.1:12307/mcp
   # Header: Authorization: Bearer <配对码>
   ```

   客户端配置中不要使用 `~`，请使用绝对路径。

## 后台浏览器（默认启用）

默认情况下，省略 `instanceId` 的工具调用会使用静默的托管后台浏览器。在 Windows 上，转发器会尝试以下浏览器路径（也可通过 `CHROME_MCP_BROWSER_PATH` / `--browser-path` 指定）：

- `%PROGRAMFILES%\Google\Chrome\Application\chrome.exe`
- `%PROGRAMFILES(X86)%\Google\Chrome\Application\chrome.exe`
- `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`
- `%PROGRAMFILES(X86)%\Microsoft\Edge\Application\msedge.exe`
- `%PROGRAMFILES%\Microsoft\Edge\Application\msedge.exe`

还需让转发器找到包含 `manifest.json` 的解压扩展目录，推荐显式设置：

```powershell
$env:CHROME_MCP_BROWSER_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$env:CHROME_MCP_EXTENSION_PATH = "C:\Tools\chromabridge-extension"
$env:CHROME_MCP_BRIDGE_TOKEN = "<配对码>"
node C:\Tools\chromabridge-bridge.mjs --stdio
```

**注意：** 品牌版 Chrome / Edge 可能忽略 `--load-extension`，导致后台浏览器无法加载扩展。如果遇到 `The background browser did not load the ChromaBridge extension`，请改用 Chromium 或 Chrome for Testing，或使用 `--no-background` 启动转发器，并通过 `instanceId: "user"` 使用已配对的 Chrome 浏览器。

默认路由采用失败即报错策略：后台浏览器无法启动时会直接返回错误，不会静默切换到用户浏览器。

## 常见问题

### 转发器无法启动

- 缺少或无效的配对码：必须为至少 32 位十六进制字符，请检查 `CHROME_MCP_BRIDGE_TOKEN` 或 `--token`。
- Node.js 版本过低：转发器要求 Node.js 22+。
- 端口 12307 被占用：改用 `--port <端口>` 并同步修改 popup 端口；`--stdio` 只有在端口上的 hub 证明使用同一配对码且未携带冲突策略参数时才会复用（可使用 `--reuse-hub` 显式接受对方策略）。

### 扩展配对失败

- 确认 popup 中的端口与转发器 `--port` 一致。
- 确认配对码一致（popup 会忽略空格 / 连字符并转为小写）。
- 重新构建或加载扩展后，在 `chrome://extensions` 点击刷新，避免 Chrome 缓存旧 service worker。
- 查看转发器 stderr 中的 `Extension authenticated` 或配对失败原因。

### 后台浏览器启动失败

- `Unpacked extension directory not found`：将 `CHROME_MCP_EXTENSION_PATH` 设置到包含 `manifest.json` 的目录。
- `No Chrome/Chromium executable found`：设置 `CHROME_MCP_BROWSER_PATH`（推荐使用 Chromium 或 Chrome for Testing）。
- 品牌版 Chrome / Edge 忽略 `--load-extension`：见上文。
- 如需仅使用已配对的浏览器：启动转发器时添加 `--no-background`（或设置 `CHROME_MCP_BACKGROUND=0`），并在调用时传入 `instanceId: "user"`。

### WSL2 + Windows Chrome

如果转发器运行在 WSL2、Chrome 运行在 Windows，请在 Windows 11 22H2+ 上启用 WSL2 镜像网络（在 `%UserProfile%\.wslconfig` 中设置 `[wsl2]` / `networkingMode=mirrored`），或将转发器放到 Windows 侧运行。WSL2 内没有 Linux Chromium 时，请使用 `--no-background` + `instanceId: "user"`，或在 WSL2 内安装 Chromium 并设置 `CHROME_MCP_BROWSER_PATH` / `CHROME_MCP_EXTENSION_PATH`。

### 旧版 `doctor` / `report` 命令不存在

旧版 native messaging 宿主及其 `mcp-chrome-bridge doctor` / `report`、`CHROME_MCP_NODE_PATH` 等用法已移除。当前请查看转发器 `--help`、stderr 输出以及 [TROUBLESHOOTING_zh.md](TROUBLESHOOTING_zh.md)。

更多问题见 [故障排除](TROUBLESHOOTING_zh.md)。
