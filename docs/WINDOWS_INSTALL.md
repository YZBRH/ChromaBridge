# Windows Installation Guide

> This guide applies to the current "single-file bridge + pairing token" mode and does not cover the removed `mcp-chrome-bridge` global installation or native messaging host.

## Requirements

- **Chrome / Chromium 116+**.
- **Node.js 22+** to run the single-file bridge or to build/develop from source.
- An unpacked extension directory (containing `manifest.json`).

## Installation steps

1. **Download and extract the extension**

   Download `chromabridge-v1.0.2.zip` (a single bundle) from [GitHub Releases](https://github.com/YZBRH/ChromaBridge/releases), extract `chromabridge-extension-v1.0.2.zip` from it, and extract that archive to a permanent directory.

2. **Load the extension in Chrome**

   - Open `chrome://extensions/`.
   - Enable **Developer mode** in the upper-right corner.
   - Click **Load unpacked** and select the directory containing `manifest.json`.
   - The extension ID should be `cdkefhjjhbjddbbgginjcefgiamkkghp`.

3. **Prepare the bridge**

   Take `chromabridge-bridge-v1.0.2.mjs` from the same bundle and place it at a fixed path (for example, `C:\Tools\chromabridge-bridge.mjs`). Alternatively, click **Download bridge** in the extension popup. Do not run `npm install -g`.

4. **Generate a pairing token**

   ```powershell
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

5. **Pair in the extension**

   Open the extension popup, enter the port (default `12307`), enter the same token in the **Pairing token** field, and click **Save and connect**. The status shows **Connected** when pairing succeeds.

6. **Register the MCP client**

   stdio mode (recommended; the bridge manages the local hub automatically):

   ```powershell
   claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<token> -- node C:\Tools\chromabridge-bridge.mjs --stdio
   ```

   Generic JSON configuration:

   ```json
   {
     "mcpServers": {
       "chromabridge": {
         "command": "node",
         "args": ["C:\\Tools\\chromabridge-bridge.mjs", "--stdio"],
         "env": { "CHROME_MCP_BRIDGE_TOKEN": "<token>" }
       }
     }
   }
   ```

   Or run the bridge manually as a persistent process with Streamable HTTP:

   ```powershell
   $env:CHROME_MCP_BRIDGE_TOKEN = "<token>"
   node C:\Tools\chromabridge-bridge.mjs
   # URL: http://127.0.0.1:12307/mcp
   # Header: Authorization: Bearer <token>
   ```

   Do not use `~` in client configurations; use absolute paths.

## Background browser (enabled by default)

By default, tool calls that omit `instanceId` use the silent managed background browser. On Windows, the bridge tries the following browser paths (or a path specified with `CHROME_MCP_BROWSER_PATH` / `--browser-path`):

- `%PROGRAMFILES%\Google\Chrome\Application\chrome.exe`
- `%PROGRAMFILES(X86)%\Google\Chrome\Application\chrome.exe`
- `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`
- `%PROGRAMFILES(X86)%\Microsoft\Edge\Application\msedge.exe`
- `%PROGRAMFILES%\Microsoft\Edge\Application\msedge.exe`

The bridge also needs to locate the unpacked extension directory containing `manifest.json`. Explicit configuration is recommended:

```powershell
$env:CHROME_MCP_BROWSER_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$env:CHROME_MCP_EXTENSION_PATH = "C:\Tools\chromabridge-extension"
$env:CHROME_MCP_BRIDGE_TOKEN = "<token>"
node C:\Tools\chromabridge-bridge.mjs --stdio
```

**Note:** Branded Chrome/Edge may ignore `--load-extension`, preventing the background browser from loading the extension. If `The background browser did not load the ChromaBridge extension` occurs, use Chromium or Chrome for Testing instead, or start the bridge with `--no-background` and use the paired Chrome browser through `instanceId: "user"`.

Default routing is fail-closed: if the background browser cannot start, an error is returned directly rather than silently switching to the user's browser.

## Troubleshooting

### The bridge fails to start

- Missing or invalid pairing token: it must be at least 32 hexadecimal characters. Check `CHROME_MCP_BRIDGE_TOKEN` or `--token`.
- Node.js version is too old: the bridge requires Node.js 22+.
- Port 12307 is in use: use `--port <port>` and update the popup port accordingly. `--stdio` reuses an existing hub on the port only when the hub proves the same pairing token and no conflicting policy flags are supplied (`--reuse-hub` explicitly accepts the running hub's policy).

### Extension pairing fails

- Verify that the port in the popup matches the bridge `--port`.
- Verify that the pairing token is identical (the popup ignores spaces/hyphens and lowercases input).
- After rebuilding or reloading the extension, click Reload in `chrome://extensions` to avoid Chrome caching the old service worker.
- Check the bridge stderr for `Extension authenticated` or the pairing failure reason.

### Background browser fails to start

- `Unpacked extension directory not found`: set `CHROME_MCP_EXTENSION_PATH` to the directory containing `manifest.json`.
- `No Chrome/Chromium executable found`: set `CHROME_MCP_BROWSER_PATH` (Chromium or Chrome for Testing is recommended).
- Branded Chrome/Edge ignores `--load-extension`: see above.
- To use only the paired browser: start the bridge with `--no-background` (or set `CHROME_MCP_BACKGROUND=0`) and pass `instanceId: "user"` in calls.

### WSL2 + Windows Chrome

If the bridge runs in WSL2 while Chrome runs on Windows, enable WSL2 mirrored networking on Windows 11 22H2+ (set `[wsl2]` / `networkingMode=mirrored` in `%UserProfile%\.wslconfig`), or run the bridge on the Windows side. If no Linux Chromium is available in WSL2, use `--no-background` + `instanceId: "user"`, or install Chromium inside WSL2 and set `CHROME_MCP_BROWSER_PATH` / `CHROME_MCP_EXTENSION_PATH`.

### Legacy `doctor` / `report` commands are unavailable

The legacy native messaging host and its `mcp-chrome-bridge doctor` / `report`, `CHROME_MCP_NODE_PATH`, and related options have been removed. In the current release, see the bridge `--help`, stderr output, and [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

For more issues, see [Troubleshooting](TROUBLESHOOTING.md).
