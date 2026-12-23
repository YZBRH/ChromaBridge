# ChromaBridge tool reference

> Generated from `packages/shared/src/tools.ts` by `node scripts/generate-tools-doc.mjs`.
> Do not edit by hand. Tool count and descriptions depend on the installed build.

Tools: **57**

Every browser tool also accepts an optional `instanceId` (not listed below):
a UUID from `chrome_list_instances`, `'background'` for the managed browser,
or `'user'` for the newest user browser. Omit it to use the managed browser.

Tool profiles (`--tool-profile`):

- **minimal**: 9 tools
- **core**: 27 tools

---

## `chrome_background_browser`

Manage isolated background browsers. Temporary profiles are removed on stop unless profile/retainProfile is set.

_Flags: idempotent_

| Name            | Type    | Required | Description                                                                                                                         |
| --------------- | ------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `action`        | string  |          | status \| start \| stop (default: `"status"`)                                                                                       |
| `mode`          | string  |          | private (default, headless) or regular; persistence needs profile/retainProfile.                                                    |
| `headless`      | boolean |          | Override window visibility for this start.                                                                                          |
| `stealth`       | boolean |          | Opt-in anti-detection launch hardening (real UA, randomized window, AutomationControlled disabled, locale/timezone). Default false. |
| `timezone`      | string  |          | Stealth IANA timezone (e.g. America/New_York); defaults to system.                                                                  |
| `locale`        | string  |          | Stealth locale (e.g. en-US); defaults to system.                                                                                    |
| `userAgent`     | string  |          | Explicit stealth User-Agent override (stealth mode only; printable ASCII, max 512 chars).                                           |
| `profile`       | string  |          | Named persistent profile (retained).                                                                                                |
| `count`         | integer |          | Start count. (default: `1`)                                                                                                         |
| `retainProfile` | boolean |          | Keep each profile after stop. (default: `false`)                                                                                    |
| `id`            | string  |          | Stop one managed instance by instanceId.                                                                                            |
| `all`           | boolean |          | Stop all managed instances.                                                                                                         |

---

## `chrome_batch`

Run one browser tool on up to 8 instances in parallel; failures stay isolated.

_Flags: destructive, open-world_

| Name              | Type          | Required | Description                                           |
| ----------------- | ------------- | -------- | ----------------------------------------------------- |
| `targets`         | array<string> | yes      | Instance IDs; background/user/active aliases allowed. |
| `tool`            | string        | yes      | Browser tool to call (not chrome_batch).              |
| `args`            | object        |          | Arguments forwarded to the tool.                      |
| `concurrency`     | number        |          | Parallel workers (1-4). (default: `2`)                |
| `timeoutMs`       | number        |          | Per-target timeout in ms. (default: `30000`)          |
| `continueOnError` | boolean       |          | Keep scheduling after a failure. (default: `true`)    |

---

## `chrome_bookmark_add`

Add a bookmark, defaulting to the active tab URL and the Bookmarks Bar.

| Name           | Type    | Required | Description                                                                |
| -------------- | ------- | -------- | -------------------------------------------------------------------------- |
| `url`          | string  |          | URL to bookmark. If not provided, uses the current active tab URL.         |
| `title`        | string  |          | Title for the bookmark. If not provided, uses the page title from the URL. |
| `parentId`     | string  |          | Parent folder path or ID; defaults to Bookmarks Bar.                       |
| `createFolder` | boolean |          | Whether to create the parent folder if it does not exist (default: false)  |

---

## `chrome_bookmark_delete`

Delete a bookmark by id or URL. Destructive: deleting by URL requires all:true.

_Flags: destructive, idempotent_

| Name         | Type    | Required | Description                                                              |
| ------------ | ------- | -------- | ------------------------------------------------------------------------ |
| `bookmarkId` | string  |          | ID of the bookmark to delete. Either bookmarkId or url must be provided. |
| `url`        | string  |          | URL of the bookmark to delete. Used if bookmarkId is not provided.       |
| `title`      | string  |          | Title of the bookmark to help with matching when deleting by URL.        |
| `all`        | boolean |          | Required when deleting by URL.                                           |

---

## `chrome_bookmark_search`

Search Chrome bookmarks by title and URL.

_Flags: read-only, idempotent_

| Name         | Type   | Required | Description                                         |
| ------------ | ------ | -------- | --------------------------------------------------- |
| `query`      | string |          | Text to match; empty returns all.                   |
| `maxResults` | number |          | Maximum number of bookmarks to return (default: 50) |
| `folderPath` | string |          | Folder path or ID.                                  |

---

## `chrome_click_element`

Click by label, selector, ref or coordinates. Label lookup resolves the accessible name in one call. Prefer read_page refs; use chrome_computer for complex gestures.

_Flags: open-world_

| Name                | Type    | Required | Description                                                                                                                                  |
| ------------------- | ------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `selector`          | string  |          | CSS selector or XPath for the element to click.                                                                                              |
| `selectorType`      | string  |          | css or xpath                                                                                                                                 |
| `ref`               | string  |          | Ref from read_page (wins over selector).                                                                                                     |
| `label`             | string  |          | Accessible name substring; finds and clicks in one call (wins over ref/selector/coordinates).                                                |
| `role`              | any     |          | Role filter for label lookup (button, link, textbox, ...).                                                                                   |
| `nth`               | number  |          | Match index for label lookup (0-based). (default: `0`)                                                                                       |
| `caseInsensitive`   | boolean |          | Case-insensitive label matching. (default: `false`)                                                                                          |
| `strategy`          | string  |          | Click dispatch: events = MouseEvent sequence; native = element.click(); events+native = both. Coordinates ignore this. (default: `"events"`) |
| `trusted`           | boolean |          | Use CDP Input.dispatchMouseEvent so the page sees isTrusted=true (top-level frame only). Overrides strategy. (default: `false`)              |
| `coordinates`       | object  |          | Viewport coordinates to click at.                                                                                                            |
| `double`            | boolean |          | Perform double click.                                                                                                                        |
| `button`            | string  |          | Mouse button (default left).                                                                                                                 |
| `modifiers`         | object  |          | Modifier keys to hold during click.                                                                                                          |
| `waitForNavigation` | boolean |          | Wait for navigation after click (default: false).                                                                                            |
| `timeout`           | number  |          | Timeout in milliseconds for waiting (default: 5000).                                                                                         |
| `tabId`             | number  |          | Tab ID (active default; set if silent).                                                                                                      |
| `windowId`          | number  |          | Window ID (if no tabId).                                                                                                                     |
| `frameId`           | number  |          | Frame ID.                                                                                                                                    |

---

## `chrome_close_tabs`

Close one or more tabs by id or URL. Destructive: closed tabs are not restored by this tool.

_Flags: destructive_

| Name     | Type          | Required | Description                                                            |
| -------- | ------------- | -------- | ---------------------------------------------------------------------- |
| `tabIds` | array<number> |          | Array of tab IDs to close. If not provided, will close the active tab. |
| `url`    | string        |          | Close tabs matching this URL. Can be used instead of tabIds.           |

---

## `chrome_computer`

Mouse/keyboard and screenshots. Read the page for refs first; click with cursor tip centered.

_Flags: open-world_

| Name               | Type          | Required | Description                                                                                                                                                                                                                                                                                   |
| ------------------ | ------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabId`            | number        |          | Tab ID (active default; set if silent).                                                                                                                                                                                                                                                       |
| `windowId`         | number        |          | Window ID (if no tabId).                                                                                                                                                                                                                                                                      |
| `background`       | boolean       |          | Silent; never focus.                                                                                                                                                                                                                                                                          |
| `frameId`          | number        |          | Frame ID.                                                                                                                                                                                                                                                                                     |
| `action`           | string        | yes      | left_click, right_click, double_click, triple_click, left_click_drag, scroll, scroll_to, type, key, fill, fill_form, hover, wait, resize_page, zoom, or screenshot (prefer chrome_screenshot unless already inside a computer interaction loop; returns an image block, does not save files). |
| `ref`              | string        |          | Ref from read_page (wins over coordinates).                                                                                                                                                                                                                                                   |
| `coordinates`      | object        |          | Coordinates for click/scroll; drag end point.                                                                                                                                                                                                                                                 |
| `startCoordinates` | object        |          | Starting coordinates for drag action                                                                                                                                                                                                                                                          |
| `startRef`         | string        |          | Drag start ref from chrome_read_page (alternative to startCoordinates).                                                                                                                                                                                                                       |
| `scrollDirection`  | string        |          | Scroll direction: up \| down \| left \| right                                                                                                                                                                                                                                                 |
| `scrollAmount`     | number        |          | Scroll ticks (1-10), default 3                                                                                                                                                                                                                                                                |
| `text`             | string        |          | Text to type, or key chords for action=key.                                                                                                                                                                                                                                                   |
| `repeat`           | number        |          | Key repeat count (default: 1).                                                                                                                                                                                                                                                                |
| `modifiers`        | object        |          | Modifier keys for clicks.                                                                                                                                                                                                                                                                     |
| `region`           | object        |          | Zoom region (x0,y0)-(x1,y1).                                                                                                                                                                                                                                                                  |
| `selector`         | string        |          | CSS selector for fill (alternative to ref).                                                                                                                                                                                                                                                   |
| `value`            | any           |          | Value to set for action=fill (string \| boolean \| number)                                                                                                                                                                                                                                    |
| `elements`         | array<object> |          | For action=fill_form: list of elements to fill (ref + value)                                                                                                                                                                                                                                  |
| `width`            | number        |          | For action=resize_page: viewport width                                                                                                                                                                                                                                                        |
| `height`           | number        |          | For action=resize_page: viewport height                                                                                                                                                                                                                                                       |
| `appear`           | boolean       |          | Wait for text to appear (default) or disappear.                                                                                                                                                                                                                                               |
| `timeout`          | number        |          | Wait timeout in ms (default: 10000).                                                                                                                                                                                                                                                          |
| `duration`         | number        |          | Seconds to wait for action=wait (max 30s)                                                                                                                                                                                                                                                     |

---

## `chrome_console`

Read console output in snapshot or buffered mode; use onlyErrors or pattern to reduce noise.

| Name                | Type          | Required | Description                                               |
| ------------------- | ------------- | -------- | --------------------------------------------------------- |
| `url`               | string        |          | URL to navigate to before capture.                        |
| `tabId`             | number        |          | Tab ID (active default; set if silent).                   |
| `windowId`          | number        |          | Window ID (if no tabId).                                  |
| `background`        | boolean       |          | Silent; never focus.                                      |
| `takeover`          | boolean       |          | Allow focus (default: policy).                            |
| `includeExceptions` | boolean       |          | Include uncaught exceptions in the output (default: true) |
| `maxMessages`       | number        |          | Max messages to capture in snapshot mode.                 |
| `mode`              | string        |          | snapshot (default) or buffer.                             |
| `buffer`            | boolean       |          | Alias for mode=buffer.                                    |
| `clear`             | boolean       |          | Buffer mode: clear logs before reading.                   |
| `clearAfterRead`    | boolean       |          | Buffer mode: clear logs after reading.                    |
| `pattern`           | string        |          | Regex filter for message text.                            |
| `onlyErrors`        | boolean       |          | Only error-level messages.                                |
| `limit`             | number        |          | Max messages to return.                                   |
| `includeRawArgs`    | boolean       |          | Include raw argument objects. (default: `false`)          |
| `includeStack`      | boolean       |          | Include stack traces. (default: `false`)                  |
| `maxTextChars`      | number        |          | Max characters per message text. (default: `16000`)       |
| `select`            | array<string> |          | Field paths to keep (dots; [] for lists).                 |
| `omit`              | array<string> |          |                                                           |

---

## `chrome_cookies`

Read, set, remove or clear cookies. Destructive: clearing without a url/domain filter requires all:true.

_Flags: destructive, idempotent_

| Name             | Type    | Required | Description                                          |
| ---------------- | ------- | -------- | ---------------------------------------------------- |
| `action`         | string  | yes      | get \| set \| remove \| clear                        |
| `url`            | string  |          | Cookie URL (set/remove; filter for get/clear).       |
| `domain`         | string  |          | Domain filter for get/clear.                         |
| `name`           | string  |          | Cookie name (required for set/remove).               |
| `value`          | string  |          | Cookie value (set).                                  |
| `path`           | string  |          | Cookie path (set).                                   |
| `secure`         | boolean |          | Secure flag (set).                                   |
| `httpOnly`       | boolean |          | HttpOnly flag (set).                                 |
| `sameSite`       | string  |          | SameSite policy (set).                               |
| `expirationDate` | number  |          | Unix timestamp in seconds (set).                     |
| `storeId`        | string  |          | Cookie store ID (optional).                          |
| `all`            | boolean |          | Confirm clearing every cookie without a filter.      |
| `partitionKey`   | object  |          | Optional CHIPS partition filter.                     |
| `details`        | boolean |          | Include extra cookie attributes. (default: `false`)  |
| `includeValues`  | boolean |          | Include cookie values in results. (default: `false`) |
| `limit`          | number  |          | Max cookies to return. (default: `100`)              |
| `offset`         | number  |          | Start offset for pagination. (default: `0`)          |

---

## `chrome_debugger_breakpoint`

Manage JS breakpoints via CDP: add/remove/list url, script, xhr, dom, event, exception or function breakpoints.

| Name           | Type    | Required | Description                                       |
| -------------- | ------- | -------- | ------------------------------------------------- |
| `action`       | string  | yes      | add \| remove \| list                             |
| `tabId`        | number  |          | Tab ID (active default; set if silent).           |
| `type`         | string  |          | Breakpoint type for add/remove.                   |
| `breakpointId` | string  |          | Breakpoint id for remove.                         |
| `all`          | boolean |          | Remove all breakpoints for the tab.               |
| `url`          | string  |          | URL (url/xhr) or script URL substring.            |
| `urlRegex`     | string  |          | URL regex (type=url).                             |
| `scriptId`     | string  |          | Script id (type=script or remove by id).          |
| `text`         | string  |          | Script URL or source text to match (type=script). |
| `lineNumber`   | number  |          | 0-based line number.                              |
| `columnNumber` | number  |          | 0-based column number.                            |
| `condition`    | string  |          | Breakpoint condition expression.                  |
| `nodeId`       | number  |          | DOM node id (type=dom).                           |
| `selector`     | string  |          | CSS selector resolved to nodeId (type=dom).       |
| `mutationType` | string  |          | DOM mutation type.                                |
| `eventName`    | string  |          | Event name (type=event).                          |
| `targetName`   | string  |          | Optional event target name.                       |
| `state`        | string  |          | Pause-on-exceptions state.                        |
| `expression`   | string  |          | Function expression (type=function).              |

---

## `chrome_debugger_control`

Control paused JS execution via CDP: status, wait for pause, pause, resume, step, or stop (clears breakpoints + resumes).

| Name        | Type   | Required | Description                                                                     |
| ----------- | ------ | -------- | ------------------------------------------------------------------------------- |
| `action`    | string | yes      | status \| wait \| pause \| resume \| step_over \| step_into \| step_out \| stop |
| `tabId`     | number |          | Tab ID (active default; set if silent).                                         |
| `timeoutMs` | number |          | Wait timeout (ms, max 110000). (default: `30000`)                               |

---

## `chrome_debugger_inspect`

Inspect a debugger-paused JS frame: frames, scopes, scope_props, or evaluate in call frame.

| Name                    | Type    | Required | Description                                                                                      |
| ----------------------- | ------- | -------- | ------------------------------------------------------------------------------------------------ |
| `action`                | string  | yes      | frames \| scopes \| scope_props \| evaluate                                                      |
| `tabId`                 | number  |          | Tab ID (active default; set if silent).                                                          |
| `callFrameId`           | string  |          | Paused call frame id (default first frame).                                                      |
| `frameIndex`            | number  |          | Call frame index (default 0). (default: `0`)                                                     |
| `scopeIndex`            | number  |          | Scope index for scope_props. (default: `0`)                                                      |
| `objectId`              | string  |          | Remote objectId for scope_props.                                                                 |
| `expression`            | string  |          | JS expression for evaluate.                                                                      |
| `returnByValue`         | boolean |          | (default: `false`)                                                                               |
| `awaitPromise`          | boolean |          | Return a fulfilled promise result (pending awaits stay pending while paused). (default: `false`) |
| `throwOnSideEffect`     | boolean |          | (default: `false`)                                                                               |
| `silent`                | boolean |          | (default: `false`)                                                                               |
| `generatePreview`       | boolean |          | (default: `true`)                                                                                |
| `includeCommandLineAPI` | boolean |          | (default: `false`)                                                                               |
| `objectGroup`           | string  |          |                                                                                                  |
| `ownProperties`         | boolean |          | (default: `true`)                                                                                |
| `offset`                | number  |          | (default: `0`)                                                                                   |
| `limit`                 | number  |          | Max properties/frames returned. (default: `50`)                                                  |

---

## `chrome_debugger_save_script`

Save a script source (scriptId or url) to a file via bridge uploads or downloads; format=true beautifies.

| Name         | Type    | Required | Description                                                               |
| ------------ | ------- | -------- | ------------------------------------------------------------------------- |
| `tabId`      | number  |          | Tab ID (active default; set if silent).                                   |
| `scriptId`   | string  |          | Script id to save.                                                        |
| `url`        | string  |          | Script URL (exact or substring) to save.                                  |
| `format`     | boolean |          | Beautify source before saving (lightweight formatter). (default: `false`) |
| `indentSize` | number  |          | (default: `2`)                                                            |
| `fileName`   | string  |          | Basename for the saved file (optional).                                   |

---

## `chrome_debugger_script`

List, regex-search or read parsed JS sources by scriptId/url; search returns line/column matches. Attaches the CDP debugger.

_Flags: idempotent_

| Name          | Type    | Required | Description                                              |
| ------------- | ------- | -------- | -------------------------------------------------------- |
| `action`      | string  | yes      | list \| search \| get                                    |
| `tabId`       | number  |          | Tab ID (active default; set if silent).                  |
| `urlContains` | string  |          | Filter scripts by URL substring (or regex).              |
| `regex`       | boolean |          | Treat urlContains as regex. (default: `false`)           |
| `scriptId`    | string  |          | Restrict to / read this scriptId.                        |
| `url`         | string  |          | Script URL (exact or substring) for get.                 |
| `query`       | string  |          | Regex (or literal) source search query.                  |
| `literal`     | boolean |          | Treat query as literal text. (default: `false`)          |
| `ignoreCase`  | boolean |          | (default: `false`)                                       |
| `urlRegex`    | boolean |          | Treat urlContains as regex in search. (default: `false`) |
| `offset`      | number  |          | (default: `0`)                                           |
| `limit`       | number  |          | Max results (list/search). (default: `50`)               |
| `maxMatches`  | number  |          | Max matches scanned per search. (default: `2000`)        |
| `maxBytes`    | number  |          | Max source bytes returned by get. (default: `204800`)    |

---

## `chrome_detect_tech`

Detect page technologies (server, framework, CMS, CDN, analytics, WAF) per tab.

_Flags: idempotent, open-world_

| Name            | Type          | Required | Description                                            |
| --------------- | ------------- | -------- | ------------------------------------------------------ |
| `action`        | string        | yes      | get \| detect \| settings_get \| settings_set \| clear |
| `tabId`         | number        |          | Tab ID (active default; set if silent).                |
| `enabled`       | boolean       |          | Automatic scanning switch for settings_set.            |
| `disabledHosts` | array<string> |          | Hosts skipped by auto-detection.                       |
| `detail`        | string        |          | summary \| full (default: `"summary"`)                 |
| `select`        | array<string> |          | Field paths to keep (dots; [] for lists).              |
| `omit`          | array<string> |          |                                                        |

---

## `chrome_element_marker`

Control the element-picker overlay (元素标注). Use chrome_element_markers to manage saved markers.

_Flags: open-world_

| Name     | Type   | Required | Description                                             |
| -------- | ------ | -------- | ------------------------------------------------------- |
| `action` | string |          | status \| start \| stop \| toggle (default: `"status"`) |
| `tabId`  | number |          | Tab ID (active default; set if silent).                 |

---

## `chrome_element_markers`

Manage saved element markers. Destructive; marker URLs are subject to the origin policy.

_Flags: destructive_

| Name     | Type   | Required | Description                                                 |
| -------- | ------ | -------- | ----------------------------------------------------------- |
| `action` | string |          | list \| get \| save \| update \| delete (default: `"list"`) |
| `id`     | string |          | Marker id.                                                  |
| `url`    | string |          | URL filter for list.                                        |
| `marker` | object |          | Marker payload for save/update.                             |

---

## `chrome_emulate`

Override viewport, UA, geo, timezone, media, network and CPU for one tab. Device presets bundle viewport, DPR, mobile, touch and UA; reset:true clears all overrides.

_Flags: idempotent, open-world_

| Name                | Type    | Required | Description                                                        |
| ------------------- | ------- | -------- | ------------------------------------------------------------------ |
| `tabId`             | number  |          | Tab ID (active default; set if silent).                            |
| `windowId`          | number  |          | Window ID (if no tabId).                                           |
| `reset`             | boolean |          | Clear all overrides (default: false).                              |
| `device`            | string  |          | Device preset id; explicit viewport/userAgent override it.         |
| `viewport`          | object  |          | Device metrics override.                                           |
| `userAgent`         | string  |          | UA override; empty clears.                                         |
| `geolocation`       | object  |          | Geolocation override.                                              |
| `timezone`          | string  |          | IANA timezone; empty clears.                                       |
| `colorScheme`       | string  |          | Emulated prefers-color-scheme.                                     |
| `reducedMotion`     | string  |          | Emulated prefers-reduced-motion.                                   |
| `forcedColors`      | string  |          | Emulated forced-colors mode.                                       |
| `contrast`          | string  |          | Emulated prefers-contrast.                                         |
| `cpuThrottlingRate` | number  |          | CPU throttling multiplier (1 = off, max 20); overrides cpuProfile. |
| `cpuProfile`        | string  |          | CPU throttling preset (none = off).                                |
| `extraHeaders`      | object  |          | Extra request headers; {} clears.                                  |
| `networkProfile`    | string  |          | Named network throttling preset; explicit network fields override. |
| `network`           | object  |          | Network conditions; null clears.                                   |

Device presets (`chrome_emulate.device`, also accepted by `chrome_screenshot`):

| Id                  | Label                   | Viewport  | DPR   | Mobile | Touch |
| ------------------- | ----------------------- | --------- | ----- | ------ | ----- |
| `iphone-se`         | iPhone SE (2nd/3rd gen) | 375x667   | 2     | yes    | yes   |
| `iphone-14`         | iPhone 14               | 390x844   | 3     | yes    | yes   |
| `iphone-15-pro-max` | iPhone 15 Pro Max       | 430x932   | 3     | yes    | yes   |
| `pixel-7`           | Pixel 7                 | 412x915   | 2.625 | yes    | yes   |
| `pixel-8`           | Pixel 8                 | 412x915   | 2.625 | yes    | yes   |
| `galaxy-s23`        | Galaxy S23              | 360x780   | 3     | yes    | yes   |
| `ipad-mini`         | iPad mini               | 768x1024  | 2     | yes    | yes   |
| `ipad-air`          | iPad Air                | 820x1180  | 2     | yes    | yes   |
| `ipad-pro-12`       | iPad Pro 12.9"          | 1024x1366 | 2     | yes    | yes   |
| `surface-pro-7`     | Surface Pro 7           | 912x1368  | 2     | no     | yes   |
| `desktop-1280`      | Desktop 1280x800        | 1280x800  | 1     | no     | no    |
| `desktop-1440`      | Desktop 1440x900        | 1440x900  | 1     | no     | no    |
| `desktop-1920`      | Desktop 1920x1080       | 1920x1080 | 1     | no     | no    |
| `macbook-air-13`    | MacBook Air 13"         | 1512x982  | 2     | no     | no    |

---

## `chrome_fill_form`

Fill one or many form controls (inputs/selects, checkboxes/radios, sliders, contenteditable, custom widgets). Target by ref, selector, label/name, or fillJson {label:value}; probe returns widget kind; advance clicks the next control.

_Flags: idempotent, open-world_

| Name          | Type          | Required | Description                                                          |
| ------------- | ------------- | -------- | -------------------------------------------------------------------- |
| `elements`    | array<object> |          | Fields to fill, in order.                                            |
| `fields`      | array<object> |          | Batch fill by label/name/selector/ref.                               |
| `fillJson`    | object        |          | Labels as keys; "click" clicks; "Label#2" targets the Nth duplicate. |
| `advance`     | object        |          | Control to click after the batch.                                    |
| `probe`       | boolean       |          | Widget kind/driver only; do not fill. (default: `false`)             |
| `dryRun`      | boolean       |          | Plan without changing the page. (default: `false`)                   |
| `stopOnError` | boolean       |          | Stop at the first failing field (default: false).                    |
| `frameId`     | number        |          | Frame ID.                                                            |
| `tabId`       | number        |          | Tab ID (active default; set if silent).                              |
| `windowId`    | number        |          | Window ID (if no tabId).                                             |

---

## `chrome_fill_or_select`

Fill or select a form element by selector, ref or coordinates.

_Flags: idempotent, open-world_

| Name           | Type                  | Required | Description                                 |
| -------------- | --------------------- | -------- | ------------------------------------------- |
| `selector`     | string                |          | CSS selector or XPath for the form element. |
| `selectorType` | string                |          | css or xpath                                |
| `ref`          | string                |          | Ref from read_page (wins over selector).    |
| `value`        | string,number,boolean | yes      | Value: string, boolean, or select option.   |
| `tabId`        | number                |          | Tab ID (active default; set if silent).     |
| `windowId`     | number                |          | Window ID (if no tabId).                    |
| `frameId`      | number                |          | Frame ID.                                   |

---

## `chrome_get_css_styles`

Inspect matched CSS rules and computed styles for an element.

_Flags: read-only, idempotent_

| Name                    | Type          | Required | Description                                                                             |
| ----------------------- | ------------- | -------- | --------------------------------------------------------------------------------------- |
| `selector`              | string        | yes      | CSS selector.                                                                           |
| `computedProperties`    | array<string> |          | Computed property names to return (e.g. ["display","color"]). Omit for a common subset. |
| `fullComputed`          | boolean       |          | Return every computed property instead of the common subset.                            |
| `includeInherited`      | boolean       |          | Include inherited matched rules (default: false).                                       |
| `includeUserAgent`      | boolean       |          | Include user-agent matched rules (default: false).                                      |
| `maxRules`              | number        |          | Maximum matched rules to return. (default: `20`)                                        |
| `tabId`                 | number        |          | Tab ID (active default; set if silent).                                                 |
| `windowId`              | number        |          | Window ID (if no tabId).                                                                |
| `includeRuleProperties` | boolean       |          | Include full properties for each matched rule. (default: `false`)                       |

---

## `chrome_get_web_content`

Fetch page text or HTML, reusing an open tab with the same URL. Use read_page for visible accessibility structure.

_Flags: read-only, idempotent, open-world_

| Name           | Type          | Required | Description                                                |
| -------------- | ------------- | -------- | ---------------------------------------------------------- |
| `url`          | string        |          | URL to fetch; reuses an open tab.                          |
| `tabId`        | number        |          | Tab ID (active default; set if silent).                    |
| `windowId`     | number        |          | Window ID (if no tabId).                                   |
| `background`   | boolean       |          | Silent; never focus.                                       |
| `takeover`     | boolean       |          | Allow focus (default: policy).                             |
| `htmlContent`  | boolean       |          | Return visible HTML (overrides textContent).               |
| `textContent`  | boolean       |          | Return visible text (default true).                        |
| `selector`     | string        |          | CSS selector to scope the content.                         |
| `maxChars`     | number        |          | Max text characters to return. (default: `20000`)          |
| `maxHtmlChars` | number        |          | Max HTML characters to return. (default: `200000`)         |
| `offset`       | number        |          | Start character offset. (default: `0`)                     |
| `full`         | boolean       |          | Return full content, overriding limits. (default: `false`) |
| `select`       | array<string> |          | Field paths to keep (dots; [] for lists).                  |
| `omit`         | array<string> |          |                                                            |

---

## `chrome_gif_recorder`

Record tab activity as an animated GIF (fixed-FPS or auto-capture on actions). stop saves the GIF; clear discards it.

| Name                | Type    | Required | Description                                                                               |
| ------------------- | ------- | -------- | ----------------------------------------------------------------------------------------- |
| `action`            | string  | yes      | start \| stop \| status \| auto_start \| capture \| clear \| export                       |
| `tabId`             | number  |          | Tab ID (active default; set if silent).                                                   |
| `fps`               | number  |          | Frames per second (1-30, default: 5).                                                     |
| `durationMs`        | number  |          | Max recording duration in ms (default: 5000).                                             |
| `maxFrames`         | number  |          | Max frames to capture (default: 50/100).                                                  |
| `width`             | number  |          | Output GIF width in pixels (default: 800, max: 1920).                                     |
| `height`            | number  |          | Output GIF height in pixels (default: 600, max: 1080).                                    |
| `maxColors`         | number  |          | Palette size (default: 256).                                                              |
| `filename`          | string  |          | Output filename (without extension). Defaults to timestamped name.                        |
| `captureDelayMs`    | number  |          | Auto-capture delay in ms (default: 150).                                                  |
| `frameDelayCs`      | number  |          | Frame duration in centiseconds (default: 20).                                             |
| `annotation`        | string  |          | Label drawn on the captured frame.                                                        |
| `download`          | boolean |          | Download (default) or drag&drop upload.                                                   |
| `coordinates`       | object  |          | Drag&drop target coordinates (export).                                                    |
| `ref`               | string  |          | Drag&drop target ref (export).                                                            |
| `selector`          | string  |          | Drag&drop target selector (export).                                                       |
| `enhancedRendering` | any     |          | Overlay options; true = defaults. Fields: clickIndicators, dragPaths, labels, durationMs. |

---

## `chrome_handle_dialog`

Accept or dismiss an open alert/confirm/prompt. Dialogs auto-dismiss without a debugger, so call immediately after triggering.

| Name         | Type   | Required | Description                                     |
| ------------ | ------ | -------- | ----------------------------------------------- |
| `action`     | string | yes      | accept \| dismiss                               |
| `promptText` | string |          | Optional prompt text when accepting a prompt    |
| `tabId`      | number |          | Tab ID (active default; set if silent).         |
| `waitMs`     | number |          | Wait for a dialog before handling (default: 0). |

---

## `chrome_handle_download`

Wait for a browser download and return its metadata.

_Flags: read-only, idempotent_

| Name               | Type    | Required | Description                               |
| ------------------ | ------- | -------- | ----------------------------------------- |
| `filenameContains` | string  |          | Filter by substring in filename or URL    |
| `timeoutMs`        | number  |          | Timeout in ms (default 60000, max 300000) |
| `waitForComplete`  | boolean |          | Wait for completion (default: true).      |

---

## `chrome_history`

Search browsing history by text and time range.

_Flags: read-only, idempotent_

| Name                 | Type    | Required | Description                                                       |
| -------------------- | ------- | -------- | ----------------------------------------------------------------- |
| `text`               | string  |          | Text to search for; empty returns all.                            |
| `startTime`          | string  |          | Start time (ISO, relative, or today/yesterday). Default: 24h ago. |
| `endTime`            | string  |          | End time (ISO, relative, or now). Default: current time.          |
| `maxResults`         | number  |          | Max entries to return (default: 100).                             |
| `excludeCurrentTabs` | boolean |          | Hide URLs open in tabs (default: false).                          |

---

## `chrome_hover`

Hover an element to trigger tooltips, menus or hover styles.

_Flags: idempotent_

| Name           | Type   | Required | Description                                                 |
| -------------- | ------ | -------- | ----------------------------------------------------------- |
| `selector`     | string |          | CSS selector.                                               |
| `selectorType` | string |          | css or xpath                                                |
| `coordinates`  | object |          | Viewport coordinates to hover at (alternative to selector). |
| `tabId`        | number |          | Tab ID (active default; set if silent).                     |
| `windowId`     | number |          | Window ID (if no tabId).                                    |
| `frameId`      | number |          | Frame ID.                                                   |

---

## `chrome_http_rules`

Manage persistent header/redirect rules. Rules are browser-wide and can bypass origin policy; reload pages after changes.

_Flags: open-world_

| Name        | Type    | Required | Description                                                  |
| ----------- | ------- | -------- | ------------------------------------------------------------ |
| `action`    | string  | yes      | list \| upsert \| delete \| activate \| set_enabled \| clear |
| `profileId` | string  |          | Profile id for delete/activate.                              |
| `profile`   | object  |          | Profile payload for action="upsert".                         |
| `enabled`   | boolean |          |                                                              |

---

## `chrome_init_script`

Add, remove or list scripts that run before page load in a tab. Applies on the next navigation.

_Flags: open-world_

| Name             | Type    | Required | Description                                                   |
| ---------------- | ------- | -------- | ------------------------------------------------------------- |
| `action`         | string  | yes      | add \| remove \| list                                         |
| `tabId`          | number  |          | Tab ID (active default; set if silent).                       |
| `id`             | string  |          | Script id for action="remove".                                |
| `script`         | string  |          | Script source for action=add.                                 |
| `world`          | string  |          | Execution world (default MAIN). (default: `"MAIN"`)           |
| `runImmediately` | boolean |          | Also run in existing contexts immediately. (default: `false`) |

---

## `chrome_javascript`

Execute JavaScript in a tab (trusted code only); output is truncated.

_Flags: open-world_

| Name             | Type   | Required | Description                                         |
| ---------------- | ------ | -------- | --------------------------------------------------- |
| `code`           | string | yes      | Code to run in an async function body.              |
| `tabId`          | number |          | Tab ID (active default; set if silent).             |
| `frameId`        | number |          | Frame ID.                                           |
| `timeoutMs`      | number |          | Execution timeout in milliseconds (default: 15000). |
| `maxOutputBytes` | number |          | Max output bytes (default: 51200).                  |

---

## `chrome_keyboard`

Send keys, chords or text to the page or a focused element. Does not focus the browser window.

_Flags: open-world_

| Name           | Type   | Required | Description                                             |
| -------------- | ------ | -------- | ------------------------------------------------------- |
| `keys`         | string | yes      | Keys, chords, or text; comma-separated for sequences.   |
| `selector`     | string |          | CSS selector or XPath for the target element.           |
| `selectorType` | string |          | css or xpath                                            |
| `delay`        | number |          | Delay between keystrokes in milliseconds (default: 50). |
| `tabId`        | number |          | Tab ID (active default; set if silent).                 |
| `windowId`     | number |          | Window ID (if no tabId).                                |
| `frameId`      | number |          | Frame ID.                                               |

---

## `chrome_list_instances`

List connected instances; pass their instanceId to target one.

_Flags: read-only, idempotent_

No parameters.

---

## `chrome_navigate`

Navigate to a URL, go back/forward, or refresh the tab. Silent by default; pass takeover:true to activate the tab and focus the window.

_Flags: open-world_

| Name         | Type    | Required | Description                                   |
| ------------ | ------- | -------- | --------------------------------------------- |
| `url`        | string  |          | URL, or back/forward for history.             |
| `newWindow`  | boolean |          | Create a new window. Default: false.          |
| `tabId`      | number  |          | Tab ID (active default; set if silent).       |
| `windowId`   | number  |          | Window ID (if no tabId).                      |
| `background` | boolean |          | Silent; never focus.                          |
| `takeover`   | boolean |          | Allow focus (default: policy).                |
| `width`      | number  |          | Window width.                                 |
| `height`     | number  |          | Window height.                                |
| `refresh`    | boolean |          | Refresh the active tab instead of navigating. |

---

## `chrome_network_capture`

Start/stop network capture, or export_har/import_har (HAR 1.2). Default webRequest; needResponseBody or WS options (includeWebSockets:true, analyze_ws, fullFrames, ws_analysis_*) use the Debugger API (may conflict with DevTools). WS frames are debugger-only; captures initiators, GraphQL and WS analysis.

_Flags: open-world_

| Name                 | Type          | Required | Description                                                                                                                                |
| -------------------- | ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `action`             | string        | yes      | start \| stop \| export_har \| import_har                                                                                                  |
| `needResponseBody`   | boolean       |          | Capture response bodies via the Debugger API.                                                                                              |
| `url`                | string        |          | URL to capture; defaults to the active tab.                                                                                                |
| `tabId`              | number        |          | Tab ID (active default; set if silent).                                                                                                    |
| `maxCaptureTime`     | number        |          | Maximum capture time in milliseconds (default: 180000)                                                                                     |
| `inactivityTimeout`  | number        |          | Stop after inactivity in milliseconds (default: 60000). Set 0 to disable.                                                                  |
| `includeStatic`      | boolean       |          | Include static resources like images/scripts/styles (default: false)                                                                       |
| `maxBodyBytes`       | number        |          | Max bytes per captured body. (default: `8192`)                                                                                             |
| `maxTotalBytes`      | number        |          | Max total captured body bytes. (default: `262144`)                                                                                         |
| `fullBodies`         | boolean       |          | Return full bodies, overriding limits. (default: `false`)                                                                                  |
| `includeWebSockets`  | boolean       |          | Capture WebSocket sessions and frames. Setting true auto-selects the debugger backend; webRequest cannot observe frames. (default: `true`) |
| `maxFrameBytes`      | number        |          | Per-frame retained text payload cap in bytes. Auto-selects the debugger backend. (default: `2048`)                                         |
| `maxTotalFrameBytes` | number        |          | Total retained WebSocket payload cap in bytes for the capture. Auto-selects the debugger backend. (default: `262144`)                      |
| `fullFrames`         | boolean       |          | Keep full text/binary frames (bounded by maxTotalFrameBytes). Auto-selects the debugger backend. (default: `false`)                        |
| `analyze_ws`         | boolean       |          | Add WebSocket payload pattern/JSON-field analysis. Auto-selects the debugger backend. (default: `false`)                                   |
| `ws_analysis_filter` | string        |          | Substring or /regex/ payload filter for WS analysis. Auto-selects the debugger backend.                                                    |
| `ws_analysis_limit`  | number        |          | Max WS analysis pattern groups. Auto-selects the debugger backend. (default: `20`)                                                         |
| `har`                | object        |          | import_har: inline HAR 1.2 object (max 5 MB).                                                                                              |
| `filePath`           | string        |          | import_har: bridge-allowlisted HAR path.                                                                                                   |
| `fileUrl`            | string        |          | import_har: HTTPS URL downloaded into bridge uploads first.                                                                                |
| `select`             | array<string> |          | Field paths to keep (dots; [] for lists).                                                                                                  |
| `omit`               | array<string> |          |                                                                                                                                            |

---

## `chrome_network_mock`

Add, remove, clear or list CDP network mocks for a tab. Rules persist until cleared or the worker restarts.

| Name           | Type    | Required | Description                                                 |
| -------------- | ------- | -------- | ----------------------------------------------------------- |
| `action`       | string  | yes      | add \| remove \| clear \| list                              |
| `tabId`        | number  |          | Tab ID (active default; set if silent).                     |
| `id`           | string  |          | Rule id for action="remove".                                |
| `urlContains`  | string  |          | URL substring or regex to match.                            |
| `regex`        | boolean |          | Treat urlContains as regex.                                 |
| `method`       | string  |          | HTTP method filter.                                         |
| `resourceType` | string  |          | CDP resource type filter.                                   |
| `abort`        | boolean |          | Fail the request instead of fulfilling it (default: false). |
| `status`       | number  |          | Response status code (default: 200).                        |
| `headers`      | object  |          | Response headers as a name/value object.                    |
| `body`         | string  |          | Response body text.                                         |
| `delayMs`      | number  |          | Response delay in ms.                                       |

---

## `chrome_network_request`

Send an HTTP request from the browser with its cookies and context. State-changing requests are destructive.

_Flags: open-world_

| Name               | Type          | Required | Description                                       |
| ------------------ | ------------- | -------- | ------------------------------------------------- |
| `url`              | string        | yes      | URL.                                              |
| `method`           | string        |          | HTTP method to use (default: GET)                 |
| `headers`          | object        |          | Headers to include in the request                 |
| `body`             | string        |          | Body of the request (for POST, PUT, etc.)         |
| `timeout`          | number        |          | Timeout in milliseconds (default: 30000)          |
| `formData`         | object        |          | Multipart form descriptor; overrides body.        |
| `maxResponseBytes` | number        |          | Max response bytes to return. (default: `65536`)  |
| `fullResponse`     | boolean       |          | Return the full response body. (default: `false`) |
| `select`           | array<string> |          | Field paths to keep (dots; [] for lists).         |
| `omit`             | array<string> |          |                                                   |

---

## `chrome_page_audit`

Audit a page: accessibility (axe-core or lite), QA report (markdown/json), DOM snapshot/diff, iframe frames, keyboard focus order, or collect matched nodes. Read-only except focus.

_Flags: idempotent_

| Name               | Type          | Required | Description                                                                                                            |
| ------------------ | ------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `action`           | string        |          | a11y \| report \| snapshot \| diff \| frames \| collect \| focus (default: `"a11y"`)                                   |
| `engine`           | string        |          | a11y/report engine: axe (WCAG 2.1 A/AA) or lite; default axe. (default: `"axe"`)                                       |
| `format`           | string        |          | report output format. (default: `"markdown"`)                                                                          |
| `scope`            | string        |          | CSS selector limiting the audited subtree.                                                                             |
| `maxIssues`        | number        |          | Max issues returned (1-500). (default: `200`)                                                                          |
| `includeContrast`  | boolean       |          | Sample visible text contrast (WCAG AA). (default: `false`)                                                             |
| `maxNodes`         | number        |          | Max snapshot nodes (1-20000); focus: candidates (default 200, max 1000).                                               |
| `name`             | string        |          | Snapshot name; defaults to the generated id.                                                                           |
| `snapshotId`       | string        |          | Snapshot id or name for diff (default: latest).                                                                        |
| `targetSnapshotId` | string        |          | Second snapshot id or name; omit to diff against the current DOM.                                                      |
| `selector`         | string        |          | collect: selector.                                                                                                     |
| `role`             | string        |          | collect: role.                                                                                                         |
| `nameContains`     | string        |          | collect: name substring.                                                                                               |
| `within`           | string        |          | collect: scope selector.                                                                                               |
| `fields`           | array<string> |          | collect: per-node fields text\|value\|name\|role\|tag\|selector\|href\|state\|geometry\|attr:<name>\|style:<property>. |
| `limit`            | number        |          | collect: max nodes returned (1-500). (default: `100`)                                                                  |
| `tabId`            | number        |          | Tab ID (active default; set if silent).                                                                                |
| `frameId`          | number        |          | Frame ID.                                                                                                              |
| `select`           | array<string> |          | Field paths to keep (dots; [] for lists).                                                                              |
| `omit`             | array<string> |          |                                                                                                                        |

---

## `chrome_print_pdf`

Render a tab to PDF and return base64 or save it as a download.

_Flags: idempotent_

| Name              | Type    | Required | Description                                                     |
| ----------------- | ------- | -------- | --------------------------------------------------------------- |
| `tabId`           | number  |          | Tab ID (active default; set if silent).                         |
| `windowId`        | number  |          | Window ID (if no tabId).                                        |
| `filePath`        | string  |          | Download filename, e.g. "page.pdf". Omit to return base64 only. |
| `landscape`       | boolean |          | Landscape orientation. Default: false.                          |
| `printBackground` | boolean |          | Print background graphics. Default: true.                       |
| `paperWidth`      | number  |          | Paper width in inches (default: 8.27 = A4).                     |
| `paperHeight`     | number  |          | Paper height in inches (default: 11.69 = A4).                   |
| `scale`           | number  |          | Page scale (default: 1).                                        |
| `marginTop`       | number  |          | Top margin in inches (default: 0.4).                            |
| `marginBottom`    | number  |          | Bottom margin in inches (default: 0.4).                         |
| `marginLeft`      | number  |          | Left margin in inches (default: 0.4).                           |
| `marginRight`     | number  |          | Right margin in inches (default: 0.4).                          |
| `returnBase64`    | boolean |          | Include the PDF bytes as base64 in the result. Default: false.  |

---

## `chrome_proxy`

Configure proxy servers and routing rules. Loopback bypasses the proxy; mutations are denied while origin rules are active.

_Flags: destructive, idempotent, open-world_

| Name              | Type          | Required | Description                                                   |
| ----------------- | ------------- | -------- | ------------------------------------------------------------- |
| `action`          | string        | yes      | status \| set \| clear \| test                                |
| `enabled`         | boolean       |          | Enable the proxy.                                             |
| `profileId`       | string        |          | Default proxy server id.                                      |
| `profile`         | object        |          |                                                               |
| `rules`           | array<object> |          | Ordered routing rules; first match wins.                      |
| `includeSettings` | boolean       |          | Include full proxy settings in the result. (default: `false`) |

---

## `chrome_read_page`

Read visible elements as an accessibility tree with refs for click/fill; interactive-only optional.

_Flags: read-only, idempotent, open-world_

| Name       | Type          | Required | Description                                               |
| ---------- | ------------- | -------- | --------------------------------------------------------- |
| `filter`   | string        |          | Filter: interactive (default: all visible).               |
| `depth`    | number        |          | Max DOM depth.                                            |
| `refId`    | string        |          | Subtree ref from a recent chrome_read_page call.          |
| `tabId`    | number        |          | Tab ID (active default; set if silent).                   |
| `windowId` | number        |          | Window ID (if no tabId).                                  |
| `frameId`  | number        |          | Frame ID.                                                 |
| `maxLines` | number        |          | Max lines to return (0 = all). (default: `300`)           |
| `offset`   | number        |          | Start line offset. (default: `0`)                         |
| `full`     | boolean       |          | Return all lines, overriding maxLines. (default: `false`) |
| `select`   | array<string> |          | Field paths to keep (dots; [] for lists).                 |
| `omit`     | array<string> |          |                                                           |

---

## `chrome_request_element_selection`

Ask the user to pick elements when automation cannot. Returns refs usable by click and fill tools.

| Name        | Type          | Required | Description                                  |
| ----------- | ------------- | -------- | -------------------------------------------- |
| `requests`  | array<object> | yes      | Selection requests; one picked element each. |
| `timeoutMs` | number        |          | Selection timeout in ms (default: 180000).   |
| `tabId`     | number        |          | Tab ID (active default; set if silent).      |
| `windowId`  | number        |          | Window ID (if no tabId).                     |

---

## `chrome_screenshot`

Canonical screenshot entry for any page, element, or full-page image capture. Prefer it over page JS canvas/blob/data-URL download workarounds or clicking page "save image" controls. Returns an image block by default; savePng is opt-in (default false), only when the user wants a file saved on disk. Silent by default.

_Flags: read-only, idempotent_

| Name                | Type          | Required | Description                                                                                                                        |
| ------------------- | ------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `name`              | string        |          | Name for the saved screenshot                                                                                                      |
| `selector`          | string        |          | CSS selector for element to screenshot                                                                                             |
| `device`            | string        |          | Apply this device preset, then restore prior emulation.                                                                            |
| `devices`           | array<string> |          | Capture one image per device preset (max 6, serial).                                                                               |
| `tabId`             | number        |          | Tab ID (active default; set if silent).                                                                                            |
| `windowId`          | number        |          | Window ID (if no tabId).                                                                                                           |
| `background`        | boolean       |          | Silent; never focus.                                                                                                               |
| `width`             | number        |          | Width in pixels (default: 800)                                                                                                     |
| `height`            | number        |          | Height in pixels (default: 600)                                                                                                    |
| `storeBase64`       | boolean       |          | Return the image block; false omits it (combine with savePng:true for file-only). (default: `true`)                                |
| `fullPage`          | boolean       |          | Capture the whole scrollable page instead of the viewport. Ignored when selector is set (selector wins). (default: `false`)        |
| `savePng`           | boolean       |          | Opt-in; default false. Save the encoded image (PNG or JPEG matching the response) to disk via chrome.downloads. (default: `false`) |
| `format`            | string        |          | Image format. Defaults to jpeg when storeBase64 is true (the default); png when storeBase64 is false.                              |
| `quality`           | number        |          | JPEG quality 1-100 (jpeg only; ignored for png).                                                                                   |
| `includeTextBase64` | boolean       |          | Also put base64 in a text block; default image block only. (default: `false`)                                                      |
| `annotate`          | boolean       |          | Annotate interactive elements with numbered boxes (viewport only; max 40). (default: `false`)                                      |

---

## `chrome_scroll`

Scroll to a position, by a delta, or bring an element into view.

| Name       | Type   | Required | Description                                  |
| ---------- | ------ | -------- | -------------------------------------------- |
| `selector` | string |          | Scroll this element into view (box: center). |
| `x`        | number |          | Absolute horizontal scroll position.         |
| `y`        | number |          | Absolute vertical scroll position.           |
| `deltaX`   | number |          | Relative horizontal scroll delta.            |
| `deltaY`   | number |          | Relative vertical scroll delta.              |
| `behavior` | string |          | Scroll behavior (default: instant).          |
| `tabId`    | number |          | Tab ID (active default; set if silent).      |
| `windowId` | number |          | Window ID (if no tabId).                     |

---

## `chrome_storage`

Inspect/edit localStorage, sessionStorage or IndexedDB for a tab.

_Flags: destructive_

| Name            | Type          | Required | Description                                                                   |
| --------------- | ------------- | -------- | ----------------------------------------------------------------------------- |
| `action`        | string        |          | list \| get \| set \| remove \| clear \| export \| import (default: `"list"`) |
| `scope`         | string        |          | Storage scope.                                                                |
| `tabId`         | number        |          | Tab ID (active default; set if silent).                                       |
| `frameId`       | number        |          | Frame ID.                                                                     |
| `keys`          | array<string> |          | Keys to read/remove.                                                          |
| `key`           | string,number |          | Single key.                                                                   |
| `value`         | string        |          | Value to set.                                                                 |
| `entries`       | object        |          | Key->value map.                                                               |
| `database`      | string        |          | DB name.                                                                      |
| `store`         | string        |          | Store name.                                                                   |
| `limit`         | number        |          | Max items.                                                                    |
| `offset`        | number        |          | Skip items.                                                                   |
| `includeValues` | boolean       |          | Full values.                                                                  |
| `confirm`       | boolean       |          | Destructive confirm.                                                          |
| `select`        | array<string> |          | Field paths to keep (dots; [] for lists).                                     |
| `omit`          | array<string> |          |                                                                               |

---

## `chrome_switch_tab`

Switch the active tab. Requires takeover because it changes the active tab.

_Flags: idempotent_

| Name       | Type    | Required | Description                             |
| ---------- | ------- | -------- | --------------------------------------- |
| `tabId`    | number  | yes      | Tab ID (active default; set if silent). |
| `windowId` | number  |          | Window ID (if no tabId).                |
| `takeover` | boolean |          | Allow focus (default: policy).          |

---

## `chrome_upload_file`

Upload a local or downloaded file into a file input.

_Flags: open-world_

| Name         | Type    | Required | Description                                                           |
| ------------ | ------- | -------- | --------------------------------------------------------------------- |
| `tabId`      | number  |          | Tab ID (active default; set if silent).                               |
| `windowId`   | number  |          | Window ID (if no tabId).                                              |
| `frameId`    | number  |          | Frame ID.                                                             |
| `selector`   | string  | yes      | CSS selector for the file input.                                      |
| `filePath`   | string  |          | Local file path to upload                                             |
| `fileUrl`    | string  |          | URL to download file from before uploading                            |
| `base64Data` | string  |          | Base64 encoded file data to upload                                    |
| `fileName`   | string  |          | Optional filename when using base64 or URL (default: "uploaded-file") |
| `multiple`   | boolean |          | Whether the input accepts multiple files (default: false)             |

---

## `chrome_user_agent`

Manage persistent UA overrides globally or per site. Survives restarts; reload pages after changes.

_Flags: idempotent, open-world_

| Name             | Type    | Required | Description                         |
| ---------------- | ------- | -------- | ----------------------------------- |
| `action`         | string  | yes      | get \| set \| clear \| list_presets |
| `scope`          | string  |          | global \| site                      |
| `host`           | string  |          | Site host (scope=site).             |
| `groupId`        | string  |          | Group id for clear.                 |
| `groupName`      | string  |          | New group name.                     |
| `ua`             | string  |          | UA string for set.                  |
| `presetId`       | string  |          | Preset id for set (instead of ua).  |
| `patchNavigator` | boolean |          | Patch navigator.* too.              |
| `query`          | string  |          | list_presets filter.                |
| `platform`       | string  |          | list_presets platform filter.       |
| `limit`          | number  |          | Preset limit (default 50).          |
| `offset`         | number  |          | list_presets offset.                |

---

## `chrome_user_scripts`

Manage user scripts (用户脚本); import/export Tampermonkey-compatible .user.js. Destructive; match URLs are subject to the origin policy.

_Flags: destructive, open-world_

| Name          | Type          | Required | Description                                                                                                      |
| ------------- | ------------- | -------- | ---------------------------------------------------------------------------------------------------------------- |
| `action`      | string        |          | status \| list \| get \| save \| delete \| set_enabled \| reorder \| run \| import \| export (default: `"list"`) |
| `id`          | string        |          | Script id.                                                                                                       |
| `includeCode` | boolean       |          | list only: include each script code (default false).                                                             |
| `enabled`     | boolean       |          | set_enabled target state.                                                                                        |
| `ids`         | array<string> |          | reorder: script ids in the desired order.                                                                        |
| `tabId`       | number        |          | Tab ID (active default; set if silent).                                                                          |
| `text`        | string        |          | import: .user.js file content.                                                                                   |
| `files`       | array<string> |          | import: .user.js file contents.                                                                                  |
| `fileNames`   | array<string> |          | File names for files[].                                                                                          |
| `script`      | object        |          | Full UserScript object.                                                                                          |

---

## `chrome_wait_for`

Wait for a selector, text, URL change or tab load without stealing focus.

_Flags: read-only, idempotent_

| Name          | Type    | Required | Description                                                            |
| ------------- | ------- | -------- | ---------------------------------------------------------------------- |
| `selector`    | string  |          | CSS selector to wait for (visible in the DOM).                         |
| `text`        | string  |          | Text to wait for in document.body.innerText.                           |
| `urlContains` | string  |          | Wait until the tab URL contains this substring.                        |
| `navigation`  | boolean |          | Wait until the tab finishes loading (status=complete). Default: false. |
| `timeoutMs`   | number  |          | Timeout in milliseconds (default: 10000, max: 120000).                 |
| `intervalMs`  | number  |          | Polling interval in milliseconds (default: 200).                       |
| `tabId`       | number  |          | Tab ID (active default; set if silent).                                |
| `windowId`    | number  |          | Window ID (if no tabId).                                               |

---

## `chrome_web_editor`

Toggle the in-page editor overlay (网页编辑) to edit text/styles and inspect elements.

_Flags: open-world_

| Name     | Type   | Required | Description                             |
| -------- | ------ | -------- | --------------------------------------- |
| `action` | string |          | status \| toggle (default: `"status"`)  |
| `tabId`  | number |          | Tab ID (active default; set if silent). |

---

## `chrome_webrtc`

Configure WebRTC IP-leak protection and optional device-enumeration blocking.

_Flags: idempotent_

| Name               | Type    | Required | Description                                                         |
| ------------------ | ------- | -------- | ------------------------------------------------------------------- |
| `action`           | string  | yes      | status \| set                                                       |
| `enabled`          | boolean |          |                                                                     |
| `policy`           | string  |          | default \| default_public_interface_only \| disable_non_proxied_udp |
| `blockSupport`     | boolean |          | Hide RTCPeerConnection/getUserMedia.                                |
| `blockEnumeration` | boolean |          |                                                                     |
| `blockAdditional`  | boolean |          | Hide additional RTC globals.                                        |

---

## `chrome_window`

Create, resize, move, focus or close browser windows. Silent by default; closing a window is destructive.

_Flags: destructive_

| Name       | Type    | Required | Description                                                                   |
| ---------- | ------- | -------- | ----------------------------------------------------------------------------- |
| `action`   | string  | yes      | create \| resize \| move \| focus \| minimize \| maximize \| restore \| close |
| `windowId` | number  |          | Target window ID (required except create).                                    |
| `url`      | string  |          | URL to open after creating the window.                                        |
| `width`    | number  |          | Window width in pixels.                                                       |
| `height`   | number  |          | Window height in pixels.                                                      |
| `left`     | number  |          | Window left position in pixels.                                               |
| `top`      | number  |          | Window top position in pixels.                                                |
| `focused`  | boolean |          | Focus override for create/focus.                                              |
| `state`    | string  |          | Window state for resize/restore.                                              |
| `takeover` | boolean |          | Allow focus (default: policy).                                                |

---

## `get_windows_and_tabs`

List currently open browser windows and tabs.

_Flags: read-only, idempotent_

| Name            | Type    | Required | Description                                  |
| --------------- | ------- | -------- | -------------------------------------------- |
| `limit`         | number  |          | Max tab entries to return. (default: `100`)  |
| `includeTitles` | boolean |          | Include tab titles. (default: `true`)        |
| `full`          | boolean |          | Return full tab metadata. (default: `false`) |

---

## `performance_analyze_insight`

Summarize the last performance trace. For deep CWV or breakdown analysis, use Chrome DevTools.

_Flags: read-only, idempotent_

| Name          | Type   | Required | Description                                                                                         |
| ------------- | ------ | -------- | --------------------------------------------------------------------------------------------------- |
| `insightName` | string |          | Optional insight keyword (long/task, lcp, or cls/shift/layout) for focused trace analysis.          |
| `timeoutMs`   | number |          | Timeout for deep analysis via native host (milliseconds). Default 60000. Increase for large traces. |
| `tabId`       | number |          | Tab ID (active default; set if silent).                                                             |

---

## `performance_start_trace`

Start a performance trace on a tab, optionally reloading and auto-stopping. Use performance_stop_trace to finish.

| Name         | Type    | Required | Description                                                              |
| ------------ | ------- | -------- | ------------------------------------------------------------------------ |
| `reload`     | boolean |          | Reload the page before tracing (ignore cache).                           |
| `autoStop`   | boolean |          | Auto-stop when true (default false).                                     |
| `durationMs` | number  |          | Auto-stop duration in milliseconds when autoStop is true (default 5000). |
| `tabId`      | number  |          | Tab ID (active default; set if silent).                                  |

---

## `performance_stop_trace`

Stop a performance trace and optionally save it to Downloads. Without tabId, stops the only recording trace.

| Name              | Type    | Required | Description                                             |
| ----------------- | ------- | -------- | ------------------------------------------------------- |
| `saveToDownloads` | boolean |          | Also save the trace to Downloads (default: false).      |
| `filenamePrefix`  | string  |          | Optional filename prefix for the downloaded trace JSON. |
| `tabId`           | number  |          | Tab ID (active default; set if silent).                 |
