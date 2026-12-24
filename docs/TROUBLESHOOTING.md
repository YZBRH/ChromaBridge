# Troubleshooting

ChromaBridge uses a standalone single-file bridge and a pairing token. It does not use the
legacy global `mcp-chrome-bridge` installation, native-messaging host, or `report` commands;
those legacy commands and log directories no longer exist. The only diagnostic command is
`doctor`, which inspects local browsers and prints setup guidance. The bridge writes logs to
stderr, visible in hub mode or captured by the MCP client in `--stdio` mode.

## Quick checks

```bash
# Bridge flags and defaults
node chromabridge-bridge.mjs --help

# Node.js version (bridge runtime gate is Node.js 22+)
node -v

# Detected Chrome/Chromium/Edge paths, versions, and guidance
# (with CHROME_MCP_BRIDGE_TOKEN set, doctor also probes a running hub for extension connectivity)
node chromabridge-bridge.mjs doctor
```

- Pairing token must be at least 32 hex characters (`CHROME_MCP_BRIDGE_TOKEN`
  is recommended because `--token` is visible in `ps`/process listings).
- `/ping` answers `pong` for a live hub even when the extension is disconnected; it is
  not a connectivity check for the extension. Use the popup status, `doctor` with the
  token set, or `/ask-extension` instead.
- The release extension ID is `cdkefhjjhbjddbbgginjcefgiamkkghp`. For a development
  build with another ID, add `--allow-origin <id>` (`--any-origin` is for local development
  only).
- The bridge listens on `127.0.0.1:12307` by default; use `--port <port>` to
  change it, and enter the same port in the popup.
- Chrome/Chromium 116+ is required by the extension manifest.

## Common startup failures

These are common setup failures associated with earlier `mcp-chrome` releases and the
standalone bridge:

1. **Extension loaded from a stale/incomplete folder or wrong ID** — the bridge accepts
   only `cdkefhjjhbjddbbgginjcefgiamkkghp` by default. After rebuilding or unpacking, reload
   the extension in `chrome://extensions` (Chrome may cache the old service worker) and use
   `--allow-origin <id>` for a custom development ID.
2. **Legacy installation/native-host remnants or a busy port** — this release is a
   standalone bridge and does not use the old native-messaging host or `report` command.
   Ensure no other process owns `12307` (`ss -ltnp | grep ':12307 '`) and choose another
   `--port` if needed.
3. **Managed browser cannot start** — branded Chrome/Edge may ignore `--load-extension`,
   explicit paths to the browser/extension are missing, root Linux needs
   `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`, or headless mode requires no display. Run `doctor`,
   then either point `CHROME_MCP_BROWSER_PATH`/`CHROME_MCP_EXTENSION_PATH` at correct files
   or use `--no-background` with `instanceId: "user"`.

## Pairing / connection failures

### `Missing pairing token` or `Invalid CHROME_MCP_BRIDGE_TOKEN`

The bridge refuses to start without a token of at least 32 hex characters. Generate a
token and pass it through the environment variable so it is not visible in process
listings:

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
  above. HTTP CORS uses the same allowlist (release ID by default; `--allow-origin <id>` or
  `--any-origin` for development builds).

### Port already in use / hub reuse

- With `--stdio`, if the port is owned by another bridge that proves the same
  token, the bridge reuses that hub. If the invocation also passes policy,
  origin, or background flags, reuse is rejected unless `--reuse-hub` is passed
  explicitly. The running hub's policy takes precedence in that case.
- Hub mode (no `--stdio`) never reuses: stop the other bridge or choose another
  `--port`.
- If the port is held by a foreign or unresponsive process, the bridge prints
  how to inspect it: `ss -ltnp | grep ':12307 '`, then terminate the process or choose a
  different `--port`.

## Background browser errors

The managed background browser is enabled by default (`--no-background` or
`CHROME_MCP_BACKGROUND=0` disables it). Omitting `instanceId` targets it and is
**fail-closed**: if it cannot start, the call fails with an actionable error
instead of silently falling back to the paired user browser. To use the paired user
browser, pass `instanceId: "user"` or start the bridge with `--no-background`.

### `Unpacked extension directory not found`

Set `CHROME_MCP_EXTENSION_PATH` (or `--extension-path`) to the folder that
contains `manifest.json` — either the extracted release folder or the build
output `app/chrome-extension/.output/chrome-mv3`. Without an explicit path the
bridge searches the working/script directories and a few `~/.config`/`~/apps`
locations; an explicit path is recommended when the bridge is not run from the
repository.

### `No Chrome/Chromium executable found`

Set `CHROME_MCP_BROWSER_PATH` (or `--browser-path`) to a Chrome/Chromium
executable. Use Chromium or Chrome for Testing when possible. Run
`node chromabridge-bridge.mjs doctor` to list detected browsers and versions; if it
finds only branded Chrome/Edge, install Chrome for Testing
(`npx -y @puppeteer/browsers install chrome@stable --path ./chrome-for-testing`) and
point `CHROME_MCP_BROWSER_PATH` at the downloaded binary.

### `The background browser did not load the ChromaBridge extension` / branded Chrome

Branded Chrome/Edge builds may ignore `--load-extension` when launched by the bridge, even
though loading the unpacked extension manually in `chrome://extensions` works. Use Chromium
or Chrome for Testing for the background browser, or run with `--no-background` and target
the paired browser with `instanceId: "user"`.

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

## Anti-detection / stealth mode

Stealth is **opt-in** and off by default. Enable it per start with
`chrome_background_browser {"action":"start","stealth":true}` or as a bridge
default with `--stealth` / `CHROME_MCP_STEALTH=1`; optionally set
`timezone` / `locale` / `userAgent` (or `CHROME_MCP_STEALTH_TIMEZONE` /
`CHROME_MCP_STEALTH_LOCALE` / `CHROME_MCP_STEALTH_USER_AGENT`, CLI
`--stealth-timezone` / `--stealth-locale` / `--stealth-user-agent`).
`--no-stealth` or `stealth:false` explicitly opts out.

Timezone, locale and User-Agent values are validated instead of silently
downgraded: `timezone` must be a valid IANA name (e.g. `America/New_York`),
`locale` a BCP 47 tag (e.g. `en-US`), and `userAgent` printable ASCII of at most
512 characters. Values starting with `-` are rejected so
`--stealth-locale --no-stealth` cannot swallow the next flag. Invalid
CLI/environment values fail startup with an actionable error; invalid MCP
`start` arguments return an error.

What it changes (only when enabled):

- drops `--disable-gpu` and adds `--disable-blink-features=AutomationControlled`;
- replaces the headless `HeadlessChrome` User-Agent with a platform-matching
  Chrome UA (major version detected from adjacent versioned install dirs or the
  browser's `--version` output; on Windows, install-dir version folders or a
  PowerShell file-version lookup are tried; results are cached per path, and the
  fallback is `131` when no version metadata is available; override with
  `userAgent` / `CHROME_MCP_STEALTH_USER_AGENT` / `--stealth-user-agent`);
- randomizes the default window size among common desktop presets and, in
  headless mode, passes matching `--screen-info` so `screen.width/height` (and
  `avail*`) match the chosen preset instead of staying at `800x600`;
- applies `--lang` / `--accept-lang` for the locale and `TZ` in the child env
  for the timezone (POSIX; Windows Chrome ignores `TZ`).

Limits: the managed browser is still a separate temporary profile, so logins
and cookies from the user's regular browser are absent; headless WebGL/GPU, TLS, and
behavioural fingerprints are not spoofed. Hidden (inactive) tabs in headless
mode may report `outerWidth/outerHeight = 0`; activate the tab for settled outer
geometry. `--load-extension` limitations of branded Chrome still apply.
`chrome_click_element` with `trusted:true` sends CDP `Input.dispatchMouseEvent`
(`isTrusted=true`, top-level frame only; fails clearly if another
debugger/DevTools holds the tab). It skips injecting `click-helper.js`, accepts
`coordinates` without executing page scripts, and resolves selector/ref
coordinates only after the debugger session is attached (in headed mode the
debugger infobar can shrink the viewport). Headless Chrome only resolves CDP
mouse input for the active tab, so the tool briefly activates the target tab,
serializes trusted clicks per window, restores the previously active tab in a
`finally` block even when dispatch fails, and reports activation failures
explicitly. If headed mode shows a layout-changing infobar, retry the click
after the layout settles. For high-risk sites, prefer `instanceId: "user"` to
drive the user's signed-in browser: it has no managed-automation traces,
but requires the extension to be online and cannot run headless.

## WSL2 / Windows Chrome

If the bridge runs in WSL2 and Chrome runs on Windows, Windows Chrome can only
reach the bridge over `localhost` when WSL2 mirrored networking is enabled
(`networkingMode=mirrored` in `.wslconfig`, Windows 11 22H2+), or when the port
is forwarded. Alternatively, run the bridge on Windows.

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

Include the OS, Chrome/Chromium and Node.js versions, the bridge command line
(without the token), the exact error text, and bridge stderr. Never include the
pairing token, cookies, or private page content.
