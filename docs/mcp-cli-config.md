# CLI MCP Configuration Guide

This guide explains how to connect Claude Code, Codex CLI and other MCP clients
to ChromaBridge.

## Overview

The bridge has two modes:

- **stdio** (`--stdio`): the MCP client spawns the single-file bridge and talks
  JSON-RPC over stdio. If the port is free, this process also owns the local
  hub; if another bridge that proves the same token already owns it, the stdio
  process proxies to that hub.
- **HTTP hub** (no `--stdio`): run the bridge yourself; it serves Streamable HTTP
  at `http://127.0.0.1:12307/mcp` (default) and SSE at `/sse` + `/messages`.

The extension always connects out to `ws://127.0.0.1:<port>/bridge`. Set the
port with `--port <port>`; the popup port field must match. The bridge CLI does
not read a port environment variable — `CHROME_MCP_PORT` / `MCP_HTTP_PORT` are
only read by internal URL helpers after startup.

## Pairing token (required)

The bridge refuses to start without a pairing token, and the extension must
prove the same token before it accepts any browser command. Generate one once:

```bash
node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
```

Set it in `CHROME_MCP_BRIDGE_TOKEN` (recommended; not visible in process args).
`--token <token>` is accepted as an alternative. Enter the same value in the
extension popup's 「配对码」 field and click 「保存并连接」. The bridge keeps the
token in memory only. The same token authorizes the HTTP MCP endpoints; send it
only in the `Authorization: Bearer <token>` header on `/mcp`, `/sse` and
`/messages` (never in the URL). Keep the listener bound to `127.0.0.1`.

## Claude Code configuration

### Option 1: stdio (recommended)

```bash
claude mcp add chromabridge \
  -e CHROME_MCP_BRIDGE_TOKEN=<token> \
  -- node /absolute/path/to/chromabridge-bridge.mjs --stdio
```

Alternatively, use a JSON configuration:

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

### Option 2: Streamable HTTP hub

Start the bridge first (keep it running), then register the URL with the token
header:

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

## Codex CLI configuration

For clients using the `mcpServers` JSON format:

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

Newer Codex CLI versions read `~/.codex/config.toml`; the equivalent stdio
entry is:

```toml
[mcp_servers.chromabridge]
command = "node"
args = ["/absolute/path/to/chromabridge-bridge.mjs", "--stdio"]
env = { CHROME_MCP_BRIDGE_TOKEN = "<token>" }
```

For the HTTP hub, configure the URL `http://127.0.0.1:12307/mcp` with an
`Authorization: Bearer <token>` header (or run the stdio entry and let the
bridge manage the hub).

## Verifying connection

After configuration, the client's `tools/list` should include tools such as:

- `chrome_list_instances` - List connected browser instances and target one by `instanceId`
- `chrome_background_browser` - Start/stop isolated managed background browsers
- `chrome_navigate` - Navigate, go back/forward or refresh a tab
- `chrome_read_page` - Read the accessibility tree with refs
- `chrome_get_web_content` - Fetch page text or HTML
- `chrome_page_audit` - Accessibility audit, QA report, frames, focus, snapshots and collection
- `chrome_screenshot` - Viewport/element/device screenshots, including annotated captures

Tool profiles (`--tool-profile minimal|core|full`) control exposure; `full`
(default) exposes every tool, including dynamic `flow.*` tools.

## Background browser prerequisites

With the default background browser enabled, the bridge must find both a
Chrome/Chromium executable and the unpacked extension directory:

```bash
CHROME_MCP_BRIDGE_TOKEN=<token> \
CHROME_MCP_BROWSER_PATH=/usr/bin/chromium \
CHROME_MCP_EXTENSION_PATH=/path/to/unpacked-extension \
node /absolute/path/to/chromabridge-bridge.mjs --stdio
```

- `CHROME_MCP_BROWSER_PATH` / `--browser-path`: Chrome/Chromium executable.
  Prefer Chromium or Chrome for Testing; branded Chrome/Edge may ignore
  `--load-extension`.
- `CHROME_MCP_EXTENSION_PATH` / `--extension-path`: directory containing
  `manifest.json` (`app/chrome-extension/.output/chrome-mv3` for a source build
  or the extracted release folder).
- `CHROME_MCP_BACKGROUND=0` / `--no-background`: disable the background browser.
  Omitted `instanceId` then targets the connected user/active browser instead of
  failing closed. Explicit `instanceId: "user"` always targets the paired user
  browser.

## Troubleshooting

### Connection refused / no tools

1. Ensure the extension is loaded and paired with the bridge token and port.
2. Start the bridge and check stderr for `Extension authenticated` and
   `MCP stdio proxy ready` / `Running`.
3. If the bridge exits immediately, check the token (missing/invalid) and
   manifest error messages.
4. If the port is already used by another bridge, `--stdio` reuses it only when
   the hub proves the same token and no conflicting policy flags were passed
   (`--reuse-hub` explicitly accepts the running hub's policy). Hub mode never
   reuses; select another port or stop the other bridge.
5. If a default-routed call reports the background browser could not start, set
   `CHROME_MCP_BROWSER_PATH` and `CHROME_MCP_EXTENSION_PATH`, use Chromium or
   Chrome for Testing, or use `--no-background` / `instanceId: "user"`.

### Port conflicts

1. Choose a free port, e.g. `--port 12308`, and change the popup port to match.
2. Update the CLI configuration URL/args to the same port.
3. See `docs/TROUBLESHOOTING.md` for port-in-use diagnostics.

## Environment variables

| Variable                                | Description                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------ |
| `CHROME_MCP_BRIDGE_TOKEN`               | Pairing token, ≥32 hex chars (required; preferred over `--token`)              |
| `CHROME_MCP_CONFIG`                     | Security policy JSON path (default `~/.config/chrome-mcp-plus/config.json`)    |
| `CHROME_MCP_ALLOWED_ORIGINS`            | Comma-separated URL allow rules                                                |
| `CHROME_MCP_BLOCKED_ORIGINS`            | Comma-separated URL block rules                                                |
| `CHROME_MCP_READ_ONLY`                  | `1` enables read-only mode                                                     |
| `CHROME_MCP_ALLOWED_TOOLS`              | Comma-separated tools allowed in read-only mode                                |
| `CHROME_MCP_DISABLED_TOOLS`             | Comma-separated hidden/denied tools (trailing `*` wildcard allowed)            |
| `CHROME_MCP_TOOL_PROFILE`               | `minimal` \| `core` \| `full`                                                  |
| `CHROME_MCP_BACKGROUND`                 | `0` disables the managed background browser                                    |
| `CHROME_MCP_BROWSER_PATH`               | Chrome/Chromium executable for the background browser                          |
| `CHROME_MCP_EXTENSION_PATH`             | Unpacked extension directory for the background browser                        |
| `CHROME_MCP_BACKGROUND_MODE`            | `private` (default) or `regular`                                               |
| `CHROME_MCP_BACKGROUND_PROFILE`         | Legacy retained profile dir (single instance)                                  |
| `CHROME_MCP_BACKGROUND_REGULAR_PROFILE` | Legacy retained regular profile dir (single instance)                          |
| `CHROME_MCP_BACKGROUND_IDLE_MS`         | Idle timeout for background instances (omitted: 10 min private, never regular) |
| `CHROME_MCP_BACKGROUND_NO_SANDBOX`      | `1` explicitly allows Chromium without sandbox (required as root on Linux)     |
| `CHROME_MCP_START_CONCURRENCY`          | Parallelism when starting multiple background instances (1–4)                  |
| `CHROME_MCP_UPLOAD_DIRS`                | Extra directories allowed for local file reads (path-delimiter separated)      |
| `CHROME_MCP_MAX_RESULT_BYTES`           | Text result budget per call (default 524288; `0` disables)                     |
| `CHROME_MCP_MAX_IMAGE_TOTAL_BYTES`      | Total inline image base64 budget per result (default 4 MiB; `0` disables)      |
| `CHROME_MCP_MAX_IMAGE_BYTES`            | Optional per-image base64 cap (`0`/unset disables)                             |
| `CHROME_MCP_CAP_IMAGE_BLOCKS`           | `0`/`false` disables both image caps (legacy opt-out)                          |
| `CHROME_MCP_PRETTY_RESULTS`             | `1`/`true` pretty-prints JSON results                                          |
| `CHROME_MCP_TOOLS_CACHE_MS`             | `tools/list` cache TTL in the stdio proxy (`0` disables)                       |
| `CHROME_MCP_DEBUG`                      | `1`/`true` enables stdio proxy debug logging                                   |
| `CHROME_MCP_PORT` / `MCP_HTTP_PORT`     | Read by internal URL helpers; the bridge listen port comes from `--port`       |
