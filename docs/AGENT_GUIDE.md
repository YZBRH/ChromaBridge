# ChromaBridge agent guide

Use this guide when an AI agent needs to drive a real Chrome browser through the
`ChromaBridge` MCP server: routing, safe defaults, common flows, and recovery.

## When to use it

Use ChromaBridge when the task needs a live browser that plain tools cannot
reach: logged-in sessions, JavaScript-rendered pages, clicking and typing,
responsive screenshots, network/HAR capture, storage inspection, accessibility
audits, or multi-tab work. Prefer an HTTP fetch for static text.

## Prerequisites

Before calling tools, the extension and bridge must be running and paired:

- **Chrome/Chromium 116+** and the unpacked extension directory (the folder
  containing `manifest.json`) loaded via `chrome://extensions` → Load unpacked.
- **Node.js 22+** for the single-file bridge (including source builds).
- The extension must be paired with the bridge's token and port (default
  `127.0.0.1:12307`). The release extension ID is
  `cdkefhjjhbjddbbgginjcefgiamkkghp`.
- The default managed background browser needs **both** a Chromium/Chrome
  executable (`CHROME_MCP_BROWSER_PATH` / `--browser-path`) and that unpacked
  extension directory (`CHROME_MCP_EXTENSION_PATH` / `--extension-path`).
  Branded Chrome/Edge may ignore `--load-extension`; use Chromium or Chrome for
  Testing for the background instance.
- On WSL2 with a Windows Chrome, enable mirrored networking or run the bridge on
  Windows; use `instanceId:"user"` (or `--no-background`) if you do not want a
  Linux background browser.

## First call

1. `chrome_list_instances` (no parameters) to see connected browsers and tab counts.
2. `chrome_background_browser {action:"status"}`; if stopped, use `"start"`
   (private mode is the default and has no logins). To run several isolated
   browsers at once use `{action:"start", count:N}` and route each with its
   returned UUID.
3. Open/select a tab (`chrome_navigate`, `get_windows_and_tabs`) and read it
   with `chrome_read_page` before interacting.

The managed browser is the safe default; attach to the user's browser only when required.

## Instances and routing

Every browser tool accepts an optional `instanceId`:

- omit it, or pass `background`: the default managed background browser.
- pass `user`: the newest user-owned browser. Treat it as sensitive.
- pass a UUID from `chrome_list_instances`: one exact instance.

When background browsing is enabled (the default), an omitted `instanceId` is
**fail-closed**: if the managed background browser cannot start or connect (for
example `CHROME_MCP_EXTENSION_PATH` is missing, branded Chrome ignored
`--load-extension`, or root on Linux has no `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`),
the call fails with an actionable hint. It does **not** silently fall back to
the user's browser. To use the paired user browser, pass `instanceId:"user"`
explicitly or start the bridge with `--no-background` (`CHROME_MCP_BACKGROUND=0`);
only when background browsing is explicitly disabled does omitted `instanceId`
route to the connected user/active browser. Object responses include
`effectiveInstanceId` and `fellBack` so the caller can see which browser ran.

### Managed background instances

`chrome_background_browser {action:"start", count:1-8}` launches independent
processes with independent profiles. Each gets a stable `instanceId`; pass that
UUID (not `background`) when several are running. Instances are temporary by
default: on manual stop, idle timeout, crash, or bridge shutdown their profile
directory is deleted.

- `retainProfile:true` keeps the profile under
  `~/.config/chrome-mcp-plus/profiles/instance-<id8>`.
- `profile:"name"` creates a named persistent profile (`name-1..name-N` when
  `count>1`) that is always retained.
- `mode:"regular"` only makes the window visible; persistence still requires
  `profile` or `retainProfile:true`.
- `{action:"stop", id:"<uuid>"}` stops one; `{action:"stop", all:true}` stops all.
- `chrome_batch` can target several returned UUIDs in parallel.

`tabId` defaults to the active tab, but "active" is ambiguous while operations
run silently. Pass `tabId` explicitly whenever you will make more than one call.
`windowId` selects a tab when `tabId` is omitted. `frameId` targets an iframe for
tools that support it (`chrome_click_element`, `chrome_computer`, `chrome_fill_form`,
`chrome_fill_or_select`, `chrome_hover`, `chrome_javascript`, `chrome_keyboard`,
`chrome_page_audit`, `chrome_read_page`, `chrome_storage`, `chrome_upload_file`).

## Tool profiles

The bridge exposes one of three profiles (`--tool-profile` or
`CHROME_MCP_TOOL_PROFILE`):

- `minimal` (9 tools): tabs/instances, navigate, read_page, click, fill,
  screenshot, wait_for, javascript. Suitable for limited context budgets.
- `core`: minimal plus background_browser, switch/close tabs, get_web_content,
  fill_form, keyboard, hover, scroll, computer, console, cookies, print_pdf,
  dialogs, file_upload, page_audit.
- `full`: every tool, including dynamic `flow.*` recording/replay tools.

If a tool is missing, check the profile before assuming the server is broken;
never call `chrome_batch` recursively.

### tools/list latency

`tools/list` is prefetched at startup and cached for 10 s (single-flight), so
repeat calls are ~2 ms. When the stdio bridge process owns the local hub
(`--stdio`), the first call is built in-process (~3 ms) instead of paying a
~55 ms HTTP round trip; a reused or external hub still uses HTTP. `callTool` is
never cached.

Full-profile dynamic `flow.*` tools are probed with a 1.2 s bound
(`FLOW_TOOLS_LIST_TIMEOUT_MS`) and fall back to the last good 5 s cache, so a
paired but unresponsive extension does not stall the first full-profile
`tools/list` for ~5 s (worst case ~1.2 s; ~13 ms without an extension). The cache is refreshed
only by a successful `items` array, and a failed probe keeps the previous
value.

After a timeout or failure, `listDynamicFlowTools` enters a negative cooldown
(`FLOW_TOOLS_FAILURE_COOLDOWN_MS = 10000`): for 10 s it returns the stale cache
immediately without probing again, so repeated `tools/list` calls do not each
incur the 1.2 s listing budget. A success, including an empty `items: []` array,
clears the cooldown; the positive TTL stays 5 s. With an unresponsive
extension, the first probe takes ~1.2 s and subsequent calls within the
cooldown take ~10 ms.

## Silent operations and takeover

There is no global focus or "takeover" setting: the extension stays silent
unless a specific call opts in. Browser calls do not steal focus or activate a
tab by default. Pass `takeover:true` on that call when the user must see the
page (login, consent, manual step). Pass `background:true` to explicitly forbid
focus even if the tool has other activation behavior. `chrome_switch_tab`
requires `takeover:true` because switching the active tab is a focus change.
When a silent call cannot find its target, pass an explicit `tabId` instead of
switching browsers.

## Reading a page

`chrome_read_page` returns an accessibility tree and stable `ref` values:

- `filter:"interactive"` lists controls only.
- `maxLines` / `offset` / `full` page through large trees; `depth` limits depth.
- `refId` scopes a follow-up read to a recent subtree.

Then use `chrome_computer` with the returned `ref`: `left_click`, `type`, `key`,
`hover`, `scroll`, `left_click_drag`, `wait`, `resize_page`, or `screenshot`.
Click with the cursor tip centered; prefer `ref` over coordinates. Use
`chrome_click_element` / `chrome_fill_or_select` for simple single-element
actions, and `chrome_computer` for gestures, coordinates, and key chords.

`chrome_click_element` can also find and click by accessible name:
`{label:"Follow", role:"button", nth:0}`. Use `strategy:"native"`
(`element.click()`) when a Polymer/lit page visually selects a control but does
not dirty the form, and `"events+native"` for unknown frameworks. The default
`events` keeps the existing MouseEvent behaviour; coordinates ignore strategy.

## Compact results

Results are compact JSON. A large text block arrives as
`{truncated:true,totalBytes,preview}`.

- `full:true` overrides limits; `limit`/`offset`, `maxLines`, `maxChars`,
  `maxHtmlChars`, `maxIssues`, and `maxNodes` bound structured output.
- `selector`, `scope`, and `filter` narrow the target before output is built.
- `select:["items[].name"]` keeps only those paths; `omit:["items[].secret"]`
  drops them. Paths use dots and `[]` for lists; unmatched `select` paths are
  returned in a `[projection]` block with nearby available field names.
- `chrome_storage` returns values verbatim; `includeValues` expands stored values.
- Text blocks are capped by `CHROME_MCP_MAX_RESULT_BYTES` (default 512 KiB) and
  inline image base64 payloads are capped across one result by
  `CHROME_MCP_MAX_IMAGE_TOTAL_BYTES` (default 4 MiB; optional per-image
  `CHROME_MCP_MAX_IMAGE_BYTES`; `CHROME_MCP_CAP_IMAGE_BLOCKS=0` disables image
  caps). Over-budget images become metadata-only text placeholders instead of
  truncated base64.

## Filling forms

Batch fill in one call:

```json
{
  "tabId": 123,
  "fields": [
    { "label": "Full name", "value": "Ada Lovelace" },
    { "name": "email", "value": "ada@example.com" },
    { "ref": "e15", "value": true, "action": "check" }
  ],
  "advance": { "label": "Continue" },
  "stopOnError": true
}
```

- Targets resolve in order `ref` > `selector` > accessible `label` > form
  `name`. `action` is `fill|click|check|uncheck|select|upload` (upload points to
  `chrome_upload_file` instead).
- `fillJson: {"Email": "a@b.c", "Remember": "click"}` fills by label;
  `"Label#2"` targets the second duplicate label. Ambiguous substring labels
  fail and return candidate matches.
- `probe:true` reports the widget kind and driver without writing; `dryRun:true`
  resolves and plans the batch without touching the page.
- `advance` clicks the next control after the batch. Use
  `chrome_fill_or_select` for one native field.
- Probe after filling: re-read the page (or the field's subtree) and confirm the
  values and the per-field success/failure results.
- Advance one step at a time: fill, probe, then click/submit or `chrome_wait_for`.
  Do not fill all fields and submit in parallel when validation is sequential.

## Audits and collection

`chrome_page_audit` is read-only except `action:"focus"`, which focuses
elements and therefore dispatches focus/blur handlers; read-only policy hides or
denies that action. The other actions only read the page or session snapshots:

- `action:"a11y"` (default): full axe-core (WCAG 2.1 A/AA) via
  `engine:"axe"`; add `includeContrast:true`, `scope` (CSS), and `maxIssues`.
  `engine:"lite"` uses the built-in checker; axe failures fall back to lite.
- `action:"report"` runs the same audit and returns a bounded QA report:
  `format:"json"` gives structured totals by impact plus per-rule violations
  (`id`, `impact`, `help`, `helpUrl`, `nodeCount`, up to 3 `nodes`); default
  `format:"markdown"` prints `# Accessibility QA report` with totals, then each
  rule by severity/id/help/docs and affected count. It honors
  `engine`/`includeContrast`/`scope`/`maxIssues`/`frameId` and caps at 50 rules,
  3 nodes per rule, and 200 chars per text field. Reported URLs and titles are
  returned verbatim (including userinfo, query values and fragments); only the
  Markdown rendering escapes inline formatting characters. With `engine:"lite"`,
  `summary.total`/`byImpact` count every
  finding even when `maxIssues` caps the returned issues; per-rule `nodeCount`
  comes from `byRule`.
- `frameId` audits one iframe; `action:"frames"` lists every iframe with
  `sameOrigin`/`accessible`, so cross-origin controls are not mistaken for
  missing ones. `action:"frames"` also merges numeric Chrome frame ids from
  `chrome.webNavigation.getAllFrames` into each entry: `frameId`,
  `parentFrameId`, and `errorOccurred` when the frame failed to load. Ids map by
  DOM tree order: nested and duplicate-URL frames resolve by ancestry, the
  audited document's own `baseURI` breaks ties, and a unique loose URL match is
  the final fallback. Only descendants of the audited frame are matched (audited
  id `0` is the tab root and accepts every intact frame); frames whose parent
  chain is broken or cyclic are ignored. Cross-origin frames get ids too because
  the iframe element URL is still known. Frames visible only to webNavigation
  (for example nested cross-origin/OOPIF subtrees) are appended as synthetic
  entries with `known:false`, `discoveredVia:"webNavigation"`, `accessible:false`
  and their raw `src`/`url`. Pass returned ids to `action:"focus"` or
  `action:"a11y"` as `frameId`; containers that accept `frameId` include
  `chrome_read_page`, `chrome_javascript`, `chrome_fill_form`, `chrome_storage`
  and `chrome_upload_file` (see the generated tool reference for the full list).
- `action:"snapshot"` stores a bounded session DOM snapshot (`name`; defaults to
  2000 nodes, `maxNodes` accepts 1-20000; up to 3 snapshots per tab, 10 tabs and
  6 MiB total, 24 h TTL), and `action:"diff"` compares two snapshots
  (`snapshotId`, `targetSnapshotId`) to collect changes.
- `action:"collect"` extracts fields from matched nodes:
  `{selector|role, nameContains, within, fields, limit}`; `fields` lists
  `text|value|name|role|tag|selector|href|state|geometry|attr:<name>|style:<prop>`.
  Form values (including password fields) are returned verbatim.
- `action:"focus"` reads keyboard focus order: tabbable candidates in composed
  DOM order, positive `tabindex` first (ascending) then natural/`tabindex=0`
  order. Disabled, `inert`/`hidden`/`aria-hidden` and `tabindex<0` elements are
  excluded. `maxNodes` defaults to 200 (max 1000) and `scope`/`frameId` are
  honored. Each candidate reports `index`, `tag`, `role`, `name`,
  `selectorPath`, `tabIndex`, `indicator` (`true|false|"unknown"`),
  `focusVisible`, and sampled `styles`; `summary` gives `total`, `tabbable`,
  `positiveTabIndex`, `missingIndicator`, and `hiddenFocusable`. The indicator
  is a pre/post-focus computed-style delta, so a static `box-shadow` or other
  permanent styling is not an indicator; when supported,
  `focus({focusVisible:true})` forces `:focus-visible`. `indicator:false` is
  reported only when `focusVisible` is true and no style delta appears;
  otherwise a missing delta stays `"unknown"`. When the document lacks focus,
  `documentHasFocus:false` plus a `document_not_focused` warning means
  indicators are `"unknown"`. Focus returns to the previously active element,
  or is cleared to `body`, after the audit. This action dispatches focus/blur
  handlers and is not read-only.

## Screenshots

Always use `chrome_screenshot` for page, element, and full-page image capture;
it returns an image block in the tool result. Never script page JavaScript
canvas/blob/data-URL downloads or click page "save image" controls to capture a
screenshot unless you are explicitly testing the page's own download flow. If
`chrome_screenshot` is unavailable in the current tool profile or blocked by
policy, report that instead of falling back to JavaScript downloads.

`chrome_screenshot` captures a viewport, an element (`selector`), or a full page
(`fullPage:true`; selector wins). The default image block is compressed JPEG
when `storeBase64` is true (the default) and PNG when `storeBase64` is false.
`savePng:true` is opt-in and saves the encoded PNG or JPEG (`.png`/`.jpg`) to
downloads; without it no file is written. `format:"jpeg"` + `quality:1-100`
tunes the returned image, while `format:"png"` returns lossless PNG (quality is
ignored for PNG). `chrome_computer` `action:"screenshot"` is only for in-loop
visual checks during computer interaction and never saves files; record/replay
steps never save files either. Use `device` for one
preset or `devices` for up to six
responsive captures: `iphone-se`,
`iphone-14`, `iphone-15-pro-max`, `pixel-7`, `pixel-8`, `galaxy-s23`,
`ipad-mini`, `ipad-air`, `ipad-pro-12`, `surface-pro-7`, `desktop-1280`,
`desktop-1440`, `desktop-1920`, `macbook-air-13`.

`annotate:true` returns a viewport-only annotated PNG (annotation forces PNG)
with numbered boxes over up to 40 visible interactive elements in the main
frame. The result adds an `annotated` flag plus a bounded `annotations` object:
`{count, truncated, total, items[{n, tag, role?, name, selectorPath, rect}]}`,
where `name` is capped at 80 chars and `selectorPath` at 160; both strip
invisible/bidi/zero-width characters. `name` comes only from accessible-name
sources (`aria-label`, `aria-labelledby`, `title`/`alt`/`placeholder`, then
visible text), so hidden descendant text cannot spoof it. `selectorPath`
preserves the leaf element (truncation happens from the root) and keeps real ids
with CSS escaping. Annotation never mutates the page DOM. `fullPage` is ignored
with a warning; combining `annotate` with `selector` or `devices` is an error.
`savePng:true` writes `<name>_annotated_<timestamp>.png`. If the canvas API is
unavailable, the original image is returned with `annotated:false` and a reason.

## Network capture

`chrome_network_capture`:

- `action:"start"` then `"stop"`; `url` defaults to the active tab.
- Default backend is lightweight webRequest. `needResponseBody:true` or any
  WebSocket frame option (`includeWebSockets:true`, `analyze_ws`, `fullFrames`,
  `ws_analysis_filter`, `ws_analysis_limit`, `maxFrameBytes`,
  `maxTotalFrameBytes`) auto-selects the
  Debugger API and may conflict with open DevTools. Stopping a webRequest
  capture with those options returns a `warnings` entry instead of silently
  ignoring them.
- `includeStatic:false` (default) skips images/scripts/styles.
- `includeWebSockets:true` (default, Debugger backend) captures WS frames;
  `maxFrameBytes` and `maxTotalFrameBytes` bound them.
- `action:"export_har"` / `"import_har"` exchange HAR 1.2; headers, cookies,
  query values and bodies are kept verbatim.
- Debugger capture also detects GraphQL operations, stores a compact `initiator`
  stack (url/line/functionName) on each request, and with `analyze_ws:true`
  attaches `websocketAnalysis` groups (JSON shapes, normalized text patterns,
  JSON field paths) to the stop result.

## JS reverse engineering / debugging

- `chrome_debugger_breakpoint` manages CDP breakpoints per tab:
  `type:"url"` (`url`/`urlRegex` + 0-based `lineNumber`), `type:"script"`
  (`scriptId` or `text` URL/source match), `type:"xhr"` (`url`, empty matches all),
  `type:"dom"` (`nodeId` or CSS `selector`, `mutationType`), `type:"event"`
  (`eventName`), `type:"exception"` (`state`), `type:"function"` (`expression`).
  `action:"add"` returns `breakpointId`/`breakpointIds`; duplicate xhr/dom/
  event/function rules return the existing id without re-sending CDP; `remove`
  takes a `breakpointId`, `type` (clear that category) or `all:true` (failed
  removals stay listed and can be retried); `list` summarizes.
- `chrome_debugger_control` actions: `status`, `wait` (with `timeoutMs`, returns
  `reason`/`hitBreakpoints`/`topFrame`/`callFrames` summary; the stored snapshot
  is capped at 50 frames with `truncated`/`totalCallFrames`), `pause`, `resume`,
  `step_over`, `step_into`, `step_out`, `stop` (clears breakpoints, resumes,
  disables Debugger and detaches only the hub's own attachment).
- `chrome_debugger_inspect` works only while paused: `frames` (detailed frames
  with `offset`/`limit` pagination and `truncated`),
  `scopes` (a call frame's scope chain), `scope_props` (paginated properties by
  `objectId` or `scopeIndex`), `evaluate` (`Debugger.evaluateOnCallFrame` with
  `returnByValue`, `awaitPromise` (fulfilled promises return their value; pending
  promises report `awaitPromisePending` because microtasks do not run while paused),
  `throwOnSideEffect`).
- `chrome_debugger_script` actions: `list` (filter/paginate parsed scripts),
  `search` (regex/literal over source with 0-based line/column + 1-based
  `line`/`column`, paginated), `get` (source with byte cap/offset). Sources are
  cached in a bounded LRU (32 MB / 2000 entries) on demand; one source is capped
  at 16 MB. Unsafe search regexes (over 512 chars, nested quantifiers or
  overlapping quantified alternation) are rejected; searches are bounded by
  total bytes, script count and wall-clock budget and report `truncated`/
  `budgetExceeded`. The tool attaches the CDP debugger, so its
  `readOnlyHint` is false.
- `chrome_debugger_save_script` saves by `scriptId` or `url` to the bridge
  uploads directory (fallback: browser downloads), basename only, optional
  `format:true` lightweight beautifier (preserves regex literals after control
  parens and shebang lines).
- While a tab is paused in the debugger, renderer-dependent tools
  (`chrome_javascript`, `chrome_console`, `chrome_read_page`, click/fill/scroll/
  keyboard/computer, etc.) fast-fail with "页面已暂停，请先 resume" (the page is
  paused; call resume first); debugger tools stay callable. The pause survives
  generic CDP command timeouts and auto-resumes after a 5-minute manager TTL; idle debugger sessions auto-disable after 60 s
  (clear breakpoints). Service-worker restarts lose breakpoint/pause state.
- Limits: main-frame scripts only; cross-origin OOPIF/iframe targets are not
  attached. `Debugger.enable` replays `scriptParsed` metadata;
  sources are only fetched on demand.

## Storage

`chrome_storage` works on `local`, `session`, or `indexeddb` for one tab.

- Actions: `list`, `get`, `set`, `remove`, `clear`, `export`, `import`.
- Use `keys`/`key`/`value`/`entries`; IndexedDB also needs `database`/`store`.
- Values are returned verbatim; `confirm:true` is required for destructive clears.

## Batch

`chrome_batch` runs one browser tool against up to eight `targets` (instance IDs
or `background`/`user`/`active`) with `concurrency:1-4`. Each target is isolated:
one failure does not fail the batch. Use `continueOnError` and inspect each
result.

## Security and read-only policy

The server may hide tools, restrict actions to read-only, or block origins.
Treat that policy as authoritative; tool results are otherwise returned
verbatim (no secret redaction):

- Read-only-safe tools are the pure reads: `get_windows_and_tabs`,
  `chrome_list_instances`, `chrome_read_page`, `chrome_get_web_content`,
  `chrome_console`, `chrome_get_css_styles`, `chrome_wait_for`, `chrome_history`,
  `chrome_bookmark_search` and `chrome_screenshot` (`savePng` defaults to
  `false`, so capture without saving performs no downloads). Mixed tools keep
  only their safe actions (for example `chrome_page_audit` except `focus`,
  `chrome_storage` list/get/export, `chrome_cookies` get, `chrome_http_rules`
  list). Tools such as `chrome_print_pdf`, performance traces and
  `chrome_network_capture` are hidden/denied unless the operator adds them via
  `allowedTools`; `chrome_background_browser` only allows `action:"status"`.
  Debugger tools attach CDP so they are hidden/denied by default in read-only
  mode too; when opted in via `allowedTools`, only their safe actions remain
  (`breakpoint list`, `control status`, `inspect frames/scopes/scope_props`,
  `script list/search/get`).
- In read-only mode `chrome_screenshot` `savePng:true` is denied: saving a file
  is a write action. Screenshot args are normalized so `savePng` is false, and
  a screenshot without saving only returns the image block and performs no
  downloads.
- In read-only mode `chrome_page_audit action:"focus"` is hidden or denied:
  it dispatches focus/blur handlers, so it is a write action.
- Read-only mode still honors `confirm` gates and restricts writes; it does not
  redact or mask tool results.
- Do not send tokens or cookies to third parties; `chrome_network_request` uses
  the browser's own session.

## Failure recovery

1. Read the error. Distinguish policy denial, missing tool, stale `ref`, and a
   missing tab.
2. Pass an explicit `tabId` and retry once with a narrower scope.
3. For a stale `ref`, call `chrome_read_page` again and use the new refs.
4. If the tab is gone, re-run `get_windows_and_tabs` or `chrome_list_instances`.
5. If the browser is stopped, start it with `chrome_background_browser`.
6. If a tool is hidden, check the active tool profile.
7. Do not switch to another browser driver (Playwright, Puppeteer, another MCP)
   blindly. Only do that when ChromaBridge cannot reach the target after the
   retry, and say why.
