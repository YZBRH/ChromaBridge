<p align="center">
  <img src="app/chrome-extension/public/icon/128.png" width="112" height="112" alt="ChromaBridge logo">
</p>

<h1 align="center">ChromaBridge · 霁桥</h1>

<p align="center">
  <strong>Let your AI agent drive the real Chrome browser you already use.</strong><br>
  A local-first Chrome extension + zero-dependency MCP bridge — no Playwright, no cloud, no telemetry.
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

**霁桥 (ChromaBridge)** is a local **Model Context Protocol (MCP)** server for Chrome. It exposes a real Chrome/Chromium browser to any MCP client — Claude Code, Codex, or your own agent — so the model can read pages, click, type, take screenshots, capture network traffic, run user scripts, and automate workflows.

Unlike Playwright-based browser MCP servers, ChromaBridge drives the Chrome you already use: your profile, cookies, logins, extensions, settings and open tabs stay intact. The project consists of a Manifest V3 Chrome extension and a single-file, zero-dependency bridge that runs on Node.js 22+. Everything stays on your machine; there is no account system, cloud service or telemetry. The extension contains no LLM or API keys — the MCP client owns the model.

> **Independent project**: ChromaBridge is derived from the MIT-licensed `mcp-chrome`. Upstream copyright and license notices are preserved in [`LICENSE`](LICENSE) and [`app/chrome-extension/LICENSE`](app/chrome-extension/LICENSE). Native messaging and global npm installs are gone — a single-file bridge replaces them, operations are silent by default, and the extension has no built-in AI/LLM features. See [`STANDALONE.md`](STANDALONE.md).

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

### Use your real browser

ChromaBridge attaches to your daily Chrome profile instead of launching a clean, logged-out Playwright browser — no re-login, no lost extensions or cookies, no `chromium` download. It also supports managed, isolated headless background browsers for tasks you do not want touching your main session.

### Zero-install single-file bridge

One file, `chromabridge-bridge.mjs` (~1.17 MB, zero npm dependencies), exposes the extension over stdio or Streamable HTTP:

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

### Policy, security and privacy

- **Local by default**: bridge listens on `127.0.0.1` only; no remote telemetry, no accounts, no cloud sync. Extension settings live in `chrome.storage.local`; optional bridge config lives at `~/.config/chrome-mcp-plus/config.json` (override with `--config` / `CHROME_MCP_CONFIG`).
- **Policy controls**: URL allow/block rules, read-only mode, tool allow/deny lists and profiles. File reads/writes are restricted to allowlisted roots; downloads are HTTPS-only with private-address guards (path-traversal/SSRF hardening); exact-origin CORS and sender validation on HTTP endpoints; hub identity is proven before the token is handed over; GM bridge traffic uses MessagePort encrypt-then-MAC with per-execution keys and sequence numbers; bridge env vars are stripped from the background browser.
- **Raw output is explicit**: tool results and captured data (cookies, storage, console, network/HAR/WebSocket/GraphQL, page audits, JavaScript output) are returned **verbatim without secret redaction**. Treat outputs and page content as untrusted; review before sharing with a model or logs.
- **No hidden model**: the extension contains no LLM, API keys or telemetry. Page text is untrusted input and may contain prompt-injection attempts — never let a model execute page instructions unreviewed.

Full details: [`SECURITY.md`](SECURITY.md).

### Bilingual UI & theme

- Runtime **Chinese / English** interface switching from popup, sidepanel, welcome, install, builder and response-viewer headers. The choice is stored in `chrome.storage.local` under `uiLocale`, synchronized live across open extension pages and injected overlays without a reload, and persists across restarts.
- Light and dark themes with a warm-neutral palette and WCAG AA/AAA contrast across popup, sidepanel, toolkit, workflows, builder, welcome and install.
- Original **“Prism Bridge · 棱镜霁桥”** logo (v4): a neon rainbow arch bridge rises between two glowing browser-window nodes with white inner windows (teal-cyan left, violet right) under a warm sun with a golden rim and halo, over a dotted bridge deck with anchor orbs, on a transparent background (no tile or opaque rectangle; reads cleanly on light, dark and checkerboard surfaces). The master `app/chrome-extension/assets/logo/logo.png` (1024×1024) and 16/32/48/96/128 px Chrome icons are generated by `python3 scripts/generate-logo-icons.py`.

### Lean and fast

Release v1.0.2 ships a **2.86 MB** extension zip (80 files, 10.53 MB unpacked) and a **1.17 MB** single-file bridge. Layout uses dagre (ELK removed); `read_page` on a 20k-line page dropped from 25.3s to 62ms (max 4,000 rows per traversal, 20k visited-node budget, 160-char attributes, 256 KiB response cap); screenshots take ~43–70ms with zero burst timeouts.

### How it compares

ChromaBridge is a new, local-first project. The tables below compare it with six representative browser MCP products based on their public repositories, READMEs and source as of **2026-12** (feature sets evolve; check each project for its current version). ✅ = supported, ⚠️ = partial or with caveats, ❌ = not provided or not documented.

**Product overview**

| Product                                                                      | Architecture & connection                                         | Tools                                                             | Transports                    | License / community (2026-12)                               |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------- |
| **[ChromaBridge](https://github.com/YZBRH/ChromaBridge)** (this project)     | MV3 extension + single-file, zero-dependency local bridge         | 57 (`minimal` 9 / `core` 27 / `full` 57) + up to 20 dynamic flows | stdio / Streamable HTTP / SSE | MIT · new project (no public star history yet)              |
| [Qiksy Bridge](https://github.com/qiksy-app/qiksy-mcp)                       | Closed-source Chrome extension + MIT Node bridge (local WS :7333) | ~87 `qa_*` QA tools                                               | stdio + local WS              | MIT bridge, closed extension · ~115 extension users, 1★     |
| [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp) | Official Chrome DevTools TypeScript server + Puppeteer            | ~68 (default ~38; `--slim` 3)                                     | stdio                         | BSD-3-Clause · ~64.2k★                                      |
| [mcp-chrome](https://github.com/hangwin/mcp-chrome)                          | MV3 extension + Node native server (HTTP :12306)                  | 27 static + 20+ dynamic flows                                     | stdio / HTTP / SSE            | MIT · ~12.6k★ (last public push 2026-01-06)                 |
| [stealth-browser-mcp](https://github.com/vibheksoni/stealth-browser-mcp)     | Python MCP server + nodriver/CDP                                  | 101 (11 selectable sections)                                      | stdio                         | MIT · ~3.45k★                                               |
| [Yolo Chrome MCP](https://github.com/rikutoe/yolo-chrome-mcp)                | MV3 extension + local WS :8765 + stdio MCP server                 | 17 lean tools (classic mode adds per-action tools)                | stdio + local WS              | README says MIT; no LICENSE file in the repo at review · 3★ |
| [huashu-chrome](https://github.com/alchaincyf/huashu-chrome)                 | Chrome extension + local WS :8899 + MCP server                    | 22                                                                | stdio + local WS              | MIT · ~830★                                                 |

**Core capability matrix**

| Capability                       | **ChromaBridge**                                                     | Qiksy Bridge                 | chrome-devtools-mcp       | mcp-chrome               | stealth-browser-mcp           | Yolo Chrome MCP          | huashu-chrome           |
| -------------------------------- | -------------------------------------------------------------------- | ---------------------------- | ------------------------- | ------------------------ | ----------------------------- | ------------------------ | ----------------------- |
| Real Chrome session reuse        | ✅ Your profile + 1–8 isolated                                       | ✅ Real Chrome + multi-login | ✅ Attach / persistent    | ✅ Daily Chrome          | ❌ Separate nodriver          | ✅ Signed-in tabs        | ✅ Signed-in Chrome     |
| Isolated instances / parallelism | ✅ 1–8 + `chrome_batch`                                              | ⚠️ Tabs / multi-login        | ❌ Single browser         | ❌ Single Chrome         | ✅ Multi-instance + per-proxy | ❌ Single connection     | ⚠️ Tab-group sessions   |
| Tool breadth                     | ✅ 57 tools                                                          | ✅ ~87 QA tools              | ✅ ~68 (default ~38)      | ✅ 27 + dynamic flows    | ✅ 101 tools                  | ⚠️ 17 lean tools         | ⚠️ 22 tools             |
| Anti-detection & trusted input   | ✅ Opt-in stealth + trusted clicks                                   | ⚠️ Real OS input; no stealth | ❌                        | ❌                       | ✅ nodriver + CDP hooks       | ❌                       | ❌                      |
| JS breakpoints / reverse debug   | ✅ Breakpoints, pause, step, frames, scope, eval, script search/save | ❌                           | ⚠️ Logpoints / traces     | ❌                       | ⚠️ Arbitrary CDP calls        | ⚠️ `evalJs` only         | ❌                      |
| Network intercept / mock / proxy | ✅ HAR, WS, GraphQL, mock, proxy pools, WebRTC                       | ⚠️ Request mocks             | ⚠️ Observe / throttle     | ⚠️ Capture + request API | ✅ Hooks, rewrites, proxy     | ⚠️ Read-only network     | ⚠️ Observe-only network |
| Tampermonkey-compatible scripts  | ✅ `.user.js` import/export + GM layer                               | ❌                           | ❌                        | ❌                       | ❌                            | ❌                       | ❌                      |
| Semantics / a11y / device        | ✅ AX tree, axe, 14 device presets                                   | ✅ axe, styles, snapshots    | ✅ AX, Lighthouse, device | ⚠️ Semantic search       | ⚠️ DOM/pixel cloning          | ⚠️ AX interactables      | ✅ AX refs + assertions |
| Record & replay / visual editing | ✅ Workflows + Web Editor v2 + markers                               | ✅ Recording + HTML reports  | ⚠️ DevTools UI / video    | ✅ Record, flow, editor  | ❌                            | ❌                       | ❌                      |
| Security policy & local-first    | ✅ Pairing token, read-only, URL/SSRF/Origin policy, no telemetry    | ⚠️ Local; closed extension   | ⚠️ Stats/CrUX (opt-out)   | ⚠️ Local/CORS; no token  | ⚠️ Local; no policy docs      | ✅ In-tab safety overlay | ✅ Payment gate + audit |
| Transports (stdio / HTTP / SSE)  | ✅ stdio / Streamable HTTP / SSE                                     | ⚠️ stdio + local WS          | ⚠️ stdio only             | ✅ stdio / HTTP / SSE    | ⚠️ stdio only                 | ⚠️ stdio + local WS      | ⚠️ stdio + local WS     |

**Where ChromaBridge stands out**

- **One full stack, two browser paths**: your signed-in Chrome profile plus 1–8 isolated background Chromium instances with `chrome_batch`; 57 tools span page reading, interaction, CDP breakpoints/stepping, `initiator` call stacks, WebSocket payload analysis, mock/proxy/WebRTC, HAR, and Tampermonkey-compatible user scripts (`.user.js` import/export + GM layer).
- **Restraint by default**: stealth hardening is opt-in and off by default; the extension contains no LLM or API keys, no account system, cloud sync or telemetry; results are returned verbatim with no silent secret redaction; the bridge binds to loopback and requires a pairing token.
- **Verifiable**: MIT-licensed source, a single-file zero-dependency bridge, explicit policy controls (read-only, URL allow/block, SSRF guards, exact-origin CORS), and repeatable checks — 175 extension test files / 1,791 passed + 1 skipped, 18 bridge suites / 429 passed, and real-Chrome E2E runs 35/35 (smoke), 7/7 (UI scenarios) and 27/27 (stealth).
- **Honest trade-offs**: unlike most peers, installation is an unpacked Chrome extension plus a local bridge file and pairing step — no `npx`/`pip` one-command install; Chrome/Chromium 116+ is required; and ChromaBridge is a new project with no public star history yet.

**Where the others are stronger** — the matrix is a capability map, not a ranking:

- **chrome-devtools-mcp** is the official Chrome DevTools project: the largest ecosystem, deepest performance/Lighthouse/CrUX analysis and DevTools UI collaboration.
- **Qiksy Bridge** has the most complete QA loop (styles, storage, axe, forms/date pickers, recordings with HTML reports) and multi-login isolation.
- **mcp-chrome** pioneered this extension + native-server architecture (ChromaBridge derives from it) and offers semantic tab search plus recording/flow/editor features; its last public push was January 2026.
- **stealth-browser-mcp** goes furthest on anti-detection/CDP hooks and pixel-level UI cloning, with per-instance proxy/timezone/header control.
- **Yolo Chrome MCP** is the leanest for Claude: compact token-saving tools, one-command setup and a built-in in-tab safety confirmation overlay.
- **huashu-chrome** ships a site learnings library, DOM-change effect assertions, a payment confirmation gate and local audit logs for human-in-the-loop workflows.

<sub>Notes: checked 2026-12-24 against each project's public repository, README and source; star counts are rounded from GitHub's API and change over time. ChromaBridge is an independent project derived from MIT-licensed `mcp-chrome`. Qiksy's extension is closed-source while `qiksy-mcp` is MIT; Yolo Chrome MCP's README declares MIT but the repository had no LICENSE file at review time. The earlier Playwright comparison still applies at a high level: Playwright-based servers launch a separate clean browser and require re-login, while ChromaBridge drives your existing Chrome profile and extension APIs over a direct extension↔local-bridge channel.</sub>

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

1. **Load the extension** — unzip `chromabridge-v1.0.2.zip`, unzip the included `chromabridge-extension-v1.0.2.zip`, open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the folder containing `manifest.json`. The release extension ID is `cdkefhjjhbjddbbgginjcefgiamkkghp`.
2. **Get the bridge** — use `chromabridge-bridge-v1.0.2.mjs` from the extracted release archive, or click **Download bridge** in the popup (the same file is embedded in the extension).
3. **Generate a pairing token**:

   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

4. **Register the MCP server** — prefer the environment variable so the token is not visible in process args:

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

5. **Pair the extension** — open the popup, enter the same token in the pairing field and click **Save & connect**. The status pill turns green when the handshake succeeds.

The same token protects the extension↔bridge WebSocket and local HTTP MCP endpoints. Pass it only in the `Authorization: Bearer <token>` header, never in the URL, and keep the listener bound to `127.0.0.1`. More client examples: [`docs/mcp-cli-config.md`](docs/mcp-cli-config.md); full walkthrough: [`STANDALONE.md`](STANDALONE.md).

### Background browser & extension path

By default the bridge also manages a silent background Chromium instance so tool calls do not disturb your daily browser (`instanceId` omitted targets it; pass `instanceId: "user"` to target your paired browser). Set `CHROME_MCP_BROWSER_PATH` (or `--browser-path`) for the Chromium binary and `CHROME_MCP_EXTENSION_PATH` (or `--extension-path`) for the unpacked extension directory when the bridge does not run from this repository. The managed browser uses `--remote-debugging-pipe` (no TCP DevTools port) and a temporary profile removed on stop/idle/crash/shutdown unless `profile`/`retainProfile` is set. If background browsing is enabled but cannot start, calls fail closed with an actionable error instead of silently using your main browser; use `--no-background` (`CHROME_MCP_BACKGROUND=0`) to change default routing. Run `node chromabridge-bridge.mjs doctor` to list detected Chrome/Chromium/Edge builds, versions and path guidance (branded Chrome may ignore `--load-extension`; prefer Chromium or Chrome for Testing and set `CHROME_MCP_BROWSER_PATH`); with `CHROME_MCP_BRIDGE_TOKEN` set it also probes a running hub for extension connectivity. For WSL2 (Linux bridge + Windows Chrome), see [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) and the release guide. Anti-detection hardening is opt-in: pass `stealth: true` to `chrome_background_browser` `action: "start"` (or start the bridge with `--stealth` / `CHROME_MCP_STEALTH=1`, plus optional `timezone`/`locale`/`userAgent` or `CHROME_MCP_STEALTH_TIMEZONE`/`CHROME_MCP_STEALTH_LOCALE`/`CHROME_MCP_STEALTH_USER_AGENT`; invalid IANA/BCP 47/User-Agent values are rejected) to drop the `HeadlessChrome` User-Agent, randomize the desktop window size and align the headless screen with it, remove `--disable-gpu` and add `--disable-blink-features=AutomationControlled`; the default remains unchanged. `chrome_click_element` also accepts `trusted: true` to dispatch a CDP mouse event (`isTrusted=true`, top-level frame only; trusted clicks are serialized per window, restore the previous active tab on errors, and resolve coordinates after debugger attach). For high-risk sites where any automated profile is suspect, prefer `instanceId: "user"` to drive your real signed-in browser (requires the extension to be online and cannot be headless).

### Agent onboarding

Install the ChromaBridge agent guide into a project:

```bash
pnpm agent:init -- --dir /path/to/project
# or: node scripts/install-agent-guide.mjs --dir /path/to/project
```

This writes `.claude/chromabridge.md` and upserts a marker-fenced block into existing `CLAUDE.md`/`AGENTS.md`; legacy installs are migrated automatically. See [`docs/AGENT_GUIDE.md`](docs/AGENT_GUIDE.md).

---

## Usage examples

Try these prompts in your MCP client (sample prompts in [`prompt/`](prompt/)):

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

## Security notes

| Area             | Behavior                                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime boundary | Bridge binds to `127.0.0.1` only; extension connects out to `ws://127.0.0.1:<port>/bridge`; no cloud, telemetry or account                                                                                               |
| Authentication   | Pairing token via `CHROME_MCP_BRIDGE_TOKEN` or `--token`; extension stores it in `chrome.storage.local`; HTTP endpoints accept `Authorization: Bearer` only; extension↔bridge uses HMAC-SHA256 challenge/response        |
| Policy           | URL allow/block rules, read-only mode, tool allow/deny, tool profiles, file roots allowlist, HTTPS-only downloads with private-address guard                                                                             |
| Transport        | Exact-origin CORS and sender validation; `--any-origin` is development-only; hub identity is re-verified before reconnects                                                                                               |
| Output & privacy | Extension has no LLM/API keys; no telemetry; tool results are returned verbatim without redaction — treat cookies, tokens, console/network data and page text as sensitive; page content may contain prompt injection    |
| Permissions      | Chrome `debugger`, `cookies`, `history`, `bookmarks`, `proxy`, `downloads`, `userScripts`, `webRequest`, `scripting`, `<all_urls>` and related permissions power the tools; review [SECURITY.md](SECURITY.md) before use |

Rotate the pairing token by restarting the bridge with a new value and entering it in the popup. Never commit tokens, `.env` files or private keys (see `.gitignore`).

---

## FAQ

**How is this different from a Playwright-based browser MCP?** ChromaBridge runs inside your real Chrome/Chromium profile, so logins, cookies, extensions and settings are already there; Playwright starts a separate clean browser and requires re-authentication.

**Why is there a separate bridge file?** A Chrome extension cannot expose stdio/HTTP MCP transports by itself. The single `chromabridge-bridge.mjs` file implements the MCP server, authenticates the extension, and optionally manages background browsers — with no npm install step.

**Does the extension call an LLM or store API keys?** No. The extension is a browser tool provider; the MCP client owns the model and credentials.

**Pairing fails or the port is busy?** Ensure the bridge is running with the same token and port (default `12307`), the extension popup shows the same port, and nothing else owns the port. See [TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

**Where are settings stored?** Extension settings live in `chrome.storage.local` (including `uiLocale`); optional bridge config is at `~/.config/chrome-mcp-plus/config.json` (`--config` / `CHROME_MCP_CONFIG`). Temporary background profiles are removed on stop unless retained.

**Will upgrading lose data or settings?** v1.0.2 keeps the extension ID, default port, pairing format, config paths and `CHROME_MCP_*` environment variables of earlier releases. Replace the extension and bridge files and reload the extension; settings and scripts are preserved. Read [CHANGELOG.md](CHANGELOG.md) for release notes.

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
| [Install guide (Chinese)](docs/INSTALL_zh.md)                                       | Detailed installation and pairing guide                    |
| [Windows install](docs/WINDOWS_INSTALL_zh.md)                                       | Windows / WSL2 notes (Chinese)                             |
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
pnpm build:standalone   # shared -> bridge bundle -> copy into extension -> build extension
pnpm dev                # or: pnpm dev:extension / pnpm dev:native / pnpm dev:shared
pnpm test               # extension + bridge unit tests
pnpm typecheck
pnpm lint
pnpm check:version
pnpm sync:release      # mirror build outputs into gitignored releases/vX.Y.Z (after build + zip)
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

Licensed under the **MIT License** — see [`LICENSE`](LICENSE). The upstream `mcp-chrome` notice is preserved in [`app/chrome-extension/LICENSE`](app/chrome-extension/LICENSE); third-party notices and bundled GPL-3.0 / MPL-2.0 license texts are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and [`LICENSES/`](LICENSES/).
