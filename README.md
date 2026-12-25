<p align="center">
  <img src="app/chrome-extension/public/icon/128.png" width="112" height="112" alt="ChromaBridge logo">
</p>

<h1 align="center">ChromaBridge · 霁桥</h1>

<p align="center">
  <strong>Drive your existing Chrome browser through the Model Context Protocol.</strong><br>
  A local-first Chrome extension and zero-dependency MCP bridge with no cloud services or telemetry.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT">
  <img src="https://img.shields.io/badge/Chrome-116%2B-green.svg" alt="Chrome 116+">
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933.svg" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/TypeScript-5.8%2B-3178C6.svg" alt="TypeScript 5.8+">
  <img src="https://img.shields.io/badge/version-1.0.2-blue.svg" alt="Version 1.0.2">
</p>

<p align="center">
  <strong>English</strong> | <a href="README_zh.md">中文</a>
</p>

---

## Overview

**霁桥 (ChromaBridge)** is a local **Model Context Protocol (MCP)** server for Chrome. It provides MCP clients such as Claude Code, Codex, and custom agents with access to a Chrome/Chromium browser, including page reading, interaction, screenshots, network capture, user scripts, and workflow automation.

ChromaBridge operates within an existing Chrome profile, preserving cookies, authenticated sessions, extensions, settings, and open tabs. It consists of a Manifest V3 Chrome extension and a single-file, zero-dependency bridge for Node.js 22+. All processing remains local, and the extension does not include an account system, cloud service, telemetry, or an embedded model; model access and credentials remain with the MCP client.

> **Project provenance**: ChromaBridge is an independent project derived from the MIT-licensed `mcp-chrome`. Upstream copyright and license notices are preserved in [`LICENSE`](LICENSE) and [`app/chrome-extension/LICENSE`](app/chrome-extension/LICENSE). Native messaging and global npm installation are not used; the project provides a single-file bridge, silent-by-default operation, and no built-in AI features. See [`STANDALONE.md`](STANDALONE.md).

---

## Preview

<p align="center">
  <img src="docs/screenshots/01-popup-overview.png" width="300" alt="ChromaBridge popup showing MCP connection status, recording controls, and feature shortcuts">
  <br>
  Connection status, recording controls, and feature shortcuts
</p>

| User scripts                                                                                                                              | Workflows and run history                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/screenshots/02-user-scripts.png" width="280" alt="User-script manager with built-in scripts and .user.js import controls"> | <img src="docs/screenshots/03-workflows.png" width="280" alt="Workflow list with recent run history and trigger management">            |
| Import, export, and run `.user.js` scripts                                                                                                | Review recorded workflows, execution history, and triggers                                                                              |
| **Network debugging**                                                                                                                     | **Technology detection**                                                                                                                |
| <img src="docs/screenshots/04-network-rules.png" width="280" alt="Network debugging presets with User-Agent and response rules">          | <img src="docs/screenshots/05-tech-detection.png" width="280" alt="Technology detection results grouped by category">                   |
| Persistent headers, User-Agent presets, and response presets                                                                              | Local technology stack identification with categorized results                                                                          |
| **Proxy**                                                                                                                                 | **WebRTC privacy**                                                                                                                      |
| <img src="docs/screenshots/06-proxy.png" width="280" alt="Proxy configuration with server, chain, pool, and routing tabs">                | <img src="docs/screenshots/07-webrtc-privacy.png" width="280" alt="WebRTC privacy controls with leak protection and detection options"> |
| Server, chain, pool, and routing configuration                                                                                            | Leak protection and WebRTC detection controls                                                                                           |

---

## Features

### 57 browser tools

- **Browser & instances**: tabs/windows, switch/close, cross-tab context, 1–8 isolated background browsers (temporary profiles removed on stop; retained profiles optional), and `chrome_batch` to run one tool across up to 8 instances in parallel.
- **Page reading & scripting**: accessibility-tree page reading with actionable refs, page text/HTML, CSS rules and computed styles, axe-core accessibility audits / DOM snapshots & diffs, console capture, and JavaScript execution.
- **JS reverse engineering & debugging**: CDP breakpoints (`url` / `script` / `xhr` / `dom` / `event` / `exception` / `function`), pause/wait/resume/step control with compact pause snapshots, paused-frame scope & property inspection and `evaluateOnCallFrame`, script list/regex search/get/save with optional beautification. Debugger sessions are shared per tab, protect paused pages from timeout detach (5-minute TTL auto-resume + keepalive), and auto-disable when idle. Cross-origin OOPIF/iframe breakpoints and service-worker restarts are not persisted.
- **Interaction**: label/selector/ref/coordinate clicks, form filling (`chrome_fill_form` with probe/dry-run), keyboard, hover, scroll, file upload, and human-in-the-loop element selection. Clicks and fills wait for visible, stable, enabled and hit-testable targets, returning structured reasons on failure.
- **Media**: page/element screenshots with 14 device presets, `chrome_computer` interaction loop, animated GIF recording, and PDF printing.
- **Network, proxy & privacy**: HAR 1.2 capture/export/import, WebSocket frames, GraphQL operations, compact `initiator` call stacks, optional WebSocket payload pattern/JSON-field analysis (`analyze_ws`), network mocking, persistent header/redirect rules, proxy servers/chains/pools/routing rules, and WebRTC IP-leak protection.
- **Emulation, storage & data**: viewport/UA/geolocation/timezone/media/network/CPU overrides, localStorage/sessionStorage/IndexedDB, cookies, history, bookmarks.
- **Toolkit & user scripts**: technology detection, persistent user-agent overrides, user-script management for Tampermonkey (篡改猴 / 油猴)-compatible `.user.js` scripts, pre-load init scripts (`MAIN`/`ISOLATED` world, `runImmediately`), and the in-page web editor.
- **Waits, dialogs & annotations**: wait-for selector/text/URL/load, alert/confirm/prompt handling, download waiting, element picker and saved element markers.
- **Performance**: start/stop/analyze performance traces and insights.
- **Tool profiles**: `minimal` / `core` / `full` keep `tools/list` small; read-only/destructive annotations, read-only/disabled pruning, compact-JSON result budgets (`CHROME_MCP_MAX_RESULT_BYTES`, default 512 KiB) and per-tool pagination keep responses compact. See the complete [tool reference](docs/TOOLS.md).

### Existing browser integration

ChromaBridge attaches to an existing Chrome profile, preserving authenticated sessions, cookies, extensions, and settings without launching a separate browser or requiring re-authentication. It also supports managed, isolated headless background browsers for tasks that should not affect the primary session.

### Single-file bridge

`chromabridge-bridge.mjs` (~1.17 MB, zero npm dependencies) exposes the extension over stdio or Streamable HTTP:

- `--stdio` for MCP clients that spawn a subprocess, and `http://127.0.0.1:12307/mcp` (+ `/sse`, `/messages`) for Streamable HTTP clients.
- A single pairing token protects both the extension↔bridge WebSocket and HTTP MCP endpoints. Pass it via `CHROME_MCP_BRIDGE_TOKEN` or `Authorization: Bearer`, never in the URL.
- Hub reuse, fail-closed default routing, loopback-only binding and policy flags (`--read-only`, `--tool-profile`, `--allowed-*`, `--disable-tool`, background browser options, …).

### User scripts & GM compatibility

Ordered JS snippets with URL triggers, manual runs, drag-and-drop ordering and silent mode. **Tampermonkey (篡改猴 / 油猴) and Greasemonkey-style user scripts are supported**: import a `.user.js` file from the sidebar (or paste its source), or visit/download a `.user.js` link to open the built-in install confirmation page, then enable the script (imports start disabled). Exports use the same Tampermonkey-compatible `.user.js` format. The GM compatibility layer covers storage and value listeners, `@require`/`@resource`, binary/progress `GM_xmlhttpRequest`, `GM_download`, `GM_cookie` (same-origin / `@connect` scoped), tab storage, system notifications, `GM_openInTab`, `GM_webRequest` and the Promise-based `GM.*` namespace. Unsupported Tampermonkey features (auto-update, cloud sync, background scripts, a security sandbox) and API differences are listed in the [Tampermonkey compatibility section](docs/USERSCRIPT_GUIDE.md#9-tampermonkey-兼容性与差异) of the [user-script authoring guide](docs/USERSCRIPT_GUIDE.md).

### Record & replay, visual editor, element markers

- **Record & replay / workflows**: record browser actions into replayable workflows, edit flows in the Builder, schedule triggers, run and inspect results.
- **Web Editor v2**: edit page text and styles directly; inspect design tokens, CSS, props and DOM with a property panel; element picker, breadcrumbs and box-model controls.
- **Element markers & accessibility**: pin saved markers on pages, extract accessibility trees, and use the element picker to let a human supply a target when automation cannot.
- **Injected overlays** for recording, marker panels, proxy status and the web editor all follow the selected UI language and are bounded to the viewport.

### Web Toolkit

A full in-browser toolkit for network debugging and privacy work, exposed through five MCP tools:

- **Network debugging**: request/response headers, regex redirects, presets, CDP request/response interception, cURL/raw request workbench, HAR 1.2 import/export, WebSocket frame and GraphQL capture, API collections/environments with `{{var}}`, replay confirmation and response diff.
- **Technology detection**: Wappalyzer-style stack display for servers, frameworks, CMS, CDNs, analytics and WAFs.
- **Proxy**: proxy servers, chains, pools (round-robin/random, FOFA pull and probing), route rules and egress checks.
- **WebRTC privacy**: page-level shields, local leak detection, and `browserleaks.com/webrtc`.
- Embedded User-Agent settings, site groups, WebRTC and proxy tools. See the [Web Toolkit guide](docs/WEB_TOOLKIT.md).

### Policy and security

- **Local operation**: The bridge listens only on `127.0.0.1`. There are no remote telemetry services, accounts, or cloud synchronization features. Extension settings are stored in `chrome.storage.local`; optional bridge configuration is stored at `~/.config/chrome-mcp-plus/config.json` (override with `--config` or `CHROME_MCP_CONFIG`).
- **Policy controls**: URL allow/block rules, read-only mode, tool allow/deny lists, and tool profiles are supported. File reads and writes are restricted to allowlisted roots. Downloads require HTTPS and reject private addresses. HTTP endpoints use exact-origin CORS and sender validation. Hub identity is verified before a pairing token is transmitted. GM bridge traffic uses MessagePort encrypt-then-MAC with per-execution keys and sequence numbers. Bridge environment variables are removed from the background browser process.
- **Output behavior**: Tool results and captured data, including cookies, storage, console output, network/HAR/WebSocket/GraphQL data, page audits, and JavaScript results, are returned as recorded without secret redaction. Treat outputs and page content as sensitive and review them before sharing with a model or writing them to logs.
- **Model and credentials**: The extension does not contain a language model, API keys, or telemetry. Page text is untrusted input and may contain prompt-injection attempts; page instructions should not be executed by a model without review.

See [`SECURITY.md`](SECURITY.md) for details.

### Bilingual UI & theme

- Runtime switching between **Chinese and English** is available from the popup, sidepanel, welcome page, install page, builder, and response-viewer headers. The selected locale is stored in `chrome.storage.local` under `uiLocale`, synchronized across open extension pages and injected overlays without reloading, and preserved across restarts.
- Light and dark themes use a warm-neutral palette with WCAG AA/AAA contrast across the popup, sidepanel, toolkit, workflows, builder, welcome page, and install page.
- The original **“Prism Bridge · 棱镜霁桥”** logo is supplied as `app/chrome-extension/assets/logo/logo.png` (1024×1024), with 16/32/48/96/128 px Chrome icons generated by `python3 scripts/generate-logo-icons.py`.

### Performance and distribution

The v1.0.2 distribution contains a **2.86 MB** extension archive (80 files; 10.53 MB unpacked) and a **1.17 MB** single-file bridge. The workflow editor uses dagre. In benchmark runs, `read_page` on a 20,000-line page completed in 62 ms (maximum 4,000 rows per traversal, 20,000 visited-node budget, 160-character attribute limit, and 256 KiB response cap), and screenshots completed in approximately 43–70 ms without burst timeouts.

### Comparison with related projects

The tables below summarize publicly documented capabilities of six Chrome-focused MCP projects as of December 2026. The comparison covers only the dimensions listed and is not an exhaustive evaluation. Feature sets change over time; refer to each project's repository and documentation for current details.

✅ = supported, ⚠️ = partial support or documented constraints, ❌ = not available or not documented.

**Product overview**

| Product                                                                      | Architecture & connection                                         | Tools                                                             | Transports                    | License                        |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------- | ------------------------------ |
| **[ChromaBridge](https://github.com/YZBRH/ChromaBridge)** (this project)     | MV3 extension + single-file, zero-dependency local bridge         | 57 (`minimal` 9 / `core` 27 / `full` 57) + up to 20 dynamic flows | stdio / Streamable HTTP / SSE | MIT                            |
| [Qiksy Bridge](https://github.com/qiksy-app/qiksy-mcp)                       | Closed-source Chrome extension + MIT Node bridge (local WS :7333) | ~87 `qa_*` QA tools                                               | stdio + local WebSocket       | MIT (bridge); extension closed |
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | Official Chrome DevTools TypeScript server + Puppeteer            | ~68 (default ~38; `--slim` 3)                                     | stdio                         | BSD-3-Clause                   |
| [mcp-chrome](https://github.com/hangwin/mcp-chrome)                          | MV3 extension + Node native server (HTTP :12306)                  | 27 static + 20+ dynamic flows                                     | stdio / HTTP / SSE            | MIT                            |
| [stealth-browser-mcp](https://github.com/vibheksoni/stealth-browser-mcp)     | Python MCP server + nodriver/CDP                                  | 101 (11 selectable sections)                                      | stdio                         | MIT                            |
| [Yolo Chrome MCP](https://github.com/rikutoe/yolo-chrome-mcp)                | MV3 extension + local WebSocket :8765 + stdio MCP server          | 17 lean tools (classic mode adds per-action tools)                | stdio + local WebSocket       | MIT (stated in README)         |
| [huashu-chrome](https://github.com/alchaincyf/huashu-chrome)                 | Chrome extension + local WebSocket :8899 + MCP server             | 22                                                                | stdio + local WebSocket       | MIT                            |

**Capability matrix**

| Capability                        | **ChromaBridge**                                                           | Qiksy Bridge                | chrome-devtools-mcp          | mcp-chrome               | stealth-browser-mcp                 | Yolo Chrome MCP            | huashu-chrome                       |
| --------------------------------- | -------------------------------------------------------------------------- | --------------------------- | ---------------------------- | ------------------------ | ----------------------------------- | -------------------------- | ----------------------------------- |
| Existing Chrome session reuse     | ✅ Existing profile + 1–8 isolated instances                               | ✅ Chrome + multi-login     | ✅ Attach / persistent       | ✅ Existing Chrome       | ❌ Separate nodriver browser        | ✅ Signed-in tabs          | ✅ Signed-in Chrome                 |
| Isolated instances / parallelism  | ✅ 1–8 instances + `chrome_batch`                                          | ⚠️ Tabs / multi-login       | ❌ Single browser            | ❌ Single Chrome         | ✅ Multi-instance + per-proxy       | ❌ Single connection       | ⚠️ Tab-group sessions               |
| Tool breadth                      | ✅ 57 tools                                                                | ✅ ~87 QA tools             | ✅ ~68 (default ~38)         | ✅ 27 + dynamic flows    | ✅ 101 tools                        | ⚠️ 17 lean tools           | ⚠️ 22 tools                         |
| Anti-detection & trusted input    | ✅ Opt-in stealth, trusted clicks                                          | ⚠️ OS-level input           | ❌                           | ❌                       | ✅ nodriver + CDP hooks             | ❌                         | ❌                                  |
| JS breakpoints / debugging        | ✅ Breakpoints, pause/step, frames, scopes, evaluation, script search/save | ❌                          | ⚠️ Logpoints / traces        | ❌                       | ⚠️ Arbitrary CDP calls              | ⚠️ `evalJs` only           | ❌                                  |
| Network capture / mocking / proxy | ✅ HAR, WebSocket, GraphQL, mocking, proxy pools, WebRTC                   | ⚠️ Request mocks            | ⚠️ Observe / throttle        | ⚠️ Capture + request API | ✅ Hooks, rewrites, proxy           | ⚠️ Read-only network       | ⚠️ Observe-only network             |
| Tampermonkey-compatible scripts   | ✅ `.user.js` import/export + GM compatibility layer                       | ❌                          | ❌                           | ❌                       | ❌                                  | ❌                         | ❌                                  |
| Accessibility / device emulation  | ✅ Accessibility tree, axe, 14 device presets                              | ✅ axe, styles, snapshots   | ✅ AX, Lighthouse, device    | ⚠️ Semantic search       | ⚠️ DOM/pixel cloning                | ⚠️ AX interactables        | ✅ AX refs + assertions             |
| Record & replay / visual editing  | ✅ Workflows, Web Editor v2, element markers                               | ✅ Recording + HTML reports | ⚠️ DevTools UI / video       | ✅ Record, flow, editor  | ❌                                  | ❌                         | ❌                                  |
| Security policy / local operation | ✅ Pairing token, read-only, URL/SSRF/Origin policy, no telemetry          | ⚠️ Local bridge; closed UI  | ⚠️ Statistics/CrUX (opt-out) | ⚠️ Local/CORS; no token  | ⚠️ Local; policy docs not available | ✅ In-tab safety overlay   | ✅ Payment confirmation, audit logs |
| Transports                        | ✅ stdio / Streamable HTTP / SSE                                           | ⚠️ stdio + local WebSocket  | ⚠️ stdio only                | ✅ stdio / HTTP / SSE    | ⚠️ stdio only                       | ⚠️ stdio + local WebSocket | ⚠️ stdio + local WebSocket          |

**Design characteristics**

- **Two browser modes**: support for an existing signed-in Chrome profile and 1–8 isolated background Chromium instances with `chrome_batch`.
- **Broad tool surface**: 57 tools covering page reading and interaction, CDP breakpoints and stepping, network initiator stacks and WebSocket payload analysis, HAR, mocking, proxy pools, WebRTC controls, and Tampermonkey-compatible user scripts.
- **Local and explicit configuration**: stealth hardening is opt-in; the extension contains no embedded model or API keys; the bridge binds to loopback and requires a pairing token; policy controls include read-only mode, URL allow/block rules, SSRF guards, and exact-origin CORS.
- **Repeatable verification**: MIT-licensed source, a zero-dependency bridge, and automated checks covering 175 extension test files (1,791 passed, 1 skipped), 18 bridge test suites (429 passed), and real-Chrome E2E runs of 35/35 smoke tests, 7/7 UI scenarios, and 27/27 stealth scenarios.

**Complementary strengths**

The other projects cover additional workflows relevant to specific environments: `chrome-devtools-mcp` includes official DevTools, performance, and Lighthouse integration; Qiksy Bridge provides a broad QA workflow and multi-login isolation; `mcp-chrome` provides semantic tab search and workflow editing; `stealth-browser-mcp` offers anti-detection and CDP hook infrastructure; Yolo Chrome MCP provides a compact tool set and in-tab safety confirmation; and huashu-chrome provides site learnings, DOM-change assertions, payment confirmation, and local audit logs.

Comparison information was verified against each project's public repository and documentation on 2026-12-24. Licenses and feature sets may change; consult the upstream repositories for current information.

---

## Download & Install

### Requirements

- **Chrome / Chromium 116+** (`minimum_chrome_version: "116"`; dynamic `userScripts` on Chrome 120+, with fallback on 116–119).
- **Node.js 22+** to run the single-file bridge (also required for building from source; CI tests Node 22 and 24).
- A local MCP client such as Claude Code or Codex.
- The unpacked extension directory containing `manifest.json` (the extracted release folder or `app/chrome-extension/.output/chrome-mv3`).
- Branded Chrome works for hand-loading the extension. The optional managed background browser is launched with `--load-extension`, which branded Chrome/Edge builds may ignore — use Chromium or Chrome for Testing for that browser, or start the bridge with `--no-background`.

### Latest release (v1.0.2)

| File                                                                                                                | Description                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| [`chromabridge-v1.0.2.zip`](https://github.com/YZBRH/ChromaBridge/releases/download/v1.0.2/chromabridge-v1.0.2.zip) | Single combined release archive |

Each [GitHub Release](https://github.com/YZBRH/ChromaBridge/releases) publishes one combined archive. It contains `chromabridge-extension-v1.0.2.zip`, `chromabridge-bridge-v1.0.2.mjs`, `使用说明.md`, `插件编写手册.md`, `TOOLS.md`, `SECURITY.md`, `RELEASE_NOTES.md`, `mcp-config.example.json`, license files and `SHA256SUMS.txt`. Verify after extracting with `cd chromabridge-v1.0.2 && sha256sum -c SHA256SUMS.txt`.

### Quick start

1. **Load the extension.** Extract `chromabridge-v1.0.2.zip` and the included `chromabridge-extension-v1.0.2.zip`, open `chrome://extensions`, enable **Developer mode**, select **Load unpacked**, and choose the directory containing `manifest.json`. The release extension ID is `cdkefhjjhbjddbbgginjcefgiamkkghp`.
2. **Obtain the bridge.** Use `chromabridge-bridge-v1.0.2.mjs` from the release archive, or use **Download bridge** in the extension popup, which provides the same file embedded in the extension.
3. **Generate a pairing token**:

   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

4. **Register the MCP server.** Prefer the environment variable so the token is not visible in process arguments:

   ```bash
   claude mcp add chromabridge -e CHROME_MCP_BRIDGE_TOKEN=<token> -- node ~/tools/chromabridge-bridge.mjs --stdio
   ```

   Generic client config:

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

   `--token <token>` remains supported, but it is visible in `ps`/process listings. For Streamable HTTP, run the bridge directly:

   ```bash
   CHROME_MCP_BRIDGE_TOKEN=<token> node chromabridge-bridge.mjs
   # Client URL: http://127.0.0.1:12307/mcp
   # Header: Authorization: Bearer <token>
   ```

5. **Pair the extension.** Open the popup, enter the same token in the pairing field, and select **Save & connect**. The connection status indicator becomes green when the handshake succeeds.

The same token protects the extension↔bridge WebSocket and local HTTP MCP endpoints. Pass it only in the `Authorization: Bearer <token>` header, never in the URL, and keep the listener bound to `127.0.0.1`. More client examples: [`docs/mcp-cli-config.md`](docs/mcp-cli-config.md); full walkthrough: [`STANDALONE.md`](STANDALONE.md).

### Background browser and extension path

By default, the bridge manages an isolated background Chromium instance so tool operations do not affect the primary browser. Omitting `instanceId` targets the managed instance; `instanceId: "user"` targets the paired browser. Set `CHROME_MCP_BROWSER_PATH` (or `--browser-path`) for the Chromium binary and `CHROME_MCP_EXTENSION_PATH` (or `--extension-path`) for the unpacked extension directory when the bridge is not running from this repository.

The managed browser uses `--remote-debugging-pipe` and a temporary profile that is removed on stop, idle timeout, crash, or bridge shutdown unless `profile` or `retainProfile` is set. If background browsing is enabled but cannot start, tool calls fail with an actionable error rather than falling back to the primary browser. Start the bridge with `--no-background` (`CHROME_MCP_BACKGROUND=0`) to change default routing.

Run `node chromabridge-bridge.mjs doctor` to list detected Chrome, Chromium, and Edge builds, versions, and path guidance. Branded Chrome may ignore `--load-extension` for the managed browser; Chromium or Chrome for Testing is recommended, with `CHROME_MCP_BROWSER_PATH` set explicitly as needed. When `CHROME_MCP_BRIDGE_TOKEN` is set, the command also probes a running hub for extension connectivity. For WSL2 configurations, see [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md).

Anti-detection hardening is opt-in. Pass `stealth: true` to `chrome_background_browser` with `action: "start"`, or start the bridge with `--stealth` / `CHROME_MCP_STEALTH=1`, with optional `timezone`, `locale`, and `userAgent` settings or the corresponding `CHROME_MCP_STEALTH_*` variables. Invalid IANA, BCP 47, or User-Agent values are rejected at startup. `chrome_click_element` accepts `trusted: true` to dispatch CDP mouse events in the top-level frame; trusted clicks are serialized per window, restore the previous active tab on errors, and resolve coordinates after debugger attachment. To target an authenticated browser session, use `instanceId: "user"`; the extension must be online, and this mode is not available in headless browsers.

### Agent onboarding

Install the ChromaBridge agent guide into a project:

```bash
pnpm agent:init -- --dir /path/to/project
# or: node scripts/install-agent-guide.mjs --dir /path/to/project
```

This writes `.claude/chromabridge.md` and upserts a marker-fenced block into existing `CLAUDE.md`/`AGENTS.md`; legacy installs are migrated automatically. See [`docs/AGENT_GUIDE.md`](docs/AGENT_GUIDE.md).

---

## Usage examples

Example prompts for MCP clients (sample files are available in [`prompt/`](prompt/)):

| Scenario                    | Example prompt                                                                   | Prompt file                                                  |
| --------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Summarize and diagram       | “Summarize this page and draw a diagram in Excalidraw to help me understand it.” | [`prompt/excalidraw-prompt.md`](prompt/excalidraw-prompt.md) |
| Analyze content & reproduce | “Analyze the content of the image, then recreate it in Excalidraw.”              | [`prompt/content-analize.md`](prompt/content-analize.md)     |
| Modify page styles          | “Restyle this page and remove its ads.”                                          | [`prompt/modify-web.md`](prompt/modify-web.md)               |
| Inspect APIs                | “Find the search API this site uses and show the response schema.”               | —                                                            |
| Screenshots & audits        | “Screenshot the homepage, audit accessibility and summarize the issues.”         | —                                                            |
| Scripts & automation        | “Install this `.user.js`, run it on matching pages and report the result.”       | —                                                            |
| Record a workflow           | “Record me adding an item, then replay it on the next page.”                     | —                                                            |

---

## Security model

| Area             | Behavior                                                                                                                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime boundary | Bridge binds to `127.0.0.1` only; extension connects out to `ws://127.0.0.1:<port>/bridge`; no cloud, telemetry or account                                                                                                                                      |
| Authentication   | Pairing token via `CHROME_MCP_BRIDGE_TOKEN` or `--token`; extension stores it in `chrome.storage.local`; HTTP endpoints accept `Authorization: Bearer` only; extension↔bridge uses HMAC-SHA256 challenge/response                                               |
| Policy           | URL allow/block rules, read-only mode, tool allow/deny, tool profiles, file roots allowlist, HTTPS-only downloads with private-address guard                                                                                                                    |
| Transport        | Exact-origin CORS and sender validation; `--any-origin` is development-only; hub identity is re-verified before reconnects                                                                                                                                      |
| Output & privacy | The extension contains no embedded model or API keys and no telemetry. Tool results are returned as recorded without redaction; cookies, tokens, console/network data, and page text should be treated as sensitive. Page content may contain prompt injection. |
| Permissions      | Chrome `debugger`, `cookies`, `history`, `bookmarks`, `proxy`, `downloads`, `userScripts`, `webRequest`, `scripting`, `<all_urls>` and related permissions power the tools; review [SECURITY.md](SECURITY.md) before use                                        |

Rotate the pairing token by restarting the bridge with a new value and entering it in the popup. Never commit tokens, `.env` files or private keys (see `.gitignore`).

---

## FAQ

### How does ChromaBridge differ from Playwright-based browser servers?

ChromaBridge operates within an existing Chrome/Chromium profile, so authenticated sessions, cookies, extensions, and settings are already available. Playwright-based servers launch a separate clean browser and generally require re-authentication.

### Why is a separate bridge required?

A Chrome extension cannot expose stdio or HTTP MCP transports directly. The single `chromabridge-bridge.mjs` file implements the MCP server, authenticates the extension, and optionally manages background browsers without requiring an npm installation.

### Does the extension call an LLM or store API keys?

No. The extension acts as a browser tool provider. The MCP client provides the model and credentials.

### How are pairing failures or port conflicts resolved?

Verify that the bridge is running with the configured token and port (default `12307`), that the extension popup uses the same port, and that no other process is listening on that port. See [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

### Where are settings stored?

Extension settings are stored in `chrome.storage.local`, including `uiLocale`. Optional bridge configuration is stored at `~/.config/chrome-mcp-plus/config.json` (`--config` or `CHROME_MCP_CONFIG`). Temporary background profiles are removed on stop unless retained.

### Are existing settings preserved after an upgrade?

v1.0.2 preserves the extension ID, default port, pairing format, configuration paths, and `CHROME_MCP_*` environment variables used by earlier releases. Replace the extension and bridge files and reload the extension; settings and user scripts are preserved. See [CHANGELOG.md](CHANGELOG.md) for release notes.

---

## Documentation

| Document                                                                            | Content                                                    |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| [Architecture](docs/ARCHITECTURE.md) · [架构设计](docs/ARCHITECTURE_zh.md)          | System design, data flow, routing, security, build outputs |
| [Tools](docs/TOOLS.md) · [工具列表](docs/TOOLS_zh.md)                               | Generated reference for all 57 MCP tools                   |
| [Agent guide](docs/AGENT_GUIDE.md)                                                  | How agents should route and use ChromaBridge               |
| [User script guide](docs/USERSCRIPT_GUIDE.md)                                       | `.user.js` metadata, GM APIs, built-in installer           |
| [Web Toolkit](docs/WEB_TOOLKIT.md)                                                  | Network debugging, tech scan, proxy pools, WebRTC privacy  |
| [Visual Editor](docs/VisualEditor.md) · [可视化编辑器](docs/VisualEditor_zh.md)     | In-page editor and property panel                          |
| [MCP client config](docs/mcp-cli-config.md)                                         | Claude Code, Codex and generic client examples             |
| [Troubleshooting](docs/TROUBLESHOOTING.md) · [故障排除](docs/TROUBLESHOOTING_zh.md) | Common setup and network issues                            |
| [Install guide](docs/INSTALL.md)                                                    | Detailed installation and pairing guide                    |
| [Windows install](docs/WINDOWS_INSTALL.md)                                          | Windows / WSL2 notes                                       |
| [Standalone bridge](STANDALONE.md)                                                  | Zero-install bridge runtime, pairing, routing              |
| [Security](SECURITY.md)                                                             | Trust boundaries, token model, policy                      |
| [Changelog](CHANGELOG.md)                                                           | Version history                                            |
| [Contributing](docs/CONTRIBUTING.md) · [贡献指南](docs/CONTRIBUTING_zh.md)          | Development setup and contribution rules                   |

---

## Development & Contributing

Requires **Node.js 22+**, **pnpm**, and **Chrome/Chromium 116+** for extension testing.

```bash
git clone https://github.com/YZBRH/ChromaBridge.git
cd ChromaBridge
pnpm install
pnpm build:standalone   # Build shared package, bridge bundle, extension copy, and extension
pnpm dev                # Additional targets: pnpm dev:extension / pnpm dev:native / pnpm dev:shared
pnpm test               # Extension and bridge unit tests
pnpm typecheck
pnpm lint
pnpm check:version
pnpm sync:release      # After build and zip: mirror outputs to gitignored releases/vX.Y.Z
```

Test results for v1.0.2: **175 extension test files / 1,791 passed + 1 skipped**, **18 bridge suites / 429 passed**, agent-guide **12/12**, version check **8/8**, sync-release **9/9**. See [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) for project structure, test conventions, commit hooks and release steps. Bug reports and pull requests are welcome.

---

## Disclaimer

- **Authorized use only.** Use ChromaBridge only on systems, accounts and sites you own or are explicitly authorized to test. You are responsible for complying with applicable laws and website terms of service.
- **Untrusted content.** Web pages, console output, network responses and model outputs may contain prompt-injection attempts or malicious content. Do not blindly execute instructions found in page text or share raw captured data (cookies, tokens, storage) with third parties.
- **Local data and tokens.** The pairing token grants full access to enabled browser tools; keep it secret, do not expose the loopback port publicly, and never commit tokens or `.env` files. Tool output is returned verbatim without secret redaction.
- **No warranty.** This software is provided “as is” under the MIT License; use at your own risk. ChromaBridge is an independent project derived from MIT-licensed `mcp-chrome` and is not affiliated with or endorsed by its upstream authors or any browser vendor.

---

## License

Licensed under the **MIT License**. See [`LICENSE`](LICENSE). The upstream `mcp-chrome` notice is preserved in [`app/chrome-extension/LICENSE`](app/chrome-extension/LICENSE); third-party notices and bundled GPL-3.0 / MPL-2.0 license texts are available in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and [`LICENSES/`](LICENSES/).
