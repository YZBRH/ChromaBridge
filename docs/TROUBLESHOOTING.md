# Troubleshooting

ChromaBridge uses a **standalone single-file bridge + pairing token**, not the old
global `mcp-chrome-bridge` install, native-messaging host, `doctor` or `report`
commands. Those legacy commands/log directories no longer exist. The bridge logs to
stderr (visible in hub mode, or captured by your MCP client in `--stdio` mode).

## Quick checks

```bash
# Bridge flags and defaults
node chromabridge-bridge.mjs --help

# Node.js version (bridge runtime gate is Node.js 22+)
node -v
```

- Pairing token must be at least 32 hex characters (`CHROME_MCP_BRIDGE_TOKEN`
  is recommended; `--token` also works).
- The release extension ID is `cdkefhjjhbjddbbgginjcefgiamkkghp`. If you
  loaded a development build with another ID, add `--allow-origin <id>` (or
  `--any-origin` for local development only).
- The bridge listens on `127.0.0.1:12307` by default; use `--port <port>` to
  change it, and enter the same port in the popup.
- Chrome/Chromium 116+ is required by the extension manifest.

## Pairing / connection failures

### `Missing pairing token` or `Invalid CHROME_MCP_BRIDGE_TOKEN`

The bridge refuses to start without a token of at least 32 hex characters.
Generate one and pass it via environment variable so it is not visible in
process listings:

```bash
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
CHROME_MCP_BRIDGE_TOKEN=<token> node chromabridge-bridge.mjs --stdio
```

Enter the same token in the popup's 「配对码」 field and click 「保存并连接」.

### `invalid_proof` / `配对码不匹配`

The extension reached the bridge but the token did not match. Use the same
token on both sides (the popup accepts spaces/dashes and lowercases input).
After changing the bridge token, restart the bridge and save the new token in
the popup.

### `Chrome extension is not connected` / tools time out

- Confirm the popup status is connected and the bridge stderr shows
  `Extension authenticated`.
- Check the port in the popup matches `--port` (default `12307`). The extension
  connects out to `ws://127.0.0.1:<port>/bridge`.
- Ensure the extension is enabled and its service worker is running. After
  rebuilding/reloading the unpacked extension, reload it from
  `chrome://extensions` (Chrome may keep the previous service worker cached).
- The bridge accepts only allowed extension origins; see the extension ID note
  above.

### Port already in use / hub reuse

- With `--stdio`, if the port is owned by another bridge that proves the same
  token, the bridge reuses that hub. If the invocation also passes policy,
  origin or background flags, reuse is rejected unless you add
  `--reuse-hub` explicitly. The running hub's policy wins in that case.
- Hub mode (no `--stdio`) never reuses: stop the other bridge or choose another
  `--port`.
- If the port is held by a foreign or unresponsive process, the bridge prints
  how to inspect it: `ss -ltnp | grep ':12307 '`, then kill the PID or pick a
  different `--port`.

## Background browser errors

The managed background browser is enabled by default (`--no-background` or
`CHROME_MCP_BACKGROUND=0` disables it). Omitting `instanceId` targets it and is
**fail-closed**: if it cannot start, the call fails with an actionable error
instead of silently using your paired browser. To use the paired user browser,
pass `instanceId: "user"` or start the bridge with `--no-background`.

### `Unpacked extension directory not found`

Set `CHROME_MCP_EXTENSION_PATH` (or `--extension-path`) to the folder that
contains `manifest.json` — either the extracted release folder or the build
output `app/chrome-extension/.output/chrome-mv3`. Without an explicit path the
bridge searches the working/script directories and a few `~/.config`/`~/apps`
locations; an explicit path is recommended when the bridge is not run from the
repository.

### `No Chrome/Chromium executable found`

Set `CHROME_MCP_BROWSER_PATH` (or `--browser-path`) to a Chrome/Chromium
executable. Prefer Chromium or Chrome for Testing.

### `The background browser did not load the ChromaBridge extension` / branded Chrome

Branded Chrome/Edge builds may ignore `--load-extension` when launched by the
bridge, even though hand-loading the unpacked extension in `chrome://extensions`
works. Use Chromium or Chrome for Testing for the background browser, or run
with `--no-background` and target your paired browser with
`instanceId: "user"`.

### Linux root sandbox error

Running the bridge as root on Linux requires an explicit opt-in:

```bash
CHROME_MCP_BACKGROUND_NO_SANDBOX=1 CHROME_MCP_BRIDGE_TOKEN=<token> node chromabridge-bridge.mjs --stdio
```

Prefer running the bridge as a non-root user.

### `Regular (visible) mode requires a desktop session`

On Linux without `DISPLAY`/`WAYLAND_DISPLAY`, use the default `private` mode
(headless) or run in a graphical session / `xvfb-run`. Private mode needs no
display.

### Extension started but did not connect within timeout

Make sure the extension folder matches the bridge build, the extension is
loaded in that browser, and the pairing token is the same. Check the bridge
stderr for `[BackgroundBrowser]` lines and the last browser stderr tail.

## WSL2 / Windows Chrome

If the bridge runs in WSL2 and Chrome runs on Windows, Windows Chrome can only
reach the bridge over `localhost` when WSL2 mirrored networking is enabled
(`networkingMode=mirrored` in `.wslconfig`, Windows 11 22H2+), or when you
forward the port. Alternatively run the bridge on Windows.

If no Linux Chromium is installed inside WSL2, the managed background browser
cannot start (and default routing fails closed). Either install Chromium in
WSL2 and set `CHROME_MCP_BROWSER_PATH`/`CHROME_MCP_EXTENSION_PATH`, or use
`--no-background` / `instanceId: "user"` to target the Windows Chrome extension.
See the WSL2 section in the README for details.

## Policy / read-only / tools missing

- A missing tool may be hidden by `--tool-profile minimal|core|full`
  (`CHROME_MCP_TOOL_PROFILE`), `disabledTools` (`--disable-tool`), or read-only
  mode (`--read-only` / `CHROME_MCP_READ_ONLY=1`).
- In read-only mode mixed tools expose only their safe actions; for example
  `chrome_page_audit` hides/denies `focus` and `chrome_network_capture`
  `export_har` requires `allowedTools`. Add
  `--allow-tool <name>` or edit the config file to opt a tool in.
- Policy config defaults to `~/.config/chrome-mcp-plus/config.json`; override
  with `--config` or `CHROME_MCP_CONFIG`. CLI/env values replace file arrays.
  An invalid JSON file is ignored with a log line; check stderr.
- Origin rules only cover tool URL arguments. Redirects, subresources and
  JavaScript-initiated navigation are not filtered.

## Uploads, downloads and files

- Local file paths for uploads/trace analysis must live under
  `<tmp>/chrome-mcp-uploads` or directories listed in `CHROME_MCP_UPLOAD_DIRS`
  (path-delimiter separated).
- Downloads require `https://` and reject `localhost`/private/reserved/metadata
  addresses (including DNS-resolved ones).
- If a tool needs a local file, stage it under an allowed directory or add the
  directory to `CHROME_MCP_UPLOAD_DIRS` when starting the bridge.

## Version mismatch / development builds

From a repository checkout, `pnpm check:version` verifies that root, extension,
native bridge, shared package versions and the built extension manifest agree.
Run `pnpm build:standalone` after source changes, then reload the unpacked
extension in `chrome://extensions`. Generated tool docs can be refreshed with
`node scripts/generate-tools-doc.mjs` after building `chromabridge-shared`.

## Reporting an issue

Include: OS, Chrome/Chromium and Node.js versions, the bridge command line
(without the token), the exact error text, and bridge stderr. Never include
your pairing token, cookies, or private page content.
