> **Independent project**: ChromaBridge is maintained as its own project (derived from the MIT-licensed mcp-chrome; copyright and license notices are kept in [LICENSE](LICENSE)). The native-messaging host and global npm install are gone — a single-file bridge is used instead, agent operations are silent by default, and the extension contains no LLM/agent features (the MCP client owns the model). See [STANDALONE.md](STANDALONE.md).

# ChromaBridge 🚀

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8+-blue.svg)](https://www.typescriptlang.org/)
[![Chrome Extension](https://img.shields.io/badge/Chrome-Extension-green.svg)](https://developer.chrome.com/docs/extensions/)

> 🌟 **Turn your Chrome browser into your intelligent assistant** - Let AI take control of your browser, transforming it into a powerful AI-controlled automation tool.

**📖 Documentation**: [English](README.md) | [中文](README_zh.md)

> The project is still in its early stages and is under intensive development. More features, stability improvements, and other enhancements will follow.

---

## 🎯 What is ChromaBridge?

ChromaBridge is a Chrome extension-based **Model Context Protocol (MCP) server** that exposes your Chrome browser functionality to AI assistants like Claude, enabling complex browser automation with your own browser profile, logins and extensions. Unlike traditional browser automation tools (like Playwright), **ChromaBridge** directly uses your daily Chrome browser, leveraging existing user habits, configurations, and login states, allowing various large models or chatbots to take control of your browser and truly become your everyday assistant.

## ✨ New Features(2025/12/30)

- **A New Visual Editor for Claude Code & Codex**, for more detail here: [VisualEditor](docs/VisualEditor.md)

## ✨ Core Features

- 😁 **Chatbot/Model Agnostic**: Let any LLM or chatbot client or agent you prefer automate your browser
- ⭐️ **Use Your Original Browser**: Seamlessly integrate with your existing browser environment (your configurations, login states, etc.)
- 💻 **Fully Local**: Pure local MCP server ensuring user privacy
- 🚄 **Streamable HTTP**: Streamable HTTP connection method
- 🏎 **Cross-Tab**: Cross-tab context
- 🧩 **User Scripts**: ordered JS snippets with URL triggers, manual runs, a built-in CSDN cleaner and a copy-limit bypass preset; import/export Tampermonkey-compatible `.user.js` files and use the full GM compatibility layer (storage and value listeners, `@require`/`@resource`, binary/progress `GM_xmlhttpRequest`, `GM_download`, `GM_cookie`, tab storage, system notifications, `GM_openInTab`, `GM_webRequest`, the Promise-based `GM.*` namespace, and more). Visiting a `.user.js` link opens the built-in install page. See the [user script authoring guide](docs/USERSCRIPT_GUIDE.md)
- 🌐 **52 Tools**: Browser automation, network capture (HAR/WebSocket/GraphQL) and mocking, CSS inspection, accessibility/DOM audit with snapshots and diffs, emulation (14 device presets), storage inspection, workflows, multi-instance routing and batch orchestration, and up to 8 isolated background browsers (temporary profiles removed on stop by default, optional retained profiles)
- 🛠 **Web Toolkit**: network debugging (headers/redirects, presets, CDP request/response interception, a cURL/raw request workbench, HAR 1.2 export/import, WebSocket frame and GraphQL capture, saved API collections/environments with `{{var}}`, replay confirmation and response diff, and embedded User-Agent settings sharing site groups), Wappalyzer-style technology display, Proxifier-style proxy servers/rules/proxy pools (round-robin, random, FOFA pull and probing), and WebRTC privacy (page-level shields, local leak detection, browserleaks.com/webrtc). Five MCP tools. See the [Web Toolkit guide](docs/WEB_TOOLKIT.md)
- 🔒 **Policy and raw output**: URL allow/block rules, read-only mode, tool allow/deny lists; tool results and captured data (cookies, storage, console, network/HAR/WebSocket/GraphQL, page audits, JavaScript output) are returned verbatim without secret redaction. The bridge restricts file reads/writes to allowlisted roots, allows only https downloads with a private-address guard (path-traversal/SSRF hardening), uses exact-origin CORS and sender validation, proves hub identity before handing over the token, encrypts GM bridge traffic over MessagePort (encrypt-then-MAC, per-execution key, sequence numbers), and strips bridge env vars from the background browser
- 🎯 **Actionability waits**: clicks and fills wait for visible, stable, enabled and hit-testable elements with structured failure reasons
- 🧭 **Tool profiles**: `minimal` / `core` / `full` keep `tools/list` small; annotations tell clients which tools are read-only or destructive. Read-only/disabled tools and (outside `full`) dynamic flow tools are pruned from `tools/list`, and a compact-JSON result budget (`CHROME_MCP_MAX_RESULT_BYTES`, default 512 KiB) plus per-tool pagination flags keep responses small
- 🎨 **Theme and logo**: dark-theme redesign with a warm-neutral semantic palette and verified WCAG AA/AAA contrast across popup, sidepanel, toolkit, workflows, builder, welcome and install; corner/edge fixes (native full-bleed popup frame without inner rounded outline or inset ring, unified radius tokens, fixed double borders, teleported dark dialogs, focus-ring clipping and scrollbar corners across popup/sidepanel/toolkit/builder/welcome/install); new original "Prism Span · 棱镜虹桥" logo replacing the upstream owl — a white arch bridge cut into three prism segments under a rising sun on a bright teal→violet gradient tile (`#0D9C90` anchor) with sunrise glow, sheen/rim and gradient + currentColor mono (`logo-mark.svg`, `logo-mono.svg`) companions, direct-Chrome-rendered 16/32/48/96/128 px PNGs (whole-pixel tile insets, transparent corners, zero RGB under alpha 0, no halo/stray fringe), regenerated preview/edge-check sheets (`scripts/generate-logo-icons.py`), and small brand logos in popup/install headers
- ⚡ **Lean and fast**: current release zip 2.77 MB (2,773,424 B; 77 files, 10.22 MB unpacked) with a 1.14 MB zero-dependency single-file bridge; ELK replaced by dagre; `read_page` on a 20k-line page 25.3s → 62ms (returns at most 4,000 lines per traversal with a 20,000 visited-node work budget, 160-char attributes and a 256 KiB response cap), screenshots ~43–70ms with 0 burst timeouts. Current release: [v1.0.0](releases/v1.0.0/RELEASE_NOTES.md) (official rename to 霁桥 / ChromaBridge with `chromabridge-*` packages and artifacts while retaining CLI aliases, Chinese/English runtime UI localization via `uiLocale`, the new Prism Span v3 logo and icons, 52 tools with minimal/core/full profiles, standalone bridge, user scripts and GM compatibility layer, record/replay, web toolkit / WebRTC / proxy pools, raw tool results without redaction, 152 extension test files / 1,646 passed + 1 skipped, 15 bridge suites / 362 passed, agent-guide 12/12)
- 🧪 **Docs and security model**: generated [tool reference](docs/TOOLS.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md)

## 🆚 Comparison with Similar Projects

| Comparison Dimension    | Playwright-based MCP Server                                                                                               | Chrome Extension-based MCP Server                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Resource Usage**      | ❌ Requires launching independent browser process, installing Playwright dependencies, downloading browser binaries, etc. | ✅ No need to launch independent browser process, directly utilizes user's already open Chrome browser |
| **User Session Reuse**  | ❌ Requires re-login                                                                                                      | ✅ Automatically uses existing login state                                                             |
| **Browser Environment** | ❌ Clean environment lacks user settings                                                                                  | ✅ Fully preserves user environment                                                                    |
| **API Access**          | ⚠️ Limited to Playwright API                                                                                              | ✅ Full access to Chrome native APIs                                                                   |
| **Startup Speed**       | ❌ Requires launching browser process                                                                                     | ✅ Only needs to activate extension                                                                    |
| **Response Speed**      | 50-200ms inter-process communication                                                                                      | ✅ Faster                                                                                              |

## 🚀 Quick Start

ChromaBridge removes the global `mcp-chrome-bridge` install and native-messaging host. You install only the Chrome extension and a single-file bridge, then pair them with a token.

### Prerequisites

- **Chrome/Chromium 116+** (`minimum_chrome_version: "116"`; the dynamic `userScripts` API is used on Chrome 120+, with a fallback on 116–119).
- **Node.js 22+ to run the single-file bridge** (the bundle enforces this at startup). Building or developing from source also requires **Node.js 22+** (root `engines`; CI tests Node.js 22 and 24).
- **The unpacked extension directory containing `manifest.json`** — the extracted release folder, or `app/chrome-extension/.output/chrome-mv3` after a source build.
- A local MCP client such as Claude Code or Codex.
- Branded Chrome works for hand-loading the extension. The optional managed background browser is launched with `--load-extension`, which branded Chrome/Edge builds may ignore; use Chromium or Chrome for Testing for that browser, or start the bridge with `--no-background`.

1. **Load the extension**

   Unzip the package from [`releases/`](releases/) and load the folder containing `manifest.json` in `chrome://extensions` → Developer mode → Load unpacked. The extension ID is `cdkefhjjhbjddbbgginjcefgiamkkghp` (a source build outputs `app/chrome-extension/.output/chrome-mv3`; if you build with a custom `CHROME_EXTENSION_KEY`, start the bridge with `--allow-origin <extension-id>` or `--any-origin` for local development only).

2. **Download the bridge**

   Use `chromabridge-bridge-v1.0.0.mjs` from [`releases/`](releases/) (see [`releases/v1.0.0/`](releases/v1.0.0/)), or click “下载转发器” in the popup (the same file is embedded in the extension).

3. **Generate a pairing token**

   ```bash
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```

4. **Register the MCP server**

   Recommended: pass the token as an environment variable (not visible in process args).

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

   `--token <token>` is still supported as an alternative, but it is visible in
   `ps`/process listings, so prefer the environment variable.

   Or run the bridge yourself and use Streamable HTTP:

   ```bash
   CHROME_MCP_BRIDGE_TOKEN=<token> node chromabridge-bridge.mjs
   # client URL: http://127.0.0.1:12307/mcp
   # header: Authorization: Bearer <token>
   ```

5. **Pair the extension**

   Open the popup, enter the same token in “配对码”, and click “保存并连接”. The status pill turns green when the handshake succeeds.

The same token protects both the extension↔bridge WebSocket and the local HTTP MCP endpoints (`/mcp`, `/sse`, `/messages`). Pass it only in the `Authorization: Bearer <token>` request header, never in the URL. Keep the listener bound to `127.0.0.1`.

Full details: [STANDALONE.md](STANDALONE.md) and the [v1.0.0 installation guide](releases/v1.0.0/使用说明.md).

### Background browser, extension path and fail-closed routing

By default the bridge also runs a silent, managed background Chromium instance so tool calls work without touching your daily browser. Omitting `instanceId` targets that instance. To start it, the bridge must find:

- **a Chrome/Chromium executable** — set `CHROME_MCP_BROWSER_PATH` (or pass `--browser-path`); otherwise it probes common Linux, macOS and Windows install paths. Prefer Chromium or Chrome for Testing.
- **the unpacked extension directory containing `manifest.json`** — set `CHROME_MCP_EXTENSION_PATH` (or pass `--extension-path`). Without an explicit value, the bridge searches `app/chrome-extension/.output/chrome-mv3` and `extension` under the current working directory and the script directory, then `~/.config/chrome-mcp-plus/extension`, `~/apps/chrome-mcp-plus` and `~/chrome-mcp-plus`. Setting `CHROME_MCP_EXTENSION_PATH` explicitly is recommended when the bridge is not run from the repository.

The managed background browser uses `--remote-debugging-pipe` (no TCP DevTools port) and a temporary profile that is removed on stop, idle timeout, crash or bridge shutdown unless `profile` or `retainProfile` is set. Branded Chrome/Edge builds may silently ignore `--load-extension` when launched by the bridge; use Chromium or Chrome for Testing as the background executable (loading the unpacked extension by hand in branded Chrome is unaffected).

**Fail-closed default routing:** when background browsing is enabled (the default) and an omitted-`instanceId` call cannot start or reach the background browser — for example because the extension path is missing, branded Chrome ignored `--load-extension`, or Linux is running as root without `CHROME_MCP_BACKGROUND_NO_SANDBOX=1` — the call fails with an actionable error instead of silently driving your paired browser. Pass `instanceId: "user"` to target the paired user browser explicitly, or start the bridge with `--no-background` (`CHROME_MCP_BACKGROUND=0`); when background browsing is explicitly disabled, omitted routing uses the connected user/active browser. An explicit `chrome_background_browser {action: "start"}` also fails fast when the extension directory is missing.

### WSL2: Linux bridge + Windows Chrome

When the bridge runs inside WSL2 and the extension is loaded in Windows Chrome:

1. Run the bridge in WSL2 with a pairing token as above.
2. Enable WSL2 mirrored networking on Windows 11 22H2+ (`%UserProfile%\.wslconfig`):

   ```ini
   [wsl2]
   networkingMode=mirrored
   ```

   Mirrored networking shares `localhost` between Windows and the WSL2 distro, so Windows Chrome can reach `ws://127.0.0.1:12307/bridge` (or your `--port`) inside WSL2. On older Windows builds, forward the port manually or run the bridge on Windows.

3. Load the unpacked extension in Windows Chrome and pair it with the same token and port in the popup.
4. Choose where the background browser runs:
   - **Target Windows Chrome (no Linux browser needed):** pass `instanceId: "user"` on tool calls, or start the bridge with `--no-background` so default routing uses the paired Windows browser.
   - **Keep the managed background browser in WSL2:** install Linux Chromium (`sudo apt-get update && sudo apt-get install -y chromium`, or your distro's Chromium package), extract the extension on the Linux side, and set `CHROME_MCP_BROWSER_PATH=/usr/bin/chromium` and `CHROME_MCP_EXTENSION_PATH=/path/to/unpacked-extension`. Private mode is headless and needs no display; regular/headed mode requires WSLg or an X server.

### Agent onboarding

Install the ChromaBridge agent guide into a project with
`pnpm agent:init -- --dir /path/to/project` (or
`node scripts/install-agent-guide.mjs --dir /path/to/project`). It writes
`.claude/chromabridge.md` and upserts a marker-fenced block
(`<!-- chromabridge:begin -->` / `<!-- chromabridge:end -->`) into existing
`CLAUDE.md`/`AGENTS.md`; `--init` creates `CLAUDE.md`, `--no-claude` prints the
block, and `--print` previews the guide. Projects set up before the rename are
migrated from the legacy `.claude/chrome-mcp-plus.md` file and
`<!-- chrome-mcp-plus:begin/end -->` markers. See [docs/AGENT_GUIDE.md](docs/AGENT_GUIDE.md).

## 🛠️ Available Tools

Complete tool list: [Complete Tool List](docs/TOOLS.md)

<details>
<summary><strong>🗂️ Browser & Instance Management (8 tools)</strong></summary>

- `get_windows_and_tabs` - List open browser windows and tabs
- `chrome_list_instances` - List connected Chrome instances and target one by `instanceId`
- `chrome_background_browser` - Start 1-8 isolated background browsers, stop one/all, retain profiles when needed
- `chrome_batch` - Run one browser tool on up to 8 instances in parallel
- `chrome_navigate` - Navigate, go back/forward, or refresh a tab
- `chrome_switch_tab` - Switch the active tab
- `chrome_close_tabs` - Close tabs by id or URL
- `chrome_window` - Create, resize, move, focus or close browser windows

</details>

<details>
<summary><strong>📖 Page Reading & Scripting (6 tools)</strong></summary>

- `chrome_read_page` - Read visible elements as an accessibility tree and return refs
- `chrome_get_web_content` - Fetch page text or HTML
- `chrome_get_css_styles` - Inspect matched CSS rules and computed styles
- `chrome_page_audit` - axe-core/axe-lite accessibility audit, iframe frames, matched-node collect, DOM snapshots and diffs
- `chrome_console` - Capture console output in snapshot or buffered mode
- `chrome_javascript` - Execute JavaScript in a tab and return the result (truncated if oversized)

</details>

<details>
<summary><strong>🎯 Interaction & Input (8 tools)</strong></summary>

- `chrome_click_element` - Click by label, selector, ref or coordinates; events/native strategy
- `chrome_fill_or_select` - Fill or select a form element
- `chrome_fill_form` - Batch fill by ref/label/fillJson with probe, dryRun and advance
- `chrome_keyboard` - Send keys, chords or text
- `chrome_hover` - Hover an element to trigger menus, tooltips or hover styles
- `chrome_scroll` - Scroll to a position, by a delta, or an element into view
- `chrome_upload_file` - Upload a local or downloaded file into a file input
- `chrome_request_element_selection` - Ask the user to pick elements when automation cannot

</details>

<details>
<summary><strong>📸 Screenshots & Media (4 tools)</strong></summary>

- `chrome_screenshot` - Capture the page or an element, including device presets
- `chrome_computer` - Drive the page with mouse/keyboard and take screenshots
- `chrome_gif_recorder` - Record tab activity as an animated GIF
- `chrome_print_pdf` - Render a tab to PDF

</details>

<details>
<summary><strong>🌐 Network, Proxy & Privacy (6 tools)</strong></summary>

- `chrome_network_capture` - Capture traffic, export/import HAR 1.2, WebSocket frames and GraphQL
- `chrome_network_request` - Send an HTTP request with the browser's cookies and context
- `chrome_network_mock` - Mock responses (status/headers/body/abort/delay) per tab
- `chrome_http_rules` - Manage persistent header and redirect rules
- `chrome_proxy` - Configure proxy servers, chains, pools and routing rules
- `chrome_webrtc` - Configure WebRTC IP-leak protection and device-enumeration blocking

</details>

<details>
<summary><strong>💾 Emulation, Storage & Data (7 tools)</strong></summary>

- `chrome_emulate` - Override viewport, UA, geolocation, timezone, media, network and CPU
- `chrome_storage` - Inspect/edit localStorage, sessionStorage or IndexedDB
- `chrome_cookies` - Read, set, remove or clear cookies
- `chrome_history` - Search browsing history by text and time range
- `chrome_bookmark_search` - Search bookmarks by title and URL
- `chrome_bookmark_add` - Add a bookmark
- `chrome_bookmark_delete` - Delete a bookmark by id or URL

</details>

<details>
<summary><strong>🧰 Web Toolkit & User Scripts (5 tools)</strong></summary>

- `chrome_detect_tech` - Detect the page's server, framework, CMS, CDN, analytics and WAF
- `chrome_user_agent` - Manage persistent UA overrides globally or per site
- `chrome_user_scripts` - Manage user scripts (list, save, run, import, export)
- `chrome_init_script` - Register scripts that run before page load
- `chrome_web_editor` - Toggle the in-page text/style editor and element inspector

</details>

<details>
<summary><strong>⏳ Waits, Dialogs & Annotations (5 tools)</strong></summary>

- `chrome_wait_for` - Wait for a selector, text, URL change or tab load
- `chrome_handle_dialog` - Accept or dismiss alert/confirm/prompt dialogs
- `chrome_handle_download` - Wait for a browser download and return its details
- `chrome_element_marker` - Start, stop or toggle the element-picker overlay
- `chrome_element_markers` - List, get, save, update or delete saved element markers

</details>

<details>
<summary><strong>⚡ Performance (3 tools)</strong></summary>

- `performance_start_trace` - Start a performance trace, optionally reloading
- `performance_stop_trace` - Stop a trace and optionally save it to Downloads
- `performance_analyze_insight` - Summarize the last performance trace

</details>

## 🧪 Usage Examples

### AI helps you summarize webpage content and automatically control Excalidraw for drawing

prompt: [excalidraw-prompt](prompt/excalidraw-prompt.md)
Instruction: Help me summarize the current page content, then draw a diagram to aid my understanding.
https://www.youtube.com/watch?v=3fBPdUBWVz0

https://github.com/user-attachments/assets/fd17209b-303d-48db-9e5e-3717141df183

### After analyzing the content of the image, the LLM automatically controls Excalidraw to replicate the image

prompt: [excalidraw-prompt](prompt/excalidraw-prompt.md)|[content-analize](prompt/content-analize.md)
Instruction: First, analyze the content of the image, and then replicate the image by combining the analysis with the content of the image.
https://www.youtube.com/watch?v=tEPdHZBzbZk

https://github.com/user-attachments/assets/60d12b1a-9b74-40f4-994c-95e8fa1fc8d3

### AI automatically injects scripts and modifies webpage styles

prompt: [modify-web-prompt](prompt/modify-web.md)
Instruction: Help me modify the current page's style and remove advertisements.
https://youtu.be/twI6apRKHsk

https://github.com/user-attachments/assets/69cb561c-2e1e-4665-9411-4a3185f9643e

### AI automatically captures network requests for you

query: I want to know what the search API for Xiaohongshu is and what the response structure looks like

https://youtu.be/1hHKr7XKqnQ

https://github.com/user-attachments/assets/dc7e5cab-b9af-4b9a-97ce-18e4837318d9

### AI helps analyze your browsing history

query: Analyze my browsing history from the past month

https://youtu.be/jf2UZfrR2Vk

https://github.com/user-attachments/assets/31b2e064-88c6-4adb-96d7-50748b826eae

### Web page conversation

query: Translate and summarize the current web page
https://youtu.be/FlJKS9UQyC8

https://github.com/user-attachments/assets/aa8ef2a1-2310-47e6-897a-769d85489396

### AI automatically takes screenshots for you (web page screenshots)

query: Take a screenshot of Hugging Face's homepage
https://youtu.be/7ycK6iksWi4

https://github.com/user-attachments/assets/65c6eee2-6366-493d-a3bd-2b27529ff5b3

### AI automatically takes screenshots for you (element screenshots)

query: Capture the icon from Hugging Face's homepage
https://youtu.be/ev8VivANIrk

https://github.com/user-attachments/assets/d0cf9785-c2fe-4729-a3c5-7f2b8b96fe0c

### AI helps manage bookmarks

query: Add the current page to bookmarks and put it in an appropriate folder

https://youtu.be/R_83arKmFTo

https://github.com/user-attachments/assets/15a7d04c-0196-4b40-84c2-bafb5c26dfe0

### Automatically close web pages

query: Close all shadcn-related web pages

https://youtu.be/2wzUT6eNVg4

https://github.com/user-attachments/assets/83de4008-bb7e-494d-9b0f-98325cfea592

## 🤝 Contributing

We welcome contributions! Please see [CONTRIBUTING.md](docs/CONTRIBUTING.md) for detailed guidelines.

## 🚧 Future Roadmap

We have exciting plans for the future development of ChromaBridge:

- [ ] Authentication
- [ ] Recording and Playback
- [ ] Workflow Automation
- [ ] Enhanced Browser Support (Firefox Extension)

---

**Want to contribute to any of these features?** Check out our [Contributing Guide](docs/CONTRIBUTING.md) and join our development community!

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
Third-party notices and bundled GPL-3.0 / MPL-2.0 license texts are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [`LICENSES/`](LICENSES/).

## 📚 More Documentation

- [Architecture Design](docs/ARCHITECTURE.md) - Detailed technical architecture documentation
- [TOOLS API](docs/TOOLS.md) - Complete tool API documentation
- [Troubleshooting](docs/TROUBLESHOOTING.md) - Common issue solutions
