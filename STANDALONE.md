# Standalone build (no native-messaging host)

ChromaBridge does not require the `npm install -g mcp-chrome-bridge` installation
or native-messaging host registration.

## How it works

Chrome extensions cannot listen on a TCP port, so the connection direction is
inverted:

```
MCP client ──stdio──> chromabridge-bridge.mjs ──HTTP/WS──> Chrome extension
                          (127.0.0.1:12307)
```

- The bridge is a **single ~1.1 MB `.mjs` file** with every dependency inlined
  (no `node_modules`, no global install, no OS registration).
- The extension connects **out** to `ws://127.0.0.1:12307/bridge`.
- MCP clients either launch the bridge per session (`--stdio`) or connect to
  `http://127.0.0.1:12307/mcp` over Streamable HTTP.
- The extension and bridge contain **no LLM/agent features**: the MCP client is
  responsible for the model. The extension only executes browser tools.

## Install

1. Load the extension (`chrome://extensions` → Developer mode → Load unpacked).
2. Open the extension popup → **单文件转发器（零安装）** → **下载**.
3. Generate a pairing token once (the bridge refuses to start without one):

   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

   Set the same value in the `CHROME_MCP_BRIDGE_TOKEN` environment variable
   (recommended, so it is not visible in process args; `--token <token>` is
   still accepted as an alternative) and enter it once in the extension popup.
   Both sides prove knowledge of the token before the bridge accepts any
   command from the extension; the bridge never writes it to disk. The same
   token also authorizes the local MCP endpoints: send it only in the
   `Authorization: Bearer <token>` header on `/mcp`, `/sse` and `/messages`
   (never in the URL). Keep the listener bound to `127.0.0.1`.

4. Register the MCP server with Claude Code:

   ```bash
   claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<token> -- node ~/Downloads/chromabridge-bridge.mjs --stdio
   ```

   Or use a generic client config:

   ```json
   {
     "mcpServers": {
       "chromabridge": {
         "command": "node",
         "args": ["/absolute/path/chromabridge-bridge.mjs", "--stdio"],
         "env": { "CHROME_MCP_BRIDGE_TOKEN": "<token>" }
       }
     }
   }
   ```

   Or run the bridge yourself and point the client at
   `http://127.0.0.1:12307/mcp` with header `Authorization: Bearer <token>`:

   ```bash
   CHROME_MCP_BRIDGE_TOKEN=<token> node chromabridge-bridge.mjs
   CHROME_MCP_BRIDGE_TOKEN=<token> node chromabridge-bridge.mjs --port 12307
   ```

Requires Node.js **22+**. A `--help` flag lists every option.

### Diagnose the environment (`doctor`)

```bash
node chromabridge-bridge.mjs doctor
```

The `doctor` command (also `--doctor`) needs no pairing token. It scans the current
machine for Chrome, Chromium, Chrome for Testing and Edge executables, prints their
paths, versions and source (env, well-known location or PATH), and shows which one
the managed background browser would select. When `CHROME_MCP_BRIDGE_TOKEN` (or
`--token`) is set, it also probes an already-running local hub through
`/ask-extension` and reports whether the paired extension is online (the probe timeout
is bounded and doctor never starts a browser or a hub). Branded Chrome/Edge builds may
ignore `--load-extension`, so the report warns about them and prints guidance:

```bash
npx -y @puppeteer/browsers install chrome@stable --path ./chrome-for-testing
CHROME_MCP_BROWSER_PATH=/path/to/chrome node chromabridge-bridge.mjs --stdio
```

It also recommends `--no-background` (`CHROME_MCP_BACKGROUND=0`) with
`instanceId: "user"` when you only want to drive your paired daily browser.
When automation traces must be avoided, `instanceId: "user"` targets the real
signed-in browser without launching a managed instance; the extension must be
online and the browser cannot be headless.

Optional anti-detection for managed instances: `--stealth` /
`CHROME_MCP_STEALTH=1`, or per start with
`chrome_background_browser {"action":"start","stealth":true,"timezone":"America/New_York","locale":"en-US","userAgent":"..."}`.
Stealth removes the headless UA token, randomizes the window size and aligns the
headless `screen` geometry with it, drops `--disable-gpu`, adds
`--disable-blink-features=AutomationControlled`, and applies locale/timezone
without changing default behavior. Invalid timezone (IANA), locale (BCP 47) or
User-Agent (printable ASCII, max 512) values are rejected instead of silently
downgraded. `chrome_click_element` supports `trusted: true` for CDP-dispatched
clicks (`isTrusted=true`, top-level frame only, serialized per window and
restoring the previous active tab on errors).

### Reusing a running hub

When the port is already owned by another bridge that proves the same pairing
token, `--stdio` reuses it. Reuse is refused when this invocation also supplies
policy, origin or background flags (`--read-only`, `--disable-tool`,
`--tool-profile`, `--allow-origin`, `--any-origin`, `--background-*`, …) because
the running hub cannot adopt them. Pass `--reuse-hub` to explicitly accept the
running hub's policy:

```bash
node chromabridge-bridge.mjs --stdio --reuse-hub
```

Hub mode (no `--stdio`) never reuses: it exits non-zero and reports that the
port is already served. The stdio proxy re-verifies the hub's pairing proof before
every connect/reconnect and exits non-zero if a different process took the
port, so the MCP client can relaunch and bind.

## Focus policy (silent by default)

Agent operations do not take over the active tab or focus by default:
new tabs are created in the background and `switch_tab` refuses to run.

- There is no global focus setting: the extension is always silent.
- Per call: pass `takeover: true` to tools such as `chrome_navigate`,
  `chrome_switch_tab`, `chrome_console`, `chrome_get_web_content` when the
  calling agent decides the operation should take over the user's focus.
- Screenshots of inactive tabs use CDP `Page.captureScreenshot`.

## Build from source

```bash
pnpm install
pnpm run build:standalone   # shared → bundle → copy into extension → extension
```

Outputs:

- `app/native-server/dist-standalone/chromabridge-bridge.mjs`
- `app/chrome-extension/.output/chrome-mv3/` (load unpacked)
- the bundle is also embedded at `chrome-extension://…/bridge/chromabridge-bridge.mjs`
  so the popup can download it.

A clean build must use `build:standalone` (not just `pnpm build`): the bridge is
generated by esbuild and copied into `public/bridge/` before WXT packages the
extension. `dist-standalone/` is generated locally (git-ignored) and regenerated
by this command. After building, run `pnpm --filter chromabridge-extension zip` to
produce the release zip. After building and zipping, `pnpm sync:release` copies the
release artifacts into the gitignored `releases/vX.Y.Z/` directory and refreshes
`releases/README.md` for local testing (`--check` verifies it is in sync).

### Technology fingerprint scan database

The content-script scanner loads `toolkit/tech/db.scan.json`, a generated copy
of `toolkit/tech/db.json` with descriptive-only fields removed
(`description`, `website`, `icon`, `cpe`, `saas`, `pricing`, `oss`, `dns`,
`certIssuer`). The background still loads the full `db.json` for panel
enrichment. The scan copy is ~65% smaller, which cuts fetch and `JSON.parse`
time on every page scan.

`pnpm build` / `pnpm dev` regenerate it automatically. To regenerate or verify
it manually:

```bash
pnpm run build:tech-scan-db           # from the repo root
pnpm --filter chromabridge-extension check:tech-scan-db
```

Commit the regenerated `db.scan.json` together with any `db.json` change; the
test suite also compares every evidence field between the two files.

## Differences from upstream

| Area                   | Upstream                         | ChromaBridge                         |
| ---------------------- | -------------------------------- | ------------------------------------ |
| Transport to extension | native messaging host            | WebSocket (extension → bridge)       |
| Install                | global npm + host registration   | one `.mjs` file / compiled binary    |
| Built-in AI chat       | Agent Chat / sessions / projects | removed; the MCP client owns the LLM |
| Trace insights         | DevTools front-end trace engine  | lightweight trace analyzer           |
| Focus                  | steals focus by default          | silent by default, opt-in takeover   |

Known limitations:

- There is no built-in chat; use any MCP client (Claude Code, Cursor, etc.).
- Deep DevTools trace insights are reduced to core metrics.
- When updating an unpacked extension, Chrome may keep the old service-worker
  script cached; use "Reload" on `chrome://extensions` after rebuilding.
