# ChromaBridge v1.0.2 Installation and Usage Guide

ChromaBridge (霁桥) consists of a Chrome extension and a single-file bridge: the extension executes browser actions, and the bridge exposes browser capabilities to AI clients over the Model Context Protocol (MCP). The extension does not include any LLM/AI features; the model is provided by an MCP client such as Claude Code or Cursor.

The extension and bridge authenticate each other with a pairing token: the bridge must be explicitly configured with a token, and the extension must be given the same value in its popup before it can connect.

---

## 0. Package contents

| File                                | Description                                                                                                      |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `chromabridge-extension-v1.0.2.zip` | Extension package (2,862,419 B, approximately 2.86 MB; 10,528,816 B unpacked, approximately 10.53 MB / 80 files) |
| `chromabridge-bridge-v1.0.2.mjs`    | Single-file bridge (1,168,867 B, approximately 1.17 MB, with all dependencies bundled)                           |
| `插件编写手册.md`                   | User-script (plugin) metadata, GM API, and examples                                                              |
| `使用说明.md`                       | This document: installation, configuration, and usage                                                            |
| `mcp-config.example.json`           | Generic MCP client configuration example (includes `CHROME_MCP_BRIDGE_TOKEN`)                                    |
| `TOOLS.md`                          | Complete tool reference (57 tools)                                                                               |
| `SECURITY.md`                       | Security model and permissions                                                                                   |
| `LICENSE`                           | Project MIT license                                                                                              |
| `LICENSES/GPL-3.0.txt`              | Full GPL-3.0 license text (Wappalyzer technology fingerprint dataset)                                            |
| `LICENSES/MPL-2.0.txt`              | Full MPL-2.0 license text (axe-core)                                                                             |
| `THIRD_PARTY_NOTICES.md`            | Third-party components, dataset licenses, and GPL-3.0 source availability                                        |
| `SHA256SUMS.txt`                    | File checksums (covering the 12 release files other than itself, including `LICENSES/` and the documentation)    |
| `RELEASE_NOTES.md`                  | Changes in this release                                                                                          |

> **v1.0.2 release notes**: This release is a security and stability update. It adds a CDP debugger toolset (breakpoints, pause/step control, paused-frame scope evaluation, and script reading/saving), optional anti-detection stealth and trusted clicks, and network `initiator` call stacks with WebSocket payload analysis. It fixes origin-policy and wildcard matching, bridge concurrent disposal and pending-request routing, record-and-replay cron/listener/checkpoint behavior, i18n and output serialization, image and floating-drag resource cleanup, and other issues, and removes duplicate implementations and unreachable code. The release provides **57 MCP tools** with `minimal` / `core` / `full` profiles, a zero-install single-file bridge, user scripts with a full GM compatibility layer, record-and-replay/workflows, the Web Toolkit, WebRTC privacy, and proxy pools. Tool results and captured data are returned verbatim without defensive redaction or masking; policy rules, `confirm` gates, SSRF/path allowlists, pairing-token/HMAC authentication, and read-only rules remain in effect. `chrome_screenshot` defaults to `savePng: false` and includes agent screenshot guidance. The manifest, the bridge `PRODUCT_VERSION`, and all package versions are unified at `1.0.2`. Of the 13 files in the package, 12 are verified by `SHA256SUMS.txt` (including `LICENSES/` and this document).

---

## 1. System requirements

- Chrome / Chromium **116+** (the latest stable release is recommended)
- **Node.js 22+** (required only to run the `.mjs` bridge)
- Windows, macOS, or Linux

---

## 2. Generate a pairing token

The pairing token is a hexadecimal string of at least 32 characters. Generate one once and store it securely:

```bash
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
```

The bridge keeps the token in memory only and never writes it to disk; the extension stores it in `chrome.storage.local`. When the bridge is started manually, it echoes the token in grouped form for verification. When an MCP client launches the bridge with `--stdio`, the bridge only reports that a token is configured, so the token does not enter client logs.

---

## 3. Install the extension

1. Extract the zip archive to a permanent directory (for example, `~/apps/chromabridge`).
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the extracted directory.
3. Verify that the extension ID is `cdkefhjjhbjddbbgginjcefgiamkkghp`. The package includes a fixed key, so the ID is identical on all machines; the bridge accepts only this ID by default.
4. Click the extension icon to open the popup (which uses the original "Prism Bridge · 棱镜霁桥" logo: a neon rainbow arch bridge, a warm sun, and teal/violet browser-window nodes with white inner windows on a transparent background). The popup, side panel, and other interfaces provide a Chinese/English switch at the upper right (`uiLocale`, default `zh-CN`, stored in `chrome.storage.local`, and applied immediately). At this point, the connection card showing "Not paired" is expected.

---

## 4. Start the bridge and pair

### Option A: Launched automatically by the MCP client (recommended)

Place `chromabridge-bridge-v1.0.2.mjs` at a fixed path, for example `~/tools/chromabridge-bridge.mjs`.

Claude Code:

```bash
claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<token> -- node ~/tools/chromabridge-bridge.mjs --stdio
```

Generic client:

```json
{
  "mcpServers": {
    "chromabridge": {
      "command": "node",
      "args": ["/absolute/path/to/chromabridge-bridge-v1.0.2.mjs", "--stdio"],
      "env": {
        "CHROME_MCP_BRIDGE_TOKEN": "<token>"
      }
    }
  }
}
```

### Option B: Run manually as a persistent process (HTTP mode)

```bash
CHROME_MCP_BRIDGE_TOKEN=<token> node ~/tools/chromabridge-bridge.mjs
# Or specify a port
CHROME_MCP_BRIDGE_TOKEN=<token> node ~/tools/chromabridge-bridge.mjs --port 12308
```

The client connects to `http://127.0.0.1:12307/mcp` (using the same port as the bridge) and sets the header `Authorization: Bearer <token>`. The token is accepted only in the request header; token query parameters in the URL are not accepted.

Using the environment variable is recommended because the token does not appear in process arguments; `--token <token>` is also supported. The primary command name is `chromabridge-bridge`, and the compatibility aliases `chrome-mcp-plus-bridge`, `chrome-mcp-bridge`, and `mcp-chrome-bridge` are retained.

### Complete pairing in the popup

1. Verify that the port in the popup matches the bridge port.
2. Paste the same token into the **Pairing token** field and click **Save and connect**.
3. The status changes to **Connected** when pairing succeeds; on failure, the specific reason is displayed.

The pairing token, listening port, and MCP configuration type (single-file or HTTP) are stored in `chrome.storage.local`:

- Reopening the popup fills in the saved values automatically; no re-entry is required.
- After a service-worker restart, the extension reconnects automatically using the saved values.
- Updating the extension by overwriting the original directory and clicking **Reload** (rather than removing and reinstalling it) preserves these settings.
- The pairing token is saved when the input loses focus; if the connection fails, the extension rolls back to the previous working token.

---

## 5. Verify the connection

1. The popup shows **Connected**.
2. The MCP client's tool list shows **57 tools** (plus dynamic tools for published workflows).
3. Run a read-only call: `get_windows_and_tabs`.

---

## 5.1 Multiple browser instances

- When the extension is first loaded in a Chrome or Edge profile, the profile generates a random UUID instance ID (stored in that profile's `chrome.storage.local`). The ID can be viewed and copied in the popup, and an alias can be assigned (for example, "Work" or "Personal").
- All paired instances can stay connected at the same time without disconnecting one another.
- `chrome_list_instances` lists the currently connected instances, including:
  - `instanceId`, alias, whether the instance is the current default target, and connection/last-active times;
  - Browser name and version, User-Agent, platform, architecture, language, and incognito status;
  - Extension version, window count, focused window, tab count, and the title and URL of the active tab.
- All browser tools accept the optional `instanceId` parameter. When provided, the call runs only on that instance; when omitted, the call uses the silent background browser by default (see 5.2). If the background browser is enabled but cannot start or connect, the call **fails with an error (fail-closed)** and does not silently fall back to the user's browser.
- Special values are also supported: `instanceId: "user"` or `"active"` uses the most recent user browser, and `instanceId: "background"` explicitly uses the background browser. Omitting `instanceId` uses the connected user/active browser only when the background browser was explicitly disabled at startup with `--no-background` / `CHROME_MCP_BACKGROUND=0`.
- Routing results and errors include `effectiveInstanceId` and `fellBack` metadata so callers can confirm which instance handled the request.
- Example call:

  ```json
  {
    "name": "chrome_navigate",
    "arguments": { "instanceId": "user", "url": "https://example.com" }
  }
  ```

- Aliases affect display only; routing always uses `instanceId`.

---

## 5.2 Managed browser instances (silent by default / multiple isolated instances)

By default, tool calls without `instanceId` cause the bridge to **automatically launch a headless Chromium instance**. This opens no visible window, does not take focus or tabs from the user's browser, and does not read or modify the user browser's login state.

- The instance starts on demand the first time a tool is used, then remains running. It shuts down automatically after 10 minutes of idle time by default (`--background-idle-minutes` is configurable; `0` disables automatic shutdown).
- The background instance loads the same extension and connects to the bridge with the same pairing token. In `chrome_list_instances` it appears with `background: true` and the alias "Background browser" ("Regular browser" in regular mode).
- To operate on the browser the user already has open, explicitly pass `instanceId: "user"` (or a specific instance ID from `chrome_list_instances`).
- The management tool is `chrome_background_browser`, with `action` set to `status`, `start`, or `stop`.
- **Two launch modes** (pass `mode` to `start`):
  - `private` (default): headless mode with a temporary profile in the system temporary directory; login state is not retained. Intended for one-off tasks.
  - `regular`: **only makes the window visible** and allows manual login; whether the profile is retained is determined by `retainProfile` / `profile`, and profiles are no longer persisted implicitly.
  - If `mode` is omitted, the current instance's mode is kept. Changing the mode restarts the instance (with a different profile and window mode).
  - Both modes use a dedicated profile that is not the user's current browser profile. To reuse the user's browser login state, use `instanceId: "user"`.
  - `regular` does not shut down automatically on idle by default (a visible window may be in manual use); temporary instances delete their profiles on stop, crash, or bridge shutdown.
- **Multiple isolated instances**: passing `count: 1-8` to `start` launches several instances at once, each with its own process, profile, and `instanceId`. Route with the returned IDs, and stop instances with `id` or `all: true`. All instances are temporary by default and delete their profiles when destroyed.
- **Retaining profiles**: `retainProfile: true` retains the profile under `~/.config/chrome-mcp-plus/profiles/instance-<id8>`, or `profile: "<name>"` (1–32 letters, digits, dots, underscores, or hyphens) uses a named persistent profile (`<name>-1..<name>-N` is generated when `count > 1`). Named or retained profiles are not deleted automatically.
- **Security policy** (see 5.3) and **tool profiles** (see 5.4) also apply to the managed instance call path.
- Dependencies:
  - A runnable Chrome/Chromium executable on the local machine (prefer Chromium or Chrome for Testing; branded Chrome/Edge may ignore `--load-extension`).
  - The unpacked extension directory (the directory containing `manifest.json`). The bridge searches common locations automatically; if the directory is not found, specify it with `CHROME_MCP_EXTENSION_PATH`.
  - Regular mode requires a graphical session (on Linux, `DISPLAY` or `WAYLAND_DISPLAY`). In a headless environment, pass `headless: true`.
- Configuration (bridge launch flags or environment variables):
  - `--no-background` / `CHROME_MCP_BACKGROUND=0`: disable the background browser;
  - `--browser-path <path>` / `CHROME_MCP_BROWSER_PATH`: specify Chromium/Chrome; if you are unsure which browsers are installed, run `node chromabridge-bridge.mjs doctor` to view detected browsers, versions, and Chrome for Testing guidance;
  - `--extension-path <dir>` / `CHROME_MCP_EXTENSION_PATH`: specify the unpacked extension directory;
  - `--background-mode <private|regular>` / `CHROME_MCP_BACKGROUND_MODE`: default launch mode;
  - `--background-profile <dir>` / `CHROME_MCP_BACKGROUND_PROFILE`: for a single-instance launch, use and retain this explicit profile directory (legacy); ignored when `count > 1`, where each instance receives a temporary profile;
  - `--background-regular-profile <dir>` / `CHROME_MCP_BACKGROUND_REGULAR_PROFILE`: for a single-instance regular launch, use and retain this explicit directory (legacy); ignored when `count > 1`;
  - `--background-headed`: show a window in private mode as well (debugging);
  - `--background-idle-minutes <n>` / `CHROME_MCP_BACKGROUND_IDLE_MS`: idle shutdown time (`0` disables automatic shutdown; defaults: 10 minutes for private, no automatic shutdown for regular);
  - `--stealth` / `CHROME_MCP_STEALTH=1` (or `stealth: true` on a single `start` call): explicitly enable anti-detection hardening (remove the HeadlessChrome UA, randomize the window size and align the headless `screen` geometry with it, remove `--disable-gpu`, and add `--disable-blink-features=AutomationControlled`). This can be combined with `--stealth-timezone` / `CHROME_MCP_STEALTH_TIMEZONE`, `--stealth-locale` / `CHROME_MCP_STEALTH_LOCALE`, and `--stealth-user-agent` / `CHROME_MCP_STEALTH_USER_AGENT` (or `timezone` / `locale` / `userAgent` on `start`; time zones are validated as IANA, locales as BCP 47, and the UA as printable ASCII of at most 512 characters, with invalid values rejected). `--no-stealth` / `stealth: false` explicitly disables it; default behavior is unchanged.
- Both modes use a dedicated profile fully isolated from the user's browser; the pairing token is stored in that profile's extension storage.
- **High-risk sites**: prefer `instanceId: "user"` to drive the real browser (real login state, no managed automation traces). The extension must be online, and the browser cannot be headless. Even with stealth enabled, managed instances still use a separate temporary profile and do not disguise WebGL, TLS, or behavioral characteristics.
- When launching the background browser, all `CHROME_MCP_*` environment variables (including the pairing token) are stripped to prevent the token from leaking into the browser process tree. On Linux, when running as root without explicitly setting `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`, the bridge refuses to start rather than silently disabling the Chrome sandbox.
- **Default routing is fail-closed**: when the background browser is enabled (the default), a call without `instanceId` that cannot start or connect to the background browser (missing extension path, branded Chrome ignoring `--load-extension`, Linux root without `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`, and similar cases) returns an actionable error and **does not silently switch to the user's browser**. To operate on the user's browser, explicitly pass `instanceId: "user"`, or start the bridge with `--no-background` / `CHROME_MCP_BACKGROUND=0`. An explicit `chrome_background_browser {action:"start"}` call also fails fast when the extension directory is missing.

---

## 5.3 Security policy and raw output

Policy file: `~/.config/chrome-mcp-plus/config.json` (or a path specified with `--config` / `CHROME_MCP_CONFIG`):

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

- `allowedOrigins` / `blockedOrigins`: restrict URL arguments of `chrome_navigate`, `chrome_get_web_content`, `chrome_network_request`, and `chrome_window`; block rules take precedence. Rules support exact origins, `*.example.com`, `https://example.com/docs/*`, and `*://example.com/*`. Once any rule is configured, all non-HTTP(S) URLs are rejected. While rules are active, mutating actions of `chrome_http_rules` and `chrome_proxy` are also rejected.
- `readOnly`: by default, only pure read tools are allowed (`get_windows_and_tabs`, `chrome_list_instances`, `chrome_read_page`, `chrome_screenshot` (forced to `savePng: false`; an explicit `savePng: true` is rejected), `chrome_get_web_content`, `chrome_console`, `chrome_get_css_styles`, `chrome_wait_for`, `chrome_history`, `chrome_bookmark_search`), together with the enumerated safe actions of mixed tools (`chrome_page_audit` actions `a11y` / `report` / `snapshot` / `diff` / `frames` / `collect`, **not `focus`**; `chrome_storage` only `list` / `get` / `export`; `chrome_cookies` only `get`; `chrome_http_rules` only `list`; `chrome_user_agent` `get` / `list_presets`; `chrome_detect_tech` `get` / `detect` / `settings_get`; `chrome_proxy` / `chrome_webrtc` / `chrome_web_editor` / `chrome_element_marker` `status`; `chrome_element_markers` `list` / `get`; `chrome_user_scripts` `status` / `list` / `get` / `export`; `chrome_background_browser` only `status`; `chrome_debugger_*` rejected by default, and when explicitly allowed only `breakpoint list`, `control status`, `inspect frames/scopes/scope_props`, and `script list/search/get` are available). **`chrome_print_pdf`, `chrome_javascript`, `chrome_network_capture` (including `export_har`), `performance_*`, page reloads, and write operations are rejected by default** and must be explicitly allowed through `allowedTools` when needed.
- **Read-only enforced parameters**: in read-only mode, `chrome_screenshot` is forced to `savePng: false` before dispatch (an explicit `savePng: true` is rejected during preflight). Read-only mode still restricts tools and actions and retains `confirm` gates, but does not redact or mask results.
- `disabledTools`: exact names or trailing `*` wildcards (for example, `chrome_network_*`). Matching tools are hidden from the list and rejected when called; the same applies to preflight checks for `chrome_background_browser` and `chrome_batch` sub-calls. Legacy tool names not present in the registry are rejected before dispatch.
- Command-line flags and environment variables take precedence over the file: `--allow-url`, `--block-url`, `--read-only`, `--allow-tool`, `--disable-tool`, `--config`, and `CHROME_MCP_ALLOWED_ORIGINS` / `CHROME_MCP_BLOCKED_ORIGINS` / `CHROME_MCP_READ_ONLY=1` / `CHROME_MCP_ALLOWED_TOOLS` / `CHROME_MCP_DISABLED_TOOLS` / `CHROME_MCP_CONFIG`.
- **Raw tool results**: the bridge does not hide credentials, tokens, or cookies, and does not strip control or invisible characters from result text. `chrome_network_capture`, `chrome_network_request`, `chrome_console`, `chrome_cookies`, `chrome_http_rules`, `chrome_proxy`, `chrome_storage`, `chrome_page_audit`, `chrome_javascript`, and staged HAR/trace data retain their original values. `chrome_cookies` values are included only when `includeValues: true` or `details: true` is set (and are returned raw); `chrome_storage` values are returned raw (still subject to size limits). There are no `--redact` / `--no-redact` options, no `CHROME_MCP_REDACT` variable, and no `redact` / `allowRaw` / `raw` parameters. Results remain subject to byte budgets and `select` / `omit` field projection. Treat results as sensitive data.
- **Hub reuse and policy**: `--stdio` reuses a running hub only after the hub proves knowledge of the same token through `/ping`. If policy, origin, or background flags (`--read-only`, `--tool-profile`, `--disable-tool`, `--background-*`, etc.) are supplied on the command line or in the environment without an explicit `--reuse-hub`, startup is refused. Explicit reuse accepts the running hub's policy. Hub mode (without `--stdio`) never reuses another process; the stdio proxy re-verifies the hub identity on every connect or reconnect.
- **Chain proxy relay authentication**: the bridge generates a random, per-relay `Proxy-Authorization` credential for each proxy chain's local relay (verified in constant time), and the extension supplies it automatically through `chrome.webRequest.onAuthRequired`. An **old extension with a new bridge** requires upgrading the extension as well, or disabling this requirement temporarily by setting `CHROME_MCP_PROXY_RELAY_AUTH=0` (also accepts `false` / `off`) in the bridge environment.
- **Bridge file access**: uploads and reads are restricted to a fixed root directory and the `CHROME_MCP_UPLOAD_DIRS` allowlist (validated after `realpath` normalization; NUL, absolute paths, and `..` are rejected). Downloads allow HTTPS only, reject private and reserved addresses at both resolution and connection time, and limit redirect count and total bytes. HAR/trace files written to the staging directory are written with raw content (no redaction and no `redacted` field). The cleanup interface permits only files inside the temporary directory.
- **Origin and sender validation**: CORS compares exact origins and rejects `Origin: null`; extension messages require `sender.id` and an exact `chrome-extension://` origin; the hub verifies an HMAC identity proof before handing out the bearer token. URL-shaped parameters for markers, user scripts, and import URLs are also subject to the origin policy.
- Page-derived text may contain prompt-injection content or control characters. Results are returned as-is and do not replace human review.
- Note: URL policies cover only tool URL arguments, not redirects, subresources, navigation triggered by page scripts, or record-and-replay flows. See [SECURITY.md](https://github.com/YZBRH/ChromaBridge/blob/main/SECURITY.md) for the complete description.

---

## 5.4 Tool profiles

- `--tool-profile minimal|core|full` (or `CHROME_MCP_TOOL_PROFILE`):
  - `minimal`: 9 core tools;
  - `core`: 27 commonly used tools;
  - `full` (default): all 57 tools, plus up to 20 dynamic tools from published workflows.
- Profiles affect both `tools/list` and calls: tools outside the active profile are rejected with guidance on how to widen it.
- Tools unavailable by default in read-only mode, legacy tool names not in the registry, and tools matched by `disabledTools` (including `chrome_batch` / `chrome_background_browser` sub-calls) are removed from `tools/list` and rejected before dispatch. Mixed tools advertise only their safe actions, and the same checks run again at call time. Dynamic workflow tools are requested only under `full` and at most 20 are exposed.
- `tools/list` is sorted by name for more stable client caching, and every tool carries MCP annotations (read-only / destructive / idempotent / open-world) to help clients choose.
- For complete tool parameter documentation, see [TOOLS.md](TOOLS.md) (generated by `node scripts/generate-tools-doc.mjs`).

## 5.5 MCP context optimization and result budgets

This release systematically optimizes MCP session context usage. The final tool count is 57 (including `chrome_storage`, `chrome_batch`, `chrome_page_audit`, and others):

- **`tools/list` trimming**: measured static lists are 9 tools for minimal, 27 for core, and 57 for full (budget caps of 14,336 / 38,912 / 79,872 B respectively); initialization instructions remain concise. Tool descriptions are compressed, while tool names, parameter names, types, enums, defaults, and required fields remain unchanged.
- **In-process fast path and cache**: when a `--stdio` bridge owns the hub itself, `tools/list` is generated in-process, taking about **2–5 ms** on the first call and about 1–2 ms on repeated calls; reusing an external hub still uses HTTP (about 51 ms). Dynamic-tool probing for published workflows is capped at 1.2 s; after a failure or timeout, the previous cache is returned during a 10 s cooldown.
- **Result budgets**: a single text result is capped at `CHROME_MCP_MAX_RESULT_BYTES=524288` bytes by default (set to `0` to disable). When exceeded, a valid compact JSON object `{"truncated":true,"totalBytes":N,"preview":"..."}` is returned, with the preview length adapting to the budget. To retrieve full content, use the per-tool `full` / `limit` / `max*` parameters.
- **Image budgets**: the default total image budget is 4 MiB (`CHROME_MCP_MAX_IMAGE_TOTAL_BYTES` / `CHROME_MCP_MAX_IMAGE_BYTES`). Over-budget images are replaced by metadata placeholder blocks (base64 is not sliced); `chrome_batch` aggregates images from all targets as `content` image blocks.
- **Result serialization**: result JSON is compact by default; `CHROME_MCP_PRETTY_RESULTS=1` switches to two-space indentation for manual inspection. Result content is not redacted or masked.
- **Screenshots**: `chrome_screenshot` returns a compressed JPEG image block plus metadata (MIME type, dimensions, tab, URL, byte count) by default. **`savePng` defaults to `false` and writes nothing to disk**; the original image is saved only when `savePng: true` is passed explicitly (PNG or JPEG matching the response), and `storeBase64: false` requires `savePng: true` to output a file. `format:"png"` with `storeBase64:true` returns a lossless PNG; pass `includeTextBase64:true` when text base64 is needed. `chrome_computer` screenshots, batch `devices` captures, and internal record-and-replay/workflow screenshots never save files. `annotate:true` draws numbered boxes on a viewport screenshot for up to 40 visible interactive elements and returns a bounded `annotations` legend (main frame only, page DOM unchanged; `fullPage` is ignored with a notice, and `selector` / `devices` are mutually exclusive with annotations). Output is always PNG, and with `savePng:true` it is saved as `<name>_annotated_<timestamp>.png`. Agents should use `chrome_screenshot` rather than bypassing it through page JS canvas/blob/data-URL downloads.

New pagination and limit parameters (defaults apply when omitted):

| Tool                     | New parameters                                                  |
| ------------------------ | --------------------------------------------------------------- |
| `chrome_read_page`       | `maxLines` (300; 0 = all), `offset`, `full`                     |
| `chrome_get_web_content` | `maxChars` (20,000), `maxHtmlChars` (200,000), `offset`, `full` |
| `chrome_console`         | `includeRawArgs`, `includeStack`, `maxTextChars` (16,000)       |
| `chrome_network_capture` | `maxBodyBytes` (8,192), `maxTotalBytes` (262,144), `fullBodies` |
| `chrome_network_request` | `maxResponseBytes` (65,536), `fullResponse`                     |
| `chrome_cookies`         | `details`, `includeValues`, `limit` (100), `offset`             |
| `chrome_detect_tech`     | `detail` (`summary` / `full`)                                   |
| `chrome_proxy`           | `includeSettings`                                               |
| `get_windows_and_tabs`   | `limit` (100), `includeTitles` (default true), `full`           |
| `chrome_get_css_styles`  | `includeRuleProperties`, `maxRules` (20)                        |
| Record-and-replay flow   | `includeFailureScreenshot`                                      |

## 6. Focus policy (no focus stealing by default)

- Operations always run silently: new tabs open in the background, and the active tab and window focus are left unchanged.
- There is no global focus setting; the caller decides whether to take over. When needed, pass `takeover: true` in the tool parameters (per call).
- In silent mode, `chrome_switch_tab` reports that takeover is required.
- Screenshots of background tabs use CDP and do not bring the tab to the foreground.
- While `chrome_emulate` is active, the debugger stays attached to that tab until `reset:true`.

---

## 7. Tool list (57)

**Instance / tabs / windows**
`chrome_list_instances`, `chrome_background_browser`, `get_windows_and_tabs`, `chrome_navigate`, `chrome_switch_tab`, `chrome_close_tabs`, `chrome_window`

**Batch**
`chrome_batch` (up to 8 instances in parallel, isolated per target)

**Reading / screenshots**
`chrome_read_page`, `chrome_get_web_content`, `chrome_page_audit` (a11y / report / DOM snapshot and diff / frames / collect / focus), `chrome_screenshot`, `chrome_print_pdf`

**Interaction**
`chrome_computer`, `chrome_click_element`, `chrome_fill_or_select`, `chrome_fill_form`, `chrome_keyboard`, `chrome_hover`, `chrome_scroll`, `chrome_upload_file`, `chrome_handle_dialog`, `chrome_request_element_selection`

**Waiting / state**
`chrome_wait_for`

**JS / network / debugging**
`chrome_javascript`, `chrome_console`, `chrome_network_request`, `chrome_network_capture`, `chrome_network_mock`, `chrome_init_script`, `chrome_get_css_styles`, `chrome_handle_download`

**Cookies / data**
`chrome_cookies`, `chrome_history`, `chrome_bookmark_search`, `chrome_bookmark_add`, `chrome_bookmark_delete`, `chrome_storage` (local/session/IndexedDB)

**Emulation / performance / recording**
`chrome_emulate`, `performance_start_trace`, `performance_stop_trace`, `performance_analyze_insight`, `chrome_gif_recorder`

**Web Toolkit**
`chrome_http_rules`, `chrome_user_agent`, `chrome_detect_tech`, `chrome_proxy`, `chrome_webrtc`

**Additional features**
`chrome_web_editor` (web editor status/toggle), `chrome_element_marker` (element-marker overlay), `chrome_element_markers` (marker data CRUD), `chrome_user_scripts` (user-script management/run/import/export)

Tool behavior notes: explicitly passing a nonexistent `tabId` returns an error rather than silently falling back to the active tab. `chrome_read_page`, `chrome_javascript`, `chrome_computer`, `chrome_hover`, and `chrome_upload_file` support numeric `frameId` for precise iframe operations (numeric frame IDs can be obtained with `chrome_page_audit action:"frames"`). Screenshot `selector` and full-page capture are mutually exclusive, with `selector` taking precedence. Screenshots return an image block plus approximately 140 B of metadata text by default (base64 is not duplicated; `includeTextBase64` is optional). `chrome_read_page` returns at most 4,000 rows per traversal, has a 20,000-node visit budget, truncates attribute values at 160 characters, caps a single response at 256 KiB, and returns stop metadata when truncated. Large results are bounded by `CHROME_MCP_MAX_RESULT_BYTES` and can be widened with `full` / `limit` / `max*` (see 5.5). `chrome_cookies` `clear` requires `all:true` when no url/domain filter is given; `chrome_bookmark_delete` by URL requires `all:true`.

## 7.1 HAR, storage, devices, and network/CPU presets

- **HAR 1.2 export/import**: `chrome_network_capture` adds the `export_har` / `import_har` actions, with corresponding entries in the sidebar's Network Debugging capture/intercept workbench.
  - Export and import preserve Cookie, Authorization, token, and other values as well as query parameters and bodies verbatim; there are no `redact` / `allowRaw` parameters. Read-only mode hides and rejects `chrome_network_capture` (including `export_har`) by default.
  - Import supports an inline HAR object (`har`, up to 5 MB), an allowlisted bridge path (`filePath`), or an HTTPS URL (`fileUrl`, downloaded first to the bridge upload directory). HAR/trace files written to the staging directory are saved with raw content (no `redacted` field). Staged files can be cleaned up, and old files are removed automatically.
  - To use `chrome_network_capture` (including `export_har`) in read-only mode, explicitly allow it with `allowedTools`. `import_har` is a write operation and is always rejected in read-only mode.
- **Auto-stop persistence**: when a capture stops automatically due to `maxCaptureTime` / `inactivityTimeout`, the result is written to persistent storage (per tab), and a subsequent `stop` can read and return it with `autoStopped:true`.
- **WebSocket/GraphQL capture**: with the Debugger backend, `chrome_network_capture` captures WebSocket sessions and frames by default (`includeWebSockets` defaults to true; `maxFrameBytes` defaults to 2,048 and `maxTotalFrameBytes` to 262,144; `fullFrames` retains complete frames but still respects the total limit), and identifies GraphQL operations from requests. The webRequest backend cannot observe frames. Frames and request bodies are kept verbatim, subject only to the total byte budget.
- **Device presets**: `chrome_emulate` `device` and `chrome_screenshot` `device` / `devices` support 14 presets (iPhone SE, iPhone 14, iPhone 15 Pro Max, Pixel 7, Pixel 8, Galaxy S23, iPad mini, iPad Air, iPad Pro 12.9, Surface Pro 7, Desktop 1280/1440/1920, MacBook Air 13). Presets bundle viewport/DPR/mobile/touch/UA. Batch screenshots run on up to 6 devices serially, returning an image block and metadata per device, and restore the previous emulation state afterward.
- **Page storage inspection/editing**: `chrome_storage` supports `local` / `session` / `indexeddb` with actions `list` / `get` / `set` / `remove` / `clear` / `export` / `import`; values are returned verbatim (no `raw` parameter; still subject to size limits). Read-only mode allows only `list` / `get` / `export`; `clear` (and IndexedDB `remove`) require an explicit `confirm:true`.
- **Emulation presets**: `chrome_emulate` adds `networkProfile` (`slow3g` / `fast3g` / `4g` / `offline` / `cable`) and `cpuProfile` (`none` / `4x` / `6x` / `10x`). An explicit `network` field takes precedence over the preset, and `cpuThrottlingRate` takes precedence over `cpuProfile`.

## 7.2 Batch calls and request workbench

- **Batch calls**: `chrome_batch` runs the same browser tool in parallel across up to 8 instances. `concurrency` is 1–4 (default 2), `timeoutMs` defaults to 30,000, and `continueOnError` defaults to true. Results form an ordered array per target, and one target's failure does not fail the batch. `args` does not accept nested `chrome_batch`; sub-tools are subject to the same tool profiles and `disabledTools`. Image results are aggregated as `content` image blocks; images exceeding the 4 MiB image budget are replaced by metadata placeholder blocks.
- **API collections and environments**: the request workbench can save request collections (up to 50 collections with 200 entries each) and environments (up to 30 environments with 100 variables each). `{{var}}` substitutes values in the URL, headers, and text body; unresolved variables are left as-is when sending and reported. Collection export preserves Authorization/Cookie/token values verbatim and has no `allowRaw` parameter; import is capped at 5 MB.
- **Replay confirmation and response diff**: POST/PUT/PATCH/DELETE requests prompt for confirmation before replay. Users can compare up to two historical responses, or a historical response against the current response, with status-code, header, and body differences.

## 7.3 Page audit (chrome_page_audit)

All actions except `focus` are read-only and belong to the `core` profile, with no external dependencies. All injected functions are fixed and do not accept free-form code. `a11y` / `snapshot` / `diff` do not read form values; `collect` reads and returns them verbatim only when `fields` explicitly requests `value` / `attr:value` (including password fields, without redaction). `engine` defaults to `axe` (axe-core 4.14.1, WCAG 2.1 A/AA) and automatically falls back to the built-in lite engine on failure.

- `action: "a11y"`: axe (or lite) accessibility audit, supporting `scope` to limit the subtree, `maxIssues` defaulting to 200 (maximum 500), `includeContrast:true` to sample WCAG AA text contrast, and `frameId`.
- `action: "snapshot"`: deterministic DOM snapshot with `maxNodes` defaulting to 2,000 (maximum 20,000) and an optional `name`. Stores up to 3 snapshots per tab within a 1 MB session budget; snapshots are cleared when the tab closes and evicted by age and LRU.
- `action: "diff"`: compares two snapshots, or a snapshot against the current DOM; `snapshotId` defaults to the latest and `targetSnapshotId` selects the second. Returns additions, removals, changes, and truncation flags.
- `action: "frames"`: returns same-origin/cross-origin iframe reachability, merges numeric `frameId` / `parentFrameId` values from `chrome.webNavigation.getAllFrames` (descendants of the current audited frame only), and adds synthetic entries for OOPIF/cross-origin subtrees not listed by webNavigation. Entries are matched by DOM tree order and parent chain, with duplicate URLs claimed in traversal order, so numeric `frameId` values can be passed directly to tools that accept them.
- `action: "focus"`: outputs focusable elements in composed DOM order (positive tabindex first, then natural order; disabled/inert/hidden/aria-hidden/tabindex<0 excluded). `maxNodes` defaults to 200 (maximum 1000) and returns name, selector, tabIndex, focus indication, and summary. Focus indication uses a two-pass sampled style diff (covering outline offset, all four borders, color, textDecoration, filter, and transform, and forcing the real `:focus-visible` style); when there is no diff and the element is not focus-visible, the result is `unknown`. Background tabs return `documentHasFocus:false`, `indicator:"unknown"`, and a `document_not_focused` warning rather than falsely reporting a missing focus ring; `frameId` is supported. This action focuses elements and triggers page focus/blur events, so it **is not a read-only action** and is removed/rejected under read-only policy (unless explicitly allowed with `allowedTools`). After the audit, focus is restored to the original element or cleared back to `body`.
- `action: "report"`: reuses the same accessibility audit (axe by default, falling back to lite; supports `includeContrast`/`scope`/`maxIssues`/`frameId`). `format:"markdown"` (default) outputs a readable report beginning with `# Accessibility QA report`; `format:"json"` returns `summary.byImpact/total/rules` with compact violations. Limited to 50 rules, 3 nodes per rule, and 200 characters per field; this is a read-only action. URLs and fallback titles in the report are returned verbatim (not redacted); Markdown escapes only headings, URLs, rule text, and node text inline.

## 7.4 Performance, size, and stability

- **Size**: the v1.0.2 release zip is **2,862,419 B** (approximately 2.86 MB; 97 zip entries), and unpacks to **10,528,816 B** (approximately 10.53 MB, **80** files). `background.js` is **1,518,643 B**, the bridge is **1,168,867 B** (approximately 1.17 MB), and `inject-scripts` is **278,487 B** (16 files, 271.96 KiB, below the 272 KiB budget). The content-script technology fingerprint database is 881,041 B, with the full database retained in the background.
- **Performance**: `chrome_read_page` takes 43 ms for 1k rows and 62 ms for 20k rows (maximum 4,000 rows returned per traversal, 20,000 visited-node budget); screenshot burst timeouts are 0/25, with viewport at approximately 43–70 ms, fullPage at approximately 80–186 ms, and savePng at approximately 100 ms; technology detection takes 109 ms (regular pages) / 133 ms (complex pages); `tools/list` takes approximately 2–5 ms in-process for the first call and 1–2 ms for repeats (about 51 ms when reusing an external hub); bridge startup takes approximately 247–283 ms.
- **Security**: the GM bridge uses encrypt-then-MAC over a per-execution `MessagePort` (independent keys and strict bidirectional sequence numbers; pages see only ciphertext and cannot forge or decrypt messages; `GM_*` is no longer attached to `window`). `window.postMessage` carries no token or payload. Page request caching is explicit opt-in and isolated per tab, with headers and bodies saved verbatim (subject to size limits). WebSocket URLs, frame URLs, and frame bodies are retained verbatim; caps are clamped at 0; nested HARs, collections, and page-cache bodies are stored verbatim; HAR file reads enforce maxBytes before reading; collection load errors do not overwrite existing data; CDP commands use a 5 s timeout with retries; automatic GIF capture has a 2 s stop cap; debugger stop snapshots before detaching; record-and-replay checkpoints fall back locally; upload roots reject symlinks; the background browser uses `--remote-debugging-pipe` (no TCP CDP exposure); IPv6 transition addresses are blocked by SSRF protection; the obsolete Google content script was removed; tool results and captured data are not redacted or masked.
- **Correctness**: when `fullPage` is omitted, screenshots default to the viewport (an explicit `true` captures the full page; `selector` takes precedence); the technology-detection normalized-JS cache drops from 11.5 s to 28 ms (5,642 globals); `chrome_storage` IndexedDB supports exact `get` and versioned export/import; HAR timing sums and base64 fidelity are preserved; stable-snapshot TTL boundary tests cover timing jitter under high load.
- **Reliability**: record-and-replay checkpoints/keepalive and restart recovery, cold-start trigger buffering, network-capture keepalive/startup serialization, per-tab CDP session mutual exclusion, and aggregated result budgets; toolset session-storage uses an 8 MiB global / 3 MiB per-entry LRU budget and throws an error when exceeded; the proxy-pool rotation alarm is created only when a pool exists that can rotate and is in use; GIF recording stops and releases resources when the tab closes.
- **Interface and theme**: the dark-theme redesign uses a warm-neutral semantic palette across the popup, side panel, toolkit, workflows, builder, welcome page, and install page, with WCAG AA/AAA contrast verified for each item. The popup uses a native full-bleed frame (no inner rounded outline or inset stroke ring), with unified radius tokens; fixes cover double borders in the popup/sidepanel/toolkit/builder/welcome/install views, teleported dark dialogs, focus-ring clipping, sticky headers, and scrollbar corners. Themed root backgrounds and `color-scheme`, transparent scrollbar corners, and elevated menu/dialog surfaces are retained. The interface supports runtime Chinese/English switching (`uiLocale`, default `zh-CN`; popup, side panel, and injected-script messages are localized consistently). It includes live synchronization of the request workbench "Raw message" view (edits to fields and environment variables in basic mode immediately refresh the preview; raw mode still uses the raw message as the source of truth), and `chrome_screenshot` writes nothing by default (`savePng` defaults to `false`), read-only mode permits screenshots (forcing `savePng:false` and rejecting an explicit `true`), and agent screenshot guidance.
- **Logo and icons**: the original "Prism Bridge · 棱镜霁桥" logo (v4) is a neon rainbow arch bridge on a transparent background connecting two browser-window nodes with white inner windows (teal on the left, violet on the right), with a warm sun with a golden outline and halo and a dotted bridge deck with anchor orbs. It has no dark square tile or opaque rectangle and remains legible on light, dark, and checkerboard backgrounds. A 1024×1024 master file `app/chrome-extension/assets/logo/logo.png` and 16/32/48/96/128 px PNG icons are provided and can be rebuilt with `python3 scripts/generate-logo-icons.py`; running the script generates local preview and edge-check images (`delivery/ui-redesign/logo/`, not tracked in Git). The popup and install-page header use the small brand logo.
- **UX**: primary text contrast increased from 3.12:1 to 5.5:1; sticky save bar in the toolkit; theme switching supports auto/light/dark; responsive builder toolbar; aria-label added to search; English leftover strings cleaned up.

---

## 7.5 Capability baseline additions (forms / projection / audit / clicks / screenshots)

Using the measured baselines of qiksy-mcp and yolo-chrome-mcp as references, this release adds the following capabilities without increasing the tool count:

- **`chrome_fill_form`**: `fields:[{label|name|selector|ref,value,action}]`, `fillJson:{"Label":"value"}` (`"Label#2"` selects a duplicate label; `"click"` clicks), `probe:true`, `dryRun:true`, and `advance:{label|selector|ref}`. Supports native controls, contenteditable, ARIA combobox/listbox, Radix/MUI/Ant/react-select, sliders, and date-like inputs. Label resolution covers label[for], wrapping labels, aria-label/labelledby, placeholder, and name; ambiguous matches return candidates.
- **Field projection**: `chrome_read_page`, `chrome_get_web_content`, `chrome_console`, `chrome_network_capture`, `chrome_network_request`, `chrome_page_audit`, `chrome_detect_tech`, and `chrome_storage` support `select:["items[].name"]` / `omit`; unmatched selection paths report the available field names in a `[projection]` text block.
- **`chrome_page_audit`**: adds `action:"frames"` (same-origin/cross-origin iframe reachability) and `action:"collect"` (extracts text/value/name/role/tag/selector/href/state/geometry/attr/style by selector/role/nameContains; field values, including passwords, are returned verbatim without redaction). `engine:"axe"` (default) uses axe-core 4.14.1 WCAG 2.1 A/AA rules and falls back to the built-in lite engine on failure.
- **`chrome_click_element`**: adds `label` / `role` / `nth` / `caseInsensitive` to locate and click by accessible name in one call. `strategy:"events"|"native"|"events+native"` handles pages such as Polymer/lit where an event click selects without marking the form dirty. `trusted:true` dispatches clicks through CDP `Input.dispatchMouseEvent` with `isTrusted=true` (top-level frame only; returns an explicit error when DevTools/a debugger is attached; temporarily activates the target tab when needed and restores it after the click).
- **`chrome_read_page`**: interactive-node lines emit checked/selected/expanded/pressed/required/readonly/focused at the end of the line only when true.
- **`chrome_screenshot`**: adds `format:"png"|"jpeg"` and `quality:1-100`.
- **Agent onboarding**: `pnpm agent:init -- --dir <project>` writes `.claude/chromabridge.md` and can append marked blocks (`<!-- chromabridge:begin -->` / `<!-- chromabridge:end -->`) to `CLAUDE.md`/`AGENTS.md`. Legacy `.claude/chrome-mcp-plus.md` files and old markers are migrated automatically; global Claude configuration is not modified.

## 7.6 Multiple isolated browser instances (up to 8)

`chrome_background_browser` can launch multiple instances at once that do not share cookies or login state:

```json
{ "action": "start", "count": 2 }
```

- Each instance has its own process, dedicated profile, and unique `instanceId`. Route with that ID as `instanceId` (when multiple instances are running, do not rely on the default `"background"` route).
- Instances are temporary by default: temporary profiles are deleted on stop, idle timeout, crash, or bridge shutdown; directories exist only under the system temporary directory at `chrome-mcp-plus/instances/<id>`.
- To retain a profile: `{ "retainProfile": true }` retains it under `~/.config/chrome-mcp-plus/profiles/instance-<id8>`; `{ "profile": "qa" }` uses a named persistent profile (`qa-1..qa-N` when count > 1).
- `mode` affects visibility only: `private` is headless by default and `regular` is visible; persistence requires an explicit `profile` or `retainProfile`.
- Stopping: `{ "action": "stop", "id": "<uuid>" }` or `{ "action": "stop", "all": true }`; `status` and `chrome_list_instances` return `backgrounds[]`. When the background browser is enabled but cannot start, calls without `instanceId` fail with an error (fail-closed), and results/errors include `effectiveInstanceId` and `fellBack`; only an explicit `instanceId:"user"` operates on the user's browser.

## 7.7 Multi-instance hardening and tools/list cache

- `start count:N` launches instances with a default concurrency of 2 (`CHROME_MCP_START_CONCURRENCY=1-4` is configurable); failed batches are rolled back. On shutdown, `disposeAll` sends parallel SIGKILLs and then cleans up within a shared 1 s deadline, so stopping multiple instances no longer blocks serially.
- Duplicate named profiles return an in-use error immediately; stopping an unknown ID returns not-found instead of silently succeeding.
- `CHROME_MCP_TOOLS_CACHE_MS` controls the stdio proxy's `tools/list` cache (default 10000; 0 disables it). When the bridge owns the hub itself, `tools/list` uses the in-process fast path (about 2–5 ms on the first call and 1–2 ms on repeats); reusing an external hub goes over HTTP and is cached.
- Dynamic-tool probing for published workflows is capped at 1.2 s; after a failure or timeout, the previous cache is returned during a 10 s cooldown. Dynamic workflows remain limited by a 12 KiB total budget and 8 variables / 10 enum values per workflow to keep `tools/list` from growing excessively.

## 8. User scripts

Entry point: popup → More features → User scripts, which opens in the browser's right side panel (no longer in a separate tab). The **User scripts** entry is also available in the side-panel navigation menu. If clicking the entry does not open it, verify that the extension is loaded correctly, reload it in `chrome://extensions`, and try again.

The upper-right corner of the page provides a **Silent execution** toggle, **off by default**: after a script matches and finishes executing, a notice appears in the upper-right corner of the page. When the toggle is on, this notice is no longer shown. The setting is stored in `chrome.storage.local` and applies to all user scripts (including built-in scripts).

Each script contains:

- **Name / enabled**: when disabled, the script no longer triggers automatically and cannot be run from the list.
- **Order**: drag by holding the whole row (or the `⠿` handle on the left). The whole item lifts and follows the pointer while other scripts make room in real time; the order is saved on release. A lower number runs earlier. When several scripts match the same trigger conditions, they run in order.
- **Trigger mode**:
  - `URL match pattern`: Chrome match patterns such as `*://*.example.com/*`, separated by commas or newlines.
  - `URL contains`: triggers when the specified text appears in the URL.
  - `URL regex`: triggers when the URL matches a regular expression.
  - `Manual only`: runs only when **Run** is clicked on the management page.
- **Run at**: document start / document end / idle.
- **Code**: runs in the page's MAIN world with `await` support; `location`, `document`, and page globals are directly accessible.

A manual run targets the **most recently browsed page**, not the management page itself; `tabId` can also be passed by message from other scripts or tools.

Built-in script **CSDN ad removal and login bypass** (`*://*.csdn.net/*`, disabled by default; enable it in **User scripts** when needed):

- Hides (with `display:none!important`, keeping the nodes in the DOM) the Kunpeng ad system (`[id^="kp_box"]`, `kp_bos_swiper`), home/blog top banners, article-page left/right side ads, fixed-background ads, scratch-card and 1024 campaign elements, VIP animations, the "claim 2-year VIP" button in code blocks, related recommendations, and legacy Baidu/Google ad slots.
- Hides ad iframes such as `kunpeng-sc.csdnimg.cn`, `pos.baidu.com`, `cpro.baidu.com`, and `googlesyndication`.
- Hides the in-article "This article also has bundled premium resources, click to obtain" download promotion.
- Hides the login modal and overlay and removes the full-text hidden/expand restriction for logged-out readers. Ad nodes are hidden rather than removed so CSDN's own scripts do not append to deleted nodes and break parts of the home page.
- Writes a 24-hour cookie (`__cmp_us_last`) under `.csdn.net` to remember the most recent **blog page**; when redirected to `passport.csdn.net`, automatically returns to that page (at most one return within 30 seconds to avoid loops). Only `blog.csdn.net` writes this cookie, preventing the home/search pages from overwriting it in the background and breaking the return.
- Built-in scripts are marked **Built-in**: user enablement state and ordering are preserved, while the code updates automatically with the extension version.

Built-in script **remove copy restrictions** (`*://*/*`, disabled by default; enable it in **User scripts** when needed):

Combines the approaches of four common "copy unlock" extensions:

- Globally forces `user-select:text !important` and makes text nodes with `user-select:none` (including inline `!important`) selectable again.
- Clears inline handlers such as `oncopy/oncut/onpaste/oncontextmenu/onselectstart/ondragstart/onmousedown/onmouseup` on `html/body/document` and individual elements, and continuously monitors newly added nodes.
- Intercepts `copy/cut/paste/contextmenu/selectstart/dragstart/beforecopy/beforecut/beforepaste` in the window capture phase, as well as Ctrl/Cmd+C/A/X `keydown`, **blocking only page scripts without affecting native browser copy, selection, or context menus**.
- After text is selected, a floating **Copy selection** button appears in the upper-right corner (Shadow DOM, disappears after 4 seconds); clicking it copies via the Clipboard API and falls back to `execCommand('copy')` on failure.
- Hides common third-party copy tools/overlays such as `#_copy`, `#select-tooltip`, `#sfModal`, `.modal-backdrop`, and `reader-helper`.

When enabled, the script applies to all websites; enabling it temporarily only on sites with restricted copying is recommended.

After each script match and execution completes, a small non-blocking notice appears in the upper-right corner of the page (disappearing automatically after about 2.6 seconds): it shows **Matched and executed** on success and **Execution failed** on error.

**Integration with element markers**: when editing or adding a marker in **Element marker management**, a **Marker action** can be selected:

- Hide element / remove element / click element / modify text.
- After saving, a user script named "Marker: <marker name>" is generated automatically, with trigger conditions taken from the marker's URL match method.
- The script can be reordered, disabled, or edited further in **User scripts**; deleting the marker also deletes the corresponding script.

Execution backend: Chrome's native `chrome.userScripts` is preferred (Chrome 120+; some versions require enabling **Allow user scripts** on the extension details page). If the current browser does not provide this API, execution automatically falls back to debugger injection, and a debugging notice may appear at the top of the page. If DevTools is already holding the debugger, automatic triggering may fail and manual runs return an explicit error.

---

## 8.1 User-script file format (.user.js) and Tampermonkey (篡改猴 / 油猴) import

Built-in scripts (CSDN ad removal and login bypass, remove copy restrictions) are also maintained in the same `.user.js` format. They can be exported and used directly in Tampermonkey or Violentmonkey, and also serve as authoring examples.

In addition to writing scripts by hand in the manager, ChromaBridge supports **importing and running `.user.js` scripts in Tampermonkey (篡改猴, commonly called 油猴 in Chinese) / Greasemonkey / Violentmonkey format**: a `// ==UserScript==` metadata block plus regular JavaScript. Neither import nor export executes code; the parsed metadata and requested permissions are shown for confirmation first. See section 9 of [`插件编写手册.md`](https://github.com/YZBRH/ChromaBridge/blob/main/docs/USERSCRIPT_GUIDE_zh.md) for the complete compatibility scope and differences.

### Import

- Entry point: side-panel **User scripts** → **Import**. Multiple `.user.js` files can be selected at once (2 MB per file, up to 20 at a time), or file content can be pasted directly into the text box.
- **Install from link**: visiting an http(s) link ending in `.user.js` or downloading such a file opens the extension's built-in install confirmation page, showing the name, version, match rules, dependencies, permissions, warnings, and source preview, with an option to enable the script immediately after installation. The install page does not send cookies when fetching the script URL; for scripts that require login to download, first download them in a regular tab and then import them locally.
- **Imported scripts are disabled by default**: they must be enabled manually in the list before they can match and run automatically; imports are appended to the end of the list in file order.
- Before import, the parsed result is displayed: `@name`, `@namespace`, `@version`, `@description`, `@author`, `@homepageURL`, `@icon`, `@match` / `@include` / `@exclude` / `@exclude-match`, `@run-at`, `@grant`, `@connect`, `@require` / `@resource`, and `@noframes`. Unrecognized or unsupported entries are listed as warnings.
- If there is no `// ==UserScript==` metadata block, the entire text is imported as code and marked **Manual only** by default.
- Scripts with neither `@match` nor `@include` are likewise treated as **Manual only**.

### Export

- Supports exporting a single script or all scripts at once.
- Exported files are self-contained `.user.js` files (the filename is taken from the script name) and can be dragged directly into Tampermonkey or Violentmonkey.
- Manual-only scripts carry the private marker `@chrome-mcp-plus-manual`, so managers such as Tampermonkey do not run them automatically; re-importing into ChromaBridge preserves manual-only status.
- Exports write `@chrome-mcp-plus-order` to preserve ordering; when no grant is declared they write `@grant none`, and when `allFrames` is false they write `@noframes`.

### Supported metadata

`@name` (including `@name:xx` localization), `@namespace`, `@version`, `@description`, `@author`, `@homepageURL`, `@icon` / `@iconURL` / `@defaulticon`, `@match`, `@include` (glob or `/regex/`), `@exclude`, `@exclude-match`, `@run-at`, `@grant` (legacy `GM_xxx` and modern `GM.xxx`), `@connect`, `@require`, `@resource`, `@noframes`, and the following extension-private metadata:

- `@chrome-mcp-plus-order`: initial sort value (a lower number runs earlier);
- `@chrome-mcp-plus-manual`: marks the script as manual-only.

### Supported GM APIs

For the complete list, parameter documentation, and examples, see [`插件编写手册.md`](https://github.com/YZBRH/ChromaBridge/blob/main/docs/USERSCRIPT_GUIDE_zh.md) (`docs/USERSCRIPT_GUIDE_zh.md` in this repository; the file in the release bundle is named `插件编写手册.md`). Overview:

- Storage and listeners: `GM_getValue` / `GM_setValue` / `GM_deleteValue` / `GM_listValues`, batch `GM_getValues` / `GM_setValues` / `GM_deleteValues`, and `GM_addValueChangeListener` / `GM_removeValueChangeListener` (distinguishing this page from other pages/frames).
- Dependencies and resources: `@require` executes first in order; `GM_getResourceText` / `GM_getResourceURL` (dependency cache of 7 days, 10 MB per item).
- Network: `GM_xmlhttpRequest` (text/JSON/ArrayBuffer/Blob/Document, upload/download progress, timeout and abort, `@connect` allowlist), `GM_download` (system download, path sanitization, progress and abort), and `GM_webRequest` (cancel / skip / redirect / modify).
- Browser integration: `GM_cookie` (same-origin host, its parent domain, or hosts allowed by `@connect` only; `url` or `domain` is required, and unscoped reads of all cookies are not supported), `GM_getTab` / `GM_saveTab` / `GM_getTabs`, system `GM_notification` (title/body/icon/timeout/progress; `buttons` is currently not passed through), `GM_openInTab` (with close callback), `GM_addStyle` / `GM_addElement`, `GM_setClipboard` (text/HTML), and `GM_registerMenuCommand` / `GM_unregisterMenuCommand`.
- Other: `GM_info` (including `scriptMetaStr`, etc.), `GM_log`, `unsafeWindow`, `window.onurlchange`, and the Promise-based `GM.*` namespace.

### Unsupported metadata and APIs

- Auto-update: `@updateURL` / `@downloadURL` are ignored; the extension does not auto-update third-party scripts. Re-importing a script with the same name and namespace updates it in place.
- Cloud synchronization of scripts and GM storage.
- Tampermonkey background-script semantics (such as `@background`).
- No isolated sandbox: scripts run with page MAIN-world privileges; `@connect` restricts only requests proxied by the extension.

Importing a script with an unsupported `@grant` produces a warning, and calls to the corresponding API return an error.

### Execution model

- Scripts run in the page's **MAIN world** and can directly access `document`, `location`, and page globals.
- Scripts using GM_* APIs require the GM relay content script. It is registered only when an enabled automatic script with `@grant` exists; before a manual GM script run, it is injected temporarily. Pages without GM scripts do not incur this overhead.
- Imported scripts run in all frames by default (matching Tampermonkey) unless the metadata contains `@noframes`; manual runs also honor `@noframes` / allFrames settings. Both native `chrome.userScripts` and debugger compatibility mode support multiple frames, but automatic runs on the debugger fallback backend are triggered only by top-level frame navigation; subsequent independent navigations of subframes do not retrigger them.
- Manual runs skip URL matching (`@match` / `@include` / `@exclude` do not apply) and execute in current list order; manual runs preserve the script's declared `@grant` and allFrames settings.
- The GM bridge accepts messages only from this extension's content scripts and validates script authentication, origin, and `@grant`; GM calls whose grant was not declared are rejected. Match rules, `@connect`, and `@require` / `@resource` URLs saved through `chrome_user_scripts` are validated by the origin policy.

### Security notes

- The GM bridge is a **compatibility layer, not a sandbox the page cannot bypass**: scripts run in the page's MAIN world with the same privileges as the page, and page scripts can observe bridge messages.
- Before importing a third-party script, review its code and requested permissions, and enable it only after confirming it is safe.
- `@connect` restricts only the cross-origin targets of `GM_xmlhttpRequest` and the access scope of `GM_cookie`; it does not restrict scripts from directly using the page's `fetch` / `XMLHttpRequest`, nor does it restrict `GM_download`.
- With `@grant none`, the GM compatibility layer is not injected, and `GM_*` / `GM_info` / `unsafeWindow` are unavailable.

---

## 8.2 Web Toolkit

Entry points: the lower-right **Switch page** menu in the side panel → **More features** → Network Debugging / Technology Detection / Proxy / WebRTC Privacy, or the corresponding module buttons under **More features** in the popup. `sidepanel.html?tab=toolkit` can also be opened directly (append `&toolkit=network|tech|proxy|privacy` to jump to a module). The eight entries under **More features** (Web Editor / Element Markers / Marker Management / User Scripts + the four tool modules) can be dragged, or reordered by focusing them and pressing Alt+Up/Down; the relative module order is synchronized to the **Switch page** menu. Enabled entries show only a small dot at the upper right, and the title bar summarizes the enabled count. See `docs/WEB_TOOLKIT.md` in the repository for complete documentation.

| Module               | Capabilities                                                                                                                                                                                                                                | Default |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Technology detection | Wappalyzer community fingerprint database (7,699 entries + custom fingerprints; HTML/meta/scripts/DOM/cookies/response headers/JS globals/XHR), showing versions and categories                                                             | On      |
| Network debugging    | Multiple profiles: request headers (including User-Agent presets), response headers/redirects, common presets, CDP interception, request workbench (params/headers/body, cURL, raw message, response, history); site groups and match scope | Off     |
| Proxy                | Proxifier-style: proxy servers + routing rules; proxy pools with round-robin/random rotation, FOFA fetching and liveness checks; HTTP/SOCKS4/5 + authentication, egress IP testing                                                          | Off     |
| WebRTC privacy       | `webRTCIPHandlingPolicy` + page-level blocking (support probing / device enumeration / additional objects) + local ICE leak detection; external link to browserleaks.com/webrtc                                                             | Off     |

- **Pause all** at the top temporarily clears rules, restores the system proxy and default WebRTC policy, and unregisters injected scripts while preserving configuration.
- **Loopback protection**: network rules exclude `localhost` / `127.0.0.1` by default, and the PAC generated by the proxy always sends loopback addresses directly so the MCP bridge is not cut off.
- **Site groups**: store only names, enabled state, order, and domain/IP lists, reused by **Match scope** and site targeting for User-Agent.
- **User-Agent as a request header**: edit the `User-Agent` row directly in the **Rules → Request headers** table, or choose from 374 presets in the User-Agent area of the **Presets** page, which writes the `User-Agent` request header (`set`) to the current configuration and enables network rules. For matching sites, the page `navigator` is synchronized (this can be disabled in **Rules → Request headers**). `append` and `remove` semantics match regular request headers.
- **Match scope**: applies globally when no site group is selected; when groups are selected, request headers, response headers, and redirects apply only to those groups. A group whose list is `*` is also equivalent to global. URL filtering uses the same `*` / `^` / `||` / `|` semantics as DNR.
- **Legacy settings**: when legacy global/group UA settings are detected as still enabled, a cleanup entry appears in the Request headers section; request headers take precedence over legacy settings when both exist.
- **Unsaved indicator**: after UA/rule changes, **Unsaved** appears next to the title; save before switching modules or closing the side panel. **Pause all** and applying presets also validate the global UA for emptiness first.
- **Proxy routing**: rules match domains/IPs in order; when the action is **Proxy**, a default proxy, any proxy server, a proxy chain, or a proxy pool can be selected. New configurations include a regular rule named **Default** (action: direct, list `*`) that can be edited, reordered, or deleted. `*` wildcards and IPv4 CIDR are supported.
- **Proxy chains**: configure 2–10 hops in order (HTTP/HTTPS/SOCKS4/SOCKS5, with per-hop authentication). A browser supports only one proxy per connection, so the chain is established by the bridge through a local relay, which requires the bridge to be running and paired. When unavailable or unpaired, traffic is blocked according to the rule and clearly reported in the proxy status. The relay requires a random per-relay `Proxy-Authorization` credential by default (supplied automatically by the extension through `chrome.webRequest.onAuthRequired`); when using an old extension with a new bridge, upgrade both, or set `CHROME_MCP_PROXY_RELAY_AUTH=0` (`false` / `off`) temporarily.
- **Proxy pools**: multiple pools can be created with members in the form `http/https/socks4/socks5://[user:pass@]host:port`. Manual, round-robin, and random strategies are supported, with automatic rotation from 30 seconds to 15 minutes. A pool can be used as a rule egress or the default egress; **Proxy all traffic through this pool** modifies the default `*` rule. **Remove invalid (N)** performs batch cleanup. The FOFA page accepts an API key, country/region (50+), and query syntax, fetches from new pages using the pagination cursor while skipping existing members, and checks liveness for the first 20 entries.
- **Test configuration**: egress test URL and liveness timeout (500–60000 ms) are configurable. When the proxy is enabled, a proxy notice appears at the top of pages (dismissible per page); extension requests also use the proxy, and WebRTC protection remains active.
- **Request workbench**: the **Send** page in Network Debugging supports params/headers/body, reading the current page, splitting parameters, cURL import/export, raw HTTP messages, response viewing/copying/save-as, and session history. HTTP/HTTPS can be switched next to the URL; when the raw message does not specify a scheme, the selected scheme is used. In basic mode, editing the URL, method, params, headers, body, or environment variables **immediately updates the "Raw message" preview**; raw mode allows editing the message directly and uses it as the source of truth, and switching back to basic mode regenerates it from the fields. cURL import aligns with curl semantics (`-G/-I/-X`, `--json`, `--url-query`, `--data-urlencode`, `-r`→Range, authentication precedence, etc.); duplicate query parameters are preserved per line, and options that cannot be reproduced are reported explicitly.
- **WebRTC enhancements**: can block WebRTC support probing, device enumeration, and additional objects. **Check for leaks** collects ICE candidates locally and labels private/public addresses; the external link uses `https://browserleaks.com/webrtc`.
- **Technology display**: grouped by category, preferring official Wappalyzer technology logos (loaded on demand, falling back to the first letter), versions, and confidence dots; clicking shows details and the official website. Detection evidence adds CSSOM (including open Shadow DOM), same-origin probing, `robots.txt`, and resource/shadow DOM, allowing detection of frameworks exposed only through CSS (such as Tailwind / NextUI / HeroUI / MUI) as well as Magento, Shoporama, and others. Response headers are merged by Chrome `documentId` variants, results are isolated per document snapshot, and scanning runs in batches under a time budget. Known limitation: DNS and certificate-issuer evidence is not yet included.
- Permissions: `proxy` and `webRequestAuthProvider` are granted with the extension; `privacy` is requested on demand by the side panel only when the WebRTC module is enabled.
- After modifying UA, request headers, or WebRTC, refresh the target page so in-page scripts and subsequent requests stay consistent.
- Request-header **Presets** provide one-click rules such as removing security restrictions, fully opening CORS, disabling cache, spoofing origin and IP, hardening security headers, and forcing HTTPS. **Intercept** is based on CDP Fetch and supports manual hijacking/auto-forwarding, per-URL hijack rules, excluded domains, and method/resource-type filters; edit requests on the left and view/rewrite responses on the right, then forward, drop, or fulfill with a synthetic response.
- The request workbench can enable **Open response in page** to render the response directly in a page after sending; message fields have Yakit-style syntax highlighting. Supports batch forwarding/dropping, restart notices when configuration is not applied, and draft recovery. Passing through unchanged preserves duplicate response headers, and non-HTTP(S) requests are not queued.
- **One-click WebRTC test** in the WebRTC module opens `https://browserleaks.com/webrtc` in a new tab to quickly verify that the IP policy is in effect.
- Proxy passwords are stored in plain text in extension local storage. Interception attaches a debugger to the target tab (a debugging notice appears at the top of the page); stop it when finished.
- This release's extension package includes approximately 2.5 MB of local fingerprint resources (technology fingerprint database and UA presets), and the extension is approximately 8.61 MB unpacked. See `THIRD_PARTY_NOTICES.md` and `LICENSES/` for sources and licenses.

---

## 9. FAQ

**Q1: The bridge exits immediately at startup with "Missing pairing token".**
A token is required in the current release. Generate one as described in section 2 and pass it through `CHROME_MCP_BRIDGE_TOKEN` (recommended); `--token` is also supported.

**Q2: The popup shows "Pairing token mismatch".**
The token stored in the extension does not match the bridge's current token. Enter the same value and connect again. If the bridge token was changed, restart the bridge and enter the new value in the popup.

**Q3: The popup shows "Bridge authentication failed".**
The connected service cannot prove that it knows the token, typically because another process is occupying the port. Verify that the bridge is running and the port matches; if necessary, stop the process using the port and restart the bridge.

**Q4: The popup stays disconnected.**

1. Verify that the extension ID is `cdkefhjjhbjddbbgginjcefgiamkkghp`.
2. Verify that the bridge process is running and the port matches (default 12307).
3. If a locally built extension uses a different ID, add `--allow-origin chrome-extension://<new-id>` to the bridge.

**Q5: Behavior does not change after updating the extension.**
Chrome caches the service worker of unpacked extensions. Click **Reload** on `chrome://extensions`, or use a fresh profile.

**Q6: Can ChromaBridge be installed alongside upstream mcp-chrome?**
Yes. The extension ID and MCP port differ, but both use `chrome.debugger`, so operating on the same tab simultaneously causes conflicts. Enable only one toolchain at a time.

**Q7: Calls without `instanceId` report "Background browser could not start".**
Default routing is fail-closed: when the background browser is enabled but cannot start (missing extension path, branded Chrome ignoring `--load-extension`, Linux root without `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`, and similar cases), it no longer silently switches to the user's browser. Follow the guidance to set `CHROME_MCP_EXTENSION_PATH` / `CHROME_MCP_BROWSER_PATH` (prefer Chromium or Chrome for Testing), or explicitly pass `instanceId:"user"`, or start the bridge with `--no-background` / `CHROME_MCP_BACKGROUND=0`. The `effectiveInstanceId` and `fellBack` fields in errors and results help confirm the actual routing.

**Q8: Chain proxy connections are rejected after upgrading (407 / Proxy Authentication Required).**
The bridge's local relay requires a random per-relay `Proxy-Authorization` credential by default, supplied automatically by the new extension through `chrome.webRequest.onAuthRequired`. If you are still using an older extension, upgrade the extension as well; for temporary compatibility, set `CHROME_MCP_PROXY_RELAY_AUTH=0` (also accepts `false` / `off`) and restart the bridge.

**Q9: Behavior of `chrome_screenshot` / `chrome_network_capture export_har` in read-only mode.**
In the current read-only default surface: `chrome_screenshot` is available in read-only mode, but `savePng` is forced to `false` (it does not write to disk by default anyway), and an explicit `savePng:true` is rejected. PDF, script execution, network capture (including HAR export), performance tracing, and write operations are rejected by default; use `allowedTools` in the policy to explicitly allow the corresponding tools when needed. `chrome_page_audit action:"focus"` is also rejected and requires `allowedTools`. Read-only mode does not enforce `raw` / `redact` parameters and does not redact or mask results (`chrome_storage`, network capture, and similar tools return original values).

**Q10: Security boundaries**

- The bridge listens only on `127.0.0.1`, validates the extension Origin, and requires bidirectional token proofs. Hub reuse validates policy parameters first; only `--reuse-hub` accepts a running hub's policy. Legacy unregistered tool names and `disabledTools` are enforced before dispatch (including batch and background sub-calls).
- Bridge file access is restricted to a fixed root directory/allowlist and validated with `realpath`; downloads require HTTPS and reject private or reserved addresses (path traversal and SSRF protection). CORS matches origins exactly and rejects `null`; extension messages validate sender ID and origin; the hub verifies identity before handing out the token; staged HAR/trace files are saved with raw content.
- The background browser inherits no `CHROME_MCP_*` environment variables; on Linux root, the Chrome sandbox is disabled only when `CHROME_MCP_BACKGROUND_NO_SANDBOX=1` is explicitly set.
- Chain proxy local relays require random per-relay credentials by default (`CHROME_MCP_PROXY_RELAY_AUTH=0` disables this temporarily); old extensions and new bridges must be upgraded together.
- The token is never written to disk on the bridge side and is not sent in plaintext over WebSocket; only an HMAC proof bound to a nonce is transmitted.
- When the port is occupied, an impostor can observe only one client proof and receives no queued messages or tool calls.
- MCP HTTP endpoints (`/mcp`, `/sse`, `/messages`) also require the pairing token and accept only `Authorization: Bearer <token>` (`?token=` in the URL no longer works). Binding to loopback only is still recommended; do not expose the endpoints to the LAN.
- `--any-origin` is intended for development and debugging only.

---

## 10. Upgrade / uninstall

- **Upgrade the extension**: extract the new package over the original directory → click **Reload** in `chrome://extensions`.
- **Upgrade the bridge**: replace the `.mjs` file; keep `CHROME_MCP_BRIDGE_TOKEN` (or `--token`) unchanged in the MCP client configuration.
- **v1.0.2 notes**: v1.0.2 is a security and stability update following v1.0.1; the manifest, bridge `PRODUCT_VERSION`, and all package versions are unified at `1.0.2`. The extension ID `cdkefhjjhbjddbbgginjcefgiamkkghp`, default port `12307`, `CHROME_MCP_*` environment variables, `~/.config/chrome-mcp-plus/` configuration and profile paths, and legacy CLI aliases are unchanged. The pairing token, policy settings, background profiles, and user-script data carry over automatically. Because the tool schema, instructions, and read-only policy live on the bridge side, replace the extension and bridge as a pair. Tool results and captured data are returned verbatim; treat them as sensitive data. The pre-rename agent guide file (`.claude/chrome-mcp-plus.md`) and markers are migrated to `.claude/chromabridge.md` when `agent:init` is run.
- **Uninstall**: remove the extension → delete the `.mjs` file. No native messaging host is registered, so no system registration entries remain.
