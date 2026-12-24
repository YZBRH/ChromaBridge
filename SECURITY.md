# Security model

ChromaBridge is a local-first tool: a Chrome extension executes browser actions, and a
single-file bridge exposes them to an MCP client over `127.0.0.1`. There is no cloud component,
no account system and no remote telemetry.

## Trust boundaries

- **MCP client**: trusted. It holds the pairing token and can call every enabled tool.
- **Web pages / page content**: untrusted. Text returned by `chrome_read_page`,
  `chrome_get_web_content`, screenshots, console output and network bodies can contain
  prompt-injection attempts. The bridge strips bidi/zero-width control characters from
  page-derived outputs, but it cannot make the content trustworthy. Do not allow a model to
  execute instructions found in page text without review.
- **Extension ↔ bridge**: authenticated. The extension connects out to
  `ws://127.0.0.1:<port>/bridge` and both sides prove knowledge of the pairing token with an
  HMAC-SHA256 challenge/response bound to per-connection nonces. The server accepts extension
  origins for the fixed release ID `cdkefhjjhbjddbbgginjcefgiamkkghp`; `--allow-origin` adds an
  ID and `--any-origin` accepts any `chrome-extension://` origin for development only.
  HTTP MCP endpoints (`/mcp`, `/sse`, `/messages`) accept the token only via
  `Authorization: Bearer`. HTTP CORS likewise defaults to the release extension ID
  plus exact loopback `http://127.0.0.1`; `--allow-origin <id>` and `--any-origin`
  extend both the WebSocket and HTTP origin allowlists (the latter for development only).
- **Other processes on the machine**: untrusted. The bridge listens on loopback only.
  Another user or process that reads the token or config file has full access; keep file
  permissions restrictive (managed browser profile directories are created with mode `0700`,
  and staged upload/artifact directories use `0700` with files `0600`).

## Pairing token

- Required: `CHROME_MCP_BRIDGE_TOKEN` (preferred) or `--token <32+ hex>`. The standalone
  bridge refuses to start without one and has no flag to disable authentication; token-less
  operation is only possible for embedders and tests that explicitly construct the host with
  `authToken: null`. Prefer the environment variable because `--token` is visible in
  `ps`/process listings.
- Kept in bridge memory only; never written to disk by the bridge. Hub mode prints a
  non-reversible fingerprint by default; `--show-token` opts into printing it.
- Stored by the extension in `chrome.storage.local`.
- Rotate it by restarting the bridge with a new token and entering it in the extension popup.

### Hub reuse

When `--stdio` finds the port already owned by a bridge, it reuses the hub only after
`/ping` proves the running hub knows the same token. It is a hub liveness/identity probe
only: it still answers `pong` when the extension is disconnected, so check `doctor` (with the
token set), the extension popup status, or `/ask-extension` to verify extension connectivity.
Policy, origin and background flags
(`--read-only`, `--tool-profile`, `--disable-tool`, `--background-*`, …) are rejected unless
`--reuse-hub` is passed explicitly; explicit reuse accepts the running hub's policy. Hub mode
(no `--stdio`) never reuses another bridge; it exits non-zero. The stdio proxy re-verifies hub identity before every connect/reconnect.

## Tool policy

The bridge can restrict what an MCP client may do. CLI flags and `CHROME_MCP_*` environment
variables override the config file; array values from the CLI/env replace the file values.

Config file (default `~/.config/chrome-mcp-plus/config.json`, override with `--config` or
`CHROME_MCP_CONFIG`):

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

| Setting          | Effect                                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowedOrigins` | When non-empty, `chrome_navigate`, `chrome_get_web_content`, `chrome_network_request` and `chrome_window` URL arguments must match one rule. |
| `blockedOrigins` | Always denied; wins over `allowedOrigins`.                                                                                                   |
| `readOnly`       | Only side-effect-free tools/actions are callable (see below). `chrome_background_browser` only allows `action=status`.                       |
| `allowedTools`   | Extra tools allowed in read-only mode. Tools with enumerated safe actions still only allow those actions.                                    |
| `disabledTools`  | Exact names or trailing-`*` wildcards (e.g. `chrome_network_*`) are hidden and denied.                                                       |

Matching rules: full origin (`https://example.com`, any path), host wildcard
(`*.example.com`, subdomains only), path glob (`https://example.com/docs/*`), scheme wildcard
(`*://example.com/*`). When any origin rule is configured, non-HTTP(S) URLs are denied. While
origin rules are active, mutating actions of `chrome_http_rules` and `chrome_proxy` are denied
because they could rewrite or proxy traffic around the rules.

**Read-only mode** admits:

- Pure reads: `get_windows_and_tabs`, `chrome_list_instances`, `chrome_read_page`,
  `chrome_get_web_content`, `chrome_console`, `chrome_get_css_styles`, `chrome_wait_for`,
  `chrome_history`, `chrome_bookmark_search`.
- Safe actions of mixed tools: `chrome_page_audit` (`a11y`, `report`, `snapshot`, `diff`,
  `frames`, `collect` — not `focus`), `chrome_storage` (`list`, `get`, `export`),
  `chrome_cookies` (`get`), `chrome_http_rules` (`list`), `chrome_user_agent`
  (`get`, `list_presets`), `chrome_detect_tech` (`get`, `detect`, `settings_get`),
  `chrome_proxy`/`chrome_webrtc`/`chrome_web_editor`/`chrome_element_marker` (`status`),
  `chrome_element_markers` (`list`, `get`), `chrome_user_scripts`
  (`status`, `list`, `get`, `export`).
- `chrome_network_capture` (`export_har`) is hidden/denied by default in read-only mode even
  though exporting does not touch the browser; enable it explicitly with `allowedTools` if you
  need it. Tools such as `chrome_screenshot`, `chrome_print_pdf`, performance traces, script
  execution and browser mutations are denied unless added via `allowedTools`.

**Limitations:** origin rules only inspect tool URL arguments. They do not filter redirects,
subresources, WebSockets, navigation triggered by page JavaScript, or flows executed by the
record-replay engine. They are a guardrail, not a sandbox. Use a dedicated browser profile for
untrusted work.

## Tool profiles

`--tool-profile minimal|core|full` (or `CHROME_MCP_TOOL_PROFILE`) limits `tools/list` and denies
calls outside the profile. Only registered tool names and dynamic `flow.<slug>` tools are
callable; unlisted legacy tool names are rejected before dispatch. Profiles reduce context usage
and tool-selection noise; they are not a security boundary (use `disabledTools`/`readOnly` for
that).

## Tool result data

Tool results and captured data are returned verbatim: the bridge does not redact credentials,
tokens, cookies or other secrets, and does not strip control/invisible characters from result
text. This applies to network capture/HAR/WebSocket/GraphQL payloads, console output,
`chrome_network_request`, storage, JavaScript output, page audits and staged HAR/trace files.

- `chrome_cookies` values are omitted unless requested with `includeValues:true` or
  `details:true`; when requested they are returned verbatim (including HttpOnly cookies).
- `chrome_storage` returns stored values verbatim (bounded by size caps).
- Result text is still subject to byte budgets and field-path projection (`select`/`omit`).

Treat every tool result as sensitive and page-derived content as untrusted data. Never paste
production secrets into a page you automate.

## Managed browsers and profiles

- The extension paired from the user's own browser is **not** launched by the bridge and uses
  that browser's existing profile. Selecting it (`instanceId: "user"`) exposes its cookies and
  logged-in sessions to the MCP client; use a dedicated browser profile for untrusted work.
- The managed background browser is launched with `--load-extension` plus
  `--disable-extensions-except` and `--remote-debugging-pipe`. DevTools is exposed over a
  stdio pipe (fd 3/4) with **no TCP/HTTP DevTools listener** and no remote-debugging port. All
  `CHROME_MCP_*` environment variables, including the pairing token, are stripped from the
  spawned browser environment.
- `private` (default) is headless and uses a temporary per-instance profile under
  `<tmp>/chrome-mcp-plus/instances/<instanceId>` that is deleted on stop, idle timeout (default
  10 minutes), crash or bridge shutdown.
- `mode: "regular"` makes the managed window visible (default idle timeout: never) but does not
  by itself persist the profile. Persistence requires `profile: "<name>"` or
  `retainProfile: true`.
- Named profiles (`profile: "work"`) live under `~/.config/chrome-mcp-plus/profiles/<name>`
  and are always retained. `retainProfile: true` keeps an unnamed profile under
  `~/.config/chrome-mcp-plus/profiles/instance-<id8>`. Up to 8 managed instances can run at
  once.
- Legacy `--background-profile` / `--background-regular-profile` flags are honored only for
  single-instance starts and are never auto-deleted; prefer `profile`/`retainProfile`.
- Running as root on Linux requires `CHROME_MCP_BACKGROUND_NO_SANDBOX=1` to explicitly accept
  launching Chrome without its sandbox; the bridge refuses otherwise.
- Regular/visible mode requires a desktop session (`DISPLAY` or `WAYLAND_DISPLAY`) on Linux.

Do not enable Chrome remote debugging permanently on the daily browser; that lets any local
process control it.

## File handling and downloads

- Uploads are staged in a per-request `0700` directory under `<tmp>/chrome-mcp-uploads` with
  files created `0600`.
- Local file reads through `chrome_upload_file` (`filePath` / `formData` `filePath`) and the
  trace analyzer are restricted to the uploads directory plus directories explicitly listed in
  `CHROME_MCP_UPLOAD_DIRS` (path-delimiter separated); `/proc`, `/sys` and `/dev` are always
  denied.
- Downloads require `https://`; embedded credentials, `localhost`, and private/reserved/
  link-local/metadata addresses are blocked at validation and again at connection time, with a
  bounded redirect count and size.

## Reporting

Open an issue in the project repository with a minimal reproduction. Do not include real
tokens, cookies or private page content.
